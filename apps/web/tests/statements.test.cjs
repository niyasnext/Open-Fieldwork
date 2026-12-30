const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { statementFilename, statementQuery } = load('statements');

test('statement queries carry the range and, for a start date, the date', () => {
  assert.equal(statementQuery('LIFETIME', ''), 'range=LIFETIME');
  assert.equal(statementQuery('SINCE_ZERO', '2026-01-01'), 'range=SINCE_ZERO');
  assert.equal(statementQuery('FROM', '2026-02-01'), 'range=FROM&from=2026-02-01');
  assert.equal(statementQuery('FROM', ''), null, 'A start date is needed first');
});

test('download names are readable and safe', () => {
  assert.equal(
    statementFilename('Larch Office · no address QA', '2026-10-16'),
    'statement-larch-office-no-address-qa-2026-10-16.pdf',
  );
  assert.equal(statementFilename('***', '2026-10-16'), 'statement-client-2026-10-16.pdf');
});
