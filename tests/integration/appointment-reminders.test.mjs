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
const password = `Appointment-reminder-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let fieldUserId,
  server,
  logs = '',
  company,
  foreignCompany,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  reminders,
  worker;
const delivered = [];
const key = () => randomUUID();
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
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
const at = (iso) => new Date(iso);
const hour = 3_600_000;
let client, property, job;
async function visit(startIso) {
  const start = at(startIso);
  return ok('POST', `/jobs/${job.id}/visits`, {
    startAt: start.toISOString(),
    endAt: new Date(start.getTime() + hour).toISOString(),
    assignedUserIds: [],
  });
}
const rows = (visitId) =>
  db.appointmentReminder.findMany({ where: { visitId }, orderBy: [{ appointmentStartAt: 'asc' }, { slot: 'asc' }] });
async function deliver(reminder, now) {
  assert.equal(await worker.runOnce(now, reminder.outboxId), true);
  return db.appointmentReminder.findUniqueOrThrow({ where: { id: reminder.id } });
}

before(async () => {
  company = await db.company.create({
    data: { name: `Appointment verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Appointment isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const users = await Promise.all([
    user('appt-admin', 'ADMIN'),
    user('appt-office', 'OFFICE'),
    user('appt-field', 'FIELD'),
    user('appt-outsider', 'ADMIN', foreignCompany.id),
  ]);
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
    if (server.exitCode !== null) throw new Error(`Appointment API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Appointment API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(users.map(login));
  fieldUserId = users[2].id;
  const { AppointmentRemindersService } = require('../../apps/api/dist/reminders/appointment-reminders.service.js');
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  reminders = new AppointmentRemindersService(db);
  worker = new CommunicationsService(
    db,
    {
      config: { enabled: true },
      deliver: async (message) => {
        delivered.push(message);
        return { destination: 'TEST_CAPTURE' };
      },
    },
    undefined,
    undefined,
    undefined,
    reminders,
  );
  client = await ok('POST', '/clients', {
    name: `Appointment client ${suffix}`,
    email: `appointment-${suffix}@example.invalid`,
  });
  property = await ok('POST', `/clients/${client.id}/properties`, {
    name: 'Home',
    address: '12 Garden Road',
    city: 'Chennai',
  });
  await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Site contact',
    email: `site-${suffix}@example.invalid`,
    propertyIds: [property.id],
  });
  await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Opted out',
    email: `optout-${suffix}@example.invalid`,
    appointmentRemindersEnabled: false,
  });
  job = await ok('POST', '/jobs', {
    clientId: client.id,
    propertyId: property.id,
    title: 'Garden care',
    lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }],
  });
});
after(async () => {
  await db.outboxEvent.updateMany({
    where: { companyId: company.id, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('appointment reminders', async (t) => {
  await t.test(
    'settings start disabled; administrators edit them with a version; templates are validated',
    async () => {
      const initial = await ok('GET', '/appointment-reminder-settings', undefined, officeCookie);
      assert.equal(
        initial.visit.every((rule) => !rule.enabled) && initial.assessment.every((rule) => !rule.enabled),
        true,
      );
      assert.deepEqual(
        [initial.capabilities.canEdit, initial.timeZone, initial.channel],
        [false, 'Asia/Kolkata', 'EMAIL'],
      );
      const enabled = {
        version: initial.version,
        visit: [
          { ...initial.visit[0], enabled: true },
          { ...initial.visit[1], enabled: true },
        ],
        assessment: [{ ...initial.assessment[0], enabled: true }, initial.assessment[1]],
      };
      assert.equal(
        (await api('PATCH', '/appointment-reminder-settings', enabled, officeCookie)).status,
        403,
        'Only administrators change reminders',
      );
      assert.equal((await api('PATCH', '/appointment-reminder-settings', enabled, fieldCookie)).status, 403);
      assert.equal((await api('PATCH', '/appointment-reminder-settings', { ...enabled, version: 99 })).status, 409);
      assert.equal(
        (
          await api('PATCH', '/appointment-reminder-settings', {
            ...enabled,
            visit: [{ ...enabled.visit[0], body: 'Pay {{balance}}' }, enabled.visit[1]],
          })
        ).status,
        400,
      );
      const saved = await ok('PATCH', '/appointment-reminder-settings', enabled);
      assert.deepEqual(
        [saved.version, saved.visit.map((rule) => [rule.enabled, rule.daysBefore, rule.at])],
        [
          initial.version + 1,
          [
            [true, 1, 'APPOINTMENT_TIME'],
            [true, 0, '08:00'],
          ],
        ],
      );
    },
  );

  await t.test('due reminders are queued once per start, delivered locally and shown on the visit', async () => {
    const first = await visit('2055-01-20T04:30:00.000Z');
    assert.equal(await reminders.dispatchOnce(at('2055-01-18T00:00:00.000Z'), company.id), 0, 'Not due yet');
    assert.equal(await reminders.dispatchOnce(at('2055-01-19T04:31:00.000Z'), company.id), 1);
    assert.equal(
      await reminders.dispatchOnce(at('2055-01-19T04:31:30.000Z'), company.id),
      0,
      'A slot is sent once per start',
    );
    const [queued] = await rows(first.id);
    assert.deepEqual(
      [queued.slot, queued.state, queued.dueAt.toISOString()],
      [1, 'QUEUED', '2055-01-19T04:30:00.000Z'],
    );
    assert.deepEqual(
      queued.recipients,
      [client.email, `site-${suffix}@example.invalid`],
      'The client and the property contact; the opted-out contact is excluded',
    );
    const sent = await deliver(queued, at('2055-01-19T04:32:00.000Z'));
    assert.equal(sent.state, 'DELIVERED_LOCAL');
    const message = delivered.at(-1);
    assert.equal(message.subject, 'Reminder: your visit on Wednesday, January 20, 2055');
    assert.match(message.text, /scheduled for Wednesday, January 20, 2055 at 10:00 AM at 12 Garden Road, Chennai\./);
    assert.equal(
      await reminders.dispatchOnce(at('2055-01-20T02:31:00.000Z'), company.id),
      1,
      'The morning reminder is due',
    );
    const detail = await ok('GET', `/visits/${first.id}/reminders`, undefined, officeCookie);
    assert.deepEqual(
      detail.planned.map((item) => [item.slot, item.state, item.dueLocal]),
      [
        [1, 'DELIVERED_LOCAL', '2055-01-19 10:00'],
        [2, 'QUEUED', '2055-01-20 08:00'],
      ],
    );
    assert.deepEqual(detail.recipients, [client.email, `site-${suffix}@example.invalid`]);
    assert.equal((await api('GET', `/visits/${first.id}/reminders`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/visits/${first.id}/reminders`, undefined, foreignCookie)).status, 404);
  });

  await t.test(
    'rescheduling cancels the old reminder before delivery; cancelled visits get none; late bookings send the latest slot',
    async () => {
      const moved = await visit('2055-01-25T04:30:00.000Z');
      await reminders.dispatchOnce(at('2055-01-24T04:31:00.000Z'), company.id);
      const [old] = await rows(moved.id);
      await ok('PATCH', `/visits/${moved.id}`, {
        startAt: '2055-01-26T04:30:00.000Z',
        endAt: '2055-01-26T05:30:00.000Z',
      });
      const count = delivered.length;
      const canceled = await deliver(old, at('2055-01-24T04:32:00.000Z'));
      assert.deepEqual(
        [canceled.state, canceled.reason, delivered.length],
        ['CANCELED', 'RESCHEDULED', count],
        'reminders tied to the old time are cancelled',
      );
      assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: old.outboxId } })).status, 'CANCELED');
      assert.equal(await reminders.dispatchOnce(at('2055-01-24T04:33:00.000Z'), company.id), 0);
      assert.equal(
        await reminders.dispatchOnce(at('2055-01-25T04:31:00.000Z'), company.id),
        1,
        'The new time gets its own reminder',
      );
      assert.deepEqual(
        (await rows(moved.id)).map((row) => [row.appointmentStartAt.toISOString(), row.slot, row.state]),
        [
          ['2055-01-25T04:30:00.000Z', 1, 'CANCELED'],
          ['2055-01-26T04:30:00.000Z', 1, 'QUEUED'],
        ],
      );
      const cancelled = await visit('2055-01-27T04:30:00.000Z');
      await ok('PATCH', `/visits/${cancelled.id}`, { status: 'CANCELLED' });
      assert.equal(
        await reminders.dispatchOnce(at('2055-01-26T04:31:00.000Z'), company.id),
        0,
        'A cancelled visit gets no reminder',
      );
      const late = await visit('2055-01-29T04:30:00.000Z');
      await reminders.dispatchOnce(at('2055-01-29T03:00:00.000Z'), company.id);
      assert.deepEqual(
        (await rows(late.id)).map((row) => [row.slot, row.state, row.reason]),
        [
          [1, 'SKIPPED', 'OLDER_MISSED_SLOT'],
          [2, 'QUEUED', null],
        ],
        'Only the latest overdue reminder is sent',
      );
    },
  );

  await t.test(
    'opted-out clients get none; assessments are reminded; manual reminders are for administrators',
    async () => {
      const quiet = await ok('POST', '/clients', {
        name: `Quiet client ${suffix}`,
        email: `quiet-${suffix}@example.invalid`,
        appointmentRemindersEnabled: false,
      });
      const quietJob = await ok('POST', '/jobs', {
        clientId: quiet.id,
        title: 'Quiet job',
        lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }],
      });
      const quietVisit = await ok('POST', `/jobs/${quietJob.id}/visits`, {
        startAt: '2055-02-02T04:30:00.000Z',
        endAt: '2055-02-02T05:30:00.000Z',
        assignedUserIds: [],
      });
      await reminders.dispatchOnce(at('2055-02-01T04:31:00.000Z'), company.id);
      assert.deepEqual(
        (await rows(quietVisit.id)).map((row) => [row.state, row.reason, row.recipients]),
        [['SKIPPED', 'NO_ELIGIBLE_RECIPIENTS', []]],
      );
      const request = await ok('POST', '/requests', {
        clientId: client.id,
        propertyId: property.id,
        title: 'Assess the hedge',
      });
      const assessment = await ok('POST', `/requests/${request.id}/assessment`, {
        startAt: '2055-02-10T05:00:00.000Z',
        endAt: '2055-02-10T06:00:00.000Z',
      });
      const assessmentId = assessment.id ?? assessment.assessment?.id;
      assert.equal(await reminders.dispatchOnce(at('2055-02-09T05:01:00.000Z'), company.id), 1);
      const assessmentReminder = await db.appointmentReminder.findFirstOrThrow({ where: { assessmentId } });
      assert.deepEqual([assessmentReminder.kind, assessmentReminder.state], ['ASSESSMENT', 'QUEUED']);
      assert.match(assessmentReminder.subject, /Reminder: your assessment on Wednesday, February 10, 2055/);
      const upcoming = await visit('2055-03-01T04:30:00.000Z');
      assert.equal(
        (await api('POST', `/visits/${upcoming.id}/reminders`, {}, officeCookie)).status,
        403,
        'administrators only',
      );
      assert.equal((await api('POST', `/visits/${upcoming.id}/reminders`, {}, fieldCookie)).status, 403);
      assert.equal(
        (await api('POST', `/visits/${upcoming.id}/reminders`, { subject: 'Quick note {{balance}}' })).status,
        400,
      );
      const manual = await ok('POST', `/visits/${upcoming.id}/reminders`, {
        subject: 'See you on {{appointment_date}}',
        body: 'Gate code changes on {{appointment_date}}.',
      });
      assert.deepEqual(
        [manual.manual, manual.slot, manual.state, manual.subject],
        [true, 0, 'QUEUED', 'See you on Monday, March 1, 2055'],
      );
      const done = await visit('2055-01-15T04:30:00.000Z');
      await ok('PATCH', `/visits/${done.id}`, { status: 'COMPLETED', completeAnyway: true });
      assert.equal(
        (await api('POST', `/visits/${done.id}/reminders`, {})).status,
        409,
        'Only upcoming scheduled visits',
      );
      await assert.rejects(db.appointmentReminder.delete({ where: { id: manual.id } }), /never deleted/);
    },
  );

  await t.test('the client confirms an upcoming visit in the portal', async () => {
    const upcoming = await visit('2055-04-01T04:30:00.000Z');
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
    const portal = (method, path) => api(method, path, undefined, null, { 'x-portal-token': token });
    const confirmed = await portal('POST', `/portal/visits/${upcoming.id}/confirm`);
    assert.equal(confirmed.status, 201);
    assert.ok(confirmed.data.clientConfirmedAt);
    assert.equal(
      (await portal('POST', `/portal/visits/${upcoming.id}/confirm`)).data.clientConfirmedAt,
      confirmed.data.clientConfirmedAt,
      'Repeating keeps the first confirmation',
    );
    assert.equal(
      (await ok('GET', `/visits/${upcoming.id}/reminders`)).clientConfirmedAt,
      confirmed.data.clientConfirmedAt,
    );
    assert.ok((await portal('GET', '/portal')).data.visits.find((row) => row.id === upcoming.id).clientConfirmedAt);
    const other = await ok('POST', '/clients', { name: `Other ${suffix}`, email: `other-${suffix}@example.invalid` });
    const otherJob = await ok('POST', '/jobs', {
      clientId: other.id,
      title: 'Other job',
      lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }],
    });
    const otherVisit = await ok('POST', `/jobs/${otherJob.id}/visits`, {
      startAt: '2055-04-02T04:30:00.000Z',
      endAt: '2055-04-02T05:30:00.000Z',
      assignedUserIds: [],
    });
    assert.equal((await portal('POST', `/portal/visits/${otherVisit.id}/confirm`)).status, 404);
    await ok('PATCH', `/visits/${upcoming.id}`, { status: 'CANCELLED' });
    const cancelledVisit = await visit('2055-04-03T04:30:00.000Z');
    await ok('PATCH', `/visits/${cancelledVisit.id}`, { status: 'CANCELLED' });
    assert.equal((await portal('POST', `/portal/visits/${cancelledVisit.id}/confirm`)).status, 409);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { entityId: upcoming.id, action: 'visit.portal_confirmed' },
    });
    assert.equal(audit.metadata.startAt, '2055-04-01T04:30:00.000Z');
  });

  await t.test('any address and template give a reminder that can be stored', async () => {
    const reminder = async (startIso, address, body) => {
      const place = await ok('POST', `/clients/${client.id}/properties`, { name: `Site ${key()}`, address });
      const work = await ok('POST', '/jobs', {
        clientId: client.id,
        propertyId: place.id,
        title: 'Garden care',
        lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }],
      });
      const start = at(startIso);
      const booked = await ok('POST', `/jobs/${work.id}/visits`, {
        startAt: start.toISOString(),
        endAt: new Date(start.getTime() + hour).toISOString(),
        assignedUserIds: [],
      });
      return ok('POST', `/visits/${booked.id}/reminders`, body);
    };
    const long = await reminder('2055-06-01T04:30:00.000Z', `${'🌿'.repeat(120)} Lane`, {
      subject: `${'Visit '.repeat(20)}{{property_address}}`,
    });
    assert.equal(Array.from(long.subject).length, 200, 'cut at whole characters');
    assert.ok(long.subject.endsWith('🌿'));
    const booked = await visit('2055-06-02T04:30:00.000Z');
    await db.job.update({ where: { id: job.id }, data: { propertyId: null } });
    const blank = await ok('POST', `/visits/${booked.id}/reminders`, { subject: '{{property_address}}' });
    await db.job.update({ where: { id: job.id }, data: { propertyId: property.id } });
    assert.match(blank.subject, /^Reminder: your visit on /, 'an empty subject falls back to the built-in one');
  });

  await t.test(
    'a reminder whose email ran out of attempts in a stopped worker is failed and can be retried',
    async () => {
      const booked = await visit('2055-06-03T04:30:00.000Z');
      const reminder = await ok('POST', `/visits/${booked.id}/reminders`, {});
      const { outboxId } = await db.appointmentReminder.findUniqueOrThrow({ where: { id: reminder.id } });
      await db.outboxEvent.update({
        where: { id: outboxId },
        data: { status: 'PROCESSING', attempts: 5, leaseToken: 'stopped', leaseUntil: at('2055-05-01T00:00:00.000Z') },
      });
      assert.equal(await worker.runOnce(at('2055-05-01T00:01:00.000Z'), outboxId), false);
      const failed = await db.appointmentReminder.findUniqueOrThrow({ where: { id: reminder.id } });
      assert.deepEqual([failed.state, failed.reason], ['FAILED', 'LEASE_EXPIRED_AFTER_MAX_ATTEMPTS']);
      await ok('POST', `/communications/${outboxId}/retry`, {});
      assert.equal((await db.appointmentReminder.findUniqueOrThrow({ where: { id: reminder.id } })).state, 'QUEUED');
    },
  );

  await t.test('the portal shows the next visits first, then the latest others, however many there are', async () => {
    const regular = await ok('POST', '/clients', {
      name: `Regular ${suffix}`,
      email: `regular-${suffix}@example.invalid`,
    });
    const { id: jobId } = await ok('POST', '/jobs', {
      clientId: regular.id,
      title: 'Daily rounds',
      lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 1000 }],
    });
    // One visit a day: 205 completed from 2001-01-01, 205 planned from 2061-01-01, and one cancelled after those.
    const row = (first, n, status) => {
      const startAt = new Date(Date.parse(first) + n * 86400000);
      return { companyId: company.id, jobId, startAt, endAt: new Date(startAt.getTime() + 3600000), status };
    };
    const count = 205,
      days = Array.from({ length: count }, (_, n) => n);
    await db.visit.createMany({
      data: [
        ...days.map((n) => row('2001-01-01T04:30:00.000Z', n, 'COMPLETED')),
        ...days.map((n) => row('2061-01-01T04:30:00.000Z', n, 'SCHEDULED')),
        row('2062-01-01T04:30:00.000Z', 0, 'CANCELLED'),
      ],
    });
    const link = await ok('POST', `/clients/${regular.id}/portal-access`, {});
    const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
    const seen = await api('GET', '/portal', undefined, null, { 'x-portal-token': token });
    assert.equal(seen.status, 200);
    const starts = seen.data.visits.map((item) => item.startAt),
      expected = (first, order) => order.map((n) => row(first, n).startAt.toISOString());
    assert.deepEqual(starts.slice(0, 200), expected('2061-01-01T04:30:00.000Z', days.slice(0, 200)));
    assert.deepEqual(starts.slice(200), [
      '2062-01-01T04:30:00.000Z',
      ...expected('2001-01-01T04:30:00.000Z', days.slice(6).reverse()),
    ]);
  });

  await t.test(
    'editing one visit keeps the old and new time and team; the reschedule notice uses reminder variables',
    async () => {
      const edited = await visit('2055-05-03T04:30:00.000Z');
      const moved = { startAt: '2055-05-04T05:00:00.000Z', endAt: '2055-05-04T06:00:00.000Z' };
      await ok('PATCH', `/visits/${edited.id}`, moved);
      await ok('PATCH', `/visits/${edited.id}`, { assignedUserIds: [fieldUserId] });
      await ok('PATCH', `/visits/${edited.id}`, { ...moved, assignedUserIds: [fieldUserId] });
      const history = await db.auditLog.findMany({
        where: { entityId: edited.id, action: 'visit.updated' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });
      assert.deepEqual(
        history.map((row) => row.metadata),
        [
          {
            status: 'SCHEDULED',
            from: { startAt: '2055-05-03T04:30:00.000Z', endAt: '2055-05-03T05:30:00.000Z' },
            to: moved,
          },
          { status: 'SCHEDULED', assignedUserIds: { from: [], to: [fieldUserId] } },
          { status: 'SCHEDULED' },
        ],
        'An unchanged save records no reschedule or reassignment',
      );
      const later = { startAt: '2055-05-05T05:00:00.000Z', endAt: '2055-05-05T06:00:00.000Z' };
      assert.equal(
        (await api('PATCH', `/visits/${edited.id}`, later, fieldCookie)).status,
        403,
        'Field users cannot reschedule even their own visit',
      );
      const confirmedAt = new Date('2055-05-01T00:00:00.000Z');
      await db.visit.update({ where: { id: edited.id }, data: { clientConfirmedAt: confirmedAt } });
      await ok('PATCH', `/visits/${edited.id}`, { assignedUserIds: [] });
      assert.deepEqual(
        (await db.visit.findUniqueOrThrow({ where: { id: edited.id } })).clientConfirmedAt,
        confirmedAt,
        'A team change keeps the confirmation',
      );
      assert.equal(
        (await api('PATCH', `/visits/${edited.id}`, later, officeCookie)).status,
        200,
        'Office users reschedule',
      );
      assert.equal(
        (await db.visit.findUniqueOrThrow({ where: { id: edited.id } })).clientConfirmedAt,
        null,
        'A new time clears the confirmation of the old time',
      );
      const cleared = await db.auditLog.findFirstOrThrow({
        where: { entityId: edited.id, action: 'visit.updated' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      assert.equal(cleared.metadata.clientConfirmationCleared, confirmedAt.toISOString());
      assert.deepEqual(cleared.metadata.to, later);
      const notice = await ok('POST', `/visits/${edited.id}/reminders`, {
        subject: 'Your {{appointment_type}} has been rescheduled',
        body: 'Hi {{client_name}}, it is now {{appointment_date}} at {{appointment_time}}{{property_address}}.',
      });
      const row = await db.appointmentReminder.findUniqueOrThrow({ where: { id: notice.id } });
      assert.deepEqual([row.manual, row.slot, row.appointmentStartAt.toISOString()], [true, 0, later.startAt]);
      assert.equal(row.subject, 'Your visit has been rescheduled');
      assert.match(row.body, /it is now Wednesday, May 5, 2055 at 10:30 AM at 12 Garden Road, Chennai./);
    },
  );

  await t.test('one appointment that cannot be reminded does not hold up the others', async () => {
    const [broken, fine] = [await visit('2055-07-20T04:30:00.000Z'), await visit('2055-07-20T05:30:00.000Z')];
    // The first one fails when its reminder is stored.
    const failing = new Proxy(db, {
      get: (target, name) =>
        name === 'serial'
          ? (run) =>
              target.serial((tx) =>
                run(
                  new Proxy(tx, {
                    get: (inner, key) =>
                      key === 'appointmentReminder'
                        ? {
                            create: (args) => {
                              if (args.data.visitId === broken.id) throw new Error('cannot be stored');
                              return inner.appointmentReminder.create(args);
                            },
                          }
                        : inner[key],
                  }),
                ),
              )
          : typeof target[name] === 'function'
            ? target[name].bind(target)
            : target[name],
    });
    const { AppointmentRemindersService } = require('../../apps/api/dist/reminders/appointment-reminders.service.js');
    const now = at('2055-07-19T05:31:00.000Z');
    assert.equal(await new AppointmentRemindersService(failing).dispatchOnce(now, company.id), 1);
    assert.deepEqual([(await rows(broken.id)).length, (await rows(fine.id)).length], [0, 1]);
    assert.equal(await reminders.dispatchOnce(now, company.id), 1, 'it is tried again at the next check');
  });

  await t.test('every due visit is reminded, also behind more than 200 that have their reminder', async () => {
    const start = at('2055-08-20T04:30:00.000Z').getTime();
    // Reminded one day before; these start first and already have their reminder for this start.
    const early = Array.from({ length: 205 }, (_, index) => ({
      id: `early-${suffix}-${index}`,
      companyId: company.id,
      jobId: job.id,
      startAt: new Date(start + index * 1000),
      endAt: new Date(start + hour),
    }));
    await db.visit.createMany({ data: early });
    const last = await visit('2055-08-20T05:30:00.000Z');
    await db.appointmentReminder.createMany({
      data: early.map((row) => ({
        companyId: company.id,
        kind: 'VISIT',
        visitId: row.id,
        slot: 1,
        manual: false,
        dueAt: new Date(row.startAt.getTime() - 24 * hour),
        configVersion: 1,
        appointmentStartAt: row.startAt,
        timeZone: 'Asia/Kolkata',
        state: 'SKIPPED',
        reason: 'NO_ELIGIBLE_RECIPIENTS',
        recipients: [],
        subject: 'Reminder',
        body: 'Reminder',
      })),
    });
    assert.equal(await reminders.dispatchOnce(at('2055-08-19T05:31:00.000Z'), company.id), 1);
    assert.equal((await rows(last.id)).length, 1);
  });
});
