const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const recurrence = load('recurrence');
const plain = (value) => JSON.parse(JSON.stringify(value));
const day = (date) => date;

test('The Repeats choices follow the start date, and a new form starts weekly for 6 months', () => {
  assert.deepEqual(
    plain(recurrence.presets('2026-10-18').map((row) => row.label)),
    [
      'Daily',
      'Weekly on Sundays',
      'Every 2 weeks on Sundays',
      'Monthly on the 18th',
      'As needed – add visits yourself',
    ],
    'As needed is offered too',
  );
  assert.equal(
    recurrence.presets('2026-10-31')[3].label,
    'Monthly on the last day',
    'a month-end start keeps to month ends',
  );
  const form = recurrence.formFrom(null, '2026-10-18');
  assert.deepEqual(
    plain([form.preset, form.endsMode, form.after, form.unit, form.startTime, form.endTime, form.anytime]),
    ['WEEKLY', 'AFTER', 6, 'MONTHS', '09:00', '10:00', false],
  );
  assert.deepEqual(plain(recurrence.patternFrom(form)), {
    startDate: '2026-10-18',
    startTime: '09:00',
    endTime: '10:00',
    repeat: { every: 'WEEK', interval: 1, weekdays: [0] },
    ends: { after: 6, unit: 'MONTHS' },
  });
  assert.deepEqual(
    plain(
      recurrence.patternFrom({ ...form, startDate: '2026-10-21', anytime: true, endsMode: 'ON', on: '2027-01-31' }),
    ),
    {
      startDate: '2026-10-21',
      startTime: null,
      endTime: null,
      repeat: { every: 'WEEK', interval: 1, weekdays: [3] },
      ends: { on: '2027-01-31' },
    },
    'a preset moves with the start date',
  );
});

test('Weekdays, days of the month and the 1st–4th weekday', () => {
  const pattern = {
    startDate: '2026-10-16',
    startTime: null,
    endTime: null,
    repeat: {
      every: 'MONTH',
      interval: 1,
      monthWeekdays: [
        { week: 3, weekday: 5 },
        { week: 1, weekday: 5 },
      ],
    },
    ends: { on: '2027-03-31' },
  };
  const form = recurrence.formFrom(pattern, '2026-01-01');
  assert.deepEqual(plain([form.preset, form.custom.every, form.custom.monthMode, form.anytime, form.endsMode]), [
    'CUSTOM',
    'MONTH',
    'WEEKDAYS',
    true,
    'ON',
  ]);
  assert.deepEqual(plain(recurrence.patternFrom(form).repeat), {
    every: 'MONTH',
    interval: 1,
    monthWeekdays: [
      { week: 1, weekday: 5 },
      { week: 3, weekday: 5 },
    ],
  });
  const custom = recurrence.customFrom({ every: 'DAY', interval: 1 }, '2026-10-16');
  assert.deepEqual(
    plain([custom.weekdays, custom.monthDays, custom.monthWeekdays]),
    [[5], [16], [{ week: 3, weekday: 5 }]],
    'each part starts from the start date',
  );
  assert.deepEqual(
    plain(recurrence.repeatFromCustom({ ...custom, every: 'WEEK', interval: 2, weekdays: recurrence.toggle([3], 1) })),
    { every: 'WEEK', interval: 2, weekdays: [1, 3] },
  );
  assert.deepEqual(plain(recurrence.repeatFromCustom({ ...custom, every: 'MONTH', monthDays: ['LAST', 1] })), {
    every: 'MONTH',
    interval: 1,
    monthDays: [1, 'LAST'],
  });
  assert.deepEqual(plain(recurrence.toggle([{ week: 1, weekday: 5 }], { week: 1, weekday: 5 })), []);
  assert.equal(recurrence.presetOf({ every: 'WEEK', interval: 2, weekdays: [0] }, '2026-10-18'), 'BIWEEKLY');
  const moved = recurrence.withStartDate(recurrence.formFrom(null, '2026-10-18'), '2026-11-02');
  const opened = recurrence.choosePreset(moved, 'CUSTOM');
  assert.deepEqual(
    plain([opened.preset, opened.custom.every, opened.custom.weekdays]),
    ['CUSTOM', 'WEEK', [1]],
    'the custom schedule opens on the weekly choice for the new start (a Monday)',
  );
  assert.deepEqual(
    plain(recurrence.withStartDate(opened, '2026-11-04').custom.weekdays),
    [1],
    'a custom schedule stays when the start moves',
  );
});

test('Descriptions, the quick reference and the warning', () => {
  assert.equal(
    recurrence.describeRepeat({ every: 'MONTH', interval: 2, monthDays: ['LAST', 1] }),
    'Every 2 months on the 1st and last day',
  );
  assert.equal(
    recurrence.describeRecurrence(
      {
        version: 2,
        startDate: '2026-10-18',
        startTime: null,
        endTime: null,
        repeat: { every: 'DAY', interval: 3 },
        ends: { after: 1, unit: 'MONTHS' },
        timeZone: 'Asia/Kolkata',
      },
      day,
    ),
    'Every 3 days · for 1 month · anytime',
  );
  assert.equal(
    recurrence.describeRecurrence(
      {
        version: 2,
        startDate: '2026-10-18',
        startTime: '09:00',
        endTime: '10:00',
        repeat: { every: 'WEEK', interval: 1, weekdays: [0] },
        ends: { on: '2027-04-11' },
        timeZone: 'Asia/Kolkata',
      },
      day,
    ),
    'Weekly on Sundays · until 2027-04-11',
  );
  assert.equal(
    recurrence.describeRecurrence({ frequency: 'BIWEEKLY', occurrences: 4, timeZone: 'Asia/Kolkata' }, day),
    'Every 2 weeks · 4 visits',
  );
  const preview = {
    description: 'Weekly on Sundays',
    visits: 26,
    tooMany: false,
    first: '2026-10-18',
    last: '2027-04-11',
    replaces: 0,
    kept: [],
  };
  assert.equal(recurrence.previewLine(preview, day), '26 visits · 2026-10-18 – 2027-04-11');
  assert.equal(
    recurrence.previewLine({ ...preview, tooMany: true }, day),
    'More than 366 visits; choose an earlier end',
  );
  assert.equal(recurrence.previewLine({ ...preview, visits: 0, first: null, last: null }, day), 'No visits');
  assert.equal(recurrence.replaceWarning(preview, day), '');
  assert.equal(
    recurrence.replaceWarning(
      {
        ...preview,
        from: '2027-03-08',
        replaces: 5,
        kept: [{ date: '2027-03-10', reasons: ['1 client confirmation'] }],
      },
      day,
    ),
    'This replaces 5 upcoming visits from 2027-03-08. Changes made to them on their own (time, team, prices) are lost. 1 visit is kept: 2027-03-10 (1 client confirmation).',
  );
});

test('As needed: a preset with no visits, times or end', () => {
  const form = recurrence.choosePreset(recurrence.formFrom(null, '2026-10-18'), 'AS_NEEDED');
  assert.deepEqual(plain(recurrence.patternFrom(form)), {
    startDate: '2026-10-18',
    startTime: null,
    endTime: null,
    repeat: { every: 'AS_NEEDED' },
  });
  assert.equal(plain(recurrence.presets('2026-10-18'))[4].label, 'As needed – add visits yourself');
  assert.equal(recurrence.presetOf({ every: 'AS_NEEDED' }, '2026-10-18'), 'AS_NEEDED');
  assert.equal(
    recurrence.formFrom(
      { startDate: '2026-10-18', startTime: null, endTime: null, repeat: { every: 'AS_NEEDED' } },
      '2026-10-18',
    ).endsMode,
    'AFTER',
    'a later change starts from a 6-month end',
  );
  assert.equal(
    recurrence.describeRecurrence(
      {
        version: 2,
        startDate: '2026-10-18',
        startTime: null,
        endTime: null,
        repeat: { every: 'AS_NEEDED' },
        timeZone: 'Asia/Kolkata',
      },
      day,
    ),
    'As needed · visits added when needed',
  );
  assert.equal(
    recurrence.previewLine(
      { description: 'As needed', visits: 0, tooMany: false, first: null, last: null, replaces: 0, kept: [] },
      day,
    ),
    'No visits now; add them to the job when needed',
  );
});
