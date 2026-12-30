import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Actor } from '../common/access';
import { record } from '../common/prisma';
import { parse } from '../common/validation';
import { localDate } from '../time/time-policy';
import { paymentMethods } from './client-payment-policy';

type Tx = Prisma.TransactionClient;

/**
 * Payments Refunds. Open Fieldwork has no card processor, so every refund is an offline refund: the money was
 * returned outside Open Fieldwork. Open Fieldwork keeps the payment as received and records the refund beside it, so
 * the payment history stays true.
 */
export const refundInput = z
  .object({
    amountCents: z.number().int().min(1).max(100000000),
    method: z.enum(paymentMethods),
    reference: z.string().trim().min(1).max(300).optional(),
    note: z.string().trim().min(1).max(1000).optional(),
    refundedAt: z.string().datetime({ offset: true }).optional(),
    idempotencyKey: z.string().min(8).max(150),
  })
  .strict();

/** What is left to refund on a payment, and the invoice status after its paid amount drops to `paidCents`. */
export const refundable = (paymentCents: number, refundedCents: number) => Math.max(0, paymentCents - refundedCents);
export const statusAfterRefund = (paidCents: number) => (paidCents > 0 ? 'PARTIALLY_PAID' : 'ISSUED');
/** "Refunded" or "Partially refunded", or null. */
export const refundLabel = (paymentCents: number, refundedCents: number) =>
  refundedCents <= 0 ? null : refundedCents >= paymentCents ? 'REFUNDED' : 'PARTIALLY_REFUNDED';

/** Company-local day of an instant; payments, deposits and refunds compare by day (a chosen day is stored at noon). */
export const companyDay = async (tx: Tx, companyId: string) => {
  const { timeZone } = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { timeZone: true } });
  return (instant: Date) => localDate(instant, timeZone);
};
type LocalDay = (instant: Date) => string;

/**
 * When a refund of money received at `receivedAt` is recorded: any company-local day from the receipt to today. A time
 * later today becomes now. On the day of the receipt it is stored at least a second after it (statements put a charge
 * before a credit at the same instant), so the refund always follows the money it returns.
 */
export function refundTime(requestedAt: string | undefined, receivedAt: Date, now: Date, day: LocalDay, early: string) {
  const requested = requestedAt ? new Date(requestedAt) : now;
  if (day(requested) > day(now)) throw new BadRequestException('A refund cannot be dated in the future');
  if (day(requested) < day(receivedAt)) throw new BadRequestException(early);
  const at = requested > now ? now : requested;
  return at <= receivedAt ? new Date(receivedAt.getTime() + 1000) : at;
}

/** Whether a retry asks for the refund already stored. Its date counts by company-local day, when it gives one. */
export const sameRefund = (
  stored: { amountCents: number; method: string; reference: string | null; note: string | null; refundedAt: Date },
  input: z.infer<typeof refundInput>,
  day: LocalDay,
) =>
  stored.amountCents === input.amountCents &&
  stored.method === input.method &&
  (stored.reference ?? undefined) === input.reference &&
  (stored.note ?? undefined) === input.note &&
  (!input.refundedAt || day(new Date(input.refundedAt)) === day(stored.refundedAt));

export async function recordRefund(tx: Tx, actor: Actor, invoiceId: string, paymentId: string, body: unknown) {
  const input = parse(refundInput, body);
  const payment = await tx.payment.findFirst({
    where: { id: paymentId, invoiceId, companyId: actor.companyId },
    include: { refunds: true, invoice: true },
  });
  if (!payment) throw new NotFoundException('Payment not found');
  const day = await companyDay(tx, actor.companyId);
  const replay = await tx.paymentRefund.findUnique({
    where: { companyId_idempotencyKey: { companyId: actor.companyId, idempotencyKey: input.idempotencyKey } },
  });
  if (replay) {
    if (replay.paymentId !== paymentId || !sameRefund(replay, input, day))
      throw new ConflictException('Idempotency key already used with different refund details');
    return replay;
  }
  const invoice = payment.invoice;
  if (!['PAID', 'PARTIALLY_PAID'].includes(invoice.status))
    throw new ConflictException(
      invoice.status === 'BAD_DEBT'
        ? 'Reopen this bad-debt invoice before refunding a payment'
        : 'Only payments on paid or partly paid invoices can be refunded',
    );
  const refunded = payment.refunds.reduce((sum, row) => sum + row.amountCents, 0);
  const left = refundable(payment.amountCents, refunded);
  if (left === 0) throw new ConflictException('This payment has already been refunded in full');
  if (input.amountCents > left) throw new BadRequestException(`At most ${left} can be refunded on this payment`);
  const refundedAt = refundTime(
    input.refundedAt,
    payment.createdAt,
    new Date(),
    day,
    'A refund cannot be dated before its payment',
  );
  const refund = await tx.paymentRefund.create({
    data: {
      companyId: actor.companyId,
      paymentId,
      invoiceId,
      amountCents: input.amountCents,
      method: input.method,
      reference: input.reference,
      note: input.note,
      refundedAt,
      idempotencyKey: input.idempotencyKey,
      createdById: actor.id,
    },
  });
  const paidCents = invoice.paidCents - input.amountCents;
  await tx.invoice.update({ where: { id: invoiceId }, data: { paidCents, status: statusAfterRefund(paidCents) } });
  await record(tx, actor, 'payment.refunded', 'payment', paymentId, {
    invoiceId,
    refundId: refund.id,
    amountCents: input.amountCents,
    method: input.method,
    paidBefore: invoice.paidCents,
    paidAfter: paidCents,
    statusBefore: invoice.status,
    statusAfter: statusAfterRefund(paidCents),
  });
  return refund;
}

/** A payment with its refunds, the refunded total and its label. */
export function paymentWithRefunds<T extends { amountCents: number; refunds: { amountCents: number }[] }>(payment: T) {
  const refundedCents = payment.refunds.reduce((sum, row) => sum + row.amountCents, 0);
  return {
    ...payment,
    refundedCents,
    refundableCents: refundable(payment.amountCents, refundedCents),
    refundStatus: refundLabel(payment.amountCents, refundedCents),
  };
}
