import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Req,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthRequest } from './auth.module';
import { verifyPassword } from './password';
import { admin } from '../common/access';
import { enqueue, PrismaService, record } from '../common/prisma';
import { parse } from '../common/validation';
import { AttemptLimit } from '../common/attempt-limit';
import { resetTargetProblem } from './password-reset-policy';
import {
  looksLikeRecoveryCode,
  matchTotp,
  MFA_FAILURE_WINDOW_MINUTES,
  MFA_FAILURES_PER_WINDOW,
  MFA_SETUP_MINUTES,
  mfaKey,
  newRecoveryCodes,
  newTotpSecret,
  openSecret,
  otpauthUrl,
  recoveryCodeHash,
  sealSecret,
} from './mfa-policy';

type Db = PrismaService | Prisma.TransactionClient;
const passwordInput = z.object({ currentPassword: z.string().min(1, 'Enter your password').max(200) }).strict();
const codeInput = z.object({ code: z.string().trim().min(1, 'Enter the code').max(40) }).strict();
const passwordAndCode = z
  .object({
    currentPassword: z.string().min(1, 'Enter your password').max(200),
    code: z.string().trim().min(1, 'Enter a code from your authenticator app or a recovery code').max(40),
  })
  .strict();

/** The encryption key, or 503 when this server cannot keep MFA secrets (MFA_ENCRYPTION_KEY unset). */
export function requireMfaKey() {
  const key = mfaKey();
  if (!key)
    throw new ServiceUnavailableException(
      'Two-step sign-in is not available on this server yet. Ask your administrator.',
    );
  return key;
}

/**
 * Optional authenticator-app MFA. Nobody has it until they turn it on; turning it off, regenerating recovery codes
 * and an administrator's removal all need re-authentication.
 */
@Injectable()
export class MfaService {
  private readonly passwords = new AttemptLimit(5);
  private readonly codes = new AttemptLimit(5);
  constructor(private readonly db: PrismaService) {}

  /** Re-authentication with the person's own password: five wrong tries lock it for 15 minutes. */
  async stepUp(userId: string, password: string) {
    const right = await this.passwords.check(userId, async () => {
      const self = await this.db.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } });
      return verifyPassword(password, self.passwordHash);
    });
    if (!right) throw new ForbiddenException('Your password is not correct');
  }

  /** A change that needs a second factor, in one transaction: five wrong codes lock it for 15 minutes. */
  async withSecondFactor<T extends object>(
    userId: string,
    code: string,
    change: (tx: Prisma.TransactionClient, provedWith: 'totp' | 'recovery_code') => Promise<T>,
  ): Promise<T> {
    const result = await this.codes.check(userId, () =>
      this.db.serial(async (tx) => {
        const proof = await this.useSecondFactor(tx, userId, code);
        return proof ? change(tx, proof) : null;
      }),
    );
    if (!result) throw new BadRequestException('That code is not right');
    return result;
  }

  async enabled(userId: string, db: Db = this.db) {
    const row = await db.userMfa.findUnique({
      where: { userId },
      select: { secretSealed: true, enabledAt: true, lastUsedStep: true },
    });
    return row?.secretSealed && row.enabledAt ? row : null;
  }

  /**
   * Checks a second factor and records its use: a code from the app (a time step used once) or an unused recovery
   * code (used once). Returns how it was proven, or null.
   */
  async useSecondFactor(
    db: Db,
    userId: string,
    code: string,
    now = new Date(),
  ): Promise<'totp' | 'recovery_code' | null> {
    const row = await this.enabled(userId, db);
    if (!row) return null;
    if (/^\d[\d\s]*$/.test(code.trim())) {
      const secret = openSecret(row.secretSealed!, requireMfaKey(), userId);
      const step = matchTotp(secret, code, now, row.lastUsedStep);
      if (step === null) return null;
      // Only a later step moves it on, so two requests with the same code cannot both pass.
      const moved = await db.userMfa.updateMany({
        where: { userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
        data: { lastUsedStep: step },
      });
      return moved.count ? 'totp' : null;
    }
    if (!looksLikeRecoveryCode(code)) return null;
    const used = await db.mfaRecoveryCode.updateMany({
      where: { userId, codeHash: recoveryCodeHash(code), usedAt: null },
      data: { usedAt: now },
    });
    return used.count ? 'recovery_code' : null;
  }

  /**
   * Wrong codes across a person's recent sign-in steps: ten within 15 minutes pause the code step, so opening new
   * steps with the password never resets the count.
   */
  async codeStepPaused(userId: string, db: Db = this.db, now = new Date()) {
    const recent = await db.mfaChallenge.aggregate({
      where: { userId, createdAt: { gt: new Date(now.getTime() - MFA_FAILURE_WINDOW_MINUTES * 60_000) } },
      _sum: { attempts: true },
    });
    return (recent._sum.attempts ?? 0) >= MFA_FAILURES_PER_WINDOW;
  }

  recoveryCodesLeft(userId: string, db: Db = this.db) {
    return db.mfaRecoveryCode.count({ where: { userId, usedAt: null } });
  }

  /** New recovery codes replace the old ones; the plain codes are returned once and never stored. */
  async replaceRecoveryCodes(db: Db, userId: string) {
    const codes = newRecoveryCodes();
    await db.mfaRecoveryCode.deleteMany({ where: { userId } });
    await db.mfaRecoveryCode.createMany({ data: codes.map((code) => ({ userId, codeHash: recoveryCodeHash(code) })) });
    return codes;
  }

  /** Removes MFA completely (the person's own choice, or an administrator's exceptional recovery). */
  async remove(db: Db, userId: string) {
    await db.mfaChallenge.deleteMany({ where: { userId } });
    await db.mfaRecoveryCode.deleteMany({ where: { userId } });
    await db.userMfa.deleteMany({ where: { userId } });
  }
}

@ApiTags('Account security')
@Controller('account/mfa')
export class AccountMfaController {
  constructor(
    private readonly db: PrismaService,
    private readonly mfa: MfaService,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Whether your two-step sign-in (authenticator app) is on, and how many recovery codes are left',
  })
  async status(@Req() req: AuthRequest) {
    const row = await this.mfa.enabled(req.actor.id);
    return {
      enabled: !!row,
      enabledAt: row?.enabledAt ?? null,
      recoveryCodesLeft: row ? await this.mfa.recoveryCodesLeft(req.actor.id) : 0,
      available: !!mfaKey(),
    };
  }

  @Post('setup')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Start turning on two-step sign-in (confirmed with your password); returns the key for your authenticator app',
  })
  async setup(@Req() req: AuthRequest, @Body() body: unknown) {
    const { currentPassword } = parse(passwordInput, body);
    const key = requireMfaKey();
    await this.mfa.stepUp(req.actor.id, currentPassword);
    if (await this.mfa.enabled(req.actor.id)) throw new ConflictException('Two-step sign-in is already on');
    const now = new Date(),
      secret = newTotpSecret(),
      expiresAt = new Date(now.getTime() + MFA_SETUP_MINUTES * 60_000);
    const pendingSecretSealed = sealSecret(secret, key, req.actor.id);
    const company = await this.db.company.findUniqueOrThrow({
      where: { id: req.actor.companyId },
      select: { name: true },
    });
    await this.db.$transaction(async (tx) => {
      await tx.userMfa.upsert({
        where: { userId: req.actor.id },
        create: {
          userId: req.actor.id,
          companyId: req.actor.companyId,
          pendingSecretSealed,
          pendingExpiresAt: expiresAt,
          updatedAt: now,
        },
        update: { pendingSecretSealed, pendingExpiresAt: expiresAt, updatedAt: now },
      });
      await record(tx, req.actor, 'auth.mfa_setup_started', 'user', req.actor.id);
    });
    return { secret, otpauthUrl: otpauthUrl(`${company.name} (Open Fieldwork)`, req.actor.email, secret), expiresAt };
  }

  @Post('enable')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Finish turning on two-step sign-in with a code from the app; returns your recovery codes once',
  })
  async enable(@Req() req: AuthRequest, @Body() body: unknown) {
    const { code } = parse(codeInput, body);
    const key = requireMfaKey(),
      now = new Date();
    const row = await this.db.userMfa.findUnique({ where: { userId: req.actor.id } });
    if (row?.secretSealed) throw new ConflictException('Two-step sign-in is already on');
    if (!row?.pendingSecretSealed || !row.pendingExpiresAt || row.pendingExpiresAt <= now)
      throw new ConflictException('The setup expired. Start again.');
    const step = matchTotp(openSecret(row.pendingSecretSealed, key, req.actor.id), code, now);
    if (step === null)
      throw new BadRequestException(
        "That code is not right. Check that your phone's clock is correct and enter the newest code.",
      );
    return this.db.serial(async (tx) => {
      const turned = await tx.userMfa.updateMany({
        where: { userId: req.actor.id, secretSealed: null, pendingSecretSealed: row.pendingSecretSealed },
        data: {
          secretSealed: row.pendingSecretSealed,
          enabledAt: now,
          lastUsedStep: step,
          pendingSecretSealed: null,
          pendingExpiresAt: null,
          updatedAt: now,
        },
      });
      if (!turned.count) throw new ConflictException('The setup changed. Start again.');
      const recoveryCodes = await this.mfa.replaceRecoveryCodes(tx, req.actor.id);
      await record(tx, req.actor, 'auth.mfa_enabled', 'user', req.actor.id, { recoveryCodes: recoveryCodes.length });
      return { enabled: true, recoveryCodes };
    });
  }

  @Post('disable')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Turn off two-step sign-in (your password and a code from the app or a recovery code)' })
  async disable(@Req() req: AuthRequest, @Body() body: unknown) {
    const { currentPassword, code } = parse(passwordAndCode, body);
    await this.mfa.stepUp(req.actor.id, currentPassword);
    if (!(await this.mfa.enabled(req.actor.id))) throw new ConflictException('Two-step sign-in is already off');
    return this.mfa.withSecondFactor(req.actor.id, code, async (tx, provedWith) => {
      await this.mfa.remove(tx, req.actor.id);
      await record(tx, req.actor, 'auth.mfa_disabled', 'user', req.actor.id, { provedWith });
      return { enabled: false };
    });
  }

  @Post('recovery-codes')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Replace your recovery codes (your password and a code); the old codes stop working' })
  async regenerate(@Req() req: AuthRequest, @Body() body: unknown) {
    const { currentPassword, code } = parse(passwordAndCode, body);
    await this.mfa.stepUp(req.actor.id, currentPassword);
    if (!(await this.mfa.enabled(req.actor.id))) throw new ConflictException('Two-step sign-in is off');
    return this.mfa.withSecondFactor(req.actor.id, code, async (tx, provedWith) => {
      const recoveryCodes = await this.mfa.replaceRecoveryCodes(tx, req.actor.id);
      await record(tx, req.actor, 'auth.mfa_recovery_codes_replaced', 'user', req.actor.id, { provedWith });
      return { recoveryCodes };
    });
  }
}

@ApiTags('Team')
@Controller('users')
export class TeamMfaController {
  constructor(
    private readonly db: PrismaService,
    private readonly mfa: MfaService,
  ) {}

  /**
   * Exceptional recovery, kept apart from password reset: an administrator removes a member's two-step sign-in (for a
   * lost phone and lost recovery codes), confirmed with their own password, under the same rules as sending a reset
   * link. The member is signed out everywhere and told by email.
   */
  @Post(':id/mfa/remove')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      "Remove a team member's two-step sign-in for recovery (ADMIN; confirmed with the administrator's own password)",
  })
  async remove(@Req() req: AuthRequest, @Param('id') userId: string, @Body() body: unknown) {
    admin(req.actor);
    const target = await this.db.user.findFirst({
      where: { id: userId, companyId: req.actor.companyId },
      select: { id: true, role: true, companyId: true, active: true, email: true },
    });
    if (!target) throw new NotFoundException('Team member not found');
    const { currentPassword } = parse(passwordInput, body);
    await this.mfa.stepUp(req.actor.id, currentPassword);
    const problem = resetTargetProblem(req.actor, target);
    if (problem)
      throw new ForbiddenException(
        problem.replace(
          'Use Forgot password on the sign-in page to reset your own password',
          'Turn off your own two-step sign-in under Account security',
        ),
      );
    if (!(await this.mfa.enabled(target.id)))
      throw new ConflictException('This team member does not use two-step sign-in');
    return this.db.serial(async (tx) => {
      await this.mfa.remove(tx, target.id);
      const sessions = await tx.session.deleteMany({ where: { userId: target.id } });
      const event = await enqueue(tx, req.actor.companyId, 'staff.mfa_removed', {
        userId: target.id,
        removedById: req.actor.id,
      });
      await record(tx, req.actor, 'auth.mfa_removed_by_admin', 'user', target.id, {
        sessionsEnded: sessions.count,
        eventId: event.id,
      });
      return { removed: true, to: target.email };
    });
  }
}

@Module({ controllers: [AccountMfaController, TeamMfaController], providers: [MfaService], exports: [MfaService] })
export class MfaModule {}
