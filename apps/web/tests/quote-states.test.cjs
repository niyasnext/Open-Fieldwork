const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const states = load('quote-states');
const plain = (value) => JSON.parse(JSON.stringify(value));
const all = { edit: true, archive: true, convert: true };
const offered = (status, can = all) =>
  Object.entries(plain(states.quoteActions(status, can)))
    .filter(([, on]) => on)
    .map(([name]) => name);

test('Each quote state offers only the moves the API allows', () => {
  assert.deepEqual(offered('DRAFT'), ['send', 'archive', 'edit']);
  // A quote awaiting a response can be sent again.
  assert.deepEqual(offered('AWAITING_RESPONSE'), ['resend', 'approve', 'requestChanges', 'archive']);
  assert.deepEqual(offered('CHANGES_REQUESTED'), ['send', 'archive', 'edit']);
  assert.deepEqual(offered('APPROVED'), ['convert', 'archive', 'edit']);
  assert.deepEqual(offered('CONVERTED'), [], 'converted quotes are final');
  assert.deepEqual(offered('ARCHIVED'), [], 'archived quotes are final');
});

test('archiving needs the Delete level, converting needs job editing, and viewers get no actions', () => {
  assert.deepEqual(offered('DRAFT', { edit: true, archive: false, convert: true }), ['send', 'edit']);
  assert.deepEqual(offered('APPROVED', { edit: true, archive: true, convert: false }), ['archive', 'edit']);
  for (const status of ['DRAFT', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED', 'APPROVED'])
    assert.deepEqual(offered(status, { edit: false, archive: true, convert: true }), [], status);
});

test('archive copy explains the consequences and what happens to deposits', () => {
  const plainCopy = states.archiveQuoteCopy(0);
  assert.match(plainCopy, /can no longer be edited, sent, approved or turned into a job/);
  assert.match(plainCopy, /client portal/);
  assert.match(plainCopy, /cannot be undone\.$/);
  assert.doesNotMatch(plainCopy, /deposit/);
  assert.match(states.archiveQuoteCopy(1), /The deposit recorded for it stays with the client as credit/);
  assert.match(states.archiveQuoteCopy(2), /The 2 deposits recorded for it stay with the client as credit/);
  assert.match(states.archivedQuoteNote, /^This quote is archived\./);
});

test('quote actions confirm with specific messages; other actions keep the generic one', () => {
  assert.equal(states.quoteActionNotice('Archive quote'), 'Quote archived.');
  assert.equal(states.quoteActionNotice('Mark as sent'), 'Quote marked as sent.');
  assert.equal(states.quoteActionNotice('Convert to job'), 'Job created.');
  assert.equal(states.quoteActionNotice('Complete job'), null);
});

test('Create similar says what is copied and names both records', () => {
  assert.match(
    states.similarQuoteCopy,
    /line items \(with their optional choices\), client message, client view settings, disclaimer, deposit, discount and tax/,
  );
  assert.match(states.similarQuoteCopy, /salesperson, due date, approval and deposits received are not copied/);
  assert.equal(states.similarNotice('quote', { number: 12 }, { number: 7 }), 'Quote #12 created from quote #7.');
  assert.equal(states.similarNotice('job', { number: 25 }, { number: 24 }), 'Job #25 created from job #24.');
});
