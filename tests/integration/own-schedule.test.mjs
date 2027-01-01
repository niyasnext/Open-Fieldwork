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
const password = `Own-schedule-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users,
  cookies = {},
  client,
  job,
  visits = {},
  assessments = {};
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
// Far-future days keep the visits clear of other suites' schedules.
const at = (day, hour) => `2041-03-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`;
const ids = (list) => list.map((item) => item.id).sort();
const range = `from=${encodeURIComponent(at(1, 0))}&to=${encodeURIComponent(at(28, 0))}`;
const readOnly = {
  clients: 'VIEW',
  requests: 'VIEW',
  quotes: 'VIEW',
  jobs: 'VIEW',
  invoices: 'VIEW',
  timesheets: 'OWN',
  showPricing: true,
  payments: false,
  jobCosting: false,
  reports: false,
  clientCommunications: false,
};

before(async () => {
  company = await db.company.create({
    data: { name: `Own schedule verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('os-admin', 'ADMIN'),
    senior: await user('os-senior', 'OFFICE'),
    completer: await user('os-completer', 'OFFICE'),
    looker: await user('os-looker', 'OFFICE'),
    lead: await user('os-lead', 'OFFICE'),
    viewer: await user('os-viewer', 'OFFICE'),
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
    if (server.exitCode !== null) throw new Error(`Own schedule API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Own schedule API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  await ok('PUT', `/users/${users.lead.id}/permissions`, { preset: 'CREW_LEAD' });
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  client = await ok('POST', '/clients', {
    name: `Own schedule client ${suffix}`,
    email: `os-client-${suffix}@example.invalid`,
  });
  job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: `Hedges ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 9000 }],
  });
  const visit = (day, assignedUserIds) =>
    ok('POST', `/jobs/${job.id}/visits`, { startAt: at(day, 4), endAt: at(day, 5), assignedUserIds });
  visits.shared = await visit(3, [users.senior.id, users.completer.id, users.looker.id]);
  visits.senior = await visit(4, [users.senior.id]);
  visits.other = await visit(5, [users.admin.id]);
  visits.unassigned = await ok('POST', `/jobs/${job.id}/visits`, { schedule: 'UNSCHEDULED', assignedUserIds: [] });
  const request = await ok('POST', '/requests', { clientId: client.id, title: `Survey ${suffix}` });
  assessments.senior = await ok('POST', `/requests/${request.id}/assessment`, {
    startAt: at(6, 4),
    endAt: at(6, 5),
    assignedUserIds: [users.senior.id],
  });
  const other = await ok('POST', '/requests', { clientId: client.id, title: `Other survey ${suffix}` });
  assessments.other = await ok('POST', `/requests/${other.id}/assessment`, {
    startAt: at(7, 4),
    endAt: at(7, 5),
    assignedUserIds: [users.admin.id],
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

// Docs/features/permissions.md.
test('own-schedule permissions and the senior field crew preset', async (t) => {
  await t.test(
    'the senior field crew preset and custom own-schedule levels follow the permission dependencies',
    async () => {
      const senior = await ok('PUT', `/users/${users.senior.id}/permissions`, { preset: 'SENIOR_FIELD' });
      assert.deepEqual(
        [
          senior.permissions.schedule,
          senior.permissions.timesheets,
          senior.permissions.jobs,
          senior.permissions.payments,
          senior.permissions.reports,
          senior.preset,
        ],
        ['EDIT_OWN', 'OWN', 'EDIT', true, false, 'SENIOR_FIELD'],
      );
      await ok('PUT', `/users/${users.completer.id}/permissions`, {
        permissions: { ...readOnly, schedule: 'COMPLETE_OWN' },
      });
      await ok('PUT', `/users/${users.looker.id}/permissions`, { permissions: { ...readOnly, schedule: 'VIEW_OWN' } });
      const refused = await api('PUT', `/users/${users.completer.id}/permissions`, {
        permissions: { ...readOnly, schedule: 'COMPLETE_OWN', jobs: 'EDIT' },
      });
      assert.equal(refused.status, 400);
      assert.match(refused.data.message, /Editing jobs needs Edit their own schedule/);
      assert.equal(
        (
          await api('PUT', `/users/${users.completer.id}/permissions`, {
            permissions: { ...readOnly, schedule: 'OWN' },
          })
        ).status,
        400,
      );
    },
  );

  await t.test('users limited to their own schedule see only their visits and assessments', async () => {
    assert.deepEqual(
      ids(await ok('GET', `/visits?${range}`, undefined, cookies.senior)),
      ids([visits.shared, visits.senior]),
    );
    assert.deepEqual(ids(await ok('GET', `/visits?${range}`, undefined, cookies.looker)), ids([visits.shared]));
    assert.deepEqual(
      ids(await ok('GET', `/visits?${range}`, undefined, cookies.lead)),
      ids([visits.shared, visits.senior, visits.other]),
    );
    assert.deepEqual(
      ids(await ok('GET', `/visits?${range}`, undefined, cookies.viewer)),
      ids([visits.shared, visits.senior, visits.other]),
      "viewing everyone's schedule",
    );
    assert.equal(
      (await ok('GET', '/visits?unscheduled=true', undefined, cookies.senior)).some(
        (visit) => visit.id === visits.unassigned.id,
      ),
      false,
      'unassigned work is not theirs',
    );
    assert.equal(
      (await ok('GET', '/visits?unscheduled=true', undefined, cookies.lead)).some(
        (visit) => visit.id === visits.unassigned.id,
      ),
      true,
    );
    assert.deepEqual(ids(await ok('GET', `/assessments?${range}`, undefined, cookies.senior)), [assessments.senior.id]);
    assert.deepEqual(
      ids(await ok('GET', `/assessments?${range}`, undefined, cookies.lead)).sort(),
      ids([assessments.senior, assessments.other]),
    );
    const schedule = await ok('GET', `/clients/${client.id}/schedule`, undefined, cookies.senior);
    assert.deepEqual(
      ids([...schedule.upcoming]).sort(),
      ids([visits.shared, visits.senior, assessments.senior]).sort(),
    );
    assert.equal(schedule.unscheduled, 0, 'the unassigned visit is not counted');
    assert.equal((await ok('GET', `/clients/${client.id}/schedule`, undefined, cookies.lead)).upcoming.length, 5);
    const dashboard = await ok('GET', '/dashboard', undefined, cookies.senior);
    assert.ok(
      dashboard.upcomingVisits.every((visit) =>
        visit.assignments.some((assignment) => assignment.userId === users.senior.id),
      ),
      'the dashboard shows their visits',
    );
    // Late visits come first, three at most, so that they cannot push the coming ones off the list.
    const late = await Promise.all(
      [1, 2, 3, 4].map((day) =>
        db.visit.create({
          data: {
            companyId: company.id,
            jobId: job.id,
            startAt: new Date(`2001-03-0${day}T09:00:00.000Z`),
            endAt: new Date(`2001-03-0${day}T10:00:00.000Z`),
            assignments: { create: { userId: users.senior.id } },
          },
        }),
      ),
    );
    const { upcomingVisits } = await ok('GET', '/dashboard', undefined, cookies.senior);
    assert.deepEqual(
      upcomingVisits.slice(0, 3).map((visit) => visit.id),
      late.slice(1).map((visit) => visit.id),
      'the three latest, oldest first',
    );
    assert.ok(
      upcomingVisits.slice(3).some((visit) => visit.id === visits.senior.id),
      'the coming visits follow',
    );
    await db.visit.deleteMany({ where: { id: { in: late.map((visit) => visit.id) } } });
  });

  await t.test('editing their own schedule changes the date and time of assigned visits only', async () => {
    const moved = await ok(
      'PATCH',
      `/visits/${visits.senior.id}`,
      { startAt: at(4, 6), endAt: at(4, 7) },
      cookies.senior,
    );
    assert.equal(moved.startAt, at(4, 6));
    assert.equal(
      (await api('PATCH', `/visits/${visits.other.id}`, { startAt: at(5, 6), endAt: at(5, 7) }, cookies.senior)).status,
      404,
      "another person's visit",
    );
    assert.equal(
      (
        await api(
          'PATCH',
          `/visits/${visits.senior.id}`,
          { assignedUserIds: [users.senior.id, users.completer.id] },
          cookies.senior,
        )
      ).status,
      403,
      'the team',
    );
    assert.equal(
      (await api('PATCH', `/visits/${visits.senior.id}`, { status: 'CANCELLED' }, cookies.senior)).status,
      403,
      'cancelling',
    );
    assert.equal(
      (
        await api(
          'PATCH',
          `/visits/${visits.senior.id}`,
          { startAt: at(4, 8), endAt: at(4, 9), applyToFuture: true },
          cookies.senior,
        )
      ).status,
      403,
      'later visits',
    );
    assert.equal(
      (await api('PATCH', `/visits/${visits.shared.id}`, { startAt: at(3, 6), endAt: at(3, 7) }, cookies.completer))
        .status,
      403,
      'completing is not editing',
    );
    assert.equal(
      (await api('PATCH', `/visits/${visits.other.id}`, { startAt: at(5, 6), endAt: at(5, 7) }, cookies.viewer)).status,
      403,
    );
    assert.equal(
      (await ok('PATCH', `/visits/${visits.other.id}`, { startAt: at(5, 6), endAt: at(5, 7) }, cookies.lead)).startAt,
      at(5, 6),
      "everyone's schedule",
    );
    assert.equal(
      (
        await api(
          'POST',
          `/jobs/${job.id}/visits`,
          { startAt: at(8, 4), endAt: at(8, 5), assignedUserIds: [users.senior.id] },
          cookies.senior,
        )
      ).status,
      403,
      "adding visits needs everyone's schedule",
    );
    const audit = await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'visit.updated', entityId: visits.senior.id, actorId: users.senior.id },
    });
    assert.ok(audit?.metadata?.from && audit.metadata.to, 'the reschedule is recorded with its old and new time');
  });

  await t.test('completing their own schedule: assigned work only, never with view-only', async () => {
    assert.equal(
      (await api('PATCH', `/visits/${visits.shared.id}`, { status: 'COMPLETED', completeAnyway: true }, cookies.looker))
        .status,
      403,
      'view-only',
    );
    assert.equal(
      (
        await api(
          'PATCH',
          `/visits/${visits.other.id}`,
          { status: 'COMPLETED', completeAnyway: true },
          cookies.completer,
        )
      ).status,
      404,
      'not theirs',
    );
    assert.equal(
      (await api('PATCH', `/visits/${visits.other.id}`, { status: 'COMPLETED', completeAnyway: true }, cookies.viewer))
        .status,
      403,
      "everyone's schedule still needs job editing",
    );
    const done = await ok(
      'PATCH',
      `/visits/${visits.shared.id}`,
      { status: 'COMPLETED', completeAnyway: true },
      cookies.completer,
    );
    assert.deepEqual([done.status, done.completedById], ['COMPLETED', users.completer.id]);
  });

  // Editing checklist responses requires permission to view/complete one's schedule; completing a visit with
  // missing answers remains possible and creates an activity notification.
  await t.test(
    'completing their own schedule includes answering its checklists; completing with answers missing is in the activity feed',
    async () => {
      const field = (id, type) => ({ id, type, label: id, required: true });
      const template = await ok('POST', '/checklist-templates', {
        name: `Own schedule form ${suffix}`,
        description: 'Synthetic form',
        autoAttachJobs: false,
        autoAttachAssessments: false,
        sections: [{ id: 'checks', title: 'Checks', fields: [field('gate', 'SHORT_TEXT'), field('meter', 'NUMBER')] }],
      });
      const mine = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: at(9, 4),
        endAt: at(9, 5),
        assignedUserIds: [users.completer.id],
      });
      const theirs = await ok('POST', `/jobs/${job.id}/visits`, {
        startAt: at(10, 4),
        endAt: at(10, 5),
        assignedUserIds: [users.admin.id],
      });
      await ok('POST', `/jobs/${job.id}/checklists`, { templateId: template.id });
      const form = (await ok('GET', `/visits/${mine.id}/checklists`, undefined, cookies.completer))[0];
      assert.equal(form.canEdit, true, 'assigned work they may complete');
      const saved = await ok(
        'POST',
        `/checklist-instances/${form.id}/save`,
        { version: form.version, idempotencyKey: randomUUID(), answers: { gate: 'Locked' } },
        cookies.completer,
      );
      assert.deepEqual(
        [saved.answers.gate, saved.progress.answeredRequiredCount, saved.progress.requiredCount],
        ['Locked', 1, 2],
      );
      const other = (await ok('GET', `/visits/${theirs.id}/checklists`))[0];
      assert.equal(
        (
          await api(
            'POST',
            `/checklist-instances/${other.id}/save`,
            { version: other.version, idempotencyKey: randomUUID(), answers: { gate: 'Open' } },
            cookies.completer,
          )
        ).status,
        403,
        'not their work',
      );
      const lookerForm = (await ok('GET', `/visits/${visits.shared.id}/checklists`, undefined, cookies.looker))[0];
      if (lookerForm)
        assert.equal(
          (
            await api(
              'POST',
              `/checklist-instances/${lookerForm.id}/save`,
              { version: lookerForm.version, idempotencyKey: randomUUID(), answers: { gate: 'x' } },
              cookies.looker,
            )
          ).status,
          403,
          'view-only',
        );
      assert.equal(
        (await api('PATCH', `/visits/${mine.id}`, { status: 'COMPLETED' }, cookies.completer)).status,
        409,
        'missing answers ask for an explicit choice',
      );
      await ok('PATCH', `/visits/${mine.id}`, { status: 'COMPLETED', completeAnyway: true }, cookies.completer);
      const after = (await ok('GET', `/visits/${mine.id}/checklists`, undefined, cookies.completer))[0];
      assert.equal(after.canEdit, false, 'completed work is closed to them, as for field users');
      assert.equal(
        (
          await api(
            'POST',
            `/checklist-instances/${after.id}/save`,
            { version: after.version, idempotencyKey: randomUUID(), answers: { meter: 4 } },
            cookies.completer,
          )
        ).status,
        403,
      );
      const feed = await ok('GET', '/activity-feed');
      const entry = feed.items.find((item) => item.action === 'checklist.completion_override');
      assert.ok(entry, 'the activity feed shows the completion with missing answers');
      assert.equal(entry.summary, `completed a visit with missing checklist answers on job #${job.number}`);
      assert.equal(entry.who, users.completer.name);
    },
  );

  await t.test(
    "assessments: their own date and time and completion; the team and instructions stay with everyone's schedule",
    async () => {
      const moved = await ok(
        'PATCH',
        `/assessments/${assessments.senior.id}`,
        { startAt: at(6, 6), endAt: at(6, 7) },
        cookies.senior,
      );
      assert.equal(moved.startAt, at(6, 6));
      assert.equal(
        (
          await api(
            'PATCH',
            `/assessments/${assessments.senior.id}`,
            { instructions: 'Bring a ladder' },
            cookies.senior,
          )
        ).status,
        403,
      );
      assert.equal(
        (await api('PATCH', `/assessments/${assessments.senior.id}`, { assignedUserIds: [] }, cookies.senior)).status,
        403,
      );
      assert.equal(
        (
          await api(
            'PATCH',
            `/assessments/${assessments.other.id}`,
            { startAt: at(7, 6), endAt: at(7, 7) },
            cookies.senior,
          )
        ).status,
        404,
      );
      const done = await ok(
        'PATCH',
        `/assessments/${assessments.senior.id}`,
        { status: 'COMPLETED', completeAnyway: true },
        cookies.senior,
      );
      assert.equal(done.status, 'COMPLETED');
    },
  );

  await t.test(
    'the senior field crew sells, prices and collects payments, without reports or client communications',
    async () => {
      const quote = await ok(
        'POST',
        '/quotes',
        {
          clientId: client.id,
          title: `Senior quote ${suffix}`,
          lineItems: [{ name: 'Mulch', quantity: 2, unitPriceCents: 1500 }],
        },
        cookies.senior,
      );
      assert.equal(quote.totalCents, 3000, 'prices are shown');
      const invoice = await ok(
        'POST',
        '/invoices',
        {
          clientId: client.id,
          title: `Senior invoice ${suffix}`,
          lineItems: [{ name: 'Mulch', quantity: 1, unitPriceCents: 1500 }],
        },
        cookies.senior,
      );
      await ok('POST', `/invoices/${invoice.id}/issue`, {}, cookies.senior);
      await ok(
        'POST',
        `/invoices/${invoice.id}/payments`,
        { amountCents: 1500, method: 'CASH', idempotencyKey: randomUUID() },
        cookies.senior,
      );
      assert.equal((await api('GET', `/clients/${client.id}/communications`, undefined, cookies.senior)).status, 403);
      assert.equal((await api('GET', '/reports', undefined, cookies.senior)).status, 403);
      assert.equal(
        (await api('POST', '/crews', { name: `Crew ${suffix}`, memberIds: [] }, cookies.senior)).status,
        403,
        "crews belong to everyone's schedule",
      );
    },
  );
});
