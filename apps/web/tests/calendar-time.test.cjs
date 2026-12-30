const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const grid = load('calendar-time');
const plain = (value) => JSON.parse(JSON.stringify(value));
const hours = {
  mon: { open: '08:00', close: '17:00' },
  tue: { open: '07:30', close: '18:15' },
  wed: null,
  thu: null,
  fri: null,
  sat: null,
  sun: null,
};

test('The grid fits the business hours of the days shown, widened to appointments', () => {
  assert.deepEqual(plain(grid.gridHours(hours, ['2026-11-02'], [])), { from: 8, to: 17 }, 'Monday');
  assert.deepEqual(
    plain(grid.gridHours(hours, ['2026-11-02', '2026-11-03'], [])),
    { from: 7, to: 19 },
    'the week takes the earliest opening and latest closing',
  );
  assert.deepEqual(
    plain(grid.gridHours(null, ['2026-11-04'], [{ start: 6 * 60 + 30, end: 20 * 60 }])),
    { from: 6, to: 20 },
    'without hours 08:00–17:00, widened to the appointments',
  );
  assert.deepEqual(plain(grid.openHours(hours, '2026-11-04')), null, 'a closed day is muted throughout');
  assert.deepEqual(
    [
      grid.minutesOn('2026-11-02T09:45', '2026-11-02'),
      grid.minutesOn('2026-11-03T01:00', '2026-11-02'),
      grid.minutesOn('2026-11-01T23:00', '2026-11-02'),
    ],
    [585, 1440, 0],
  );
});

test('Nested: overlapping appointments share the width; separate ones take it all', () => {
  const placed = grid.layoutColumns([
    { id: 'a', start: 540, end: 600 },
    { id: 'b', start: 570, end: 660 },
    { id: 'c', start: 600, end: 630 },
    { id: 'd', start: 700, end: 760 },
  ]);
  assert.deepEqual(plain(Object.fromEntries(placed)), {
    a: { column: 0, columns: 2 },
    b: { column: 1, columns: 2 },
    c: { column: 0, columns: 2 },
    d: { column: 0, columns: 1 },
  });
  assert.deepEqual(plain(grid.blockBox(9 * 60 + 30, 10 * 60 + 30, 8)), { top: 72, height: 48 });
  assert.equal(grid.blockBox(600, 600, 8).height, 12, 'at least a quarter hour tall');
});

test('Dragging to a time and resizing snap to the quarter hour', () => {
  assert.equal(grid.timeAt(100, 8), 8 * 60 + 120, 'about 2 hours 5 minutes below 08:00 is 10:00');
  assert.equal(grid.timeAt(-30, 8), 7 * 60 + 30);
  assert.deepEqual(plain(grid.movedTo(16 * 60, 90)), { start: 960, end: 1050 }, 'a dragged visit keeps its length');
  assert.deepEqual(plain(grid.movedTo(23 * 60 + 30, 90)), { start: 1410, end: 1440 }, 'and ends by midnight');
  assert.deepEqual(plain(grid.movedTo(9 * 60, 0)), { start: 540, end: 600 }, 'an anytime visit takes an hour');
  assert.equal(
    grid.resizedEnd(540, 600, 30),
    645,
    'dragging the bottom edge 30 px adds about 37 minutes, rounded to 45',
  );
  assert.equal(grid.resizedEnd(540, 600, -200), 555, 'at least a quarter hour long');
  assert.deepEqual(
    [grid.inputAt('2026-11-02', 585), grid.inputAt('2026-11-30', 1440)],
    ['2026-11-02T09:45', '2026-12-01T00:00'],
  );
  assert.deepEqual(
    [grid.hourLabel(9), grid.hourLabel(12), grid.hourLabel(0), grid.hourLabel(13, 'h23')],
    ['9 AM', '12 PM', '12 AM', '13:00'],
  );
});

test('Weekends, the stacked layout and the horizontal timeline', () => {
  assert.deepEqual(plain(grid.defaultScheduleSettings), {
    appointmentLayout: 'NESTED',
    completedStyle: 'GRAYED',
    dayOrientation: 'VERTICAL',
    showWeekends: true,
  });
  assert.deepEqual(['2026-11-07', '2026-11-08', '2026-11-09'].map(grid.isWeekend), [true, true, false]);
  assert.deepEqual(plain(grid.stackedPlace(2)), { left: '26px', width: 'calc(100% - 28px)' });
  assert.equal(grid.timeAt(grid.alongTimeline(192), 8), 600, 'two hours along the timeline from 08:00 is 10:00');
});

test('Keys move a visit end by quarter hours or hours, never before a quarter hour, by midnight', () => {
  const time = load('calendar-time');
  assert.deepEqual(
    ['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'PageDown', 'PageUp', 'Home', 'End', 'Tab', 'a'].map((key) =>
      time.keyedEnd(540, 600, key),
    ),
    [615, 615, 585, 585, 660, 555, 555, 1440, null, null],
  );
  assert.equal(time.keyedEnd(540, 555, 'ArrowUp'), 555, 'not shorter than a quarter hour');
  assert.equal(time.keyedEnd(540, 1440, 'ArrowDown'), 1440, 'not past midnight');
  assert.equal(time.keyedEnd(540, 607, 'ArrowDown'), 615, 'an end off the quarter snaps first');
});
