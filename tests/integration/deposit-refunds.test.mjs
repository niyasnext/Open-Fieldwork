import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Money returned to the client from
// a deposit's unapplied credit. The deposit stays as received; every reader of deposit credit counts the refund.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Deposit-refund-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  cookies = {};
const key = () => randomUUID();
async function api(method, path, body, cookie = cookies.office, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie) {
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
const newClient = () =>
  ok('POST', '/clients', {
    name: `Deposit refund client ${key().slice(0, 8)}`,
    email: `deposit-refund-${key()}@example.invalid`,
  });
const deposit = (client, amountCents, extra = {}) =>
  ok('POST', `/clients/${client.id}/deposits`, {
    amountCents,
    method: 'CASH',
    receivedAt: new Date(Date.now() - 3 * 86400_000).toISOString(),
    idempotencyKey: key(),
    ...extra,
  });
const refund = (target, amountCents, extra = {}, cookie) =>
  api(
    'POST',
    `/deposits/${target.id}/refunds`,
    { amountCents, method: 'BANK_TRANSFER', idempotencyKey: key(), ...extra },
    cookie,
  );
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

before(async () => {
  company = await db.company.create({
    data: { name: `Deposit refunds ${suffix}`, timeZone: 'Asia/Kolkata', currency: 'INR' },
  });
  other = await db.company.create({ data: { name: `Deposit refunds other ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const user = async (name, role, companyId = company.id) =>
    db.user.create({
      data: {
        name: `${name}-${suffix}`,
        role,
        companyId,
        active: true,
        passwordHash: await hashPassword(password),
        email: `deposit-refund-${name}-${suffix}@example.invalid`,
      },
    });
  const users = {
    office: await user('office', 'OFFICE'),
    field: await user('field', 'FIELD'),
    outsider: await user('outsider', 'ADMIN', other.id),
  };
  await db.invoicingSettings.upsert({
    where: { companyId: company.id },
    create: { companyId: company.id, statementOrder: 'OLDEST_FIRST' },
    update: { statementOrder: 'OLDEST_FIRST' },
  });
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', MAPS_SWEEP_INTERVAL_MS: '0' },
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
    if (server.exitCode !== null) throw new Error(`Deposit refund API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Deposit refund API readiness failed: ${logs}`);
  for (const [name, row] of Object.entries(users)) cookies[name] = await login(row);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.outboxEvent.deleteMany({ where: { companyId: { in: [company.id, other.id] } } });
  await db.$disconnect();
});

test("part of a partly applied deposit is refunded, and every view of the client's money counts it", async () => {
  const client = await newClient();
  const received = await deposit(client, 50000, { reference: 'Advance' });
  const invoice = await ok('POST', '/invoices', {
    clientId: client.id,
    title: 'Deposit refund invoice',
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 30000 }],
  });
  await ok('POST', `/invoices/${invoice.id}/deposits`, { depositId: received.id, idempotencyKey: key() });
  const before = await ok('GET', `/clients/${client.id}`);
  const body = {
    amountCents: 15000,
    method: 'BANK_TRANSFER',
    reference: 'Transfer 881',
    note: 'Job came in under the deposit',
    idempotencyKey: key(),
  };
  const refunded = await ok('POST', `/deposits/${received.id}/refunds`, body);
  assert.deepEqual(
    [
      refunded.amountCents,
      refunded.appliedCents,
      refunded.refundedCents,
      refunded.availableCents,
      refunded.refunds.length,
    ],
    [50000, 30000, 15000, 5000, 1],
  );
  assert.deepEqual(
    [refunded.refunds[0].method, refunded.refunds[0].reference, refunded.refunds[0].note],
    ['BANK_TRANSFER', 'Transfer 881', 'Job came in under the deposit'],
  );
  // A retry (same key) is the same refund; the same key with other details is a conflict.
  assert.equal((await ok('POST', `/deposits/${received.id}/refunds`, body)).refunds.length, 1);
  for (const other of [
    { amountCents: 100 },
    { note: 'Another reason' },
    { refundedAt: new Date(Date.now() - 2 * 86400_000).toISOString() },
  ])
    assert.equal(
      (await api('POST', `/deposits/${received.id}/refunds`, { ...body, ...other })).status,
      409,
      JSON.stringify(other),
    );
  const audit = await db.auditLog.findFirstOrThrow({
    where: { companyId: company.id, entityId: received.id, action: 'deposit.refunded' },
  });
  assert.deepEqual(
    [audit.metadata.amountCents, audit.metadata.availableBefore, audit.metadata.availableAfter],
    [15000, 20000, 5000],
  );
  // The client's account, statement, ledger, reports and portal.
  const billing = await ok('GET', `/clients/${client.id}/billing`);
  assert.deepEqual([billing.creditCents, billing.outstandingCents, billing.balanceCents], [5000, 0, -5000]);
  const statement = await ok('GET', `/clients/${client.id}/statement`);
  const refundLine = statement.lines.find((line) => line.kind === 'REFUND');
  assert.deepEqual(
    [refundLine.chargeCents, refundLine.creditCents, refundLine.description],
    [15000, 0, 'Deposit credit refunded to the client (deposit on account; bank transfer, ref. Transfer 881)'],
  );
  // Oldest first: the deposit's credit (less the part held for the draft invoice), then the refund; the account ends in credit.
  assert.equal(statement.lines.at(-1).balanceCents, -5000, 'the statement closes at the credit left');
  const ledger = await ok('GET', '/payments?kind=REFUND');
  const row = ledger.items.find((item) => item.id === refunded.refunds[0].id);
  assert.deepEqual([row.kind, row.status, row.amountCents, row.appliedTo], ['REFUND', 'REFUNDED', 15000, []]);
  assert.equal(
    (await ok('GET', '/payments')).items.find((item) => item.id === received.id).status,
    'RECORDED',
    'the deposit stays as received',
  );
  const transactions = await ok('GET', '/reports/transactions?type=ALL');
  const mine = transactions.rows.filter((item) => item.clientId === client.id);
  assert.deepEqual(
    mine.filter((item) => item.type === 'Refund').map((item) => [item.totalCents, item.invoiceNumbers, item.note]),
    [[15000, [], 'Job came in under the deposit']],
  );
  assert.equal(
    mine.find((item) => item.type === 'Deposit').refundedOn,
    today(),
    'the deposit shows when it was refunded',
  );
  // The invoice is still a draft, so neither it nor the part of the deposit held for it counts yet.
  const balance = async (query = '') => {
    const row = (await ok('GET', `/reports/client-balances${query}`)).rows.find((item) => item.clientId === client.id);
    return [row.invoicedCents, row.paidCents, row.balanceCents];
  };
  assert.deepEqual(await balance(), [0, 5000, billing.balanceCents]);
  assert.deepEqual(await balance(`?from=2000-01-01&to=${today()}`), [0, 5000, billing.balanceCents]);
  const after = await ok('GET', `/clients/${client.id}`);
  assert.equal(before.lifetimeValueCents - after.lifetimeValueCents, 15000, 'lifetime value counts money kept');
  const reports = await ok('GET', '/reports');
  assert.deepEqual(
    [reports.totals.clientCreditCents, reports.totals.refundedCents, reports.totals.receivedCents],
    [5000, 15000, 35000],
  );
  const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
  const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
  const portal = await api('GET', '/portal', undefined, null, { 'x-portal-token': token });
  assert.equal(portal.data.creditCents, 5000);
  // Applying more than is left is refused; the rest can be refunded too.
  const second = await ok('POST', '/invoices', {
    clientId: client.id,
    title: 'Second invoice',
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
  });
  const over = await api('POST', `/invoices/${second.id}/deposits`, {
    depositId: received.id,
    amountCents: 5001,
    idempotencyKey: key(),
  });
  assert.deepEqual([over.status, over.data.message], [409, "The amount exceeds the deposit's remaining credit"]);
  const rest = await refund(received, 5000);
  assert.deepEqual([rest.status, rest.data.availableCents, rest.data.refundedCents], [201, 0, 20000]);
  const none = await refund(received, 1);
  assert.deepEqual(
    [none.status, none.data.message],
    [409, 'All of this deposit is applied to invoices; remove it from an invoice before refunding it'],
  );
});

test('the refund rules: amounts, dates, voided deposits, voiding, corrections and who may refund', async () => {
  const client = await newClient();
  const target = await deposit(client, 8000);
  const tooMuch = await refund(target, 8001);
  assert.deepEqual(
    [tooMuch.status, tooMuch.data.message],
    [400, 'At most 8000 of this deposit is unapplied and can be refunded'],
  );
  for (const extra of [
    { amountCents: 0 },
    { method: 'CRYPTO' },
    { reference: '' },
    { note: 'n'.repeat(1001) },
    { idempotencyKey: 'short' },
    { applicationId: 'x' },
  ])
    assert.equal(
      (
        await api('POST', `/deposits/${target.id}/refunds`, {
          amountCents: 100,
          method: 'CASH',
          idempotencyKey: key(),
          ...extra,
        })
      ).status,
      400,
      JSON.stringify(extra),
    );
  const ahead = await refund(target, 100, { refundedAt: new Date(Date.now() + 86400_000).toISOString() });
  assert.deepEqual([ahead.status, ahead.data.message], [400, 'A refund cannot be dated in the future']);
  const early = await refund(target, 100, { refundedAt: new Date(Date.now() - 5 * 86400_000).toISOString() });
  assert.deepEqual(
    [early.status, early.data.message],
    [400, 'A refund cannot be dated before the deposit was received'],
  );
  const dated = await refund(target, 3000, { refundedAt: new Date(Date.now() - 86400_000).toISOString() });
  assert.equal(dated.status, 201);
  // A deposit with refunds is not voided, and its date received cannot move after a refund.
  const voiding = await api('POST', `/deposits/${target.id}/void`, { reason: 'REFUNDED' });
  assert.deepEqual(
    [voiding.status, voiding.data.message],
    [409, 'Part of this deposit is refunded; refund the rest instead of voiding it'],
  );
  const moved = await api('PATCH', `/deposits/${target.id}`, { version: 1, receivedAt: new Date().toISOString() });
  assert.deepEqual(
    [moved.status, moved.data.message],
    [400, 'The date received cannot be after a refund of this deposit'],
  );
  assert.equal(
    (await ok('PATCH', `/deposits/${target.id}`, { version: 1, reference: 'Corrected' })).refundedCents,
    3000,
    'other corrections still work',
  );
  // All of it refunded: no credit left, nothing more.
  const restOf = await refund(target, 5000);
  assert.deepEqual([restOf.status, restOf.data.availableCents], [201, 0]);
  const full = await refund(target, 1);
  assert.deepEqual([full.status, full.data.message], [409, 'This deposit has been refunded in full']);
  // A deposit recorded "today" is stored at a time of day that may still be ahead (the web records noon); a refund now, on
  // the same company-local day, is allowed and stored a second after the deposit, so the statement lists it after.
  const laterToday = await deposit(client, 700, { receivedAt: `${today()}T23:59:00+05:30` });
  const sameDay = await refund(laterToday, 200);
  assert.equal(sameDay.status, 201, JSON.stringify(sameDay.data));
  assert.equal(Date.parse(sameDay.data.refunds[0].refundedAt) - Date.parse(laterToday.receivedAt), 1000);
  // A time later today is still today: the refund is dated now.
  const recent = await deposit(client, 300);
  const tonight = await refund(recent, 300, { refundedAt: `${today()}T23:59:59+05:30` });
  assert.equal(tonight.status, 201, JSON.stringify(tonight.data));
  assert.ok(Date.parse(tonight.data.refunds[0].refundedAt) <= Date.now());
  const lines = (await ok('GET', `/clients/${client.id}/statement`)).lines.map((line) => [
    line.kind,
    line.chargeCents || line.creditCents,
  ]);
  assert.ok(
    lines.findIndex((line) => line[0] === 'DEPOSIT' && line[1] === 700) <
      lines.findIndex((line) => line[0] === 'REFUND' && line[1] === 200),
    JSON.stringify(lines),
  );
  // A voided deposit is not refunded.
  const voided = await deposit(client, 1000);
  await ok('POST', `/deposits/${voided.id}/void`, { reason: 'DUPLICATE' });
  const refusedVoided = await refund(voided, 100);
  assert.deepEqual([refusedVoided.status, refusedVoided.data.message], [409, 'A voided deposit cannot be refunded']);
  // Field users, other companies and unknown deposits.
  const open = await deposit(client, 2000);
  assert.equal((await refund(open, 100, {}, cookies.field)).status, 403);
  assert.equal((await refund(open, 100, {}, cookies.outsider)).status, 404);
  assert.equal(
    (
      await api('POST', `/deposits/unknown-${key()}/refunds`, {
        amountCents: 100,
        method: 'CASH',
        idempotencyKey: key(),
      })
    ).status,
    404,
  );
  assert.equal(await db.depositRefund.count({ where: { depositId: open.id } }), 0);
  assert.equal(
    (await ok('GET', `/clients/${client.id}/billing`)).creditCents,
    2000 + 500,
    'the open deposit and what is left of the same-day one',
  );
});

test('the dashboard counts money received and returned in the company-local month', async () => {
  const client = await ok(
    'POST',
    '/clients',
    { name: `Month client ${suffix}`, email: `deposit-refund-month-${suffix}@example.invalid` },
    cookies.outsider,
  );
  // 01:30 on the first of the month in Kolkata, still the month before in UTC.
  const received = await ok(
    'POST',
    `/clients/${client.id}/deposits`,
    { amountCents: 900, method: 'CASH', receivedAt: '2025-03-31T20:00:00Z', idempotencyKey: key() },
    cookies.outsider,
  );
  const returned = await refund(received, 400, { refundedAt: '2025-04-30T20:00:00Z' }, cookies.outsider);
  assert.equal(returned.status, 201, JSON.stringify(returned.data));
  assert.deepEqual((await ok('GET', '/dashboard', undefined, cookies.outsider)).revenueByMonth, [
    { month: '2025-04', amountCents: 900 },
    { month: '2025-05', amountCents: -400 },
  ]);
});
