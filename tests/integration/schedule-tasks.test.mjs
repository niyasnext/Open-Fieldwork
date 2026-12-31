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
const password = `Schedule-tasks-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  users,
  cookies = {},
  worker,
  queueDue;
const delivered = [];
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
const range = (from, to) => `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
const ids = (rows) => rows.map((row) => row.id).sort();
const minutes = (iso, offset) => new Date(new Date(iso).getTime() + offset * 60_000);
async function deliver(event, now) {
  delivered.length = 0;
  assert.equal(
    await worker.runOnce(new Date(Math.max(now.getTime(), event.availableAt.getTime())), event.id),
    true,
    `deliver ${event.type}`,
  );
  return { message: delivered.at(-1), row: await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } }) };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Schedule tasks ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({
    data: { name: `Tasks isolation ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('st-admin', 'ADMIN'),
    manager: await user('st-manager', 'OFFICE'),
    own: await user('st-own', 'OFFICE'),
    viewer: await user('st-viewer', 'OFFICE'),
    field: await user('st-field', 'FIELD'),
    crew: await user('st-crew', 'FIELD'),
    outsider: await user('st-outsider', 'ADMIN', foreign.id),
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
    if (server.exitCode !== null) throw new Error(`Schedule tasks API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Schedule tasks API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  await ok('PUT', `/users/${users.own.id}/permissions`, { preset: 'SENIOR_FIELD' });
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  ({ queueDueTeamReminders: queueDue } = require('../../apps/api/dist/scheduling/team-reminder.js'));
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

// Docs/features/schedule-tasks.md.
test('schedule tasks', async (t) => {
  const client = await ok('POST', '/clients', {
    name: `Task client ${suffix}`,
    email: `st-client-${suffix}@example.invalid`,
  });
  const start = '2040-06-01T04:30:00.000Z',
    end = '2040-06-01T05:30:00.000Z';
  let timed, series;

  await t.test('a task has a title, a client, a time, a team, a team email and a reminder', async () => {
    [timed] = await ok('POST', '/schedule-tasks', {
      title: '  Pick up mulch ',
      instructions: 'Two bags of cedar',
      clientId: client.id,
      startAt: start,
      endAt: end,
      assignedUserIds: [users.field.id, users.crew.id],
      emailTeam: true,
      teamReminderMinutes: 60,
    });
    assert.deepEqual(
      [
        timed.title,
        timed.instructions,
        timed.client.name,
        timed.anytime,
        timed.teamReminderMinutes,
        timed.completedAt,
        timed.assignees.map((row) => row.name).sort(),
      ],
      ['Pick up mulch', 'Two bags of cedar', client.name, false, 60, null, ['st-crew', 'st-field']],
    );
    const [notice] = await db.outboxEvent.findMany({
      where: { companyId: company.id, type: 'team.assignment_notice', payload: { path: ['id'], equals: timed.id } },
    });
    assert.deepEqual(notice.payload, { kind: 'TASK', id: timed.id, userIds: [users.field.id, users.crew.id].sort() });
    const sent = await deliver(notice, new Date());
    assert.deepEqual(
      [sent.row.status, sent.message.to, sent.message.subject],
      [
        'DELIVERED_LOCAL',
        [users.crew.email, users.field.email].sort(),
        `New task: Pick up mulch, Friday, 1 June 2040 at 10:00 (Asia/Kolkata)`,
      ],
    );
    assert.match(
      sent.message.text,
      new RegExp(`Client: Task client ${suffix}[\\s\\S]*Instructions: Two bags of cedar[\\s\\S]*/schedule`),
    );
    assert.equal(await queueDue(db, minutes(start, -61), company.id), 0, 'not yet due');
    assert.equal(await queueDue(db, minutes(start, -60), company.id), 1, 'the reminder is due an hour before');
    const [reminder] = await db.outboxEvent.findMany({
      where: { companyId: company.id, type: 'team.reminder', payload: { path: ['id'], equals: timed.id } },
    });
    assert.deepEqual(reminder.payload, { kind: 'TASK', id: timed.id, startAt: start, minutesBefore: 60 });
    const reminded = await deliver(reminder, minutes(start, -60));
    assert.equal(
      reminded.message.subject,
      'Reminder: Pick up mulch (task), Friday, 1 June 2040 at 10:00 (Asia/Kolkata)',
    );
  });

  await t.test('an all-day task spans its local day, and a repeating task is a series', async () => {
    series = await ok('POST', '/schedule-tasks', {
      title: 'Sharpen blades',
      date: '2040-06-04',
      repeat: { frequency: 'WEEKLY', occurrences: 3 },
      assignedUserIds: [users.field.id],
    });
    assert.equal(series.length, 3);
    assert.deepEqual(
      series.map((row) => [row.startAt, row.endAt, row.anytime]),
      [
        ['2040-06-03T18:30:00.000Z', '2040-06-04T18:30:00.000Z', true],
        ['2040-06-10T18:30:00.000Z', '2040-06-11T18:30:00.000Z', true],
        ['2040-06-17T18:30:00.000Z', '2040-06-18T18:30:00.000Z', true],
      ],
    );
    assert.ok(series.every((row) => row.seriesId && row.seriesId === series[0].seriesId));
    for (const [body, label] of [
      [{ title: 'X', date: '2040-06-04', teamReminderMinutes: 30 }, 'a reminder on an all-day task'],
      [{ title: 'X', startAt: end, endAt: start }, 'an end before the start'],
      [{ title: 'X' }, 'no date'],
      [{ title: 'X', date: '2040-06-04', assignedUserIds: [users.outsider.id] }, "another company's person"],
      [{ title: 'X', date: '2040-06-04', repeat: { frequency: 'WEEKLY', occurrences: 60 } }, 'more than 52'],
    ])
      assert.equal((await api('POST', '/schedule-tasks', body)).status, 400, label);
    assert.equal(
      (await api('POST', '/schedule-tasks', { title: 'X', date: '2040-06-04', clientId: 'missing-client' })).status,
      404,
    );
  });

  await t.test(
    'people see the tasks of their schedule; each schedule level adds, changes and deletes what it may',
    async () => {
      const june = range('2040-06-01T00:00:00.000Z', '2040-06-30T00:00:00.000Z');
      assert.deepEqual(ids(await ok('GET', `/schedule-tasks?${june}`)), ids([timed, ...series]));
      assert.deepEqual(
        ids(await ok('GET', `/schedule-tasks?${june}`, undefined, cookies.viewer)),
        ids([timed, ...series]),
        "viewers see everyone's",
      );
      assert.deepEqual(
        ids(await ok('GET', `/schedule-tasks?${june}`, undefined, cookies.crew)),
        [timed.id],
        'field users see their own',
      );
      assert.deepEqual(
        await ok('GET', `/schedule-tasks?${june}`, undefined, cookies.outsider),
        [],
        'another company sees none',
      );
      assert.equal(
        (await api('POST', '/schedule-tasks', { title: 'Viewer task', date: '2040-06-05' }, cookies.viewer)).status,
        403,
      );
      assert.equal(
        (
          await api(
            'POST',
            '/schedule-tasks',
            { title: 'Field task', date: '2040-06-05', assignedUserIds: [users.field.id] },
            cookies.field,
          )
        ).status,
        403,
      );
      assert.equal(
        (
          await api(
            'POST',
            '/schedule-tasks',
            { title: 'For someone else', date: '2040-06-05', assignedUserIds: [users.field.id] },
            cookies.own,
          )
        ).status,
        403,
        'their own schedule: assigned to themselves only',
      );
      const [mine] = await ok(
        'POST',
        '/schedule-tasks',
        { title: 'Order parts', date: '2040-06-05', assignedUserIds: [users.own.id] },
        cookies.own,
      );
      assert.deepEqual(ids(await ok('GET', `/schedule-tasks?${june}`, undefined, cookies.own)), [mine.id]);
      assert.equal(
        (await api('PATCH', `/schedule-tasks/${timed.id}`, { title: 'Mine now' }, cookies.own)).status,
        404,
        "someone else's task is not on their schedule",
      );
      assert.equal(
        (await ok('PATCH', `/schedule-tasks/${mine.id}`, { title: 'Order belts' }, cookies.own)).title,
        'Order belts',
      );
      assert.equal(
        (await api('PATCH', `/schedule-tasks/${mine.id}`, { assignedUserIds: [users.field.id] }, cookies.own)).status,
        403,
        'and cannot give it away',
      );
      // Reassigning emails only the people added.
      const moved = await ok(
        'PATCH',
        `/schedule-tasks/${timed.id}`,
        {
          startAt: '2040-06-02T04:30:00.000Z',
          endAt: '2040-06-02T05:30:00.000Z',
          assignedUserIds: [users.crew.id, users.manager.id],
          emailTeam: true,
        },
        cookies.manager,
      );
      assert.deepEqual(moved.assignees.map((row) => row.id).sort(), [users.crew.id, users.manager.id].sort());
      assert.equal(moved.instructions, 'Two bags of cedar', 'instructions that were not sent stay');
      const notices = await db.outboxEvent.findMany({
        where: { companyId: company.id, type: 'team.assignment_notice', payload: { path: ['id'], equals: timed.id } },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(notices.at(-1).payload.userIds, [users.manager.id]);
      assert.ok(
        (await db.auditLog.count({
          where: { companyId: company.id, entityId: timed.id, action: 'schedule_task.updated' },
        })) >= 1,
      );
      await ok('DELETE', `/schedule-tasks/${mine.id}`, { scope: 'ONE' }, cookies.own);
    },
  );

  await t.test('the people assigned complete and reopen a task', async () => {
    assert.equal(
      (await api('POST', `/schedule-tasks/${timed.id}/complete`, {}, cookies.field)).status,
      404,
      'no longer assigned, so not on their schedule',
    );
    assert.equal((await api('POST', `/schedule-tasks/${timed.id}/complete`, {}, cookies.viewer)).status, 403);
    const done = await ok('POST', `/schedule-tasks/${timed.id}/complete`, {}, cookies.crew);
    assert.ok(done.completedAt);
    assert.equal(
      (await ok('POST', `/schedule-tasks/${timed.id}/complete`, {}, cookies.crew)).completedAt,
      done.completedAt,
      'completing again changes nothing',
    );
    assert.equal((await ok('POST', `/schedule-tasks/${timed.id}/reopen`, {}, cookies.admin)).completedAt, null);
    await ok('POST', `/schedule-tasks/${timed.id}/complete`, {}, cookies.crew);
    assert.equal(
      await queueDue(db, minutes('2040-06-02T04:30:00.000Z', -60), company.id),
      0,
      'a completed task sends no reminder',
    );
  });

  await t.test(
    "deleting one task or the rest of a series; the client's page, deletion and merge include tasks",
    async () => {
      assert.equal(
        (await api('DELETE', `/schedule-tasks/${series[1].id}`, { scope: 'LATER' }, cookies.viewer)).status,
        403,
      );
      assert.deepEqual(await ok('DELETE', `/schedule-tasks/${series[1].id}`, { scope: 'LATER' }), {
        id: series[1].id,
        deleted: 2,
      });
      assert.equal(await db.scheduleTask.count({ where: { seriesId: series[0].seriesId } }), 1);
      assert.equal(
        (await api('DELETE', `/schedule-tasks/${timed.id}`, { scope: 'LATER' })).status,
        400,
        'a single task has no later ones',
      );
      const schedule = await ok('GET', `/clients/${client.id}/schedule`);
      assert.deepEqual(
        schedule.past
          .concat(schedule.upcoming)
          .filter((row) => row.kind === 'TASK')
          .map((row) => [row.id, row.title, row.status]),
        [[timed.id, 'Task · Pick up mulch', 'COMPLETED']],
      );
      assert.deepEqual(
        (await ok('GET', `/clients/${client.id}/schedule-tasks?status=all`)).map((row) => row.id),
        [timed.id],
      );
      assert.equal((await api('GET', `/clients/${client.id}/schedule-tasks`, undefined, cookies.outsider)).status, 404);
      const regular = await ok('POST', '/clients', { name: `Task regular ${suffix}` });
      await db.scheduleTask.createMany({
        data: Array.from({ length: 203 }, (_, n) => ({
          companyId: company.id,
          clientId: regular.id,
          title: `Round ${n}`,
          startAt: new Date(start),
          endAt: new Date(end),
          createdById: users.admin.id,
        })),
      });
      const pages = [];
      for (const query of ['', '?offset=200']) {
        const response = await fetch(`${base}/clients/${regular.id}/schedule-tasks${query}`, {
          headers: { Cookie: cookies.admin },
        });
        assert.equal(response.status, 200);
        const header = (name) => Number(response.headers.get(name));
        pages.push({
          ids: (await response.json()).map((row) => row.id),
          page: [header('x-total-count'), header('x-result-limit'), header('x-result-offset')],
        });
      }
      assert.deepEqual(
        pages.map((row) => [row.ids.length, row.page]),
        [
          [200, [203, 200, 0]],
          [3, [203, 200, 200]],
        ],
      );
      assert.equal(new Set(pages.flatMap((row) => row.ids)).size, 203, 'no task is left out');
      const duplicate = await ok('POST', '/clients', { name: `Task duplicate ${suffix}` });
      const [dupTask] = await ok('POST', '/schedule-tasks', {
        title: 'Call back',
        date: '2040-06-08',
        clientId: duplicate.id,
      });
      assert.equal(
        (await ok('GET', `/clients/${client.id}/merge-preview?secondaryClientId=${duplicate.id}`)).moves.tasks,
        1,
      );
      await ok('POST', `/clients/${client.id}/merge`, { secondaryClientId: duplicate.id });
      assert.equal(
        (await db.scheduleTask.findUniqueOrThrow({ where: { id: dupTask.id } })).clientId,
        client.id,
        'a merge moves tasks',
      );
      const leaving = await ok('POST', '/clients', { name: `Task leaving ${suffix}` });
      const [leavingTask] = await ok('POST', '/schedule-tasks', {
        title: 'Measure',
        date: '2040-06-09',
        clientId: leaving.id,
        assignedUserIds: [users.field.id],
      });
      const impact = await ok('GET', `/clients/${leaving.id}/deletion`);
      assert.deepEqual([impact.deletable, impact.removes.tasks], [true, 1]);
      await ok('DELETE', `/clients/${leaving.id}`, { confirm: true });
      assert.equal(await db.scheduleTask.count({ where: { id: leavingTask.id } }), 0, 'tasks go with a deleted client');
    },
  );

  await t.test('online booking treats an open, timed task as busy for its people', async () => {
    const { busyBetween } = require('../../apps/api/dist/intake/booking-availability.js');
    const [busy] = await ok('POST', '/schedule-tasks', {
      title: 'Supplier run',
      startAt: '2040-07-01T04:30:00.000Z',
      endAt: '2040-07-01T06:30:00.000Z',
      assignedUserIds: [users.crew.id],
    });
    const window = [new Date('2040-07-01T00:00:00.000Z'), new Date('2040-07-02T00:00:00.000Z')];
    assert.deepEqual(
      (await busyBetween(db, company.id, [users.crew.id, users.field.id], ...window)).map((row) => [
        row.userId,
        row.startAt.toISOString(),
      ]),
      [[users.crew.id, '2040-07-01T04:30:00.000Z']],
    );
    await ok('POST', `/schedule-tasks/${busy.id}/complete`, {}, cookies.crew);
    assert.deepEqual(
      await busyBetween(db, company.id, [users.crew.id], ...window),
      [],
      'a completed task frees the time',
    );
  });
});
