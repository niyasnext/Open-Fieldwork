const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const settings = load('document-settings');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('The settings save every flag of the three tabs and the deposit language', () => {
  const body = plain(
    settings.documentSettingsBody(
      { quoteAsEstimate: true, invoiceShowLateStamp: true, jobShowSignatureLine: true },
      '  A deposit secures your date.  ',
    ),
  );
  assert.equal(Object.keys(body).length, 15, '14 flags and the deposit language');
  assert.deepEqual(
    [
      body.quoteAsEstimate,
      body.quoteShowQuantities,
      body.invoiceShowLateStamp,
      body.jobShowSignatureLine,
      body.quoteDepositText,
    ],
    [true, false, true, true, 'A deposit secures your date.'],
  );
  assert.equal(settings.documentSettingsBody({}, '   ').quoteDepositText, null, 'empty clears it');
  assert.deepEqual(plain(settings.documentTabs.map((tab) => [tab.label, tab.flags.length])), [
    ['Quotes', 6],
    ['Invoices', 7],
    ['Jobs', 1],
  ]);
});

test('Quotes read as estimates when chosen; an invoice view shows everything but the stamp and balance by default', () => {
  assert.deepEqual(plain(settings.quoteWords(true)), {
    one: 'estimate',
    One: 'Estimate',
    many: 'estimates',
    Many: 'Estimates',
  });
  assert.deepEqual(plain(settings.quoteWords(undefined)), {
    one: 'quote',
    One: 'Quote',
    many: 'quotes',
    Many: 'Quotes',
  });
  assert.deepEqual(plain(settings.invoiceViewOf({})), {
    showQuantities: true,
    showUnitPrices: true,
    showLineTotals: true,
    showLateStamp: false,
    showAccountBalance: false,
  });
  assert.deepEqual(plain(settings.invoiceViewOf({ showUnitPrices: false, showLateStamp: true })), {
    showQuantities: true,
    showUnitPrices: false,
    showLineTotals: true,
    showLateStamp: true,
    showAccountBalance: false,
  });
});
