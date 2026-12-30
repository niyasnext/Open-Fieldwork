import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { activityQuery, describeAction, entryChanges, fieldChanges } from './request-activity';

test('Only changed fields are recorded, with their previous and updated values', () => {
  assert.deepEqual(
    fieldChanges([
      ['title', 'Spring clean-up', 'Spring garden clean-up'],
      ['description', null, undefined],
      ['assignees', ['Asha', 'Ben'], ['Asha', 'Ben']],
      [
        'schedule',
        { startAt: '2026-10-20T04:30:00.000Z', endAt: '2026-10-20T05:30:00.000Z' },
        { anytime: '2026-10-21' },
      ],
      ['status', 'NEW', 'ARCHIVED'],
    ]),
    [
      { field: 'title', before: 'Spring clean-up', after: 'Spring garden clean-up' },
      {
        field: 'schedule',
        before: { startAt: '2026-10-20T04:30:00.000Z', endAt: '2026-10-20T05:30:00.000Z' },
        after: { anytime: '2026-10-21' },
      },
      { field: 'status', before: 'NEW', after: 'ARCHIVED' },
    ],
  );
});

test('Entries read as created or updated events; archiving and conversion are updates', () => {
  assert.deepEqual(describeAction('request.created'), { type: 'created', summary: 'Created the request' });
  assert.deepEqual(describeAction('request.portal_created').type, 'created');
  // A request from a public form or an online booking starts with one of these two.
  assert.deepEqual(describeAction('request.submitted_online'), {
    type: 'created',
    summary: 'Submitted the request online',
  });
  assert.deepEqual(describeAction('request.booked_online'), { type: 'created', summary: 'Booked online' });
  assert.deepEqual(describeAction('assessment.scheduled'), { type: 'created', summary: 'Created the assessment' });
  for (const action of ['request.updated', 'request.archive', 'request.converted', 'assessment.updated'])
    assert.equal(describeAction(action).type, 'updated', action);
  assert.deepEqual(describeAction('assessment.something_deleted'), { type: 'updated', summary: 'Something deleted' });
  assert.equal(describeAction('note.deleted').type, 'deleted');
});

test('Entries written before the feed keep what they recorded and say what is missing', () => {
  const recorded = [{ field: 'title', before: 'A', after: 'B' }];
  assert.deepEqual(entryChanges('request.updated', { changes: recorded }), { changes: recorded, notes: [] });
  assert.deepEqual(entryChanges('request.archive', { changes: [], cancelledAssessments: 1 }).notes, [
    'The open assessment was cancelled.',
  ]);
  assert.deepEqual(entryChanges('request.updated', null), {
    changes: [],
    notes: ['The changed values were not recorded for this earlier entry.'],
  });
  const legacy = entryChanges('assessment.updated', {
    status: 'SCHEDULED',
    scheduleBefore: { anytime: '2026-10-20' },
    scheduleAfter: null,
    instructionsChanged: true,
  });
  assert.deepEqual(legacy.changes, [{ field: 'schedule', before: { anytime: '2026-10-20' }, after: null }]);
  assert.deepEqual(legacy.notes, ['The instructions changed (earlier entries did not keep the text).']);
  assert.deepEqual(entryChanges('request.converted', { target: 'quote', targetId: 'q1' }).notes, [
    'Converted to a quote.',
  ]);
  assert.deepEqual(entryChanges('request.created', null), { changes: [], notes: [] });
});

test('Filters are a team member, a type and local dates', () => {
  assert.deepEqual(activityQuery.parse({ actorId: 'u1', type: 'updated', from: '2026-10-01', to: '2026-10-16' }), {
    actorId: 'u1',
    type: 'updated',
    from: '2026-10-01',
    to: '2026-10-16',
  });
  for (const bad of [{ type: 'edited' }, { from: '2026-02-30' }, { to: '16/10/2026' }, { extra: '1' }])
    assert.equal(activityQuery.safeParse(bad).success, false, JSON.stringify(bad));
});
