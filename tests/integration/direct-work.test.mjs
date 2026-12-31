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
const password = `Direct-work-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  users,
  client,
  other,
  property;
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
const lines = [
  { name: 'Lawn renovation', quantity: 2, unitPriceCents: 4500 },
  { name: 'Seed mix', quantity: 1, unitPriceCents: 1000 },
];
const invoiceBody = (extra = {}) => ({
  clientId: client.id,
  title: `Standalone ${randomUUID().slice(0, 6)}`,
  lineItems: lines,
  ...extra,
});
const statusOf = async (id) => (await db.invoice.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
const pay = (id, amountCents) =>
  api('POST', `/invoices/${id}/payments`, { amountCents, method: 'CASH', idempotencyKey: randomUUID() });
/** A fresh standalone invoice (total 10,000) in the given state, reached only through the API. */
async function reach(state) {
  const invoice = await ok('POST', '/invoices', invoiceBody());
  if (state === 'VOID') await ok('POST', `/invoices/${invoice.id}/void`, { reason: 'CREATED_IN_ERROR' });
  if (['ISSUED', 'PARTIALLY_PAID', 'PAID', 'BAD_DEBT'].includes(state))
    await ok('POST', `/invoices/${invoice.id}/issue`, {});
  // The response is reported so a refusal can be diagnosed (a one-off 400 after a long stall).
  if (state === 'PARTIALLY_PAID') {
    const paid = await pay(invoice.id, 4000);
    assert.equal(paid.status, 201, JSON.stringify(paid.data));
  }
  if (state === 'PAID') {
    const paid = await pay(invoice.id, 10000);
    assert.equal(paid.status, 201, JSON.stringify(paid.data));
  }
  if (state === 'BAD_DEBT') await ok('POST', `/invoices/${invoice.id}/bad-debt`, {});
  assert.equal(await statusOf(invoice.id), state);
  return invoice;
}

before(async () => {
  company = await db.company.create({
    data: { name: `Direct work verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field] = await Promise.all([
    user('dw-admin', 'ADMIN'),
    user('dw-office', 'OFFICE'),
    user('dw-field', 'FIELD'),
  ]);
  users = { admin, office, field };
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
    if (server.exitCode !== null) throw new Error(`Direct work API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Direct work API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie] = await Promise.all([admin, office, field].map(login));
  client = await ok('POST', '/clients', {
    name: `Direct work client ${suffix}`,
    email: `dw-${suffix}@example.invalid`,
  });
  other = await ok('POST', '/clients', {
    name: `Direct work other ${suffix}`,
    email: `dw-other-${suffix}@example.invalid`,
  });
  property = await ok('POST', `/clients/${client.id}/properties`, { name: 'Front lawn', address: '9 Synthetic Green' });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  // Unsent document events would otherwise queue ahead of later suites' outbox workers (as in quote-versions).
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

test('direct jobs, standalone invoices and the invoice state matrix', async (t) => {
  await t.test(
    'a job created directly keeps its client, property, items and totals and bills its own invoice',
    async () => {
      assert.equal(
        (await api('POST', '/jobs', { clientId: client.id, title: 'Field attempt', lineItems: lines }, fieldCookie))
          .status,
        403,
      );
      const job = await ok(
        'POST',
        '/jobs',
        {
          clientId: client.id,
          propertyId: property.id,
          title: 'Direct lawn job',
          description: 'No quote or request',
          taxBps: 1000,
          lineItems: lines,
        },
        officeCookie,
      );
      assert.deepEqual(
        [job.clientId, job.propertyId, job.quoteId, job.status, job.subtotalCents, job.taxCents, job.totalCents],
        [client.id, property.id, null, 'ACTIVE', 10000, 1000, 11000],
      );
      assert.deepEqual(
        job.lineItems.map((row) => [row.name, Number(row.quantity), row.unitPriceCents, row.totalCents]),
        [
          ['Lawn renovation', 2, 4500, 9000],
          ['Seed mix', 1, 1000, 1000],
        ],
      );
      const detail = await ok('GET', `/jobs/${job.id}`);
      assert.deepEqual(
        [detail.quote, detail.invoice],
        [null, null],
        'a direct job has no source quote and no invoice yet',
      );
      assert.equal(
        await db.auditLog.count({ where: { companyId: company.id, action: 'job.created', entityId: job.id } }),
        1,
      );
      await ok('POST', `/jobs/${job.id}/complete`, {});
      const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
      assert.deepEqual(
        [
          invoice.jobId,
          invoice.clientId,
          invoice.propertyId,
          invoice.status,
          invoice.subtotalCents,
          invoice.taxCents,
          invoice.totalCents,
        ],
        [job.id, client.id, property.id, 'DRAFT', 10000, 1000, 11000],
      );
      assert.deepEqual(
        invoice.lineItems.map((row) => [row.name, row.totalCents]),
        [
          ['Lawn renovation', 9000],
          ['Seed mix', 1000],
        ],
      );
      assert.equal(
        (await ok('POST', `/jobs/${job.id}/invoice`, {})).id,
        invoice.id,
        'invoicing the job again returns the same draft',
      );
      assert.equal((await ok('GET', `/jobs/${job.id}`)).invoice.id, invoice.id);
      const moved = await api('PATCH', `/invoices/${invoice.id}`, {
        clientId: other.id,
        title: invoice.title,
        taxBps: 1000,
        lineItems: lines,
      });
      assert.equal(moved.status, 409, 'a job invoice keeps its client');
      assert.match(moved.data.message, /must retain its client and property/);
    },
  );

  await t.test('a standalone invoice has no source work and can change client while it is a draft', async () => {
    assert.equal((await api('POST', '/invoices', invoiceBody(), fieldCookie)).status, 403);
    const invoice = await ok(
      'POST',
      '/invoices',
      invoiceBody({ propertyId: property.id, dueAt: '2026-11-15T00:00:00.000Z' }),
      officeCookie,
    );
    assert.deepEqual(
      [invoice.jobId, invoice.status, invoice.totalCents, invoice.paidCents, invoice.issuedAt],
      [null, 'DRAFT', 10000, 0, null],
    );
    const detail = await ok('GET', `/invoices/${invoice.id}`);
    assert.deepEqual([detail.job, detail.sourceJobs ?? [], detail.billedVisits], [null, [], []]);
    assert.equal(await db.invoiceJob.count({ where: { invoiceId: invoice.id } }), 0);
    const moved = await ok('PATCH', `/invoices/${invoice.id}`, {
      clientId: other.id,
      title: 'Moved to another client',
      lineItems: lines,
    });
    assert.deepEqual([moved.clientId, moved.propertyId, moved.title], [other.id, null, 'Moved to another client']);
    const issued = await ok('POST', `/invoices/${invoice.id}/issue`, {});
    assert.deepEqual([issued.status, Boolean(issued.issuedAt)], ['ISSUED', true]);
    assert.equal(
      (await api('PATCH', `/invoices/${invoice.id}`, { clientId: other.id, title: 'Late edit', lineItems: lines }))
        .status,
      409,
    );
    const zero = await ok(
      'POST',
      '/invoices',
      invoiceBody({ lineItems: [{ name: 'Goodwill visit', quantity: 1, unitPriceCents: 0 }] }),
    );
    assert.equal(
      (await ok('POST', `/invoices/${zero.id}/issue`, {})).status,
      'PAID',
      'a zero-total invoice is settled when sent',
    );
    const huge = await api(
      'POST',
      '/invoices',
      invoiceBody({ discountBps: 10000, lineItems: [{ name: 'Typo', quantity: 1000, unitPriceCents: 100000000 }] }),
    );
    assert.deepEqual([huge.status, huge.data.message], [400, 'Line item total exceeds supported amount']);
  });

  await t.test('every invoice state accepts only its documented actions', async () => {
    // Expected [HTTP status, resulting state]; "same" keeps the starting state (idempotent repeats return the invoice).
    const expected = {
      DRAFT: {
        issue: [201, 'ISSUED'],
        markSent: [201, 'ISSUED'],
        pay: [409],
        badDebt: [409],
        reopen: [409],
        void: [201, 'VOID'],
        edit: [200, 'DRAFT'],
      },
      ISSUED: {
        issue: [201, 'same'],
        markSent: [201, 'same'],
        pay: [201, 'PARTIALLY_PAID'],
        badDebt: [201, 'BAD_DEBT'],
        reopen: [201, 'same'],
        void: [201, 'VOID'],
        edit: [409],
      },
      PARTIALLY_PAID: {
        issue: [201, 'same'],
        markSent: [201, 'same'],
        pay: [201, 'PARTIALLY_PAID'],
        badDebt: [201, 'BAD_DEBT'],
        reopen: [201, 'same'],
        void: [409],
        edit: [409],
      },
      PAID: {
        issue: [201, 'same'],
        markSent: [201, 'same'],
        pay: [409],
        badDebt: [409],
        reopen: [409],
        void: [409],
        edit: [409],
      },
      BAD_DEBT: {
        issue: [201, 'same'],
        markSent: [201, 'same'],
        pay: [409],
        badDebt: [201, 'same'],
        reopen: [201, 'ISSUED'],
        void: [409],
        edit: [409],
      },
      VOID: {
        issue: [409],
        markSent: [409],
        pay: [409],
        badDebt: [409],
        reopen: [409],
        void: [201, 'same'],
        edit: [409],
      },
    };
    let checked = 0;
    for (const [state, actions] of Object.entries(expected))
      for (const [action, [code, after = 'same']] of Object.entries(actions)) {
        const invoice = await reach(state);
        const result =
          action === 'pay'
            ? await pay(invoice.id, 1000)
            : action === 'edit'
              ? await api('PATCH', `/invoices/${invoice.id}`, {
                  clientId: client.id,
                  title: 'Edited',
                  lineItems: lines,
                })
              : await api(
                  'POST',
                  `/invoices/${invoice.id}/${{ issue: 'issue', markSent: 'mark-sent', badDebt: 'bad-debt', reopen: 'reopen', void: 'void' }[action]}`,
                  action === 'void' ? { reason: 'DUPLICATE' } : {},
                );
        assert.equal(result.status, code, `${state} ${action}: ${result.status} ${JSON.stringify(result.data)}`);
        assert.equal(await statusOf(invoice.id), after === 'same' ? state : after, `${state} ${action}`);
        checked++;
      }
    assert.equal(checked, 42);
    // Settling the balance of a partly paid invoice makes it paid; overpaying is refused.
    const partial = await reach('PARTIALLY_PAID');
    assert.equal((await pay(partial.id, 6001)).status, 400);
    assert.equal((await pay(partial.id, 6000)).status, 201);
    assert.equal(await statusOf(partial.id), 'PAID');
  });

  await t.test('closing actions need the invoice Delete level and the database refuses invalid states', async () => {
    const issued = await reach('ISSUED');
    const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).permissions;
    await ok('PUT', `/users/${users.office.id}/permissions`, { permissions: { ...manager, invoices: 'EDIT' } });
    assert.equal((await api('POST', `/invoices/${issued.id}/void`, { reason: 'DUPLICATE' }, officeCookie)).status, 403);
    assert.equal((await api('POST', `/invoices/${issued.id}/bad-debt`, {}, officeCookie)).status, 403);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    assert.equal(await statusOf(issued.id), 'ISSUED');
    await assert.rejects(
      db.invoice.update({ where: { id: issued.id }, data: { status: 'DRAFT', issuedAt: null } }),
      /Invoice_status_transition_check/,
    );
    await assert.rejects(
      db.invoice.update({ where: { id: issued.id }, data: { status: 'PAID' } }),
      /Invoice_status_amount_check/,
    );
    const draft = await reach('DRAFT');
    await assert.rejects(
      db.invoice.update({ where: { id: draft.id }, data: { issuedAt: new Date() } }),
      /Invoice_status_amount_check/,
    );
    await assert.rejects(
      db.invoice.create({
        data: {
          companyId: company.id,
          number: 999001,
          clientId: client.id,
          title: 'Born paid',
          status: 'PAID',
          subtotalCents: 0,
          taxCents: 0,
          totalCents: 0,
          issuedAt: new Date(),
        },
      }),
      /Invoice_status_transition_check/,
    );
    assert.deepEqual([await statusOf(issued.id), await statusOf(draft.id)], ['ISSUED', 'DRAFT']);
  });
});
