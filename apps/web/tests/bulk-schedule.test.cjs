const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const bulk = load('bulk-schedule');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Reschedule & reassign: clicking appointments chooses and unchooses them, with a count', () => {
  let selection = bulk.emptySelection;
  assert.equal(bulk.selectionLabel(selection), 'Choose scheduled visits and assessments on the schedule');
  selection = bulk.toggleSelection(selection, 'visit', 'v1');
  selection = bulk.toggleSelection(selection, 'visit', 'v2');
  selection = bulk.toggleSelection(selection, 'assessment', 'a1');
  assert.deepEqual(
    [
      bulk.selectedCount(selection),
      bulk.selectionLabel(selection),
      bulk.isSelected(selection, 'visit', 'v2'),
      bulk.isSelected(selection, 'assessment', 'v2'),
    ],
    [3, '2 visits and 1 assessment selected', true, false],
  );
  selection = bulk.toggleSelection(selection, 'visit', 'v1');
  assert.deepEqual(plain(selection), { visits: ['v2'], assessments: ['a1'] });
  assert.equal(bulk.selectionLabel({ visits: [], assessments: ['a1', 'a2'] }), '2 assessments selected');
});

test('The request names a day, the unscheduled list and/or a team, and is checked first', () => {
  const chosen = { visits: ['v1'], assessments: ['a1'] },
    today = '2026-10-17';
  assert.deepEqual(
    plain(bulk.bulkRequest(chosen, { move: 'date', date: '2026-10-24', reassign: false, userIds: [] }, today)),
    { body: { visitIds: ['v1'], assessmentIds: ['a1'], date: '2026-10-24' } },
  );
  assert.deepEqual(
    plain(bulk.bulkRequest(chosen, { move: 'unscheduled', date: '', reassign: true, userIds: ['u1', 'u2'] }, today)),
    { body: { visitIds: ['v1'], assessmentIds: ['a1'], unschedule: true, assignedUserIds: ['u1', 'u2'] } },
  );
  assert.deepEqual(
    plain(bulk.bulkRequest(chosen, { move: 'keep', date: '', reassign: true, userIds: ['u1'] }, today)),
    { body: { visitIds: ['v1'], assessmentIds: ['a1'], assignedUserIds: ['u1'] } },
  );
  assert.deepEqual(
    [
      bulk.bulkRequest(bulk.emptySelection, { move: 'date', date: today, reassign: false, userIds: [] }, today).error,
      bulk.bulkRequest(chosen, { move: 'date', date: '', reassign: false, userIds: [] }, today).error,
      bulk.bulkRequest(chosen, { move: 'date', date: '2026-10-16', reassign: false, userIds: [] }, today).error,
      bulk.bulkRequest(chosen, { move: 'keep', date: '', reassign: false, userIds: [] }, today).error,
      bulk.bulkRequest(chosen, { move: 'keep', date: '', reassign: true, userIds: [] }, today).error,
      bulk.bulkRequest(
        { visits: Array.from({ length: 101 }, (_, index) => `v${index}`), assessments: [] },
        { move: 'unscheduled', date: '', reassign: false, userIds: [] },
        today,
      ).error,
    ],
    [
      'Choose at least one appointment.',
      'Choose the day to move them to.',
      'Appointments move to today or a later day.',
      'Choose a new day or a new team.',
      'Choose at least one team member.',
      'Choose at most 100 appointments.',
    ],
  );
  assert.deepEqual(
    [
      bulk.bulkDoneMessage({ visits: ['v1', 'v2'], assessments: ['a1'], unchanged: 0 }),
      bulk.bulkDoneMessage({ visits: ['v1'], assessments: [], unchanged: 1 }),
      bulk.bulkDoneMessage({ visits: [], assessments: [], unchanged: 2 }),
    ],
    [
      'Updated 3 appointments.',
      'Updated 1 appointment. 1 other was already up to date.',
      'Nothing changed: the appointments already had that day and team.',
    ],
  );
});
