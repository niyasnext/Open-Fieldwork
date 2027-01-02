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
const password = `Portal-preview-verification-${randomUUID()}`;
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
    data: { name: `Portal preview verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Portal preview isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('pp-admin', 'ADMIN'),
    user('pp-office', 'OFFICE'),
    user('pp-field', 'FIELD'),
    user('pp-outsider', 'ADMIN', foreign.id),
    user('pp-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Portal preview API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Portal preview API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Portal preview client ${suffix}`,
    email: `pp-${suffix}@example.invalid`,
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

const strip = (view) => {
  const { preview, ...rest } = view;
  return rest;
};

test('staff portal preview', async (t) => {
  let sentQuote, draftQuote, invoice;
  await t.test('staff see exactly what the client sees, without creating or changing a portal link', async () => {
    sentQuote = await newQuote();
    await ok('POST', `/quotes/${sentQuote.id}/transition`, { action: 'send' });
    draftQuote = await newQuote();
    invoice = await ok('POST', '/invoices', { clientId: client.id, title: 'Visit', lineItems: [line()] });
    await ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    token = new URL(link.url).hash.replace('#token=', '');
    const own = (await portal('GET', '/portal')).data;
    const before = await db.portalAccess.findMany({ where: { clientId: client.id }, orderBy: { createdAt: 'asc' } });
    const seen = await ok('GET', `/clients/${client.id}/portal-preview`);
    assert.equal(seen.preview, true);
    assert.deepEqual(strip(seen), own, 'the same view as the client’s own portal');
    assert.ok(!seen.quotes.some((quote) => quote.id === draftQuote.id), 'drafts stay hidden');
    assert.ok(!JSON.stringify(seen).includes('INTERNAL QUOTE'), 'internal titles never appear');
    assert.deepEqual(
      await db.portalAccess.findMany({ where: { clientId: client.id }, orderBy: { createdAt: 'asc' } }),
      before,
      'no link issued, rotated or revoked',
    );
    assert.equal((await portal('GET', '/portal')).status, 200, 'the client’s link still works');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'portal.previewed', entityId: client.id },
    });
    assert.equal(audit.actorId, users.admin.id);
  });

  await t.test(
    'Preview as client opens one quote or invoice, including a draft the client cannot see yet',
    async () => {
      const draft = await ok('GET', `/clients/${client.id}/portal-preview?document=${draftQuote.id}`);
      const shown = draft.quotes.find((quote) => quote.id === draftQuote.id);
      assert.deepEqual([shown.previewOnly, shown.status], [true, 'DRAFT']);
      assert.equal(draft.quotes.find((quote) => quote.id === sentQuote.id).previewOnly, undefined);
      assert.equal(
        (await ok('GET', `/clients/${client.id}/portal-preview?document=${invoice.id}`)).invoices.find(
          (row) => row.id === invoice.id,
        ).previewOnly,
        undefined,
      );
      const other = await ok('POST', '/clients', { name: `Other ${suffix}`, email: `other-${suffix}@example.invalid` });
      assert.equal(
        (await api('GET', `/clients/${other.id}/portal-preview?document=${draftQuote.id}`)).status,
        404,
        'another client’s document',
      );
      assert.equal((await api('GET', `/clients/${client.id}/portal-preview?extra=1`)).status, 400);
    },
  );

  await t.test('the portal and its preview say how to greet a client who has a first name and a company', async () => {
    const parts = { firstName: 'Asha', lastName: 'Rao', companyName: `Alder Tree Works ${suffix}` };
    for (const [companyNamePrimary, name] of [
      [true, parts.companyName],
      [false, 'Asha Rao'],
    ]) {
      const both = await ok('POST', '/clients', { ...parts, companyNamePrimary });
      const link = await ok('POST', `/clients/${both.id}/portal-access`, {});
      const own = await api('GET', '/portal', undefined, null, {
        'x-portal-token': new URL(link.url).hash.replace('#token=', ''),
      });
      assert.equal(own.status, 200);
      const seen = await ok('GET', `/clients/${both.id}/portal-preview`);
      for (const view of [own.data, seen])
        assert.deepEqual(
          [view.client.name, view.client.firstName, view.client.companyNamePrimary],
          [name, 'Asha', companyNamePrimary],
        );
    }
  });

  await t.test('a preview cannot act: the portal’s write endpoints need the client’s own link', async () => {
    for (const [path, body] of [
      [`/portal/quotes/${sentQuote.id}/approve`, { name: 'Staff' }],
      ['/portal/requests', { title: 'Staff request' }],
      [`/portal/quotes/${sentQuote.id}/request-changes`, { message: 'x' }],
    ]) {
      assert.equal((await api('POST', path, body, adminCookie)).status, 401, path);
    }
    assert.equal((await db.quote.findUniqueOrThrow({ where: { id: sentQuote.id } })).status, 'AWAITING_RESPONSE');
    assert.equal(await db.serviceRequest.count({ where: { clientId: client.id } }), 0);
  });

  await t.test(
    'office users who see prices may preview; field users, users without prices and other companies may not',
    async () => {
      assert.equal((await api('GET', `/clients/${client.id}/portal-preview`, undefined, officeCookie)).status, 200);
      assert.equal((await api('GET', `/clients/${client.id}/portal-preview`, undefined, fieldCookie)).status, 403);
      assert.equal((await api('GET', `/clients/${client.id}/portal-preview`, undefined, foreignCookie)).status, 404);
      await ok('PUT', `/users/${users.office.id}/permissions`, {
        permissions: {
          clients: 'VIEW',
          requests: 'VIEW',
          quotes: 'VIEW',
          jobs: 'VIEW',
          invoices: 'VIEW',
          schedule: 'VIEW_ALL',
          timesheets: 'OWN',
          showPricing: false,
          payments: false,
          jobCosting: false,
          reports: false,
          clientCommunications: false,
        },
      });
      try {
        assert.equal(
          (await api('GET', `/clients/${client.id}/portal-preview`, undefined, officeCookie)).status,
          403,
          'the portal is mostly prices',
        );
      } finally {
        await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
      }
    },
  );
});
