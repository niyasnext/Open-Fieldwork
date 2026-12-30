const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const mfa = load('mfa');

// What the two-step sign-in screens show and check before sending.
test('the sign-in answer is a code step only with mfaRequired and a challenge', () => {
  assert.equal(mfa.isMfaChallenge({ mfaRequired: true, challenge: 'abc', expiresInSeconds: 300 }), true);
  assert.equal(mfa.isMfaChallenge({ id: 'user', role: 'ADMIN' }), false);
  assert.equal(mfa.isMfaChallenge({ mfaRequired: true }), false);
  assert.equal(mfa.isMfaChallenge(null), false);
});

test('codes are checked for shape: six digits, or a ten-character recovery code', () => {
  assert.equal(mfa.codeProblem('123456'), null);
  assert.equal(mfa.codeProblem(' 123 456 '), null);
  assert.match(mfa.codeProblem('12345'), /6-digit/);
  assert.match(mfa.codeProblem('abcde-fghij'), /6-digit/);
  assert.equal(mfa.codeProblem('abcde-fghij', true), null);
  assert.equal(mfa.codeProblem('ABCDE FGHIJ', true), null);
  assert.match(mfa.codeProblem('123456', true), /recovery code has ten/);
});

test('the key is grouped by four and the recovery codes copy as one block', () => {
  assert.equal(mfa.groupedSecret('GEZDGNBVGY3TQOJQ'), 'GEZD GNBV GY3T QOJQ');
  assert.equal(
    mfa.recoveryCodesText(['abcde-fghij', 'klmno-pqrst'], 'Greenway Services', 'asha@example.invalid'),
    'Open Fieldwork recovery codes for asha@example.invalid (Greenway Services)\nEach code works once if you cannot use your authenticator app.\n\nabcde-fghij\nklmno-pqrst',
  );
});
