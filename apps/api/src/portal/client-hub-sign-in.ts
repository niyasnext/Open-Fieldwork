import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { clientAddress } from '../common/client-address';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuthRequest, Public } from '../auth/auth.module';
import { admin } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { sameText } from '../common/same-text';
import { BrandingService } from '../documents/branding.service';
import { portalWebOrigin } from './portal-links';
import { setBounded } from '../common/bounded-map';

/**
 * Clients sign in by email without a password, and the company can put a client hub log-in button on its website.
 * Each company has a public sign-in page at /client-hub/<key>; a client enters their email address and, when it is a
 * client's stored address, is sent a fresh link by the same login email staff send. The answer never says whether the
 * address matched. docs/features/client-hub-sign-in.md.
 */
export const validHubKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
export const newHubKey = () => randomBytes(16).toString('hex');
export const signInUrl = (key: string) => `${portalWebOrigin()}/client-hub/${key}`;

/** Ten sign-in requests and sixty page loads per sender in ten minutes; three emailed links per client in an hour. */
export const SENDER_WINDOW_MS = 10 * 60_000,
  REQUESTS_PER_SENDER = 10,
  PAGES_PER_SENDER = 60;
export const LINKS_PER_CLIENT = 3,
  CLIENT_WINDOW_MS = 60 * 60_000;
/** Clients of one company that share an address each get their own email, up to this many. */
export const MAX_CLIENTS_PER_ADDRESS = 5;

export const signInInput = z
  .object({
    email: z
      .string()
      .trim()
      .email('Enter a valid email address')
      .max(320, 'An email address is at most 320 characters')
      .transform((value) => value.toLowerCase()),
  })
  .strict();

/** The same answer whether or not the address belongs to a client, so the page cannot be used to find out who is one. */
export const signInReply = (companyName: string) =>
  `If this email address belongs to a client of ${companyName}, a link to your client hub is on its way. The link works for 7 days. If it does not arrive in a few minutes, check your spam folder.`;

/** The sender behind the web proxy (loopback, or TRUSTED_PROXIES in containers), else the direct peer. */
export function sender(req: Request) {
  return clientAddress(req);
}

@Public()
@ApiTags('Client hub sign-in')
@Controller('public/client-hub')
export class PublicClientHubController {
  private readonly recent = new Map<string, number[]>();
  constructor(
    private readonly db: PrismaService,
    private readonly branding: BrandingService,
  ) {}

  @Get(':key')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'The company behind a client hub sign-in page: name, whether it has a logo, and its brand color',
  })
  async page(@Param('key') key: string, @Req() req: Request) {
    this.limit(`page:${sender(req)}`, PAGES_PER_SENDER);
    const company = await this.company(key);
    return { companyName: company.name, hasLogo: !!company.logoId, brandColor: company.brandColor };
  }

  @Get(':key/logo')
  @Header('Cache-Control', 'no-store')
  @ApiProduces('image/png', 'image/jpeg')
  @ApiOperation({ summary: 'The company logo shown on its client hub sign-in page (404 without one)' })
  async logo(@Param('key') key: string, @Req() req: Request) {
    this.limit(`page:${sender(req)}`, PAGES_PER_SENDER);
    const company = await this.company(key);
    const logo = await this.branding.currentLogo(company.id);
    if (!logo) throw new NotFoundException('No logo');
    return new StreamableFile(logo.bytes, { type: logo.contentType, disposition: 'inline', length: logo.bytes.length });
  }

  @Post(':key/sign-in')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Email a fresh client hub link to each client whose stored address this is; the answer is the same either way',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['email'],
      properties: { email: { type: 'string', format: 'email', maxLength: 320 } },
    },
  })
  async signIn(@Param('key') key: string, @Body() body: unknown, @Req() req: Request) {
    this.limit(`sign-in:${sender(req)}`, REQUESTS_PER_SENDER);
    const company = await this.company(key);
    const { email } = parse(signInInput, body);
    await this.db.serial(async (tx) => {
      const clients = await tx.client.findMany({
        where: { companyId: company.id, email: sameText(email) },
        select: { id: true, email: true },
        orderBy: { createdAt: 'asc' },
        take: MAX_CLIENTS_PER_ADDRESS,
      });
      const since = new Date(Date.now() - CLIENT_WINDOW_MS);
      for (const client of clients) {
        // Self-service links already sent to this client in the last hour (staff-sent login emails do not count).
        const sent = await tx.outboxEvent.count({
          where: {
            companyId: company.id,
            type: 'portal.login_email',
            createdAt: { gte: since },
            AND: [
              { payload: { path: ['clientId'], equals: client.id } },
              { payload: { path: ['requestedBy'], equals: 'CLIENT' } },
            ],
          },
        });
        const actor = { id: null, companyId: company.id };
        if (sent >= LINKS_PER_CLIENT) {
          await record(tx, actor, 'portal.sign_in_link_throttled', 'client', client.id, { linksInLastHour: sent });
          continue;
        }
        const event = await enqueue(tx, company.id, 'portal.login_email', {
          clientId: client.id,
          email: client.email ?? email,
          requestedBy: 'CLIENT',
        });
        await record(tx, actor, 'portal.sign_in_link_requested', 'client', client.id, { eventId: event.id });
      }
    });
    return { message: signInReply(company.name) };
  }

  private async company(key: string) {
    if (!validHubKey(key)) throw new NotFoundException('This sign-in page is not available');
    const company = await this.db.company.findUnique({
      where: { clientHubKey: key },
      select: { id: true, name: true, logoId: true, brandColor: true },
    });
    if (!company) throw new NotFoundException('This sign-in page is not available');
    return company;
  }
  /** At most `max` calls per key in ten minutes. */
  private limit(key: string, max: number) {
    const now = Date.now();
    const times = (this.recent.get(key) ?? []).filter((at) => now - at < SENDER_WINDOW_MS);
    if (times.length >= max) throw new HttpException('Too many requests; please try again in a few minutes', 429);
    setBounded(this.recent, key, [...times, now], (list) => list.every((at) => Date.now() - at >= SENDER_WINDOW_MS));
  }
}

@ApiTags('Client hub sign-in')
@Controller('settings/client-hub')
export class ClientHubSignInSettingsController {
  constructor(private readonly db: PrismaService) {}

  /** An administrator replaces the sign-in page's address, e.g. after misuse; the old page stops working at once. */
  @Post('sign-in-link')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: "Replace the company's client hub sign-in page address; the old address stops working (ADMIN)",
  })
  replace(@Req() req: AuthRequest, @Body() body: unknown) {
    admin(req.actor);
    parse(z.object({}).strict(), body ?? {});
    return this.db.serial(async (tx) => {
      const key = newHubKey();
      await tx.company.update({ where: { id: req.actor.companyId }, data: { clientHubKey: key } });
      await record(tx, req.actor, 'settings.client_hub_sign_in_link_replaced', 'company', req.actor.companyId);
      return { clientHubSignInUrl: signInUrl(key) };
    });
  }
}
