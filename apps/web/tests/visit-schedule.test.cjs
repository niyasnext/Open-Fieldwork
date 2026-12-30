const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const schedule = load('visit-schedule');
const plain = (value) => JSON.parse(JSON.stringify(value));
const dateKey = (iso) => iso.slice(0, 10);

test('a visit is timed, anytime or unscheduled', () => {
  assert.equal(schedule.scheduleKind({ startAt: '2026-10-20T04:30:00Z', endAt: '2026-10-20T05:30:00Z' }), 'TIMED');
  assert.equal(
    schedule.scheduleKind({ startAt: '2026-10-19T18:30:00Z', endAt: '2026-10-20T18:30:00Z', anytime: true }),
    'ANYTIME',
  );
  assert.equal(schedule.scheduleKind({ startAt: null, endAt: null }), 'UNSCHEDULED');
  assert.deepEqual(plain(schedule.scheduleOptions.map((option) => option.label)), [
    'Set a time',
    'Anytime',
    'Schedule later',
  ]);
});

test('form values become a schedule body, with clear errors', () => {
  assert.deepEqual(plain(schedule.scheduleBody('UNSCHEDULED', {})), { schedule: 'UNSCHEDULED' });
  assert.deepEqual(plain(schedule.scheduleBody('ANYTIME', { date: '2026-10-20' })), {
    schedule: 'ANYTIME',
    date: '2026-10-20',
  });
  assert.deepEqual(
    plain(schedule.scheduleBody('TIMED', { startAt: '2026-10-20T04:30:00Z', endAt: '2026-10-20T05:30:00Z' })),
    { schedule: 'TIMED', startAt: '2026-10-20T04:30:00Z', endAt: '2026-10-20T05:30:00Z' },
  );
  assert.throws(() => schedule.scheduleBody('ANYTIME', {}), /Choose a date/);
  assert.throws(() => schedule.scheduleBody('TIMED', { startAt: '2026-10-20T04:30:00Z' }), /start and an end/);
  assert.throws(
    () => schedule.scheduleBody('TIMED', { startAt: '2026-10-20T05:30:00Z', endAt: '2026-10-20T04:30:00Z' }),
    /End time must be after start time/,
  );
});

test('an edit changes the schedule when the kind, the anytime date or the instants change', () => {
  const timed = { startAt: '2026-10-20T04:30:00.000Z', endAt: '2026-10-20T05:30:00.000Z' };
  assert.equal(
    schedule.scheduleChanged(
      timed,
      { schedule: 'TIMED', startAt: '2026-10-20T04:30:00Z', endAt: '2026-10-20T05:30:00Z' },
      dateKey,
    ),
    false,
  );
  assert.equal(schedule.scheduleChanged(timed, { schedule: 'ANYTIME', date: '2026-10-20' }, dateKey), true);
  const anytime = { startAt: '2026-10-20T00:00:00.000Z', endAt: '2026-10-21T00:00:00.000Z', anytime: true };
  assert.equal(schedule.scheduleChanged(anytime, { schedule: 'ANYTIME', date: '2026-10-20' }, dateKey), false);
  assert.equal(schedule.scheduleChanged(anytime, { schedule: 'ANYTIME', date: '2026-10-21' }, dateKey), true);
  assert.equal(schedule.scheduleChanged({ startAt: null }, { schedule: 'UNSCHEDULED' }, dateKey), false);
  assert.equal(schedule.scheduleChanged({ startAt: null }, { schedule: 'ANYTIME', date: '2026-10-21' }, dateKey), true);
});

test('a client notice is offered only for a schedule still ahead', () => {
  const now = Date.parse('2026-10-20T10:00:00Z');
  assert.equal(
    schedule.canNotifySchedule({ schedule: 'ANYTIME', date: '2026-10-20' }, now, '2026-10-20'),
    true,
    'today still counts for anytime',
  );
  assert.equal(schedule.canNotifySchedule({ schedule: 'ANYTIME', date: '2026-10-19' }, now, '2026-10-20'), false);
  assert.equal(
    schedule.canNotifySchedule(
      { schedule: 'TIMED', startAt: '2026-10-20T09:00:00Z', endAt: '2026-10-20T11:00:00Z' },
      now,
      '2026-10-20',
    ),
    false,
  );
  assert.equal(schedule.canNotifySchedule({ schedule: 'UNSCHEDULED' }, now, '2026-10-20'), false);
});

test('several dates in one flow are unique, sorted, nonconsecutive allowed and capped at 20 visits', () => {
  assert.deepEqual(
    plain(schedule.extraDates(['2026-10-27', '2026-10-22', '2026-10-27', '2026-10-20', 'bad'], '2026-10-20')),
    ['2026-10-22', '2026-10-27'],
  );
  const many = Array.from({ length: 20 }, (_, i) => `2026-11-${String(i + 1).padStart(2, '0')}`);
  assert.throws(() => schedule.extraDates(many, '2026-10-20'), /up to 20 visits/);
  assert.equal(schedule.extraDates(many.slice(0, 19), '2026-10-20').length, 19);
  assert.deepEqual(plain(schedule.shiftLocalInputs('2026-10-20T09:00', '2026-10-20T11:30', '2026-10-27')), {
    startInput: '2026-10-27T09:00',
    endInput: '2026-10-27T11:30',
  });
  assert.deepEqual(
    plain(schedule.shiftLocalInputs('2026-10-20T22:00', '2026-10-21T01:00', '2026-10-31')),
    { startInput: '2026-10-31T22:00', endInput: '2026-11-01T01:00' },
    'an overnight visit keeps its day offset',
  );
});

test('visits read as a day and time, anytime or not scheduled yet', () => {
  const format = { day: (iso) => `D(${iso.slice(0, 10)})`, time: (iso) => `T(${iso.slice(11, 16)})` };
  assert.deepEqual(
    plain(schedule.visitWhen({ startAt: '2026-10-20T04:30:00Z', endAt: '2026-10-20T05:30:00Z' }, format)),
    { kind: 'TIMED', day: 'D(2026-10-20)', time: 'T(04:30) – T(05:30)' },
  );
  assert.deepEqual(
    plain(
      schedule.visitWhen({ startAt: '2026-10-20T00:00:00Z', endAt: '2026-10-21T00:00:00Z', anytime: true }, format),
    ),
    { kind: 'ANYTIME', day: 'D(2026-10-20)', time: 'Anytime' },
  );
  assert.deepEqual(plain(schedule.visitWhen({ startAt: null }, format)), {
    kind: 'UNSCHEDULED',
    day: 'Not scheduled yet',
    time: 'Schedule later',
  });
});

test('One visit a day after the first through the last, 20 at most', () => {
  assert.deepEqual(
    plain(schedule.rangeDates('2026-10-30', '2026-11-02')),
    ['2026-10-31', '2026-11-01', '2026-11-02'],
    'across a month end',
  );
  assert.deepEqual(plain(schedule.rangeDates('2026-10-30', '2026-10-30')), [], 'the same day adds nothing');
  assert.deepEqual(plain(schedule.rangeDates('2026-10-30', '')), [], 'no last day yet');
  assert.throws(() => schedule.rangeDates('2026-10-30', '2026-10-29'), /on or after the first/);
  assert.equal(schedule.rangeDates('2026-10-01', '2026-10-20').length, 19, 'twenty days in all');
  assert.throws(() => schedule.rangeDates('2026-10-01', '2026-10-21'), /up to 20 days/);
  assert.deepEqual(plain(schedule.rangeDates('2027-02-27', '2027-03-01')), ['2027-02-28', '2027-03-01']);
});

test('A visit dropped on a day keeps its times, stays anytime, or starts at 9:00 when unscheduled', () => {
  const timed = { startAt: '2026-10-20T04:30:00.000Z', endAt: '2026-10-20T05:30:00.000Z', anytime: false };
  assert.deepEqual(
    plain(
      schedule.dropOnDay(timed, '2026-10-23', {
        startInput: '2026-10-20T10:00',
        endInput: '2026-10-20T11:00',
        date: '2026-10-20',
      }),
    ),
    { kind: 'TIMED', date: '2026-10-23', startInput: '2026-10-23T10:00', endInput: '2026-10-23T11:00' },
  );
  assert.deepEqual(
    plain(
      schedule.dropOnDay(timed, '2026-10-23', {
        startInput: '2026-10-20T22:00',
        endInput: '2026-10-21T01:00',
        date: '2026-10-20',
      }),
    ),
    { kind: 'TIMED', date: '2026-10-23', startInput: '2026-10-23T22:00', endInput: '2026-10-24T01:00' },
    'an overnight visit keeps ending the next day',
  );
  assert.equal(
    schedule.dropOnDay(timed, '2026-10-20', {
      startInput: '2026-10-20T10:00',
      endInput: '2026-10-20T11:00',
      date: '2026-10-20',
    }),
    null,
    'its own day changes nothing',
  );
  assert.deepEqual(
    plain(
      schedule.dropOnDay(
        { startAt: '2026-10-19T18:30:00.000Z', endAt: '2026-10-20T18:30:00.000Z', anytime: true },
        '2026-10-22',
        { date: '2026-10-20' },
      ),
    ),
    { kind: 'ANYTIME', date: '2026-10-22' },
  );
  assert.deepEqual(plain(schedule.dropOnDay({ startAt: null, endAt: null, anytime: false }, '2026-10-22', {})), {
    kind: 'TIMED',
    date: '2026-10-22',
    startInput: '2026-10-22T09:00',
    endInput: '2026-10-22T10:00',
  });
});
