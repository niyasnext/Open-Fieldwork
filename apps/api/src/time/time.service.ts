import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { categoryDescription, categoryIcon, detailsAllowed } from './time-category-details';
import { Prisma, TimeEntry } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { accessibleJob, Actor, admin, office } from '../common/access';
import { effectivePermissions, nameAndAddressOnly } from '../common/permissions';
// Field users and office users without "everyone's timesheets" manage only their own time.
const ownOnly = (actor: Actor) =>
  actor.role === 'FIELD' || (actor.role === 'OFFICE' && effectivePermissions(actor).timesheets !== 'ALL');
import { offlineAudit } from '../common/offline';
import { PrismaService, record } from '../common/prisma';
import { date, id, parse } from '../common/validation';
import {
  ActivityInput,
  calendarDate,
  deleteInput,
  editInput,
  manualInput,
  reviewInput,
  startInput,
  stopInput,
  version,
} from './time-input';
import {
  addDays,
  addTotal,
  builtInCategories,
  clippedSeconds,
  emptyTotals,
  localMidnight,
  mandatoryCategories,
  offlineInstant,
  periodDays,
  seconds,
  validateInterval,
} from './time-policy';
import { assertVersion, expenseSelections, safeTotal } from '../expenses/expense-policy';
import { expenseSnapshot } from '../expenses/expense-access';

const include = {
  user: { select: { id: true, name: true } },
  job: { select: { id: true, number: true, title: true } },
  assessment: { select: { id: true, request: { select: { id: true, title: true } } } },
  // Where the timer started and stopped (when recorded).
  waypoints: {
    select: { kind: true, latitude: true, longitude: true, accuracyMeters: true, capturedAt: true },
    orderBy: { kind: 'asc' as const },
  },
} satisfies Prisma.TimeEntryInclude;
type Entry = Prisma.TimeEntryGetPayload<{ include: typeof include }>;
type Tx = Prisma.TransactionClient;
type Replay = {
  entryId?: string;
  stoppedEntryId?: string | null;
  updatedCount?: number;
  throughDate?: string;
  userIds?: string[];
  batchId?: string;
  includeTime?: boolean;
  paidExpenseCount?: number;
  paidExpenseCents?: number;
  timeEntryIds?: string[];
  expenseIds?: string[];
  timeCostCents?: number;
  payableSeconds?: number;
  confirmedAt?: string;
};
const payrollInput = reviewInput.extend({
  includeTime: z.boolean().default(true),
  expenses: expenseSelections.default([]),
});
const json = (value: unknown): Prisma.InputJsonObject => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
// The audit keeps no locations (they stay on the entry only).
const snapshot = (entry: TimeEntry & { waypoints?: unknown }) => {
  const { waypoints: _waypoints, ...rest } = entry;
  return json(rest);
};
/** Audit metadata for a timer change made offline (the device time it was tapped). */
const offlineNote = offlineAudit;
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => !['hourlyCostCents', 'costCents'].includes(key))
        .map(([key, child]) => [key, redact(child)]),
    );
  return value;
}
@Injectable()
export class TimeService {
  constructor(private readonly db: PrismaService) {}
  private own(actor: Actor, userId?: string) {
    if (ownOnly(actor) && userId && userId !== actor.id)
      throw new ForbiddenException(
        actor.role === 'FIELD' ? 'You can only manage your own time' : "Everyone's timesheets permission required",
      );
    return userId ?? actor.id;
  }
  private async employee(tx: Tx, actor: Actor, userId: string, active = false) {
    this.own(actor, userId);
    const employee = await tx.user.findFirst({
      where: { id: userId, companyId: actor.companyId, ...(active ? { active: true } : {}) },
    });
    if (!employee) throw new NotFoundException('Employee not found');
    return employee;
  }
  private async defaults(tx: Tx, companyId: string) {
    for (const [code, name] of builtInCategories) {
      await tx.timeCategory.upsert({
        where: { companyId_code: { companyId, code } },
        update: {},
        create: { companyId, code, name, builtIn: true, payable: code !== 'BREAK' },
      });
    }
  }
  async categories(actor: Actor) {
    return this.db.serial(async (tx) => {
      await this.defaults(tx, actor.companyId);
      return tx.timeCategory.findMany({
        where: { companyId: actor.companyId },
        orderBy: [{ builtIn: 'desc' }, { createdAt: 'asc' }],
      });
    });
  }
  async createCategory(actor: Actor, body: unknown) {
    office(actor); // The route also needs everyone's timesheets.
    // A custom label may also have a description and an icon.
    const input = parse(
      z
        .object({
          name: z.string().trim().min(1).max(80),
          description: categoryDescription.nullable().optional(),
          icon: categoryIcon.nullable().optional(),
        })
        .strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      if ((await tx.timeCategory.count({ where: { companyId: actor.companyId, builtIn: false } })) >= 6)
        throw new ConflictException('Maximum six custom timer categories; rename or reactivate an existing category');
      const result = await tx.timeCategory.create({
        data: {
          companyId: actor.companyId,
          code: `CUSTOM_${randomUUID()}`,
          name: input.name,
          description: input.description ?? null,
          icon: input.icon ?? null,
        },
      });
      await record(tx, actor, 'time.category.created', 'timeCategory', result.id, { after: json(result) });
      return result;
    });
  }
  async editCategory(actor: Actor, categoryId: string, body: unknown) {
    office(actor); // The route also needs everyone's timesheets.
    const input = parse(
      z
        .object({
          version,
          name: z.string().trim().min(1).max(80).optional(),
          active: z.boolean().optional(),
          description: categoryDescription.nullable().optional(),
          icon: categoryIcon.nullable().optional(),
        })
        .strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      const before = await tx.timeCategory.findFirst({ where: { id: categoryId, companyId: actor.companyId } });
      if (!before) throw new NotFoundException('Category not found');
      this.checkVersion(before, input.version);
      if (input.name !== undefined && before.builtIn && !['OFFICE', 'SUPPLIES'].includes(before.code))
        throw new BadRequestException('This system category cannot be renamed');
      if (input.active === false && mandatoryCategories.has(before.code))
        throw new BadRequestException('Work and General categories are always enabled');
      if (!detailsAllowed(before, input))
        throw new BadRequestException('Only custom activities have a description and an icon');
      const result = await tx.timeCategory.update({
        where: { id: categoryId },
        data: {
          name: input.name,
          active: input.active,
          description: input.description,
          icon: input.icon,
          version: { increment: 1 },
        },
      });
      await record(tx, actor, 'time.category.updated', 'timeCategory', categoryId, {
        before: json(before),
        after: json(result),
      });
      return result;
    });
  }
  private async settingsIn(tx: Tx, companyId: string) {
    const company = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
    const setting = await tx.timeSettings.findUnique({ where: { companyId } });
    return {
      weekStartsOn: setting?.weekStartsOn ?? 1,
      displayFormat: setting?.displayFormat ?? ('HOURS_MINUTES' as const),
      recordTimerLocation: setting?.recordTimerLocation ?? false,
      version: setting?.version ?? 0,
      timeZone: company.timeZone,
    };
  }
  settings(actor: Actor) {
    return this.db.$transaction((tx) => this.settingsIn(tx, actor.companyId));
  }
  async editSettings(actor: Actor, body: unknown) {
    office(actor); // The route also needs everyone's timesheets.
    const input = parse(
      z
        .object({
          version: z.number().int().min(0),
          weekStartsOn: z.number().int().min(0).max(6).optional(),
          displayFormat: z.enum(['HOURS_MINUTES', 'DECIMAL']).optional(),
          recordTimerLocation: z.boolean().optional(),
        })
        .strict(),
      body,
    );
    return this.db.serial(async (tx) => {
      const before = await this.settingsIn(tx, actor.companyId);
      this.checkVersion(before, input.version);
      // Recording people's locations is an administrator's choice.
      if (
        input.recordTimerLocation !== undefined &&
        input.recordTimerLocation !== before.recordTimerLocation &&
        actor.role !== 'ADMIN'
      )
        throw new ForbiddenException('Only administrators can change whether timer locations are recorded');
      const data = {
        weekStartsOn: input.weekStartsOn ?? before.weekStartsOn,
        displayFormat: input.displayFormat ?? before.displayFormat,
        recordTimerLocation: input.recordTimerLocation ?? before.recordTimerLocation,
        version: before.version + 1,
      };
      await tx.timeSettings.upsert({
        where: { companyId: actor.companyId },
        create: { companyId: actor.companyId, ...data },
        update: data,
      });
      await record(tx, actor, 'time.settings.updated', 'company', actor.companyId, {
        before: json(before),
        after: json(data),
      });
      return { ...data, timeZone: before.timeZone };
    });
  }
  private checkVersion(entry: { version: number }, version: number) {
    if (entry.version !== version) throw new ConflictException('This record changed; refresh before editing');
  }
  private async activity(
    tx: Tx,
    actor: Actor,
    input: Pick<ActivityInput, 'categoryId' | 'jobId' | 'visitId' | 'assessmentId'>,
  ) {
    await this.defaults(tx, actor.companyId);
    let jobId = input.jobId ?? null;
    const visitId = input.visitId ?? null,
      assessmentId = input.assessmentId ?? null;
    if (assessmentId && (jobId || visitId))
      throw new BadRequestException('Assessment and job time are separate activities');
    // A user with client access at NAME_ADDRESS times their assigned work only, like field users.
    const assignedOnly = actor.role === 'FIELD' || nameAndAddressOnly(actor);
    if (visitId) {
      const visit = await tx.visit.findFirst({
        where: {
          id: visitId,
          companyId: actor.companyId,
          ...(assignedOnly ? { assignments: { some: { userId: actor.id } } } : {}),
        },
      });
      if (!visit || (jobId && jobId !== visit.jobId))
        throw new BadRequestException('Visit must belong to the job and be assigned to you');
      jobId = visit.jobId;
    }
    // Their assigned visit is all such a user needs: the jobs area itself stays off for them.
    if (jobId && !(visitId && nameAndAddressOnly(actor))) await accessibleJob(tx, actor, jobId);
    if (assessmentId) {
      const assessment = await tx.requestAssessment.findFirst({
        where: {
          id: assessmentId,
          companyId: actor.companyId,
          ...(assignedOnly ? { assignments: { some: { userId: actor.id } } } : {}),
        },
        select: { request: { select: { approvalPending: true } } },
      });
      if (!assessment) throw new BadRequestException('Assessment is not accessible');
      // No time is tracked on a booking until it is accepted.
      if (assessment.request.approvalPending)
        throw new ConflictException({ code: 'BOOKING_PENDING', message: 'This booking is awaiting approval' });
    }
    const expected = visitId ? 'VISIT' : assessmentId ? 'ASSESSMENT' : jobId ? 'JOB' : 'GENERAL';
    const category = await tx.timeCategory.findFirst({
      where: {
        companyId: actor.companyId,
        ...(input.categoryId ? { id: input.categoryId } : { code: expected }),
        active: true,
      },
    });
    if (!category) throw new BadRequestException('Category is unavailable');
    if (
      (mandatoryCategories.has(category.code) && category.code !== expected) ||
      (!mandatoryCategories.has(category.code) && (jobId || visitId || assessmentId))
    )
      throw new BadRequestException('Category does not match the selected activity');
    return {
      jobId,
      visitId,
      assessmentId,
      categoryId: category.id,
      categoryCode: category.code,
      categoryName: category.name,
      payable: category.payable,
    };
  }
  private async entry(tx: Tx, actor: Actor, entryId: string) {
    const entry = await tx.timeEntry.findFirst({
      where: { id: entryId, companyId: actor.companyId, ...(ownOnly(actor) ? { userId: actor.id } : {}) },
      include,
    });
    if (!entry) throw new NotFoundException('Time entry not found');
    return entry;
  }
  private safe(entry: Entry, actor: Actor, now = new Date()) {
    const isRunning = !entry.endedAt && !entry.deletedAt;
    const owner = !ownOnly(actor) || entry.userId === actor.id;
    // An office user limited to timers changes no entry by hand.
    const timersOnly = actor.role === 'OFFICE' && effectivePermissions(actor).timesheets === 'TIMERS';
    const editable =
      owner &&
      !timersOnly &&
      !entry.deletedAt &&
      entry.status !== 'PAID' &&
      (!ownOnly(actor) || entry.status === 'UNAPPROVED');
    const { hourlyCostCents, ...rest } = entry;
    return {
      ...rest,
      isRunning,
      elapsedSeconds: entry.endedAt ? entry.durationSeconds : seconds(entry.startedAt, now),
      canEdit: !!editable,
      canDelete: !!(
        owner &&
        !timersOnly &&
        !entry.deletedAt &&
        !isRunning &&
        (entry.status === 'PAID' ? actor.role === 'ADMIN' : editable)
      ),
      canStop: !!(owner && isRunning),
      ...(actor.role === 'FIELD'
        ? {}
        : {
            hourlyCostCents,
            costCents:
              !entry.deletedAt && entry.endedAt && entry.payable
                ? Math.round((entry.durationSeconds * hourlyCostCents) / 3600)
                : 0,
          }),
    };
  }
  private async overlap(tx: Tx, actor: Actor, userId: string, start: Date, end: Date | null, excludeId?: string) {
    if (end && end.getTime() === start.getTime()) return;
    const overlap = await tx.timeEntry.findFirst({
      where: {
        companyId: actor.companyId,
        userId,
        deletedAt: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
        ...(end ? { startedAt: { lt: end } } : {}),
        OR: [
          { endedAt: null },
          // An exact zero-length stopped timer occupies no interval. Sub-second
          // positive intervals still block overlaps even when stored seconds are 0.
          { AND: [{ endedAt: { gt: start } }, { endedAt: { gt: tx.timeEntry.fields.startedAt } }] },
        ],
      },
    });
    if (overlap) throw new ConflictException('Time entry overlaps existing tracked time');
  }
  private async replay(tx: Tx, actor: Actor, action: string, input: object, key?: string) {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ actor: actor.id, action, input }))
      .digest('hex');
    if (!key) return { fingerprint, result: null };
    const existing = await tx.timeMutation.findUnique({
      where: { companyId_key: { companyId: actor.companyId, key } },
    });
    if (existing && existing.fingerprint !== fingerprint)
      throw new ConflictException('Idempotency key already used for a different operation');
    return { fingerprint, result: existing ? (existing.result as Replay) : null };
  }
  private async remember(tx: Tx, actor: Actor, key: string | undefined, fingerprint: string, result: Replay) {
    if (key)
      await tx.timeMutation.create({ data: { companyId: actor.companyId, key, fingerprint, result: json(result) } });
  }
  async active(actor: Actor, raw: unknown) {
    const input = parse(z.object({ userId: id.optional() }).strict(), raw);
    const userId = this.own(actor, input.userId);
    return this.db.$transaction(async (tx) => {
      await this.employee(tx, actor, userId);
      const entry = await tx.timeEntry.findFirst({
        where: { companyId: actor.companyId, userId, endedAt: null, deletedAt: null },
        include,
      });
      const now = new Date();
      return { serverNow: now, entry: entry ? this.safe(entry, actor, now) : null };
    });
  }
  async start(actor: Actor, body: unknown) {
    const input = parse(startInput, body),
      userId = this.own(actor, input.userId);
    return this.db.serial(async (tx) => {
      const replay = await this.replay(tx, actor, 'start', input, input.idempotencyKey);
      if (replay.result?.entryId)
        return {
          serverNow: new Date(),
          entry: this.safe(await this.entry(tx, actor, replay.result.entryId), actor),
          stoppedEntry: replay.result.stoppedEntryId
            ? this.safe(await this.entry(tx, actor, replay.result.stoppedEntryId), actor)
            : null,
        };
      const employee = await this.employee(tx, actor, userId, true);
      const activity = await this.activity(tx, actor, input);
      // Only a break has a length for its reminder.
      if (input.breakMinutes != null && activity.categoryCode !== 'BREAK')
        throw new BadRequestException('A reminder length is only for breaks');
      const active = await tx.timeEntry.findFirst({
        where: { companyId: actor.companyId, userId, endedAt: null, deletedAt: null },
        include,
      });
      if ((active?.id ?? null) !== input.expectedActiveId)
        throw new ConflictException('Active timer changed; refresh before switching');
      // A start or switch made offline keeps the time it was tapped (never before the timer it replaces).
      const serverNow = new Date();
      const tapped = offlineInstant(input.clientAt, serverNow);
      const now = new Date(Math.max(tapped?.getTime() ?? serverNow.getTime(), active?.startedAt.getTime() ?? 0));
      const offline = offlineNote(input.clientAt);
      if (input.location) await this.locationAllowed(tx, actor, userId, input.location, serverNow);
      let stopped = active ? await this.close(tx, actor, active, now, offline) : null;
      await this.overlap(tx, actor, userId, now, null);
      let entry = await tx.timeEntry.create({
        data: {
          companyId: actor.companyId,
          userId,
          ...activity,
          startedAt: now,
          endedAt: null,
          durationSeconds: 0,
          durationMinutes: 0,
          hourlyCostCents: employee.hourlyCostCents,
          note: input.note,
          source: 'TIMER',
          breakMinutes: input.breakMinutes ?? null,
        },
        include,
      });
      await record(tx, actor, 'time.started', 'timeEntry', entry.id, {
        before: null,
        after: snapshot(entry),
        ...offline,
      });
      // One place for the switch: where the stopped timer ended and the new one began.
      if (input.location) {
        if (stopped) {
          await this.waypoint(tx, actor.companyId, stopped.id, 'STOP', input.location);
          stopped = await this.entry(tx, actor, stopped.id);
        }
        await this.waypoint(tx, actor.companyId, entry.id, 'START', input.location);
        entry = await this.entry(tx, actor, entry.id);
      }
      await this.remember(tx, actor, input.idempotencyKey, replay.fingerprint, {
        entryId: entry.id,
        stoppedEntryId: stopped?.id ?? null,
      });
      const reported = new Date(Math.max(serverNow.getTime(), now.getTime()));
      return {
        serverNow: reported,
        entry: this.safe(entry, actor, reported),
        stoppedEntry: stopped ? this.safe(stopped, actor, reported) : null,
      };
    });
  }
  /** A location is taken only when the company records them, only for the person's own timer (it is where their device is), and from a recent moment (as offline changes). */
  private async locationAllowed(tx: Tx, actor: Actor, userId: string, location: { capturedAt: string }, now: Date) {
    const settings = await tx.timeSettings.findUnique({
      where: { companyId: actor.companyId },
      select: { recordTimerLocation: true },
    });
    if (!settings?.recordTimerLocation) throw new BadRequestException('This company does not record timer locations');
    if (userId !== actor.id) throw new BadRequestException('A location is recorded only with your own timer');
    offlineInstant(location.capturedAt, now);
  }
  private async waypoint(
    tx: Tx,
    companyId: string,
    entryId: string,
    kind: 'START' | 'STOP',
    location: { latitude: number; longitude: number; accuracyMeters: number; capturedAt: string },
  ) {
    await tx.timeWaypoint.create({
      data: {
        companyId,
        entryId,
        kind,
        latitude: Math.round(location.latitude * 1e6) / 1e6,
        longitude: Math.round(location.longitude * 1e6) / 1e6,
        accuracyMeters: Math.round(location.accuracyMeters * 10) / 10,
        capturedAt: new Date(Math.min(Date.parse(location.capturedAt), Date.now())),
      },
    });
  }
  private async close(tx: Tx, actor: Actor, before: Entry, end: Date, offline: ReturnType<typeof offlineNote> = {}) {
    const durationSeconds = seconds(before.startedAt, end);
    const entry = await tx.timeEntry.update({
      where: { id: before.id },
      data: {
        endedAt: end,
        durationSeconds,
        durationMinutes: Math.round(durationSeconds / 60),
        version: { increment: 1 },
      },
      include,
    });
    await record(tx, actor, 'time.stopped', 'timeEntry', entry.id, {
      before: snapshot(before),
      after: snapshot(entry),
      ...offline,
    });
    return entry;
  }
  async stop(actor: Actor, entryId: string, body: unknown) {
    const input = parse(stopInput, body);
    return this.db.serial(async (tx) => {
      const replay = await this.replay(tx, actor, 'stop', { entryId, ...input }, input.idempotencyKey);
      let entry = await this.entry(tx, actor, entryId);
      const serverNow = new Date(Math.max(Date.now(), entry.startedAt.getTime()));
      if (!replay.result) {
        if (entry.deletedAt) throw new ConflictException('Entry was deleted');
        // A stop made offline ends the timer when it was tapped (never before it started).
        const tapped = offlineInstant(input.clientAt, new Date());
        const end = new Date(Math.max(tapped?.getTime() ?? serverNow.getTime(), entry.startedAt.getTime()));
        if (!entry.endedAt) {
          if (input.location) await this.locationAllowed(tx, actor, entry.userId, input.location, new Date());
          entry = await this.close(tx, actor, entry, end, offlineNote(input.clientAt));
          if (input.location) {
            await this.waypoint(tx, actor.companyId, entry.id, 'STOP', input.location);
            entry = await this.entry(tx, actor, entry.id);
          }
        }
        await this.remember(tx, actor, input.idempotencyKey, replay.fingerprint, { entryId });
      }
      return { serverNow, entry: this.safe(entry, actor, serverNow) };
    });
  }
  async manual(actor: Actor, body: unknown) {
    const input = parse(manualInput, body),
      userId = this.own(actor, input.userId);
    const start = new Date(input.startedAt),
      end = new Date(input.endedAt);
    validateInterval(start, end, true, new Date());
    return this.db.serial(async (tx) => {
      const replay = await this.replay(tx, actor, 'manual', input, input.idempotencyKey);
      if (replay.result?.entryId) return this.safe(await this.entry(tx, actor, replay.result.entryId), actor);
      const employee = await this.employee(tx, actor, userId, true);
      const activity = await this.activity(tx, actor, input);
      await this.overlap(tx, actor, userId, start, end);
      if (activity.categoryCode === 'BREAK')
        throw new BadRequestException('Create breaks with the Break timer; existing breaks can be edited');
      const durationSeconds = seconds(start, end);
      const entry = await tx.timeEntry.create({
        data: {
          companyId: actor.companyId,
          userId,
          ...activity,
          startedAt: start,
          endedAt: end,
          durationSeconds,
          durationMinutes: Math.round(durationSeconds / 60),
          hourlyCostCents: employee.hourlyCostCents,
          note: input.note,
          source: 'MANUAL',
        },
        include,
      });
      await record(tx, actor, 'time.recorded', 'timeEntry', entry.id, { before: null, after: snapshot(entry) });
      await this.remember(tx, actor, input.idempotencyKey, replay.fingerprint, { entryId: entry.id });
      return this.safe(entry, actor);
    });
  }
  async edit(actor: Actor, entryId: string, body: unknown) {
    const input = parse(editInput, body);
    return this.db.serial(async (tx) => {
      const before = await this.entry(tx, actor, entryId);
      this.checkVersion(before, input.version);
      if (!this.safe(before, actor).canEdit) throw new ForbiddenException('This entry cannot be edited');
      if (!before.endedAt && Object.keys(input).some((key) => !['version', 'note', 'startedAt'].includes(key)))
        throw new BadRequestException('Running timers permit only start time and notes edits');
      const now = new Date(),
        start = input.startedAt ? new Date(input.startedAt) : before.startedAt;
      const end = input.endedAt ? new Date(input.endedAt) : before.endedAt;
      const unchangedEndpoints =
        +start === +before.startedAt && (end?.getTime() ?? null) === (before.endedAt?.getTime() ?? null);
      if (end && !unchangedEndpoints) validateInterval(start, end, before.source === 'MANUAL', now);
      else if (start > now) throw new BadRequestException('Running timer cannot start in the future');
      const userId = input.userId ?? before.userId;
      const employee = await this.employee(tx, actor, userId, userId !== before.userId);
      const changedActivity = (['categoryId', 'jobId', 'visitId', 'assessmentId'] as const).some(
        (key) => input[key] !== undefined && input[key] !== before[key],
      );
      const activity = changedActivity
        ? await this.activity(tx, actor, {
            categoryId: input.categoryId,
            jobId: input.jobId !== undefined ? input.jobId : before.jobId,
            visitId: input.visitId !== undefined ? input.visitId : before.visitId,
            assessmentId: input.assessmentId !== undefined ? input.assessmentId : before.assessmentId,
          })
        : {};
      await this.overlap(tx, actor, userId, start, end, entryId);
      const durationSeconds = unchangedEndpoints ? before.durationSeconds : end ? seconds(start, end) : 0;
      // A break changed into another activity keeps no break length.
      const breakLength = 'categoryCode' in activity && activity.categoryCode !== 'BREAK' ? { breakMinutes: null } : {};
      const entry = await tx.timeEntry.update({
        where: { id: entryId },
        data: {
          ...activity,
          ...breakLength,
          userId,
          startedAt: start,
          endedAt: end,
          durationSeconds,
          durationMinutes: Math.round(durationSeconds / 60),
          note: input.note,
          hourlyCostCents: userId === before.userId ? before.hourlyCostCents : employee.hourlyCostCents,
          version: { increment: 1 },
        },
        include,
      });
      await record(tx, actor, 'time.updated', 'timeEntry', entryId, {
        before: snapshot(before),
        after: snapshot(entry),
      });
      return this.safe(entry, actor, now);
    });
  }
  async remove(actor: Actor, entryId: string, body: unknown) {
    const input = parse(deleteInput, body);
    return this.db.serial(async (tx) => {
      const replay = await this.replay(tx, actor, 'delete', { entryId, ...input }, input.idempotencyKey);
      const before = await this.entry(tx, actor, entryId);
      if (replay.result) return this.safe(before, actor);
      this.checkVersion(before, input.version);
      if (!this.safe(before, actor).canDelete)
        throw new ForbiddenException('This entry cannot be deleted; running timers must be stopped first');
      const entry = await tx.timeEntry.update({
        where: { id: entryId },
        data: { deletedAt: new Date(), deletedById: actor.id, version: { increment: 1 } },
        include,
      });
      await record(tx, actor, 'time.deleted', 'timeEntry', entryId, {
        before: snapshot(before),
        after: snapshot(entry),
      });
      await this.remember(tx, actor, input.idempotencyKey, replay.fingerprint, { entryId });
      return this.safe(entry, actor);
    });
  }
  async history(actor: Actor, entryId: string) {
    return this.db.$transaction(async (tx) => {
      await this.entry(tx, actor, entryId);
      const logs = await tx.auditLog.findMany({
        where: { companyId: actor.companyId, entityType: 'timeEntry', entityId: entryId },
        include: { actor: { select: { id: true, name: true } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      return {
        items: logs.map((log) => {
          const metadata = log.metadata as { before?: Prisma.JsonValue; after?: Prisma.JsonValue } | null;
          const transform = (value: unknown) => (actor.role === 'FIELD' ? redact(value) : value);
          return {
            id: log.id,
            action: log.action,
            createdAt: log.createdAt,
            actor: log.actor,
            before: transform(metadata?.before ?? null),
            after: transform(metadata?.after ?? null),
          };
        }),
      };
    });
  }
  async list(actor: Actor, query: unknown) {
    const input = parse(
      z
        .object({
          userId: id.optional(),
          jobId: id.optional(),
          from: date.optional(),
          to: date.optional(),
          includeDeleted: z.enum(['true', 'false']).optional(),
          limit: z.coerce.number().int().min(1).max(500).default(100),
          offset: z.coerce.number().int().min(0).max(1000000).default(0),
        })
        .strict(),
      query,
    );
    if (input.includeDeleted === 'true') office(actor);
    if (input.userId) this.own(actor, input.userId);
    if (input.from && input.to && new Date(input.from) >= new Date(input.to))
      throw new BadRequestException('from must precede to');
    const where: Prisma.TimeEntryWhereInput = {
      companyId: actor.companyId,
      ...(ownOnly(actor) ? { userId: actor.id } : input.userId ? { userId: input.userId } : {}),
      ...(input.jobId ? { jobId: input.jobId } : {}),
      ...(input.includeDeleted !== 'true' ? { deletedAt: null } : {}),
      ...(input.to ? { startedAt: { lt: input.to } } : {}),
      ...(input.from ? { OR: [{ endedAt: null }, { endedAt: { gt: input.from } }] } : {}),
    };
    const [entries, total] = await this.db.$transaction([
      this.db.timeEntry.findMany({
        where,
        include,
        orderBy: [{ startedAt: 'desc' }, { id: 'asc' }],
        take: input.limit,
        skip: input.offset,
      }),
      this.db.timeEntry.count({ where }),
    ]);
    return {
      entries: entries.map((entry) => this.safe(entry, actor)),
      total,
      limit: input.limit,
      offset: input.offset,
    };
  }
  async timesheet(actor: Actor, query: unknown) {
    const input = parse(
      z.object({ date: calendarDate, view: z.enum(['day', 'week']).default('week'), userId: id.optional() }).strict(),
      query,
    );
    if (input.userId) this.own(actor, input.userId);
    return this.db.$transaction(
      async (tx) => {
        const settings = await this.settingsIn(tx, actor.companyId),
          now = new Date();
        const days = periodDays(input.date, input.view, settings.weekStartsOn);
        const boundaries = [...days, addDays(days[days.length - 1]!, 1)].map((day) =>
          localMidnight(day, settings.timeZone),
        );
        const from = boundaries[0]!,
          to = boundaries[boundaries.length - 1]!;
        const userId = ownOnly(actor) ? actor.id : input.userId;
        if (userId) await this.employee(tx, actor, userId);
        const entries = await tx.timeEntry.findMany({
          where: {
            companyId: actor.companyId,
            ...(userId ? { userId } : {}),
            deletedAt: null,
            startedAt: { lt: to },
            OR: [{ endedAt: null }, { endedAt: { gt: from } }],
          },
          include,
          orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
        });
        const employees = await tx.user.findMany({
          where: {
            companyId: actor.companyId,
            ...(userId
              ? { id: userId }
              : { OR: [{ active: true }, { id: { in: [...new Set(entries.map((e) => e.userId))] } }] }),
          },
          select: { id: true, name: true },
          orderBy: { name: 'asc' },
        });
        const totals = emptyTotals();
        const users = employees.map((employee) => {
          const total = emptyTotals(),
            daily = days.map((day) => ({ date: day, ...emptyTotals() }));
          for (const entry of entries.filter((entry) => entry.userId === employee.id)) {
            daily.forEach((day, index) => {
              const duration = clippedSeconds(
                entry.startedAt,
                entry.endedAt ?? now,
                boundaries[index]!,
                boundaries[index + 1]!,
                entry.endedAt ? entry.durationSeconds : undefined,
              );
              addTotal(day, duration, entry.payable, !entry.endedAt);
              addTotal(total, duration, entry.payable, !entry.endedAt);
              addTotal(totals, duration, entry.payable, !entry.endedAt);
            });
          }
          return { ...employee, ...total, days: daily };
        });
        return {
          serverNow: now,
          timeZone: settings.timeZone,
          from,
          to,
          days,
          entries: entries.map((entry) => this.safe(entry, actor, now)),
          users,
          totals,
          settings,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async review(actor: Actor, body: unknown, payroll: boolean) {
    if (payroll) admin(actor);
    else office(actor);
    const input = payroll
      ? parse(payrollInput, body)
      : { ...parse(reviewInput, body), includeTime: true, expenses: [] as z.infer<typeof expenseSelections> };
    const includeTime = input.includeTime;
    const selected = input.expenses;
    // Preserve pre-expense payroll keys, including explicit default-equivalent requests.
    const fingerprintInput =
      includeTime && selected.length === 0
        ? { userIds: input.userIds, throughDate: input.throughDate, idempotencyKey: input.idempotencyKey }
        : input;
    return this.db.serial(async (tx) => {
      const replay = await this.replay(
        tx,
        actor,
        payroll ? 'payroll' : 'approve',
        fingerprintInput,
        input.idempotencyKey,
      );
      if (replay.result) return replay.result;
      for (const userId of input.userIds) await this.employee(tx, actor, userId);
      const settings = await this.settingsIn(tx, actor.companyId);
      const cutoff = localMidnight(addDays(input.throughDate, 1), settings.timeZone);
      const expenses = selected.length
        ? await tx.expense.findMany({
            where: { id: { in: selected.map((item) => item.id) }, companyId: actor.companyId },
          })
        : [];
      for (const item of selected) {
        const expense = expenses.find((row) => row.id === item.id);
        if (
          !expense ||
          expense.deletedAt ||
          expense.paidAt ||
          expense.amountCents <= 0 ||
          !expense.reimbursableToId ||
          !input.userIds.includes(expense.reimbursableToId)
        )
          throw new ConflictException(
            'Every selected expense must be a positive pending claim for a selected employee',
          );
        assertVersion(expense.version, item.version);
      }
      const entries = includeTime
        ? await tx.timeEntry.findMany({
            where: {
              companyId: actor.companyId,
              userId: { in: input.userIds },
              deletedAt: null,
              endedAt: { lte: cutoff },
              status: payroll ? { in: ['UNAPPROVED', 'APPROVED'] } : 'UNAPPROVED',
            },
            include,
            orderBy: { id: 'asc' },
          })
        : [];
      const now = new Date();
      const timeItems = entries.map((entry) => ({
        id: entry.id,
        userId: entry.userId,
        version: entry.version + 1,
        durationSeconds: entry.durationSeconds,
        payable: entry.payable,
        hourlyCostCents: entry.hourlyCostCents,
        costCents: safeTotal(entry.payable ? Math.round((entry.durationSeconds * entry.hourlyCostCents) / 3600) : 0),
      }));
      const timeCostCents = safeTotal(timeItems.reduce((sum, item) => sum + item.costCents, 0)),
        payableSeconds = safeTotal(timeItems.reduce((sum, item) => sum + (item.payable ? item.durationSeconds : 0), 0));
      const expenseItems = selected.map((item) => {
        const expense = expenses.find((row) => row.id === item.id)!;
        return {
          id: expense.id,
          userId: expense.reimbursableToId!,
          version: expense.version + 1,
          amountCents: expense.amountCents,
        };
      });
      const expenseCents = safeTotal(expenseItems.reduce((sum, item) => sum + item.amountCents, 0));
      const batch = payroll
        ? await tx.payrollBatch.create({
            data: {
              companyId: actor.companyId,
              actorId: actor.id,
              actorName: actor.name,
              idempotencyKey: input.idempotencyKey,
              throughDate: input.throughDate,
              cutoffAt: cutoff,
              includeTime,
              userIds: input.userIds,
              timeEntries: timeItems,
              expenseItems,
              timeCostCents,
              payableSeconds,
              expenseCents,
              createdAt: now,
            },
          })
        : null;
      for (const before of entries) {
        const entry = await tx.timeEntry.update({
          where: { id: before.id },
          data: {
            status: payroll ? 'PAID' : 'APPROVED',
            approvedAt: before.approvedAt ?? now,
            approvedById: before.approvedById ?? actor.id,
            ...(payroll ? { paidAt: now, paidById: actor.id } : {}),
            version: { increment: 1 },
          },
        });
        await record(tx, actor, payroll ? 'time.payroll.confirmed' : 'time.approved', 'timeEntry', entry.id, {
          before: snapshot(before),
          after: snapshot(entry),
        });
      }
      if (batch) {
        for (const before of expenses) {
          const after = await tx.expense.update({
            where: { id: before.id },
            data: { paidAt: now, paidById: actor.id, payrollBatchId: batch.id, version: { increment: 1 } },
          });
          await record(tx, actor, 'expense.reimbursement_confirmed', 'expense', before.id, {
            before: json(expenseSnapshot(before)),
            after: json(expenseSnapshot(after)),
            payrollBatchId: batch.id,
          });
        }
        await record(tx, actor, 'payroll.confirmed', 'payrollBatch', batch.id, {
          includeTime,
          timeEntryIds: entries.map((entry) => entry.id),
          expenseIds: expenseItems.map((item) => item.id),
          timeCostCents,
          expenseCents,
          throughDate: input.throughDate,
        });
      }
      const result = {
        updatedCount: entries.length,
        throughDate: input.throughDate,
        userIds: input.userIds,
        ...(batch
          ? {
              batchId: batch.id,
              includeTime,
              paidExpenseCount: expenses.length,
              paidExpenseCents: expenseCents,
              timeEntryIds: entries.map((entry) => entry.id),
              expenseIds: expenseItems.map((item) => item.id),
              timeCostCents,
              payableSeconds,
              confirmedAt: now.toISOString(),
            }
          : {}),
      };
      await this.remember(tx, actor, input.idempotencyKey, replay.fingerprint, result);
      return result;
    });
  }
}
