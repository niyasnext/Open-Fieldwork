import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateMoney, nextQuoteStatus } from './money';
test('calculates fractional quantities, discount before tax and half-up cents', () => {
  assert.deepEqual(calculateMoney([{ name: 'Service', quantity: 1.005, unitPriceCents: 100 }], 1800, 1), {
    lineItems: [
      {
        name: 'Service',
        quantity: 1.005,
        unitPriceCents: 100,
        unitCostCents: 0,
        taxable: true,
        totalCents: 101,
        position: 0,
      },
    ],
    subtotalCents: 101,
    discountCents: 1,
    taxBps: 1800,
    taxCents: 18,
    totalCents: 118,
  });
});
test('mixed-tax discounts consume exempt items before the taxable base', () => {
  const lines = [
    { name: 'Taxable', quantity: 1, unitPriceCents: 10000, taxable: true },
    { name: 'Exempt', quantity: 1, unitPriceCents: 5000, taxable: false },
  ];
  const smallDiscount = calculateMoney(lines, 1000, 3000);
  assert.equal(smallDiscount.taxCents, 1000);
  assert.equal(smallDiscount.totalCents, 13000);
  const largeDiscount = calculateMoney(lines, 1000, 7000);
  assert.equal(largeDiscount.taxCents, 800);
  assert.equal(largeDiscount.totalCents, 8800);
  assert.equal(calculateMoney(lines, 1000, 15000).totalCents, 0);
  assert.equal(
    calculateMoney(
      [
        {
          name: 'Exempt',
          quantity: 1.005,
          unitPriceCents: 100,
          taxable: false,
        },
      ],
      1800,
    ).taxCents,
    0,
  );
});
test('rejects negative, nonfinite and excessive precision money values', () => {
  for (const quantity of [-1, 0, NaN, Infinity, 1.0001])
    assert.throws(() => calculateMoney([{ name: 'Invalid', quantity, unitPriceCents: 100 }]));
  assert.throws(
    () => calculateMoney([{ name: 'X', quantity: 1, unitPriceCents: -1 }]),
    /Discount line items exceed the other items/,
  );
  assert.throws(() => calculateMoney([{ name: 'X', quantity: 1, unitPriceCents: 100 }], 0, 101));
  assert.throws(() => calculateMoney([{ name: 'X', quantity: 1000000, unitPriceCents: 100000000 }]));
});
test('Discount line items lower the subtotal and count as discounts for tax', () => {
  // ₹100 taxable, ₹20 exempt and a ₹30 discount line at 10%: the line consumes the exempt ₹20 first, then ₹10 taxable.
  const priced = calculateMoney(
    [
      { name: 'Work', quantity: 1, unitPriceCents: 10000 },
      { name: 'Fee', quantity: 2, unitPriceCents: 1000, taxable: false },
      { name: 'Loyalty discount', quantity: 1, unitPriceCents: -3000 },
    ],
    1000,
  );
  assert.deepEqual(
    [priced.subtotalCents, priced.taxCents, priced.totalCents, priced.discountCents],
    [9000, 900, 9900, 0],
  );
  assert.deepEqual(
    priced.lineItems.map((line) => line.totalCents),
    [10000, 2000, -3000],
  );
  // The discount line's own taxable flag does not matter: it is a discount either way.
  const exemptFlag = calculateMoney(
    [
      { name: 'Work', quantity: 1, unitPriceCents: 10000 },
      { name: 'Fee', quantity: 2, unitPriceCents: 1000, taxable: false },
      { name: 'Loyalty discount', quantity: 1, unitPriceCents: -3000, taxable: false },
    ],
    1000,
  );
  assert.equal(exemptFlag.taxCents, 900);
  // With a document discount too, both consume exempt value first: ₹30 line + ₹5 discount − ₹20 exempt = ₹15 taxable.
  const both = calculateMoney(
    [
      { name: 'Work', quantity: 1, unitPriceCents: 10000 },
      { name: 'Fee', quantity: 2, unitPriceCents: 1000, taxable: false },
      { name: 'Loyalty discount', quantity: 1, unitPriceCents: -3000 },
    ],
    1000,
    500,
  );
  assert.deepEqual([both.subtotalCents, both.discountCents, both.taxCents, both.totalCents], [9000, 500, 850, 9350]);
  // A percentage discount is a share of the subtotal after discount lines.
  assert.equal(
    calculateMoney(
      [
        { name: 'Work', quantity: 1, unitPriceCents: 10000 },
        { name: 'Less', quantity: 1, unitPriceCents: -2000 },
      ],
      0,
      0,
      1000,
    ).discountCents,
    800,
  );
  // Without discount lines nothing changes: the earlier mixed-tax example stays the same.
  const plain = calculateMoney(
    [
      { name: 'Work', quantity: 1, unitPriceCents: 10000 },
      { name: 'Fee', quantity: 1, unitPriceCents: 2000, taxable: false },
    ],
    1000,
    3000,
  );
  assert.deepEqual([plain.subtotalCents, plain.taxCents, plain.totalCents], [12000, 900, 9900]);
});

test('discount lines round like positive lines, may reach a zero total, and are never optional', () => {
  // 1.5 × −₹3.33 = −₹4.995 → −₹5.00, mirroring 1.5 × ₹3.33 → ₹5.00.
  const lines = calculateMoney([
    { name: 'Work', quantity: 1, unitPriceCents: 1000 },
    { name: 'Less', quantity: 1.5, unitPriceCents: -333 },
  ]).lineItems;
  assert.deepEqual(
    lines.map((line) => line.totalCents),
    [1000, -500],
  );
  assert.equal(calculateMoney([{ name: 'Work', quantity: 1.5, unitPriceCents: 333 }]).subtotalCents, 500);
  // A tiny discount line rounds to a plain zero (never −0).
  assert.ok(
    Object.is(
      calculateMoney([
        { name: 'Work', quantity: 1, unitPriceCents: 100 },
        { name: 'Less', quantity: 0.001, unitPriceCents: -1 },
      ]).lineItems[1].totalCents,
      0,
    ),
  );
  const zero = calculateMoney(
    [
      { name: 'Work', quantity: 1, unitPriceCents: 5000 },
      { name: 'Free', quantity: 1, unitPriceCents: -5000 },
    ],
    1800,
  );
  assert.deepEqual([zero.subtotalCents, zero.taxCents, zero.totalCents], [0, 0, 0]);
  assert.throws(
    () =>
      calculateMoney([
        { name: 'Work', quantity: 1, unitPriceCents: 5000 },
        { name: 'Less', quantity: 1, unitPriceCents: -1000, optional: true },
      ]),
    /cannot be optional/,
  );
  assert.throws(
    () =>
      calculateMoney([
        { name: 'Work', quantity: 1, unitPriceCents: 5000 },
        { name: 'Less', quantity: 1, unitPriceCents: -100000001 },
      ]),
    /Invalid line item/,
  );
  assert.throws(
    () =>
      calculateMoney(
        [
          { name: 'Work', quantity: 1, unitPriceCents: 5000 },
          { name: 'Less', quantity: 1, unitPriceCents: -1000 },
        ],
        0,
        4001,
      ),
    /Discount exceeds subtotal/,
  );
  assert.throws(
    () =>
      calculateMoney([
        { name: 'Work', quantity: 1, unitPriceCents: 5000 },
        { name: 'Less', quantity: 1, unitPriceCents: -1000, unitCostCents: -1 },
      ]),
    /Invalid line item/,
  );
  // An excluded optional item does not count, so a discount line cannot rely on it.
  assert.throws(
    () =>
      calculateMoney([
        { name: 'Work', quantity: 1, unitPriceCents: 1000 },
        { name: 'Extra', quantity: 1, unitPriceCents: 5000, optional: true, selected: false },
        { name: 'Less', quantity: 1, unitPriceCents: -2000 },
      ]),
    /exceed the other items/,
  );
});

test('approved quotes cannot be resent and converted quotes are terminal', () => {
  assert.equal(nextQuoteStatus('DRAFT', 'send'), 'AWAITING_RESPONSE');
  assert.equal(nextQuoteStatus('AWAITING_RESPONSE', 'approve'), 'APPROVED');
  assert.equal(nextQuoteStatus('CHANGES_REQUESTED', 'send'), 'AWAITING_RESPONSE');
  assert.throws(() => nextQuoteStatus('APPROVED', 'send'));
  // Only a quote awaiting a response is sent again, and it keeps waiting.
  assert.equal(nextQuoteStatus('AWAITING_RESPONSE', 'resend'), 'AWAITING_RESPONSE');
  for (const status of ['DRAFT', 'CHANGES_REQUESTED', 'APPROVED', 'CONVERTED', 'ARCHIVED'])
    assert.throws(() => nextQuoteStatus(status, 'resend'), /cannot be sent again/, status);
  assert.equal(
    nextQuoteStatus('APPROVED', 'request_reapproval'),
    'AWAITING_RESPONSE',
    'after an edit removed the acceptance',
  );
  assert.throws(() => nextQuoteStatus('CONVERTED', 'request_reapproval'));
  assert.throws(() => nextQuoteStatus('CONVERTED', 'archive'));
  assert.throws(() => nextQuoteStatus('DRAFT', 'approve'));
});

test('The complete quote transition matrix', () => {
  const statuses = ['DRAFT', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED', 'APPROVED', 'CONVERTED', 'ARCHIVED'] as const;
  const actions = ['send', 'approve', 'request_changes', 'archive', 'request_reapproval'] as const;
  const allowed: Record<string, string> = {
    'DRAFT:send': 'AWAITING_RESPONSE',
    'DRAFT:archive': 'ARCHIVED',
    'AWAITING_RESPONSE:approve': 'APPROVED',
    'AWAITING_RESPONSE:request_changes': 'CHANGES_REQUESTED',
    'AWAITING_RESPONSE:archive': 'ARCHIVED',
    'CHANGES_REQUESTED:send': 'AWAITING_RESPONSE',
    'CHANGES_REQUESTED:archive': 'ARCHIVED',
    'APPROVED:archive': 'ARCHIVED',
    'APPROVED:request_reapproval': 'AWAITING_RESPONSE',
  };
  let checked = 0;
  for (const status of statuses)
    for (const action of actions) {
      const expected = allowed[`${status}:${action}`];
      if (expected) assert.equal(nextQuoteStatus(status, action), expected, `${status} ${action}`);
      else
        assert.throws(
          () => nextQuoteStatus(status, action),
          /^Error: A quote that is .+ cannot be .+$/,
          `${status} ${action}`,
        );
      checked++;
    }
  assert.equal(checked, 30);
  assert.throws(() => nextQuoteStatus('ARCHIVED', 'send'), /^Error: A quote that is archived cannot be sent$/);
  assert.throws(
    () => nextQuoteStatus('CHANGES_REQUESTED', 'approve'),
    /^Error: A quote that is waiting for requested changes cannot be approved$/,
  );
  assert.throws(
    () => nextQuoteStatus('CONVERTED', 'archive'),
    /^Error: A quote that is converted to a job cannot be archived$/,
  );
  assert.throws(
    () => nextQuoteStatus('DRAFT', 'request_changes'),
    /^Error: A quote that is a draft cannot be marked as changes requested$/,
  );
  // Sending permanently leaves Draft: no action returns a quote to DRAFT, and Converted and Archived are final.
  assert.ok(!Object.values(allowed).includes('DRAFT'));
  assert.ok(!Object.keys(allowed).some((key) => key.startsWith('CONVERTED:') || key.startsWith('ARCHIVED:')));
});
test('line totals and the subtotal stay within the supported amount, whatever the discount', () => {
  const million = { name: 'Contract', quantity: 1, unitPriceCents: 100000000 };
  assert.equal(calculateMoney([{ ...million, quantity: 20 }]).totalCents, 2000000000);
  assert.throws(() => calculateMoney([{ ...million, quantity: 1000 }], 0, 0, 10000), /Line item total exceeds/);
  assert.throws(
    () => calculateMoney([million, { ...million, quantity: 1000, optional: true, selected: false }]),
    /Line item total exceeds/,
    'an optional item left out is stored too',
  );
  assert.throws(
    () =>
      calculateMoney(
        [
          { ...million, quantity: 15 },
          { ...million, quantity: 15 },
        ],
        0,
        2900000000,
      ),
    /Subtotal exceeds/,
  );
});
