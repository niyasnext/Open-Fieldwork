import { z } from 'zod';
import { cents, date, id } from '../common/validation';

/**
 * Deposits. A quote may require a fixed or percentage deposit; staff record deposits received offline, either for a
 * quote or as client credit; deposits are applied to invoices of the same client and released back to credit when an
 * invoice is voided or staff remove them. Recorded money is bookkeeping.
 */
export const depositKinds = ['NONE', 'FIXED', 'PERCENT'] as const;
export type DepositKind = (typeof depositKinds)[number];
export const depositMethods = ['CASH', 'CHECK', 'BANK_TRANSFER', 'CARD', 'OTHER'] as const;

/** Quote requirement input: FIXED takes cents, PERCENT takes basis points (2500 = 25%). */
export const depositRequirementInput = z
  .object({ kind: z.enum(depositKinds), value: z.number().int().min(0).max(100000000).default(0) })
  .strict()
  .superRefine((deposit, ctx) => {
    if (deposit.kind === 'NONE' && deposit.value !== 0)
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'No deposit takes no value' });
    if (deposit.kind === 'FIXED' && deposit.value < 1)
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'A fixed deposit needs an amount' });
    if (deposit.kind === 'PERCENT' && (deposit.value < 1 || deposit.value > 10000))
      ctx.addIssue({ code: 'custom', path: ['value'], message: 'A percentage deposit is between 0.01% and 100%' });
  });
export type DepositRequirement = z.infer<typeof depositRequirementInput>;

/** A percentage of the quote total (rounded half up) or a fixed amount, capped at a smaller total. */
export function requiredDepositCents(kind: string, value: number, totalCents: number) {
  if (kind === 'FIXED') return Math.min(value, totalCents);
  if (kind === 'PERCENT') return Number((BigInt(totalCents) * BigInt(value) + 5000n) / 10000n);
  return 0;
}

/** Stored quote fields for a requirement; a fixed deposit may not exceed the total when staff save it. */
export function depositFields(requirement: DepositRequirement | undefined, totalCents: number) {
  const deposit = requirement ?? { kind: 'NONE' as const, value: 0 };
  if (deposit.kind === 'FIXED' && deposit.value > totalCents) throw new Error('The deposit exceeds the quote total');
  return {
    depositKind: deposit.kind,
    depositValue: deposit.value,
    depositCents: requiredDepositCents(deposit.kind, deposit.value, totalCents),
  };
}

const method = z
  .enum([...depositMethods, 'cash', 'check', 'bank_transfer', 'card', 'other'])
  .transform((value) => value.toUpperCase() as (typeof depositMethods)[number]);
export const recordDepositInput = z
  .object({
    amountCents: cents.refine((value) => value > 0, 'A deposit needs an amount'),
    method,
    reference: z.string().trim().max(300).optional(),
    receivedAt: date.optional(),
    idempotencyKey: z.string().min(8).max(150),
  })
  .strict();
export const applyDepositInput = z
  .object({
    depositId: id,
    amountCents: cents.refine((value) => value > 0).optional(),
    idempotencyKey: z.string().min(8).max(150),
  })
  .strict();
/**
 * Staff correct how a deposit was paid, its reference and the day it was received,
 * with the version they saw; the amount, client and quote never change (void and record again instead).
 */
export const editDepositInput = z
  .object({
    version: z.number().int().min(1),
    method: method.optional(),
    reference: z.string().trim().max(300).nullable().optional(),
    receivedAt: date.optional(),
  })
  .strict()
  .refine(
    (input) => input.method !== undefined || input.reference !== undefined || input.receivedAt !== undefined,
    'Provide a change',
  );
/** A date received may be today in any time zone, not later (a day of leeway for the company-local day). */
export const latestReceivedAt = (now: Date) => new Date(now.getTime() + 24 * 3600_000);
/** REFUNDED records that an unapplied deposit was returned to the client outside Open Fieldwork. */
export const voidDepositInput = z.object({ reason: z.enum(['RECORDED_IN_ERROR', 'DUPLICATE', 'REFUNDED']) }).strict();

/** Paid status from the paid amount (recorded payments plus applied deposits); drafts stay drafts. */
export function paidStatus(status: string, totalCents: number, paidCents: number) {
  if (status === 'DRAFT') return 'DRAFT' as const;
  if (paidCents >= totalCents) return 'PAID' as const;
  return (paidCents > 0 ? 'PARTIALLY_PAID' : 'ISSUED') as 'PARTIALLY_PAID' | 'ISSUED';
}
/** Status when a draft is sent: deposits applied to the draft count as paid. */
export const sentStatus = (totalCents: number, paidCents: number) => paidStatus('ISSUED', totalCents, paidCents);

/** Deposits apply only to open invoices with a balance. */
export const canApplyDeposit = (invoice: { status: string; totalCents: number; paidCents: number }) =>
  ['DRAFT', 'ISSUED', 'PARTIALLY_PAID'].includes(invoice.status) && invoice.totalCents > invoice.paidCents;
/** Applied deposits can be removed (moved) unless the invoice is closed as bad debt or voided. */
export const canRemoveDeposit = (invoice: { status: string }) =>
  ['DRAFT', 'ISSUED', 'PARTIALLY_PAID', 'PAID'].includes(invoice.status);

/** Amount to apply: the requested amount, else as much as both the deposit and the invoice balance allow. */
export function applicationAmount(availableCents: number, balanceCents: number, requestedCents?: number) {
  const limit = Math.min(availableCents, balanceCents);
  if (limit <= 0)
    throw new Error(availableCents <= 0 ? 'This deposit has no credit left' : 'This invoice has no balance');
  if (requestedCents !== undefined && requestedCents > limit)
    throw new Error(
      requestedCents > availableCents
        ? "The amount exceeds the deposit's remaining credit"
        : 'The amount exceeds the invoice balance',
    );
  return requestedCents ?? limit;
}
