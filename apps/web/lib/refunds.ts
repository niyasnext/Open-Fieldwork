// Offline refunds of invoice payments. Pure helpers.
export type RefundLine = {
  id: string;
  amountCents: number;
  method: string;
  reference?: string | null;
  note?: string | null;
  refundedAt: string;
};
export type RefundablePayment = {
  amountCents: number;
  refundedCents?: number;
  refundableCents?: number;
  refundStatus?: 'REFUNDED' | 'PARTIALLY_REFUNDED' | null;
  refunds?: RefundLine[];
};

/** Billing history labels. */
export const refundStatusLabel = (status: RefundablePayment['refundStatus']) =>
  status === 'REFUNDED' ? 'Refunded' : status === 'PARTIALLY_REFUNDED' ? 'Partially refunded' : null;

/** A payment can be refunded while something is left of it and its invoice is paid or partly paid. */
export const canRefund = (payment: RefundablePayment, invoiceStatus: string) =>
  ['PAID', 'PARTIALLY_PAID'].includes(invoiceStatus) && (payment.refundableCents ?? payment.amountCents) > 0;

/** The dialog explains the offline path: Open Fieldwork records the refund; the money goes back outside it. */
export const refundCopy =
  'Record money you have already returned to the client outside Open Fieldwork (cash, check, bank transfer or your card terminal). The payment stays in the history as received, the invoice balance goes back up by the refund, and payment reminders that stopped are not restarted. A refund cannot be undone.';

/** When money was returned: today is recorded at the current time, an earlier day at noon in the company's time zone. */
export const refundDate = (day: string, today: string, atNoon: (day: string) => string) =>
  day && day !== today ? atNoon(day) : undefined;

/** The request body for a refund of `amount` (currency units) by `method`, with optional details. */
export function refundBody(
  input: { amount: number; method: string; reference?: string; note?: string; date?: string; key: string },
  refundableCents: number,
  /** Also deposits. */ what = 'on this payment',
) {
  const amountCents = Math.round(input.amount * 100);
  if (!Number.isFinite(amountCents) || amountCents < 1) throw new Error('Enter a refund amount greater than zero.');
  if (amountCents > refundableCents)
    throw new Error(`At most ${(refundableCents / 100).toFixed(2)} can be refunded ${what}.`);
  return {
    amountCents,
    method: input.method,
    idempotencyKey: input.key,
    ...(input.reference?.trim() ? { reference: input.reference.trim() } : {}),
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    ...(input.date ? { refundedAt: input.date } : {}),
  };
}
