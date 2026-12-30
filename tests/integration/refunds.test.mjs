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
const password = `Refund-verification-${randomUUID()}`;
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
  const raw = await response.arrayBuffer();
  const text = Buffer.from(raw).toString('utf8');
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type'), bytes: raw.byteLength };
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
const line = (unitPriceCents = 10000, extra = {}) => ({
  name: 'Garden clean-up',
  quantity: 2,
  unitPriceCents,
  ...extra,
});
const newQuote = (extra) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `INTERNAL QUOTE ${randomUUID().slice(0, 6)}`,
    lineItems: [line()],
    ...extra,
  });
const approve = async (id) => {
  await ok('POST', `/quotes/${id}/transition`, { action: 'send' });
  return ok('POST', `/quotes/${id}/transition`, { action: 'approve' });
};
const shown = { showQuantities: true, showUnitPrices: true, showLineTotals: true, showTotals: true };
const details = (quote) => ({
  salespersonId: quote.salespersonId,
  clientMessage: quote.clientMessage,
  disclaimer: quote.disclaimer,
  showQuantities: quote.showQuantities,
  showUnitPrices: quote.showUnitPrices,
  showLineTotals: quote.showLineTotals,
  showTotals: quote.showTotals,
});

before(async () => {
  company = await db.company.create({
    data: { name: `Refund verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  // These cases read statement lines in time order; newest first (the default) is covered by statement-settings.test.mjs.
  await db.invoicingSettings.upsert({
    where: { companyId: company.id },
    create: { companyId: company.id, statementOrder: 'OLDEST_FIRST' },
    update: { statementOrder: 'OLDEST_FIRST' },
  });
  const foreign = await db.company.create({ data: { name: `Refund isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('rf-admin', 'ADMIN'),
    user('rf-office', 'OFFICE'),
    user('rf-field', 'FIELD'),
    user('rf-outsider', 'ADMIN', foreign.id),
    user('rf-departed', 'OFFICE', company.id, false),
  ]);
  users = { admin, office, field, outsider, departed };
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
    if (server.exitCode !== null) throw new Error(`Refund API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Refund API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Refund client ${suffix}`, email: `rf-${suffix}@example.invalid` });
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

const key = () => randomUUID();
const issued = async (unitPriceCents = 10000) => {
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: 'Refund QA',
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents }],
  });
  await ok('POST', `/invoices/${invoice.id}/issue`, {});
  return invoice;
};
const pay = async (invoiceId, amountCents, method = 'CASH') =>
  (await ok('POST', `/invoices/${invoiceId}/payments`, { amountCents, method, idempotencyKey: key() })).payment;
const refund = (invoiceId, paymentId, body, cookie = adminCookie) =>
  api(
    'POST',
    `/invoices/${invoiceId}/payments/${paymentId}/refunds`,
    { method: 'CASH', idempotencyKey: key(), ...body },
    cookie,
  );
const state = async (invoiceId) => {
  const row = await ok('GET', `/invoices/${invoiceId}`);
  return [row.status, row.paidCents];
};

test('offline refunds of invoice payments', async (t) => {
  let invoice, payment;
  await t.test('a partial and then a full refund lower the paid amount and reopen the invoice', async () => {
    invoice = await issued(10000);
    payment = await pay(invoice.id, 10000);
    assert.deepEqual(await state(invoice.id), ['PAID', 10000]);
    const partial = await refund(invoice.id, payment.id, {
      amountCents: 2500,
      reference: 'Cash returned at the door',
      note: 'Window not cleaned',
    });
    assert.equal(partial.status, 201, JSON.stringify(partial.data));
    assert.deepEqual(await state(invoice.id), ['PARTIALLY_PAID', 7500]);
    const detail = await ok('GET', `/invoices/${invoice.id}`);
    const shown = detail.payments.find((row) => row.id === payment.id);
    assert.deepEqual(
      [shown.amountCents, shown.refundedCents, shown.refundStatus, shown.refunds.length],
      [10000, 2500, 'PARTIALLY_REFUNDED', 1],
    );
    const rest = await refund(invoice.id, payment.id, { amountCents: 7500, method: 'BANK_TRANSFER' });
    assert.equal(rest.status, 201);
    assert.deepEqual(await state(invoice.id), ['ISSUED', 0]);
    assert.equal(
      (await ok('GET', `/invoices/${invoice.id}`)).payments.find((row) => row.id === payment.id).refundStatus,
      'REFUNDED',
    );
    // The payment itself stays as received.
    assert.equal((await db.payment.findUniqueOrThrow({ where: { id: payment.id } })).amountCents, 10000);
    const audit = await db.auditLog.findMany({
      where: { companyId: company.id, action: 'payment.refunded', entityId: payment.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      audit.map((row) => [row.metadata.amountCents, row.metadata.statusAfter]),
      [
        [2500, 'PARTIALLY_PAID'],
        [7500, 'ISSUED'],
      ],
    );
    // The invoice PDF lists the refunds with the payment.
    const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
    const printed = await new DocumentsService(db).companyModel(company.id, 'invoice', invoice.id);
    assert.deepEqual(
      printed.payments.map((row) => [row.amountCents, row.refunds.map((entry) => [entry.amountCents, entry.method])]),
      [
        [
          10000,
          [
            [2500, 'CASH'],
            [7500, 'BANK_TRANSFER'],
          ],
        ],
      ],
    );
  });

  await t.test('refunds are bounded, idempotent, dated sensibly and never edited', async () => {
    const other = await issued(5000);
    const first = await pay(other.id, 3000);
    const second = await pay(other.id, 2000);
    assert.equal((await refund(other.id, first.id, { amountCents: 3001 })).status, 400, 'more than the payment');
    assert.equal((await refund(other.id, second.id, { amountCents: 0 })).status, 400);
    assert.equal(
      (await refund(other.id, first.id, { amountCents: 100, refundedAt: '2042-01-01T00:00:00Z' })).status,
      400,
      'not in the future',
    );
    assert.equal(
      (await refund(other.id, first.id, { amountCents: 100, refundedAt: '2020-01-01T00:00:00Z' })).status,
      400,
      'not before the payment',
    );
    assert.equal(
      (await refund(invoice.id, first.id, { amountCents: 100 })).status,
      404,
      'the payment belongs to another invoice',
    );
    const idem = key();
    const once = await refund(other.id, first.id, { amountCents: 1000, idempotencyKey: idem });
    const again = await refund(other.id, first.id, { amountCents: 1000, idempotencyKey: idem });
    assert.deepEqual(
      [once.status, again.status, again.data.id],
      [201, 201, once.data.id],
      'a retry returns the same refund',
    );
    assert.equal((await refund(other.id, first.id, { amountCents: 999, idempotencyKey: idem })).status, 409);
    assert.deepEqual(await state(other.id), ['PARTIALLY_PAID', 4000]);
    assert.equal((await refund(invoice.id, payment.id, { amountCents: 1 })).status, 409, 'already refunded in full');
    const stored = await db.paymentRefund.findFirstOrThrow({ where: { id: once.data.id } });
    await assert.rejects(
      db.paymentRefund.update({ where: { id: stored.id }, data: { amountCents: 1 } }),
      /never changed or deleted/,
    );
    await assert.rejects(db.paymentRefund.delete({ where: { id: stored.id } }), /never changed or deleted/);
    await assert.rejects(
      db.$transaction((tx) =>
        tx.paymentRefund.create({
          data: {
            companyId: company.id,
            paymentId: second.id,
            invoiceId: other.id,
            amountCents: 2001,
            method: 'CASH',
            refundedAt: new Date(),
            idempotencyKey: key(),
            createdById: users.admin.id,
          },
        }),
      ),
      /do not equal its payments, refunds|exceed a payment/,
    );
  });

  await t.test('bad-debt and unpaid invoices refuse refunds; permissions follow Payments', async () => {
    const written = await issued(8000);
    const part = await pay(written.id, 3000);
    await ok('POST', `/invoices/${written.id}/bad-debt`, {});
    const refused = await refund(written.id, part.id, { amountCents: 100 });
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.data), /Reopen this bad-debt invoice/);
    assert.equal((await refund(written.id, part.id, { amountCents: 100 }, fieldCookie)).status, 403);
    assert.equal((await refund(written.id, part.id, { amountCents: 100 }, foreignCookie)).status, 404);
    await ok('PUT', `/users/${users.office.id}/permissions`, {
      permissions: {
        clients: 'DELETE',
        requests: 'DELETE',
        quotes: 'DELETE',
        jobs: 'DELETE',
        invoices: 'DELETE',
        schedule: 'EDIT_ALL',
        timesheets: 'ALL',
        showPricing: true,
        payments: false,
        jobCosting: true,
        reports: true,
        clientCommunications: true,
      },
    });
    try {
      const fresh = await issued(1000);
      const paid = await pay(fresh.id, 1000);
      assert.equal(
        (await refund(fresh.id, paid.id, { amountCents: 100 }, officeCookie)).status,
        403,
        'refunds need the Payments permission',
      );
    } finally {
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    }
  });

  await t.test('statements, billing and the payments list show refunds; refunded deposits return credit', async () => {
    const billing = await ok('GET', `/clients/${client.id}/billing`);
    assert.ok(billing.outstandingCents >= 10000, 'the fully refunded invoice is owed again');
    const statement = await ok('GET', `/clients/${client.id}/statement`);
    const refundLines = statement.lines.filter((line) => line.kind === 'REFUND');
    assert.deepEqual(
      refundLines.map((line) => line.chargeCents).sort((a, b) => a - b),
      [1000, 2500, 7500],
    );
    assert.match(
      refundLines.find((line) => line.chargeCents === 2500).description,
      /^Refund of payment for invoice #\d+ \(cash, ref\. Cash returned at the door\)$/,
    );
    const deposit = await ok('POST', `/clients/${client.id}/deposits`, {
      amountCents: 1500,
      method: 'CASH',
      idempotencyKey: key(),
    });
    await ok('POST', `/deposits/${deposit.id}/void`, { reason: 'REFUNDED' });
    const after = await ok('GET', `/clients/${client.id}/statement`);
    const depositLines = after.lines.filter(
      (line) => line.description.includes('Deposit on account') || line.description.startsWith('Deposit refunded'),
    );
    assert.deepEqual(
      depositLines.map((line) => [line.kind, line.chargeCents, line.creditCents]),
      [
        ['DEPOSIT', 0, 1500],
        ['REFUND', 1500, 0],
      ],
    );
    const ledger = await ok('GET', '/payments?kind=REFUND');
    assert.deepEqual(
      ledger.items.map((row) => row.amountCents).sort((a, b) => a - b),
      [1000, 2500, 7500],
    );
    const all = await ok('GET', '/payments');
    assert.equal(all.totals.refundedCents, 1000 + 2500 + 7500 + 1500);
    assert.equal(all.items.find((row) => row.id === deposit.id).status, 'REFUNDED');
  });

  await t.test('a refund may name the day of its payment, and its details identify a retry', async () => {
    const sent = await issued(5000);
    const received = await pay(sent.id, 5000);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const body = { amountCents: 100, note: 'Left early', refundedAt: `${today}T00:00:00+05:30`, idempotencyKey: key() };
    const early = await refund(sent.id, received.id, body);
    assert.equal(early.status, 201, JSON.stringify(early.data));
    assert.equal(Date.parse(early.data.refundedAt) - Date.parse(received.createdAt), 1000, 'after its payment');
    const later = await refund(sent.id, received.id, { amountCents: 200, refundedAt: `${today}T23:59:59+05:30` });
    assert.equal(later.status, 201, JSON.stringify(later.data));
    assert.ok(Date.parse(later.data.refundedAt) <= Date.now() + 1000, 'not later than now');
    const { refundedAt, ...undated } = body;
    for (const retry of [body, undated]) {
      const again = await refund(sent.id, received.id, retry);
      assert.deepEqual([again.status, again.data.id], [201, early.data.id]);
    }
    for (const other of [{ note: 'Another reason' }, { note: undefined }, { refundedAt: '2025-01-01T06:30:00Z' }])
      assert.equal((await refund(sent.id, received.id, { ...body, ...other })).status, 409, JSON.stringify(other));
    assert.deepEqual(await state(sent.id), ['PARTIALLY_PAID', 4700]);
  });
});
