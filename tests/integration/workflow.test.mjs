import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
if (!/^\/open_fieldwork_test(_\d+)?$/.test(new URL(process.env.DATABASE_URL).pathname))
  throw new Error('Tests only run against open_fieldwork_test');
const db = new PrismaClient();
const suffix = randomUUID().slice(0, 8);
const password = `Integration-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`;
const origin = 'http://localhost:3100';
let server,
  logs = '',
  adminCookie,
  fieldCookie,
  otherCookie,
  admin,
  field,
  other,
  client,
  property,
  quote,
  job,
  visit,
  invoice;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = await response.text();
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = raw;
  }
  return { status: response.status, data, headers: response.headers };
}
async function ok(method, path, body, cookie = adminCookie) {
  const r = await api(method, path, body, cookie);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
async function login(email) {
  const r = await api('POST', '/auth/login', { email, password }, null);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.match(r.headers.get('set-cookie'), /HttpOnly/i);
  return r.headers.get('set-cookie').split(';')[0];
}
before(async () => {
  const company = await db.company.create({
    data: {
      name: `Integration ${suffix}`,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
    },
  });
  const second = await db.company.create({
    data: { name: `Isolation ${suffix}` },
  });
  const passwordHash = await hashPassword(password);
  admin = await db.user.create({
    data: {
      companyId: company.id,
      name: 'Test Admin',
      email: `admin-${suffix}@example.invalid`,
      passwordHash,
      role: 'ADMIN',
      hourlyCostCents: 3600,
    },
  });
  field = await db.user.create({
    data: {
      companyId: company.id,
      name: 'Test Technician',
      email: `field-${suffix}@example.invalid`,
      passwordHash,
      role: 'FIELD',
      hourlyCostCents: 3600,
    },
  });
  other = await db.user.create({
    data: {
      companyId: second.id,
      name: 'Isolation Admin',
      email: `other-${suffix}@example.invalid`,
      passwordHash,
      role: 'ADMIN',
    },
  });
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  server.stdout.on('data', (chunk) => (logs += chunk.toString()));
  server.stderr.on('data', (chunk) => (logs += chunk.toString()));
  for (let i = 0; i < 240; i++) {
    if (server.exitCode !== null) throw new Error(logs);
    try {
      const response = await fetch(base + '/health');
      if (response.ok) break;
    } catch {}
    await delay(250);
  }
  try {
    assert.equal((await fetch(base + '/health')).status, 200, logs);
  } catch (error) {
    throw new Error(`API did not become ready: ${logs}`, { cause: error });
  }
  adminCookie = await login(admin.email);
  fieldCookie = await login(field.email);
  otherCookie = await login(other.email);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('complete single-company workflow and security boundaries', async (t) => {
  await t.test(
    'the API keeps idle connections longer than the web app, which reuses them for five seconds',
    async () => {
      const response = await fetch(base + '/health');
      await response.text();
      const [, seconds] = /timeout=(\d+)/.exec(response.headers.get('keep-alive'));
      assert.ok(Number(seconds) >= 30, `an idle connection stays open for ${seconds} s`);
    },
  );
  await t.test('authentication, origin checks, validation and mass-assignment protection', async () => {
    assert.equal((await api('GET', '/clients', undefined, null)).status, 401);
    assert.equal(
      (
        await api('POST', '/clients', { name: 'Bad origin' }, adminCookie, {
          Origin: 'https://attacker.invalid',
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await api('POST', '/clients', {
          name: '',
          companyId: other.companyId,
        })
      ).status,
      400,
    );
    assert.equal((await api('POST', '/auth/login', { email: admin.email, password: 'wrong' }, null)).status, 401);
    const me = await ok('GET', '/auth/me');
    assert.equal(me.companyId, admin.companyId);
    assert.equal(me.passwordHash, undefined);
  });
  await t.test('a null character in a body, a search or an address is refused, not a server error', async () => {
    for (const [method, path, body] of [
      ['POST', '/clients', { name: 'Null\0character' }],
      ['GET', '/clients?search=%00', undefined],
      ['GET', '/invoices/%00', undefined],
    ]) {
      const refused = await api(method, path, body);
      assert.equal(refused.status, 400, `${method} ${path}`);
      assert.match(refused.data.message, /null character/);
    }
    assert.equal((await api('GET', '/clients?search=100%2500')).status, 200, 'the text "100%00" is an ordinary search');
  });
  await t.test('create client and property; reject cross-client and cross-company references', async () => {
    client = await ok('POST', '/clients', {
      name: `Workflow Client ${suffix}`,
      email: `customer-${suffix}@example.invalid`,
      phone: '555-0100',
    });
    property = await ok('POST', `/clients/${client.id}/properties`, {
      name: 'Service address',
      address: '100 Example Road',
      city: 'Chennai',
    });
    const wrong = await ok('POST', '/clients', { name: 'Other client' });
    assert.equal(
      (
        await api('POST', '/quotes', {
          clientId: wrong.id,
          propertyId: property.id,
          title: 'Wrong property',
          lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 100 }],
        })
      ).status,
      400,
    );
    assert.equal((await api('GET', `/clients/${client.id}`, undefined, otherCookie)).status, 404);
    assert.equal(
      (await api('POST', '/requests', { clientId: client.id, title: 'Cross company' }, otherCookie)).status,
      404,
    );
    const search = await ok('GET', `/clients?search=${suffix}`);
    assert.ok(search.some((c) => c.id === client.id));
  });
  await t.test('request conversion is idempotent and draft quote can be edited', async () => {
    const request = await ok('POST', '/requests', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Garden refresh',
      description: 'Assessment notes',
    });
    const converted = await Promise.all([
      ok('POST', `/requests/${request.id}/convert`, { target: 'quote' }),
      ok('POST', `/requests/${request.id}/convert`, { target: 'quote' }),
    ]);
    assert.equal(converted[0].id, converted[1].id);
    quote = converted[0];
    assert.equal(
      (
        await api('POST', `/requests/${request.id}/convert`, {
          target: 'job',
        })
      ).status,
      409,
    );
    quote = await ok('PATCH', `/quotes/${quote.id}`, {
      clientId: client.id,
      propertyId: property.id,
      title: 'Garden refresh',
      lineItems: [
        {
          name: 'Maintenance',
          quantity: 1.5,
          unitPriceCents: 1001,
          unitCostCents: 100,
        },
      ],
      discountCents: 102,
      taxBps: 1000,
    });
    assert.equal(quote.subtotalCents, 1502);
    assert.equal(quote.taxCents, 140);
    assert.equal(quote.totalCents, 1540);
    assert.equal((await api('POST', `/quotes/${quote.id}/convert`, {})).status, 409);
  });
  await t.test('quote transitions and conversion preserve prices with one job under concurrent retries', async () => {
    quote = await ok('POST', `/quotes/${quote.id}/transition`, {
      action: 'send',
    });
    assert.equal(quote.status, 'AWAITING_RESPONSE');
    quote = await ok('POST', `/quotes/${quote.id}/transition`, {
      action: 'approve',
    });
    assert.equal(quote.status, 'APPROVED');
    const jobs = await Promise.all([
      ok('POST', `/quotes/${quote.id}/convert`, {}),
      ok('POST', `/quotes/${quote.id}/convert`, {}),
    ]);
    assert.equal(jobs[0].id, jobs[1].id);
    job = jobs[0];
    assert.equal(job.totalCents, 1540);
    assert.equal(job.discountCents, 102);
    assert.equal(
      (
        await api('POST', `/quotes/${quote.id}/transition`, {
          action: 'send',
        })
      ).status,
      409,
    );
  });
  await t.test('assignment conflicts, cross-company assignees and completion ordering', async () => {
    const startAt = new Date(Date.now() + 86400000).toISOString(),
      endAt = new Date(Date.now() + 90000000).toISOString();
    visit = await ok('POST', `/jobs/${job.id}/visits`, {
      startAt,
      endAt,
      assignedUserIds: [field.id],
    });
    assert.equal(
      (
        await api('POST', `/jobs/${job.id}/visits`, {
          startAt,
          endAt,
          assignedUserIds: [field.id],
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await api('POST', `/jobs/${job.id}/visits`, {
          startAt,
          endAt,
          assignedUserIds: [other.id],
        })
      ).status,
      400,
    );
    assert.equal((await api('POST', `/jobs/${job.id}/complete`, {})).status, 409);
    assert.equal(
      (
        await api('POST', `/jobs/${job.id}/visits`, {
          startAt: endAt,
          endAt: startAt,
          assignedUserIds: [],
        })
      ).status,
      400,
    );
  });
  await t.test('field role sees assigned work without prices and cannot access office resources', async () => {
    const visible = await ok('GET', `/jobs/${job.id}`, undefined, fieldCookie);
    assert.deepEqual(
      visible.visits.map((row) => row.assignments.map((assignment) => assignment.userId)),
      [[field.id]],
      'the web app offers Complete for visits assigned to the user',
    );
    assert.equal(visible.totalCents, undefined);
    assert.equal(visible.lineItems, undefined);
    assert.equal(visible.expenses, undefined);
    for (const route of ['/clients', '/quotes', '/invoices', '/reports', '/users', '/settings', '/audit'])
      assert.equal((await api('GET', route, undefined, fieldCookie)).status, 403, route);
    const ownExpenses = await ok('GET', '/expenses', undefined, fieldCookie);
    assert.deepEqual(ownExpenses.items, []);
    assert.equal(
      (await api('PATCH', `/visits/${visit.id}`, { startAt: new Date().toISOString() }, fieldCookie)).status,
      403,
    );
    await ok('PATCH', `/visits/${visit.id}`, { status: 'IN_PROGRESS' }, fieldCookie);
    assert.equal((await api('PATCH', `/visits/${visit.id}`, { status: 'SCHEDULED' }, fieldCookie)).status, 409);
  });
  await t.test('time entries preserve seconds and wage snapshots; reject overlaps and invalid intervals', async () => {
    // One clock reading: two Date.now() calls a millisecond apart made the 61-second entry 60.999 seconds (floored to 60).
    const now = Date.now();
    const endedAt = new Date(now - 3600000).toISOString(),
      startedAt = new Date(now - 3661000).toISOString();
    const entry = await ok(
      'POST',
      '/time-entries',
      {
        jobId: job.id,
        visitId: visit.id,
        startedAt,
        endedAt,
        note: 'On site',
      },
      fieldCookie,
    );
    assert.equal(entry.durationSeconds, 61);
    assert.equal(entry.hourlyCostCents, undefined);
    assert.equal((await api('POST', '/time-entries', { jobId: job.id, startedAt, endedAt }, fieldCookie)).status, 409);
    assert.equal(
      (await api('POST', '/time-entries', { jobId: job.id, startedAt: endedAt, endedAt: startedAt }, fieldCookie))
        .status,
      400,
    );
    await ok('POST', '/expenses', {
      jobId: job.id,
      description: 'Materials',
      amountCents: 200,
      incurredAt: new Date().toISOString(),
    });
  });
  await t.test('checklists and notes are persisted; incomplete required fields warn on completion', async () => {
    const item = await ok('POST', `/jobs/${job.id}/checklist`, {
      label: 'Safety inspection',
      required: true,
    });
    await ok('POST', `/jobs/${job.id}/notes`, { body: 'Work reviewed' }, fieldCookie);
    await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED' }, fieldCookie);
    const completed = await ok('POST', `/jobs/${job.id}/complete`, {});
    assert.equal(completed.status, 'COMPLETED');
    assert.ok(completed.warnings.some((w) => w.id === item.id));
    assert.equal((await api('PATCH', `/visits/${visit.id}`, { status: 'IN_PROGRESS' }, fieldCookie)).status, 409);
  });
  await t.test('invoice creation is idempotent; issued monetary details cannot be edited', async () => {
    invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.equal(invoice.totalCents, 1540);
    assert.equal((await ok('POST', `/jobs/${job.id}/invoice`, {})).id, invoice.id);
    assert.equal(
      (
        await api('POST', `/invoices/${invoice.id}/payments`, {
          amountCents: 100,
          method: 'CASH',
          idempotencyKey: randomUUID(),
        })
      ).status,
      409,
    );
    invoice = await ok('POST', `/invoices/${invoice.id}/issue`, {});
    assert.equal(invoice.status, 'ISSUED');
    assert.equal(
      (
        await api('PATCH', `/invoices/${invoice.id}`, {
          clientId: client.id,
          title: 'Changed',
          lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 10 }],
        })
      ).status,
      409,
    );
  });
  await t.test('partial payments, retry keys and concurrent overpayment protection', async () => {
    const payment = {
      amountCents: 540,
      method: 'CASH',
      reference: 'Manual receipt',
      idempotencyKey: randomUUID(),
    };
    const first = await ok('POST', `/invoices/${invoice.id}/payments`, payment);
    assert.equal(first.invoice.status, 'PARTIALLY_PAID');
    const retry = await ok('POST', `/invoices/${invoice.id}/payments`, payment);
    assert.equal(first.payment.id, retry.payment.id);
    assert.equal(retry.invoice.paidCents, 540);
    assert.equal(
      (
        await api('POST', `/invoices/${invoice.id}/payments`, {
          ...payment,
          amountCents: 541,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await api('POST', `/invoices/${invoice.id}/payments`, {
          ...payment,
          amountCents: 1001,
          idempotencyKey: randomUUID(),
        })
      ).status,
      400,
    );
    const parallel = await Promise.all([
      api('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 700,
        method: 'BANK_TRANSFER',
        idempotencyKey: randomUUID(),
      }),
      api('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 700,
        method: 'BANK_TRANSFER',
        idempotencyKey: randomUUID(),
      }),
    ]);
    assert.equal(parallel.filter((r) => r.status === 201).length, 1);
    assert.equal(parallel.filter((r) => r.status === 400).length, 1);
    const paid = await ok('POST', `/invoices/${invoice.id}/payments`, {
      amountCents: 300,
      method: 'CHECK',
      idempotencyKey: randomUUID(),
    });
    assert.equal(paid.invoice.status, 'PAID');
    assert.equal(paid.invoice.paidCents, 1540);
    assert.equal(
      (
        await api('POST', `/invoices/${invoice.id}/payments`, {
          amountCents: 1,
          method: 'CASH',
          idempotencyKey: randomUUID(),
        })
      ).status,
      409,
    );
  });
  await t.test('request-to-job can acquire line items; draft invoice can be edited', async () => {
    const request = await ok('POST', '/requests', {
      clientId: client.id,
      title: 'Direct work',
    });
    const direct = await ok('POST', `/requests/${request.id}/convert`, {
      target: 'job',
    });
    await ok('PATCH', `/jobs/${direct.id}`, {
      title: 'Direct work',
      lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
      taxBps: 0,
      discountCents: 0,
    });
    const draft = await ok('POST', `/jobs/${direct.id}/invoice`, {});
    const changed = await ok('PATCH', `/invoices/${draft.id}`, {
      clientId: client.id,
      title: 'Updated draft',
      lineItems: [{ name: 'Work', quantity: 2, unitPriceCents: 1000 }],
      taxBps: 0,
      discountCents: 0,
    });
    assert.equal(changed.totalCents, 2000);
  });
  await t.test('reports reconcile payments/costs; audit and outbox reflect business mutations', async () => {
    const report = await ok('GET', '/reports');
    assert.equal(report.totals.receivedCents, 1540);
    assert.equal(report.totals.outstandingCents, 0);
    assert.equal(report.totals.revenueCents, 1400);
    const cost = report.jobs.find((j) => j.id === job.id);
    assert.equal(cost.laborCostCents, 61);
    assert.equal(cost.expenseCents, 200);
    assert.equal(cost.materialCostCents, 150);
    assert.equal(cost.profitCents, 989);
    const audit = await ok('GET', '/audit');
    assert.ok(audit.some((a) => a.action === 'payment.recorded'));
    assert.ok(audit.every((a) => a.companyId === admin.companyId));
    const events = await ok('GET', '/outbox');
    assert.ok(events.some((e) => e.type === 'invoice.send_requested'));
    assert.ok(events.every((e) => e.companyId === admin.companyId));
    assert.equal((await api('PATCH', '/settings', { currency: 'USD' })).status, 409);
  });
  await t.test('OpenAPI exposes real request contracts', async () => {
    const response = await fetch(`http://127.0.0.1:${process.env.PORT}/api/docs-json`);
    assert.equal(response.status, 200);
    const schema = await response.json();
    assert.ok(schema.paths['/api/v1/auth/login'].post.requestBody);
    assert.ok(schema.paths['/api/v1/invoices/{id}/payments'].post.requestBody);
  });
  await t.test('private S3 upload validates metadata and downloads only for authorized users', async () => {
    const body = Buffer.from('%PDF-1.4\nOpen Fieldwork integration attachment\n%%EOF');
    const attachment = await ok('POST', `/jobs/${job.id}/attachments`, {
      fileName: 'integration.pdf',
      contentType: 'application/pdf',
      size: body.length,
    });
    if (process.env.S3_PUBLIC_ENDPOINT)
      assert.equal(new URL(attachment.uploadUrl).origin, new URL(process.env.S3_PUBLIC_ENDPOINT).origin);
    assert.equal((await api('POST', `/attachments/${attachment.id}/complete`, {})).status, 400);
    const upload = await fetch(attachment.uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/pdf' },
      body,
    });
    assert.equal(upload.status, 200, await upload.text());
    await ok('POST', `/attachments/${attachment.id}/complete`, {});
    const listed = await ok('GET', `/jobs/${job.id}/attachments`, undefined, fieldCookie);
    assert.ok(listed.some((a) => a.id === attachment.id));
    assert.equal((await api('GET', `/attachments/${attachment.id}/download`, undefined, otherCookie)).status, 404);
    const download = await ok('GET', `/attachments/${attachment.id}/download`, undefined, fieldCookie);
    const fetched = await fetch(download.url);
    assert.equal(fetched.status, 200);
    assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), body);
    assert.match(fetched.headers.get('content-disposition'), /attachment/);
    const unsigned = new URL(download.url);
    unsigned.search = '';
    assert.equal((await fetch(unsigned)).status, 403);
    assert.equal(
      (
        await api('POST', `/jobs/${job.id}/attachments`, {
          fileName: '../secret',
          contentType: 'application/pdf',
          size: 1,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await api('POST', `/jobs/${job.id}/attachments`, {
          fileName: 'bad.html',
          contentType: 'text/html',
          size: 1,
        })
      ).status,
      400,
    );
  });
  await t.test('staff management preserves an active admin and revokes affected sessions', async () => {
    assert.equal((await api('PATCH', `/users/${admin.id}`, { active: false })).status, 409);
    assert.equal((await api('PATCH', `/users/${admin.id}`, { role: 'FIELD' })).status, 409);
    assert.equal((await api('PATCH', `/users/${other.id}`, { name: 'Not allowed' })).status, 404);
    assert.equal((await api('PATCH', `/users/${admin.id}`, { name: 'Not allowed' }, fieldCookie)).status, 403);
    const additional = await ok('POST', '/users', {
      name: 'Second administrator',
      email: `second-admin-${suffix}@example.invalid`,
      password,
      role: 'ADMIN',
    });
    const additionalCookie = await login(additional.email);
    await ok('PATCH', `/users/${additional.id}`, { role: 'FIELD' });
    assert.equal((await api('GET', '/auth/me', undefined, additionalCookie)).status, 401);
    const freshCookie = await login(additional.email);
    await ok('PATCH', `/users/${additional.id}`, { active: false });
    assert.equal((await api('GET', '/auth/me', undefined, freshCookie)).status, 401);
    await ok('PATCH', `/users/${field.id}`, { hourlyCostCents: 7200 });
    const historical = await db.timeEntry.findFirst({
      where: { companyId: admin.companyId, userId: field.id },
    });
    assert.equal(historical.hourlyCostCents, 3600);
  });
  await t.test('logout revokes server session', async () => {
    await ok('POST', '/auth/logout', {}, otherCookie);
    assert.equal((await api('GET', '/auth/me', undefined, otherCookie)).status, 401);
  });
});

test('assessments, mixed tax and recurring scheduling', async (t) => {
  let assessmentRequest, assessment, recurringJob;
  await t.test('request assessments enforce assignments, schedule conflicts and company ownership', async () => {
    otherCookie = await login(other.email);
    assessmentRequest = await ok('POST', '/requests', {
      clientId: client.id,
      propertyId: property.id,
      title: 'Assessment test',
    });
    const slot = {
      startAt: '2031-01-06T04:30:00.000Z',
      endAt: '2031-01-06T05:30:00.000Z',
      assignedUserIds: [field.id],
    };
    assert.equal((await api('POST', `/requests/${assessmentRequest.id}/assessment`, slot, fieldCookie)).status, 403);
    assert.equal(
      (
        await api('POST', `/requests/${assessmentRequest.id}/assessment`, {
          ...slot,
          assignedUserIds: [other.id],
        })
      ).status,
      400,
    );
    assessment = await ok('POST', `/requests/${assessmentRequest.id}/assessment`, slot);
    assert.equal(assessment.request.status, 'ASSESSMENT');
    assert.equal((await ok('POST', `/requests/${assessmentRequest.id}/assessment`, slot)).id, assessment.id);
    const activeJob = await ok('POST', '/jobs', {
      clientId: client.id,
      title: 'Assessment conflict',
      lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 100 }],
    });
    assert.equal((await api('POST', `/jobs/${activeJob.id}/visits`, slot)).status, 409);
    assert.equal(
      (await api('PATCH', `/assessments/${assessment.id}`, { status: 'COMPLETED' }, otherCookie)).status,
      404,
    );
    assert.equal(
      (await api('PATCH', `/assessments/${assessment.id}`, { endAt: '2031-01-06T06:30:00Z' }, fieldCookie)).status,
      403,
    );
    const visible = await ok(
      'GET',
      '/assessments?from=2031-01-06T09%3A00%3A00%2B05%3A30&to=2031-01-06T11%3A00%3A00%2B05%3A30',
      undefined,
      fieldCookie,
    );
    assert.ok(visible.some((a) => a.id === assessment.id));
    assert.equal(
      (await ok('GET', '/assessments', undefined, otherCookie)).some((a) => a.id === assessment.id),
      false,
    );
  });
  await t.test('assessment completion and request archive preserve terminal-state rules', async () => {
    await ok('PATCH', `/assessments/${assessment.id}`, { status: 'IN_PROGRESS' }, fieldCookie);
    const done = await ok('PATCH', `/assessments/${assessment.id}`, { status: 'COMPLETED' }, fieldCookie);
    assert.equal(done.request.status, 'ASSESSMENT_COMPLETED');
    assert.ok(done.completedAt);
    assert.equal(
      (await ok('PATCH', `/assessments/${assessment.id}`, { status: 'COMPLETED' }, fieldCookie)).id,
      assessment.id,
    );
    assert.equal(
      (
        await api('PATCH', `/assessments/${assessment.id}`, {
          status: 'SCHEDULED',
        })
      ).status,
      409,
    );
    const request = await ok('POST', '/requests', {
      clientId: client.id,
      title: 'Archive scheduled assessment',
    });
    const scheduled = await ok('POST', `/requests/${request.id}/assessment`, {
      startAt: '2031-02-06T04:30:00Z',
      endAt: '2031-02-06T05:30:00Z',
      assignedUserIds: [field.id],
    });
    await ok('PATCH', `/requests/${request.id}`, { action: 'archive' });
    const archived = await ok('GET', `/requests/${request.id}`);
    assert.equal(archived.status, 'ARCHIVED');
    assert.equal(archived.assessment.status, 'CANCELLED');
    assert.equal(
      (
        await api('PATCH', `/assessments/${scheduled.id}`, {
          status: 'SCHEDULED',
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await api('POST', `/requests/${request.id}/convert`, {
          target: 'quote',
        })
      ).status,
      409,
    );
  });
  await t.test('tax exemption and discount allocation survive quote to job to invoice', async () => {
    const draft = await ok('POST', '/quotes', {
      clientId: client.id,
      title: 'Mixed tax',
      lineItems: [
        {
          name: 'Taxable service',
          quantity: 1,
          unitPriceCents: 3000,
          taxable: true,
        },
        {
          name: 'Exempt service',
          quantity: 1,
          unitPriceCents: 1000,
          taxable: false,
        },
      ],
      taxBps: 1000,
      discountCents: 500,
    });
    assert.equal(draft.taxCents, 300);
    assert.equal(draft.totalCents, 3800);
    await ok('POST', `/quotes/${draft.id}/transition`, { action: 'send' });
    await ok('POST', `/quotes/${draft.id}/transition`, { action: 'approve' });
    const converted = await ok('POST', `/quotes/${draft.id}/convert`, {});
    assert.equal(converted.lineItems.find((l) => l.name === 'Exempt service').taxable, false);
    assert.equal(converted.totalCents, 3800);
    const bill = await ok('POST', `/jobs/${converted.id}/invoice`, {});
    assert.equal(bill.lineItems.find((l) => l.name === 'Exempt service').taxable, false);
    assert.equal(bill.taxCents, 300);
    assert.equal(bill.totalCents, 3800);
  });
  await t.test('recurring visits are atomic, idempotent and preserve monthly calendar dates', async () => {
    const newJob = (title) =>
      ok('POST', '/jobs', {
        clientId: client.id,
        title,
        lineItems: [{ name: 'Monthly service', quantity: 1, unitPriceCents: 1000 }],
      });
    recurringJob = await newJob('Recurring schedule');
    const rule = {
      startAt: '2032-01-31T04:30:00.000Z',
      endAt: '2032-01-31T05:30:00.000Z',
      frequency: 'MONTHLY',
      occurrences: 3,
      assignedUserIds: [field.id],
    };
    const results = await Promise.all([
      ok('POST', `/jobs/${recurringJob.id}/recurrence`, rule),
      ok('POST', `/jobs/${recurringJob.id}/recurrence`, rule),
    ]);
    assert.equal(results[0].visits.length, 3);
    assert.deepEqual(
      results[0].visits.map((v) => v.id),
      results[1].visits.map((v) => v.id),
    );
    assert.deepEqual(
      results[0].visits.map((v) => v.startAt),
      ['2032-01-31T04:30:00.000Z', '2032-02-29T04:30:00.000Z', '2032-03-31T04:30:00.000Z'],
    );
    assert.equal(
      (
        await api('POST', `/jobs/${recurringJob.id}/recurrence`, {
          ...rule,
          occurrences: 4,
        })
      ).status,
      409,
    );
    assert.equal((await api('POST', `/jobs/${recurringJob.id}/recurrence`, rule, fieldCookie)).status, 403);
    const conflict = await newJob('Conflicting recurring schedule');
    assert.equal(
      (
        await api('POST', `/jobs/${conflict.id}/recurrence`, {
          ...rule,
          startAt: '2032-01-29T04:30:00.000Z',
          endAt: '2032-01-29T05:30:00.000Z',
        })
      ).status,
      409,
    );
    const rolledBack = await ok('GET', `/jobs/${conflict.id}/recurrence`);
    assert.equal(rolledBack.rule, null);
    assert.equal(rolledBack.visits.length, 0);
  });
});

test('recurring billing reservations, historical prices and reporting', async (t) => {
  let recurring, visits, firstInvoice, secondInvoice, fixed, fixedVisits;
  await t.test('visit prices preserve completed and customized snapshots when job prices change', async () => {
    recurring = await ok('POST', '/jobs', {
      clientId: client.id,
      title: 'Recurring billing verification',
      lineItems: [
        {
          name: 'Recurring service',
          quantity: 1,
          unitPriceCents: 1000,
          unitCostCents: 100,
        },
      ],
      taxBps: 1000,
      discountCents: 100,
    });
    const series = await ok('POST', `/jobs/${recurring.id}/recurrence`, {
      startAt: '2033-01-01T04:30:00Z',
      endAt: '2033-01-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 3,
      assignedUserIds: [field.id],
    });
    visits = series.visits;
    await ok('PATCH', `/jobs/${recurring.id}/billing`, {
      basis: 'PER_VISIT',
    });
    await ok('PATCH', `/visits/${visits[1].id}/pricing`, {
      lineItems: [
        {
          name: 'Custom service',
          quantity: 1,
          unitPriceCents: 2000,
          unitCostCents: 200,
        },
      ],
      taxBps: 1000,
    });
    await ok('PATCH', `/visits/${visits[0].id}`, { status: 'COMPLETED' }, fieldCookie);
    await ok('PATCH', `/jobs/${recurring.id}`, {
      lineItems: [
        {
          name: 'New future price',
          quantity: 1,
          unitPriceCents: 1500,
          unitCostCents: 150,
        },
      ],
      taxBps: 1000,
      discountCents: 100,
    });
    const snapshots = await Promise.all(visits.map((v) => ok('GET', `/visits/${v.id}/pricing`)));
    assert.deepEqual(
      snapshots.map((v) => v.lineItems[0].unitPriceCents),
      [1000, 2000, 1500],
    );
    assert.equal(
      (
        await api('PATCH', `/visits/${visits[0].id}/pricing`, {
          lineItems: [{ name: 'Forbidden rewrite', quantity: 1, unitPriceCents: 999 }],
          taxBps: 0,
        })
      ).status,
      409,
    );
    assert.equal((await api('GET', `/visits/${visits[0].id}/pricing`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/jobs/${recurring.id}/billing`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/jobs/${recurring.id}/billing`, undefined, otherCookie)).status, 404);
    const fieldJob = await ok('GET', `/jobs/${recurring.id}`, undefined, fieldCookie);
    assert.equal(fieldJob.invoices, undefined);
    for (const v of fieldJob.visits) {
      assert.equal(v.lineItems, undefined);
      assert.equal(v.taxBps, undefined);
    }
    await ok('PATCH', `/visits/${visits[1].id}`, { status: 'COMPLETED' }, fieldCookie);
  });
  await t.test('cycle retries return one invoice and racing selections cannot bill a visit twice', async () => {
    const selection = {
      visitIds: [visits[0].id],
      idempotencyKey: randomUUID(),
    };
    const retries = await Promise.all([
      ok('POST', `/jobs/${recurring.id}/billing-invoices`, selection),
      ok('POST', `/jobs/${recurring.id}/billing-invoices`, selection),
    ]);
    firstInvoice = retries[0];
    assert.equal(firstInvoice.id, retries[1].id);
    assert.equal(firstInvoice.totalCents, 990);
    assert.equal(firstInvoice.billingBasis, 'PER_VISIT');
    assert.equal(
      (
        await api('POST', `/jobs/${recurring.id}/billing-invoices`, {
          ...selection,
          visitIds: [visits[1].id],
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await api('POST', `/jobs/${recurring.id}/billing-invoices`, {
          ...selection,
          idempotencyKey: randomUUID(),
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await api('POST', `/jobs/${recurring.id}/billing-invoices`, {
          visitIds: [visits[2].id],
          idempotencyKey: randomUUID(),
        })
      ).status,
      409,
    );
    const racing = await Promise.all([
      api('POST', `/jobs/${recurring.id}/billing-invoices`, {
        visitIds: [visits[1].id],
        idempotencyKey: randomUUID(),
      }),
      api('POST', `/jobs/${recurring.id}/billing-invoices`, {
        visitIds: [visits[1].id],
        idempotencyKey: randomUUID(),
      }),
    ]);
    assert.equal(racing.filter((r) => r.status === 201).length, 1);
    assert.equal(racing.filter((r) => r.status === 409).length, 1);
    secondInvoice = racing.find((r) => r.status === 201).data;
    assert.equal(secondInvoice.totalCents, 2090);
    assert.equal(
      (
        await api('PATCH', `/jobs/${recurring.id}/billing`, {
          basis: 'FIXED_PERIOD',
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await api('PATCH', `/invoices/${firstInvoice.id}`, {
          clientId: client.id,
          title: 'Rewrite cycle',
          lineItems: [{ name: 'Rewrite billed cycle', quantity: 1, unitPriceCents: 1 }],
        })
      ).status,
      409,
    );
    const overview = await ok('GET', `/jobs/${recurring.id}/billing`);
    assert.equal(overview.invoices.length, 2);
    assert.equal(overview.completedUnbilledVisits.length, 0);
  });
  await t.test('multiple recurring invoices reconcile revenue and material costs without duplication', async () => {
    await ok('POST', `/invoices/${firstInvoice.id}/issue`, {});
    await ok('POST', `/invoices/${secondInvoice.id}/issue`, {});
    const detail = await ok('GET', `/jobs/${recurring.id}`);
    assert.equal(detail.invoices.length, 2);
    assert.ok(detail.invoices.some((i) => i.id === detail.invoice.id));
    const report = await ok('GET', '/reports');
    const row = report.jobs.find((j) => j.id === recurring.id);
    assert.equal(row.revenueCents, 2800);
    assert.equal(row.materialCostCents, 300);
    assert.equal(row.profitCents, 2500);
  });
  await t.test('fixed periods reject overlap and account for visits completed after billing', async () => {
    fixed = await ok('POST', '/jobs', {
      clientId: client.id,
      title: 'Fixed recurring contract',
      lineItems: [
        {
          name: 'Monthly contract',
          quantity: 1,
          unitPriceCents: 5000,
          unitCostCents: 50,
        },
      ],
    });
    fixedVisits = (
      await ok('POST', `/jobs/${fixed.id}/recurrence`, {
        startAt: '2034-01-15T04:30:00Z',
        endAt: '2034-01-15T05:30:00Z',
        frequency: 'MONTHLY',
        occurrences: 3,
        assignedUserIds: [field.id],
      })
    ).visits;
    await ok('PATCH', `/jobs/${fixed.id}/billing`, { basis: 'FIXED_PERIOD' });
    const period = {
      periodStart: '2034-01-01T00:00:00Z',
      periodEnd: '2034-02-01T00:00:00Z',
      idempotencyKey: randomUUID(),
    };
    const first = await ok('POST', `/jobs/${fixed.id}/billing-invoices`, period);
    assert.equal(first.totalCents, 5000);
    assert.equal(first.billedVisits.length, 0);
    assert.equal((await ok('POST', `/jobs/${fixed.id}/billing-invoices`, period)).id, first.id);
    assert.equal(
      (
        await api('POST', `/jobs/${fixed.id}/billing-invoices`, {
          ...period,
          periodStart: '2034-01-20T00:00:00Z',
          periodEnd: '2034-02-20T00:00:00Z',
          idempotencyKey: randomUUID(),
        })
      ).status,
      409,
    );
    await ok('PATCH', `/visits/${fixedVisits[0].id}`, { status: 'COMPLETED' }, fieldCookie);
    const overview = await ok('GET', `/jobs/${fixed.id}/billing`);
    assert.equal(overview.completedUnbilledVisits.length, 0);
    const adjacent = await ok('POST', `/jobs/${fixed.id}/billing-invoices`, {
      periodStart: period.periodEnd,
      periodEnd: '2034-03-01T00:00:00Z',
      idempotencyKey: randomUUID(),
    });
    assert.equal(adjacent.totalCents, 5000);
  });
});

test('completed recurring jobs can configure and issue their first billing cycle', async () => {
  const closedJob = await ok('POST', '/jobs', {
    clientId: client.id,
    title: 'Completed before billing setup',
    lineItems: [{ name: 'Final service', quantity: 1, unitPriceCents: 2500 }],
  });
  const series = await ok('POST', `/jobs/${closedJob.id}/recurrence`, {
    startAt: '2035-01-01T04:30:00Z',
    endAt: '2035-01-01T05:30:00Z',
    frequency: 'WEEKLY',
    occurrences: 2,
    assignedUserIds: [field.id],
  });
  for (const scheduled of series.visits) {
    await ok('PATCH', `/visits/${scheduled.id}`, { status: 'COMPLETED' }, fieldCookie);
  }
  assert.equal((await ok('POST', `/jobs/${closedJob.id}/complete`, {})).status, 'COMPLETED');
  await ok('PATCH', `/jobs/${closedJob.id}/billing`, { basis: 'PER_VISIT' });
  const billed = await ok('POST', `/jobs/${closedJob.id}/billing-invoices`, {
    visitIds: series.visits.map((v) => v.id),
    idempotencyKey: randomUUID(),
  });
  assert.equal(billed.totalCents, 5000);
  assert.equal(billed.billedVisits.length, 2);
  assert.equal((await ok('POST', `/invoices/${billed.id}/issue`, {})).status, 'ISSUED');
  assert.equal((await api('PATCH', `/jobs/${closedJob.id}/billing`, { basis: 'FIXED_PERIOD' })).status, 409);
  await ok('PATCH', `/jobs/${closedJob.id}/billing`, { basis: 'PER_VISIT' });
});

test('customer-facing PDF downloads and access boundaries', async (t) => {
  for (const [kind, record] of [
    ['quotes', quote],
    ['invoices', invoice],
  ]) {
    await t.test(`${kind} produce a private downloadable PDF and reject unauthorized access`, async () => {
      const path = `/${kind}/${record.id}/pdf`;
      const response = await fetch(base + path, { headers: { Cookie: adminCookie } });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /^application\/pdf/);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      assert.match(response.headers.get('content-disposition'), /^attachment; filename="(quote|invoice)-\d+\.pdf"$/);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      assert.equal(Number(response.headers.get('content-length')), bytes.length);
      assert.ok(bytes.length > 5000, 'Expected an embedded-font customer document');
      assert.equal((await api('GET', path, undefined, null)).status, 401);
      assert.equal((await api('GET', path, undefined, fieldCookie)).status, 403);
      assert.equal((await api('GET', path, undefined, otherCookie)).status, 404);
      assert.equal((await api('GET', `/${kind}/unknown-record/pdf`)).status, 404);
    });
  }
});

test('client contacts, classification, property history and archival', async (t) => {
  let crmClient, propA, propB, tagA, tagB, source, siteContact, officeCookie;
  await t.test('company labels normalize names and client filters expose accurate pagination', async () => {
    const officeUser = await ok('POST', '/users', {
      name: 'Office colleague',
      email: `office-${suffix}@example.invalid`,
      password,
      role: 'OFFICE',
    });
    officeCookie = await login(officeUser.email);
    tagA = await ok('POST', '/tags', { name: `Priority ${suffix}` }, officeCookie);
    tagB = await ok('POST', '/tags', { name: `Garden ${suffix}` });
    source = await ok('POST', '/lead-sources', {
      name: `Referral ${suffix}`,
    });
    assert.equal(
      (
        await api('POST', '/tags', {
          name: `  PRIORITY ${suffix.toUpperCase()}  `,
        })
      ).status,
      409,
    );
    assert.equal((await api('GET', '/tags', undefined, fieldCookie)).status, 403);
    assert.equal((await api('PATCH', `/tags/${tagA.id}`, { name: 'Foreign edit' }, otherCookie)).status, 404);
    crmClient = await ok('POST', '/clients', {
      name: `Classified ${suffix}`,
      email: `primary-${suffix}@example.invalid`,
      tagIds: [tagA.id, tagB.id],
      leadSourceId: source.id,
    });
    const filtered = await api(
      'GET',
      `/clients?tagIds=${tagA.id},${tagB.id}&tagMode=all&leadSourceId=${source.id}&limit=1`,
    );
    assert.equal(filtered.status, 200);
    assert.equal(filtered.data[0].id, crmClient.id);
    assert.equal(filtered.headers.get('x-total-count'), '1');
    assert.equal((await ok('GET', `/clients?tagIds=${tagA.id}&offset=1&limit=1`)).length, 0);
    await ok('PATCH', `/tags/${tagB.id}`, { active: false });
    assert.ok((await ok('GET', `/clients/${crmClient.id}`)).tags.some((tag) => tag.id === tagB.id && !tag.active));
    assert.equal(
      (
        await api('POST', '/clients', {
          name: 'Cannot assign inactive tag',
          tagIds: [tagB.id],
        })
      ).status,
      400,
    );
  });
  await t.test('billing contacts deduplicate recipients and restrict property associations', async () => {
    propA = await ok('POST', `/clients/${crmClient.id}/properties`, {
      name: 'First site',
      address: 'First test address',
    });
    propB = await ok('POST', `/clients/${crmClient.id}/properties`, {
      name: 'Second site',
      address: 'Second test address',
    });
    await ok('POST', `/clients/${crmClient.id}/contacts`, {
      name: 'Duplicate primary',
      email: `PRIMARY-${suffix.toUpperCase()}@EXAMPLE.INVALID`,
      isBillingContact: true,
    });
    siteContact = await ok('POST', `/clients/${crmClient.id}/contacts`, {
      name: `Site Manager ${suffix}`,
      email: `site-${suffix}@example.invalid`,
      role: 'Property manager',
      isBillingContact: true,
      propertyIds: [propA.id],
    });
    await ok('POST', `/clients/${crmClient.id}/contacts`, {
      name: 'Non-billing observer',
      email: `observer-${suffix}@example.invalid`,
      isBillingContact: false,
    });
    assert.equal(
      (
        await api('POST', `/clients/${crmClient.id}/contacts`, {
          name: 'Wrong client property',
          propertyIds: [property.id],
        })
      ).status,
      400,
    );
    assert.equal(
      (await api('PATCH', `/clients/${crmClient.id}/contacts/${siteContact.id}`, { name: 'Foreign edit' }, otherCookie))
        .status,
      404,
    );
    const first = await ok('GET', `/clients/${crmClient.id}/billing-recipients?propertyId=${propA.id}`);
    assert.equal(first.recipients.length, 2);
    assert.ok(first.recipients.some((r) => r.contactId === siteContact.id));
    const second = await ok('GET', `/clients/${crmClient.id}/billing-recipients?propertyId=${propB.id}`);
    assert.equal(second.recipients.length, 1);
    await ok('PATCH', `/clients/${crmClient.id}/contacts/${siteContact.id}`, {
      active: false,
    });
    assert.equal(
      (await ok('GET', `/clients/${crmClient.id}/billing-recipients?propertyId=${propA.id}`)).recipients.length,
      1,
    );
  });
  await t.test('property editing preserves ownership and exposes only associated work', async () => {
    await ok('PATCH', `/properties/${propA.id}`, {
      address: 'Updated test address',
      accessNotes: 'Internal key instructions',
    });
    assert.equal((await api('PATCH', `/properties/${propA.id}`, { clientId: client.id })).status, 400);
    assert.equal((await api('GET', `/properties/${propA.id}`, undefined, otherCookie)).status, 404);
    assert.equal((await api('GET', `/properties/${propA.id}`, undefined, fieldCookie)).status, 403);
    const request = await ok('POST', '/requests', {
      clientId: crmClient.id,
      propertyId: propA.id,
      title: 'Site-specific request',
    });
    const history = await ok('GET', `/properties/${propA.id}`);
    assert.equal(history.address, 'Updated test address');
    assert.ok(history.requests.some((r) => r.id === request.id));
    assert.equal((await ok('GET', `/properties/${propB.id}`)).requests.length, 0);
    assert.equal((await api('PATCH', `/clients/${crmClient.id}`, { archived: true }, officeCookie)).status, 403);
    const blocked = await api('PATCH', `/clients/${crmClient.id}`, {
      archived: true,
    });
    assert.equal(blocked.status, 409);
    await ok('PATCH', `/requests/${request.id}`, { action: 'archive' });
  });
  await t.test('archive retains history and portal access; new portal work reactivates atomically', async () => {
    const link = await ok('POST', `/clients/${crmClient.id}/portal-access`, {});
    const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
    const archived = await ok('PATCH', `/clients/${crmClient.id}`, {
      archived: true,
    });
    assert.equal(archived.archived, true);
    assert.ok(archived.archivedAt);
    const detail = await ok('GET', `/clients/${crmClient.id}`);
    assert.ok(detail.requests.length);
    assert.ok(detail.contacts.length);
    assert.ok(detail.tags.length);
    assert.equal((await ok('GET', `/clients?search=Classified%20${suffix}`)).length, 0);
    assert.equal((await ok('GET', `/clients?search=Classified%20${suffix}&status=archived`))[0].id, crmClient.id);
    assert.equal(
      (
        await api('GET', '/portal', undefined, null, {
          'x-portal-token': token,
        })
      ).status,
      200,
    );
    const intake = await api(
      'POST',
      '/portal/requests',
      { title: 'New work for archived client', propertyId: propA.id },
      null,
      { 'x-portal-token': token },
    );
    assert.equal(intake.status, 201);
    assert.equal((await ok('GET', `/clients/${crmClient.id}`)).archived, false);
    assert.ok(
      await db.auditLog.findFirst({
        where: {
          companyId: admin.companyId,
          entityId: crmClient.id,
          action: 'client.reactivated',
        },
      }),
    );
  });
  await t.test('concurrent archiving and new work cannot leave an archived client with open work', async () => {
    const fresh = await ok('POST', '/clients', {
      name: 'Concurrent archive fixture',
    });
    const results = await Promise.all([
      api('PATCH', `/clients/${fresh.id}`, { archived: true }),
      api('POST', '/requests', {
        clientId: fresh.id,
        title: 'Concurrent new work',
      }),
    ]);
    assert.equal(results[1].status, 201);
    assert.ok([200, 409].includes(results[0].status));
    assert.equal((await ok('GET', `/clients/${fresh.id}`)).archived, false);
  });
});

test('customer portal and durable local notification delivery', async (t) => {
  let portalToken, portalQuote, changesQuote, foreignClient, foreignProperty, foreignQuote;
  const portalHeaders = () => ({ 'x-portal-token': portalToken });
  const portalCall = (method, path, body, headers = {}) =>
    api(method, path, body, null, { ...portalHeaders(), ...headers });
  const portalOk = async (method, path, body) => {
    const r = await portalCall(method, path, body);
    assert.ok(r.status >= 200 && r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
    return r.data;
  };
  const newQuote = async (clientId, title, propertyId) =>
    ok('POST', '/quotes', {
      clientId,
      ...(propertyId ? { propertyId } : {}),
      title,
      description: 'INTERNAL PORTAL TEST DESCRIPTION',
      lineItems: [
        {
          name: 'Customer-visible service',
          quantity: 1,
          unitPriceCents: 10000,
          unitCostCents: 4321,
        },
      ],
    });
  await t.test('staff issues hashed expiring portal credentials and field staff cannot issue links', async () => {
    assert.equal((await api('POST', `/clients/${client.id}/portal-access`, {}, fieldCookie)).status, 403);
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const url = new URL(link.url);
    assert.equal(url.pathname, '/portal');
    assert.equal(url.search, '');
    portalToken = new URLSearchParams(url.hash.slice(1)).get('token');
    assert.equal(portalToken.length, 43);
    const stored = await db.portalAccess.findFirst({
      where: {
        companyId: admin.companyId,
        clientId: client.id,
        revokedAt: null,
      },
    });
    assert.ok(stored);
    assert.notEqual(stored.tokenHash, portalToken);
    assert.equal(stored.tokenHash.length, 64);
    assert.ok(new Date(link.expiresAt) > new Date());
    assert.equal((await api('GET', '/portal', undefined, null)).status, 401);
  });
  await t.test('portal projection hides internal data and all other customer records', async () => {
    portalQuote = await newQuote(client.id, 'INTERNAL TITLE MUST STAY PRIVATE', property.id);
    await ok('POST', `/quotes/${portalQuote.id}/transition`, {
      action: 'send',
    });
    const draft = await newQuote(client.id, 'Draft hidden from customer');
    foreignClient = await ok('POST', '/clients', {
      name: `Portal isolation ${suffix}`,
      email: `portal-other-${suffix}@example.invalid`,
    });
    foreignProperty = await ok('POST', `/clients/${foreignClient.id}/properties`, {
      name: 'Private other address',
      address: 'Other customer address',
    });
    foreignQuote = await newQuote(foreignClient.id, 'Other customer quote', foreignProperty.id);
    await ok('POST', `/quotes/${foreignQuote.id}/transition`, {
      action: 'send',
    });
    const overviewResponse = await portalCall('GET', '/portal');
    assert.equal(overviewResponse.status, 200);
    assert.equal(overviewResponse.headers.get('cache-control'), 'no-store');
    const overview = overviewResponse.data;
    assert.equal(overview.client.id, client.id);
    assert.equal(overview.client.notes, undefined);
    assert.ok(overview.quotes.some((q) => q.id === portalQuote.id));
    assert.ok(!overview.quotes.some((q) => [draft.id, foreignQuote.id].includes(q.id)));
    assert.ok(!overview.properties.some((p) => p.id === foreignProperty.id));
    for (const q of overview.quotes) {
      assert.equal(q.title, undefined);
      assert.equal(q.description, undefined);
      for (const l of q.lineItems) assert.equal(l.unitCostCents, undefined);
    }
    for (const i of overview.invoices) {
      for (const l of i.lineItems) assert.equal(l.unitCostCents, undefined);
      for (const p of i.payments) {
        assert.equal(p.idempotencyKey, undefined);
        assert.equal(p.reference, undefined);
      }
    }
    for (const v of overview.visits) {
      assert.equal(v.assignments, undefined);
      assert.equal(v.job.title, undefined);
      assert.equal(v.job.description, undefined);
    }
    for (const p of overview.properties) assert.equal(p.accessNotes, undefined);
    assert.ok(!JSON.stringify(overview).includes('INTERNAL PORTAL TEST DESCRIPTION'));
    assert.ok(!JSON.stringify(overview).includes('INTERNAL TITLE MUST STAY PRIVATE'));
  });
  await t.test('portal quote actions enforce ownership and capture typed acceptance snapshot', async () => {
    const expectedSentAt = (await ok('GET', `/quotes/${portalQuote.id}`)).sentAt;
    assert.equal(
      (await portalCall('POST', `/portal/quotes/${foreignQuote.id}/approve`, { name: 'Customer', expectedSentAt }))
        .status,
      404,
    );
    assert.equal(
      (
        await portalCall('POST', `/portal/quotes/${foreignQuote.id}/request-changes`, {
          message: 'Change it',
          expectedSentAt,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await portalCall(
          'POST',
          `/portal/quotes/${portalQuote.id}/approve`,
          { name: 'Customer', expectedSentAt },
          { Origin: 'https://attacker.invalid' },
        )
      ).status,
      403,
    );
    assert.equal(
      (
        await portalCall('POST', `/portal/quotes/${portalQuote.id}/approve`, {
          name: ' ',
          expectedSentAt,
        })
      ).status,
      400,
    );
    const approved = await portalOk('POST', `/portal/quotes/${portalQuote.id}/approve`, {
      name: 'Portal Customer',
      expectedSentAt,
    });
    assert.equal(approved.status, 'APPROVED');
    assert.ok(approved.approvedAt);
    assert.equal(
      (
        await portalCall('POST', `/portal/quotes/${portalQuote.id}/approve`, {
          name: 'Portal Customer',
          expectedSentAt,
        })
      ).status,
      409,
    );
    const audit = await db.auditLog.findFirst({
      where: {
        companyId: admin.companyId,
        entityId: portalQuote.id,
        action: 'quote.portal_approved',
      },
    });
    assert.equal(audit.metadata.typedName, 'Portal Customer');
    assert.equal(audit.metadata.method, 'TYPED_NAME_ACKNOWLEDGEMENT');
    assert.equal(audit.metadata.quoteSnapshot.totalCents, 10000);
    assert.ok(!JSON.stringify(audit).includes(portalToken));
    changesQuote = await newQuote(client.id, 'Change request example');
    await ok('POST', `/quotes/${changesQuote.id}/transition`, {
      action: 'send',
    });
    assert.equal(
      (
        await portalOk('POST', `/portal/quotes/${changesQuote.id}/request-changes`, {
          message: 'Please change the proposed date',
          expectedSentAt: (await ok('GET', `/quotes/${changesQuote.id}`)).sentAt,
        })
      ).status,
      'CHANGES_REQUESTED',
    );
  });
  await t.test('portal intake rejects foreign properties and client reassignment', async () => {
    assert.equal(
      (
        await portalCall('POST', '/portal/requests', {
          title: 'Invalid property',
          propertyId: foreignProperty.id,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await portalCall('POST', '/portal/requests', {
          title: 'Injected customer',
          clientId: foreignClient.id,
        })
      ).status,
      400,
    );
    const request = await portalOk('POST', '/portal/requests', {
      title: 'Service requested through portal',
      description: 'Please arrange a visit',
      propertyId: property.id,
    });
    const stored = await db.serviceRequest.findUnique({
      where: { id: request.id },
    });
    assert.equal(stored.companyId, admin.companyId);
    assert.equal(stored.clientId, client.id);
    assert.equal(stored.fromPortal, true);
    const overview = await portalOk('GET', '/portal');
    assert.ok(overview.requests.some((r) => r.id === request.id));
    assert.ok(!overview.requests.some((r) => r.title === 'Garden refresh'));
  });
  await t.test('portal PDFs of visible quotes and invoices, and receipts of their payments', async () => {
    const download = (path, headers = portalHeaders()) => fetch(base + path, { headers });
    const expectPdf = async (path, name) => {
      const response = await download(path);
      assert.equal(response.status, 200, `${path}: ${response.status}`);
      assert.match(response.headers.get('content-type'), /^application\/pdf/);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.match(response.headers.get('content-disposition'), name);
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(0, 5).toString(), '%PDF-');
      assert.ok(bytes.length > 3000, 'a PDF with embedded fonts');
    };
    const overview = await portalOk('GET', '/portal');
    const visibleQuote = overview.quotes[0];
    const paidInvoice = overview.invoices.find((row) => row.payments?.length);
    assert.ok(visibleQuote && paidInvoice, 'the portal shows a quote and a paid invoice');
    await expectPdf(`/portal/quotes/${visibleQuote.id}/pdf`, /^attachment; filename="quote-\d+\.pdf"$/);
    await expectPdf(`/portal/invoices/${paidInvoice.id}/pdf`, /^attachment; filename="invoice-\d+\.pdf"$/);
    const payment = paidInvoice.payments[0];
    await expectPdf(
      `/portal/payments/${payment.id}/receipt`,
      new RegExp(`^attachment; filename="receipt-invoice-${paidInvoice.number}\\.pdf"$`),
    );
    // Only what the client sees: not a draft, not another client's work, not without the link.
    const draft = await newQuote(client.id, 'Draft not in portal');
    const foreignInvoice = await db.invoice.findFirst({
      where: { clientId: { not: client.id }, status: { in: ['ISSUED', 'PAID', 'PARTIALLY_PAID'] } },
      select: { id: true },
    });
    const foreignPayment = await db.payment.findFirst({
      where: { invoice: { clientId: { not: client.id } } },
      select: { id: true },
    });
    const statuses = await Promise.all(
      [
        `/portal/quotes/${draft.id}/pdf`,
        `/portal/quotes/${foreignQuote.id}/pdf`,
        ...(foreignInvoice ? [`/portal/invoices/${foreignInvoice.id}/pdf`] : []),
        ...(foreignPayment ? [`/portal/payments/${foreignPayment.id}/receipt`] : []),
        '/portal/payments/missing-payment/receipt',
      ].map(async (path) => (await download(path)).status),
    );
    assert.ok(
      statuses.every((status) => status === 404),
      `hidden or foreign: ${statuses}`,
    );
    assert.deepEqual(
      await Promise.all(
        [
          download(`/portal/invoices/${paidInvoice.id}/pdf`, {}),
          download(`/portal/invoices/${paidInvoice.id}/pdf`, { 'x-portal-token': 'not-a-real-token' }),
        ].map(async (request) => (await request).status),
      ),
      [401, 401],
    );
    // Staff download the same receipt; field users and another company cannot.
    const staff = await fetch(`${base}/payments/${payment.id}/receipt`, { headers: { Cookie: adminCookie } });
    assert.deepEqual([staff.status, staff.headers.get('cache-control')], [200, 'private, no-store']);
    assert.deepEqual(
      await Promise.all(
        [fieldCookie, otherCookie, null].map(
          async (cookie) => (await api('GET', `/payments/${payment.id}/receipt`, undefined, cookie)).status,
        ),
      ),
      [403, 404, 401],
    );
  });
  await t.test('portal link rotation revocation and expiry are enforced against PostgreSQL', async () => {
    const oldToken = portalToken;
    const newLink = await ok('POST', `/clients/${client.id}/portal-access`, {});
    portalToken = new URLSearchParams(new URL(newLink.url).hash.slice(1)).get('token');
    assert.equal(
      (
        await api('GET', '/portal', undefined, null, {
          'x-portal-token': oldToken,
        })
      ).status,
      401,
    );
    assert.equal((await portalCall('GET', '/portal')).status, 200);
    await ok('POST', `/clients/${client.id}/portal-access/revoke`, {});
    assert.equal((await portalCall('GET', '/portal')).status, 401);
    const expiring = await ok('POST', `/clients/${client.id}/portal-access`, {});
    portalToken = new URLSearchParams(new URL(expiring.url).hash.slice(1)).get('token');
    await db.portalAccess.updateMany({
      where: {
        companyId: admin.companyId,
        clientId: client.id,
        revokedAt: null,
      },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    assert.equal((await portalCall('GET', '/portal')).status, 401);
    assert.equal(
      (
        await portalCall('POST', '/portal/requests', {
          title: 'Expired token submission',
        })
      ).status,
      401,
    );
  });
  await t.test('SMTP captures only eligible billing recipients under concurrent database leases', async () => {
    const billingEmail = `billing-${suffix}@example.invalid`;
    const unrelatedProperty = await ok('POST', `/clients/${client.id}/properties`, {
      name: 'Excluded billing property',
      address: 'Synthetic other service address',
    });
    await ok('POST', `/clients/${client.id}/contacts`, {
      name: 'Matching billing contact',
      email: billingEmail,
      isBillingContact: true,
      propertyIds: [property.id],
    });
    await ok('POST', `/clients/${client.id}/contacts`, {
      name: 'Duplicate primary address',
      email: client.email.toUpperCase(),
      isBillingContact: true,
    });
    await ok('POST', `/clients/${client.id}/contacts`, {
      name: 'Different service property',
      email: `excluded-property-${suffix}@example.invalid`,
      isBillingContact: true,
      propertyIds: [unrelatedProperty.id],
    });
    await ok('POST', `/clients/${client.id}/contacts`, {
      name: 'Non-billing observer',
      email: `excluded-observer-${suffix}@example.invalid`,
      isBillingContact: false,
    });
    const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
    const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
    const adapter = new LocalMailAdapter();
    assert.equal(adapter.config.enabled, true, 'Integration test needs MAIL_MODE=local');
    const first = new CommunicationsService(db, adapter),
      second = new CommunicationsService(db, adapter);
    const event = await db.outboxEvent.create({
      data: {
        companyId: admin.companyId,
        type: 'quote.send_requested',
        payload: { quoteId: portalQuote.id },
      },
    });
    // Separate worker instances race with each other and the HTTP application's worker.
    // Polling drives at most two one-event claims at a time; no server is launched here.
    let saved;
    for (let count = 0; count < 40; count++) {
      await Promise.all([first.runOnce(), second.runOnce()]);
      saved = await db.outboxEvent.findUnique({ where: { id: event.id } });
      if (saved.status === 'DELIVERED_LOCAL') break;
      await delay(250);
    }
    assert.equal(saved.status, 'DELIVERED_LOCAL', JSON.stringify(saved));
    assert.equal(saved.attempts, 1);
    assert.equal(saved.leaseToken, null);
    assert.equal(saved.leaseUntil, null);
    assert.ok(saved.processedAt);
    const mailResponse = await fetch('http://127.0.0.1:58025/api/v1/messages?limit=500');
    assert.equal(mailResponse.status, 200);
    const mailbox = await mailResponse.json();
    const captured = mailbox.messages.filter((m) => m.MessageID === `outbox-${event.id}@open-fieldwork.invalid`);
    assert.equal(captured.length, 1, 'Expected exactly one local Mailpit message for concurrent claims');
    assert.match(captured[0].Subject, /Local sandbox/);
    assert.deepEqual(
      captured[0].To.map((recipient) => recipient.Address.toLowerCase()).sort(),
      [client.email.toLowerCase(), billingEmail].sort(),
    );
    const communications = await ok('GET', '/communications');
    assert.equal(communications.adapter.mode, 'LOCAL_MAILPIT');
    assert.equal(communications.retryPolicy.deliveryGuarantee, 'AT_LEAST_ONCE_LOCAL');
    assert.ok(communications.items.some((e) => e.id === event.id && e.status === 'DELIVERED_LOCAL'));
    assert.equal((await api('GET', '/communications', undefined, fieldCookie)).status, 403);
  });
  await t.test('expired database leases recover and exhausted claims remain failed', async () => {
    const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
    const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
    const worker = new CommunicationsService(db, new LocalMailAdapter());
    const recoverable = await db.outboxEvent.create({
      data: {
        companyId: admin.companyId,
        type: 'quote.send_requested',
        payload: { quoteId: portalQuote.id },
        status: 'PROCESSING',
        attempts: 1,
        leaseToken: 'abandoned-worker',
        leaseUntil: new Date(Date.now() - 1000),
      },
    });
    const exhausted = await db.outboxEvent.create({
      data: {
        companyId: admin.companyId,
        type: 'quote.send_requested',
        payload: { quoteId: portalQuote.id },
        status: 'PROCESSING',
        attempts: 5,
        leaseToken: 'abandoned-final-attempt',
        leaseUntil: new Date(Date.now() - 1000),
      },
    });
    let recovered;
    for (let count = 0; count < 40; count++) {
      await worker.runOnce();
      recovered = await db.outboxEvent.findUnique({
        where: { id: recoverable.id },
      });
      if (recovered.status === 'DELIVERED_LOCAL') break;
      await delay(250);
    }
    assert.equal(recovered.status, 'DELIVERED_LOCAL');
    assert.equal(recovered.attempts, 2);
    assert.equal(recovered.leaseToken, null);
    const failed = await db.outboxEvent.findUnique({
      where: { id: exhausted.id },
    });
    assert.equal(failed.status, 'FAILED');
    assert.equal(failed.attempts, 5);
    assert.equal(failed.processedAt, null);
    assert.equal(failed.lastError, 'LEASE_EXPIRED_AFTER_MAX_ATTEMPTS');
  });
});
test('the second of two people editing the same record is told, and undoes nothing', async () => {
  const person = await ok('POST', '/clients', { name: 'Two editors' });
  const address = { name: 'Home', address: '1 Synthetic Road' };
  const lineItems = [{ name: 'Hedge trimming', quantity: 1, unitPriceCents: 5000 }];
  const document = { clientId: person.id, title: 'First title', lineItems };
  for (const [path, created, first, second] of [
    ['clients', person, { phone: '555-0101' }, { notes: 'Gate is on the left' }],
    ['properties', await ok('POST', `/clients/${person.id}/properties`, address), { city: 'Pune' }, { name: 'House' }],
    [
      'requests',
      await ok('POST', '/requests', { clientId: person.id, title: 'First title' }),
      { description: 'Two hedges' },
      { title: 'Second title' },
    ],
    ['quotes', await ok('POST', '/quotes', document), { ...document, title: 'Changed' }, document],
    ['jobs', await ok('POST', '/jobs', document), { title: 'Changed' }, { description: 'Bring a ladder' }],
    ['invoices', await ok('POST', '/invoices', document), { ...document, title: 'Changed' }, document],
  ]) {
    const route = `/${path}/${created.id}`;
    const opened = (await ok('GET', route)).updatedAt;
    assert.ok(opened, `${path} show when they last changed`);
    await ok('PATCH', route, { ...first, expectedUpdatedAt: opened });
    const saved = await ok('GET', route);
    const late = await api('PATCH', route, { ...second, expectedUpdatedAt: opened });
    assert.deepEqual([late.status, late.data.code], [409, 'STALE_RECORD'], path);
    assert.match(late.data.message, /changed after you opened it/);
    assert.equal((await ok('GET', route)).updatedAt, saved.updatedAt, `${path} keep the first change`);
    await ok('PATCH', route, { ...second, expectedUpdatedAt: saved.updatedAt });
  }
});
