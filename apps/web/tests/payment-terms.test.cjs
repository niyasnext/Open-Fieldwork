const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const terms = load('payment-terms');
const settings = {
  residentialTermKey: 'DUE_ON_RECEIPT',
  commercialTermKey: 'NET_30',
  terms: [
    { key: 'DUE_ON_RECEIPT', name: 'Due upon receipt', rule: 'DAYS', days: 0, builtIn: true },
    { key: 'NET_30', name: 'Net 30', rule: 'DAYS', days: 30, builtIn: true },
    { key: 'END_OF_MONTH', name: 'End of the month', rule: 'END_OF_MONTH', days: null, builtIn: true },
    { key: 'custom:abcdefgh1', name: 'Net 1', rule: 'DAYS', days: 1, builtIn: false },
  ],
};

test('Work Settings: the profile names the term a client follows', () => {
  assert.equal(terms.clientTermLabel(settings, {}), 'Residential default (Due upon receipt)');
  assert.equal(terms.clientTermLabel(settings, { companyNamePrimary: true }), 'Commercial default (Net 30)');
  assert.equal(terms.clientTermLabel(settings, { paymentTermKey: 'custom:abcdefgh1' }), 'Net 1');
  assert.equal(
    terms.clientTermLabel(settings, { paymentTermKey: 'custom:gone00000' }),
    'Residential default (Due upon receipt)',
    'a removed term shows the default',
  );
});

test('The terms table and a typed number of days', () => {
  assert.deepEqual(settings.terms.map(terms.termLength), ['Same day', '30 days', 'Last day of the month', '1 day']);
  assert.deepEqual(['0', ' 45 ', '365', '366', '1.5', '-2', 'ten', ''].map(terms.termDays), [
    0,
    45,
    365,
    null,
    null,
    null,
    null,
    null,
  ]);
});
