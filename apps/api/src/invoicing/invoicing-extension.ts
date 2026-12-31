import { Injectable, Logger, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, record } from '../common/prisma';
import { localDate } from '../time/time-policy';
import { createInvoicingReminders } from './invoicing-hooks';
import { generateInvoicingWindows, openEndedThrough, type Custom } from './invoicing-policy';

const SWEEP_INTERVAL_MS = 60 * 60_000;
const PLANS_PER_READ = 500;

/**
 * Plans with no end date: a calendar plan with no end date keeps a year of staff reminders ahead. Every hour each
 * such plan on an active job gains the windows that have come into that year, continuing from where its last window
 * ended and in the rule's rhythm from its start date. The run is the system's: reminders get the default assignee and
 * no creator, and each extension is audited on the job. Windows that would overlap other coverage of the job (a
 * manual or earlier period) are left out. Completed and archived jobs stop.
 */
@Injectable()
export class InvoicingExtensionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InvoicingExtensionService.name);
  private timer?: NodeJS.Timeout;
  private active?: Promise<unknown>;
  private lastSweep = 0;
  constructor(private readonly db: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      if (this.active || Date.now() - this.lastSweep < SWEEP_INTERVAL_MS) return;
      this.active = this.extendOnce()
        .catch(() => this.logger.warn('Invoicing plan extension failed; it is tried again next hour'))
        .finally(() => {
          this.active = undefined;
        });
    }, 60_000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }

  /** One pass, or one company's plans when `companyId` is given (tests and operators). Returns how many reminders it added. */
  async extendOnce(now = new Date(), companyId?: string) {
    this.lastSweep = Date.now();
    let added = 0,
      after = '';
    for (;;) {
      const plans = await this.db.jobInvoicingPlan.findMany({
        where: {
          id: { gt: after },
          mode: { in: ['MONTH_END', 'CUSTOM'] },
          endDate: null,
          startDate: { not: null },
          job: { status: 'ACTIVE' },
          ...(companyId ? { companyId } : {}),
        },
        select: { id: true },
        orderBy: { id: 'asc' },
        take: PLANS_PER_READ,
      });
      for (const { id } of plans) {
        try {
          added += await this.db.serial((tx) => extendPlan(tx, id, now));
        } catch (error) {
          this.logger.warn(`Invoicing plan ${id} was not extended: ${(error as Error).message.slice(0, 200)}`);
        }
      }
      if (plans.length < PLANS_PER_READ) return added;
      after = plans[plans.length - 1]!.id;
    }
  }
}

type Tx = Prisma.TransactionClient;
/** Adds the windows of one open-ended plan that are due within its year ahead; returns how many. */
export async function extendPlan(tx: Tx, planId: string, now: Date) {
  const plan = await tx.jobInvoicingPlan.findUnique({
    where: { id: planId },
    include: { job: { select: { status: true } } },
  });
  if (
    !plan ||
    plan.endDate ||
    !plan.startDate ||
    !['MONTH_END', 'CUSTOM'].includes(plan.mode) ||
    plan.job.status !== 'ACTIVE'
  )
    return 0;
  const today = localDate(now, plan.timeZone),
    through = openEndedThrough(plan.startDate, today);
  const mine = await tx.invoicingReminder.findMany({
    where: { companyId: plan.companyId, planId: plan.id, planVersion: plan.version, source: 'CALENDAR' },
    select: { dueDate: true, coverageEndDate: true },
  });
  const frontier =
    mine.reduce<string | null>(
      (latest, row) =>
        row.coverageEndDate && (!latest || row.coverageEndDate > latest) ? row.coverageEndDate : latest,
      null,
    ) ?? plan.startDate;
  const windows = generateInvoicingWindows(
    {
      mode: plan.mode as 'MONTH_END' | 'CUSTOM',
      startDate: plan.startDate,
      endDate: through,
      custom: (plan.custom ?? undefined) as Custom | undefined,
    },
    plan.timeZone,
    today,
    frontier,
    true,
  );
  if (!windows.length) return 0;
  // Other coverage of the job (manual periods, earlier plans) is never billed twice. Manual rows have no plan, hence the
  // explicit null branch (NOT over a null column is not true in SQL).
  const others = await tx.invoicingReminder.findMany({
    where: {
      companyId: plan.companyId,
      jobId: plan.jobId,
      coverage: 'PERIOD',
      state: { not: 'CANCELED' },
      OR: [{ planId: null }, { planId: { not: plan.id } }, { planVersion: { not: plan.version } }],
    },
    select: { periodStart: true, periodEnd: true },
  });
  const free = windows.filter(
    (window) => !others.some((row) => row.periodStart! < window.periodEnd && row.periodEnd! > window.periodStart),
  );
  if (!free.length) return 0;
  const system = { id: null, companyId: plan.companyId };
  await createInvoicingReminders(
    tx,
    system,
    free.map(({ past: _, ...window }) => ({
      ...window,
      jobId: plan.jobId,
      planId: plan.id,
      planVersion: plan.version,
      source: 'CALENDAR',
      sourceKey: `plan:${plan.id}:${plan.version}:${window.dueDate}`,
      coverage: 'PERIOD',
      coverageTimeZone: plan.timeZone,
    })),
  );
  await record(tx, system, 'invoicing.plan_extended', 'job', plan.jobId, {
    planId: plan.id,
    planVersion: plan.version,
    added: free.length,
    through: free[free.length - 1]!.dueDate,
  });
  return free.length;
}

@Module({ providers: [InvoicingExtensionService], exports: [InvoicingExtensionService] })
export class InvoicingExtensionModule {}
