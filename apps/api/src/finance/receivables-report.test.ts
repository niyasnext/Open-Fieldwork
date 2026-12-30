import assert from 'node:assert/strict';
import test from 'node:test';
import {
  agedBucket,
  agedQuery,
  bucketLabels,
  invoiceAging,
  projectedBucket,
  projectedQuery,
  receivablesCsvQuery,
  receivableColumns,
} from './receivables-report';

test('Projected Income Report: categories by days until due, late first', () => {
  assert.deepEqual([null, -1, -400, 0, 6, 7, 30, 31, 60, 61, 365].map(projectedBucket), [
    'NO_DUE_DATE',
    'LATE',
    'LATE',
    'WITHIN_7_DAYS',
    'WITHIN_7_DAYS',
    'IN_7_TO_30_DAYS',
    'IN_7_TO_30_DAYS',
    'IN_31_TO_60_DAYS',
    'IN_31_TO_60_DAYS',
    'LATER',
    'LATER',
  ]);
  assert.equal(bucketLabels.IN_7_TO_30_DAYS, 'Due in 7 to 30 days');
});

test('Aged Receivables: late invoices by how late they are', () => {
  assert.deepEqual([1, 30, 31, 60, 61, 90, 91, 500].map(agedBucket), [
    'OVERDUE_1_TO_30',
    'OVERDUE_1_TO_30',
    'OVERDUE_31_TO_60',
    'OVERDUE_31_TO_60',
    'OVERDUE_61_TO_90',
    'OVERDUE_61_TO_90',
    'OVERDUE_OVER_90',
    'OVERDUE_OVER_90',
  ]);
  assert.equal(
    projectedQuery.safeParse({ bucket: 'OVERDUE_1_TO_30' }).success,
    false,
    'each view has its own categories',
  );
  assert.equal(agedQuery.safeParse({ bucket: 'LATE' }).success, false);
  assert.equal(receivablesCsvQuery.parse({}).view, 'PROJECTED');
});

test('Invoice aging of the business report: an invoice due today is current until the next local day', () => {
  // Noon in Kolkata on October 16.
  const invoice = { dueAt: new Date('2026-10-16T06:30:00Z'), totalCents: 1000, paidCents: 400 };
  const aging = (now: string, invoices = [invoice]) =>
    Object.values(invoiceAging(invoices, new Date(now), 'Asia/Kolkata'));
  assert.deepEqual(aging('2026-10-16T18:29:00Z'), [600, 0, 0, 0], 'the evening of the due day');
  assert.deepEqual(aging('2026-10-16T18:31:00Z'), [0, 600, 0, 0], 'the next local day');
  assert.deepEqual(aging('2026-11-15T06:00:00Z'), [0, 600, 0, 0], '30 days late');
  assert.deepEqual(aging('2026-11-16T06:00:00Z'), [0, 0, 600, 0], '31 days late');
  assert.deepEqual(aging('2026-12-15T06:00:00Z'), [0, 0, 600, 0], '60 days late');
  assert.deepEqual(aging('2026-12-16T06:00:00Z'), [0, 0, 0, 600], '61 days late');
  assert.deepEqual(
    Object.values(invoiceAging([{ ...invoice, dueAt: null }], new Date('2027-01-01T00:00:00Z'), 'Asia/Kolkata')),
    [600, 0, 0, 0],
    'no due date',
  );
});

test("The columns after Invoice #, and the CSV's column choice", () => {
  assert.deepEqual(
    receivableColumns('PROJECTED').map((column) => column.key),
    [
      'client',
      'clientEmail',
      'clientPhone',
      'subject',
      'issuedDate',
      'dueDate',
      'days',
      'category',
      'total',
      'balance',
    ],
  );
  assert.deepEqual(
    [
      receivableColumns('PROJECTED').find((column) => column.key === 'days')!.label,
      receivableColumns('AGED').find((column) => column.key === 'days')!.label,
    ],
    ['Days until due', 'Days late'],
  );
  assert.equal(receivablesCsvQuery.parse({ view: 'AGED', columns: 'client,balance' }).columns, 'client,balance');
});
