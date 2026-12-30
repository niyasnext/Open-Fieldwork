import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { standingInitialBalances } from './initial-balances';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Actor } from '../common/access';
import { enqueue, record } from '../common/prisma';
import { cancelDocumentReminders } from '../reminders/reminder-hooks';
import {
  applicationAmount,
  canApplyDeposit,
  canRemoveDeposit,
  editDepositInput,
  latestReceivedAt,
  paidStatus,
  recordDepositInput,
} from './deposit-policy';
import { clientPayments } from './client-payments';
import { companyDay, refundInput, refundTime, sameRefund } from './refunds';

type Tx = Prisma.TransactionClient;
type DepositInput = z.infer<typeof recordDepositInput>;

export const depositSelect = {
  id: true,
  clientId: true,
  quoteId: true,
  amountCents: true,
  method: true,
  reference: true,
  receivedAt: true,
  voidedAt: true,
  voidReason: true,
  version: true,
  createdAt: true,
  quote: { select: { id: true, number: true } },
  applications: {
    select: {
      id: true,
      invoiceId: true,
      amountCents: true,
      appliedAt: true,
      releasedAt: true,
      releaseReason: true,
      invoice: { select: { id: true, number: true, status: true } },
    },
    orderBy: { appliedAt: 'asc' as const },
  },
  // Money returned to the client from the deposit's unapplied credit.
  refunds: {
    select: {
      id: true,
      amountCents: true,
      method: true,
      reference: true,
      note: true,
      refundedAt: true,
      createdAt: true,
    },
    orderBy: { refundedAt: 'asc' as const },
  },
  // Paid online in the client hub (the provider's record: not edited or voided, only refunded).
  onlinePayment: { select: { id: true, provider: true } },
} as const;
type DepositRow = Prisma.DepositGetPayload<{ select: typeof depositSelect }>;

const activeCents = (applications: { amountCents: number; releasedAt: Date | null }[]) =>
  applications.filter((row) => !row.releasedAt).reduce((sum, row) => sum + row.amountCents, 0);
/** A deposit with its applied, refunded and remaining credit; a voided deposit has no credit. */
export function depositView(deposit: DepositRow) {
  const appliedCents = activeCents(deposit.applications);
  const refundedCents = deposit.refunds.reduce((sum, row) => sum + row.amountCents, 0);
  const { onlinePayment, ...rest } = deposit;
  return {
    ...rest,
    appliedCents,
    refundedCents,
    availableCents: deposit.voidedAt ? 0 : deposit.amountCents - appliedCents - refundedCents,
    paidOnline: !!onlinePayment,
    testPayment: onlinePayment?.provider === 'simulated',
  };
}

/** Record money received offline, for a quote (approved or converted) or as client credit; idempotent by key. */
export async function recordDeposit(
  tx: Tx,
  actor: Actor | { id: null; companyId: string },
  target: { clientId: string; quoteId?: string },
  input: DepositInput,
) {
  const existing = await tx.deposit.findUnique({
    where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: input.idempotencyKey } },
    select: depositSelect,
  });
  if (existing) {
    if (
      existing.clientId !== target.clientId ||
      existing.quoteId !== (target.quoteId ?? null) ||
      existing.amountCents !== input.amountCents ||
      existing.method !== input.method ||
      (existing.reference ?? '') !== (input.reference ?? '')
    )
      throw new ConflictException('Idempotency key already used with different deposit details');
    return depositView(existing);
  }
  const now = new Date(),
    receivedAt = input.receivedAt ? new Date(input.receivedAt) : now;
  if (receivedAt > latestReceivedAt(now)) throw new BadRequestException('The date received cannot be in the future');
  if (target.quoteId) {
    const quote = await tx.quote.findFirstOrThrow({
      where: { id: target.quoteId, companyId: actor.companyId },
      select: { status: true, totalCents: true },
    });
    if (!['APPROVED', 'CONVERTED'].includes(quote.status))
      throw new ConflictException('Record a quote deposit once the quote is approved');
    const recorded = await tx.deposit.aggregate({
      where: { companyId: actor.companyId, quoteId: target.quoteId, voidedAt: null },
      _sum: { amountCents: true },
    });
    if ((recorded._sum.amountCents ?? 0) + input.amountCents > quote.totalCents)
      throw new ConflictException('Deposits for this quote would exceed its total');
  }
  const deposit = await tx.deposit.create({
    data: {
      companyId: actor.companyId,
      clientId: target.clientId,
      quoteId: target.quoteId ?? null,
      amountCents: input.amountCents,
      method: input.method,
      reference: input.reference || null,
      receivedAt,
      idempotencyKey: input.idempotencyKey,
    },
    select: depositSelect,
  });
  await record(tx, actor, 'deposit.recorded', 'deposit', deposit.id, {
    clientId: target.clientId,
    quoteId: target.quoteId ?? null,
    amountCents: deposit.amountCents,
    method: deposit.method,
  });
  // The client gets a receipt, as for payments (a repeat with the same key does not).
  // A deposit paid online is recorded by the system (no sender; the company's own reply-to applies).
  await enqueue(tx, actor.companyId, 'deposit.receipt_requested', {
    depositId: deposit.id,
    ...(actor.id ? { senderId: actor.id } : {}),
  });
  return depositView(deposit);
}

/**
 * Correct a deposit's method, reference or date received. A voided deposit is not edited, the version must
 * match, and a change of nothing returns the deposit as it is. Receipts already sent are not sent again.
 */
export async function editDeposit(tx: Tx, actor: Actor, depositId: string, input: z.infer<typeof editDepositInput>) {
  const deposit = await tx.deposit.findFirst({
    where: { id: depositId, companyId: actor.companyId },
    select: depositSelect,
  });
  if (!deposit) throw new NotFoundException('Deposit not found');
  if (deposit.voidedAt) throw new ConflictException('A voided deposit cannot be edited');
  // Payments taken through the provider cannot be edited.
  if (deposit.onlinePayment) throw new ConflictException('A deposit paid online cannot be edited');
  if (deposit.version !== input.version) throw new ConflictException('This deposit changed; refresh and try again');
  const receivedAt = input.receivedAt === undefined ? deposit.receivedAt : new Date(input.receivedAt);
  if (receivedAt > latestReceivedAt(new Date()))
    throw new BadRequestException('The date received cannot be in the future');
  if (deposit.refunds.length) {
    const day = await companyDay(tx, actor.companyId);
    if (deposit.refunds.some((row) => day(row.refundedAt) < day(receivedAt)))
      throw new BadRequestException('The date received cannot be after a refund of this deposit');
  }
  const next = {
    method: input.method ?? deposit.method,
    reference: input.reference === undefined ? deposit.reference : input.reference || null,
    receivedAt,
  };
  const before = { method: deposit.method, reference: deposit.reference, receivedAt: deposit.receivedAt.toISOString() };
  const after = { ...next, receivedAt: next.receivedAt.toISOString() };
  const changed = (Object.keys(after) as (keyof typeof after)[]).filter((field) => after[field] !== before[field]);
  if (!changed.length) return depositView(deposit);
  const result = await tx.deposit.update({
    where: { id: depositId },
    data: { ...next, version: deposit.version + 1 },
    select: depositSelect,
  });
  await record(tx, actor, 'deposit.edited', 'deposit', depositId, {
    clientId: deposit.clientId,
    quoteId: deposit.quoteId,
    amountCents: deposit.amountCents,
    changed,
    before,
    after,
  });
  return depositView(result);
}

/**
 * Record that part or all of a deposit's unapplied credit was returned to the client outside Open Fieldwork. The
 * deposit stays as received and its credit left drops; idempotent by key. Applied credit is refunded only after it is
 * removed from its invoice (or through a payment refund on that invoice).
 */
export async function refundDeposit(tx: Tx, actor: Actor, depositId: string, input: z.infer<typeof refundInput>) {
  const deposit = await tx.deposit.findFirst({
    where: { id: depositId, companyId: actor.companyId },
    select: depositSelect,
  });
  if (!deposit) throw new NotFoundException('Deposit not found');
  const day = await companyDay(tx, actor.companyId);
  const replay = await tx.depositRefund.findUnique({
    where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: input.idempotencyKey } },
  });
  if (replay) {
    if (replay.depositId !== depositId || !sameRefund(replay, input, day))
      throw new ConflictException('Idempotency key already used with different refund details');
    return depositView(deposit);
  }
  if (deposit.voidedAt) throw new ConflictException('A voided deposit cannot be refunded');
  const before = depositView(deposit);
  if (before.availableCents <= 0)
    throw new ConflictException(
      before.appliedCents > 0
        ? 'All of this deposit is applied to invoices; remove it from an invoice before refunding it'
        : 'This deposit has been refunded in full',
    );
  if (input.amountCents > before.availableCents)
    throw new BadRequestException(`At most ${before.availableCents} of this deposit is unapplied and can be refunded`);
  const refundedAt = refundTime(
    input.refundedAt,
    deposit.receivedAt,
    new Date(),
    day,
    'A refund cannot be dated before the deposit was received',
  );
  const refund = await tx.depositRefund.create({
    data: {
      companyId: actor.companyId,
      depositId,
      amountCents: input.amountCents,
      method: input.method,
      reference: input.reference,
      note: input.note,
      refundedAt,
      idempotencyKey: input.idempotencyKey,
      createdById: actor.id,
    },
  });
  const after = depositView(await tx.deposit.findUniqueOrThrow({ where: { id: depositId }, select: depositSelect }));
  await record(tx, actor, 'deposit.refunded', 'deposit', depositId, {
    clientId: deposit.clientId,
    quoteId: deposit.quoteId,
    refundId: refund.id,
    amountCents: input.amountCents,
    method: input.method,
    availableBefore: before.availableCents,
    availableAfter: after.availableCents,
  });
  return after;
}

/** Apply part or all of a deposit to an open invoice of the same client; the invoice's paid amount includes it. */
export async function applyDeposit(
  tx: Tx,
  actor: Actor,
  invoiceId: string,
  depositId: string,
  idempotencyKey: string,
  requestedCents?: number,
  automatic = false,
) {
  const invoice = await tx.invoice.findFirst({
    where: { id: invoiceId, companyId: actor.companyId },
    select: { id: true, clientId: true, status: true, totalCents: true, paidCents: true, depositCents: true },
  });
  if (!invoice) throw new NotFoundException('Invoice not found');
  const deposit = await tx.deposit.findFirst({
    where: { id: depositId, companyId: actor.companyId },
    select: depositSelect,
  });
  if (!deposit) throw new NotFoundException('Deposit not found');
  if (deposit.clientId !== invoice.clientId)
    throw new ConflictException('A deposit applies only to invoices of the same client');
  if (deposit.voidedAt) throw new ConflictException('A voided deposit cannot be applied');
  if (!canApplyDeposit(invoice)) throw new ConflictException('Deposits apply only to open invoices with a balance');
  let amountCents: number;
  try {
    amountCents = applicationAmount(
      depositView(deposit).availableCents,
      invoice.totalCents - invoice.paidCents,
      requestedCents,
    );
  } catch (error) {
    throw new ConflictException((error as Error).message);
  }
  const application = await tx.depositApplication.create({
    data: { companyId: actor.companyId, clientId: invoice.clientId, depositId, invoiceId, amountCents, idempotencyKey },
  });
  const paidCents = invoice.paidCents + amountCents,
    status = paidStatus(invoice.status, invoice.totalCents, paidCents);
  await tx.invoice.update({
    where: { id: invoiceId },
    data: { paidCents, depositCents: invoice.depositCents + amountCents, status },
  });
  await record(tx, actor, 'deposit.applied', 'invoice', invoiceId, {
    depositId,
    applicationId: application.id,
    amountCents,
    automatic,
    statusBefore: invoice.status,
    statusAfter: status,
  });
  if (status === 'PAID' && invoice.status !== 'PAID')
    await cancelDocumentReminders(tx, actor.companyId, 'INVOICE', invoiceId, 'DOCUMENT_INELIGIBLE');
  return application;
}

/** Remove an applied deposit from an invoice ("moving" it): it returns to client credit and the balance reopens. */
export async function removeDeposit(tx: Tx, actor: Actor, invoiceId: string, applicationId: string) {
  const application = await tx.depositApplication.findFirst({
    where: { id: applicationId, invoiceId, companyId: actor.companyId },
  });
  if (!application) throw new NotFoundException('Applied deposit not found');
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { status: true, totalCents: true, paidCents: true, depositCents: true },
  });
  if (application.releasedAt) return;
  if (!canRemoveDeposit(invoice))
    throw new ConflictException('Deposits on a voided or bad-debt invoice cannot be removed');
  await tx.depositApplication.update({
    where: { id: applicationId },
    data: { releasedAt: new Date(), releaseReason: 'REMOVED' },
  });
  const paidCents = invoice.paidCents - application.amountCents,
    status = paidStatus(invoice.status, invoice.totalCents, paidCents);
  await tx.invoice.update({
    where: { id: invoiceId },
    data: { paidCents, depositCents: invoice.depositCents - application.amountCents, status },
  });
  await record(tx, actor, 'deposit.removed', 'invoice', invoiceId, {
    depositId: application.depositId,
    applicationId,
    amountCents: application.amountCents,
    statusBefore: invoice.status,
    statusAfter: status,
  });
}

/** Release every active application of an invoice that is being voided; the caller zeroes the invoice amounts. */
export async function releaseInvoiceDeposits(tx: Tx, companyId: string, invoiceId: string, releasedAt: Date) {
  const active = await tx.depositApplication.findMany({
    where: { companyId, invoiceId, releasedAt: null },
    select: { id: true, depositId: true, amountCents: true },
  });
  if (active.length)
    await tx.depositApplication.updateMany({
      where: { id: { in: active.map((row) => row.id) } },
      data: { releasedAt, releaseReason: 'INVOICE_VOIDED' },
    });
  return active;
}

/**
 * An invoice generated from a converted quote applies the quote's deposits automatically. Applies remaining
 * credit of deposits recorded for the quotes behind the invoice's jobs, oldest first, up to the invoice balance;
 * any remainder stays linked to the quote for that job's next invoice.
 */
export async function applyQuoteDeposits(tx: Tx, actor: Actor, invoiceId: string) {
  const invoice = await tx.invoice.findUniqueOrThrow({
    where: { id: invoiceId },
    select: { clientId: true, jobId: true, sourceJobs: { select: { jobId: true } } },
  });
  const jobIds = [
    ...new Set([invoice.jobId, ...invoice.sourceJobs.map((row) => row.jobId)].filter((id): id is string => !!id)),
  ];
  if (!jobIds.length) return [];
  const quoteIds = (
    await tx.job.findMany({
      where: { companyId: actor.companyId, id: { in: jobIds }, quoteId: { not: null } },
      select: { quoteId: true },
    })
  ).map((row) => row.quoteId as string);
  if (!quoteIds.length) return [];
  const deposits = await tx.deposit.findMany({
    where: { companyId: actor.companyId, clientId: invoice.clientId, quoteId: { in: quoteIds }, voidedAt: null },
    select: depositSelect,
    orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
  });
  const applied = [];
  for (const deposit of deposits) {
    if (
      depositView(deposit).availableCents <= 0 ||
      deposit.applications.some((row) => row.invoiceId === invoiceId && !row.releasedAt)
    )
      continue;
    const current = await tx.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: { totalCents: true, paidCents: true },
    });
    if (current.totalCents <= current.paidCents) break;
    applied.push(
      await applyDeposit(tx, actor, invoiceId, deposit.id, `auto:${invoiceId}:${deposit.id}`, undefined, true),
    );
  }
  return applied;
}

/**
 * Client account balance: open invoice balances plus any initial balance, unapplied deposit credit and the
 * net, with every deposit.
 */
export async function clientBilling(tx: Tx, companyId: string, clientId: string) {
  const [deposits, open, initial] = await Promise.all([
    tx.deposit.findMany({
      where: { companyId, clientId },
      select: depositSelect,
      orderBy: [{ receivedAt: 'desc' }, { id: 'asc' }],
    }),
    tx.invoice.findMany({
      where: { companyId, clientId, status: { in: ['ISSUED', 'PARTIALLY_PAID'] } },
      select: { id: true, number: true, status: true, totalCents: true, paidCents: true, dueAt: true },
      orderBy: { number: 'asc' },
    }),
    standingInitialBalances(tx, companyId, clientId),
  ]);
  const views = deposits.map(depositView);
  const outstandingCents =
    open.reduce((sum, row) => sum + row.totalCents - row.paidCents, 0) + initial.initialBalanceCents;
  const creditCents = views.reduce((sum, row) => sum + row.availableCents, 0);
  // Payments received for several invoices appear once, with their allocations.
  const payments = await clientPayments(tx, companyId, clientId);
  return {
    outstandingCents,
    creditCents,
    balanceCents: outstandingCents - creditCents,
    openInvoices: open.map((row) => ({ ...row, balanceCents: row.totalCents - row.paidCents })),
    deposits: views,
    payments,
    initialBalanceCents: initial.initialBalanceCents,
    initialBalances: initial.initialBalances,
  };
}
