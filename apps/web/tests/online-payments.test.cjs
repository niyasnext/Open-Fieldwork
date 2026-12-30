const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { payable, returnMessage, reviewText, staffStatus, depositDue, depositPayable, partialRange, invoicePayBody } =
  load('online-payments');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Which invoices can be paid online', () => {
  const on = { onlinePayments: true, test: true, methods: { card: true, bank: false } };
  assert.equal(payable({ status: 'ISSUED', totalCents: 5000, paidCents: 0 }, on), true);
  assert.equal(payable({ status: 'PARTIALLY_PAID', totalCents: 5000, paidCents: 2000 }, on), true);
  assert.equal(payable({ status: 'PAID', totalCents: 5000, paidCents: 5000 }, on), false);
  assert.equal(payable({ status: 'ISSUED', totalCents: 5000, paidCents: 5000 }, on), false);
  assert.equal(payable({ status: 'ISSUED', totalCents: 5000, paidCents: 0 }, { ...on, onlinePayments: false }), false);
  assert.equal(payable({ status: 'ISSUED', totalCents: 5000, paidCents: 0 }, null), false);
});

test('Coming back from the payment page never claims a payment the provider has not confirmed', () => {
  const message = (status, test = false) => plain(returnMessage({ status, invoiceNumber: 7, test }, 'Gulf Gardens'));
  assert.deepEqual(message('PENDING'), { tone: 'info', done: false, text: 'Confirming your payment for invoice #7…' });
  assert.deepEqual(message('SUCCEEDED', true), {
    tone: 'success',
    done: true,
    text: 'Payment received for invoice #7. Thank you. This was a test payment; no money moved.',
  });
  assert.match(message('REVIEW').text, /was received and Gulf Gardens is checking it before it is applied/);
  assert.match(message('FAILED').text, /did not go through\. Nothing was charged/);
  assert.match(message('CANCELED').text, /cancelled\. Nothing was charged/);
  assert.match(message('EXPIRED').text, /expired\. Nothing was charged/);
  assert.equal(staffStatus.REVIEW, 'Taken, not applied: needs review');
  assert.match(reviewText.BALANCE_CHANGED, /balance changed/);
});

test('Approve & Pay Deposit: the deposit still to pay on an approved quote, and its messages', () => {
  const on = { onlinePayments: true, test: true, methods: { card: true, bank: false } };
  assert.equal(depositDue({ status: 'APPROVED', depositCents: 5000, depositPaidCents: 2000 }), 3000);
  assert.equal(depositDue({ status: 'CONVERTED', depositCents: 5000 }), 5000);
  assert.deepEqual(
    ['AWAITING_RESPONSE', 'DRAFT', 'ARCHIVED', 'CHANGES_REQUESTED'].map((status) =>
      depositDue({ status, depositCents: 5000 }),
    ),
    [0, 0, 0, 0],
    'only after approval',
  );
  assert.equal(
    depositDue({ status: 'APPROVED', depositCents: 5000, depositPaidCents: 6000 }),
    0,
    'never below nothing',
  );
  assert.equal(depositPayable({ status: 'APPROVED', depositCents: 5000 }, on), true);
  assert.equal(depositPayable({ status: 'APPROVED', depositCents: 5000 }, { ...on, onlinePayments: false }), false);
  assert.equal(depositPayable({ status: 'APPROVED', depositCents: 5000, depositPaidCents: 5000 }, on), false);
  const deposit = (status) =>
    plain(
      returnMessage(
        { status, kind: 'DEPOSIT', quoteNumber: 12, invoiceNumber: null, test: true },
        'Gulf Gardens',
        'estimate',
      ),
    );
  assert.equal(
    deposit('SUCCEEDED').text,
    'Payment received for the deposit for estimate #12. Thank you. This was a test payment; no money moved.',
  );
  assert.equal(
    deposit('REVIEW').text,
    'Your payment for the deposit for estimate #12 was received and Gulf Gardens is checking it before it is applied. This was a test payment; no money moved.',
  );
  assert.equal(
    deposit('FAILED').text,
    'The payment for the deposit for estimate #12 did not go through. Nothing was charged. You can try again.',
  );
  assert.equal(
    plain(returnMessage({ status: 'SUCCEEDED', kind: 'INVOICE', invoiceNumber: 7, test: false }, 'Gulf Gardens')).text,
    'Payment received for invoice #7. Thank you.',
    'invoices unchanged',
  );
  assert.match(reviewText.DEPOSIT_CHANGED, /^Another deposit was recorded for this quote/);
});

test('Part of an invoice online, when the business allows it on that invoice', () => {
  assert.deepEqual(plain(partialRange({ totalCents: 12500, paidCents: 2500, allowPartialOnline: true })), {
    allowed: true,
    min: 100,
    max: 10000,
  });
  assert.deepEqual(
    plain(partialRange({ totalCents: 12500, paidCents: 0 })),
    { allowed: false, min: 12500, max: 12500 },
    'off by default: the whole balance',
  );
  assert.equal(
    partialRange({ totalCents: 12500, allowPartialOnline: true, pricingMode: 'PROGRESS' }).allowed,
    false,
    'never on progress invoices',
  );
  assert.deepEqual(
    plain(partialRange({ totalCents: 60, allowPartialOnline: true })),
    { allowed: true, min: 60, max: 60 },
    'under 1.00, the whole balance',
  );
  const range = partialRange({ totalCents: 10000, allowPartialOnline: true });
  assert.deepEqual(plain(invoicePayBody('40.50', range)), { amountCents: 4050 });
  assert.deepEqual(plain(invoicePayBody('100.00', range)), {}, 'the whole balance sends nothing');
  assert.deepEqual(plain(invoicePayBody('', range)), {});
  assert.deepEqual(
    plain(invoicePayBody('40', { allowed: false, min: 10000, max: 10000 })),
    {},
    'not allowed: always the balance',
  );
  assert.throws(() => invoicePayBody('0.50', range), /Enter an amount from 1.00 to 100.00./);
  assert.throws(() => invoicePayBody('100.01', range), /from 1.00 to 100.00/);
});
