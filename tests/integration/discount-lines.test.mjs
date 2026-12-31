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
const password = `Discount-line-verification-${randomUUID()}`;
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
    data: { name: `Discount line verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Discount line isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('dl-admin', 'ADMIN'),
    user('dl-office', 'OFFICE'),
    user('dl-field', 'FIELD'),
    user('dl-outsider', 'ADMIN', foreign.id),
    user('dl-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Discount line API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Discount line API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Discount line client ${suffix}`,
    email: `dl-${suffix}@example.invalid`,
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

const key = () => randomUUID();
const totals = (row) => [row.subtotalCents, row.discountCents, row.taxCents, row.totalCents];
// example shape: ₹100 taxable work, 2 × ₹10 tax-exempt fee and a ₹30 loyalty discount line at 10% tax.
const mixed = [
  { name: 'Window cleaning', quantity: 1, unitPriceCents: 10000 },
  { name: 'Permit fee', quantity: 2, unitPriceCents: 1000, taxable: false },
  { name: 'Loyalty discount', quantity: 1, unitPriceCents: -3000 },
];

test('discount line items on quotes, jobs, invoices and visits', async (t) => {
  let quote;
  await t.test('a discount line lowers the subtotal and, for tax, consumes tax-exempt value first', async () => {
    quote = await newQuote({ lineItems: mixed, taxBps: 1000 });
    assert.deepEqual(totals(quote), [9000, 0, 900, 9900]);
    assert.deepEqual(
      quote.lineItems.map((item) => [item.unitPriceCents, item.totalCents]),
      [
        [10000, 10000],
        [1000, 2000],
        [-3000, -3000],
      ],
    );
    // The tax flag of the discount line does not matter; with a 10% discount too, both come off exempt value first.
    const flagged = await newQuote({
      lineItems: mixed.map((item) => (item.unitPriceCents < 0 ? { ...item, taxable: false } : item)),
      taxBps: 1000,
    });
    assert.equal(flagged.taxCents, 900);
    const percent = await newQuote({ lineItems: mixed, taxBps: 1000, discountBps: 1000 });
    assert.deepEqual(totals(percent), [9000, 900, 810, 8910]);
    // 1.5 × −₹3.33 rounds to −₹5.00 like the positive line would.
    const rounded = await newQuote({
      lineItems: [line(), { name: 'Odd discount', quantity: 1.5, unitPriceCents: -333 }],
    });
    assert.deepEqual([rounded.subtotalCents, rounded.lineItems[1].totalCents], [19500, -500]);
  });

  await t.test('discount lines are refused when optional, too large or out of range', async () => {
    const refused = async (lineItems, pattern, extra = {}) => {
      const result = await api('POST', '/quotes', { clientId: client.id, title: 'Refused', lineItems, ...extra });
      assert.equal(result.status, 400, JSON.stringify(result.data));
      assert.match(JSON.stringify(result.data), pattern);
    };
    await refused([line(), { name: 'Less', quantity: 1, unitPriceCents: -1000, optional: true }], /cannot be optional/);
    await refused(
      [
        { name: 'Small', quantity: 1, unitPriceCents: 1000 },
        { name: 'Less', quantity: 1, unitPriceCents: -2000 },
      ],
      /Discount line items exceed the other items/,
    );
    await refused([line(), { name: 'Less', quantity: 1, unitPriceCents: -100000001 }], /Validation failed/);
    await refused(
      [
        { name: 'Small', quantity: 1, unitPriceCents: 5000 },
        { name: 'Less', quantity: 1, unitPriceCents: -1000 },
      ],
      /Discount exceeds subtotal/,
      { discountCents: 4001 },
    );
    const invoice = await api('POST', '/invoices', {
      clientId: client.id,
      title: 'Refused',
      lineItems: [{ name: 'Less', quantity: 1, unitPriceCents: -1 }],
    });
    assert.equal(invoice.status, 400);
  });

  let job;
  await t.test(
    'the portal shows the discount line; approval and conversion carry it to the job and invoice',
    async () => {
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
      token = new URL(link.url).hash.replace('#token=', '');
      const shown = (await portal('GET', '/portal')).data.quotes.find((row) => row.id === quote.id);
      assert.deepEqual(
        shown.lineItems.map((item) => item.totalCents),
        [10000, 2000, -3000],
      );
      assert.equal(shown.totalCents, 9900);
      assert.equal(
        (
          await portal('POST', `/portal/quotes/${quote.id}/approve`, {
            name: 'Discount Client',
            expectedSentAt: shown.sentAt,
          })
        ).status,
        201,
      );
      const pdf = await api('GET', `/quotes/${quote.id}/pdf`);
      assert.equal(pdf.type, 'application/pdf', JSON.stringify(pdf.data).slice(0, 300));
      job = await ok('POST', `/quotes/${quote.id}/convert`, {});
      assert.deepEqual(totals(job), [9000, 0, 900, 9900]);
      assert.deepEqual(
        job.lineItems.map((item) => item.totalCents),
        [10000, 2000, -3000],
      );
      const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
      assert.deepEqual(totals(invoice), [9000, 0, 900, 9900]);
      assert.equal((await api('GET', `/invoices/${invoice.id}/pdf`)).type, 'application/pdf');
      const issued = await ok('POST', `/invoices/${invoice.id}/issue`, {});
      assert.equal(issued.status, 'ISSUED');
      await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 9900,
        method: 'CASH',
        idempotencyKey: key(),
      });
      assert.equal((await ok('GET', `/invoices/${invoice.id}`)).status, 'PAID');
    },
  );

  await t.test('jobs and standalone invoices take discount lines; a zero total is paid when sent', async () => {
    const direct = await ok('POST', '/jobs', { clientId: client.id, title: 'Direct job', lineItems: [line()] });
    const edited = await ok('PATCH', `/jobs/${direct.id}`, {
      lineItems: [line(), { name: 'Repeat client', quantity: 2, unitPriceCents: -1500 }],
    });
    assert.deepEqual(totals(edited), [17000, 0, 0, 17000]);
    const free = await ok('POST', '/invoices', {
      clientId: client.id,
      title: 'Warranty visit',
      lineItems: [
        { name: 'Repair', quantity: 1, unitPriceCents: 5000 },
        { name: 'Warranty', quantity: 1, unitPriceCents: -5000 },
      ],
      taxBps: 1800,
    });
    assert.deepEqual(totals(free), [0, 0, 0, 0]);
    assert.equal((await ok('POST', `/invoices/${free.id}/issue`, {})).status, 'PAID');
  });

  await t.test('a recurring visit price can include a discount line', async () => {
    const recurring = await ok('POST', '/jobs', {
      clientId: client.id,
      title: 'Weekly mowing',
      lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }],
    });
    const series = await ok('POST', `/jobs/${recurring.id}/recurrence`, {
      startAt: '2042-04-01T04:30:00Z',
      endAt: '2042-04-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 2,
      assignedUserIds: [],
    });
    await ok('PATCH', `/jobs/${recurring.id}/billing`, { basis: 'PER_VISIT' });
    const plan = await ok('GET', `/jobs/${recurring.id}/invoicing-plan`);
    await ok('PATCH', `/jobs/${recurring.id}/invoicing-plan`, { version: plan.version, mode: 'NONE' });
    const [first] = series.visits;
    await ok('PATCH', `/visits/${first.id}/pricing`, {
      lineItems: [
        { name: 'Mowing', quantity: 1, unitPriceCents: 5000 },
        { name: 'Rain delay credit', quantity: 1, unitPriceCents: -1000 },
      ],
      taxBps: 1000,
    });
    const pricing = await ok('GET', `/visits/${first.id}/pricing`);
    assert.deepEqual(
      pricing.lineItems.map((item) => item.totalCents),
      [5000, -1000],
    );
    await ok('PATCH', `/visits/${first.id}`, { status: 'COMPLETED' });
    const invoice = await ok('POST', `/jobs/${recurring.id}/billing-invoices`, {
      idempotencyKey: key(),
      visitIds: [first.id],
    });
    assert.deepEqual(totals(invoice), [4000, 0, 400, 4400]);
  });

  await t.test('the database rejects a quote whose tax ignores the discount line', async () => {
    const draft = await newQuote({ lineItems: mixed, taxBps: 1000 });
    await assert.rejects(
      db.$transaction((tx) => tx.quote.update({ where: { id: draft.id }, data: { taxCents: 700, totalCents: 9700 } })),
      /amounts do not equal its selected items/,
    );
    const item = draft.lineItems.find((row) => row.unitPriceCents < 0);
    await assert.rejects(
      db.quoteLineItem.update({ where: { id: item.id }, data: { optional: true } }),
      /QuoteLineItem_discount_line_check|violates check constraint/,
    );
    assert.deepEqual(totals(await ok('GET', `/quotes/${draft.id}`)), [9000, 0, 900, 9900]);
  });
});
