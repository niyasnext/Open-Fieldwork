import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Expense, Prisma } from '@prisma/client';
import { Actor } from '../common/access';
import { effectivePermissions } from '../common/permissions';
import { reimbursementStatus } from './expense-policy';

const person = { id: true, name: true, active: true } as const;
export const expenseInclude = {
  createdBy: { select: person },
  reimbursableTo: { select: person },
  job: {
    select: {
      id: true,
      number: true,
      title: true,
      client: { select: { name: true } },
      visits: { select: { assignments: { select: { userId: true } } } },
    },
  },
  _count: { select: { receipts: { where: { deletedAt: null } } } },
} satisfies Prisma.ExpenseInclude;
export type FullExpense = Prisma.ExpenseGetPayload<{ include: typeof expenseInclude }>;
/** Field users and office users limited to their own expenses see the ones they recorded or are reimbursed for; with expenses off, none. */
export const ownExpensesOnly = (actor: Actor) =>
  actor.role === 'FIELD' || (actor.role === 'OFFICE' && effectivePermissions(actor).expenses === 'OWN');
export const expenseScope = (actor: Actor): Prisma.ExpenseWhereInput => ({
  companyId: actor.companyId,
  ...(ownExpensesOnly(actor)
    ? { createdById: actor.id, OR: [{ reimbursableToId: null }, { reimbursableToId: actor.id }] }
    : effectivePermissions(actor).expenses === 'NONE'
      ? { id: { in: [] } }
      : {}),
});
export async function accessibleExpense(tx: Prisma.TransactionClient, actor: Actor, expenseId: string) {
  const row = await tx.expense.findFirst({ where: { ...expenseScope(actor), id: expenseId }, include: expenseInclude });
  if (!row) throw new NotFoundException('Expense not found');
  return row;
}
export function assignedExpense(row: FullExpense, actor: Actor) {
  return (
    !row.job || row.job.visits.some((visit) => visit.assignments.some((assignment) => assignment.userId === actor.id))
  );
}
export function assertExpenseEditable(row: FullExpense, actor: Actor) {
  if (row.paidAt)
    throw new ConflictException(
      'Paid expenses and receipts are immutable; an administrator can create a linked adjustment',
    );
  if (row.deletedAt) throw new ConflictException('Deleted expenses cannot be edited');
  if (actor.role === 'FIELD' && !assignedExpense(row, actor))
    throw new ForbiddenException('Current job assignment is required to edit this expense');
}
export function expenseSnapshot(row: Expense) {
  const {
    id,
    version,
    name,
    description,
    amountCents,
    expenseDate,
    incurredAt,
    costBasis,
    source,
    jobId,
    createdById,
    reimbursableToId,
    accountingCodeId,
    accountingCodeLabel,
    paidAt,
    paidById,
    payrollBatchId,
    originalExpenseId,
    adjustmentReason,
    deletedAt,
    deletedById,
    createdAt,
    updatedAt,
  } = row;
  return {
    id,
    version,
    name,
    description,
    amountCents,
    expenseDate,
    incurredAt,
    costBasis,
    source,
    jobId,
    createdById,
    reimbursableToId,
    accountingCodeId,
    accountingCodeLabel,
    paidAt,
    paidById,
    payrollBatchId,
    originalExpenseId,
    adjustmentReason,
    deletedAt,
    deletedById,
    createdAt,
    updatedAt,
  };
}
export function presentExpense(row: FullExpense, actor: Actor) {
  const canEdit = !row.paidAt && !row.deletedAt && (actor.role !== 'FIELD' || assignedExpense(row, actor));
  return {
    ...expenseSnapshot(row),
    createdBy: row.createdBy,
    reimbursableTo: row.reimbursableTo,
    job: row.job
      ? { id: row.job.id, number: row.job.number, title: row.job.title, clientName: row.job.client.name }
      : null,
    reimbursementStatus: reimbursementStatus(row),
    receiptCount: row._count.receipts,
    permissions: {
      canEdit,
      canDelete: canEdit,
      canAdjust: actor.role === 'ADMIN' && !!row.paidAt && !row.deletedAt,
      canManageReceipts: canEdit,
    },
  };
}
export const json = (value: unknown): Prisma.InputJsonObject =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonObject;
