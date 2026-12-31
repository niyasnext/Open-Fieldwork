import { newInvoiceView } from '../operations/document-settings';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InvoicingReminder, Prisma } from '@prisma/client';
import { Actor, clientProperty, nextNumber, office } from '../common/access';
import { calculateMoney, MoneyLine } from '../common/money';
import { PrismaService, record } from '../common/prisma';
import { transferToInvoice } from '../operations/custom-fields';
import { parse } from '../common/validation';
import { billingRecipientsForProperties, excludedBillingRecipientsForProperties } from '../crm/contact-policy';
import { checklistCompletionStatus, ensureChecklistCompletion } from '../checklists/checklist-hooks';
import {
  coversVisit,
  previewFingerprint,
  reminderResolutions,
  resolveInvoicingReminders,
  validateReminderRefs,
} from '../invoicing/invoicing-billing';
import { json, Tx, visitCompletedInvoicing } from '../invoicing/invoicing-hooks';
import { localDate } from '../time/time-policy';
import {
  batchCreateSchema,
  BatchInput,
  batchInputSchema,
  batchLimits,
  ChargeTotals,
  sumChargeTotals,
} from './batch-policy';
import { addressSnapshot, fixedPeriodClaims, jobInvoiceWhere, lockBillingJobs, SourceAddress } from './billing-ledger';
import { periodsOverlap, priceVisitCycle } from './billing-pricing';
import { clientInvoiceJobs, clientInvoiceLimits, ClientInvoiceJob } from './client-invoicing';
import { applyQuoteDeposits } from './deposits';
import { dated, hasDate } from '../scheduling/visit-schedule';

const jobInclude = {
  property: true,
  lineItems: { orderBy: { position: 'asc' as const } },
  client: { include: { contacts: { include: { properties: true }, orderBy: { createdAt: 'asc' as const } } } },
};
const visitInclude = { lineItems: { orderBy: { position: 'asc' as const } }, invoiceVisit: true };
type BatchVisit = Prisma.VisitGetPayload<{ include: typeof visitInclude }>;
type PriceLine = MoneyLine & {
  totalCents: number;
  position: number;
  sourceVisitId: string | null;
  serviceDate: Date | null;
};
/** `taxName`/`taxComponents`, the job's named tax when the charge has the job's rate (as single-job billing does), else null. */
type Charge = ChargeTotals & {
  key: string;
  jobId: string;
  jobNumber: number;
  propertyId: string | null;
  serviceAddress: SourceAddress | null;
  kind: 'WHOLE_JOB' | 'PER_VISIT' | 'FIXED_PERIOD';
  taxBps: number;
  taxName: string | null;
  taxComponents: Prisma.JsonValue | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  visitIds: string[];
  lines: PriceLine[];
  reminders: InvoicingReminder[];
};
const priceLines = (
  lines: {
    name: string;
    quantity: { toString(): string };
    unitPriceCents: number;
    unitCostCents: number;
    taxable: boolean;
  }[],
) => lines.map((l) => ({ ...l, quantity: Number(l.quantity) }));
const chargeView = ({ lines: _, reminders: __, ...charge }: Charge) => charge;
const reasonMessage = (error: unknown) => (error instanceof Error ? error.message : 'Cannot prepare this source');

@Injectable()
export class BatchService {
  constructor(private readonly db: PrismaService) {}
  async options(
    actor: Actor,
    input: { clientId?: string; search?: string; dueOnly: boolean; limit: number; offset: number },
  ) {
    office(actor);
    return this.db.$transaction(
      async (tx) => {
        const company = await tx.company.findUniqueOrThrow({
          where: { id: actor.companyId },
          select: { timeZone: true },
        });
        const today = localDate(new Date(), company.timeZone);
        const filters: Prisma.JobWhereInput[] = [
          {
            OR: [
              {
                recurringRule: null,
                installments: { none: {} },
                invoices: { none: { status: { not: 'VOID' } } },
                invoiceJobs: { none: { invoice: { status: { not: 'VOID' } } } },
              },
              { recurringRule: { not: null }, billingBasis: { in: ['PER_VISIT', 'FIXED_PERIOD'] } },
            ],
          },
        ];
        if (input.dueOnly) filters.push({ invoicingReminders: { some: { state: 'OPEN', dueDate: { lte: today } } } });
        if (input.search)
          filters.push({
            OR: [
              { title: { contains: input.search, mode: 'insensitive' } },
              { client: { name: { contains: input.search, mode: 'insensitive' } } },
              ...(/^\d+$/.test(input.search) && Number(input.search) <= 2147483647
                ? [{ number: Number(input.search) }]
                : []),
            ],
          });
        const where: Prisma.JobWhereInput = {
          companyId: actor.companyId,
          status: { not: 'ARCHIVED' },
          ...(input.clientId ? { clientId: input.clientId } : {}),
          AND: filters,
        };
        const [total, rows] = await Promise.all([
          tx.job.count({ where }),
          tx.job.findMany({
            where,
            skip: input.offset,
            take: input.limit,
            orderBy: [{ number: 'desc' }, { id: 'asc' }],
            select: {
              id: true,
              number: true,
              title: true,
              status: true,
              clientId: true,
              propertyId: true,
              billingBasis: true,
              recurringRule: true,
              client: { select: { name: true } },
              _count: { select: { invoicingReminders: { where: { state: 'OPEN', dueDate: { lte: today } } } } },
            },
          }),
        ]);
        return {
          items: rows.map(({ client, recurringRule, _count, ...job }) => ({
            ...job,
            clientName: client.name,
            recurring: !!recurringRule,
            dueReminderCount: _count.invoicingReminders,
          })),
          total,
          limit: input.limit,
          offset: input.offset,
          hasMore: input.offset + rows.length < total,
          companyTimeZone: company.timeZone,
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  /** Client-profile chooser: Requires Invoicing and Action Required jobs with server-built selections. */
  async clientOptions(actor: Actor, clientId: string) {
    office(actor);
    return this.db.$transaction(
      async (tx) => {
        const client = await tx.client.findFirst({
          where: { id: clientId, companyId: actor.companyId },
          select: { id: true, name: true },
        });
        if (!client) throw new NotFoundException('Client not found');
        const company = await tx.company.findUniqueOrThrow({
            where: { id: actor.companyId },
            select: { timeZone: true },
          }),
          now = new Date(),
          today = localDate(now, company.timeZone);
        const { items, truncated } = await clientInvoiceJobs(tx, actor.companyId, client.id, today, now);
        return {
          client,
          items: items.slice(0, clientInvoiceLimits.items),
          truncated: truncated || items.length > clientInvoiceLimits.items,
          today,
          companyTimeZone: company.timeZone,
          limits: { jobs: batchLimits.jobs },
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
  async preview(actor: Actor, body: unknown) {
    office(actor);
    const input = parse(batchInputSchema, body);
    return this.db.$transaction(async (tx) => (await this.prepare(tx, actor, input)).view, {
      isolationLevel: 'RepeatableRead',
      timeout: 10000,
    });
  }
  async get(actor: Actor, id: string) {
    office(actor);
    const batch = await this.db.invoiceBatch.findFirst({
      where: { id, companyId: actor.companyId },
      select: { result: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');
    return batch.result;
  }

  private async prepare(tx: Tx, actor: Actor, input: BatchInput) {
    const company = await tx.company.findUniqueOrThrow({ where: { id: actor.companyId }, select: { timeZone: true } }),
      now = new Date(),
      today = localDate(now, company.timeZone);
    const jobs = await tx.job.findMany({
      where: { companyId: actor.companyId, id: { in: input.selections.map((s) => s.jobId) } },
      include: jobInclude,
      orderBy: { id: 'asc' },
    });
    if (jobs.length !== input.selections.length) throw new NotFoundException('Selected job not found');
    let clientJobs: Map<string, ClientInvoiceJob> | null = null;
    if (input.selectionMode === 'CLIENT_JOBS') {
      if (!(await tx.client.count({ where: { id: input.clientId, companyId: actor.companyId } })))
        throw new NotFoundException('Client not found');
      clientJobs = new Map(
        (
          await clientInvoiceJobs(
            tx,
            actor.companyId,
            input.clientId!,
            today,
            now,
            jobs.map((j) => j.id),
          )
        ).items.map((row) => [row.id, row]),
      );
    }
    const charges: Charge[] = [],
      reasons: { code: string; message: string; jobId?: string; visitId?: string }[] = [],
      facts: unknown[] = [];
    const visits: {
      id: string;
      jobId: string;
      startAt: Date;
      endAt: Date;
      status: string;
      reserved: boolean;
      selected: boolean;
      willComplete: boolean;
      checklist: Awaited<ReturnType<typeof checklistCompletionStatus>> | null;
    }[] = [];
    const completionWarnings: { visitId: string; requiresOverride: boolean }[] = [],
      completions: { id: string; completeAnyway: boolean; jobId: string }[] = [];
    const resolutions: { id: string; jobId: string; willResolve: boolean; reason: string | null }[] = [];
    const refsByJob = new Map<string, InvoicingReminder[]>();
    const fail = (code: string, message: string, jobId?: string, visitId?: string) =>
      reasons.push({ code, message, ...(jobId ? { jobId } : {}), ...(visitId ? { visitId } : {}) });
    for (const job of jobs) {
      const selection = input.selections.find((s) => s.jobId === job.id)!;
      const refs =
        selection.kind === 'FIXED_PERIOD'
          ? selection.periods.flatMap((p) => p.reminders ?? [])
          : (selection.reminders ?? []);
      const reminders = await validateReminderRefs(tx, actor, job.id, refs);
      refsByJob.set(job.id, reminders);
      // Unscheduled visits have no service date and are never billed.
      const allVisits = (
        await tx.visit.findMany({
          where: { companyId: actor.companyId, jobId: job.id },
          include: visitInclude,
          orderBy: [{ startAt: 'asc' }, { id: 'asc' }],
          take: 2001,
        })
      ).filter(dated);
      if (allVisits.length > 2000)
        throw new BadRequestException(
          'A batch source supports at most 2000 candidate visits; use individual billing for larger history',
        );
      const covered = allVisits.filter((v) => !reminders.length || reminders.some((r) => coversVisit(r, v)));
      const sourceAddress = job.property
        ? {
            name: job.property.name,
            address: job.property.address,
            city: job.property.city,
            postalCode: job.property.postalCode,
          }
        : null;
      const add = (
        kind: Charge['kind'],
        priced: ReturnType<typeof calculateMoney>,
        selected: BatchVisit[],
        periodStart: Date | null,
        periodEnd: Date | null,
        sourceReminders: InvoicingReminder[],
        attributedLines?: { sourceVisitId: string; serviceDate: Date }[],
      ) => {
        if (!priced.lineItems.length) throw new Error('Add source prices before billing');
        const { lineItems, ...totals } = priced;
        const named =
          priced.taxBps === job.taxBps && job.taxName
            ? { taxName: job.taxName, taxComponents: job.taxComponents ?? null }
            : { taxName: null, taxComponents: null };
        charges.push({
          ...named,
          key: previewFingerprint({
            jobId: job.id,
            kind,
            taxBps: priced.taxBps,
            periodStart,
            periodEnd,
            visits: selected.map((v) => v.id),
          }),
          jobId: job.id,
          jobNumber: job.number,
          propertyId: job.propertyId,
          serviceAddress: sourceAddress,
          kind,
          periodStart,
          periodEnd,
          visitIds: selected.map((v) => v.id),
          ...totals,
          lines: lineItems.map((l, i) => ({
            ...l,
            sourceVisitId: attributedLines?.[i]?.sourceVisitId ?? null,
            serviceDate: attributedLines?.[i]?.serviceDate ?? null,
          })),
          reminders: sourceReminders,
        });
      };
      facts.push({
        id: job.id,
        updatedAt: job.updatedAt,
        status: job.status,
        clientId: job.clientId,
        propertyId: job.propertyId,
        billingBasis: job.billingBasis,
        reminders: reminders.map((r) => ({ id: r.id, version: r.version })),
        visits: covered.map((v) => ({
          id: v.id,
          startAt: v.startAt,
          endAt: v.endAt,
          status: v.status,
          updatedAt: v.updatedAt,
          invoiceId: v.invoiceVisit?.invoiceId ?? null,
        })),
      });
      if (job.status === 'ARCHIVED') fail('JOB_ARCHIVED', 'Archived jobs cannot be invoiced', job.id);
      if (input.selectionMode !== 'EXPLICIT_JOBS' && reminders.some((r) => r.dueDate > today))
        fail('REMINDER_NOT_DUE', 'Selected reminder is not due in company timezone', job.id);
      if (clientJobs) {
        // Revalidated on every preview and create: a job that changed group, gained a due reminder or moved client is stale.
        const row = clientJobs.get(job.id),
          key = (list: { id: string; version: number }[]) =>
            list
              .map((r) => `${r.id}:${r.version}`)
              .sort()
              .join();
        facts.push({ clientJob: job.id, category: row?.category ?? null, due: key(row?.dueReminders ?? []) });
        if (job.clientId !== input.clientId) fail('CLIENT_MISMATCH', 'Choose jobs that belong to this client', job.id);
        else if (!row?.selection)
          fail(
            'CLIENT_JOB_NOT_ELIGIBLE',
            row?.unavailableReason ?? 'This job no longer requires invoicing or follow-up action',
            job.id,
          );
        else if (row.selection.kind !== selection.kind || key(row.dueReminders) !== key(reminders))
          fail('CLIENT_SELECTION_CHANGED', "This job's due reminders changed; choose jobs again", job.id);
      }
      try {
        if (selection.kind === 'ONE_OFF') {
          if (job.recurringRule) throw new Error('Select the recurring billing basis for this job');
          if (await tx.jobInstallment.count({ where: { jobId: job.id } }))
            throw new Error('This job is billed by its payment schedule; create its next installment from the job');
          if (await tx.invoice.count({ where: jobInvoiceWhere(actor.companyId, job.id) }))
            throw new Error('One-off job is already invoiced');
          if (reminders.some((r) => r.coverage !== 'JOB'))
            throw new Error('One-off billing requires whole-job reminder coverage');
          add(
            'WHOLE_JOB',
            calculateMoney(priceLines(job.lineItems), job.taxBps, job.discountCents, job.discountBps),
            [],
            null,
            null,
            reminders,
          );
          resolutions.push(
            ...reminderResolutions(reminders, 'MANUAL', false, allVisits, [], null, null).map((r) => ({
              ...r,
              jobId: job.id,
            })),
          );
        } else if (selection.kind === 'PER_VISIT') {
          if (!job.recurringRule || job.billingBasis !== 'PER_VISIT')
            throw new Error('Job is not configured for per-visit billing');
          const ids =
            selection.visitIds ?? covered.filter((v) => v.status === 'COMPLETED' && !v.invoiceVisit).map((v) => v.id);
          const selected = covered.filter((v) => ids.includes(v.id)),
            actions = selection.completeVisits ?? [];
          if (selected.length !== ids.length)
            throw new BadRequestException('Selected visits must belong to this job and reminder coverage');
          for (const visit of covered) {
            const selectedVisit = ids.includes(visit.id),
              action = actions.find((a) => a.id === visit.id),
              unfinished = ['SCHEDULED', 'IN_PROGRESS'].includes(visit.status);
            const checklist =
              selectedVisit && unfinished
                ? await checklistCompletionStatus(tx, actor.companyId, { visitId: visit.id })
                : null;
            if (selectedVisit && unfinished) {
              const checklistVersions = await tx.checklistInstance.findMany({
                where: { companyId: actor.companyId, visitId: visit.id },
                select: { id: true, version: true, templateRevisionId: true },
              });
              facts.push({ visitId: visit.id, checklistVersions });
              completionWarnings.push({ visitId: visit.id, requiresOverride: !checklist!.complete });
              if (!action)
                fail(
                  'COMPLETION_REQUIRED',
                  'Explicitly confirm completion of the selected unfinished visit',
                  job.id,
                  visit.id,
                );
              else if (!checklist!.complete && !action.completeAnyway)
                fail(
                  'CHECKLIST_INCOMPLETE',
                  'Required checklist answers are missing; an explicit override is required',
                  job.id,
                  visit.id,
                );
            }
            if (action && !unfinished)
              fail('COMPLETION_CHANGED', 'Visit is no longer unfinished; preview a new selection', job.id, visit.id);
            if (action && unfinished) completions.push({ ...action, jobId: job.id });
            visits.push({
              id: visit.id,
              jobId: job.id,
              startAt: visit.startAt,
              endAt: visit.endAt,
              status: visit.status,
              reserved: !!visit.invoiceVisit,
              selected: selectedVisit,
              willComplete: !!action && unfinished,
              checklist,
            });
          }
          if (!selected.length) throw new Error('Select at least one unbilled visit');
          if (selected.length > 52) throw new Error('Select at most 52 visits per job');
          if (selected.some((v) => v.status === 'CANCELLED' || v.invoiceVisit))
            throw new Error('Cancelled or already reserved visits cannot be invoiced');
          const rates = [...new Set(selected.map((v) => v.taxBps))].sort((a, b) => a - b);
          for (const rate of rates) {
            const subset = selected.filter((v) => v.taxBps === rate);
            const priced = priceVisitCycle(
              subset.map((v) => ({
                id: v.id,
                startAt: v.startAt,
                taxBps: v.taxBps,
                lineItems: priceLines(v.lineItems),
              })),
              job.discountCents,
              job.discountBps,
            );
            add('PER_VISIT', priced, subset, null, null, reminders, priced.lineItems);
          }
          const simulated = allVisits.map((v) => ({
            ...v,
            status: actions.some((a) => a.id === v.id) ? 'COMPLETED' : v.status,
          }));
          resolutions.push(
            ...reminderResolutions(reminders, 'PER_VISIT', true, simulated, ids, null, null).map((r) => ({
              ...r,
              jobId: job.id,
            })),
          );
        } else {
          if (!job.recurringRule || job.billingBasis !== 'FIXED_PERIOD')
            throw new Error('Job is not configured for fixed-period billing');
          const prior = await fixedPeriodClaims(tx, actor.companyId, job.id);
          for (const [index, period] of selection.periods.entries()) {
            const start = new Date(period.periodStart),
              end = new Date(period.periodEnd),
              periodRefs = reminders.filter((r) => period.reminders?.some((ref) => ref.id === r.id));
            if (
              periodRefs.some(
                (r) =>
                  r.coverage !== 'PERIOD' ||
                  r.periodStart?.getTime() !== start.getTime() ||
                  r.periodEnd?.getTime() !== end.getTime(),
              )
            )
              throw new Error('Fixed period must exactly match each referenced reminder');
            if (
              prior.some(
                (p) => p.periodStart && p.periodEnd && periodsOverlap(start, end, p.periodStart, p.periodEnd),
              ) ||
              selection.periods
                .slice(0, index)
                .some((p) => periodsOverlap(start, end, new Date(p.periodStart), new Date(p.periodEnd)))
            )
              throw new Error('Fixed period overlaps an existing or selected charge');
            const selected = allVisits.filter((v) => v.status === 'COMPLETED' && v.startAt >= start && v.startAt < end);
            if (selected.some((v) => v.invoiceVisit))
              throw new Error('A visit in the fixed period is already reserved');
            add(
              'FIXED_PERIOD',
              calculateMoney(priceLines(job.lineItems), job.taxBps, job.discountCents, job.discountBps),
              selected,
              start,
              end,
              periodRefs,
            );
            resolutions.push(
              ...reminderResolutions(
                periodRefs,
                'FIXED_PERIOD',
                true,
                allVisits,
                selected.map((v) => v.id),
                start,
                end,
              ).map((r) => ({ ...r, jobId: job.id })),
            );
          }
          const selectedIds = new Set(charges.filter((c) => c.jobId === job.id).flatMap((c) => c.visitIds));
          for (const visit of covered)
            visits.push({
              id: visit.id,
              jobId: job.id,
              startAt: visit.startAt,
              endAt: visit.endAt,
              status: visit.status,
              reserved: !!visit.invoiceVisit,
              selected: selectedIds.has(visit.id),
              willComplete: false,
              checklist: null,
            });
          if (selectedIds.size > 52) throw new Error('Select periods with at most 52 completed visits per job');
        }
      } catch (error) {
        if (error instanceof BadRequestException) throw error;
        fail('SOURCE_INELIGIBLE', reasonMessage(error), job.id);
      }
    }
    // one invoice per client and tax identity (rate, name and components); an unnamed rate keeps its old key.
    const groupKey = (c: Charge) =>
      `${jobs.find((j) => j.id === c.jobId)!.clientId}:${c.taxBps}${c.taxName === null ? '' : `:${JSON.stringify([c.taxName, c.taxComponents])}`}`;
    const groups = [...new Set(charges.map(groupKey))].sort().map((key) => {
      const selected = charges.filter((c) => groupKey(c) === key),
        client = jobs.find((j) => j.id === selected[0].jobId)!.client;
      const sourceJobs = [
        ...new Map(
          selected.map((c) => [
            c.jobId,
            { id: c.jobId, number: c.jobNumber, propertyId: c.propertyId, serviceAddress: c.serviceAddress },
          ]),
        ).values(),
      ];
      const propertyIds = sourceJobs.map((j) => j.propertyId);
      let totals: ChargeTotals = { subtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 0 };
      try {
        totals = sumChargeTotals(selected);
      } catch (error) {
        fail('AMOUNT_LIMIT', reasonMessage(error));
      }
      const lineItems = selected.flatMap((c) =>
        c.lines.map((l) => ({
          chargeKey: c.key,
          jobId: c.jobId,
          jobNumber: c.jobNumber,
          name: l.name,
          quantity: l.quantity,
          unitPriceCents: l.unitPriceCents,
          unitCostCents: l.unitCostCents ?? 0,
          taxable: l.taxable ?? true,
          totalCents: l.totalCents,
          sourceVisitId: l.sourceVisitId,
          serviceDate: l.serviceDate,
        })),
      );
      if (lineItems.length > 100) fail('INVOICE_LINE_LIMIT', 'Each invoice supports at most 100 lines');
      return {
        groupId: previewFingerprint(key),
        client: { id: client.id, name: client.name },
        taxBps: selected[0].taxBps,
        taxName: selected[0].taxName,
        taxComponents: selected[0].taxComponents,
        sourceJobs,
        charges: selected.map(chargeView),
        lineItems,
        totals,
        plannedRecipients: billingRecipientsForProperties(client, propertyIds),
        excludedRecipients: excludedBillingRecipientsForProperties(client, propertyIds),
      };
    });
    if (charges.length > 25) fail('CHARGE_LIMIT', 'At most 25 charge blocks per batch');
    if (groups.length > 10) fail('INVOICE_LIMIT', 'At most 10 invoices per batch');
    if (charges.flatMap((c) => c.visitIds).length > 200) fail('VISIT_LIMIT', 'At most 200 visits per batch');
    if (charges.reduce((n, c) => n + c.lines.length, 0) > 500)
      fail('LINE_LIMIT', 'At most 500 total invoice lines per batch');
    const eligible = !reasons.length && groups.length > 0;
    const view = {
      eligible,
      reasons,
      previewToken: eligible
        ? previewFingerprint({ input, companyTimeZone: company.timeZone, groups, visits, resolutions, facts })
        : null,
      groups,
      visits,
      reminderResolutions: resolutions,
      completionWarnings,
      limits: batchLimits,
    };
    return { view, charges, jobs, completions, refsByJob };
  }

  async create(actor: Actor, body: unknown) {
    office(actor);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Expected an object');
    const { previewToken, idempotencyKey, ...raw } = body as Record<string, unknown>;
    const parsed = parse(batchCreateSchema, { input: raw, previewToken, idempotencyKey }),
      input = parsed.input;
    const fingerprint = previewFingerprint({ actorId: actor.id, input, previewToken: parsed.previewToken });
    return this.db.serial(async (tx) => {
      const prior = await tx.invoiceBatch.findUnique({
        where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: parsed.idempotencyKey } },
      });
      if (prior) {
        if (prior.fingerprint !== fingerprint)
          throw new ConflictException('Batch retry key already used for different input');
        return prior.result;
      }
      await lockBillingJobs(
        tx,
        actor.companyId,
        input.selections.map((s) => s.jobId),
      );
      const preparation = await this.prepare(tx, actor, input),
        { view, charges, jobs } = preparation;
      if (!view.eligible || view.previewToken !== parsed.previewToken)
        throw new ConflictException({ message: 'Batch preview changed; preview again', reasons: view.reasons });
      for (const action of preparation.completions) {
        await ensureChecklistCompletion(tx, actor, { visitId: action.id }, action.completeAnyway);
        const completedAt = new Date();
        await tx.visit.update({ where: { id: action.id }, data: { status: 'COMPLETED', completedAt } });
        await record(tx, actor, 'visit.updated', 'visit', action.id, {
          status: 'COMPLETED',
          completed: true,
          source: 'BATCH_INVOICING',
        });
        await visitCompletedInvoicing(tx, actor, action.id, completedAt);
      }
      const batch = await tx.invoiceBatch.create({
        data: {
          companyId: actor.companyId,
          actorId: actor.id,
          idempotencyKey: parsed.idempotencyKey,
          fingerprint,
          result: {},
        },
      });
      const created: { id: string; number: number; clientId: string; totalCents: number; sourceJobIds: string[] }[] =
          [],
        invoiceByCharge = new Map<string, string>();
      for (const group of view.groups) {
        const groupCharges = charges.filter((c) => group.charges.some((g) => g.key === c.key));
        for (const job of jobs.filter((j) => group.sourceJobs.some((s) => s.id === j.id)))
          await clientProperty(tx, actor.companyId, job.clientId, job.propertyId ?? undefined, actor);
        const properties = [...new Set(group.sourceJobs.map((j) => j.propertyId))];
        // A combined invoice keeps the salesperson only when every source job shares one.
        const sellers = [
          ...new Set(jobs.filter((j) => group.sourceJobs.some((s) => s.id === j.id)).map((j) => j.salespersonId)),
        ];
        // The invoice starts with the company's client-view defaults.
        const invoice = await tx.invoice.create({
          data: {
            ...(await newInvoiceView(tx, actor.companyId)),
            companyId: actor.companyId,
            clientId: group.client.id,
            jobId: group.sourceJobs.length === 1 ? group.sourceJobs[0].id : null,
            propertyId: properties.length === 1 ? properties[0] : null,
            number: await nextNumber(tx, actor.companyId, 'invoice'),
            title: `Services for ${group.client.name}`.slice(0, 500),
            salespersonId: sellers.length === 1 ? sellers[0] : null,
            dueAt: input.dueAt,
            pricingMode: 'SOURCE_SUM',
            batchId: batch.id,
            billingKey: `batch:${batch.id}:${group.groupId}`,
            taxBps: group.taxBps,
            taxName: group.taxName,
            taxComponents: group.taxComponents ?? Prisma.DbNull,
            ...group.totals,
          },
        });
        await transferToInvoice(tx, actor.companyId, invoice);
        let position = 0;
        for (const sourceJob of group.sourceJobs) {
          const sourceCharges = groupCharges.filter((c) => c.jobId === sourceJob.id),
            totals = sumChargeTotals(sourceCharges);
          const membership = await tx.invoiceJob.create({
            data: {
              companyId: actor.companyId,
              clientId: group.client.id,
              invoiceId: invoice.id,
              jobId: sourceJob.id,
              propertyId: sourceJob.propertyId,
              jobNumber: sourceJob.number,
              serviceAddress: addressSnapshot(sourceJob.serviceAddress),
              snapshotOrigin: 'CREATION',
              ...totals,
            },
          });
          for (const source of sourceCharges) {
            const charge = await tx.invoiceCharge.create({
              data: {
                companyId: actor.companyId,
                invoiceId: invoice.id,
                jobId: source.jobId,
                invoiceJobId: membership.id,
                kind: source.kind,
                claimKey: source.kind === 'WHOLE_JOB' ? `single:${source.jobId}` : null,
                taxBps: source.taxBps,
                periodStart: source.periodStart,
                periodEnd: source.periodEnd,
                subtotalCents: source.subtotalCents,
                discountCents: source.discountCents,
                taxCents: source.taxCents,
                totalCents: source.totalCents,
              },
            });
            await tx.invoiceLineItem.createMany({
              data: source.lines.map((line) => ({
                invoiceId: invoice.id,
                chargeId: charge.id,
                name: line.name,
                quantity: line.quantity,
                unitPriceCents: line.unitPriceCents,
                unitCostCents: line.unitCostCents ?? 0,
                taxable: line.taxable ?? true,
                totalCents: line.totalCents,
                position: position++,
                sourceVisitId: line.sourceVisitId,
                serviceDate: line.serviceDate,
              })),
            });
            if (source.visitIds.length) {
              const selected = (
                await tx.visit.findMany({
                  where: { companyId: actor.companyId, jobId: source.jobId, id: { in: source.visitIds } },
                  select: { id: true, startAt: true },
                })
              ).filter(hasDate);
              await tx.invoiceVisit.createMany({
                data: selected.map((v) => ({
                  companyId: actor.companyId,
                  invoiceId: invoice.id,
                  jobId: source.jobId,
                  chargeId: charge.id,
                  visitId: v.id,
                  serviceDate: v.startAt,
                })),
              });
            }
            invoiceByCharge.set(source.key, invoice.id);
          }
          await record(tx, actor, 'job.batch_invoiced', 'job', sourceJob.id, {
            batchId: batch.id,
            invoiceId: invoice.id,
            ...totals,
          });
        }
        await record(tx, actor, 'invoice.batch_created', 'invoice', invoice.id, {
          batchId: batch.id,
          sourceJobIds: group.sourceJobs.map((j) => j.id),
        });
        await applyQuoteDeposits(tx, actor, invoice.id);
        created.push({
          id: invoice.id,
          number: invoice.number,
          clientId: invoice.clientId,
          totalCents: invoice.totalCents,
          sourceJobIds: group.sourceJobs.map((j) => j.id),
        });
      }
      for (const job of jobs) {
        const jobCharges = charges.filter((c) => c.jobId === job.id),
          last = jobCharges.at(-1)!;
        if (last.kind === 'FIXED_PERIOD')
          for (const charge of jobCharges)
            await resolveInvoicingReminders(
              tx,
              actor,
              {
                id: invoiceByCharge.get(charge.key)!,
                jobId: job.id,
                billingBasis: 'FIXED_PERIOD',
                periodStart: charge.periodStart,
                periodEnd: charge.periodEnd,
              },
              charge.reminders,
              charge.visitIds,
              true,
              {
                batchId: batch.id,
                invoiceIds: created.filter((i) => i.sourceJobIds.includes(job.id)).map((i) => i.id),
              },
            );
        else
          await resolveInvoicingReminders(
            tx,
            actor,
            {
              id: invoiceByCharge.get(last.key)!,
              jobId: job.id,
              billingBasis: last.kind === 'PER_VISIT' ? 'PER_VISIT' : null,
              periodStart: null,
              periodEnd: null,
            },
            preparation.refsByJob.get(job.id) ?? [],
            jobCharges.flatMap((c) => c.visitIds),
            last.kind !== 'WHOLE_JOB',
            {
              batchId: batch.id,
              invoiceIds: created.filter((i) => i.sourceJobIds.includes(job.id)).map((i) => i.id),
              visitInvoiceIds: Object.fromEntries(
                jobCharges.flatMap((c) => c.visitIds.map((id) => [id, invoiceByCharge.get(c.key)!])),
              ),
            },
          );
      }
      const allRefs = [...preparation.refsByJob.values()].flat().map((r) => r.id);
      const resolved = await tx.invoicingReminder.findMany({
        where: { companyId: actor.companyId, invoiceId: { in: created.map((i) => i.id) }, state: 'INVOICED' },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      const result = {
        batchId: batch.id,
        createdAt: batch.createdAt.toISOString(),
        invoices: created,
        resolvedReminderIds: resolved.map((r) => r.id),
        retainedReminderIds: allRefs.filter((id) => !resolved.some((r) => r.id === id)).sort(),
        completedVisitIds: preparation.completions.map((c) => c.id).sort(),
      };
      await tx.invoiceBatch.update({ where: { id: batch.id }, data: { result: json(result) } });
      await record(tx, actor, 'invoice.batch_created', 'invoiceBatch', batch.id, {
        invoiceIds: created.map((i) => i.id),
        completedVisitIds: result.completedVisitIds,
      });
      return result;
    });
  }
}
