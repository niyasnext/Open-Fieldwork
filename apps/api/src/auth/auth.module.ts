import {
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Global,
  Injectable,
  Module,
  Post,
  Req,
  Res,
  SetMetadata,
  UnauthorizedException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { PricingInterceptor } from '../common/pricing.interceptor';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { createHash, randomBytes } from 'node:crypto';
import { Request, Response } from 'express';
import { z } from 'zod';
import { Actor, safeUser } from '../common/access';
import {
  PERMISSION_KEY,
  effectivePermissions,
  presetOf,
  requireAreaAccess,
  requirePermission,
  type PermissionRequirement,
} from '../common/permissions';
import { requireClientRoute } from '../crm/client-scope';
import { PrismaService, record } from '../common/prisma';
import { recordIdOf, routeOf } from '../common/route';
import { clientAddress } from '../common/client-address';
import { AttemptLimit } from '../common/attempt-limit';
import { parse } from '../common/validation';
import { verifyPassword } from './password';
import { MfaModule, MfaService } from './mfa';
import { MFA_CHALLENGE_ATTEMPTS, MFA_CHALLENGE_MINUTES } from './mfa-policy';
const CODE_STEP_PAUSED = 'Too many incorrect codes. Wait 15 minutes, then sign in again.';
const STEP_EXPIRED = 'This sign-in step expired. Sign in again.';
import type { Prisma, User } from '@prisma/client';
import { mailConfig, mailDeliveryMode } from '../communications/mail-config';
export interface AuthRequest extends Request {
  actor: Actor;
}
export const Public = () => SetMetadata('public', true);
/**
 * A route called by another server (a payment provider's webhook), never by a browser. It needs no Origin header,
 * since it carries no cookies and proves itself with its own signature; it must also be Public.
 */
export const ServerToServer = () => SetMetadata('serverToServer', true);
/** A server-to-server route whose caller posts JSON as text/plain (Amazon SNS). Only with ServerToServer. */
export const PlainTextBody = () => SetMetadata('plainTextBody', true);
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
});
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly db: PrismaService,
    private readonly reflector: Reflector,
  ) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthRequest>();
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const allowed = (process.env.WEB_ORIGIN ?? 'http://localhost:3100').split(',');
      const serverToServer = this.reflector.getAllAndOverride<boolean>('serverToServer', [
        context.getHandler(),
        context.getClass(),
      ]);
      if (!serverToServer && (!req.headers.origin || !allowed.includes(req.headers.origin)))
        throw new ForbiddenException('A trusted Origin header is required');
      const plainText =
        serverToServer &&
        this.reflector.getAllAndOverride<boolean>('plainTextBody', [context.getHandler(), context.getClass()]);
      if (!req.is('application/json') && !(plainText && req.is('text/plain')))
        throw new ForbiddenException('Use application/json');
    }
    if (this.reflector.getAllAndOverride<boolean>('public', [context.getHandler(), context.getClass()])) return true;
    const token: unknown = req.cookies?.open_fieldwork_session;
    if (typeof token !== 'string' || token.length > 200) throw new UnauthorizedException();
    const session = await this.db.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });
    if (!session || session.expiresAt <= new Date() || !session.user.active)
      throw new UnauthorizedException('Session expired');
    req.actor = session.user;
    // route-level permission requirements for office users, read fresh from the user row on every request.
    const requirements = this.reflector.getAllAndOverride<PermissionRequirement[] | undefined>(PERMISSION_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (requirements?.length) requirePermission(req.actor, ...requirements);
    // Office users with an area off cannot reach its routes, whatever the method.
    const route = routeOf(req);
    requireAreaAccess(req.actor, route, req.method);
    // Without the client list, only the clients of their assigned work.
    await requireClientRoute(this.db, req.actor, req.method, route, recordIdOf(req));
    return true;
  }
}
@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  private readonly passwords = new AttemptLimit(8);
  private readonly dummyHash = `scrypt:${randomBytes(16).toString('hex')}:${randomBytes(64).toString('hex')}`;
  constructor(
    private readonly db: PrismaService,
    private readonly mfa: MfaService,
  ) {}
  private async currentUser(user: { id: string; role: string }) {
    const row = await this.db.user.findUnique({
      where: { id: user.id },
      select: {
        ...safeUser,
        permissions: true,
        hourlyCostCents: user.role !== 'FIELD',
        company: {
          select: {
            id: true,
            name: true,
            currency: true,
            timeZone: true,
            taxBps: true,
            // Regional display formats.
            dateFormat: true,
            timeFormat: true,
            // The Chemicals page shows while chemical tracking is on.
            chemicalTrackingEnabled: true,
            // The schedule's time grid shows business hours.
            businessHours: true,
          },
        },
      },
    });
    if (!row) return row;
    // The web hides actions by these effective permissions; the API enforces them independently.
    const { permissions: stored, ...rest } = row;
    const permissions = effectivePermissions({ role: row.role, permissions: stored });
    // Which way email leaves this Open Fieldwork installation (the local test mailbox, the SMTP relay, or not set up), so screens
    // describe what happens to a message. Only the mode: no host, sender or credentials.
    const mailDelivery = mailDeliveryMode(mailConfig());
    return {
      ...rest,
      permissions,
      permissionPreset: row.role === 'OFFICE' ? presetOf(permissions) : null,
      mailDelivery,
    };
  }
  @Public()
  @Post('login')
  @ApiOperation({ summary: 'Create an opaque HttpOnly session' })
  async login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const input = parse(
      z
        .object({
          email: z
            .string()
            .email()
            .max(320)
            .transform((v) => v.toLowerCase()),
          password: z.string().min(1).max(200),
        })
        .strict(),
      body,
    );
    // Behind the web proxy the peer is the proxy; the client address keeps one visitor's failures from locking out others.
    const key = `${clientAddress(req)}:${input.email}`;
    const user = await this.passwords.check(key, async () => {
      const found = await this.db.user.findUnique({ where: { email: input.email } });
      const validPassword = await verifyPassword(input.password, found?.passwordHash ?? this.dummyHash);
      return found?.active && validPassword ? found : null;
    });
    if (!user) throw new UnauthorizedException('Incorrect email or password');
    // With two-step sign-in on, the password opens only a short code step; no session yet.
    if (await this.mfa.enabled(user.id)) {
      if (await this.mfa.codeStepPaused(user.id)) throw new HttpException(CODE_STEP_PAUSED, 429);
      const challenge = randomBytes(32).toString('base64url');
      await this.db.$transaction(async (tx) => {
        // Finished steps older than a day no longer count toward the limit.
        await tx.mfaChallenge.deleteMany({
          where: { userId: user.id, createdAt: { lt: new Date(Date.now() - 24 * 60 * 60_000) } },
        });
        await tx.mfaChallenge.create({
          data: {
            userId: user.id,
            tokenHash: hashToken(challenge),
            expiresAt: new Date(Date.now() + MFA_CHALLENGE_MINUTES * 60_000),
          },
        });
        await record(tx, user, 'auth.mfa_challenge_started', 'user', user.id);
      });
      return { mfaRequired: true, challenge, expiresInSeconds: MFA_CHALLENGE_MINUTES * 60 };
    }
    return this.startSession(user, res);
  }
  /** The code step of a sign-in: a code from the authenticator app or one unused recovery code. */
  @Public()
  @Post('login/mfa')
  @ApiOperation({
    summary: 'Finish signing in with two-step sign-in: a code from the authenticator app or a recovery code',
  })
  async loginMfa(@Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const input = parse(
      z.object({ challenge: z.string().max(100), code: z.string().trim().min(1, 'Enter the code').max(40) }).strict(),
      body,
    );
    const now = new Date();
    const challenge = await this.db.mfaChallenge.findUnique({
      where: { tokenHash: hashToken(input.challenge) },
      include: { user: true },
    });
    if (
      !challenge ||
      challenge.usedAt ||
      challenge.expiresAt <= now ||
      challenge.attempts >= MFA_CHALLENGE_ATTEMPTS ||
      !challenge.user.active
    )
      throw new UnauthorizedException(STEP_EXPIRED);
    const proof = await this.db.serial(async (tx) => {
      if (await this.mfa.codeStepPaused(challenge.userId, tx, now)) throw new HttpException(CODE_STEP_PAUSED, 429);
      // A try counts from the moment it arrives; the right code takes it back.
      const counted = await tx.mfaChallenge.updateMany({
        where: { id: challenge.id, usedAt: null, attempts: { lt: MFA_CHALLENGE_ATTEMPTS } },
        data: { attempts: { increment: 1 } },
      });
      if (!counted.count) throw new UnauthorizedException(STEP_EXPIRED);
      const proved = await this.mfa.useSecondFactor(tx, challenge.userId, input.code, now);
      if (proved)
        await tx.mfaChallenge.update({
          where: { id: challenge.id },
          data: { usedAt: now, attempts: { decrement: 1 } },
        });
      return proved;
    });
    if (!proof) {
      const left = MFA_CHALLENGE_ATTEMPTS - challenge.attempts - 1;
      const fromApp = /^\d[\d\s]*$/.test(input.code);
      throw new UnauthorizedException(
        left <= 0
          ? 'Too many incorrect codes. Sign in again.'
          : fromApp
            ? 'That code is not right. Try the newest code from your authenticator app.'
            : 'That recovery code is not right or was already used.',
      );
    }
    const recoveryCodesLeft =
      proof === 'recovery_code' ? await this.mfa.recoveryCodesLeft(challenge.userId) : undefined;
    return this.startSession(challenge.user, res, {
      mfa: proof,
      ...(recoveryCodesLeft !== undefined ? { recoveryCodesLeft } : {}),
    });
  }
  /** A new session for a person whose sign-in is complete. */
  private async startSession(user: User, res: Response, metadata?: Prisma.InputJsonObject) {
    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000);
    await this.db.$transaction(async (tx) => {
      await tx.session.create({
        data: { userId: user.id, tokenHash: hashToken(token), expiresAt },
      });
      await record(tx, user, 'auth.login', 'user', user.id, metadata);
    });
    res.cookie('open_fieldwork_session', token, { ...cookieOptions(), expires: expiresAt });
    return this.currentUser(user);
  }
  @Get('me') me(@Req() req: AuthRequest) {
    return this.currentUser(req.actor);
  }
  @Post('logout') async logout(@Req() req: AuthRequest, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies.open_fieldwork_session as string;
    await this.db.$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { tokenHash: hashToken(token) } });
      await record(tx, req.actor, 'auth.logout', 'user', req.actor.id);
    });
    res.clearCookie('open_fieldwork_session', cookieOptions());
    return { ok: true };
  }
}
@Global()
@Module({
  imports: [MfaModule],
  controllers: [AuthController],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_INTERCEPTOR, useClass: PricingInterceptor },
  ],
})
export class AuthModule {}
