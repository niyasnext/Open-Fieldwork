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
const password = `Series-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users = {},
  cookies = {},
  client;
async function api(method, path, body, cookie = cookies.admin) {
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
const kolkata = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const localDay = (instant) => kolkata.format(new Date(instant));
const jobVisits = (jobId) =>
  db.visit.findMany({ where: { jobId }, orderBy: { startAt: 'asc' }, include: { assignments: true, lineItems: true } });
const days = (visits) => visits.map((visit) => localDay(visit.startAt));
const newJob = () =>
  ok('POST', '/jobs', {
    clientId: client.id,
    title: `Lawn care ${randomUUID().slice(0, 6)}`,
    lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 4000 }],
  });
const weekly = {
  startDate: '2055-03-01',
  startTime: '09:00',
  endTime: '10:30',
  repeat: { every: 'WEEK', interval: 1, weekdays: [1, 3] },
  ends: { after: 4, unit: 'WEEKS' },
};

before(async () => {
  company = await db.company.create({
    data: { name: `Series verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Series isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({
      data: { name: `${name} ${suffix}`, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['office', 'OFFICE'],
    ['field', 'FIELD'],
    ['crew', 'FIELD'],
    ['outsider', 'ADMIN', foreign.id],
  ])
    users[key] = await user(key, role, companyId);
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
    if (server.exitCode !== null) throw new Error(`Series API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Series API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  client = await ok('POST', '/clients', { name: `Series client ${suffix}` });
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

test('repeating schedules', async (t) => {
  let job;
  await t.test('a series repeats on chosen days until it ends, with a quick reference first', async () => {
    job = await newJob();
    const preview = await ok('POST', `/jobs/${job.id}/recurrence/preview`, weekly);
    assert.deepEqual(preview, {
      description: 'Weekly on Mondays and Wednesdays',
      visits: 8,
      tooMany: false,
      first: '2055-03-01',
      last: '2055-03-24',
      replaces: 0,
      kept: [],
    });
    const made = await ok('POST', `/jobs/${job.id}/recurrence`, { ...weekly, assignedUserIds: [users.field.id] });
    assert.equal(made.rule.version, 2);
    const visits = await jobVisits(job.id);
    assert.deepEqual(days(visits), [
      '2055-03-01',
      '2055-03-03',
      '2055-03-08',
      '2055-03-10',
      '2055-03-15',
      '2055-03-17',
      '2055-03-22',
      '2055-03-24',
    ]);
    assert.deepEqual(
      [visits[0].startAt.toISOString(), visits[0].endAt.toISOString(), visits[0].anytime],
      ['2055-03-01T03:30:00.000Z', '2055-03-01T05:00:00.000Z', false],
    );
    assert.ok(
      visits.every(
        (visit) => visit.assignments.map((row) => row.userId).join() === users.field.id && visit.lineItems.length === 1,
      ),
    );
    assert.deepEqual(
      (await ok('POST', `/jobs/${job.id}/recurrence`, { ...weekly, assignedUserIds: [users.field.id] })).visits.length,
      8,
      'the same series again changes nothing',
    );
    assert.equal(
      (await api('POST', `/jobs/${job.id}/recurrence`, { ...weekly, assignedUserIds: [] })).status,
      409,
      'a different series is refused',
    );
    const shown = await ok('GET', `/jobs/${job.id}/recurrence`);
    assert.deepEqual(
      [shown.description, shown.series.ends, shown.series.startTime],
      ['Weekly on Mondays and Wednesdays', { after: 4, unit: 'WEEKS' }, '09:00'],
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'job.recurrence_created', entityId: job.id },
    });
    assert.deepEqual([audit.metadata.repeat, audit.metadata.visits], ['Weekly on Mondays and Wednesdays', 8]);
  });

  await t.test('anytime visits, the last day of the month, limits and refusals', async () => {
    const monthly = await newJob();
    await ok('POST', `/jobs/${monthly.id}/recurrence`, {
      startDate: '2055-01-31',
      repeat: { every: 'MONTH', interval: 1, monthDays: ['LAST'] },
      ends: { on: '2055-06-30' },
    });
    const visits = await jobVisits(monthly.id);
    assert.deepEqual(days(visits), [
      '2055-01-31',
      '2055-02-28',
      '2055-03-31',
      '2055-04-30',
      '2055-05-31',
      '2055-06-30',
    ]);
    assert.deepEqual(
      [visits[1].anytime, visits[1].startAt.toISOString(), visits[1].endAt.toISOString()],
      [true, '2055-02-27T18:30:00.000Z', '2055-02-28T18:30:00.000Z'],
      'an anytime visit spans its local day',
    );
    const fresh = await newJob();
    const long = await api('POST', `/jobs/${fresh.id}/recurrence`, {
      ...weekly,
      repeat: { every: 'DAY', interval: 1 },
      ends: { after: 2, unit: 'YEARS' },
    });
    assert.deepEqual(
      [long.status, long.data.message],
      [400, 'This schedule makes more than 366 visits; choose an earlier end'],
    );
    assert.deepEqual(
      (
        await ok('POST', `/jobs/${fresh.id}/recurrence/preview`, {
          ...weekly,
          repeat: { every: 'DAY', interval: 1 },
          ends: { after: 2, unit: 'YEARS' },
        })
      ).tooMany,
      true,
    );
    for (const [body, message] of [
      [{ ...weekly, endTime: null }, 'Give both a start and an end time, or neither for anytime visits'],
      [{ ...weekly, endTime: '08:00' }, 'The end time must be after the start time'],
      [{ ...weekly, ends: { on: '2055-02-01' } }, 'The series cannot end before it starts'],
      [{ ...weekly, ends: { after: 6, unit: 'YEARS' } }, 'A series ends within 5 years of its start'],
      [
        { ...weekly, repeat: { every: 'WEEK', interval: 1, weekdays: [5] }, ends: { on: '2055-03-04' } },
        'This schedule has no visits; check the start date, the days and the end',
      ],
    ])
      assert.deepEqual([(await api('POST', `/jobs/${fresh.id}/recurrence`, body)).data.message], [message]);
    assert.equal(
      (
        await api('POST', `/jobs/${fresh.id}/recurrence`, {
          ...weekly,
          repeat: { every: 'WEEK', interval: 1, weekdays: [1, 1] },
        })
      ).status,
      400,
      'each day once',
    );
    assert.equal(await db.visit.count({ where: { jobId: fresh.id } }), 0, 'a refused series makes no visits');
    assert.equal((await api('POST', `/jobs/${fresh.id}/recurrence/preview`, weekly, cookies.field)).status, 403);
  });

  await t.test(
    'changing the schedule replaces untouched upcoming visits after "I understand", keeping the rest',
    async () => {
      const before = await jobVisits(job.id);
      const byDay = Object.fromEntries(before.map((visit) => [localDay(visit.startAt), visit]));
      await db.visit.update({ where: { id: byDay['2055-03-03'].id }, data: { status: 'CANCELLED' } });
      await db.visit.update({ where: { id: byDay['2055-03-10'].id }, data: { clientConfirmedAt: new Date() } });
      const change = {
        startDate: '2055-03-01',
        startTime: '14:00',
        endTime: '15:00',
        repeat: { every: 'WEEK', interval: 1, weekdays: [5] },
        ends: { on: '2055-03-26' },
        assignedUserIds: [users.crew.id],
        from: '2055-03-08',
      };
      const preview = await ok('POST', `/jobs/${job.id}/recurrence/preview`, change);
      assert.deepEqual(preview, {
        description: 'Weekly on Fridays',
        from: '2055-03-08',
        visits: 3,
        tooMany: false,
        first: '2055-03-12',
        last: '2055-03-26',
        replaces: 5,
        kept: [{ date: '2055-03-10', reasons: ['1 client confirmation'] }],
      });
      const unconfirmed = await api('PUT', `/jobs/${job.id}/recurrence`, change);
      assert.deepEqual(
        [unconfirmed.status, unconfirmed.data.code, unconfirmed.data.replaces],
        [409, 'SERIES_REPLACES_VISITS', 5],
      );
      assert.equal(await db.visit.count({ where: { jobId: job.id } }), 8, 'nothing changes without the confirmation');
      const changed = await ok('PUT', `/jobs/${job.id}/recurrence`, { ...change, confirmReplace: true });
      assert.deepEqual(
        [changed.removed, changed.created, changed.kept.length, changed.rule.changedFrom],
        [5, 3, 1, '2055-03-08'],
      );
      const after = await jobVisits(job.id);
      assert.deepEqual(
        after.map((visit) => [localDay(visit.startAt), visit.status]),
        [
          ['2055-03-01', 'SCHEDULED'],
          ['2055-03-03', 'CANCELLED'],
          ['2055-03-10', 'SCHEDULED'],
          ['2055-03-12', 'SCHEDULED'],
          ['2055-03-19', 'SCHEDULED'],
          ['2055-03-26', 'SCHEDULED'],
        ],
      );
      const friday = after[3];
      assert.deepEqual(
        [
          friday.startAt.toISOString(),
          friday.assignments.map((row) => row.userId),
          friday.lineItems.map((row) => row.name),
        ],
        ['2055-03-12T08:30:00.000Z', [users.crew.id], ['Mowing']],
      );
      assert.equal(after[0].assignments[0].userId, users.field.id, 'visits before the change keep their team');
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'job.recurrence_changed', entityId: job.id },
      });
      assert.deepEqual(
        [
          audit.metadata.before,
          audit.metadata.after,
          audit.metadata.removed,
          audit.metadata.created,
          audit.metadata.kept,
        ],
        ['Weekly on Mondays and Wednesdays', 'Weekly on Fridays', 5, 3, 1],
      );
      assert.equal((await ok('GET', `/jobs/${job.id}`)).recurrence.changedFrom, '2055-03-08');
    },
  );

  await t.test('editing the title, instructions or discount of a recurring job keeps its visits', async () => {
    const recurring = await newJob();
    await ok('POST', `/jobs/${recurring.id}/recurrence`, weekly);
    const before = await jobVisits(recurring.id);
    for (const change of [
      { title: 'Lawn care, front' },
      { description: 'Use the side gate' },
      { discountCents: 100 },
    ]) {
      const edited = await ok('PATCH', `/jobs/${recurring.id}`, change);
      const [[field, value]] = Object.entries(change);
      assert.equal(edited[field], value);
    }
    const after = await jobVisits(recurring.id);
    assert.deepEqual(days(after), days(before));
    assert.ok(after.every((visit) => visit.lineItems.length === 1 && visit.lineItems[0].unitPriceCents === 4000));
  });

  await t.test('a kept date is skipped, a conflict refuses the whole change, and refusals', async () => {
    const wednesdays = {
      startDate: '2055-03-01',
      startTime: '14:00',
      endTime: '15:00',
      repeat: { every: 'WEEK', interval: 1, weekdays: [3] },
      ends: { on: '2055-03-31' },
      assignedUserIds: [users.crew.id],
      from: '2055-03-08',
      confirmReplace: true,
    };
    const other = await newJob();
    await ok('POST', `/jobs/${other.id}/visits`, {
      startAt: '2055-03-17T08:30:00.000Z',
      endAt: '2055-03-17T09:30:00.000Z',
      assignedUserIds: [users.crew.id],
    });
    const clash = await api('PUT', `/jobs/${job.id}/recurrence`, wednesdays);
    assert.equal(clash.status, 409);
    assert.match(clash.data.message, /^2055-03-17: An assigned team member is already scheduled at this time/);
    assert.equal((await jobVisits(job.id)).length, 6, 'a refused change leaves the visits as they were');
    const changed = await ok('PUT', `/jobs/${job.id}/recurrence`, {
      ...wednesdays,
      startTime: '16:00',
      endTime: '17:00',
    });
    assert.deepEqual([changed.removed, changed.created], [3, 3]);
    assert.deepEqual(
      days(await jobVisits(job.id)),
      ['2055-03-01', '2055-03-03', '2055-03-10', '2055-03-17', '2055-03-24', '2055-03-31'],
      'the kept Wednesday stays once and the new series skips it',
    );
    assert.equal(
      (await api('PUT', `/jobs/${job.id}/recurrence`, { ...wednesdays, from: '2026-01-01' })).data.message,
      'A schedule change applies from today or a later date',
    );
    assert.equal((await api('PUT', `/jobs/${job.id}/recurrence`, wednesdays, cookies.field)).status, 403);
    assert.equal((await api('PUT', `/jobs/${job.id}/recurrence`, wednesdays, cookies.outsider)).status, 404);
    assert.equal(
      (await api('PUT', `/jobs/${other.id}/recurrence`, wednesdays)).status,
      409,
      'a one-off job has no series to change',
    );
  });

  await t.test('a month-end plan made with the series follows its last visit; an explicit plan stays', async () => {
    const billed = await newJob();
    const mondays = {
      startDate: '2055-01-04',
      startTime: '07:00',
      endTime: '08:00',
      repeat: { every: 'WEEK', interval: 1, weekdays: [1] },
    };
    await ok('POST', `/jobs/${billed.id}/recurrence`, { ...mondays, ends: { on: '2055-03-29' } });
    const open = async () =>
      (
        await db.invoicingReminder.findMany({
          where: { jobId: billed.id, source: 'CALENDAR', state: 'OPEN' },
          orderBy: { dueDate: 'asc' },
        })
      ).map((row) => row.dueDate);
    assert.deepEqual(await open(), ['2055-01-31', '2055-02-28', '2055-03-31']);
    const longer = await ok('PUT', `/jobs/${billed.id}/recurrence`, {
      ...mondays,
      ends: { on: '2055-05-31' },
      from: '2055-02-01',
      confirmReplace: true,
    });
    assert.deepEqual(longer.invoicing, { endDate: { from: '2055-03-31', to: '2055-05-31' }, canceled: 0, created: 2 });
    assert.deepEqual(await open(), ['2055-01-31', '2055-02-28', '2055-03-31', '2055-04-30', '2055-05-31']);
    const shorter = await ok('PUT', `/jobs/${billed.id}/recurrence`, {
      ...mondays,
      ends: { on: '2055-02-22' },
      from: '2055-02-01',
      confirmReplace: true,
    });
    assert.deepEqual(shorter.invoicing, { endDate: { from: '2055-05-31', to: '2055-02-28' }, canceled: 3, created: 0 });
    assert.deepEqual(await open(), ['2055-01-31', '2055-02-28']);
    assert.equal(
      await db.invoicingReminder.count({
        where: { jobId: billed.id, state: 'CANCELED', resolutionReason: 'SERIES_CHANGED' },
      }),
      3,
    );
    const versionBefore = (await db.jobInvoicingPlan.findUniqueOrThrow({ where: { jobId: billed.id } })).version;
    const again = await ok('PUT', `/jobs/${billed.id}/recurrence`, {
      ...mondays,
      ends: { on: '2055-04-26' },
      from: '2055-02-01',
      confirmReplace: true,
    });
    assert.deepEqual(again.invoicing.created, 2);
    assert.deepEqual(
      await open(),
      ['2055-01-31', '2055-02-28', '2055-03-31', '2055-04-30'],
      'a month cancelled earlier gets a reminder again',
    );
    const plan = await db.jobInvoicingPlan.findUniqueOrThrow({ where: { jobId: billed.id } });
    assert.deepEqual(
      [plan.origin, plan.endDate, plan.version],
      ['DEFAULT', '2055-04-30', versionBefore + 1],
      'the plan moves to a new version so the cancelled month has a fresh reminder',
    );
    await db.jobInvoicingPlan.update({ where: { jobId: billed.id }, data: { origin: 'EXPLICIT' } });
    const explicit = await ok('PUT', `/jobs/${billed.id}/recurrence`, {
      ...mondays,
      ends: { on: '2055-06-28' },
      from: '2055-02-01',
      confirmReplace: true,
    });
    assert.equal(explicit.invoicing, null, 'a plan set under Invoicing stays as chosen');
    assert.equal((await db.jobInvoicingPlan.findUniqueOrThrow({ where: { jobId: billed.id } })).endDate, '2055-04-30');
  });

  await t.test(
    '"As needed": a recurring job with no visits; visits are added when needed and a schedule can follow',
    async () => {
      const asNeeded = await newJob();
      const pattern = { startDate: '2055-06-01', repeat: { every: 'AS_NEEDED' } };
      assert.deepEqual(await ok('POST', `/jobs/${asNeeded.id}/recurrence/preview`, pattern), {
        description: 'As needed',
        visits: 0,
        tooMany: false,
        first: null,
        last: null,
        replaces: 0,
        kept: [],
      });
      const made = await ok('POST', `/jobs/${asNeeded.id}/recurrence`, pattern);
      assert.deepEqual([made.rule.repeat, made.rule.ends, made.visits.length], [{ every: 'AS_NEEDED' }, undefined, 0]);
      assert.equal(
        await db.jobInvoicingPlan.count({ where: { jobId: asNeeded.id, mode: 'MONTH_END' } }),
        0,
        'no month-end plan from visits that do not exist',
      );
      assert.deepEqual(
        [
          (await ok('GET', `/jobs/${asNeeded.id}/recurrence`)).description,
          (await ok('GET', `/jobs/${asNeeded.id}`)).recurrence.repeat,
        ],
        ['As needed', { every: 'AS_NEEDED' }],
      );
      for (const [body, message] of [
        [{ ...pattern, ends: { on: '2055-12-31' } }, 'An as-needed series has no end'],
        [{ ...pattern, repeat: { every: 'DAY', interval: 1 } }, 'Choose when the series ends'],
      ])
        assert.deepEqual(
          [(await api('POST', `/jobs/${(await newJob()).id}/recurrence`, body)).data.message],
          [message],
        );
      await ok('POST', `/jobs/${asNeeded.id}/visits`, {
        startAt: '2055-06-08T03:30:00.000Z',
        endAt: '2055-06-08T04:30:00.000Z',
        assignedUserIds: [],
      });
      const weekly = {
        startDate: '2055-06-01',
        startTime: '09:00',
        endTime: '10:00',
        repeat: { every: 'WEEK', interval: 1, weekdays: [2] },
        ends: { on: '2055-06-29' },
        from: '2055-06-01',
        confirmReplace: true,
      };
      const scheduled = await ok('PUT', `/jobs/${asNeeded.id}/recurrence`, weekly);
      assert.deepEqual(
        [scheduled.removed, scheduled.created],
        [1, 5],
        'the visit added by hand is replaced by the five Tuesdays',
      );
      const back = await ok('PUT', `/jobs/${asNeeded.id}/recurrence`, {
        ...pattern,
        from: '2055-06-15',
        confirmReplace: true,
      });
      assert.deepEqual(
        [back.removed, back.created],
        [3, 0],
        'back to as needed: the upcoming untouched visits go, earlier ones stay',
      );
      assert.deepEqual(days(await jobVisits(asNeeded.id)), ['2055-06-01', '2055-06-08']);
    },
  );

  await t.test('a series in the legacy stored shape changes to the current one', async () => {
    const old = await newJob();
    await ok('POST', `/jobs/${old.id}/recurrence`, {
      startAt: '2055-04-05T03:30:00.000Z',
      endAt: '2055-04-05T04:30:00.000Z',
      frequency: 'WEEKLY',
      occurrences: 4,
      assignedUserIds: [users.field.id],
    });
    const shown = await ok('GET', `/jobs/${old.id}/recurrence`);
    assert.deepEqual(
      [
        shown.description,
        shown.series.startDate,
        shown.series.startTime,
        shown.series.endTime,
        shown.series.ends,
        shown.series.assignedUserIds,
      ],
      ['Weekly on Mondays', '2055-04-05', '09:00', '10:00', { on: '2055-04-26' }, [users.field.id]],
    );
    const changed = await ok('PUT', `/jobs/${old.id}/recurrence`, {
      ...shown.series,
      repeat: { every: 'WEEK', interval: 2, weekdays: [1] },
      ends: { on: '2055-05-31' },
      from: '2055-04-12',
      confirmReplace: true,
    });
    assert.deepEqual(
      [changed.removed, changed.created],
      [3, 4],
      'every two weeks from the series start: 19 April, 3, 17 and 31 May',
    );
    assert.deepEqual(days(await jobVisits(old.id)), [
      '2055-04-05',
      '2055-04-19',
      '2055-05-03',
      '2055-05-17',
      '2055-05-31',
    ]);
    const shownToField = await ok('GET', `/jobs/${old.id}/recurrence`, undefined, cookies.field),
      detail = await ok('GET', `/jobs/${old.id}`, undefined, cookies.field),
      listed = (await ok('GET', '/jobs', undefined, cookies.field)).find((job) => job.id === old.id);
    for (const series of [
      shownToField.series,
      shownToField.rule,
      detail.recurrence,
      JSON.parse(detail.recurringRule),
      JSON.parse(listed.recurringRule),
    ]) {
      assert.deepEqual(series.repeat, { every: 'WEEK', interval: 2, weekdays: [1] });
      assert.equal('assignedUserIds' in series, false, 'field users do not get the team list');
    }
    assert.deepEqual((await ok('GET', `/jobs/${old.id}`)).recurrence.assignedUserIds, [users.field.id]);
  });
});
