import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

// Sessions that have ended leave the database: the outbox worker deletes them in batches, and never one that still runs.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { deleteExpiredSessions } = require('../../apps/api/dist/auth/expired-sessions.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const HOUR = 3_600_000;
let userId;
const session = async (name, hours) =>
  (
    await db.session.create({
      data: { userId, tokenHash: `${name}-${suffix}`, expiresAt: new Date(Date.now() + hours * HOUR) },
    })
  ).id;
const left = async () =>
  (await db.session.findMany({ where: { userId }, orderBy: { expiresAt: 'asc' } })).map(
    (row) => row.tokenHash.split('-')[0],
  );

before(async () => {
  const company = await db.company.create({
    data: { name: `Session verification ${suffix}`, currency: 'USD', timeZone: 'America/New_York' },
  });
  const user = await db.user.create({
    data: {
      name: 'session-admin',
      role: 'ADMIN',
      companyId: company.id,
      active: true,
      passwordHash: 'unused',
      email: `session-admin-${suffix}@example.invalid`,
    },
  });
  userId = user.id;
  // Sessions that other suites left behind would come first.
  while (await deleteExpiredSessions(db));
});
after(() => db.$disconnect());

test('a pass deletes the oldest ended sessions, up to its limit', async () => {
  await session('oldest', -48);
  await session('older', -24);
  await session('old', -1);
  await session('running', 1);
  assert.equal(await deleteExpiredSessions(db, 2), 2);
  assert.deepEqual(await left(), ['old', 'running']);
  assert.equal(await deleteExpiredSessions(db, 2), 1);
  assert.equal(await deleteExpiredSessions(db, 2), 0);
  assert.deepEqual(await left(), ['running']);
});

test('the running API does it by itself, also without email', async () => {
  await session('ended', -1);
  let logs = '';
  const server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => (logs += chunk));
  try {
    for (let attempt = 0; attempt < 240 && (await left()).includes('ended'); attempt++) {
      if (server.exitCode !== null) break;
      await delay(250);
    }
    assert.deepEqual(await left(), ['running'], logs);
  } finally {
    if (server.exitCode === null) {
      server.kill();
      await once(server, 'exit');
    }
  }
});
