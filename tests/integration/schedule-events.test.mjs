import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Schedule-events-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  users,
  cookies = {};
async function api(method, path, body, cookie = cookies.admin) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = cookies.admin) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
  );
  return result.data;
}
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
const june = `from=${encodeURIComponent('2040-06-01T00:00:00.000Z')}&to=${encodeURIComponent('2040-07-01T00:00:00.000Z')}`;

before(async () => {
  company = await db.company.create({
    data: { name: `Schedule events ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({
    data: { name: `Events isolation ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('se-admin', 'ADMIN'),
    manager: await user('se-manager', 'OFFICE'),
    own: await user('se-own', 'OFFICE'),
    viewer: await user('se-viewer', 'OFFICE'),
    field: await user('se-field', 'FIELD'),
    outsider: await user('se-outsider', 'ADMIN', foreign.id),
  };
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  server.stdout.on('data', (chunk) => {
    logs += chunk.toString();
  });
  server.stderr.on('data', (chunk) => {
    logs += chunk.toString();
  });
  let ready = false;
  for (let attempt = 0; attempt < 240 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`Schedule events API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Schedule events API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  await ok('PUT', `/users/${users.own.id}/permissions`, { preset: 'SENIOR_FIELD' });
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }
  await db.$disconnect();
});

// Docs/features/schedule-tasks.md#events.
test('schedule events', async (t) => {
  let meeting, bbq;
  await t.test('events have a name, details and a time or all day, and everyone sees them', async () => {
    meeting = await ok(
      'POST',
      '/schedule-events',
      {
        title: ' Team meeting ',
        details: 'Quarterly safety talk',
        startAt: '2040-06-01T04:30:00.000Z',
        endAt: '2040-06-01T05:30:00.000Z',
      },
      cookies.own,
    );
    assert.deepEqual(
      [meeting.title, meeting.details, meeting.anytime, meeting.createdById],
      ['Team meeting', 'Quarterly safety talk', false, users.own.id],
    );
    bbq = await ok('POST', '/schedule-events', { title: 'Company BBQ', date: '2040-06-08' });
    assert.deepEqual(
      [bbq.startAt, bbq.endAt, bbq.anytime],
      ['2040-06-07T18:30:00.000Z', '2040-06-08T18:30:00.000Z', true],
    );
    for (const cookie of [cookies.admin, cookies.viewer, cookies.field, cookies.own])
      assert.deepEqual(
        (await ok('GET', `/schedule-events?${june}`, undefined, cookie)).map((row) => row.id),
        [meeting.id, bbq.id],
        'the whole team sees every event',
      );
    assert.deepEqual(await ok('GET', `/schedule-events?${june}`, undefined, cookies.outsider), []);
    assert.equal((await api('GET', `/schedule-events?${june}`, undefined, null)).status, 401);
    for (const [body, label] of [
      [{ title: '', date: '2040-06-02' }, 'no name'],
      [
        { title: 'X', startAt: '2040-06-01T05:30:00.000Z', endAt: '2040-06-01T04:30:00.000Z' },
        'an end before the start',
      ],
      [{ title: 'X' }, 'no date'],
      [{ title: 'X', date: '2040-06-02', assignedUserIds: [] }, 'events are for everyone'],
    ])
      assert.equal((await api('POST', '/schedule-events', body)).status, 400, label);
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, entityId: meeting.id, action: 'schedule_event.created' },
      }),
    );
  });

  await t.test(
    "their own schedule adds and changes their events; everyone's schedule changes any; viewers and field users only look",
    async () => {
      assert.equal(
        (await api('POST', '/schedule-events', { title: 'Viewer event', date: '2040-06-03' }, cookies.viewer)).status,
        403,
      );
      assert.equal(
        (await api('POST', '/schedule-events', { title: 'Field event', date: '2040-06-03' }, cookies.field)).status,
        403,
      );
      assert.equal(
        (await api('PATCH', `/schedule-events/${bbq.id}`, { title: 'Mine now' }, cookies.own)).status,
        403,
        "someone else's event",
      );
      const moved = await ok(
        'PATCH',
        `/schedule-events/${meeting.id}`,
        { title: 'Team meeting (moved)', startAt: '2040-06-02T04:30:00.000Z', endAt: '2040-06-02T05:30:00.000Z' },
        cookies.own,
      );
      assert.deepEqual(
        [moved.title, moved.details],
        ['Team meeting (moved)', 'Quarterly safety talk'],
        'details that were not sent stay',
      );
      assert.equal(
        (await ok('PATCH', `/schedule-events/${meeting.id}`, { details: null }, cookies.manager)).details,
        null,
        "everyone's schedule changes any event",
      );
      assert.equal(
        (await api('PATCH', `/schedule-events/${meeting.id}`, { title: 'X' }, cookies.outsider)).status,
        404,
      );
      assert.equal((await api('DELETE', `/schedule-events/${meeting.id}`, {}, cookies.viewer)).status, 403);
    },
  );

  await t.test(
    'online booking treats a timed event as busy for the whole team; deleting it frees the time',
    async () => {
      const { busyBetween } = require('../../apps/api/dist/intake/booking-availability.js');
      const window = [new Date('2040-06-02T00:00:00.000Z'), new Date('2040-06-03T00:00:00.000Z')];
      const busy = await busyBetween(db, company.id, [users.field.id, users.manager.id], ...window);
      assert.deepEqual(
        busy.map((row) => [row.userId, row.startAt.toISOString()]).sort(),
        [
          [users.field.id, '2040-06-02T04:30:00.000Z'],
          [users.manager.id, '2040-06-02T04:30:00.000Z'],
        ].sort(),
      );
      assert.deepEqual(
        await busyBetween(
          db,
          company.id,
          [users.field.id],
          new Date('2040-06-07T00:00:00.000Z'),
          new Date('2040-06-09T00:00:00.000Z'),
        ),
        [],
        'an all-day event does not block bookings',
      );
      assert.deepEqual(await ok('DELETE', `/schedule-events/${meeting.id}`, {}, cookies.own), {
        id: meeting.id,
        deleted: true,
      });
      assert.deepEqual(await busyBetween(db, company.id, [users.field.id], ...window), []);
      assert.equal((await api('DELETE', `/schedule-events/${meeting.id}`, {})).status, 404);
    },
  );
});
