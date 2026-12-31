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
const password = `Visit-scheduling-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  client,
  token;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data = raw;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = adminCookie) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
const portal = (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
// Future local dates in Asia/Kolkata (UTC+05:30, no daylight saving).
const day = (offset) => {
  const value = new Date(Date.now() + offset * 86400000);
  return new Date(value.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
};
const at = (date, time) => new Date(`${date}T${time}:00+05:30`).toISOString();
const newJob = () =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title: `Visit job ${randomUUID().slice(0, 6)}`,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
  });

before(async () => {
  company = await db.company.create({
    data: { name: `Visit scheduling verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Visit scheduling isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('vs-admin', 'ADMIN'),
    user('vs-office', 'OFFICE'),
    user('vs-field', 'FIELD'),
    user('vs-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, field, outsider };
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
    if (server.exitCode !== null) throw new Error(`Visit scheduling API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Visit scheduling API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Visit client ${suffix}`, email: `vs-${suffix}@example.invalid` });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('timed, anytime and unscheduled visits, several dates and completion actors', async (t) => {
  let job, timed, anytime, unscheduled;
  await t.test('an anytime visit is its local day and does not clash with timed work', async () => {
    job = await newJob();
    timed = await ok('POST', `/jobs/${job.id}/visits`, {
      startAt: at(day(3), '10:00'),
      endAt: at(day(3), '11:00'),
      assignedUserIds: [users.field.id],
    });
    assert.equal(timed.anytime, false);
    anytime = await ok(
      'POST',
      `/jobs/${job.id}/visits`,
      { schedule: 'ANYTIME', date: day(3), assignedUserIds: [users.field.id] },
      officeCookie,
    );
    assert.deepEqual(
      [anytime.anytime, anytime.startAt, anytime.endAt],
      [true, at(day(3), '00:00'), at(day(4), '00:00')],
    );
    assert.equal(
      (await ok('POST', `/jobs/${job.id}/visits`, { date: day(3), assignedUserIds: [users.field.id] })).anytime,
      true,
      'a date alone means anytime',
    );
    const clash = await api('POST', `/jobs/${job.id}/visits`, {
      startAt: at(day(3), '10:30'),
      endAt: at(day(3), '11:30'),
      assignedUserIds: [users.field.id],
    });
    assert.equal(clash.status, 409, 'timed visits still clash with each other');
    assert.equal(clash.data.conflictingVisitId, timed.id);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'visit.created', entityId: anytime.id },
    });
    assert.deepEqual(audit.metadata, { schedule: 'ANYTIME' });
  });

  await t.test('invalid schedule combinations are refused', async () => {
    for (const body of [
      { schedule: 'ANYTIME' },
      { schedule: 'ANYTIME', date: day(3), startAt: at(day(3), '10:00') },
      { schedule: 'UNSCHEDULED', date: day(3) },
      { startAt: at(day(3), '10:00') },
      { date: '2026-02-30' },
      { schedule: 'LATER' },
    ]) {
      assert.equal((await api('POST', `/jobs/${job.id}/visits`, body)).status, 400, JSON.stringify(body));
    }
  });

  await t.test('an unscheduled visit waits in its own list until it gets a date', async () => {
    unscheduled = await ok('POST', `/jobs/${job.id}/visits`, {
      schedule: 'UNSCHEDULED',
      assignedUserIds: [users.field.id],
    });
    assert.deepEqual(
      [unscheduled.startAt, unscheduled.endAt, unscheduled.anytime, unscheduled.status],
      [null, null, false, 'SCHEDULED'],
    );
    const listed = await ok('GET', '/visits?unscheduled=true');
    assert.deepEqual(
      listed.map((visit) => visit.id),
      [unscheduled.id],
    );
    assert.deepEqual(
      (await ok('GET', '/visits?unscheduled=true', undefined, fieldCookie)).map((visit) => visit.id),
      [unscheduled.id],
      'field users see their assigned placeholders',
    );
    assert.equal((await api('GET', '/visits?unscheduled=true&from=2026-10-01T00:00:00Z')).status, 400);
    const ranged = await ok(
      'GET',
      `/visits?from=${encodeURIComponent(at(day(2), '00:00'))}&to=${encodeURIComponent(at(day(5), '00:00'))}`,
    );
    assert.equal(
      ranged.some((visit) => visit.id === unscheduled.id),
      false,
    );
    assert.ok(ranged.some((visit) => visit.id === anytime.id));
    assert.equal((await api('PATCH', `/visits/${unscheduled.id}`, { status: 'IN_PROGRESS' }, fieldCookie)).status, 409);
    const refused = await api('PATCH', `/visits/${unscheduled.id}`, { status: 'COMPLETED' });
    assert.equal(refused.status, 409);
    assert.match(refused.data.message, /Schedule this visit/);
    assert.equal((await api('GET', `/visits/${unscheduled.id}/reminders`)).status, 409);
    const blocked = await api('POST', `/jobs/${job.id}/complete`, {});
    assert.equal(blocked.status, 409, 'an unscheduled placeholder is outstanding work');
    // Scheduling it gives it a date and records the change.
    const scheduled = await ok('PATCH', `/visits/${unscheduled.id}`, { schedule: 'ANYTIME', date: day(5) });
    assert.deepEqual([scheduled.anytime, scheduled.startAt], [true, at(day(5), '00:00')]);
    const history = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'visit.updated', entityId: unscheduled.id },
      orderBy: { createdAt: 'desc' },
    });
    assert.deepEqual([history.metadata.from, history.metadata.to], [null, { anytime: day(5) }]);
    const timedAgain = await ok('PATCH', `/visits/${unscheduled.id}`, {
      startAt: at(day(5), '14:00'),
      endAt: at(day(5), '15:00'),
    });
    assert.equal(timedAgain.anytime, false);
    const back = await ok('PATCH', `/visits/${unscheduled.id}`, { schedule: 'UNSCHEDULED' });
    assert.deepEqual([back.startAt, back.anytime], [null, false]);
    assert.equal(
      (await api('PATCH', `/visits/${unscheduled.id}`, { schedule: 'UNSCHEDULED' }, fieldCookie)).status,
      403,
      'field users cannot reschedule',
    );
  });

  await t.test('a started visit keeps its date; completion records who completed it', async () => {
    await ok('PATCH', `/visits/${timed.id}`, { status: 'IN_PROGRESS' }, fieldCookie);
    const unschedule = await api('PATCH', `/visits/${timed.id}`, { schedule: 'UNSCHEDULED' });
    assert.equal(unschedule.status, 409);
    assert.match(unschedule.data.message, /in progress cannot be unscheduled/);
    const completed = await ok('PATCH', `/visits/${timed.id}`, { status: 'COMPLETED' }, fieldCookie);
    assert.equal(completed.completedById, users.field.id);
    assert.ok(completed.completedAt);
    const anytimeDone = await ok('PATCH', `/visits/${anytime.id}`, { status: 'COMPLETED' }, officeCookie);
    assert.equal(anytimeDone.completedById, users.office.id);
    const detail = await ok('GET', `/jobs/${job.id}`);
    assert.deepEqual(detail.visits.find((visit) => visit.id === timed.id).completedBy, {
      id: users.field.id,
      name: 'vs-field',
    });
    assert.deepEqual(detail.visits.find((visit) => visit.id === anytime.id).completedBy, {
      id: users.office.id,
      name: 'vs-office',
    });
    assert.equal(detail.visits.at(-1).id, unscheduled.id, 'unscheduled visits list last');
  });

  await t.test('several nonconsecutive dates are created together, or not at all', async () => {
    const multi = await newJob();
    const dates = [day(7), day(9), day(14)];
    const created = await ok('POST', `/jobs/${multi.id}/visits/batch`, {
      visits: dates.map((date) => ({
        startAt: at(date, '09:00'),
        endAt: at(date, '10:00'),
        assignedUserIds: [users.admin.id],
      })),
    });
    assert.deepEqual(
      created.visits.map((visit) => visit.startAt),
      dates.map((date) => at(date, '09:00')),
    );
    const mixed = await ok('POST', `/jobs/${multi.id}/visits/batch`, {
      visits: [{ schedule: 'ANYTIME', date: day(8) }, { schedule: 'UNSCHEDULED' }],
    });
    assert.deepEqual(
      mixed.visits.map((visit) => [visit.anytime, visit.startAt === null]),
      [
        [true, false],
        [false, true],
      ],
    );
    const before = await db.visit.count({ where: { jobId: multi.id } });
    const conflict = await api('POST', `/jobs/${multi.id}/visits/batch`, {
      visits: [
        { startAt: at(day(10), '09:00'), endAt: at(day(10), '10:00'), assignedUserIds: [users.admin.id] },
        { startAt: at(day(9), '09:30'), endAt: at(day(9), '10:30'), assignedUserIds: [users.admin.id] },
      ],
    });
    assert.equal(conflict.status, 409);
    assert.match(conflict.data.message, /^Visit 2: /);
    assert.equal(conflict.data.visitIndex, 1);
    assert.equal(await db.visit.count({ where: { jobId: multi.id } }), before, 'a refused batch creates nothing');
    assert.equal(
      (
        await api('POST', `/jobs/${multi.id}/visits/batch`, {
          visits: Array.from({ length: 21 }, (_, i) => ({ date: day(20 + i) })),
        })
      ).status,
      400,
    );
    assert.equal((await api('POST', `/jobs/${multi.id}/visits/batch`, { visits: [] })).status, 400);
    assert.equal(
      (await api('POST', `/jobs/${multi.id}/visits/batch`, { visits: [{ date: day(30) }] }, fieldCookie)).status,
      403,
    );
    assert.equal(
      (await api('POST', `/jobs/${multi.id}/visits/batch`, { visits: [{ date: day(30) }] }, foreignCookie)).status,
      404,
    );
    // Nonconsecutive visits complete separately; the job closes once none is outstanding.
    for (const visit of created.visits) await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED' });
    await ok('PATCH', `/visits/${mixed.visits[0].id}`, { status: 'CANCELLED' });
    assert.equal((await api('POST', `/jobs/${multi.id}/complete`, {})).status, 409);
    await ok('PATCH', `/visits/${mixed.visits[1].id}`, { status: 'CANCELLED' });
    assert.equal((await ok('POST', `/jobs/${multi.id}/complete`, {})).status, 'COMPLETED');
  });

  await t.test('the schedule lists answer in pages with the total, so nothing goes missing', async () => {
    const start = new Date('2061-03-01T04:30:00.000Z'),
      end = new Date('2061-03-01T05:30:00.000Z');
    const range = 'from=2061-03-01T00:00:00.000Z&to=2061-03-02T00:00:00.000Z';
    const busy = await ok('POST', '/clients', {
      name: `Busy client ${suffix}`,
      email: `busy-${suffix}@example.invalid`,
    });
    const { id: jobId } = await ok('POST', '/jobs', {
      clientId: busy.id,
      title: 'Daily rounds',
      lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
    });
    const times = { companyId: company.id, startAt: start, endAt: end },
      dateless = { companyId: company.id, jobId };
    const count = 503;
    await db.visit.createMany({ data: Array.from({ length: count }, () => ({ ...times, jobId })) });
    await db.visit.createMany({ data: Array.from({ length: count }, () => dateless) });
    await db.scheduleTask.createMany({
      data: Array.from({ length: 3 }, (_, n) => ({ ...times, title: `Task ${n}`, createdById: users.admin.id })),
    });
    await db.scheduleEvent.createMany({
      data: Array.from({ length: 3 }, (_, n) => ({ ...times, title: `Event ${n}`, createdById: users.admin.id })),
    });
    for (let n = 0; n < 3; n++)
      await db.requestAssessment.create({
        data: {
          ...times,
          requestId: (await ok('POST', '/requests', { clientId: busy.id, title: `Assess ${n}` })).id,
        },
      });
    const read = async (path) => {
      const response = await fetch(base + path, { headers: { Cookie: adminCookie } });
      assert.equal(response.status, 200, path);
      const header = (name) => Number(response.headers.get(name));
      return {
        ids: (await response.json()).map((row) => row.id),
        page: [header('x-total-count'), header('x-result-limit'), header('x-result-offset')],
      };
    };
    const first = await read(`/visits?${range}`),
      second = await read(`/visits?${range}&offset=500`);
    assert.deepEqual([first.ids.length, first.page], [500, [count, 500, 0]]);
    assert.deepEqual([second.ids.length, second.page], [3, [count, 500, 500]]);
    assert.equal(new Set([...first.ids, ...second.ids]).size, count, 'visits at the same time keep their order');
    const waiting = await read('/visits?unscheduled=true&limit=2&offset=500');
    assert.equal(waiting.ids.length, 2);
    assert.ok(waiting.page[0] >= count);
    for (const [path, limit] of [
      ['assessments', 500],
      ['schedule-tasks', 1000],
      ['schedule-events', 500],
    ]) {
      assert.deepEqual((await read(`/${path}?${range}`)).page, [3, limit, 0], path);
      const pages = [await read(`/${path}?${range}&limit=2`), await read(`/${path}?${range}&limit=2&offset=2`)];
      assert.deepEqual(
        pages.map((row) => [row.ids.length, row.page]),
        [
          [2, [3, 2, 0]],
          [1, [3, 2, 2]],
        ],
        path,
      );
      assert.equal(new Set(pages.flatMap((row) => row.ids)).size, 3, path);
      assert.equal((await api('GET', `/${path}?${range}&limit=1001`)).status, 400, path);
    }
  });

  await t.test('the portal hides placeholders and shows anytime visits by date', async () => {
    const portalJob = await newJob();
    const anyDay = await ok('POST', `/jobs/${portalJob.id}/visits`, { date: day(6) });
    const placeholder = await ok('POST', `/jobs/${portalJob.id}/visits`, { schedule: 'UNSCHEDULED' });
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    token = new URL(link.url).hash.replace('#token=', '');
    const overview = await portal('GET', '/portal');
    assert.equal(overview.status, 200);
    assert.equal(
      overview.data.visits.some((visit) => visit.id === placeholder.id),
      false,
    );
    assert.equal(overview.data.visits.find((visit) => visit.id === anyDay.id).anytime, true);
    const confirmed = await portal('POST', `/portal/visits/${anyDay.id}/confirm`);
    assert.equal(confirmed.status, 201);
    assert.equal((await portal('POST', `/portal/visits/${placeholder.id}/confirm`)).status, 409);
  });
});
