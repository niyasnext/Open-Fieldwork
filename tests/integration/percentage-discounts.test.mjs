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
const password = `Percentage-discount-verification-${randomUUID()}`;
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
    data: { name: `Percentage discount verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Percentage discount isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('pd-admin', 'ADMIN'),
    user('pd-office', 'OFFICE'),
    user('pd-field', 'FIELD'),
    user('pd-outsider', 'ADMIN', foreign.id),
    user('pd-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Percentage discount API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Percentage discount API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Percentage discount client ${suffix}`,
    email: `pd-${suffix}@example.invalid`,
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

const key = () => randomUUID();
const totals = (row) => [row.subtotalCents, row.discountCents, row.discountBps, row.taxCents, row.totalCents];

test('percentage discounts on quotes, jobs and invoices', async (t) => {
  let quote;
  await t.test('a quote stores a percentage and derives its cents', async () => {
    quote = await newQuote({
      lineItems: [{ name: 'Lawn renovation', quantity: 1, unitPriceCents: 30000 }],
      taxBps: 500,
      discountBps: 1500,
    });
    assert.deepEqual(totals(quote), [30000, 4500, 1500, 1275, 26775]);
    const fixed = await newQuote({
      lineItems: [{ name: 'Lawn renovation', quantity: 1, unitPriceCents: 30000 }],
      discountCents: 4500,
    });
    assert.deepEqual(totals(fixed), [30000, 4500, null, 0, 25500]);
    for (const discountBps of [0, 10001, 12.5])
      assert.equal(
        (await api('POST', '/quotes', { clientId: client.id, title: 'Bad', lineItems: [line()], discountBps })).status,
        400,
        String(discountBps),
      );
    // Editing the items moves the cents with the percentage; sending a fixed amount instead clears it.
    const body = { clientId: client.id, title: quote.title, taxBps: 500, discountBps: 1500 };
    const edited = await ok('PATCH', `/quotes/${quote.id}`, {
      ...body,
      lineItems: [{ name: 'Lawn renovation', quantity: 2, unitPriceCents: 30000 }],
    });
    assert.deepEqual(totals(edited), [60000, 9000, 1500, 2550, 53550]);
    const amount = await ok('PATCH', `/quotes/${quote.id}`, {
      clientId: client.id,
      title: quote.title,
      taxBps: 500,
      discountCents: 5000,
      lineItems: [{ name: 'Lawn renovation', quantity: 2, unitPriceCents: 30000 }],
    });
    assert.deepEqual(totals(amount), [60000, 5000, null, 2750, 57750]);
    quote = await ok('PATCH', `/quotes/${quote.id}`, {
      ...body,
      lineItems: [
        { name: 'Lawn renovation', quantity: 1, unitPriceCents: 30000 },
        { name: 'Edging', quantity: 1, unitPriceCents: 10000, optional: true, selected: false },
      ],
    });
    assert.deepEqual(totals(quote), [30000, 4500, 1500, 1275, 26775]);
  });

  await t.test(
    "the client's optional item choice moves the percentage discount; the accepted percentage is frozen",
    async () => {
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
      token = new URL(link.url).hash.replace('#token=', '');
      const shown = (await portal('GET', '/portal')).data.quotes.find((row) => row.id === quote.id);
      assert.equal(shown.discountBps, 1500);
      const edging = shown.lineItems.find((item) => item.name === 'Edging');
      const selection = await portal('POST', `/portal/quotes/${quote.id}/selection`, { selectedItemIds: [edging.id] });
      assert.equal(selection.status, 201);
      assert.deepEqual(totals(selection.data), [40000, 6000, 1500, 1700, 35700]);
      assert.equal(
        (
          await portal('POST', `/portal/quotes/${quote.id}/approve`, {
            name: 'Percentage Client',
            expectedSentAt: shown.sentAt,
          })
        ).status,
        201,
      );
      const version = await db.quoteVersion.findFirstOrThrow({ where: { quoteId: quote.id } });
      assert.deepEqual([version.snapshot.discountBps, version.snapshot.discountCents], [1500, 6000]);
      const lines = [
        { name: 'Lawn renovation', quantity: 1, unitPriceCents: 30000 },
        { name: 'Edging', quantity: 1, unitPriceCents: 10000, optional: true, selected: true },
      ];
      const sameCents = await api('PATCH', `/quotes/${quote.id}`, {
        clientId: client.id,
        title: quote.title,
        taxBps: 500,
        discountCents: 6000,
        lineItems: lines,
      });
      assert.equal(sameCents.status, 409, 'the same cents as a fixed amount changes the accepted terms');
      const kept = await ok('PATCH', `/quotes/${quote.id}`, {
        clientId: client.id,
        title: 'Renamed internally',
        taxBps: 500,
        discountBps: 1500,
        lineItems: lines,
      });
      assert.equal(kept.status, 'APPROVED');
      assert.ok((await ok('GET', `/quotes/${quote.id}`)).acceptance, 'unchanged terms keep the approval');
    },
  );

  let job;
  await t.test('conversion carries the percentage to the job and its invoice', async () => {
    job = await ok('POST', `/quotes/${quote.id}/convert`, {});
    assert.deepEqual(totals(job), [40000, 6000, 1500, 1700, 35700]);
    const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
    assert.deepEqual(totals(invoice), [40000, 6000, 1500, 1700, 35700]);
    assert.equal((await api('GET', `/invoices/${invoice.id}/pdf`)).type, 'application/pdf');
  });

  await t.test('job edits keep, replace or clear the percentage', async () => {
    const direct = await ok('POST', '/jobs', {
      clientId: client.id,
      title: 'Percentage job',
      lineItems: [{ name: 'Pruning', quantity: 1, unitPriceCents: 20000 }],
      discountBps: 2500,
    });
    assert.deepEqual(totals(direct), [20000, 5000, 2500, 0, 15000]);
    const kept = await ok('PATCH', `/jobs/${direct.id}`, {
      lineItems: [{ name: 'Pruning', quantity: 2, unitPriceCents: 20000 }],
    });
    assert.deepEqual(
      totals(kept),
      [40000, 10000, 2500, 0, 30000],
      'omitted: the percentage stays and follows the subtotal',
    );
    const amount = await ok('PATCH', `/jobs/${direct.id}`, { discountCents: 1000 });
    assert.deepEqual(totals(amount), [40000, 1000, null, 0, 39000], 'a fixed amount replaces it');
    const none = await ok('PATCH', `/jobs/${direct.id}`, { discountBps: 1000 });
    assert.deepEqual(totals(none), [40000, 4000, 1000, 0, 36000]);
  });

  await t.test('each recurring per-visit invoice takes the percentage of its own visits', async () => {
    const recurring = await ok('POST', '/jobs', {
      clientId: client.id,
      title: 'Weekly mowing',
      lineItems: [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }],
      discountBps: 1000,
    });
    const series = await ok('POST', `/jobs/${recurring.id}/recurrence`, {
      startAt: '2042-04-01T04:30:00Z',
      endAt: '2042-04-01T05:30:00Z',
      frequency: 'WEEKLY',
      occurrences: 3,
      assignedUserIds: [],
    });
    await ok('PATCH', `/jobs/${recurring.id}/billing`, { basis: 'PER_VISIT' });
    const plan = await ok('GET', `/jobs/${recurring.id}/invoicing-plan`);
    await ok('PATCH', `/jobs/${recurring.id}/invoicing-plan`, { version: plan.version, mode: 'NONE' });
    const [first, second, third] = series.visits;
    for (const visit of [first, second, third]) await ok('PATCH', `/visits/${visit.id}`, { status: 'COMPLETED' });
    const one = await ok('POST', `/jobs/${recurring.id}/billing-invoices`, {
      idempotencyKey: key(),
      visitIds: [first.id],
    });
    assert.deepEqual(totals(one), [5000, 500, 1000, 0, 4500]);
    const two = await ok('POST', `/jobs/${recurring.id}/billing-invoices`, {
      idempotencyKey: key(),
      visitIds: [second.id, third.id],
    });
    assert.deepEqual(totals(two), [10000, 1000, 1000, 0, 9000]);
  });

  await t.test('standalone invoices take a percentage and the database rejects inconsistent cents', async () => {
    const invoice = await ok('POST', '/invoices', {
      clientId: client.id,
      title: 'Standalone',
      lineItems: [{ name: 'Consultation', quantity: 3, unitPriceCents: 3333 }],
      discountBps: 3333,
    });
    assert.deepEqual(totals(invoice), [9999, 3333, 3333, 0, 6666]);
    const edited = await ok('PATCH', `/invoices/${invoice.id}`, {
      clientId: client.id,
      title: 'Standalone',
      lineItems: [{ name: 'Consultation', quantity: 3, unitPriceCents: 3333 }],
      discountBps: null,
      discountCents: 0,
    });
    assert.deepEqual(totals(edited), [9999, 0, null, 0, 9999]);
    await assert.rejects(
      () => db.invoice.update({ where: { id: invoice.id }, data: { discountBps: 5000 } }),
      /Invoice_discount_percent_check/,
    );
    assert.equal((await api('PATCH', `/jobs/${job.id}`, { discountBps: 1000 }, fieldCookie)).status, 403);
  });
});
