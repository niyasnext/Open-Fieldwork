const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { breakLengthLabel, breakLengths, breakState, breakText } = load('break-reminder');
const plain = (value) => JSON.parse(JSON.stringify(value));

test('A break with a length counts down, reminds two minutes before the end, then shows how far it is over', () => {
  const brk = { categoryCode: 'BREAK', breakMinutes: 15 };
  assert.deepEqual(plain(breakState(brk, 0)), { kind: 'left', seconds: 900, remind: false });
  assert.deepEqual(plain(breakState(brk, 779)), { kind: 'left', seconds: 121, remind: false });
  assert.deepEqual(plain(breakState(brk, 780)), { kind: 'left', seconds: 120, remind: true }, 'two minutes left');
  assert.deepEqual(plain(breakState(brk, 900)), { kind: 'over', seconds: 0 });
  assert.deepEqual(plain(breakState(brk, 1090)), { kind: 'over', seconds: 190 });
  assert.equal(breakText(breakState(brk, 0)), '15 min left');
  assert.equal(breakText(breakState(brk, 850)), '1 min left');
  assert.equal(breakText(breakState(brk, 1090)), 'Over by 4 min');
  assert.equal(breakText(breakState(brk, 900)), 'Over by 1 min');
  for (const none of [
    { categoryCode: 'BREAK', breakMinutes: null },
    { categoryCode: 'GENERAL', breakMinutes: 15 },
    null,
  ])
    assert.deepEqual(plain(breakState(none, 100)), { kind: 'none' });
  assert.equal(breakText({ kind: 'none' }), '');
  assert.deepEqual(plain(breakLengths), [10, 15, 20, 30, 45, 60]);
  assert.equal(breakLengthLabel(15), '15 minutes');
  assert.equal(breakLengthLabel(60), '1 hour');
});
