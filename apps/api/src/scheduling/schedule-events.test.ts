import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Actor } from '../common/access';
import { presets } from '../common/permissions';
import { eventInput, eventPatch, mayAddEvents, mayChangeEvent } from './schedule-events';

const seats = { DELETE_ALL: presets.MANAGER, EDIT_OWN: presets.SENIOR_FIELD, VIEW_ALL: presets.VIEWER };
const actor = (role: string, seat?: keyof typeof seats) =>
  ({ id: 'me', companyId: 'co', role, ...(seat ? { permissions: { ...seats[seat] } } : {}) }) as unknown as Actor;

test("Events: 'Edit their own schedule' adds events; their creator or everyone's schedule changes them", () => {
  const admin = actor('ADMIN'),
    manager = actor('OFFICE', 'DELETE_ALL'),
    own = actor('OFFICE', 'EDIT_OWN'),
    viewer = actor('OFFICE', 'VIEW_ALL'),
    field = actor('FIELD');
  assert.deepEqual([admin, manager, own, viewer, field].map(mayAddEvents), [true, true, true, false, false]);
  const mine = { createdById: 'me' },
    theirs = { createdById: 'someone' };
  assert.deepEqual(
    [admin, manager, own, viewer, field].map((who) => [mayChangeEvent(who, mine), mayChangeEvent(who, theirs)]),
    [
      [true, true],
      [true, true],
      [true, false],
      [false, false],
      [false, false],
    ],
  );
});

test("An event's name, details and time", () => {
  assert.deepEqual(
    eventInput.parse({
      title: ' Team meeting ',
      details: ' ',
      startAt: '2026-10-20T03:30:00.000Z',
      endAt: '2026-10-20T04:30:00.000Z',
    }),
    { title: 'Team meeting', details: null, startAt: '2026-10-20T03:30:00.000Z', endAt: '2026-10-20T04:30:00.000Z' },
  );
  assert.deepEqual(eventPatch.parse({ title: 'Company BBQ' }), { title: 'Company BBQ' }, 'what was not sent stays');
  assert.deepEqual(eventPatch.parse({ details: '' }), { details: null });
  for (const invalid of [
    { title: '' },
    { title: 'x'.repeat(201) },
    { details: 'x'.repeat(5001) },
    { assignedUserIds: [] },
  ])
    assert.equal(
      eventInput.safeParse({ title: 'Meeting', date: '2026-10-20', ...invalid }).success,
      false,
      JSON.stringify(invalid).slice(0, 30),
    );
});
