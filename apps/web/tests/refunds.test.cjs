const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const refunds = load('refunds');
const payments = load('payments');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Refunded payments carry their labels and can be refunded while money is left on a paid invoice', () => {
  assert.deepEqual(
    [
      refunds.refundStatusLabel('REFUNDED'),
      refunds.refundStatusLabel('PARTIALLY_REFUNDED'),
      refunds.refundStatusLabel(null),
    ],
    ['Refunded', 'Partially refunded', null],
  );
  assert.equal(refunds.canRefund({ amountCents: 1000, refundableCents: 400 }, 'PARTIALLY_PAID'), true);
  assert.equal(refunds.canRefund({ amountCents: 1000, refundableCents: 0 }, 'ISSUED'), false);
  assert.equal(refunds.canRefund({ amountCents: 1000 }, 'BAD_DEBT'), false);
  assert.match(refunds.refundCopy, /outside Open Fieldwork/);
});

test('the refund form sends cents, the method and only the details given', () => {
  assert.deepEqual(
    plain(
      refunds.refundBody(
        { amount: 25, method: 'CASH', reference: ' ', note: 'Job cancelled', key: 'refund-key-1' },
        10000,
      ),
    ),
    { amountCents: 2500, method: 'CASH', idempotencyKey: 'refund-key-1', note: 'Job cancelled' },
  );
  assert.throws(() => refunds.refundBody({ amount: 0, method: 'CASH', key: 'k' }, 10000), /greater than zero/);
  assert.throws(
    () => refunds.refundBody({ amount: 101, method: 'CASH', key: 'k' }, 10000),
    /At most 100\.00 can be refunded on this payment\./,
  );
  assert.throws(
    () => refunds.refundBody({ amount: 5, method: 'CASH', key: 'k' }, 400, 'from this deposit'),
    /At most 4\.00 can be refunded from this deposit\./,
    ' wording for deposits',
  );
});

test('a refund returned today is dated now, an earlier day at noon', () => {
  const atNoon = (day) => `${day} at noon`;
  assert.equal(refunds.refundDate('2030-05-04', '2030-05-04', atNoon), undefined);
  assert.equal(refunds.refundDate('', '2030-05-04', atNoon), undefined);
  assert.equal(refunds.refundDate('2030-05-03', '2030-05-04', atNoon), '2030-05-03 at noon');
});

test('the payments list labels refunds and refunded deposits', () => {
  assert.equal(
    payments.appliedLabel({ kind: 'REFUND', multiInvoice: false, appliedTo: [{ number: 7 }], quoteNumber: null }),
    'Refund · invoice #7',
  );
  assert.deepEqual(plain(payments.ledgerStatus('REFUNDED')), { tone: 'amber', label: 'Refunded' });
  assert.deepEqual(plain(payments.ledgerStatus('VOIDED')), { tone: 'red', label: 'Voided' });
});
