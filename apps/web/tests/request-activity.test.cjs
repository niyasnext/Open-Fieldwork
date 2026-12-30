const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const activity = load('request-activity');
const format = { day: (value) => `day(${value})`, dateTime: (value) => `at(${value})`, time: (value) => `t(${value})` };

test('Fields read with their labels; an assessment status is named as such', () => {
  assert.equal(activity.changeLabel({ field: 'title' }, 'request'), 'Title');
  assert.equal(activity.changeLabel({ field: 'status' }, 'request'), 'Status');
  assert.equal(activity.changeLabel({ field: 'status' }, 'assessment'), 'Assessment status');
  assert.equal(activity.changeLabel({ field: 'requestStatus' }, 'assessment'), 'Request status');
  assert.equal(activity.changeLabel({ field: 'assignees' }, 'assessment'), 'Team');
  assert.equal(activity.changeLabel({ field: 'someNewField' }, 'request'), 'Some New Field');
});

test('Previous and updated values read as text', () => {
  const value = (field, subject, raw) => activity.activityValue({ field }, subject, raw, format);
  assert.equal(value('status', 'request', 'ASSESSMENT_COMPLETED'), 'Assessment completed');
  assert.equal(value('requestStatus', 'assessment', 'NEW'), 'New');
  assert.equal(value('status', 'assessment', 'IN_PROGRESS'), 'In progress');
  assert.equal(value('schedule', 'assessment', { anytime: '2026-10-20' }), 'day(2026-10-20) · Anytime');
  assert.equal(value('schedule', 'assessment', { startAt: 'S', endAt: 'E' }), 'at(S) – t(E)');
  assert.equal(value('schedule', 'assessment', null), 'Not scheduled');
  assert.equal(value('assignees', 'assessment', []), 'Unassigned');
  assert.equal(value('assignees', 'assessment', ['Asha', 'Ben']), 'Asha, Ben');
  assert.equal(value('requestedAt', 'request', '2026-10-01'), 'day(2026-10-01)');
  assert.equal(value('description', 'request', null), 'None');
  assert.equal(value('title', 'request', 'Spring clean-up'), 'Spring clean-up');
  assert.deepEqual([null, '', [], 'x', ['a']].map(activity.isEmptyValue), [true, true, true, false, false]);
});

test('Filters build the query string and a backwards range is refused', () => {
  assert.equal(activity.activityQuery({}), '');
  assert.equal(
    activity.activityQuery({ actorId: 'u 1', type: 'updated', from: '', to: '2026-10-16' }),
    '?actorId=u%201&type=updated&to=2026-10-16',
  );
  assert.equal(
    activity.rangeProblem({ from: '2026-10-16', to: '2026-10-01' }),
    'The start date is after the end date.',
  );
  assert.equal(activity.rangeProblem({ from: '2026-10-01', to: '2026-10-01' }), null);
  assert.deepEqual(Object.keys(activity.activityTypeLabels), ['created', 'updated', 'deleted']);
});

test('A note on the request reads as Note, Related work and Pin', () => {
  assert.deepEqual(
    ['note', 'noteLinked', 'notePinned'].map((field) => activity.changeLabel({ field }, 'note')),
    ['Note', 'Related work', 'Pin'],
  );
  assert.deepEqual(
    [
      activity.activityValue({ field: 'note' }, 'note', 'Dog in the yard', format),
      activity.activityValue({ field: 'note' }, 'note', null, format),
    ],
    ['Dog in the yard', 'None'],
  );
});
