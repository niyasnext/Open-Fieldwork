const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const moves = load('pipeline-moves');
const plain = (value) => JSON.parse(JSON.stringify(value));
const card = (kind, stage, extra = {}) => moves.moveCard({ kind, stage, ...extra });
const result = (from, to) => {
  const move = moves.stageMove(from, to);
  return move === null ? null : 'refused' in move ? `refused: ${move.refused}` : move.action;
};

test('Dropping a card on a later stage starts that stage’s action; backwards moves are refused', () => {
  const fresh = card('request', 'NEW_REQUEST');
  assert.equal(result(fresh, 'NEW_REQUEST'), null, 'its own stage does nothing');
  assert.equal(result(fresh, 'ASSESSMENT_UNSCHEDULED'), 'add-unscheduled-assessment');
  assert.equal(result(fresh, 'ASSESSMENT_SCHEDULED'), 'schedule-assessment');
  assert.equal(result(fresh, 'ASSESSMENT_COMPLETED'), 'refused: Schedule an assessment before completing it.');
  assert.equal(result(fresh, 'DRAFT_QUOTE'), 'create-quote');
  assert.equal(result(fresh, 'AWAITING_RESPONSE'), 'refused: Create a quote from this request first.');
  assert.equal(
    result(card('request', 'ASSESSMENT_UNSCHEDULED'), 'ASSESSMENT_COMPLETED'),
    'refused: Give the assessment a date before completing it.',
  );
  assert.equal(result(card('request', 'ASSESSMENT_SCHEDULED'), 'ASSESSMENT_COMPLETED'), 'complete-assessment');
  assert.equal(
    result(card('request', 'ASSESSMENT_SCHEDULED'), 'NEW_REQUEST'),
    'refused: Cards only move forward. They go back on their own when the request or quote changes.',
  );
  assert.equal(result(card('request', 'ASSESSMENT_COMPLETED'), 'DRAFT_QUOTE'), 'create-quote');
  const draft = card('quote', 'DRAFT_QUOTE');
  assert.equal(result(draft, 'AWAITING_RESPONSE'), 'send-quote');
  assert.equal(result(draft, 'CHANGES_REQUESTED'), 'refused: Send the quote before recording requested changes.');
  assert.equal(
    result(draft, 'ASSESSMENT_COMPLETED'),
    'refused: Cards only move forward. They go back on their own when the request or quote changes.',
  );
  assert.equal(result(card('quote', 'AWAITING_RESPONSE'), 'CHANGES_REQUESTED'), 'request-changes');
  assert.equal(
    result(card('quote', 'CHANGES_REQUESTED'), 'AWAITING_RESPONSE'),
    'refused: Cards only move forward. They go back on their own when the request or quote changes.',
  );
  assert.equal(
    result(card('request', 'NEW_REQUEST', { approvalPending: true }), 'ASSESSMENT_SCHEDULED'),
    'refused: Accept or decline this online booking on the request first.',
  );
});

test('The brief’s Move to offers the later stages a card can reach, with confirmation texts', () => {
  assert.deepEqual(plain(moves.forwardStages(card('request', 'NEW_REQUEST'))), [
    'ASSESSMENT_UNSCHEDULED',
    'ASSESSMENT_SCHEDULED',
    'DRAFT_QUOTE',
  ]);
  assert.deepEqual(plain(moves.forwardStages(card('request', 'ASSESSMENT_UNSCHEDULED'))), [
    'ASSESSMENT_SCHEDULED',
    'DRAFT_QUOTE',
  ]);
  assert.deepEqual(plain(moves.forwardStages(card('request', 'ASSESSMENT_SCHEDULED'))), [
    'ASSESSMENT_COMPLETED',
    'DRAFT_QUOTE',
  ]);
  assert.deepEqual(plain(moves.forwardStages(card('quote', 'DRAFT_QUOTE'))), ['AWAITING_RESPONSE']);
  assert.deepEqual(plain(moves.forwardStages(card('quote', 'CHANGES_REQUESTED'))), []);
  assert.deepEqual(
    plain(moves.forwardStages(card('request', 'NEW_REQUEST', { approvalPending: true }))),
    [],
    'a held booking moves nowhere',
  );
  assert.deepEqual(plain(card('request', 'ASSESSMENT_SCHEDULED')), {
    kind: 'request',
    stage: 'ASSESSMENT_SCHEDULED',
    assessment: 'scheduled',
  });
  assert.equal(card('quote', 'DRAFT_QUOTE').assessment, undefined);
  const send = moves.stageMove(card('quote', 'DRAFT_QUOTE'), 'AWAITING_RESPONSE');
  assert.deepEqual([send.title, send.confirm], ['Mark as sent', 'Mark as sent']);
  assert.match(send.text, /local test mailbox/);
});
