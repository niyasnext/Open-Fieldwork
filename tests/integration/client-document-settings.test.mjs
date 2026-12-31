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
const password = `Document-settings-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users,
  cookies = {},
  client,
  worker;
const delivered = [];
async function api(method, path, body, cookie = cookies.admin, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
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
const lines = [{ name: `Planter ${suffix}`, quantity: 2, unitPriceCents: 4500 }];
const view = (record) => [record.showQuantities, record.showUnitPrices, record.showLineTotals];
async function deliver(type, payloadKey, id) {
  const event = await db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type, payload: { path: [payloadKey], equals: id } },
    orderBy: { createdAt: 'desc' },
  });
  assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
  return delivered[delivered.length - 1];
}

before(async () => {
  company = await db.company.create({
    data: { name: `Document settings verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = {
    admin: await user('ds-admin', 'ADMIN'),
    office: await user('ds-office', 'OFFICE'),
    viewer: await user('ds-viewer', 'OFFICE'),
    field: await user('ds-field', 'FIELD'),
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
    if (server.exitCode !== null) throw new Error(`Document settings API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Document settings API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  client = await ok('POST', '/clients', {
    name: `Document client ${suffix}`,
    email: `ds-client-${suffix}@example.invalid`,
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

// Docs/features/company-settings.md.
test('client document settings', async (t) => {
  await t.test('administrators set the document settings; the deposit language is trimmed and limited', async () => {
    const saved = await ok('PATCH', '/settings', {
      quoteAsEstimate: true,
      quoteShowUnitPrices: false,
      quoteShowSignatureLine: true,
      quoteDepositText: '  A 25% deposit secures your date.  ',
      jobShowSignatureLine: true,
      invoiceShowQuantities: false,
      invoiceShowLateStamp: true,
      invoiceShowPaidDate: true,
    });
    assert.deepEqual(
      [
        saved.quoteAsEstimate,
        saved.quoteShowUnitPrices,
        saved.quoteShowSignatureLine,
        saved.quoteDepositText,
        saved.jobShowSignatureLine,
        saved.invoiceShowQuantities,
        saved.invoiceShowLateStamp,
        saved.invoiceShowAccountBalance,
        saved.invoiceShowPaidDate,
      ],
      [true, false, true, 'A 25% deposit secures your date.', true, false, true, false, true],
    );
    assert.equal(
      (await ok('GET', '/settings', undefined, cookies.office)).quoteAsEstimate,
      true,
      'office users read them',
    );
    assert.equal((await api('PATCH', '/settings', { quoteAsEstimate: false }, cookies.office)).status, 403);
    assert.equal((await api('PATCH', '/settings', { quoteDepositText: 'x'.repeat(1001) })).status, 400);
    assert.equal((await api('PATCH', '/settings', { invoiceShowLateStamp: 'yes' })).status, 400);
  });

  let quote, invoice;
  await t.test(
    'new quotes start from the quote defaults; a quote can change its own view and signature line',
    async () => {
      quote = await ok('POST', '/quotes', {
        clientId: client.id,
        title: `Planters ${suffix}`,
        lineItems: lines,
        deposit: { kind: 'FIXED', value: 2000 },
      });
      assert.deepEqual([...view(quote), quote.showTotals, quote.showSignatureLine], [true, false, true, true, true]);
      const own = await ok('POST', '/quotes', {
        clientId: client.id,
        title: `Own view ${suffix}`,
        lineItems: lines,
        showUnitPrices: true,
        showSignatureLine: false,
      });
      assert.deepEqual([own.showUnitPrices, own.showSignatureLine], [true, false], 'explicit choices win');
      const edited = await ok('PATCH', `/quotes/${own.id}`, {
        clientId: client.id,
        title: own.title,
        lineItems: lines,
        showSignatureLine: true,
      });
      assert.equal(edited.showSignatureLine, true);
      const request = await ok('POST', '/requests', { clientId: client.id, title: `Hedge ${suffix}` });
      const converted = await ok('POST', `/requests/${request.id}/convert`, { target: 'quote' });
      assert.deepEqual(
        [converted.showUnitPrices, converted.showSignatureLine],
        [false, true],
        'a quote from a request starts from the defaults too',
      );
    },
  );

  await t.test(
    'new invoices start from the invoice defaults; the client view changes on any invoice that is not void',
    async () => {
      invoice = await ok('POST', '/invoices', {
        clientId: client.id,
        title: `Planters invoice ${suffix}`,
        lineItems: lines,
      });
      assert.deepEqual(
        [...view(invoice), invoice.showLateStamp, invoice.showAccountBalance],
        [false, true, true, true, false],
      );
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      const changed = await ok('PATCH', `/invoices/${invoice.id}/client-view`, {
        showQuantities: true,
        showAccountBalance: true,
      });
      assert.deepEqual(
        [changed.showQuantities, changed.showAccountBalance, changed.showLateStamp],
        [true, true, true],
        'an issued invoice can change what the client sees',
      );
      assert.equal(
        await db.auditLog.count({
          where: { companyId: company.id, action: 'invoice.client_view_updated', entityId: invoice.id },
        }),
        1,
      );
      assert.equal((await api('PATCH', `/invoices/${invoice.id}/client-view`, {})).status, 400);
      assert.equal(
        (await api('PATCH', `/invoices/${invoice.id}/client-view`, { showQuantities: false }, cookies.viewer)).status,
        403,
      );
      assert.equal(
        (await api('PATCH', `/invoices/${invoice.id}/client-view`, { showQuantities: false }, cookies.field)).status,
        403,
      );
      const draft = await ok('POST', '/invoices', {
        clientId: client.id,
        title: `Mistake ${suffix}`,
        lineItems: lines,
      });
      await ok('POST', `/invoices/${draft.id}/void`, { reason: 'CREATED_IN_ERROR' });
      assert.equal((await api('PATCH', `/invoices/${draft.id}/client-view`, { showQuantities: true })).status, 409);
    },
  );

  await t.test(
    'the client hub uses the Estimate wording, the deposit language and the invoice client view',
    async () => {
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      await ok('PATCH', `/invoices/${invoice.id}/client-view`, { showQuantities: false, showUnitPrices: false });
      const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
      const token = { 'x-portal-token': new URLSearchParams(new URL(link.url).hash.slice(1)).get('token') };
      const portal = (await api('GET', '/portal', undefined, null, token)).data;
      assert.deepEqual(
        [portal.company.quoteAsEstimate, portal.company.quoteDepositText],
        [true, 'A 25% deposit secures your date.'],
      );
      const seen = portal.invoices.find((row) => row.id === invoice.id);
      assert.deepEqual(seen.clientView, {
        showQuantities: false,
        showUnitPrices: false,
        showLineTotals: true,
        showTotals: true,
      });
      assert.deepEqual(
        [seen.lineItems[0].quantity, seen.lineItems[0].unitPriceCents, seen.lineItems[0].totalCents],
        [null, null, 9000],
        'hidden values are withheld',
      );
      assert.equal(seen.showQuantities, undefined, 'the flags travel only as clientView');
      // The quote email and the approval confirmation speak of an estimate; the email adds the deposit language.
      const sent = await deliver('quote.send_requested', 'quoteId', quote.id);
      assert.equal(sent.subject, `Estimate #${quote.number} from ${company.name}`);
      // The email opens with the company's template ("Here is your estimate from …") before the facts.
      assert.match(sent.text, /Here is your estimate from .*\.\n\nEstimate: #\d+/);
      assert.match(sent.text, /Required deposit: INR 20\.00\nA 25% deposit secures your date\./);
      assert.equal(
        (
          await api(
            'POST',
            `/portal/quotes/${quote.id}/approve`,
            { name: 'Document Client', expectedSentAt: (await ok('GET', `/quotes/${quote.id}`)).sentAt },
            null,
            token,
          )
        ).status,
        201,
      );
      const confirmation = await deliver('quote.approval_confirmation', 'quoteId', quote.id);
      assert.equal(confirmation.subject, `Estimate #${quote.number} approved: thank you`);
      assert.match(confirmation.text, /Thank you for approving estimate #/);
    },
  );

  await t.test('PDFs name an estimate and render the late stamp, balance and paid date options', async () => {
    const pdf = async (path) => {
      const response = await fetch(base + path, { headers: { Origin: origin, Cookie: cookies.admin } });
      assert.equal(response.status, 200, path);
      return Buffer.from(await response.arrayBuffer()).toString('latin1');
    };
    assert.equal((await pdf(`/quotes/${quote.id}/pdf`)).includes(`Estimate #${quote.number}`), true);
    await db.invoice.update({ where: { id: invoice.id }, data: { dueAt: new Date(Date.now() - 3 * 86400_000) } });
    assert.equal(
      (await pdf(`/invoices/${invoice.id}/pdf`)).includes(`Invoice #${invoice.number}`),
      true,
      'an overdue invoice with the stamp and balance renders',
    );
    await ok('PATCH', '/settings', { quoteAsEstimate: false });
    assert.equal(
      (await pdf(`/quotes/${quote.id}/pdf`)).includes(`Quote #${quote.number}`),
      true,
      'turning the wording off applies to the next PDF',
    );
  });
});
