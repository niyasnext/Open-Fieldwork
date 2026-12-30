import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService, serialAttempts } from './prisma';

const failure = (code: string) =>
  new Prisma.PrismaClientKnownRequestError('conflict', { code, clientVersion: Prisma.prismaVersion.client });
/** A service whose transactions end as listed, one after another. */
function service(outcomes: (Error | string)[]) {
  const calls: number[] = [];
  const db = Object.create(PrismaService.prototype) as PrismaService;
  Object.defineProperty(db, '$transaction', {
    value: async () => {
      const outcome = outcomes[Math.min(calls.length, outcomes.length - 1)];
      calls.push(Date.now());
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  });
  return { db, calls };
}

test('a conflicting transaction runs again until it succeeds', async () => {
  const { db, calls } = service([failure('P2034'), failure('P2034'), failure('P2034'), failure('P2034'), 'saved']);
  assert.equal(await db.serial(async () => 'unused'), 'saved');
  assert.equal(calls.length, 5);
});

test('a conflict that stays answers 409 after the last attempt; other errors are not retried', async () => {
  const busy = service([failure('P2034')]);
  await assert.rejects(
    busy.db.serial(async () => null),
    (error: unknown) => error instanceof ConflictException && /retry the request/.test(error.message),
  );
  assert.equal(busy.calls.length, serialAttempts);
  const taken = service([failure('P2002')]);
  await assert.rejects(
    taken.db.serial(async () => null),
    { code: 'P2002' },
  );
  assert.equal(taken.calls.length, 4, 'an identifier that is taken is answered sooner');
  const missing = service([failure('P2025')]);
  await assert.rejects(
    missing.db.serial(async () => null),
    { code: 'P2025' },
  );
  assert.equal(missing.calls.length, 1);
});
