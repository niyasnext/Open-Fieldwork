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
const password = `Job-status-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  viewerCookie,
  fieldCookie,
  users,
  client,
  other,
  property,
  otherProperty;
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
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
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
// Dates in the company time zone (Asia/Kolkata, UTC+05:30 all year).
const localDate = (instant) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
const shift = (date, days) => {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const at = (date, time) => new Date(`${date}T${time}:00+05:30`).toISOString();
const today = localDate(new Date());
const lines = [{ name: 'Gutter clearing', quantity: 2, unitPriceCents: 4000 }];
const newJob = (title, extra = {}) =>
  ok('POST', '/jobs', {
    clientId: client.id,
    propertyId: property.id,
    title: `${title} ${suffix}`,
    description: 'Gate code 2468',
    lineItems: lines,
    taxBps: 500,
    ...extra,
  });
const addVisit = (job, body) => ok('POST', `/jobs/${job.id}/visits`, { assignedUserIds: [users.field.id], ...body });
const shown = async (job) => (await ok('GET', `/jobs/${job.id}`)).displayStatus;

before(async () => {
  company = await db.company.create({
    data: { name: `Job status verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, viewer, field] = await Promise.all([
    user('js-admin', 'ADMIN'),
    user('js-viewer', 'OFFICE'),
    user('js-field', 'FIELD'),
  ]);
  users = { admin, viewer, field };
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
    if (server.exitCode !== null) throw new Error(`Job status API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Job status API readiness failed: ${logs}`);
  [adminCookie, viewerCookie, fieldCookie] = await Promise.all([admin, viewer, field].map(login));
  await ok('PUT', `/users/${viewer.id}/permissions`, { preset: 'VIEWER' });
  client = await ok('POST', '/clients', { name: `Job status client ${suffix}`, email: `js-${suffix}@example.invalid` });
  other = await ok('POST', '/clients', {
    name: `Job status other ${suffix}`,
    email: `js-other-${suffix}@example.invalid`,
  });
  property = await ok('POST', `/clients/${client.id}/properties`, { name: 'Home', address: '8 Synthetic Close' });
  otherProperty = await ok('POST', `/clients/${other.id}/properties`, {
    name: 'Elsewhere',
    address: '9 Synthetic Close',
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

test('job statuses, close, reopen and create similar', async (t) => {
  const jobs = {};
  await t.test('each job shows its derived status, and list filters overlap like the jobs list counts', async () => {
    jobs.late = await newJob('Late');
    await addVisit(jobs.late, { date: shift(today, -1) });
    await addVisit(jobs.late, { date: shift(today, 3) });
    jobs.today = await newJob('Today');
    await addVisit(jobs.today, { date: today });
    jobs.upcoming = await newJob('Upcoming');
    await addVisit(jobs.upcoming, { startAt: at(shift(today, 2), '10:00'), endAt: at(shift(today, 2), '11:00') });
    jobs.unscheduled = await newJob('Unscheduled');
    await addVisit(jobs.unscheduled, { schedule: 'UNSCHEDULED' });
    jobs.idle = await newJob('Action required');
    jobs.closed = await newJob('Closed');
    await ok('POST', `/jobs/${jobs.closed.id}/complete`, {});
    const expected = {
      late: 'LATE',
      today: 'TODAY',
      upcoming: 'UPCOMING',
      unscheduled: 'UNSCHEDULED',
      idle: 'ACTION_REQUIRED',
      closed: 'REQUIRES_INVOICING',
    };
    for (const [key, status] of Object.entries(expected)) assert.equal(await shown(jobs[key]), status, key);
    const ours = new Set(Object.values(jobs).map((job) => job.id));
    const listed = async (status) =>
      (await ok('GET', `/jobs?status=${status}`))
        .filter((row) => ours.has(row.id))
        .map((row) => row.id)
        .sort();
    const idsOf = (...keys) => keys.map((key) => jobs[key].id).sort();
    assert.deepEqual(await listed('ACTIVE'), idsOf('late', 'today', 'upcoming', 'unscheduled', 'idle'));
    assert.deepEqual(await listed('LATE'), idsOf('late'));
    assert.deepEqual(
      await listed('UPCOMING'),
      idsOf('late', 'upcoming'),
      'a late job with a future visit is also upcoming',
    );
    assert.deepEqual(await listed('TODAY'), idsOf('today'));
    assert.deepEqual(await listed('UNSCHEDULED'), idsOf('unscheduled'));
    assert.deepEqual(await listed('ACTION_REQUIRED'), idsOf('idle'));
    assert.deepEqual(await listed('REQUIRES_INVOICING'), idsOf('closed'));
    assert.deepEqual(await listed('ARCHIVED'), []);
    const list = await ok('GET', '/jobs');
    assert.deepEqual(
      [
        list.find((row) => row.id === jobs.closed.id).displayStatus,
        list.find((row) => row.id === jobs.closed.id).requiresInvoicing,
      ],
      ['REQUIRES_INVOICING', true],
    );
    assert.ok((await ok('GET', '/jobs?type=ONE_OFF')).some((row) => row.id === jobs.idle.id));
    assert.ok(!(await ok('GET', '/jobs?type=RECURRING')).some((row) => ours.has(row.id)));
    assert.equal((await api('GET', '/jobs?status=PENDING')).status, 400);
    // Invoicing the closed job clears its reminder: it is archived.
    await ok('POST', `/jobs/${jobs.closed.id}/invoice`, {});
    assert.equal(await shown(jobs.closed), 'ARCHIVED');
    assert.deepEqual(await listed('ARCHIVED'), idsOf('closed'));
  });

  await t.test(
    'closing resolves open visits explicitly: due ones completed or cancelled, later ones removed',
    async () => {
      const job = await newJob('Close with visits');
      const past = await addVisit(job, { date: shift(today, -2) });
      const now = await addVisit(job, { date: today });
      const future = await addVisit(job, {
        startAt: at(shift(today, 4), '09:00'),
        endAt: at(shift(today, 4), '10:00'),
      });
      const later = await addVisit(job, { schedule: 'UNSCHEDULED' });
      const refused = await api('POST', `/jobs/${job.id}/complete`, {});
      assert.equal(refused.status, 409);
      assert.deepEqual(
        [refused.data.code, refused.data.dueVisits, refused.data.laterVisits],
        ['JOB_HAS_OPEN_VISITS', 2, 2],
      );
      assert.equal(
        (await api('POST', `/jobs/${job.id}/complete`, { dueVisits: 'COMPLETE' })).status,
        409,
        'later visits need a decision too',
      );
      assert.equal(
        (await api('POST', `/jobs/${job.id}/complete`, { dueVisits: 'COMPLETE', laterVisits: 'CANCEL' }, viewerCookie))
          .status,
        403,
      );
      const closed = await ok('POST', `/jobs/${job.id}/complete`, { dueVisits: 'COMPLETE', laterVisits: 'CANCEL' });
      assert.equal(closed.status, 'COMPLETED');
      const visits = Object.fromEntries(
        (await db.visit.findMany({ where: { jobId: job.id } })).map((visit) => [visit.id, visit]),
      );
      assert.deepEqual(
        [past, now, future, later].map((visit) => visits[visit.id].status),
        ['COMPLETED', 'COMPLETED', 'CANCELLED', 'CANCELLED'],
      );
      assert.deepEqual([visits[past.id].completedById, visits[now.id].completedById], [users.admin.id, users.admin.id]);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'job.completed', entityId: job.id },
      });
      assert.deepEqual(
        [audit.metadata.completedVisitIds.sort(), audit.metadata.cancelledVisitIds.sort()],
        [[past.id, now.id].sort(), [future.id, later.id].sort()],
      );
      // Cancelling the due visits instead.
      const second = await newJob('Close by cancelling');
      const missed = await addVisit(second, { date: shift(today, -1) });
      await ok('POST', `/jobs/${second.id}/complete`, { dueVisits: 'CANCEL' });
      assert.equal((await db.visit.findUniqueOrThrow({ where: { id: missed.id } })).status, 'CANCELLED');
      assert.equal(
        (await ok('POST', `/jobs/${second.id}/complete`, {})).status,
        'COMPLETED',
        'closing again returns the closed job',
      );
      // A visit started before its planned day is work that was done, so it is completed too.
      const early = await newJob('Close after an early start');
      const started = await addVisit(early, { date: shift(today, 3) });
      await ok('PATCH', `/visits/${started.id}`, { status: 'IN_PROGRESS' });
      const open = await api('POST', `/jobs/${early.id}/complete`, {});
      assert.deepEqual([open.status, open.data.dueVisits, open.data.laterVisits], [409, 1, 0]);
      await ok('POST', `/jobs/${early.id}/complete`, { dueVisits: 'COMPLETE' });
      assert.equal((await db.visit.findUniqueOrThrow({ where: { id: started.id } })).status, 'COMPLETED');
      jobs.closedWithVisits = job;
    },
  );

  await t.test('a closed job reopens for more visits', async () => {
    const job = jobs.closedWithVisits;
    assert.equal((await api('POST', `/jobs/${job.id}/reopen`, {}, viewerCookie)).status, 403);
    assert.equal((await api('POST', `/jobs/${job.id}/reopen`, {}, fieldCookie)).status, 403);
    const reopened = await ok('POST', `/jobs/${job.id}/reopen`, {});
    assert.deepEqual([reopened.status, reopened.completedAt], ['ACTIVE', null]);
    assert.equal(
      (await ok('POST', `/jobs/${job.id}/reopen`, {})).status,
      'ACTIVE',
      'reopening an active job changes nothing',
    );
    assert.equal(await shown(job), 'ACTION_REQUIRED');
    await addVisit(job, { date: shift(today, 5) });
    assert.equal(await shown(job), 'UPCOMING');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'job.reopened', entityId: job.id },
    });
    assert.equal(audit.metadata.statusBefore, 'COMPLETED');
  });

  await t.test(
    'a reopened job is reminded again when it closes again, unless its earlier close reminder is still open',
    async () => {
      const job = await newJob('Close twice');
      await addVisit(job, { date: today });
      await ok('POST', `/jobs/${job.id}/complete`, { dueVisits: 'COMPLETE' });
      const first = await db.invoicingReminder.findFirstOrThrow({ where: { jobId: job.id, source: 'ON_CLOSE' } });
      assert.deepEqual([first.sourceKey, await shown(job)], ['job-close', 'REQUIRES_INVOICING']);
      // No invoice is needed for that work (I11: remove the reminder): the job is archived.
      await ok('POST', `/invoicing-reminders/${first.id}/dismiss`, {
        version: first.version,
        reason: 'Warranty visit, no charge',
      });
      assert.equal(await shown(job), 'ARCHIVED');
      // Reopened for more work and closed again: the later work is reminded again.
      await ok('POST', `/jobs/${job.id}/reopen`, {});
      await addVisit(job, { date: today });
      const reclosed = await ok('POST', `/jobs/${job.id}/complete`, { dueVisits: 'COMPLETE' });
      const closes = await db.invoicingReminder.findMany({
        where: { jobId: job.id, source: 'ON_CLOSE' },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        closes.map((row) => row.state),
        ['DISMISSED', 'OPEN'],
      );
      assert.equal(
        closes[1].sourceKey,
        `job-close:${new Date(reclosed.completedAt).toISOString()}`,
        'keyed by the close it came from',
      );
      assert.equal(await shown(job), 'REQUIRES_INVOICING');
      assert.equal((await ok('POST', `/jobs/${job.id}/complete`, {})).status, 'COMPLETED');
      assert.equal(
        await db.invoicingReminder.count({ where: { jobId: job.id, source: 'ON_CLOSE' } }),
        2,
        'closing a closed job adds nothing',
      );
      // Reopened while that reminder is still open: it keeps prompting, and the next close adds no other.
      await ok('POST', `/jobs/${job.id}/reopen`, {});
      assert.equal(
        (await ok('GET', `/jobs/${job.id}`)).invoicing.requiresInvoicing,
        true,
        'an active job still needs invoicing',
      );
      await ok('POST', `/jobs/${job.id}/complete`, {});
      assert.equal(await db.invoicingReminder.count({ where: { jobId: job.id, source: 'ON_CLOSE' } }), 2);
      await ok('POST', `/jobs/${job.id}/invoice`, {});
      assert.equal(await shown(job), 'ARCHIVED');
      // Invoiced, reopened and closed again: a one-off job with an invoice is not reminded.
      await ok('POST', `/jobs/${job.id}/reopen`, {});
      await ok('POST', `/jobs/${job.id}/complete`, {});
      assert.equal(await shown(job), 'ARCHIVED');
      assert.equal(
        await db.invoicingReminder.count({ where: { jobId: job.id, source: 'ON_CLOSE', state: 'OPEN' } }),
        0,
      );
    },
  );

  await t.test('create similar copies the work but not instructions, visits or invoices', async () => {
    const source = jobs.late;
    const copy = await ok('POST', `/jobs/${source.id}/similar`, {});
    assert.notEqual(copy.id, source.id);
    assert.ok(copy.number > source.number);
    assert.deepEqual(
      [copy.clientId, copy.propertyId, copy.title, copy.status, copy.description],
      [client.id, property.id, source.title, 'ACTIVE', null],
    );
    assert.deepEqual(
      [copy.taxBps, copy.subtotalCents, copy.taxCents, copy.totalCents],
      [source.taxBps, source.subtotalCents, source.taxCents, source.totalCents],
    );
    assert.deepEqual(
      copy.lineItems.map((item) => [item.name, Number(item.quantity), item.unitPriceCents]),
      [['Gutter clearing', 2, 4000]],
    );
    assert.equal(await db.visit.count({ where: { jobId: copy.id } }), 0);
    assert.equal(await shown(copy), 'ACTION_REQUIRED');
    const forOther = await ok('POST', `/jobs/${source.id}/similar`, { clientId: other.id });
    assert.deepEqual([forOther.clientId, forOther.propertyId], [other.id, null]);
    assert.equal(
      (await ok('POST', `/jobs/${source.id}/similar`, { clientId: other.id, propertyId: otherProperty.id })).propertyId,
      otherProperty.id,
    );
    assert.ok(
      (await api('POST', `/jobs/${source.id}/similar`, { clientId: other.id, propertyId: property.id })).status >= 400,
      'the property belongs to the chosen client',
    );
    assert.equal((await api('POST', `/jobs/${source.id}/similar`, {}, viewerCookie)).status, 403);
    assert.equal((await api('POST', `/jobs/${source.id}/similar`, {}, fieldCookie)).status, 403);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'job.created', entityId: copy.id },
    });
    assert.equal(audit.metadata.similarTo, source.id);
  });
});
