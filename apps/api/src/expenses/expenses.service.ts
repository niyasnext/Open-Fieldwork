import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { accessibleJob, Actor, admin } from '../common/access';
import { csvFile } from '../common/csv';
import { nameAndAddressOnly } from '../common/permissions';
import { PrismaService, record } from '../common/prisma';
import { id, parse } from '../common/validation';
import { localDate, localMidnight } from '../time/time-policy';
import { version } from '../time/time-input';
import {
  accessibleExpense,
  assertExpenseEditable,
  expenseInclude,
  expenseScope,
  expenseSnapshot,
  json,
  ownExpensesOnly,
  presentExpense,
} from './expense-access';
import {
  adjustmentInput,
  assertVersion,
  createExpenseInput,
  deleteExpenseInput,
  expenseQuery,
  ExpenseQuery,
  legacyExpenseInput,
  normalizeCode,
  safeTotal,
  updateExpenseInput,
  validateReimbursement,
} from './expense-policy';

type Tx = Prisma.TransactionClient;
const person = { id: true, name: true, active: true } as const;
const codeSelect = { id: true, label: true, active: true, version: true, createdAt: true, updatedAt: true } as const;
const receiptSelect = {
  id: true,
  expenseId: true,
  fileName: true,
  contentType: true,
  size: true,
  status: true,
  createdAt: true,
  completedAt: true,
  deletedAt: true,
} as const;
export { receiptSelect };

@Injectable()
export class ExpensesService {
  constructor(private readonly db: PrismaService) {}
  private async links(
    tx: Tx,
    actor: Actor,
    input: {
      jobId?: string | null;
      accountingCodeId?: string | null;
      reimbursableToId?: string | null;
      amountCents: number;
    },
    before?: {
      jobId: string | null;
      accountingCodeId: string | null;
      accountingCodeLabel: string | null;
      reimbursableToId: string | null;
    },
  ) {
    const jobId = input.jobId ?? null,
      accountingCodeId = input.accountingCodeId ?? null,
      reimbursableToId = input.reimbursableToId ?? null;
    if (jobId) {
      const job = await accessibleJob(tx, actor, jobId);
      if (jobId !== before?.jobId && job.status !== 'ACTIVE')
        throw new ConflictException('New expense links require an active job');
    }
    if (actor.role === 'FIELD' && reimbursableToId && reimbursableToId !== actor.id)
      throw new ForbiddenException('Field submissions may be reimbursable only to yourself');
    // View, record, and edit their own: office users limited to their own expenses are reimbursed themselves only.
    if (ownExpensesOnly(actor) && reimbursableToId && reimbursableToId !== actor.id)
      throw new ForbiddenException("Everyone's expenses permission required");
    validateReimbursement(input.amountCents, reimbursableToId);
    if (
      reimbursableToId &&
      !(await tx.user.findFirst({
        where: {
          id: reimbursableToId,
          companyId: actor.companyId,
          ...(reimbursableToId === before?.reimbursableToId ? {} : { active: true }),
        },
        select: { id: true },
      }))
    )
      throw new BadRequestException('Reimbursement recipient is not an eligible company employee');
    let accountingCodeLabel: string | null = null;
    if (accountingCodeId) {
      if (accountingCodeId === before?.accountingCodeId) accountingCodeLabel = before.accountingCodeLabel;
      else {
        const code = await tx.expenseCode.findFirst({
          where: { id: accountingCodeId, companyId: actor.companyId, active: true },
        });
        if (!code) throw new BadRequestException('Accounting code must be active and belong to this company');
        accountingCodeLabel = code.label;
      }
    }
    return { jobId, accountingCodeId, accountingCodeLabel, reimbursableToId };
  }
  async create(actor: Actor, body: unknown, originalExpenseId?: string) {
    if (originalExpenseId) admin(actor);
    const legacy = !originalExpenseId && !!body && typeof body === 'object' && 'incurredAt' in body;
    const adjustment = originalExpenseId ? parse(adjustmentInput, body) : null;
    const input = adjustment ?? (legacy ? parse(legacyExpenseInput, body) : parse(createExpenseInput, body));
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ actorId: actor.id, originalExpenseId: originalExpenseId ?? null, input }))
      .digest('hex');
    return this.db.serial(async (tx) => {
      if (input.idempotencyKey) {
        const prior = await tx.expenseMutation.findUnique({
          where: { companyId_key: { companyId: actor.companyId, key: input.idempotencyKey } },
        });
        if (prior) {
          if (prior.fingerprint !== fingerprint)
            throw new ConflictException('Idempotency key already used for a different expense');
          await accessibleExpense(tx, actor, prior.expenseId);
          return prior.result;
        }
      }
      if (originalExpenseId) {
        const original = await accessibleExpense(tx, actor, originalExpenseId);
        if (!original.paidAt || original.deletedAt)
          throw new ConflictException('Linked adjustments require a retained paid original');
      }
      const company = await tx.company.findUniqueOrThrow({
        where: { id: actor.companyId },
        select: { timeZone: true },
      });
      const expenseDate =
        'expenseDate' in input ? input.expenseDate : localDate(new Date(input.incurredAt), company.timeZone);
      const incurredAt =
        'incurredAt' in input ? new Date(input.incurredAt) : localMidnight(expenseDate, company.timeZone);
      const links = await this.links(tx, actor, input);
      const row = await tx.expense.create({
        data: {
          companyId: actor.companyId,
          ...links,
          name: 'name' in input ? input.name : null,
          description: input.description,
          amountCents: input.amountCents,
          expenseDate,
          incurredAt,
          createdById: actor.id,
          costBasis: 'AS_ENTERED',
          source: originalExpenseId ? 'ADJUSTMENT' : 'MANUAL',
          originalExpenseId,
          adjustmentReason: adjustment?.adjustmentReason ?? null,
        },
        include: expenseInclude,
      });
      await record(tx, actor, originalExpenseId ? 'expense.adjustment_created' : 'expense.created', 'expense', row.id, {
        before: null,
        after: json(expenseSnapshot(row)),
        ...(originalExpenseId ? { originalExpenseId } : {}),
      });
      const result = presentExpense(row, actor);
      if (input.idempotencyKey)
        await tx.expenseMutation.create({
          data: {
            companyId: actor.companyId,
            key: input.idempotencyKey,
            fingerprint,
            expenseId: row.id,
            result: json(result),
          },
        });
      return result;
    });
  }
  async get(actor: Actor, expenseId: string) {
    return this.db.$transaction(
      async (tx) => {
        const row = await accessibleExpense(tx, actor, expenseId);
        const [receipts, adjustments] = await Promise.all([
          tx.expenseReceipt.findMany({
            where: { companyId: actor.companyId, expenseId },
            select: receiptSelect,
            orderBy: { createdAt: 'asc' },
          }),
          tx.expense.findMany({
            where: { ...expenseScope(actor), originalExpenseId: expenseId },
            include: expenseInclude,
            orderBy: { createdAt: 'asc' },
          }),
        ]);
        return {
          ...presentExpense(row, actor),
          receipts,
          adjustments: adjustments.map((item) => presentExpense(item, actor)),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async update(actor: Actor, expenseId: string, body: unknown) {
    const input = parse(updateExpenseInput, body);
    return this.db.serial(async (tx) => {
      const before = await accessibleExpense(tx, actor, expenseId);
      assertExpenseEditable(before, actor);
      assertVersion(before.version, input.version);
      const { version: _, ...patch } = input;
      const links = await this.links(tx, actor, { ...before, ...patch }, before);
      const after = await tx.expense.update({
        where: { id: expenseId },
        data: { ...patch, ...links, version: { increment: 1 } },
        include: expenseInclude,
      });
      await record(tx, actor, 'expense.updated', 'expense', expenseId, {
        before: json(expenseSnapshot(before)),
        after: json(expenseSnapshot(after)),
      });
      return presentExpense(after, actor);
    });
  }
  async remove(actor: Actor, expenseId: string, body: unknown) {
    const input = parse(deleteExpenseInput, body);
    return this.db.serial(async (tx) => {
      const before = await accessibleExpense(tx, actor, expenseId);
      assertExpenseEditable(before, actor);
      assertVersion(before.version, input.version);
      const after = await tx.expense.update({
        where: { id: expenseId },
        data: { deletedAt: new Date(), deletedById: actor.id, version: { increment: 1 } },
        include: expenseInclude,
      });
      await record(tx, actor, 'expense.deleted', 'expense', expenseId, {
        before: json(expenseSnapshot(before)),
        after: json(expenseSnapshot(after)),
        reason: input.reason,
      });
      return presentExpense(after, actor);
    });
  }
  async history(actor: Actor, expenseId: string) {
    return this.db.$transaction(
      async (tx) => {
        await accessibleExpense(tx, actor, expenseId);
        const rows = await tx.auditLog.findMany({
          where: { companyId: actor.companyId, entityType: 'expense', entityId: expenseId },
          include: { actor: { select: { id: true, name: true } } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        const receipts = await tx.expenseReceipt.findMany({
          where: { companyId: actor.companyId, expenseId },
          select: { id: true, fileName: true },
        });
        const visibleSnapshot = (value: Prisma.JsonValue | undefined) => {
          if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
          if (
            ownExpensesOnly(actor) &&
            (value.createdById !== actor.id || (value.reimbursableToId && value.reimbursableToId !== actor.id))
          )
            return null;
          return value;
        };
        return {
          items: rows
            .map((row) => {
              const metadata = row.metadata as Prisma.JsonObject | null;
              const currentReceipt = receipts.find((item) => item.id === metadata?.receiptId);
              // A later sealed fingerprint must never be backfilled into an earlier event.
              const receipt = currentReceipt
                ? {
                    id: currentReceipt.id,
                    fileName: typeof metadata?.fileName === 'string' ? metadata.fileName : currentReceipt.fileName,
                    sha256: typeof metadata?.sha256 === 'string' ? metadata.sha256 : null,
                  }
                : null;
              return {
                id: row.id,
                action: row.action,
                createdAt: row.createdAt,
                actor: row.actor,
                before: visibleSnapshot(metadata?.before),
                after: visibleSnapshot(metadata?.after),
                reason: typeof metadata?.reason === 'string' ? metadata.reason : null,
                ...(receipt ? { receipt } : {}),
              };
            })
            .filter((row) => !ownExpensesOnly(actor) || row.before || row.after),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  private where(actor: Actor, input: ExpenseQuery): Prisma.ExpenseWhereInput {
    const filters: Prisma.ExpenseWhereInput[] = [expenseScope(actor)];
    if (input.from && input.to) filters.push({ expenseDate: { gte: input.from, lte: input.to } });
    for (const key of ['createdById', 'reimbursableToId', 'jobId', 'accountingCodeId'] as const)
      if (input[key]) filters.push({ [key]: input[key] });
    if (input.deleted !== 'include') filters.push({ deletedAt: input.deleted === 'only' ? { not: null } : null });
    if (input.scope !== 'ALL') filters.push({ jobId: input.scope === 'GENERAL' ? null : { not: null } });
    if (input.status === 'NOT_REQUIRED') filters.push({ reimbursableToId: null });
    if (input.status === 'PENDING') filters.push({ reimbursableToId: { not: null }, paidAt: null });
    if (input.status === 'PAID') filters.push({ paidAt: { not: null } });
    if (input.q)
      filters.push({
        OR: [
          { name: { contains: input.q, mode: 'insensitive' } },
          { description: { contains: input.q, mode: 'insensitive' } },
          { accountingCodeLabel: { contains: input.q, mode: 'insensitive' } },
          { job: { title: { contains: input.q, mode: 'insensitive' } } },
          { job: { client: { name: { contains: input.q, mode: 'insensitive' } } } },
        ],
      });
    return { AND: filters };
  }
  private order(input: ExpenseQuery): Prisma.ExpenseOrderByWithRelationInput[] {
    return [
      input.sort === 'NAME_ASC'
        ? { name: { sort: 'asc', nulls: 'last' } }
        : input.sort === 'AMOUNT_DESC'
          ? { amountCents: 'desc' }
          : { expenseDate: input.sort === 'DATE_ASC' ? 'asc' : 'desc' },
      { createdAt: 'desc' },
      { id: 'asc' },
    ];
  }
  async list(actor: Actor, query: unknown, report = false) {
    const input = parse(expenseQuery, query);
    if (report && (!input.from || !input.to))
      throw new BadRequestException('Reports require from and to business dates');
    const where = this.where(actor, input);
    return this.db.$transaction(
      async (tx) => {
        const sum = (extra: Prisma.ExpenseWhereInput) =>
          tx.expense.aggregate({
            where: { AND: [where, { deletedAt: null }, extra] },
            _sum: { amountCents: true },
            _count: { _all: true },
          });
        const [items, total, all, jobs, general, pending, paid] = await Promise.all([
          tx.expense.findMany({
            where,
            include: expenseInclude,
            orderBy: this.order(input),
            take: input.limit,
            skip: input.offset,
          }),
          tx.expense.count({ where }),
          sum({}),
          sum({ jobId: { not: null } }),
          sum({ jobId: null }),
          sum({ reimbursableToId: { not: null }, paidAt: null }),
          sum({ paidAt: { not: null } }),
        ]);
        return {
          items: items.map((row) => presentExpense(row, actor)),
          total,
          limit: input.limit,
          offset: input.offset,
          hasMore: input.offset + items.length < total,
          totals: {
            count: all._count._all,
            amountCents: safeTotal(all._sum.amountCents ?? 0),
            jobExpenseCents: safeTotal(jobs._sum.amountCents ?? 0),
            generalExpenseCents: safeTotal(general._sum.amountCents ?? 0),
            pendingReimbursementCents: safeTotal(pending._sum.amountCents ?? 0),
            paidReimbursementCents: safeTotal(paid._sum.amountCents ?? 0),
          },
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async csv(actor: Actor, query: unknown) {
    const input = parse(expenseQuery, query);
    if (!input.from || !input.to) throw new BadRequestException('Reports require from and to business dates');
    const rows = await this.db.expense.findMany({
      where: this.where(actor, input),
      include: expenseInclude,
      orderBy: this.order(input),
      take: 10001,
    });
    if (rows.length > 10000) throw new ConflictException('CSV maximum is 10000 records; narrow the report filters');
    const headers = [
      'ID',
      'Name',
      'Description',
      'Amount cents',
      'Expense date',
      'Cost basis',
      'Source',
      'Entered by',
      'Reimbursable to',
      'Status',
      'Job ID',
      'Job number',
      'Client',
      'Accounting code',
      'Original expense',
      'Deleted at',
    ];
    const lines = rows.map((row) => {
      const item = presentExpense(row, actor);
      return [
        item.id,
        item.name,
        item.description,
        item.amountCents,
        item.expenseDate,
        item.costBasis,
        item.source,
        item.createdBy?.name,
        item.reimbursableTo?.name,
        item.reimbursementStatus,
        item.jobId,
        item.job?.number,
        item.job?.clientName,
        item.accountingCodeLabel,
        item.originalExpenseId,
        item.deletedAt?.toISOString(),
      ];
    });
    return csvFile([headers, ...lines], { negativeNumbersAsText: true });
  }
  async codes(actor: Actor, query: unknown) {
    const input = parse(z.object({ includeInactive: z.enum(['true', 'false']).optional() }).strict(), query);
    return this.db.expenseCode.findMany({
      where: { companyId: actor.companyId, ...(input.includeInactive === 'true' ? {} : { active: true }) },
      select: codeSelect,
      orderBy: { label: 'asc' },
    });
  }
  async createCode(actor: Actor, body: unknown) {
    admin(actor);
    const input = parse(z.object({ label: z.string().trim().min(1).max(100) }).strict(), body);
    return this.db.serial(async (tx) => {
      const row = await tx.expenseCode.create({
        data: { companyId: actor.companyId, label: input.label, normalizedLabel: normalizeCode(input.label) },
        select: codeSelect,
      });
      await record(tx, actor, 'expense.code_created', 'expenseCode', row.id, { after: json(row) });
      return row;
    });
  }
  async updateCode(actor: Actor, codeId: string, body: unknown) {
    admin(actor);
    const input = parse(
      z
        .object({ version, label: z.string().trim().min(1).max(100).optional(), active: z.boolean().optional() })
        .strict()
        .refine((value) => Object.keys(value).length > 1, 'Provide an edit'),
      body,
    );
    return this.db.serial(async (tx) => {
      const before = await tx.expenseCode.findFirst({ where: { id: codeId, companyId: actor.companyId } });
      if (!before) throw new NotFoundException('Code not found');
      assertVersion(before.version, input.version);
      const row = await tx.expenseCode.update({
        where: { id: codeId },
        data: {
          label: input.label,
          normalizedLabel: input.label ? normalizeCode(input.label) : undefined,
          active: input.active,
          version: { increment: 1 },
        },
        select: codeSelect,
      });
      await record(tx, actor, 'expense.code_updated', 'expenseCode', codeId, {
        before: json(before),
        after: json(row),
      });
      return row;
    });
  }
  async options(actor: Actor, query: unknown) {
    const input = parse(z.object({ q: z.string().trim().max(200).optional(), jobId: id.optional() }).strict(), query);
    const jobSelect = {
      id: true,
      number: true,
      title: true,
      status: true,
      client: { select: { name: true } },
    } as const;
    // A user with client access at NAME_ADDRESS records their own general expenses; no job is offered.
    const where: Prisma.JobWhereInput = {
      companyId: actor.companyId,
      status: 'ACTIVE',
      ...(actor.role === 'FIELD' ? { visits: { some: { assignments: { some: { userId: actor.id } } } } } : {}),
      ...(nameAndAddressOnly(actor) ? { id: { in: [] } } : {}),
      ...(input.q
        ? {
            OR: [
              { title: { contains: input.q, mode: 'insensitive' } },
              { client: { name: { contains: input.q, mode: 'insensitive' } } },
              ...(/^\d+$/.test(input.q) && Number(input.q) <= 2147483647 ? [{ number: Number(input.q) }] : []),
            ],
          }
        : {}),
    };
    const [jobs, users, codes] = await Promise.all([
      this.db.job.findMany({ where, select: jobSelect, orderBy: { number: 'desc' }, take: 51 }),
      this.db.user.findMany({
        where: { companyId: actor.companyId, ...(ownExpensesOnly(actor) ? { id: actor.id } : {}) },
        select: person,
        orderBy: [{ active: 'desc' }, { name: 'asc' }],
      }),
      this.codes(actor, {}),
    ]);
    const selected = jobs.slice(0, 50);
    if (input.jobId && !selected.some((job) => job.id === input.jobId)) {
      await accessibleJob(this.db, actor, input.jobId);
      const current = await this.db.job.findUnique({ where: { id: input.jobId }, select: jobSelect });
      if (current) selected.push(current);
    }
    return {
      jobs: selected.map(({ client, ...job }) => ({ ...job, clientName: client.name })),
      jobsHasMore: jobs.length > 50,
      users,
      codes,
      canManageCodes: actor.role === 'ADMIN',
      canConfirmPayroll: actor.role === 'ADMIN',
    };
  }
  async batches(actor: Actor, query: unknown) {
    admin(actor);
    const input = parse(
      z
        .object({
          userId: id.optional(),
          limit: z.coerce.number().int().min(1).max(100).default(50),
          offset: z.coerce.number().int().min(0).max(1000000).default(0),
        })
        .strict(),
      query,
    );
    const where: Prisma.PayrollBatchWhereInput = {
      companyId: actor.companyId,
      ...(input.userId ? { userIds: { array_contains: [input.userId] } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.payrollBatch.findMany({
        where,
        include: { actor: { select: { id: true, name: true } } },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take: input.limit,
        skip: input.offset,
      }),
      this.db.payrollBatch.count({ where }),
    ]);
    return {
      items: rows.map(({ expenseItems, companyId: _, actorId, actorName, actor: __, ...row }) => ({
        ...row,
        actor: { id: actorId, name: actorName },
        expenses: expenseItems,
      })),
      total,
      limit: input.limit,
      offset: input.offset,
      hasMore: input.offset + rows.length < total,
    };
  }
  async batch(actor: Actor, batchId: string) {
    admin(actor);
    const row = await this.db.payrollBatch.findFirst({
      where: { id: batchId, companyId: actor.companyId },
      include: { actor: { select: { id: true, name: true } } },
    });
    if (!row) throw new NotFoundException('Payroll batch not found');
    const { expenseItems, companyId: _, actorId, actorName, actor: __, ...result } = row;
    return { ...result, actor: { id: actorId, name: actorName }, expenses: expenseItems };
  }
}
