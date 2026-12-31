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
const password = `Client-payment-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  worker;
const delivered = [];
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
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
const line = (unitPriceCents) => ({ name: `Service ${key().slice(0, 6)}`, quantity: 1, unitPriceCents });
async function issued(client, cents) {
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: `Invoice ${key().slice(0, 6)}`,
    lineItems: [line(cents)],
  });
  await ok('POST', `/invoices/${invoice.id}/issue`, {});
  return invoice;
}
const invoiceRow = (id) =>
  db.invoice.findUniqueOrThrow({ where: { id }, select: { status: true, paidCents: true, totalCents: true } });

before(async () => {
  company = await db.company.create({
    data: { name: `Client payment verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Client payment isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('pay-admin', 'ADMIN'),
    user('pay-office', 'OFFICE'),
    user('pay-field', 'FIELD'),
    user('pay-outsider', 'ADMIN', foreignCompany.id),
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
    if (server.exitCode !== null) throw new Error(`Client payment API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client payment API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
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

test('payments for several invoices', async (t) => {
  let client, first, second, paid;
  await t.test(
    'one cheque pays two invoices of a client: balances, statuses, history, audit and one combined receipt',
    async () => {
      client = await ok('POST', '/clients', { name: `Bulk client ${suffix}`, email: `bulk-${suffix}@example.invalid` });
      first = await issued(client, 10000);
      second = await issued(client, 8000);
      const body = {
        method: 'CHECK',
        reference: '2001',
        idempotencyKey: key(),
        allocations: [
          { invoiceId: first.id, amountCents: 10000 },
          { invoiceId: second.id, amountCents: 3000 },
        ],
      };
      const result = await ok('POST', `/clients/${client.id}/payments`, body, officeCookie);
      assert.equal(result.replayed, false);
      assert.deepEqual(
        [
          result.clientPayment.amountCents,
          result.clientPayment.method,
          result.clientPayment.reference,
          result.clientPayment.recordedBy.id,
        ],
        [13000, 'CHECK', '2001', users.office.id],
      );
      assert.deepEqual(
        result.clientPayment.allocations.map((row) => [row.invoiceNumber, row.amountCents]),
        [
          [first.number, 10000],
          [second.number, 3000],
        ],
      );
      assert.deepEqual(
        [await invoiceRow(first.id), await invoiceRow(second.id)].map((row) => [row.status, row.paidCents]),
        [
          ['PAID', 10000],
          ['PARTIALLY_PAID', 3000],
        ],
      );
      assert.equal(result.billing.outstandingCents, 5000);
      assert.equal(result.billing.payments[0].id, result.clientPayment.id, 'Billing history lists the payment once');
      const payments = await db.payment.findMany({
        where: { clientPaymentId: result.clientPayment.id },
        orderBy: { amountCents: 'desc' },
      });
      assert.deepEqual(
        payments.map((row) => [row.invoiceId, row.amountCents, row.method, row.reference]),
        [
          [first.id, 10000, 'CHECK', '2001'],
          [second.id, 3000, 'CHECK', '2001'],
        ],
      );
      const invoiceView = await ok('GET', `/invoices/${second.id}`);
      assert.ok(
        invoiceView.payments.some((row) => row.amountCents === 3000),
        'Each invoice shows its share as a payment',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'client_payment.recorded' },
      });
      assert.equal(audit.metadata.amountCents, 13000);
      const events = await db.outboxEvent.findMany({
        where: { companyId: company.id, type: 'client_payment.receipt_requested' },
      });
      assert.equal(events.length, 1);
      // The receipt shows the company's day. At any moment one of these zones has another date than UTC.
      const recorded = await db.clientPayment.findUniqueOrThrow({ where: { id: result.clientPayment.id } });
      const dayIn = (timeZone) =>
        new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
          recorded.createdAt,
        );
      const timeZone = ['Pacific/Kiritimati', 'Pacific/Pago_Pago'].find((zone) => dayIn(zone) !== dayIn('UTC'));
      await db.company.update({ where: { id: company.id }, data: { timeZone } });
      assert.equal(
        await worker.runOnce(new Date(Math.max(Date.now(), events[0].availableAt.getTime())), events[0].id),
        true,
      );
      const receipt = delivered.at(-1);
      assert.deepEqual(receipt.to, [`bulk-${suffix}@example.invalid`]);
      assert.match(receipt.subject, /Payment of INR 130\.00 received by/);
      assert.match(
        receipt.text,
        new RegExp(`Invoice #${first.number}: INR 100\\.00\\nInvoice #${second.number}: INR 30\\.00`),
      );
      assert.match(receipt.text, /did not charge a payment method/);
      assert.ok(
        receipt.text.includes(`recorded INR 130.00 by Check (reference 2001) on ${dayIn(timeZone)}, applied to:`),
        receipt.text,
      );
      await db.company.update({ where: { id: company.id }, data: { timeZone: 'Asia/Kolkata' } });
    },
  );

  await t.test('retries repeat the first payment; a reused key with other details is refused', async () => {
    const third = await issued(client, 2000);
    const body = {
      method: 'CASH',
      idempotencyKey: key(),
      allocations: [
        { invoiceId: second.id, amountCents: 1000 },
        { invoiceId: third.id, amountCents: 2000 },
      ],
    };
    const once = await ok('POST', `/clients/${client.id}/payments`, body);
    const again = await ok('POST', `/clients/${client.id}/payments`, {
      ...body,
      allocations: [...body.allocations].reverse(),
    });
    assert.deepEqual([again.replayed, again.clientPayment.id], [true, once.clientPayment.id]);
    assert.equal(
      await db.payment.count({ where: { clientPaymentId: once.clientPayment.id } }),
      2,
      'No extra allocations',
    );
    assert.equal(
      (
        await api('POST', `/clients/${client.id}/payments`, {
          ...body,
          allocations: [{ invoiceId: third.id, amountCents: 2000 }],
        })
      ).status,
      409,
    );
    assert.equal((await api('POST', `/clients/${client.id}/payments`, { ...body, method: 'CHECK' })).status, 409);
    paid = third;
    assert.deepEqual(await invoiceRow(third.id), { status: 'PAID', paidCents: 2000, totalCents: 2000 });
  });

  await t.test('amounts stay within open balances of this client; nothing is recorded on refusal', async () => {
    const other = await ok('POST', '/clients', { name: `Other ${suffix}`, email: `other-${suffix}@example.invalid` });
    const otherInvoice = await issued(other, 700);
    const draft = await ok('POST', '/invoices', { clientId: client.id, title: 'Draft', lineItems: [line(900)] });
    const before = await db.payment.count({ where: { companyId: company.id } });
    const refuse = async (allocations, message) => {
      const result = await api('POST', `/clients/${client.id}/payments`, {
        method: 'CASH',
        idempotencyKey: key(),
        allocations,
      });
      assert.equal(result.status, 400, JSON.stringify(result.data));
      if (message) assert.match(JSON.stringify(result.data), message);
    };
    await refuse([{ invoiceId: second.id, amountCents: 4001 }], /exceeds its balance of 4000 cents/);
    await refuse([{ invoiceId: otherInvoice.id, amountCents: 100 }], /belong to this client/);
    await refuse([{ invoiceId: paid.id, amountCents: 1 }], /not open for payment/);
    await refuse([{ invoiceId: draft.id, amountCents: 1 }], /not open for payment/);
    await refuse([
      { invoiceId: second.id, amountCents: 100 },
      { invoiceId: second.id, amountCents: 100 },
    ]);
    await refuse([]);
    assert.equal(await db.payment.count({ where: { companyId: company.id } }), before);
    assert.deepEqual(await invoiceRow(second.id), { status: 'PARTIALLY_PAID', paidCents: 4000, totalCents: 8000 });
  });

  await t.test('only users with the Payments permission record them, within their company', async () => {
    const body = () => ({
      method: 'CASH',
      idempotencyKey: key(),
      allocations: [{ invoiceId: second.id, amountCents: 100 }],
    });
    assert.equal((await api('POST', `/clients/${client.id}/payments`, body(), fieldCookie)).status, 403);
    assert.equal((await api('POST', `/clients/${client.id}/payments`, body(), foreignCookie)).status, 404);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
    const denied = await api('POST', `/clients/${client.id}/payments`, body(), officeCookie);
    assert.equal(denied.status, 403);
    assert.match(JSON.stringify(denied.data), /Payments permission required/);
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
  });

  await t.test('concurrent payments cannot together exceed a balance', async () => {
    const target = await issued(client, 5000);
    const attempt = () =>
      api('POST', `/clients/${client.id}/payments`, {
        method: 'CASH',
        idempotencyKey: key(),
        allocations: [{ invoiceId: target.id, amountCents: 3000 }],
      });
    const results = await Promise.all([attempt(), attempt()]);
    assert.deepEqual(results.map((row) => row.status).sort(), [201, 400]);
    assert.deepEqual(await invoiceRow(target.id), { status: 'PARTIALLY_PAID', paidCents: 3000, totalCents: 5000 });
  });
});
