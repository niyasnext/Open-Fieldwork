import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

// Reports of a company with more visits than one database query can list by id (32,767).
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Large-company-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const VISITS = 33_000;
let server,
  logs = '',
  cookie,
  field,
  recurring,
  oneOff;
async function ok(path) {
  const response = await fetch(base + path, { headers: { Origin: origin, Cookie: cookie } });
  const text = await response.text();
  assert.equal(response.status, 200, `${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

before(async () => {
  const company = await db.company.create({
    data: { name: `Large company verification ${suffix}`, currency: 'USD', timeZone: 'America/New_York' },
  });
  const companyId = company.id,
    passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const admin = await user('large-admin', 'ADMIN');
  field = await user('large-field', 'FIELD');
  const client = await db.client.create({ data: { companyId, name: `Large client ${suffix}` } });
  const job = (number, title, more, lineItems) =>
    db.job.create({
      data: {
        companyId,
        clientId: client.id,
        number,
        title,
        subtotalCents: 1000,
        taxCents: 0,
        totalCents: 1000,
        ...more,
        lineItems: { create: lineItems.map((line, position) => ({ name: 'Line', position, ...line })) },
      },
    });
  recurring = await job(1, 'Daily round', { recurringRule: 'FREQ=DAILY', billingBasis: 'PER_VISIT' }, [
    { quantity: 1, unitPriceCents: 1000, unitCostCents: 400, totalCents: 1000 },
  ]);
  // Half cents round up, line by line: 0.5 × 25 is 13 and 1.5 × 33 is 50.
  oneOff = await job(2, 'Fence', {}, [
    { quantity: 0.5, unitPriceCents: 1000, unitCostCents: 25, totalCents: 500 },
    { quantity: 1.5, unitPriceCents: 333, unitCostCents: 33, totalCents: 500 },
  ]);
  const prefix = `large-${suffix}-`;
  await db.$executeRaw`
    INSERT INTO "Visit" (id, "companyId", "jobId", "startAt", "endAt", status, "completedAt", "updatedAt")
    SELECT ${prefix} || n, ${companyId}, ${recurring.id}, at, at + interval '1 hour', 'COMPLETED', at, now()
    FROM (SELECT n, timestamp '2024-01-01 12:00' + n * interval '30 minutes' AS at FROM generate_series(1, ${VISITS}::int) n) days`;
  await db.$executeRaw`
    INSERT INTO "VisitAssignment" ("visitId", "userId")
    SELECT id, ${field.id} FROM "Visit" WHERE "companyId" = ${companyId}`;
  await db.$executeRaw`
    INSERT INTO "VisitLineItem" (id, "visitId", name, quantity, "unitPriceCents", "unitCostCents", "totalCents", position)
    SELECT id || '-line', id, 'Round', 0.5, 1000, 25, 500, 0 FROM "Visit" WHERE "companyId" = ${companyId}`;
  const categories = {};
  for (const [code, name] of [
    ['JOB', 'Job'],
    ['VISIT', 'Visit'],
  ])
    categories[code] = await db.timeCategory.upsert({
      where: { companyId_code: { companyId, code } },
      create: { companyId, code, name, builtIn: true },
      update: {},
    });
  const entry = (jobId, visitId, durationSeconds, more = {}) => {
    const category = categories[visitId ? 'VISIT' : 'JOB'];
    return db.timeEntry.create({
      data: {
        companyId,
        userId: field.id,
        jobId,
        visitId,
        categoryId: category.id,
        categoryCode: category.code,
        categoryName: category.name,
        startedAt: new Date('2024-03-01T12:00:00Z'),
        endedAt: new Date(Date.parse('2024-03-01T12:00:00Z') + durationSeconds * 1000),
        durationSeconds,
        durationMinutes: Math.floor(durationSeconds / 60),
        hourlyCostCents: 1800,
        ...more,
      },
    });
  };
  // One second costs half a cent, which rounds up; time that is not payable or deleted costs nothing.
  await entry(oneOff.id, null, 1);
  await entry(oneOff.id, null, 3600);
  await entry(oneOff.id, null, 3600, { payable: false });
  await entry(oneOff.id, null, 3600, { deletedAt: new Date() });
  await entry(recurring.id, `${prefix}1`, 1800);
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  for (const stream of [server.stdout, server.stderr]) stream.on('data', (chunk) => (logs += chunk));
  let ready = false;
  for (let attempt = 0; attempt < 240 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`Large company API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Large company API readiness failed: ${logs}`);
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password }),
  });
  assert.equal(response.status, 201);
  cookie = response.headers.get('set-cookie').split(';')[0];
});
after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await once(server, 'exit');
  }
  await db.$disconnect();
});

test('team productivity for all time counts every visit', async () => {
  const report = await ok('/reports/team-productivity');
  const row = report.rows.find((item) => item.userId === field.id);
  assert.deepEqual([row.visits, row.jobRevenueCents, row.jobSeconds], [VISITS, VISITS * 500, 3600 * 2 + 1 + 1800]);
});

test('the recurring jobs report sums up all visits of a job', async () => {
  const { rows } = await ok('/reports/recurring-jobs');
  assert.deepEqual(
    rows.map((row) => [row.id, row.completedVisits, row.visitsAssignedTo, row.scheduleStartDate]),
    [[recurring.id, VISITS, ['large-field'], '2024-01-01']],
  );
});

test('the business report rounds costs line by line and entry by entry', async () => {
  const { jobs } = await ok('/reports');
  const costs = (job) => {
    const row = jobs.find((item) => item.id === job.id);
    return [row.revenueCents, row.materialCostCents, row.laborCostCents, row.expenseCents, row.profitCents];
  };
  assert.deepEqual(costs(oneOff), [0, 13 + 50, 1 + 1800, 0, -1864]);
  assert.deepEqual(costs(recurring), [0, VISITS * 13, 900, 0, -(VISITS * 13 + 900)]);
});
