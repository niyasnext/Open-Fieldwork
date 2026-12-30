export interface MoneyLine {
  name: string;
  quantity: number;
  unitPriceCents: number;
  unitCostCents?: number;
  taxable?: boolean;
  /** Quote items only: an optional item counts in the totals only while selected. */
  optional?: boolean;
  selected?: boolean;
}
/** Every job and invoice line counts; an optional quote item counts only while selected. */
export const includedLine = (line: { optional?: boolean; selected?: boolean }) =>
  !line.optional || line.selected !== false;
/** Quantity × unit price rounded half away from zero, so a discount line rounds like the same positive line. */
export function roundedLineCents(quantity: number, unitCents: number) {
  const magnitude = Number((BigInt(Math.round(quantity * 1000)) * BigInt(Math.abs(unitCents)) + 500n) / 1000n);
  return unitCents < 0 && magnitude ? -magnitude : magnitude;
}
/** The largest discount a single line's unit price may carry. */
export const maxLineCents = 100000000;
/** The largest amount a document stores: a line's total, the subtotal and the total. */
const maxTotalCents = 2000000000;
/** A percentage discount is that share of the subtotal, rounded half up to a cent. */
export function percentOfCents(subtotalCents: number, bps: number) {
  if (!Number.isInteger(bps) || bps < 1 || bps > 10000) throw new Error('Invalid discount percentage');
  return Number((BigInt(subtotalCents) * BigInt(bps) + 5000n) / 10000n);
}
/**
 * Totals for priced lines. With `discountBps` the discount is that percentage of the included subtotal and
 * `discountCents` is ignored; otherwise `discountCents` is a fixed amount.
 *
 * A line with a negative unit price lowers the subtotal and, for tax, counts as a
 * discount: discount lines and the document discount consume tax-exempt value first, then taxable value, whatever the
 * discount line's own taxable flag. A discount line cannot be optional, and the subtotal cannot go below zero.
 */
export function calculateMoney(lines: MoneyLine[], taxBps = 0, discountCents = 0, discountBps: number | null = null) {
  if (
    !Number.isInteger(taxBps) ||
    taxBps < 0 ||
    taxBps > 10000 ||
    !Number.isInteger(discountCents) ||
    discountCents < 0
  )
    throw new Error('Invalid tax or discount');
  const lineItems = lines.map((line, position) => {
    if (
      !Number.isFinite(line.quantity) ||
      line.quantity <= 0 ||
      line.quantity > 1000000 ||
      Math.abs(line.quantity * 1000 - Math.round(line.quantity * 1000)) > 0.00001 ||
      !Number.isInteger(line.unitPriceCents) ||
      Math.abs(line.unitPriceCents) > maxLineCents ||
      !Number.isInteger(line.unitCostCents ?? 0) ||
      (line.unitCostCents ?? 0) < 0
    )
      throw new Error('Invalid line item');
    if (!line.optional && line.selected === false) throw new Error('Only optional items can be left out');
    if (line.unitPriceCents < 0 && line.optional)
      throw new Error('A discount line item (negative price) cannot be optional');
    const totalCents = roundedLineCents(line.quantity, line.unitPriceCents);
    if (Math.abs(totalCents) > maxTotalCents) throw new Error('Line item total exceeds supported amount');
    return {
      ...line,
      unitCostCents: line.unitCostCents ?? 0,
      taxable: line.taxable ?? true,
      totalCents,
      position,
    };
  });
  const included = lineItems.filter(includedLine);
  const subtotalCents = included.reduce((sum, item) => sum + item.totalCents, 0);
  if (subtotalCents < 0) throw new Error('Discount line items exceed the other items');
  if (subtotalCents > maxTotalCents) throw new Error('Subtotal exceeds supported amount');
  if (discountBps !== null) discountCents = percentOfCents(subtotalCents, discountBps);
  if (discountCents > subtotalCents) throw new Error('Discount exceeds subtotal');
  const sumOf = (filter: (line: (typeof included)[number]) => boolean) =>
    included.filter(filter).reduce((sum, line) => sum + line.totalCents, 0);
  const nonTaxableCents = sumOf((line) => line.totalCents > 0 && !line.taxable);
  const taxableCents = sumOf((line) => line.totalCents > 0 && line.taxable);
  const lineDiscountCents = -sumOf((line) => line.totalCents < 0);
  // Discounts (the document discount and discount lines) consume non-taxable value before
  // reducing the taxable base.
  const taxableDiscountCents = Math.max(0, discountCents + lineDiscountCents - nonTaxableCents);
  const taxCents = Number((BigInt(taxableCents - taxableDiscountCents) * BigInt(taxBps) + 5000n) / 10000n);
  const totalCents = subtotalCents - discountCents + taxCents;
  if (!Number.isSafeInteger(totalCents) || totalCents > maxTotalCents)
    throw new Error('Total exceeds supported amount');
  return {
    lineItems,
    subtotalCents,
    taxCents,
    totalCents,
    taxBps,
    discountCents,
  };
}
const quoteStateLabels: Record<string, string> = {
  DRAFT: 'a draft',
  AWAITING_RESPONSE: 'awaiting a response',
  CHANGES_REQUESTED: 'waiting for requested changes',
  APPROVED: 'approved',
  CONVERTED: 'converted to a job',
  ARCHIVED: 'archived',
};
const quoteActionLabels = {
  send: 'sent',
  approve: 'approved',
  request_changes: 'marked as changes requested',
  archive: 'archived',
  request_reapproval: 'sent for approval again',
  resend: 'sent again',
} as const;
export function nextQuoteStatus(
  status: string,
  action: 'send' | 'approve' | 'request_changes' | 'archive' | 'request_reapproval' | 'resend',
) {
  const transitions: Record<string, Partial<Record<typeof action, string>>> = {
    DRAFT: { send: 'AWAITING_RESPONSE', archive: 'ARCHIVED' },
    AWAITING_RESPONSE: {
      // The quote email again; the quote keeps waiting for the client.
      resend: 'AWAITING_RESPONSE',
      approve: 'APPROVED',
      request_changes: 'CHANGES_REQUESTED',
      archive: 'ARCHIVED',
    },
    CHANGES_REQUESTED: { send: 'AWAITING_RESPONSE', archive: 'ARCHIVED' },
    // After an edit removed the acceptance, staff ask the client to approve again.
    APPROVED: { archive: 'ARCHIVED', request_reapproval: 'AWAITING_RESPONSE' },
  };
  const next = transitions[status]?.[action];
  if (!next)
    throw new Error(
      `A quote that is ${quoteStateLabels[status] ?? status.toLowerCase().replaceAll('_', ' ')} cannot be ${quoteActionLabels[action]}`,
    );
  return next;
}
