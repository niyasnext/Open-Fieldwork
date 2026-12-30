const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const reset = load('password-reset');

// The reset link's token, quick password checks and who sees the administrator action.
test('the token comes from the link fragment only when it has the right shape', () => {
  const token = 'A'.repeat(40) + '_-9';
  assert.equal(reset.resetTokenFrom(`#token=${token}`), token);
  assert.equal(reset.resetTokenFrom(`token=${token}`), token);
  assert.equal(reset.resetTokenFrom('#token=short'), null);
  assert.equal(reset.resetTokenFrom(''), null);
  assert.equal(reset.resetTokenFrom(`#other=${token}`), null);
});

test('a new password needs 12 to 200 characters and a matching confirmation', () => {
  assert.equal(reset.newPasswordProblem('short', 'short'), 'Use at least 12 characters.');
  assert.equal(reset.newPasswordProblem('x'.repeat(201), 'x'.repeat(201)), 'Use at most 200 characters.');
  assert.equal(reset.newPasswordProblem('long enough pass', 'long enough pas'), 'The two passwords do not match.');
  assert.equal(reset.newPasswordProblem('long enough pass', 'long enough pass'), null);
});

test('administrators see Reset password for active members with the same or a lower role, not for themselves', () => {
  const admin = { id: 'a', role: 'ADMIN' };
  assert.equal(reset.canSendReset(admin, { id: 'f', role: 'FIELD' }), true);
  assert.equal(reset.canSendReset(admin, { id: 'o', role: 'OFFICE', active: true }), true);
  assert.equal(reset.canSendReset(admin, { id: 'b', role: 'ADMIN' }), true);
  assert.equal(reset.canSendReset(admin, { id: 'a', role: 'ADMIN' }), false);
  assert.equal(reset.canSendReset(admin, { id: 'f', role: 'FIELD', active: false }), false);
  assert.equal(reset.canSendReset({ id: 'o', role: 'OFFICE' }, { id: 'f', role: 'FIELD' }), false);
});
