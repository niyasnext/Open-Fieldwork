const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const moves = load('visit-moves');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('Dates shift by whole days, across months and years', () => {
  assert.equal(moves.dayDifference('2026-10-30', '2026-11-02'), 3);
  assert.equal(moves.dayDifference('2026-11-02', '2026-10-30'), -3);
  assert.equal(moves.shiftDate('2026-12-30', 3), '2027-01-02');
  assert.equal(moves.shiftDate('2028-02-28', 1), '2028-02-29');
  assert.deepEqual(['1', 2, -1, -4].map(Number).map(moves.offsetLabel), [
    '1 day later',
    '2 days later',
    '1 day earlier',
    '4 days earlier',
  ]);
  assert.equal(moves.validDate('2026-02-30'), false);
});

test('Moving the first visit offers to move all by the same days', () => {
  const rows = [
    { visitId: 'a', from: '2026-10-20', to: '2026-10-20' },
    { visitId: 'b', from: '2026-10-21', to: '2026-10-21' },
    { visitId: 'c', from: '2026-10-24', to: '2026-10-24' },
  ];
  assert.deepEqual(plain(moves.shiftAll(rows, 3).map((row) => row.to)), ['2026-10-23', '2026-10-24', '2026-10-27']);
  assert.deepEqual(
    plain(moves.movePayload([{ ...rows[0], to: '2026-10-23' }, rows[1]])),
    { moves: [{ visitId: 'a', date: '2026-10-23' }] },
    'only changed visits are sent',
  );
});

test('Only scheduled, dated visits move, to today or later', () => {
  assert.equal(moves.movable({ status: 'SCHEDULED', startAt: '2026-10-20T04:30:00Z' }), true);
  for (const visit of [
    { status: 'SCHEDULED', startAt: null },
    { status: 'IN_PROGRESS', startAt: '2026-10-20T04:30:00Z' },
    { status: 'COMPLETED', startAt: '2026-10-20T04:30:00Z' },
  ])
    assert.equal(moves.movable(visit), false);
  const row = { visitId: 'a', from: '2026-10-20', to: '2026-10-20' };
  assert.deepEqual(plain(moves.moveProblems([row], '2026-10-16')), ['Change at least one date.']);
  assert.deepEqual(plain(moves.moveProblems([{ ...row, to: '2026-10-15' }], '2026-10-16')), [
    'Visits move to today or a later day.',
  ]);
  assert.deepEqual(plain(moves.moveProblems([{ ...row, to: '' }], '2026-10-16')), ['Pick a date for each visit.']);
  assert.deepEqual(plain(moves.moveProblems([{ ...row, to: '2026-10-16' }], '2026-10-16')), []);
});
