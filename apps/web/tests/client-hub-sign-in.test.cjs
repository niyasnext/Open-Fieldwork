const { test } = require('node:test');
const assert = require('node:assert/strict');
const { load } = require('./helpers/load.cjs');
const { emailProblem, expiredLinkKey, signInPath } = load('client-hub-sign-in');
const key = '0123456789abcdef0123456789abcdef';

// See docs/features/client-hub-sign-in.md.
test('an expired or replaced link offers its company sign-in page; anything else does not', () => {
  assert.equal(
    expiredLinkKey({ status: 401, body: { code: 'PORTAL_LINK_EXPIRED', message: 'expired', signIn: key } }),
    key,
  );
  assert.equal(
    expiredLinkKey({
      status: 401,
      body: { message: 'Portal link is invalid or expired. Ask the company for a new link.' },
    }),
    null,
  );
  assert.equal(expiredLinkKey({ status: 403, body: { code: 'PORTAL_LINK_EXPIRED', signIn: key } }), null);
  assert.equal(expiredLinkKey({ status: 401, body: { code: 'PORTAL_LINK_EXPIRED', signIn: '../settings' } }), null);
  for (const value of [null, undefined, 'error', new Error('x')]) assert.equal(expiredLinkKey(value), null);
  assert.equal(signInPath(key), `/client-hub/${key}`);
});

test('the email address is checked before it is sent', () => {
  assert.equal(emailProblem('   '), 'Enter your email address.');
  assert.equal(emailProblem('rowan'), 'Enter a valid email address.');
  assert.equal(emailProblem(`${'a'.repeat(320)}@example.invalid`), 'Enter a valid email address.');
  assert.equal(emailProblem(' rowan@example.invalid '), '');
});
