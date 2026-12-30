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
const password = `Taxation-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  client,
  gst,
  invoices = {};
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
  return { status: response.status, data, type: response.headers.get('content-type') };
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
const key = () => randomUUID();
const localDay = (offset) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offset * 86_400_000));
const today = localDay(0),
  yesterday = localDay(-1);
const report = (from, to, cookie) => ok('GET', `/reports/taxation?from=${from}&to=${to}`, undefined, cookie);
const invoice = (lineItems, extra = {}) =>
  ok('POST', '/invoices', { clientId: client.id, title: `Taxation ${key().slice(0, 6)}`, lineItems, ...extra });
const pay = async (id, amountCents) =>
  (await ok('POST', `/invoices/${id}/payments`, { amountCents, method: 'CASH', idempotencyKey: key() })).payment;
const amounts = (row) => [row.label, row.count, row.taxableCents, row.nonTaxableCents, row.taxCents, row.totalCents];

before(async () => {
  company = await db.company.create({
    data: { name: `Taxation verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('tx-admin', 'ADMIN'),
    office: await user('tx-office', 'OFFICE'),
    viewer: await user('tx-viewer', 'OFFICE'),
    field: await user('tx-field', 'FIELD'),
    foreign: await user('tx-foreign', 'ADMIN', other.id),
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
    if (server.exitCode !== null) throw new Error(`Taxation API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Taxation API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  client = await ok('POST', '/clients', {
    name: `Taxation client ${suffix}`,
    email: `tx-client-${suffix}@example.invalid`,
  });
  const cgst = await ok('POST', '/taxes', { name: 'CGST', rateBps: 900 });
  const sgst = await ok('POST', '/taxes', { name: 'SGST', rateBps: 900 });
  gst = await ok('POST', '/taxes', { name: 'GST', memberIds: [cgst.id, sgst.id] });

  // A: GST on ₹100 taxable and ₹20 non-taxable, ₹5 discount (used up by the non-taxable value): tax ₹18, total ₹133.
  invoices.a = await invoice(
    [
      { name: 'Hedge trim', quantity: 1, unitPriceCents: 10000 },
      { name: 'Disposal fee', quantity: 1, unitPriceCents: 2000, taxable: false },
    ],
    { taxId: gst.id, discountCents: 500 },
  );
  await ok('POST', `/invoices/${invoices.a.id}/issue`, {});
  invoices.aPayment = await pay(invoices.a.id, 6650);
  // B: a custom 8.25% rate, marked as sent, paid in full and partly refunded.
  invoices.b = await invoice([{ name: 'Lawn care', quantity: 1, unitPriceCents: 20000 }], { taxBps: 825 });
  await ok('POST', `/invoices/${invoices.b.id}/mark-sent`, {});
  const paymentB = await pay(invoices.b.id, 21650);
  await ok('POST', `/invoices/${invoices.b.id}/payments/${paymentB.id}/refunds`, {
    amountCents: 5000,
    method: 'CASH',
    idempotencyKey: key(),
  });
  // C: no tax, written off.
  invoices.c = await invoice([{ name: 'Leaf removal', quantity: 1, unitPriceCents: 7000 }], { taxBps: 0 });
  await ok('POST', `/invoices/${invoices.c.id}/issue`, {});
  await ok('POST', `/invoices/${invoices.c.id}/bad-debt`, {});
  // D: sent, then voided. E: a draft that client credit is applied to.
  invoices.d = await invoice([{ name: 'Gutter clean', quantity: 1, unitPriceCents: 5000 }], { taxId: gst.id });
  await ok('POST', `/invoices/${invoices.d.id}/issue`, {});
  await ok('POST', `/invoices/${invoices.d.id}/void`, { reason: 'CREATED_IN_ERROR' });
  invoices.e = await invoice([{ name: 'Pruning', quantity: 1, unitPriceCents: 3000 }], { taxId: gst.id });
  // Progress installment: a ₹1,280 job (₹1,000 taxable, ₹200 permit, ₹100 discount, 18%) billed 30% then 70%.
  const job = await ok('POST', '/jobs', {
    clientId: client.id,
    title: `Patio ${suffix}`,
    taxBps: 1800,
    discountCents: 10000,
    lineItems: [
      { name: 'Patio', quantity: 1, unitPriceCents: 100000 },
      { name: 'Permit', quantity: 1, unitPriceCents: 20000, taxable: false },
    ],
  });
  const schedule = await ok('PUT', `/jobs/${job.id}/payment-schedule`, {
    kind: 'PERCENT',
    installments: [
      { description: 'Deposit', value: 3000 },
      { description: 'Final', value: 7000 },
    ],
  });
  invoices.progress = await ok('POST', `/jobs/${job.id}/payment-schedule/${schedule.installments[0].id}/invoice`, {});
  await ok('POST', `/invoices/${invoices.progress.id}/mark-sent`, {});
  // Client credit: ₹50 received today with ₹20 applied to the draft; ₹10 received yesterday; ₹8 recorded in error.
  const credit = await ok('POST', `/clients/${client.id}/deposits`, {
    amountCents: 5000,
    method: 'BANK_TRANSFER',
    idempotencyKey: key(),
  });
  await ok('POST', `/invoices/${invoices.e.id}/deposits`, {
    depositId: credit.id,
    amountCents: 2000,
    idempotencyKey: key(),
  });
  await ok('POST', `/clients/${client.id}/deposits`, {
    amountCents: 1000,
    method: 'CASH',
    idempotencyKey: key(),
    receivedAt: new Date(Date.now() - 86_400_000).toISOString(),
  });
  const mistake = await ok('POST', `/clients/${client.id}/deposits`, {
    amountCents: 800,
    method: 'CASH',
    idempotencyKey: key(),
  });
  await ok('POST', `/deposits/${mistake.id}/void`, { reason: 'RECORDED_IN_ERROR' });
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

// Docs/features/taxes.md.
test('taxation report', async (t) => {
  await t.test(
    'accrual: invoices sent in the range by tax snapshot, bad debt apart, voided and draft invoices left out',
    async () => {
      const result = await report(today, today, cookies.office);
      assert.deepEqual(
        [result.from, result.to, result.timeZone, result.currency],
        [today, today, 'Asia/Kolkata', 'INR'],
      );
      assert.deepEqual(result.accrual.rows.map(amounts), [
        ['GST (18%)', 1, 10000, 1500, 1800, 13300],
        ['Tax (18%)', 1, 30000, 3000, 5400, 38400],
        ['Tax (8.25%)', 1, 20000, 0, 1650, 21650],
      ]);
      assert.deepEqual(
        result.accrual.rows[0].components.map((row) => [row.name, row.rateBps, row.cents]),
        [
          ['CGST', 900, 900],
          ['SGST', 900, 900],
        ],
      );
      assert.deepEqual(
        result.accrual.rows[1].components.map((row) => [row.name, row.cents]),
        [['Tax', 5400]],
        'a custom rate is one component',
      );
      assert.deepEqual(result.accrual.totals, {
        count: 3,
        taxableCents: 60000,
        nonTaxableCents: 4500,
        taxCents: 8850,
        totalCents: 73350,
      });
      assert.deepEqual(result.accrual.badDebt.rows.map(amounts), [['No tax', 1, 0, 7000, 0, 7000]]);
      assert.equal(result.accrual.badDebt.writtenOffCents, 7000);
      // Every amount reconciles with the invoices themselves.
      const sent = await db.invoice.findMany({
        where: { companyId: company.id, status: { in: ['ISSUED', 'PARTIALLY_PAID', 'PAID'] } },
      });
      assert.equal(
        sent.reduce((sum, row) => sum + row.totalCents, 0),
        result.accrual.totals.totalCents,
      );
      assert.equal(
        sent.reduce((sum, row) => sum + row.taxCents, 0),
        result.accrual.totals.taxCents,
      );
      assert.equal(
        sent.reduce((sum, row) => sum + row.subtotalCents - row.discountCents, 0),
        result.accrual.totals.taxableCents + result.accrual.totals.nonTaxableCents,
      );
      const progress = await db.invoice.findUniqueOrThrow({ where: { id: invoices.progress.id } });
      assert.deepEqual(
        [progress.pricingMode, progress.subtotalCents, progress.discountCents, progress.taxCents],
        ['PROGRESS', 36000, 3000, 5400],
        'the installment the expected row stands for',
      );
    },
  );

  await t.test(
    'cash: payments less refunds plus deposits, split by the invoices they paid; unapplied credit is unallocated',
    async () => {
      const { cash } = await report(today, today);
      assert.deepEqual(
        cash.rows.map((row) => [row.label, row.taxableCents, row.nonTaxableCents, row.taxCents, row.totalCents]),
        [
          // A: ₹66.50 of ₹133 (half of each part); E: ₹20 applied of ₹35.40 (₹30 taxable, ₹5.40 tax).
          ['GST (18%)', 5000 + 1695, 750, 900 + 305, 6650 + 2000],
          // B: ₹216.50 paid, ₹50 refunded in the same proportions.
          ['Tax (8.25%)', 20000 - 4619, 0, 1650 - 381, 21650 - 5000],
        ],
      );
      assert.deepEqual(
        cash.rows[0].components.map((row) => [row.name, row.cents]),
        [
          ['CGST', 450 + 153],
          ['SGST', 450 + 152],
        ],
      );
      assert.deepEqual([cash.unallocatedCents, cash.collectedCents], [3000, 28300]);
      assert.deepEqual(cash.received, { paymentsCents: 28300, refundsCents: 5000, depositsCents: 5000, entries: 4 });
      assert.equal(cash.totals.totalCents + cash.unallocatedCents, cash.collectedCents);
      // The same money the payments list counts for the day (the voided deposit is not money received).
      const ledger = await ok('GET', `/payments?from=${today}&to=${today}`);
      assert.deepEqual(
        [ledger.totals.recordedCents - ledger.totals.refundedCents, ledger.totals.voidedCents],
        [cash.collectedCents, 800],
      );
    },
  );

  await t.test('the range is company-local and inclusive; yesterday holds only the credit received then', async () => {
    const earlier = await report(yesterday, yesterday);
    assert.deepEqual(
      [
        earlier.accrual.rows,
        earlier.accrual.badDebt.rows,
        earlier.cash.rows,
        earlier.cash.unallocatedCents,
        earlier.cash.collectedCents,
      ],
      [[], [], [], 1000, 1000],
    );
    const both = await report(yesterday, today);
    assert.deepEqual([both.accrual.totals.totalCents, both.cash.collectedCents], [73350, 29300]);
  });

  await t.test('returned deposit credit counts when it was returned, not when the deposit was received', async () => {
    const deposit = await ok('POST', `/clients/${client.id}/deposits`, {
      amountCents: 9000,
      method: 'CASH',
      idempotencyKey: key(),
      receivedAt: '2025-03-31T12:00:00+05:30',
    });
    await ok('POST', `/deposits/${deposit.id}/refunds`, {
      amountCents: 4000,
      method: 'CASH',
      idempotencyKey: key(),
      refundedAt: '2025-04-01T12:00:00+05:30',
    });
    const money = async (from, to) => {
      const { cash } = await report(from, to);
      const { totals } = await ok('GET', `/payments?from=${from}&to=${to}`);
      assert.equal(cash.collectedCents, totals.recordedCents - totals.refundedCents, 'as the payments list counts it');
      return [cash.collectedCents, cash.unallocatedCents, cash.received];
    };
    assert.deepEqual(await money('2025-03-01', '2025-03-31'), [
      9000,
      9000,
      { paymentsCents: 0, refundsCents: 0, depositsCents: 9000, entries: 1 },
    ]);
    assert.deepEqual(await money('2025-04-01', '2025-04-30'), [
      -4000,
      -4000,
      { paymentsCents: 0, refundsCents: 4000, depositsCents: 0, entries: 1 },
    ]);
    assert.deepEqual(await money('2025-03-01', '2025-04-30'), [
      5000,
      5000,
      { paymentsCents: 0, refundsCents: 4000, depositsCents: 9000, entries: 2 },
    ]);
  });

  await t.test('the CSV holds each row, its components and the totals for one basis', async () => {
    const csv = await api(
      'GET',
      `/reports/taxation/csv?from=${today}&to=${today}&basis=CASH`,
      undefined,
      cookies.office,
    );
    assert.equal(csv.status, 200);
    assert.match(csv.type, /^text\/csv/);
    const lines = csv.data.replace(/^﻿/, '').trim().split('\r\n');
    assert.deepEqual(lines.slice(0, 3), [
      `"Taxation report (cash)","${today} to ${today}","Asia/Kolkata"`,
      '"Section","Tax","Rate %","Entries","Taxable","Non-taxable","Tax","Total","Currency"',
      '"Collected","GST (18%)","18","","66.95","7.50","12.05","86.50","INR"',
    ]);
    assert.ok(lines.includes('"Collected","GST (18%): CGST","9","","","","6.03","","INR"'));
    assert.ok(
      lines.includes(
        '"Collected","Unallocated (deposit credit not applied to an invoice)","","","","","","30.00","INR"',
      ),
    );
    assert.equal(lines.at(-1), '"Collected","Total collected","","","","","","283.00","INR"');
    const accrual = (await api('GET', `/reports/taxation/csv?from=${today}&to=${today}&basis=ACCRUAL`)).data;
    assert.ok(accrual.includes('"Bad debt","No tax","0","1","0.00","70.00","0.00","70.00","INR"'));
    assert.ok(accrual.includes('"Sent invoices","Total","","3","600.00","45.00","88.50","733.50","INR"'));
  });

  await t.test('office users with the Reports permission and administrators only; dates are checked', async () => {
    for (const [cookie, status] of [
      [cookies.viewer, 403],
      [cookies.field, 403],
      [null, 401],
    ])
      assert.equal((await api('GET', `/reports/taxation?from=${today}&to=${today}`, undefined, cookie)).status, status);
    const foreign = await report(today, today, cookies.foreign);
    assert.deepEqual(
      [foreign.accrual.rows, foreign.cash.rows, foreign.cash.collectedCents],
      [[], [], 0],
      'another company sees only its own money',
    );
    assert.deepEqual(
      await Promise.all(
        [
          `from=${today}`,
          `from=${today}&to=${yesterday}`,
          'from=2025-01-01&to=2026-01-02',
          'from=2026-02-30&to=2026-03-01',
          `from=${today}&to=${today}&extra=1`,
        ].map(async (query) => (await api('GET', `/reports/taxation?${query}`)).status),
      ),
      [400, 400, 400, 400, 400],
    );
    assert.equal(
      (await api('GET', '/reports/taxation?from=2025-01-01&to=2026-01-01')).status,
      200,
      '366 days is allowed',
    );
    assert.equal((await api('GET', `/reports/taxation/csv?from=${today}&to=${today}&basis=BOTH`)).status, 400);
  });
});
