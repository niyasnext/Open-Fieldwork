import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { HttpException } from '@nestjs/common';
import { AttemptLimit } from './attempt-limit';

const wrong = async () => false;
const right = async () => true;
const refused = (error: unknown) => error instanceof HttpException && error.getStatus() === 429;

test('attempts at the same time are counted like attempts one after another', async () => {
  const limit = new AttemptLimit(3);
  let checks = 0;
  const slow = async () => {
    checks += 1;
    await new Promise((resolve) => setImmediate(resolve));
    return false;
  };
  const results = await Promise.allSettled(Array.from({ length: 10 }, () => limit.check('a', slow)));
  assert.equal(checks, 3, 'only the allowed attempts reach the check');
  assert.equal(results.filter((result) => result.status === 'rejected' && refused(result.reason)).length, 7);
  await assert.rejects(limit.check('a', right), refused);
  assert.equal(await limit.check('b', right), true, 'another key has its own count');
});

test('a right answer clears the count, also when it was sent twice', async () => {
  const limit = new AttemptLimit(3);
  await limit.check('a', wrong);
  assert.deepEqual(await Promise.all([limit.check('a', right), limit.check('a', right)]), [true, true]);
  for (let count = 0; count < 3; count++) assert.equal(await limit.check('a', wrong), false);
  await assert.rejects(limit.check('a', wrong), refused);
});

test('a check that fails does not count as a wrong answer', async () => {
  const limit = new AttemptLimit(1);
  const down = async () => {
    throw new Error('database away');
  };
  await assert.rejects(limit.check('a', down), /database away/);
  assert.equal(await limit.check('a', right), true);
});

test('the limit ends 15 minutes after the last counted attempt; refused attempts do not extend it', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 1) });
  try {
    const limit = new AttemptLimit(1);
    await limit.check('a', wrong);
    mock.timers.tick(14 * 60_000);
    await assert.rejects(limit.check('a', right), refused);
    mock.timers.tick(60_000);
    assert.equal(await limit.check('a', right), true);
  } finally {
    mock.timers.reset();
  }
});
