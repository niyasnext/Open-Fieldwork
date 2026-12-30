const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const {
  requirementFromForm,
  requirementToForm,
  requirementSummary,
  remainingRequired,
  applicationLabel,
  depositState,
  availableDeposits,
  defaultApplication,
  balanceLabel,
  depositMethodLabel,
  paidMethodLabel,
  depositEditBody,
  voidReasonLabel,
  canRefundDeposit,
  canVoidDeposit,
  canEditDeposit,
} = load('deposit-presentation');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('form values become API requirements and back', () => {
  assert.deepEqual(plain(requirementFromForm('PERCENT', '25')), { kind: 'PERCENT', value: 2500 });
  assert.deepEqual(plain(requirementFromForm('PERCENT', '12.5')), { kind: 'PERCENT', value: 1250 });
  assert.deepEqual(plain(requirementFromForm('FIXED', '120.40')), { kind: 'FIXED', value: 12040 });
  assert.deepEqual(plain(requirementFromForm('NONE', '50')), { kind: 'NONE', value: 0 });
  assert.equal(requirementFromForm('FIXED', ''), null);
  assert.equal(requirementFromForm('PERCENT', '-1'), null);
  assert.equal(requirementToForm('PERCENT', 2500), '25');
  assert.equal(requirementToForm('FIXED', 12040), '120.4');
  assert.equal(requirementToForm('NONE', 0), '');
  assert.equal(requirementSummary('PERCENT', 2500), '25% of the quote total');
  assert.equal(requirementSummary('FIXED', 100), 'Fixed amount');
  assert.equal(requirementSummary(undefined, undefined), 'No deposit required');
});

test('deposit states, remaining requirement and application defaults', () => {
  assert.equal(
    remainingRequired(5000, [
      { amountCents: 2000, voidedAt: null },
      { amountCents: 2500, voidedAt: '2026-10-16' },
    ]),
    3000,
    'voided deposits do not count',
  );
  assert.equal(remainingRequired(5000, [{ amountCents: 6000, voidedAt: null }]), 0);
  assert.equal(applicationLabel({ releasedAt: null, releaseReason: null }), 'Applied');
  assert.equal(
    applicationLabel({ releasedAt: 'x', releaseReason: 'INVOICE_VOIDED' }),
    'Returned to credit (invoice voided)',
  );
  assert.equal(applicationLabel({ releasedAt: 'x', releaseReason: 'REMOVED' }), 'Removed (returned to credit)');
  assert.deepEqual(
    [
      { voidedAt: 'x', availableCents: 0, appliedCents: 0 },
      { voidedAt: null, availableCents: 100, appliedCents: 0 },
      { voidedAt: null, availableCents: 50, appliedCents: 50 },
      { voidedAt: null, availableCents: 0, appliedCents: 100 },
    ].map(depositState),
    ['Voided', 'Unapplied', 'Partly applied', 'Fully applied'],
  );
  assert.deepEqual(
    plain(
      availableDeposits([
        { id: 'a', voidedAt: null, availableCents: 100 },
        { id: 'b', voidedAt: 'x', availableCents: 500 },
        { id: 'c', voidedAt: null, availableCents: 0 },
        { id: 'd', voidedAt: null, availableCents: 300 },
      ]).map((row) => row.id),
    ),
    ['d', 'a'],
  );
  assert.equal(defaultApplication(5000, 3000), 3000);
  assert.equal(defaultApplication(2000, 3000), 2000);
  assert.equal(defaultApplication(0, 3000), 0);
  assert.deepEqual(
    [balanceLabel(100), balanceLabel(-1), balanceLabel(0)],
    ['Client owes', 'Credit on account', 'Settled'],
  );
  assert.equal(depositMethodLabel('BANK_TRANSFER'), 'Bank transfer');
  assert.equal(depositMethodLabel('UNKNOWN'), 'Other');
});

test('A deposit correction sends only what changed', () => {
  const deposit = { method: 'CASH', reference: null, version: 2, receivedDay: '2026-10-01' };
  const iso = (day) => `${day}T06:30:00.000Z`;
  assert.equal(
    depositEditBody(deposit, { method: 'CASH', reference: '  ', receivedDay: '2026-10-01' }, iso),
    null,
    'nothing changed',
  );
  assert.deepEqual(
    plain(depositEditBody(deposit, { method: 'CHECK', reference: ' Check 1042 ', receivedDay: '2026-10-01' }, iso)),
    { version: 2, method: 'CHECK', reference: 'Check 1042' },
  );
  assert.deepEqual(
    plain(
      depositEditBody(
        { ...deposit, reference: 'Old' },
        { method: 'CASH', reference: '', receivedDay: '2026-09-30' },
        iso,
      ),
    ),
    { version: 2, reference: null, receivedAt: '2026-09-30T06:30:00.000Z' },
    'a cleared reference and a new day',
  );
  assert.deepEqual(
    plain(
      depositEditBody(
        { method: 'CASH', reference: null, receivedDay: '2026-10-01' },
        { method: 'OTHER', reference: '', receivedDay: '' },
        iso,
      ),
    ),
    { version: 1, method: 'OTHER' },
    'older deposits count as version 1',
  );
  assert.deepEqual(['DUPLICATE', 'REFUNDED', 'RECORDED_IN_ERROR', null].map(voidReasonLabel), [
    'Duplicate',
    'Refunded to the client',
    'Recorded in error',
    'Recorded in error',
  ]);
});

test('Refunded deposit credit, and when a deposit is refunded or voided', () => {
  const deposit = (extra = {}) => ({
    voidedAt: null,
    voidReason: null,
    amountCents: 500,
    appliedCents: 0,
    availableCents: 500,
    refundedCents: 0,
    ...extra,
  });
  assert.equal(depositState(deposit({ refundedCents: 200, availableCents: 300 })), 'Partly refunded');
  assert.equal(
    depositState(deposit({ refundedCents: 200, appliedCents: 300, availableCents: 0 })),
    'Partly refunded',
    'the rest applied',
  );
  assert.equal(depositState(deposit({ refundedCents: 500, availableCents: 0 })), 'Refunded', 'all of it returned');
  assert.equal(depositState(deposit({ voidedAt: 'x', voidReason: 'REFUNDED', availableCents: 0 })), 'Refunded');
  assert.equal(depositState(deposit()), 'Unapplied', 'older views without refunds are unchanged');
  assert.deepEqual(
    [deposit(), deposit({ availableCents: 0, appliedCents: 500 }), deposit({ voidedAt: 'x', availableCents: 0 })].map(
      canRefundDeposit,
    ),
    [true, false, false],
  );
  assert.deepEqual(
    [
      deposit(),
      deposit({ refundedCents: 100, availableCents: 400 }),
      deposit({ appliedCents: 1, availableCents: 499 }),
      deposit({ voidedAt: 'x' }),
    ].map(canVoidDeposit),
    [true, false, false, false],
  );
});

test('A deposit paid online is refunded, never edited or voided', () => {
  const online = { voidedAt: null, paidOnline: true, appliedCents: 0, availableCents: 500, refundedCents: 0 };
  assert.deepEqual([canEditDeposit(online), canVoidDeposit(online), canRefundDeposit(online)], [false, false, true]);
  assert.deepEqual([canEditDeposit({ voidedAt: null }), canEditDeposit({ voidedAt: 'x' })], [true, false]);
});

test('A payment or deposit paid online reads "Card (online)", a test-gateway one says so, staff-recorded ones keep their label', () => {
  assert.equal(paidMethodLabel('CARD'), 'Card (processed externally)');
  assert.equal(paidMethodLabel('CARD', { online: false, test: false }), 'Card (processed externally)');
  assert.equal(paidMethodLabel('CARD', { online: true }), 'Card (online)');
  assert.equal(paidMethodLabel('CARD', { online: true, test: true }), 'Card (online, test gateway)');
  assert.equal(paidMethodLabel('BANK_TRANSFER', { online: true }), 'Bank transfer (online)');
  assert.equal(paidMethodLabel('CASH'), 'Cash');
});
