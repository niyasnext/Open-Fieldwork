import assert from 'node:assert/strict';
import test from 'node:test';
import { ArgumentsHost, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ApiExceptionFilter, databaseAnswer } from './errors';

/** The status and message the filter answers with, and what it logs. */
function answer(error: unknown) {
  const sent = { status: 0, message: '' },
    logged: string[] = [];
  const response = {
    status(status: number) {
      sent.status = status;
      return response;
    },
    json(body: { message: string }) {
      sent.message = body.message;
    },
  };
  const filter = new ApiExceptionFilter();
  const log = (text: unknown) => void logged.push(String(text));
  (filter as unknown as { logger: Pick<Logger, 'warn' | 'error'> }).logger = { warn: log, error: log };
  filter.catch(error, { switchToHttp: () => ({ getResponse: () => response }) } as unknown as ArgumentsHost);
  return { ...sent, logged };
}
const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError(`failed with ${code}`, { code, clientVersion: 'test', meta });

test('a database that is too busy answers 503, not a complaint about the request', () => {
  for (const code of ['P2024', 'P2028']) assert.equal(databaseAnswer(code)?.status, 503, code);
  assert.match(databaseAnswer('P2028')!.message, /try again/);
});

test('a database out of reach answers 503 and is logged', () => {
  const outages = [
    ...['P1001', 'P1002', 'P1008', 'P1017', 'P2037'].map((code) => known(code)),
    // A raw query cut off by a restart of the database.
    known('P2010', { code: '57P01', message: 'terminating connection due to administrator command' }),
    new Prisma.PrismaClientInitializationError('cannot start', 'test', 'P1001'),
    new Prisma.PrismaClientRustPanicError('panic', 'test'),
  ];
  for (const error of outages) {
    const { status, message, logged } = answer(error);
    assert.equal(status, 503, error.message);
    assert.match(message, /cannot reach its database/);
    assert.equal(logged.length, 1, error.message);
  }
});

test('missing records, taken identifiers, conflicts and wrong references keep their own answers', () => {
  assert.equal(databaseAnswer('P2025')?.status, 404);
  assert.equal(databaseAnswer('P2002')?.status, 409);
  assert.deepEqual(databaseAnswer('P2034'), { status: 409, message: 'Concurrent update; retry the request' });
  assert.equal(databaseAnswer('P2003')?.status, 400);
  for (const code of ['P2025', 'P2002', 'P2034', 'P2003']) assert.deepEqual(answer(known(code)).logged, [], code);
});

test('a database error that no request should cause is logged with its code', () => {
  for (const error of [known('P2029'), known('P2010', { code: '42P01' })]) {
    const { status, logged } = answer(error);
    assert.equal(status, 400);
    assert.match(logged[0], new RegExp(error.code));
  }
});
