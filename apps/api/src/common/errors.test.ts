import assert from 'node:assert/strict';
import test from 'node:test';
import { databaseAnswer } from './errors';

test('a database that is too busy answers 503, not a complaint about the request', () => {
  for (const code of ['P2024', 'P2028']) assert.equal(databaseAnswer(code).status, 503, code);
  assert.match(databaseAnswer('P2028').message, /try again/);
});

test('missing records, taken identifiers, conflicts and wrong references keep their own answers', () => {
  assert.equal(databaseAnswer('P2025').status, 404);
  assert.equal(databaseAnswer('P2002').status, 409);
  assert.deepEqual(databaseAnswer('P2034'), { status: 409, message: 'Concurrent update; retry the request' });
  assert.equal(databaseAnswer('P2003').status, 400);
});
