import assert from 'node:assert/strict';
import test from 'node:test';
import { expenseQuery, safeTotal, signedCents, validateReimbursement } from './expense-policy';
import { assertExpenseEditable, expenseScope, FullExpense, presentExpense } from './expense-access';
import { Actor } from '../common/access';

const field: Actor = {
  id: 'field-a',
  companyId: 'company-a',
  name: 'Worker',
  email: 'worker@example.test',
  role: 'FIELD',
  hourlyCostCents: 0,
};

test('500 maximum reimbursement claims aggregate exactly beyond signed32-bit cents', () => {
  const claims = Array.from({ length: 500 }, () => signedCents.parse(100000000));
  assert.equal(safeTotal(claims.reduce((sum, value) => sum + value, 0)), 50000000000);
  assert.equal(safeTotal(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  for (const invalid of [Number.MAX_SAFE_INTEGER + 1, 12.5, Infinity, NaN]) assert.throws(() => safeTotal(invalid));
  assert.equal(signedCents.parse(-100000000), -100000000);
  for (const invalid of [0, 100000001, -100000001, 1.5]) assert.equal(signedCents.safeParse(invalid).success, false);
});

test('credits reduce recorded costs but cannot imply deductions or reimbursement', () => {
  assert.doesNotThrow(() => validateReimbursement(-12550, null));
  assert.throws(() => validateReimbursement(-12550, field.id), /Credits cannot be reimbursable/);
  assert.throws(() => validateReimbursement(0, field.id));
  assert.doesNotThrow(() => validateReimbursement(12550, field.id));
});

test('business-date reports require complete bounded ranges', () => {
  assert.equal(expenseQuery.safeParse({ from: '2024-01-01', to: '2024-12-31' }).success, true);
  assert.equal(expenseQuery.safeParse({ from: '2024-01-01', to: '2025-01-01' }).success, false);
  assert.equal(expenseQuery.safeParse({ from: '2024-01-01' }).success, false);
  assert.equal(expenseQuery.safeParse({ from: '2024-02-30', to: '2024-03-01' }).success, false);
});

test('historical field submission remains readable but reassignment and payment remove edit permissions', () => {
  const row = {
    id: 'expense-a',
    paidAt: null,
    deletedAt: null,
    createdById: field.id,
    reimbursableToId: field.id,
    job: {
      id: 'job-a',
      number: 1,
      title: 'Service',
      client: { name: 'Client' },
      visits: [{ assignments: [{ userId: 'field-b' }] }],
    },
    _count: { receipts: 1 },
    createdBy: { id: field.id, name: field.name, active: true },
    reimbursableTo: { id: field.id, name: field.name, active: true },
  } as unknown as FullExpense;
  assert.equal(presentExpense(row, field).permissions.canEdit, false);
  assert.throws(() => assertExpenseEditable(row, field), /Current job assignment/);
  const office: Actor = { ...field, id: 'office-a', role: 'OFFICE' };
  assert.doesNotThrow(() => assertExpenseEditable(row, office));
  assert.throws(() => assertExpenseEditable({ ...row, paidAt: new Date() }, office), /Paid expenses/);
  // The immutable ownership predicate must not treat a recipient's office-created
  // record, or the submitter's newly reassigned claim, as a FIELD-own submission.
  assert.deepEqual(expenseScope(field), {
    companyId: field.companyId,
    createdById: field.id,
    OR: [{ reimbursableToId: null }, { reimbursableToId: field.id }],
  });
  const projection = presentExpense(row, field);
  assert.equal('visits' in projection.job!, false);
});
