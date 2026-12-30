const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { appliedLabel, ledgerQuery, presetRange, ledgerStatus, notReceived } = load('payments');

test('date presets are inclusive company-local ranges', () => {
  const today = '2026-03-15';
  assert.deepEqual({ ...presetRange('THIS_MONTH', today) }, { from: '2026-03-01', to: '2026-03-15' });
  assert.deepEqual({ ...presetRange('LAST_MONTH', today) }, { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual({ ...presetRange('LAST_30', today) }, { from: '2026-02-14', to: '2026-03-15' });
  assert.deepEqual({ ...presetRange('THIS_YEAR', today) }, { from: '2026-01-01', to: '2026-03-15' });
  assert.deepEqual({ ...presetRange('LAST_12_MONTHS', today) }, { from: '2025-03-16', to: '2026-03-15' });
  assert.deepEqual({ ...presetRange('LAST_MONTH', '2026-01-10') }, { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual({ ...presetRange('ALL', today) }, { from: '', to: '' });
  assert.deepEqual(
    { ...presetRange('CUSTOM', today, { from: '2026-01-05', to: '2026-01-06' }) },
    { from: '2026-01-05', to: '2026-01-06' },
  );
});

test('the query carries only chosen filters and the page', () => {
  const base = { search: '', kind: '', status: '', method: '', preset: 'ALL', from: '', to: '' };
  assert.equal(ledgerQuery(base, '2026-03-15', 0), 'limit=25&offset=0');
  assert.equal(
    ledgerQuery(
      { ...base, search: ' #12 ', kind: 'DEPOSIT', status: 'VOIDED', method: 'CHECK', preset: 'THIS_MONTH' },
      '2026-03-15',
      2,
    ),
    'limit=25&offset=50&search=%2312&kind=DEPOSIT&status=VOIDED&method=CHECK&from=2026-03-01&to=2026-03-15',
  );
});

test('rows say what they paid for', () => {
  assert.equal(
    appliedLabel({ kind: 'PAYMENT', multiInvoice: false, appliedTo: [{ number: 12 }], quoteNumber: null }),
    'Invoice #12',
  );
  assert.equal(
    appliedLabel({
      kind: 'PAYMENT',
      multiInvoice: true,
      appliedTo: [{ number: 10 }, { number: 12 }],
      quoteNumber: null,
    }),
    'Invoices #10, #12',
  );
  // Deposit credit returned to the client has no invoice.
  assert.equal(
    appliedLabel({ kind: 'REFUND', multiInvoice: false, appliedTo: [{ number: 12 }], quoteNumber: null }),
    'Refund · invoice #12',
  );
  assert.equal(
    appliedLabel({ kind: 'REFUND', multiInvoice: false, appliedTo: [], quoteNumber: 7 }),
    'Refund · deposit for quote #7',
  );
  assert.equal(
    appliedLabel({ kind: 'REFUND', multiInvoice: false, appliedTo: [], quoteNumber: null }),
    'Refund · deposit on account',
  );
  assert.equal(
    appliedLabel({ kind: 'DEPOSIT', multiInvoice: false, appliedTo: [], quoteNumber: 4 }),
    'Deposit for quote #4',
  );
  assert.equal(
    appliedLabel({ kind: 'DEPOSIT', multiInvoice: false, appliedTo: [{ number: 14 }], quoteNumber: null }),
    'Deposit on account · applied to #14',
  );
});

test('Payment states: online attempts that did not succeed have their own label and badge, and do not count', () => {
  assert.equal(
    appliedLabel({ kind: 'ONLINE', multiInvoice: false, appliedTo: [{ number: 28 }], quoteNumber: null }),
    'Online payment · invoice #28',
  );
  assert.equal(
    appliedLabel({ kind: 'ONLINE', multiInvoice: false, appliedTo: [], quoteNumber: 26 }),
    'Online deposit · quote #26',
  );
  assert.deepEqual(
    ['PENDING', 'REVIEW', 'FAILED', 'CANCELED', 'EXPIRED', 'RECORDED'].map((status) =>
      JSON.parse(JSON.stringify(ledgerStatus(status))),
    ),
    [
      { tone: 'amber', label: 'Pending' },
      { tone: 'red', label: 'Needs review' },
      { tone: 'red', label: 'Failed' },
      { tone: 'gray', label: 'Cancelled' },
      { tone: 'gray', label: 'Expired' },
      { tone: 'green', label: 'Recorded' },
    ],
  );
  assert.deepEqual([notReceived({ kind: 'ONLINE' }), notReceived({ kind: 'PAYMENT' })], [true, false]);
  assert.equal(
    ledgerQuery(
      { search: '', kind: 'ONLINE', status: 'REVIEW', method: '', preset: 'ALL', from: '', to: '' },
      '2026-10-20',
      0,
    ),
    'limit=25&offset=0&kind=ONLINE&status=REVIEW',
  );
});
