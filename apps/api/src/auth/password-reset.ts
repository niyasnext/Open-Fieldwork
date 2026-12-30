import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Header,
  HttpCode,
  HttpException,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthRequest, Public } from './auth.module';
import { hashPassword, verifyPassword } from './password';
import { admin } from '../common/access';
import { AttemptLimit } from '../common/attempt-limit';
import { setBounded } from '../common/bounded-map';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { sender } from '../portal/client-hub-sign-in';
import {
  passwordProblem,
  RESET_CHECKS_PER_SENDER,
  RESET_LINK_MINUTES,
  RESET_REQUEST_REPLY,
  RESET_REQUESTS_PER_SENDER,
  RESET_SENDER_WINDOW_MS,
  resetTargetProblem,
  resetTokenHash,
  RESETS_PER_HOUR,
  validResetToken,
} from './password-reset-policy';

const emailInput = z
  .object({
    email: z
      .string()
      .trim()
      .email('Enter a valid email address')
      .max(320)
      .transform((value) => value.toLowerCase()),
  })
  .strict();
const tokenInput = z.object({ token: z.string().max(100) }).strict();
const completeInput = z.object({ token: z.string().max(100), password: z.string().max(400) }).strict();
const adminInput = z
  .object({ currentPassword: z.string().min(1, 'Enter your own password to confirm').max(200) })
  .strict();
const EXPIRED = 'This reset link has expired or was already used. Ask for a new one from the sign-in page.';

/** In-memory counters per sender, like the client hub sign-in page. */
class SenderLimit {
  private readonly recent = new Map<string, number[]>();
  hit(key: string, max: number) {
    const now = Date.now();
    const times = (this.recent.get(key) ?? []).filter((at) => now - at < RESET_SENDER_WINDOW_MS);
    if (times.length >= max) throw new HttpException('Too many requests; please try again in a few minutes', 429);
    setBounded(this.recent, key, [...times, now], (list) =>
      list.every((at) => Date.now() - at >= RESET_SENDER_WINDOW_MS),
    );
  }
}

/**
 * Staff password reset. A request opens one link per person (a newer request revokes the older one); the email is
 * composed by the outbox worker, which makes the token and stores only its hash; completing the reset sets the
 * password, closes the link and ends every session of the person.
 */
@Injectable()
export class PasswordResetService {
  constructor(private readonly db: PrismaService) {}

  /** Opens a reset request and queues its email, unless the person already had RESETS_PER_HOUR in the last hour. */
  async open(
    person: { id: string; companyId: string },
    requestedBy: { id: string; companyId: string } | null,
    now = new Date(),
  ) {
    return this.db.serial(async (tx) => {
      const recent = await tx.passwordReset.count({
        where: { userId: person.id, requestedAt: { gte: new Date(now.getTime() - 60 * 60_000) } },
      });
      const actor = requestedBy ?? { id: null, companyId: person.companyId };
      if (recent >= RESETS_PER_HOUR) {
        await record(tx, actor, 'auth.password_reset_throttled', 'user', person.id, {
          resetsInLastHour: recent,
          byAdministrator: !!requestedBy,
        });
        return false;
      }
      await tx.passwordReset.updateMany({
        where: { userId: person.id, usedAt: null, revokedAt: null },
        data: { revokedAt: now },
      });
      const reset = await tx.passwordReset.create({
        data: {
          companyId: person.companyId,
          userId: person.id,
          requestedById: requestedBy?.id ?? null,
          requestedAt: now,
          expiresAt: new Date(now.getTime() + RESET_LINK_MINUTES * 60_000),
        },
      });
      const event = await enqueue(tx, person.companyId, 'staff.password_reset', { resetId: reset.id });
      await record(
        tx,
        actor,
        requestedBy ? 'auth.password_reset_sent_by_admin' : 'auth.password_reset_requested',
        'user',
        person.id,
        { resetId: reset.id, eventId: event.id },
      );
      return true;
    });
  }

  /** The open, unexpired request of an active person for this token, or null. */
  async findOpen(token: string, now = new Date()) {
    if (!validResetToken(token)) return null;
    const reset = await this.db.passwordReset.findUnique({
      where: { tokenHash: resetTokenHash(token) },
      include: { user: { select: { id: true, email: true, active: true, companyId: true, passwordHash: true } } },
    });
    return reset && !reset.usedAt && !reset.revokedAt && reset.expiresAt > now && reset.user.active ? reset : null;
  }

  async complete(token: string, password: string, now = new Date()) {
    const reset = await this.findOpen(token, now);
    if (!reset) throw new BadRequestException(EXPIRED);
    const problem = passwordProblem(password, reset.user.email);
    if (problem) throw new BadRequestException(problem);
    if (await verifyPassword(password, reset.user.passwordHash))
      throw new BadRequestException('Choose a password different from your current one.');
    const passwordHash = await hashPassword(password);
    return this.db.serial(async (tx) => {
      // Used once: a second completion of the same link finds it closed.
      const used = await tx.passwordReset.updateMany({
        where: { id: reset.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (!used.count) throw new BadRequestException(EXPIRED);
      await tx.user.update({ where: { id: reset.userId }, data: { passwordHash } });
      // Every session ends, so a stolen session does not outlive the new password. MFA settings are not touched.
      const sessions = await tx.session.deleteMany({ where: { userId: reset.userId } });
      await record(
        tx,
        { id: reset.userId, companyId: reset.companyId },
        'auth.password_reset_completed',
        'user',
        reset.userId,
        { resetId: reset.id, sessionsEnded: sessions.count, sentByAdministrator: !!reset.requestedById },
      );
      return { ok: true as const };
    });
  }
}

@ApiTags('Authentication')
@Controller('auth/password-reset')
export class PasswordResetController {
  private readonly limit = new SenderLimit();
  constructor(
    private readonly db: PrismaService,
    private readonly resets: PasswordResetService,
  ) {}

  @Public()
  @Post()
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Email a password reset link to an active staff member with this address; the answer is the same either way',
  })
  @ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: ['email'],
      properties: { email: { type: 'string', format: 'email', maxLength: 320 } },
    },
  })
  async request(@Body() body: unknown, @Req() req: Request) {
    this.limit.hit(`request:${sender(req)}`, RESET_REQUESTS_PER_SENDER);
    const { email } = parse(emailInput, body);
    const person = await this.db.user.findUnique({
      where: { email },
      select: { id: true, companyId: true, active: true },
    });
    if (person?.active) await this.resets.open(person, null);
    return { message: RESET_REQUEST_REPLY };
  }

  @Public()
  @Post('check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Whether a reset link still works (the page asks before showing the form)' })
  async check(@Body() body: unknown, @Req() req: Request) {
    this.limit.hit(`check:${sender(req)}`, RESET_CHECKS_PER_SENDER);
    const { token } = parse(tokenInput, body);
    return { valid: !!(await this.resets.findOpen(token)) };
  }

  @Public()
  @Post('complete')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Set a new password with a reset link; ends every session of the person' })
  async complete(@Body() body: unknown, @Req() req: Request) {
    this.limit.hit(`check:${sender(req)}`, RESET_CHECKS_PER_SENDER);
    const { token, password } = parse(completeInput, body);
    return this.resets.complete(token, password);
  }
}

@ApiTags('Team')
@Controller('users')
export class TeamPasswordResetController {
  private readonly passwords = new AttemptLimit(5);
  constructor(
    private readonly db: PrismaService,
    private readonly resets: PasswordResetService,
  ) {}

  /** An administrator sends a reset link to a team member; they confirm with their own password and see no password. */
  @Post(':id/password-reset')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: "Send a password reset link to a team member (ADMIN; confirmed with the administrator's own password)",
  })
  async send(@Req() req: AuthRequest, @Param('id') userId: string, @Body() body: unknown) {
    admin(req.actor);
    const target = await this.db.user.findFirst({
      where: { id: userId, companyId: req.actor.companyId },
      select: { id: true, role: true, companyId: true, active: true, email: true },
    });
    if (!target) throw new NotFoundException('Team member not found');
    const { currentPassword } = parse(adminInput, body);
    const right = await this.passwords.check(req.actor.id, async () => {
      const self = await this.db.user.findUniqueOrThrow({
        where: { id: req.actor.id },
        select: { passwordHash: true },
      });
      return verifyPassword(currentPassword, self.passwordHash);
    });
    if (!right) throw new ForbiddenException('Your password is not correct');
    const problem = resetTargetProblem(req.actor, target);
    if (problem) throw new ForbiddenException(problem);
    const queued = await this.resets.open(target, req.actor);
    if (!queued)
      throw new HttpException(
        'This team member was sent the most reset links allowed in an hour; try again later',
        429,
      );
    return { queued: true, to: target.email };
  }
}

@Module({
  controllers: [PasswordResetController, TeamPasswordResetController],
  providers: [PasswordResetService],
  exports: [PasswordResetService],
})
export class PasswordResetModule {}
