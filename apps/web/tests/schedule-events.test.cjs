const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const events = load('schedule-events');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Events: the request body, done once passed, and who adds or changes events', () => {
  assert.deepEqual(
    plain(
      events.eventBody({
        title: ' Team meeting ',
        details: ' ',
        allDay: false,
        date: '2026-10-20',
        startAt: '2026-10-20T03:30:00.000Z',
        endAt: '2026-10-20T04:30:00.000Z',
      }),
    ),
    { title: 'Team meeting', details: null, startAt: '2026-10-20T03:30:00.000Z', endAt: '2026-10-20T04:30:00.000Z' },
  );
  assert.deepEqual(
    plain(
      events.eventBody({
        title: 'BBQ',
        details: 'Bring chairs',
        allDay: true,
        date: '2026-10-24',
        startAt: '',
        endAt: '',
      }),
    ),
    { title: 'BBQ', details: 'Bring chairs', date: '2026-10-24' },
  );
  const at = new Date('2026-10-20T04:30:00.000Z');
  assert.deepEqual(
    [
      events.eventPassed({ endAt: '2026-10-20T04:30:00.000Z' }, at),
      events.eventPassed({ endAt: '2026-10-20T04:31:00.000Z' }, at),
    ],
    [true, false],
  );
  const people = [
    { id: 'me', role: 'ADMIN' },
    { id: 'me', role: 'OFFICE', permissions: { schedule: 'DELETE_ALL' } },
    { id: 'me', role: 'OFFICE', permissions: { schedule: 'EDIT_OWN' } },
    { id: 'me', role: 'OFFICE', permissions: { schedule: 'VIEW_ALL' } },
    { id: 'me', role: 'FIELD' },
  ];
  assert.deepEqual(
    people.map((person) => [
      events.mayAddEvents(person),
      events.mayChangeEvent(person, { createdById: 'me' }),
      events.mayChangeEvent(person, { createdById: 'x' }),
    ]),
    [
      [true, true, true],
      [true, true, true],
      [true, true, false],
      [false, false, false],
      [false, false, false],
    ],
  );
});
