const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const templates = load('quote-templates');
const plain = (value) => JSON.parse(JSON.stringify(value));
const sample = {
  id: 't',
  name: 'Spring clean-up',
  title: 'Spring garden clean-up',
  clientMessage: 'Thanks',
  disclaimer: null,
  deposit: { kind: 'PERCENT', value: 2500 },
  lineItems: [
    { name: 'Lawn mowing', quantity: 1, unitPriceCents: 4500, unitCostCents: 1500, taxable: true, linked: true },
    { name: 'Leaf removal', quantity: 1, unitPriceCents: 3000, optional: true, selected: false, linked: false },
  ],
};

test('Applying a template fills the sections of a new quote', () => {
  const applied = plain(templates.applyTemplate(sample));
  assert.deepEqual(
    [
      applied.title,
      applied.depositKind,
      applied.depositAmount,
      applied.clientMessage,
      applied.disclaimer,
      applied.linkedCount,
    ],
    ['Spring garden clean-up', 'PERCENT', '25', 'Thanks', null, 1],
  );
  assert.deepEqual(
    applied.items.map((item) => [item.name, item.unitPriceCents, item.unitCostCents, item.taxable, 'linked' in item]),
    [
      ['Lawn mowing', 4500, 1500, true, false],
      ['Leaf removal', 3000, 0, true, false],
    ],
  );
  assert.equal(
    plain(templates.applyTemplate({ ...sample, deposit: { kind: 'FIXED', value: 12550 } })).depositAmount,
    '125.5',
  );
  assert.match(templates.templateScope, /Discount, tax and internal details are set on each quote/);
});

test('the template editor sends clean sections and refuses incomplete ones', () => {
  const body = plain(
    templates.templateBody({
      name: ' Spring ',
      title: 'Clean-up',
      clientMessage: '',
      disclaimer: ' Valid 30 days ',
      depositKind: 'FIXED',
      depositAmount: '50',
      lineItems: [{ name: 'Less', quantity: 1, unitPriceCents: -500, optional: true }],
    }),
  );
  assert.deepEqual(body, {
    name: 'Spring',
    title: 'Clean-up',
    disclaimer: 'Valid 30 days',
    deposit: { kind: 'FIXED', value: 5000 },
    lineItems: [
      {
        name: 'Less',
        quantity: 1,
        unitPriceCents: -500,
        unitCostCents: 0,
        taxable: true,
        optional: false,
        selected: true,
      },
    ],
  });
  assert.throws(
    () =>
      templates.templateBody({
        name: '',
        title: 'x',
        clientMessage: '',
        disclaimer: '',
        depositKind: 'NONE',
        depositAmount: '',
        lineItems: [{ name: 'a', quantity: 1, unitPriceCents: 1 }],
      }),
    /Name the template/,
  );
  assert.throws(
    () =>
      templates.templateBody({
        name: 'n',
        title: 'x',
        clientMessage: '',
        disclaimer: '',
        depositKind: 'PERCENT',
        depositAmount: '',
        lineItems: [{ name: 'a', quantity: 1, unitPriceCents: 1 }],
      }),
    /Enter the deposit/,
  );
  assert.equal(templates.templateCount(3), '3 of 30 templates');
});
