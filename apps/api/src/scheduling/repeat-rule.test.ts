import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMonths,
  describeRepeat,
  legacyRepeat,
  MAX_SERIES_VISITS,
  patternProblem,
  seriesDates,
  seriesUntil,
} from './repeat-rule';

const sixMonths = { after: 6, unit: 'MONTHS' as const };
const span = (dates: string[]) => [dates.length, dates[0], dates[dates.length - 1]];

test('The series summary for a start on Sunday 2026-10-18 ending after 6 months', () => {
  const start = '2026-10-18';
  assert.deepEqual(
    span(seriesDates({ startDate: start, repeat: { every: 'WEEK', interval: 1, weekdays: [0] }, ends: sixMonths })),
    [26, '2026-10-18', '2027-04-11'],
  );
  assert.deepEqual(span(seriesDates({ startDate: start, repeat: { every: 'DAY', interval: 1 }, ends: sixMonths })), [
    182,
    '2026-10-18',
    '2027-04-17',
  ]);
  assert.deepEqual(
    span(seriesDates({ startDate: start, repeat: { every: 'WEEK', interval: 2, weekdays: [0] }, ends: sixMonths })),
    [13, '2026-10-18', '2027-04-04'],
  );
  assert.deepEqual(
    span(seriesDates({ startDate: start, repeat: { every: 'MONTH', interval: 1, monthDays: [18] }, ends: sixMonths })),
    [6, '2026-10-18', '2027-03-18'],
  );
  assert.equal(
    seriesUntil(start, sixMonths),
    '2027-04-18',
    'ends after 6 months stops before the same date six months on',
  );
});

test('Several weekdays, the 1st and 3rd Friday, days of the month and the last day', () => {
  assert.deepEqual(
    seriesDates({
      startDate: '2026-10-18',
      repeat: { every: 'WEEK', interval: 1, weekdays: [3, 1] },
      ends: { on: '2026-10-28' },
    }),
    ['2026-10-19', '2026-10-21', '2026-10-26', '2026-10-28'],
    'the first visit is the first chosen day on or after the start; ends on includes that date',
  );
  assert.deepEqual(
    seriesDates({
      startDate: '2026-10-05',
      repeat: {
        every: 'MONTH',
        interval: 1,
        monthWeekdays: [
          { week: 3, weekday: 5 },
          { week: 1, weekday: 5 },
        ],
      },
      ends: { on: '2026-11-30' },
    }),
    ['2026-10-16', '2026-11-06', '2026-11-20'],
  );
  assert.deepEqual(
    seriesDates({
      startDate: '2026-10-31',
      repeat: { every: 'MONTH', interval: 1, monthDays: [31] },
      ends: { after: 4, unit: 'MONTHS' },
    }),
    ['2026-10-31', '2026-12-31', '2027-01-31'],
    'a day the month does not have is skipped',
  );
  assert.deepEqual(
    seriesDates({
      startDate: '2026-10-31',
      repeat: { every: 'MONTH', interval: 1, monthDays: ['LAST', 15] },
      ends: { on: '2027-02-28' },
    }),
    [
      '2026-10-31',
      '2026-11-15',
      '2026-11-30',
      '2026-12-15',
      '2026-12-31',
      '2027-01-15',
      '2027-01-31',
      '2027-02-15',
      '2027-02-28',
    ],
  );
  assert.deepEqual(
    seriesDates({
      startDate: '2026-01-10',
      repeat: { every: 'MONTH', interval: 3, monthDays: [10] },
      ends: { after: 1, unit: 'YEARS' },
    }),
    ['2026-01-10', '2026-04-10', '2026-07-10', '2026-10-10'],
  );
  assert.deepEqual(
    seriesDates({ startDate: '2028-02-29', repeat: { every: 'YEAR', interval: 1 }, ends: { after: 3, unit: 'YEARS' } }),
    ['2028-02-29', '2029-02-28', '2030-02-28'],
    '29 February falls on the 28th in other years',
  );
  assert.deepEqual(
    seriesDates({ startDate: '2026-10-18', repeat: { every: 'DAY', interval: 3 }, ends: { after: 2, unit: 'WEEKS' } }),
    ['2026-10-18', '2026-10-21', '2026-10-24', '2026-10-27', '2026-10-30'],
  );
});

test('Limits, problems and descriptions', () => {
  assert.equal(
    seriesDates({ startDate: '2026-01-01', repeat: { every: 'DAY', interval: 1 }, ends: { after: 2, unit: 'YEARS' } })
      .length,
    MAX_SERIES_VISITS + 1,
    'a long series is cut at the limit so the caller can refuse it',
  );
  assert.throws(
    () =>
      seriesDates({
        startDate: '2026-01-01',
        repeat: { every: 'YEAR', interval: 1 },
        ends: { after: 6, unit: 'YEARS' },
      }),
    /within 5 years/,
  );
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  const timed = { startDate: '2026-10-18', repeat: { every: 'DAY' as const, interval: 1 }, ends: sixMonths };
  assert.equal(
    patternProblem({ ...timed, startTime: '09:00', endTime: null }),
    'Give both a start and an end time, or neither for anytime visits',
  );
  assert.equal(
    patternProblem({ ...timed, startTime: '09:00', endTime: '09:00' }),
    'The end time must be after the start time',
  );
  assert.equal(
    patternProblem({ ...timed, startTime: null, endTime: null, ends: { on: '2026-10-01' } }),
    'The series cannot end before it starts',
  );
  assert.equal(patternProblem({ ...timed, startTime: '09:00', endTime: '10:30' }), null);
  assert.deepEqual(
    [
      describeRepeat({ every: 'DAY', interval: 1 }),
      describeRepeat({ every: 'WEEK', interval: 1, weekdays: [0] }),
      describeRepeat({ every: 'WEEK', interval: 2, weekdays: [3, 1] }),
      describeRepeat({ every: 'MONTH', interval: 1, monthDays: ['LAST', 1, 22] }),
      describeRepeat({
        every: 'MONTH',
        interval: 1,
        monthWeekdays: [
          { week: 3, weekday: 5 },
          { week: 1, weekday: 5 },
        ],
      }),
      describeRepeat({ every: 'YEAR', interval: 2 }),
    ],
    [
      'Daily',
      'Weekly on Sundays',
      'Every 2 weeks on Mondays and Wednesdays',
      'Monthly on the 1st, 22nd and last day',
      'Monthly on the 1st and 3rd Friday',
      'Every 2 years',
    ],
  );
  const legacy = {
    startAt: '2026-10-15T04:00:00.000Z',
    endAt: '2026-10-15T05:00:00.000Z',
    occurrences: 4,
    timeZone: 'Asia/Kolkata',
  };
  assert.deepEqual(legacyRepeat({ ...legacy, frequency: 'BIWEEKLY' }, '2026-10-15'), {
    every: 'WEEK',
    interval: 2,
    weekdays: [4],
  });
  assert.deepEqual(legacyRepeat({ ...legacy, frequency: 'MONTHLY' }, '2026-10-15'), {
    every: 'MONTH',
    interval: 1,
    monthDays: [15],
  });
  const monthEnd = legacyRepeat({ ...legacy, frequency: 'MONTHLY' }, '2027-01-31');
  assert.deepEqual(
    seriesDates({ startDate: '2027-01-31', repeat: monthEnd, ends: { on: '2027-04-30' } }),
    ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30'],
    'a start on the 31st stays on the last day of each month',
  );
});

test('As needed: no visits and no end; every other repeat needs an end', () => {
  assert.deepEqual(seriesDates({ startDate: '2026-10-18', repeat: { every: 'AS_NEEDED' } }), []);
  assert.equal(describeRepeat({ every: 'AS_NEEDED' }), 'As needed');
  const base = { startDate: '2026-10-18', startTime: null, endTime: null };
  assert.equal(patternProblem({ ...base, repeat: { every: 'AS_NEEDED' } }), null);
  assert.equal(
    patternProblem({ ...base, repeat: { every: 'AS_NEEDED' }, ends: { on: '2026-12-31' } }),
    'An as-needed series has no end',
  );
  assert.equal(patternProblem({ ...base, repeat: { every: 'DAY', interval: 1 } }), 'Choose when the series ends');
});
