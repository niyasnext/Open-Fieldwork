const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const details = load('quote-details');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('a new quote editor starts with the default disclaimer and everything shown', () => {
  assert.deepEqual(plain(details.quoteDetailsState(null, 'Prices valid for 30 days.')), {
    salespersonId: '',
    clientMessage: '',
    disclaimer: 'Prices valid for 30 days.',
    showQuantities: true,
    showUnitPrices: true,
    showLineTotals: true,
    showTotals: true,
    showSignatureLine: false,
    applyDisclaimerToFutureQuotes: false,
  });
  assert.equal(details.quoteDetailsState(null).disclaimer, '');
});

test('a saved quote keeps its own details, including an empty disclaimer', () => {
  const state = details.quoteDetailsState(
    {
      salespersonId: 'user-a',
      clientMessage: 'Thanks',
      disclaimer: null,
      showQuantities: true,
      showUnitPrices: false,
      showLineTotals: true,
      showTotals: false,
    },
    'Default',
  );
  assert.deepEqual(plain(state), {
    salespersonId: 'user-a',
    clientMessage: 'Thanks',
    disclaimer: '',
    showQuantities: true,
    showUnitPrices: false,
    showLineTotals: true,
    showTotals: false,
    showSignatureLine: false,
    applyDisclaimerToFutureQuotes: false,
  });
});

test('the payload trims texts, clears empty values and sends the default only for administrators', () => {
  const state = {
    ...details.quoteDetailsState(null),
    clientMessage: '  Hello  ',
    disclaimer: '   ',
    applyDisclaimerToFutureQuotes: true,
    showTotals: false,
  };
  assert.deepEqual(plain(details.quoteDetailsPayload(state, false)), {
    salespersonId: null,
    clientMessage: 'Hello',
    disclaimer: null,
    showQuantities: true,
    showUnitPrices: true,
    showLineTotals: true,
    showTotals: false,
    showSignatureLine: false,
  });
  assert.equal(details.quoteDetailsPayload(state, true).applyDisclaimerToFutureQuotes, true);
  assert.equal(
    'applyDisclaimerToFutureQuotes' in
      details.quoteDetailsPayload({ ...state, applyDisclaimerToFutureQuotes: false }, true),
    false,
  );
});

test('the client view reads staff quotes, portal quotes and invoices', () => {
  assert.deepEqual(plain(details.clientViewOf({ showTotals: false })), {
    showQuantities: true,
    showUnitPrices: true,
    showLineTotals: true,
    showTotals: false,
  });
  assert.deepEqual(
    plain(
      details.clientViewOf({
        clientView: { showQuantities: false, showUnitPrices: true, showLineTotals: true, showTotals: true },
      }),
    ),
    { showQuantities: false, showUnitPrices: true, showLineTotals: true, showTotals: true },
  );
  assert.deepEqual(plain(details.clientViewOf(undefined)), {
    showQuantities: true,
    showUnitPrices: true,
    showLineTotals: true,
    showTotals: true,
  });
});

test('staff see a sentence naming what the client view hides', () => {
  assert.equal(details.hiddenFromClient({}), null);
  assert.equal(details.hiddenFromClient({ showTotals: false }), 'Hidden from your client: totals.');
  assert.equal(
    details.hiddenFromClient({ showUnitPrices: false, showTotals: false }),
    'Hidden from your client: unit prices and totals.',
  );
  assert.equal(
    details.hiddenFromClient({ showQuantities: false, showUnitPrices: false, showLineTotals: false }),
    'Hidden from your client: quantities, unit prices and line item totals.',
  );
});

test('A new quote starts from the company defaults, including the signature line', () => {
  assert.deepEqual(
    plain(
      details.quoteDefaults({ quoteDisclaimer: 'Terms', quoteShowUnitPrices: false, quoteShowSignatureLine: true }),
    ),
    {
      disclaimer: 'Terms',
      showQuantities: true,
      showUnitPrices: false,
      showLineTotals: true,
      showTotals: true,
      showSignatureLine: true,
    },
  );
  assert.equal(details.quoteDetailsState({ showSignatureLine: true }).showSignatureLine, true);
  assert.equal(
    details.quoteDetailsPayload({ ...details.quoteDetailsState(null), showSignatureLine: true }, false)
      .showSignatureLine,
    true,
  );
});
