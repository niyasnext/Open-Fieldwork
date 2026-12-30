import { BadRequestException, ConflictException } from '@nestjs/common';
import { z } from 'zod';
import { date, id } from '../common/validation';
import { calendarDate, key, version } from '../time/time-input';

export const signedCents = z
  .number()
  .int()
  .min(-100000000)
  .max(100000000)
  .refine((value) => value !== 0, 'Expense amount cannot be zero');
export const expenseFields = {
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000),
  amountCents: signedCents,
  expenseDate: calendarDate,
  jobId: id.nullable(),
  accountingCodeId: id.nullable(),
  reimbursableToId: id.nullable(),
};
export const createExpenseInput = z
  .object({
    name: expenseFields.name,
    description: expenseFields.description.default(''),
    amountCents: signedCents,
    expenseDate: calendarDate,
    jobId: id.nullable().optional(),
    accountingCodeId: id.nullable().optional(),
    reimbursableToId: id.nullable().optional(),
    idempotencyKey: key,
  })
  .strict();
export const legacyExpenseInput = z
  .object({
    jobId: id,
    description: z.string().trim().min(1).max(500),
    amountCents: signedCents,
    incurredAt: date,
    idempotencyKey: key.optional(),
  })
  .strict();
export const updateExpenseInput = z
  .object({
    ...(Object.fromEntries(Object.entries(expenseFields).map(([name, schema]) => [name, schema.optional()])) as {
      [K in keyof typeof expenseFields]: z.ZodOptional<(typeof expenseFields)[K]>;
    }),
    version,
  })
  .strict()
  .refine((value) => Object.keys(value).length > 1, 'Provide an edit');
export const deleteExpenseInput = z.object({ version, reason: z.string().trim().min(1).max(1000) }).strict();
export const adjustmentInput = createExpenseInput.extend({ adjustmentReason: z.string().trim().min(1).max(1000) });
export const expenseQuery = z
  .object({
    q: z.string().trim().max(200).optional(),
    from: calendarDate.optional(),
    to: calendarDate.optional(),
    createdById: id.optional(),
    reimbursableToId: id.optional(),
    jobId: id.optional(),
    accountingCodeId: id.optional(),
    status: z.enum(['NOT_REQUIRED', 'PENDING', 'PAID']).optional(),
    scope: z.enum(['ALL', 'JOB', 'GENERAL']).default('ALL'),
    deleted: z.enum(['exclude', 'include', 'only']).default('exclude'),
    sort: z.enum(['DATE_DESC', 'DATE_ASC', 'AMOUNT_DESC', 'NAME_ASC']).default('DATE_DESC'),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(1000000).default(0),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (Boolean(value.from) !== Boolean(value.to))
      ctx.addIssue({ code: 'custom', message: 'Provide both from and to' });
    if (
      value.from &&
      value.to &&
      (value.to < value.from || Date.parse(value.to) - Date.parse(value.from) > 365 * 86400000)
    )
      ctx.addIssue({ code: 'custom', message: 'Inclusive date range must be at most 366 days' });
  });
export type ExpenseQuery = z.infer<typeof expenseQuery>;
export const expenseSelections = z
  .array(z.object({ id, version }).strict())
  .max(500)
  .refine((values) => new Set(values.map((item) => item.id)).size === values.length, 'Duplicate expense selection');
export function reimbursementStatus(expense: { reimbursableToId: string | null; paidAt: Date | null }) {
  return expense.paidAt ? 'PAID' : expense.reimbursableToId ? 'PENDING' : 'NOT_REQUIRED';
}
export function validateReimbursement(amountCents: number, recipient: string | null) {
  if (recipient && amountCents <= 0)
    throw new BadRequestException('Credits cannot be reimbursable; no deduction from wages is implied');
}
export function assertVersion(actual: number, expected: number) {
  if (actual !== expected) throw new ConflictException('Expense changed; refresh before continuing');
}
export function safeTotal(value: number) {
  if (!Number.isSafeInteger(value))
    throw new BadRequestException('Amount exceeds supported integer precision; narrow the selection');
  return value;
}
export const normalizeCode = (label: string) => label.normalize('NFKC').trim().toLocaleLowerCase('en');
