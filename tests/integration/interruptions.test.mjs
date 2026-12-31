import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

// What people get while the database is away or the API stops: a database restart, and `docker compose stop` or an
// upgrade. The API reaches the database through a small proxy here, which can cut or hold its connections.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Interruption-verification-${randomUUID()}`,
  email = `interruption-admin-${suffix}@example.invalid`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';

const proxy = {
  server: null,
  sockets: new Set(),
  refusing: false,
  /** While set, what the API sends waits here instead of reaching the database. */
  held: null,
  async start() {
    this.server = createServer((near) => {
      if (this.refusing) return near.destroy();
      const far = connect(Number(connection.port || 5432), connection.hostname);
      for (const [socket, other] of [
        [near, far],
        [far, near],
      ]) {
        this.sockets.add(socket);
        socket.on('error', () => other.destroy());
        socket.on('close', () => {
          this.sockets.delete(socket);
          other.destroy();
        });
      }
      near.on('data', (chunk) => (this.held ? this.held.push({ far, chunk }) : far.write(chunk)));
      far.pipe(near);
    });
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    return this.server.address().port;
  },
  cut() {
    this.refusing = true;
    for (const socket of this.sockets) socket.destroy();
  },
  release() {
    const held = this.held ?? [];
    this.held = null;
    for (const { far, chunk } of held) far.write(chunk);
  },
  reset() {
    this.refusing = false;
    this.release();
  },
};

let server, logs, companyId, cookie, tokenHash;
async function api(method, path, body) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json(), headers: response.headers };
}
async function startApi() {
  const url = new URL(connection);
  url.hostname = '127.0.0.1';
  url.port = String(proxy.server.address().port);
  logs = '';
  cookie = undefined;
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, DATABASE_URL: url.toString(), MAIL_MODE: 'disabled' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => (logs += chunk));
  await healthy();
  const login = await api('POST', '/auth/login', { email, password });
  assert.equal(login.status, 201);
  cookie = login.headers.get('set-cookie').split(';')[0];
  tokenHash = (await db.session.findFirstOrThrow({ where: { user: { email } }, orderBy: { createdAt: 'desc' } }))
    .tokenHash;
}
async function healthy() {
  for (let attempt = 0; attempt < 240; attempt++) {
    if (server.exitCode !== null) throw new Error(`API exited: ${logs}`);
    try {
      if ((await api('GET', '/health')).status === 200) return;
    } catch {}
    await delay(250);
  }
  throw new Error(`API did not become healthy: ${logs}`);
}
/** Sends a request and waits until its first query, for the session, is held back: a new statement or a known one. */
async function inProgress(request) {
  proxy.held = [];
  const answer = request();
  answer.catch(() => {});
  for (let attempt = 0; attempt < 200; attempt++) {
    if (proxy.held.some(({ chunk }) => chunk.includes('"Session"') || chunk.includes(tokenHash))) return { answer };
    await delay(25);
  }
  throw new Error('The request did not reach the database');
}

/** Sends the stop signal; the result says after how many milliseconds the API ended, Infinity if not within `limit`. */
async function stop(limit) {
  const asked = Date.now(),
    exited = once(server, 'exit').then(() => Date.now() - asked);
  server.kill('SIGTERM');
  return Promise.race([exited, delay(limit, Infinity, { ref: false })]);
}

before(async () => {
  const company = await db.company.create({
    data: { name: `Interruption verification ${suffix}`, currency: 'USD', timeZone: 'America/New_York' },
  });
  companyId = company.id;
  await db.user.create({
    data: {
      name: 'interruption-admin',
      role: 'ADMIN',
      companyId,
      active: true,
      passwordHash: await hashPassword(password),
      email,
    },
  });
  await proxy.start();
});
afterEach(async () => {
  proxy.reset();
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGKILL');
    await once(server, 'exit');
  }
});
after(async () => {
  proxy.cut();
  proxy.server.close();
  await db.$disconnect();
});

test('without its database the API answers 503, logs it, and works again when the database is back', async () => {
  await startApi();
  proxy.cut();
  const name = `Interrupted ${suffix}`;
  for (const answer of [
    await api('GET', '/health'),
    await api('GET', '/clients'),
    await api('POST', '/clients', { name }),
  ]) {
    assert.equal(answer.status, 503);
    assert.match(answer.data.message, /cannot reach its database/);
  }
  assert.match(logs, /P1001|P1017/);
  proxy.reset();
  await healthy();
  assert.equal((await api('POST', '/clients', { name })).status, 201);
  assert.equal(await db.client.count({ where: { companyId, name } }), 1);
});

test('a stop signal lets a request in progress finish, and open connections do not delay the end', async () => {
  await startApi();
  const name = `Last request ${suffix}`;
  const { answer } = await inProgress(() => api('POST', '/clients', { name }));
  const stopped = stop(6000);
  await delay(500);
  assert.equal(server.exitCode ?? server.signalCode, null, 'the API waits for the request');
  proxy.release();
  assert.equal((await answer).status, 201);
  assert.ok((await stopped) < 6000, 'connections kept open by fetch are closed');
  assert.equal(await db.client.count({ where: { companyId, name } }), 1);
});

test('the API stops within 10 seconds even when its database does not answer', async () => {
  await startApi();
  const { answer } = await inProgress(() => api('GET', '/clients'));
  assert.ok((await stop(10_000)) < 10_000, 'Docker would have ended it by force');
  assert.match(logs, /did not finish in time/);
  await assert.rejects(answer);
});
