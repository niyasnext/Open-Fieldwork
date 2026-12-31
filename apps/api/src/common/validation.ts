import { BadRequestException } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { calculateMoney, type MoneyLine } from './money';
export function parse<T extends z.ZodTypeAny>(schema: T, input: unknown): z.infer<T> {
  const result = schema.safeParse(input);
  if (!result.success)
    throw new BadRequestException({
      message: 'Validation failed',
      errors: result.error.flatten(),
    });
  return result.data;
}
/** Whether a parsed JSON value holds a null character in a text or a key. PostgreSQL cannot store one. */
export function hasNullCharacter(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('\0');
  if (Array.isArray(value)) return value.some(hasNullCharacter);
  if (value && typeof value === 'object')
    return Object.entries(value).some(([key, entry]) => key.includes('\0') || hasNullCharacter(entry));
  return false;
}
/**
 * The update (PATCH) form of a create schema: every field optional, and an omitted field stays omitted. zod applies a
 * field's `.default()` even inside an optional field, which in an update would overwrite the stored value with the
 * default (for example clearing a visit's team or a job's tax), so defaults are removed first.
 */
export function patchOf<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) {
  const withoutDefaults = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => {
      let inner: z.ZodType = field as z.ZodType;
      while (inner instanceof z.ZodDefault || inner instanceof z.ZodPrefault) inner = inner.unwrap() as z.ZodType;
      return [key, inner];
    }),
  ) as unknown as {
    [K in keyof Shape]: Shape[K] extends z.ZodDefault<infer Inner>
      ? Inner
      : Shape[K] extends z.ZodPrefault<infer Inner>
        ? Inner
        : Shape[K];
  };
  return schema.extend(withoutDefaults).partial();
}
/**
 * A record keyed by user-supplied identifiers. A body with an own `__proto__` key (as JSON.parse produces) is refused
 * outright: zod would silently drop that key, and the request is malformed or hostile.
 */
export function safeRecord<Key extends z.ZodType<string, string>, Value extends z.ZodType>(key: Key, value: Value) {
  return z
    .unknown()
    .superRefine((input, ctx) => {
      if (input && typeof input === 'object' && Object.prototype.hasOwnProperty.call(input, '__proto__'))
        ctx.addIssue({ code: 'custom', message: 'Reserved identifier' });
    })
    .pipe(z.record(key, value));
}
export const id = z.string().min(1).max(100);
export const text = z.string().trim().min(1).max(500);
export const optionalText = z.string().trim().max(5000).optional();
export const date = z.string().datetime({ offset: true });
export const cents = z.number().int().min(0).max(100000000);
/** A line's unit price may be negative, making it a discount line item. */
export const lineCents = z.number().int().min(-100000000).max(100000000);
export const lineSchema = z
  .object({
    name: text,
    quantity: z
      .number()
      .positive()
      .max(1000000)
      .refine((v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 0.00001, 'Maximum 3 decimal places'),
    unitPriceCents: lineCents,
    unitCostCents: cents.optional(),
    taxable: z.boolean().optional(),
  })
  .strict();
export const documentSchema = z
  .object({
    clientId: id,
    propertyId: id.optional(),
    title: text,
    description: optionalText,
    lineItems: z.array(lineSchema).min(1).max(200),
    taxBps: z.number().int().min(0).max(10000).default(0),
    discountCents: z.number().int().min(0).max(2000000000).default(0),
    // A percentage discount in basis points; when set, discountCents is derived from the subtotal.
    discountBps: z
      .number()
      .int()
      .min(1, 'A percentage discount is at least 0.01%')
      .max(10000, 'A percentage discount is at most 100%')
      .nullable()
      .optional(),
    // A named tax (rate or group) instead of a custom taxBps; the document keeps a snapshot of it.
    taxId: id.nullable().optional(),
    // In an update, null removes the due date and an omitted one stays.
    dueAt: date.nullable().optional(),
  })
  .strict();
export type DocumentInput = z.infer<typeof documentSchema>;
/** Quote lines may be optional; an optional item is preselected unless `selected` is false. */
const quoteLineFields = lineSchema.extend({ optional: z.boolean().optional(), selected: z.boolean().optional() });
const onlyOptionalLeftOut = (line: { optional?: boolean; selected?: boolean }) =>
  line.optional === true || line.selected !== false;
const onlyOptionalIssue = { message: 'Only optional items can be left out', path: ['selected'] };
const discountNotOptional = (line: { optional?: boolean; unitPriceCents: number }) =>
  !(line.optional && line.unitPriceCents < 0);
const discountIssue = { message: 'A discount line item (negative price) cannot be optional', path: ['optional'] };
export const quoteLineSchema = quoteLineFields
  .strict()
  .refine(onlyOptionalLeftOut, onlyOptionalIssue)
  .refine(discountNotOptional, discountIssue);
/** A quote's line item may show one sealed image; quote templates have none. */
export const quoteDocumentLineSchema = quoteLineFields
  .extend({ imageId: id.nullable().optional() })
  .strict()
  .refine(onlyOptionalLeftOut, onlyOptionalIssue)
  .refine(discountNotOptional, discountIssue);
/** A quote supports up to 100 line items. */
export const quoteDocumentSchema = documentSchema
  .extend({ lineItems: z.array(quoteDocumentLineSchema).min(1).max(100, 'A quote can have up to 100 line items') })
  .strict();
/** A job's line items keep the images of the quote they came from (read-only on the job). */
export const jobLineSchema = lineSchema.extend({ imageId: id.nullable().optional() }).strict();
export function money(input: {
  lineItems: MoneyLine[];
  taxBps: number;
  discountCents: number;
  discountBps?: number | null;
}) {
  try {
    return calculateMoney(input.lineItems, input.taxBps, input.discountCents, input.discountBps ?? null);
  } catch (error) {
    throw new BadRequestException(error instanceof Error ? error.message : 'Invalid amounts');
  }
}
export const pageLimit = 500;
/** The `limit` and `offset` of a list that answers an array; `pageHeaders` tells how many rows match in all. */
export const pageFields = (max = pageLimit) => ({
  limit: z.coerce.number().int().min(1).max(max).default(max),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
export function pageHeaders(response: Response, total: number, page: { limit: number; offset: number }) {
  response.setHeader('X-Total-Count', total);
  response.setHeader('X-Result-Limit', page.limit);
  response.setHeader('X-Result-Offset', page.offset);
}
