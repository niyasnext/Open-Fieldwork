const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const schedule = load('payment-schedule');
const plain = (value) => JSON.parse(JSON.stringify(value));
const row = (description, amount, extra = {}) => ({
  key: description,
  description,
  amount,
  locked: false,
  fixed: false,
  ...extra,
});

test('Percentages and amounts are typed to two decimals', () => {
  assert.equal(schedule.parseValue('PERCENT', '25'), 2500);
  assert.equal(schedule.parseValue('PERCENT', '33.33%'), 3333);
  assert.equal(schedule.parseValue('PERCENT', '12.5'), 1250);
  assert.equal(schedule.parseValue('FIXED', '$1,250.50'), 125050);
  for (const bad of ['', '0', '-5', '1.234', 'abc', '100'])
    assert.equal(schedule.parseValue('PERCENT', bad), null, bad);
  assert.equal(schedule.parseValue('FIXED', '0.00'), null);
  assert.equal(schedule.valueText('PERCENT', 3333), '33.33');
  assert.equal(schedule.valueText('PERCENT', 2500), '25');
  assert.equal(schedule.valueText('FIXED', 125050), '1250.50');
  assert.equal(schedule.percentText(1250), '12.5%');
});

test('The editor previews each amount and the last row takes the remainder', () => {
  const summary = schedule.draftSummary(
    'PERCENT',
    [row('Deposit', '33.33'), row('Progress', '33.33'), row('Final', '33.34')],
    10001,
  );
  assert.deepEqual(plain(summary.amounts), [3333, 3333, 3335]);
  assert.equal(summary.sum, 10000);
  assert.deepEqual(plain(summary.problems), []);
  const short = schedule.draftSummary('PERCENT', [row('Deposit', '30'), row('Final', '60')], 10000);
  assert.equal(short.difference, 1000);
  assert.deepEqual(plain(short.problems), ['The percentages add up to 90%, not 100%.']);
  const fixed = schedule.draftSummary('FIXED', [row('Deposit', '250'), row('Final', '750')], 100000);
  assert.deepEqual(plain(fixed.amounts), [25000, 75000]);
  assert.deepEqual(plain(fixed.problems), []);
  assert.deepEqual(
    plain(schedule.draftSummary('FIXED', [row('Deposit', '250'), row('Final', '700')], 100000).problems),
    ['The installments must add up to the job total.'],
  );
  assert.deepEqual(plain(schedule.draftSummary('PERCENT', [row('', '50'), row('Final', '50')], 10000).problems), [
    'Describe each installment.',
  ]);
  assert.ok(
    schedule
      .draftSummary('PERCENT', [row('A', '50'), row('B', '50')], 1)
      .problems.includes('The job total is too small to split into this many installments.'),
  );
});

test('Invoiced rows count at what they billed', () => {
  // The job grew from 1,000.00 to 1,200.00 after the 30% deposit billed 300.00.
  const rows = [
    row('Deposit', '30', { id: 'a', locked: true, fixed: true, billedCents: 30000 }),
    row('Progress', '30'),
    row('Final', '40'),
  ];
  const summary = schedule.draftSummary('PERCENT', rows, 120000);
  assert.deepEqual(plain(summary.amounts), [30000, 36000, 54000]);
  const fixed = schedule.draftSummary(
    'FIXED',
    [row('Deposit', '250', { id: 'a', locked: true, fixed: true, billedCents: 25000 }), row('Final', '950')],
    120000,
  );
  assert.deepEqual(plain(fixed.problems), []);
  assert.deepEqual(
    plain(schedule.schedulePayload('FIXED', [row('Deposit', '250', { id: 'a' }), row(' Final ', '950')])),
    {
      kind: 'FIXED',
      installments: [
        { id: 'a', description: 'Deposit', value: 25000 },
        { description: 'Final', value: 95000 },
      ],
    },
  );
});

test('Rows that have or had an invoice keep their place', () => {
  const rows = [
    row('A', '25', { fixed: true, locked: true }),
    row('B', '25'),
    row('C', '25', { fixed: true }),
    row('D', '25'),
  ];
  assert.deepEqual(
    [0, 1, 2, 3].map((index) => schedule.removable(rows, index)),
    [false, false, false, true],
  );
  assert.equal(schedule.removable([row('A', '50'), row('B', '50')], 1), false, 'a schedule keeps two installments');
});

test('The editor starts from the saved schedule, or a deposit and a final payment', () => {
  assert.deepEqual(plain(schedule.draftRows(null).rows.map((item) => [item.description, item.amount])), [
    ['Deposit', '50'],
    ['Final payment', '50'],
  ]);
  const saved = {
    kind: 'FIXED',
    installments: [
      {
        id: 'a',
        description: 'Deposit',
        kind: 'FIXED',
        value: 25000,
        plannedCents: 25000,
        fixed: true,
        invoice: { id: 'inv' },
      },
      { id: 'b', description: 'Final', kind: 'FIXED', value: 75000, plannedCents: 75000, fixed: false, invoice: null },
    ],
  };
  const draft = schedule.draftRows(saved);
  assert.equal(draft.kind, 'FIXED');
  assert.deepEqual(plain(draft.rows.map((item) => [item.id, item.amount, item.locked, item.billedCents])), [
    ['a', '250.00', true, 25000],
    ['b', '750.00', false, null],
  ]);
});

test('The progress bar shows paid, awaiting payment and draft shares', () => {
  assert.deepEqual(
    plain(
      schedule.progressSegments({
        jobTotalCents: 10000,
        progress: { paidCents: 2500, awaitingCents: 2500, draftCents: 1000, remainingCents: 4000 },
      }),
    ),
    { paid: 25, awaiting: 25, draft: 10 },
  );
  assert.deepEqual(
    plain(
      schedule.progressSegments({
        jobTotalCents: 0,
        progress: { paidCents: 0, awaitingCents: 0, draftCents: 0, remainingCents: 0 },
      }),
    ),
    { paid: 0, awaiting: 0, draft: 0 },
  );
  assert.equal(
    schedule.installmentTitle({ position: 2, count: 3, description: 'Progress payment' }),
    'Installment 2 of 3 · Progress payment',
  );
});

test('A quote schedule edits from its saved rows and names the quote in its checks', () => {
  const saved = {
    scheduled: true,
    kind: 'FIXED',
    firstIsDeposit: true,
    quoteTotalCents: 110000,
    problems: [],
    installments: [
      {
        position: 1,
        description: 'Deposit',
        kind: 'FIXED',
        value: 40000,
        amountCents: 40000,
        deposit: true,
        last: false,
      },
      {
        position: 2,
        description: 'Balance',
        kind: 'FIXED',
        value: 70000,
        amountCents: 70000,
        deposit: false,
        last: true,
      },
    ],
  };
  const draft = schedule.quoteDraftRows(saved);
  assert.equal(draft.kind, 'FIXED');
  assert.deepEqual(plain(draft.rows.map((row) => [row.description, row.amount, row.locked, row.fixed, row.id])), [
    ['Deposit', '400.00', false, false, null],
    ['Balance', '700.00', false, false, null],
  ]);
  assert.deepEqual(plain(schedule.quoteDraftRows(null).rows.map((row) => row.description)), [
    'Deposit',
    'Final payment',
  ]);
  assert.deepEqual(plain(schedule.draftSummary('FIXED', draft.rows, 100000, 'quote').problems), [
    'The installments must add up to the quote total.',
  ]);
  assert.equal(schedule.shareText({ kind: 'PERCENT', value: 2500 }), '25%');
  assert.equal(schedule.shareText({ kind: 'FIXED', value: 40000 }), 'Fixed');
});
