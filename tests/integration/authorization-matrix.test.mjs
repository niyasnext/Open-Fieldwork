// An authorization sweep over every documented API operation. Each operation is called without a
// session, by another company's administrator with this company's record ids, by a field user (with assigned and
// unassigned work), and by an office user on the Viewer preset. Outcomes are written to
// test-results/evidence/authorization-matrix.json and checked against the rules below.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Authorization-sweep-${randomUUID()}`;
const root = `http://127.0.0.1:${process.env.PORT}`,
  base = `${root}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  home,
  foreign,
  users;
const cookies = {},
  ids = {};
async function call(method, path, body, cookie, headers = {}) {
  const response = await fetch(path.startsWith('http') ? path : base + path, {
    method,
    redirect: 'manual',
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined || method === 'GET' ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type') ?? '' };
}
async function ok(method, path, body, cookie) {
  const result = await call(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 300)}`,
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

/** Money keys a field user must never receive (field crews see no prices). */
const moneyKey = /(Cents|Bps)$|^(price|cost|rate|total|subtotal|balance|amount)/i;
function moneyKeys(value, path = '') {
  if (Array.isArray(value)) return value.flatMap((item, index) => moneyKeys(item, `${path}[${index}]`));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => [
    ...(moneyKey.test(key) && item !== null && item !== undefined ? [`${path}.${key}`] : []),
    ...moneyKeys(item, `${path}.${key}`),
  ]);
}

/** Records of one company, keyed by the path segment that precedes their id; work is assigned to `fieldUser` if given. */
async function seed(company, cookie, fieldUser) {
  const assigned = fieldUser ? [fieldUser.id] : [];
  const client = await ok(
    'POST',
    '/clients',
    { name: `Sweep client ${company.name}`, email: `sweep-${randomUUID().slice(0, 6)}@example.invalid` },
    cookie,
  );
  const property = await ok(
    'POST',
    `/clients/${client.id}/properties`,
    { name: 'Sweep site', address: '7 Synthetic Way' },
    cookie,
  );
  const contact = await ok(
    'POST',
    `/clients/${client.id}/contacts`,
    { name: 'Sweep contact', email: `sweep-contact-${randomUUID().slice(0, 6)}@example.invalid` },
    cookie,
  );
  const request = await ok(
    'POST',
    '/requests',
    { clientId: client.id, propertyId: property.id, title: 'Sweep request' },
    cookie,
  );
  const assessment = await ok(
    'POST',
    `/requests/${request.id}/assessment`,
    { startAt: '2026-11-02T04:30:00.000Z', endAt: '2026-11-02T05:30:00.000Z', assignedUserIds: assigned },
    cookie,
  );
  const lines = [{ name: 'Sweep service', quantity: 1, unitPriceCents: 10000 }];
  const quote = await ok(
    'POST',
    '/quotes',
    { clientId: client.id, propertyId: property.id, title: 'Sweep quote', lineItems: lines },
    cookie,
  );
  const job = await ok(
    'POST',
    '/jobs',
    { clientId: client.id, propertyId: property.id, title: 'Sweep job', lineItems: lines },
    cookie,
  );
  const visit = await ok(
    'POST',
    `/jobs/${job.id}/visits`,
    { startAt: '2026-11-03T04:30:00.000Z', endAt: '2026-11-03T05:30:00.000Z', assignedUserIds: assigned },
    cookie,
  );
  const invoice = await ok(
    'POST',
    '/invoices',
    { clientId: client.id, title: 'Sweep invoice', lineItems: lines },
    cookie,
  );
  await ok('POST', `/invoices/${invoice.id}/issue`, {}, cookie);
  const payment = (
    await ok(
      'POST',
      `/invoices/${invoice.id}/payments`,
      { amountCents: 1000, method: 'CASH', idempotencyKey: randomUUID() },
      cookie,
    )
  ).payment;
  const deposit = await ok(
    'POST',
    `/clients/${client.id}/deposits`,
    { amountCents: 500, method: 'CASH', idempotencyKey: randomUUID() },
    cookie,
  );
  const product = await ok(
    'POST',
    '/products',
    { name: `Sweep product ${randomUUID().slice(0, 4)}`, type: 'SERVICE', unitPriceCents: 100 },
    cookie,
  );
  const tag = await ok('POST', '/tags', { name: `Sweep tag ${randomUUID().slice(0, 4)}` }, cookie);
  const leadSource = await ok('POST', '/lead-sources', { name: `Sweep source ${randomUUID().slice(0, 4)}` }, cookie);
  const tax = await ok('POST', '/taxes', { name: `Sweep tax ${randomUUID().slice(0, 4)}`, rateBps: 500 }, cookie);
  return {
    clients: client.id,
    properties: property.id,
    contacts: contact.id,
    requests: request.id,
    assessments: assessment.id,
    quotes: quote.id,
    jobs: job.id,
    visits: visit.id,
    invoices: invoice.id,
    payments: payment.id,
    deposits: deposit.id,
    products: product.id,
    tags: tag.id,
    'lead-sources': leadSource.id,
    taxes: tax.id,
    ...(fieldUser ? { users: fieldUser.id } : {}),
  };
}
/** A concrete path: each {param} becomes the record of the segment before it, or a well-formed unknown id. */
function concrete(template, records) {
  const parts = template.replace(/^\/api\/v1/, '').split('/');
  return parts
    .map((part, index) => {
      if (!/^\{.+\}$/.test(part)) return part;
      const owner = part === '{contactId}' ? 'contacts' : parts[index - 1];
      return records[owner] ?? `c${randomUUID().replaceAll('-', '').slice(0, 24)}`;
    })
    .join('/');
}

before(async () => {
  home = await db.company.create({ data: { name: `Sweep home ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' } });
  foreign = await db.company.create({
    data: { name: `Sweep foreign ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId) =>
    db.user.create({
      data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid`.toLowerCase() },
    });
  users = Object.fromEntries(
    await Promise.all(
      [
        ['admin', 'ADMIN', home.id],
        ['office', 'OFFICE', home.id],
        ['viewer', 'OFFICE', home.id],
        ['restricted', 'OFFICE', home.id],
        ['field', 'FIELD', home.id],
        ['outsider', 'ADMIN', foreign.id],
        ['outsiderField', 'FIELD', foreign.id],
      ].map(async ([key, role, companyId]) => [key, await user(`sweep-${key}`, role, companyId)]),
    ),
  );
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
    if (server.exitCode !== null) throw new Error(`Sweep API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Sweep API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' }, cookies.admin);
  ids.home = await seed(home, cookies.admin, users.field);
  ids.foreign = await seed(foreign, cookies.outsider, users.outsiderField);
  // Work of the same company that the field user is not assigned to.
  ids.unassigned = await seed(home, cookies.admin, null);
  // Work assigned to the name-and-address user, with a client and property of its own, and confidential details on
  // every client of the company that such a user must never receive.
  ids.restricted = await seed(home, cookies.admin, users.restricted);
  await db.client.update({ where: { id: ids.restricted.clients }, data: { name: `Assigned client ${suffix}` } });
  await db.property.update({
    where: { id: ids.restricted.properties },
    data: { address: `12 Assigned Lane ${suffix}`, city: 'Kochi', postalCode: '682001' },
  });
  await db.job.update({ where: { id: ids.restricted.jobs }, data: { title: `Assigned job ${suffix}` } });
  await db.client.updateMany({
    where: { companyId: home.id },
    data: {
      phone: `+91 98470 ${suffix.replace(/\D/g, '0').slice(0, 5).padEnd(5, '0')}`,
      notes: `Confidential client note ${suffix}`,
      billingAddress: `Billing sentinel ${suffix}`,
    },
  });
  await db.property.updateMany({
    where: { companyId: home.id },
    data: { accessNotes: `Gate code sentinel ${suffix}` },
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  for (const company of [home, foreign])
    if (company)
      await db.outboxEvent.updateMany({
        where: { companyId: company.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

// What a field user may read (field crew: own schedule, completing work, notes and photos, timers; no prices).
const fieldReads = new Set([
  'GET /health',
  'GET /auth/me',
  'GET /dashboard',
  'GET /team',
  // Everyone reads their own mentions feed (field users are mentioned on their jobs' notes).
  'GET /mentions',
  // Everyone reads (and saves) their own schedule settings.
  'GET /schedule-settings',
  // Everyone reads their own two-step sign-in status.
  'GET /account/mfa',
  // Whether maps are set up (and the browser map key, which is meant for browsers).
  'GET /maps/config',
  'GET /jobs',
  'GET /jobs/{id}',
  'GET /jobs/{id}/recurrence',
  'GET /jobs/{id}/attachments',
  'GET /jobs/{id}/checklists',
  'GET /visits',
  'GET /visits/{id}/checklists',
  'GET /visits/{id}/checklist-status',
  'GET /assessments',
  'GET /assessments/{id}/checklists',
  'GET /assessments/{id}/checklist-status',
  'GET /time-categories',
  'GET /time-settings',
  'GET /timers/active',
  'GET /time-entries',
  'GET /expenses',
  'GET /expense-options',
  'GET /expense-codes',
]);
// Money a field user may see: the company tax rate in their session, and the totals of expenses they recorded themselves.
const fieldMoney = { 'GET /auth/me': /^\.company\.taxBps$/, 'GET /expenses': /^\.(total|totals)/ };
// What an office user with "View client name and address only" reads (their own schedule, time and expenses, and
// the settings those screens need). Filled in from the first sweep and reviewed route by route.
const restrictedReads = new Set([
  'GET /health',
  'GET /auth/me',
  'GET /account/mfa',
  'GET /mentions',
  'GET /team',
  'GET /crews',
  'GET /dashboard',
  'GET /maps/config',
  // Their own schedule, time and expenses, and the settings those screens read.
  'GET /visits',
  'GET /schedule-settings',
  'GET /time-categories',
  'GET /time-settings',
  'GET /timers/active',
  'GET /time-entries',
  'GET /expenses',
  'GET /expense-options',
  'GET /expense-codes',
  'GET /checklist-templates',
  'GET /custom-fields',
  // Company settings and lists every office user reads; none holds client information, and prices are removed.
  'GET /settings',
  'GET /tags',
  'GET /lead-sources',
  'GET /products',
  'GET /payment-terms',
  'GET /statement-settings',
  'GET /invoicing-settings',
  'GET /email-templates',
  'GET /email-reply-to',
  'GET /reminder-settings',
  'GET /appointment-reminder-settings',
  'GET /job-follow-up-settings',
  'GET /chemical-tracking',
]);
// The company's default tax rate is a setting, not a price (field users receive it in their session too).
const restrictedMoney = {
  'GET /auth/me': /^\.company\.taxBps$/,
  'GET /settings': /^\.taxBps$/,
  'GET /expenses': /^\.(total|totals)/,
};

test('authorization sweep over every documented operation', async (t) => {
  const document = await (await fetch(`${root}/api/docs-json`)).json();
  const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
    Object.keys(methods)
      .filter((method) => ['get', 'post', 'patch', 'put', 'delete'].includes(method))
      .map((method) => ({ method: method.toUpperCase(), path })),
  );
  // Logout and login change the caller's own session; they are exercised by the auth tests instead.
  const swept = operations.filter(
    (operation) => !['/api/v1/auth/logout', '/api/v1/auth/login'].includes(operation.path),
  );
  const matrix = [];
  const withParams = (operation) => /\{/.test(operation.path);
  const key = (operation) => `${operation.method} ${operation.path.replace(/^\/api\/v1/, '')}`;

  await t.test('without a session only public routes answer', async () => {
    // Published request forms are public by design; an unknown link answers 404.
    // The follow-up survey page answers by its link alone; an unknown link answers 404.
    // The company's client hub sign-in page and its logo; an unknown address answers 404.
    // Asking for, checking and using a staff password reset link need no session.
    // The second sign-in step answers by its short-lived challenge from a correct password.
    const publicRoutes = new Set([
      'POST /auth/login/mfa',
      'POST /auth/password-reset',
      'POST /auth/password-reset/check',
      'POST /auth/password-reset/complete',
      'GET /public/client-hub/{key}',
      'GET /public/client-hub/{key}/logo',
      'POST /public/client-hub/{key}/sign-in',
      'GET /public/job-follow-ups/{token}',
      'POST /public/job-follow-ups/{token}',
      'GET /health',
      'GET /public/request-forms/{slug}',
      'GET /public/request-forms/{slug}/logo',
      'POST /public/request-forms/{slug}/submissions',
      'GET /public/request-forms/{slug}/availability',
      'POST /public/request-forms/{slug}/service-area',
      // Payment provider webhooks (each refused without a valid signature) and the simulated gateway's test checkout
      // (404 unless PAYMENTS_MODE=simulated).
      'POST /webhooks/payments/{provider}',
      'GET /public/test-checkout/{session}',
      'POST /public/test-checkout/{session}/complete',
      // A published form takes image uploads (each finished with its own token).
      'POST /public/request-forms/{slug}/images',
      'POST /public/request-forms/{slug}/images/{id}/complete',
      // A company's published legal documents.
      'GET /public/legal/{key}',
      'GET /public/legal/{key}/{slug}',
      // Amazon SNS messages with SES bounces and complaints (each refused without a valid SNS signature).
      'POST /webhooks/email/ses',
    ]);
    const unexpected = [];
    for (const operation of swept) {
      const result = await call(operation.method, concrete(operation.path, ids.home), {}, null);
      matrix.push({ operation: key(operation), caller: 'anonymous', status: result.status });
      // Portal routes authenticate with the portal link header instead of a staff session; both refuse first.
      if (!publicRoutes.has(key(operation)) && result.status !== 401)
        unexpected.push(`${key(operation)} ${result.status}`);
    }
    assert.deepEqual(unexpected, [], 'operations that answered without a session');
  });

  await t.test("another company's administrator never reaches these records", async () => {
    const unexpected = [];
    for (const operation of swept.filter(withParams)) {
      const result = await call(operation.method, concrete(operation.path, ids.home), {}, cookies.outsider);
      matrix.push({ operation: key(operation), caller: 'foreign admin', status: result.status });
      if (result.status < 400 || (operation.method === 'GET' && ![401, 403, 404].includes(result.status)))
        unexpected.push(`${key(operation)} ${result.status}`);
    }
    assert.deepEqual(unexpected, [], "operations that reached another company's records");
  });

  await t.test('field users read only assigned work, without prices', async () => {
    const reads = [],
      leaks = [],
      unassigned = [];
    for (const operation of swept.filter((operation) => operation.method === 'GET')) {
      const result = await call('GET', concrete(operation.path, ids.home), undefined, cookies.field);
      const leaked =
        result.status < 300 && result.type.includes('json')
          ? moneyKeys(result.data).filter((path) => !fieldMoney[key(operation)]?.test(path))
          : [];
      matrix.push({
        operation: key(operation),
        caller: 'field',
        status: result.status,
        ...(leaked.length ? { moneyKeys: leaked.slice(0, 5) } : {}),
      });
      if (result.status < 300) reads.push(key(operation));
      if (leaked.length) leaks.push(`${key(operation)} ${leaked.slice(0, 3).join(',')}`);
      if (withParams(operation) && fieldReads.has(key(operation))) {
        const other = await call('GET', concrete(operation.path, ids.unassigned), undefined, cookies.field);
        matrix.push({ operation: key(operation), caller: 'field (unassigned work)', status: other.status });
        if (![403, 404].includes(other.status)) unassigned.push(`${key(operation)} ${other.status}`);
      }
    }
    assert.deepEqual(reads.sort(), [...fieldReads].sort(), 'field users read exactly the expected routes');
    assert.deepEqual(leaks, [], 'money values in field responses');
    assert.deepEqual(unassigned, [], 'unassigned work readable by a field user');
    // Field users still add photos to their assigned job, but not to another job.
    assert.equal(
      (
        await call(
          'POST',
          `/jobs/${ids.home.jobs}/attachments`,
          { fileName: 'site.jpg', contentType: 'image/jpeg', size: 1024 },
          cookies.field,
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await call(
          'POST',
          `/jobs/${ids.unassigned.jobs}/attachments`,
          { fileName: 'site.jpg', contentType: 'image/jpeg', size: 1024 },
          cookies.field,
        )
      ).status,
      404,
    );
    // And notes on their assigned job.
    assert.equal(
      (
        await call(
          'POST',
          `/jobs/${ids.home.jobs}/notes`,
          { body: 'Gate was locked; client let us in.' },
          cookies.field,
        )
      ).status,
      201,
    );
    assert.equal(
      (await call('POST', `/jobs/${ids.unassigned.jobs}/notes`, { body: 'Not my job' }, cookies.field)).status,
      404,
    );
  });

  await t.test('office users with every work area off reach none of it', async () => {
    const { areasForPath } = require('../../apps/api/dist/common/permissions.js');
    const offUser = await db.user.create({
      data: {
        name: 'sweep-off',
        role: 'OFFICE',
        companyId: home.id,
        passwordHash: await hashPassword(password),
        email: `sweep-off-${suffix}@example.invalid`,
      },
    });
    const viewer = (await ok('GET', `/users/${offUser.id}/permissions`, undefined, cookies.admin)).presets.VIEWER;
    await ok(
      'PUT',
      `/users/${offUser.id}/permissions`,
      { permissions: { ...viewer, requests: 'NONE', quotes: 'NONE', jobs: 'NONE', invoices: 'NONE' } },
      cookies.admin,
    );
    const offCookie = await login(offUser);
    const reached = [];
    let checked = 0;
    for (const operation of swept) {
      if (!areasForPath(operation.path).length) continue;
      checked++;
      const result = await call(
        operation.method,
        concrete(operation.path, ids.home),
        operation.method === 'GET' ? undefined : {},
        offCookie,
      );
      matrix.push({ operation: key(operation), caller: 'office with every work area off', status: result.status });
      if (result.status !== 403) reached.push(`${key(operation)} ${result.status}`);
    }
    assert.ok(checked > 100, `only ${checked} operations belong to an area`);
    assert.deepEqual(reached, [], 'area operations that answered something other than 403');
    // Nested views of the same records stay empty.
    const detail = await ok('GET', `/clients/${ids.home.clients}`, undefined, offCookie);
    assert.deepEqual(
      [detail.requests, detail.quotes, detail.jobs, detail.invoices, detail.lifetimeValueCents],
      [[], [], [], [], null],
    );
    assert.deepEqual(Object.keys((await ok('GET', '/dashboard', undefined, offCookie)).stats), ['clients']);
  });

  await t.test(
    'office users with name and address only get the client name and service address of their assigned visits, nothing else',
    async () => {
      const viewer = (await ok('GET', `/users/${users.restricted.id}/permissions`, undefined, cookies.admin)).presets
        .VIEWER;
      // Choosing the level turns off what it rules out and says so; turning one of those back on is refused.
      const chosen = await ok(
        'PUT',
        `/users/${users.restricted.id}/permissions`,
        { permissions: { ...viewer, clients: 'NAME_ADDRESS', schedule: 'COMPLETE_OWN' } },
        cookies.admin,
      );
      assert.deepEqual(chosen.permissions, {
        ...viewer,
        clients: 'NAME_ADDRESS',
        requests: 'NONE',
        quotes: 'NONE',
        jobs: 'NONE',
        invoices: 'NONE',
        schedule: 'COMPLETE_OWN',
        timesheets: 'OWN',
        expenses: 'OWN',
        showPricing: false,
        payments: false,
        clientCommunications: false,
        filesAndMedia: false,
        notes: 'JOBS',
        menu: { ...viewer.menu, clients: false },
      });
      for (const label of [
        'Viewing requests',
        'Viewing jobs',
        'Show clients on the menu',
        'Show pricing',
        "Everyone's expenses",
        'Notes beyond jobs and visits',
      ])
        assert.ok(chosen.turnedOff.includes(label), label);
      const refused = await call(
        'PUT',
        `/users/${users.restricted.id}/permissions`,
        { permissions: { ...chosen.permissions, jobs: 'VIEW' } },
        cookies.admin,
      );
      assert.deepEqual(
        [refused.status, refused.data.message],
        [400, 'Viewing jobs needs View full client and property info'],
      );
      const restrictedDb = await db.user.findUniqueOrThrow({
        where: { id: users.restricted.id },
        select: { permissions: true },
      });
      assert.equal(restrictedDb.permissions.clients, 'NAME_ADDRESS');

      // What must never reach this user: other clients' names, any client's contact details, notes, billing address or access
      // notes, other properties' addresses, and the titles of quotes, invoices, requests and unassigned jobs.
      const clients = await db.client.findMany({ where: { companyId: home.id }, select: { email: true, phone: true } });
      const contacts = await db.clientContact.findMany({ where: { companyId: home.id }, select: { email: true } });
      const sentinels = [
        ...new Set(
          [
            ...clients.flatMap((client) => [client.email, client.phone]),
            ...contacts.map((contact) => contact.email),
            `Sweep client ${home.name}`,
            `Confidential client note ${suffix}`,
            `Billing sentinel ${suffix}`,
            `Gate code sentinel ${suffix}`,
            '7 Synthetic Way',
            'Sweep job',
            'Sweep quote',
            'Sweep invoice',
            'Sweep request',
          ].filter(Boolean),
        ),
      ];
      const reads = [],
        leaks = [];
      for (const operation of swept.filter((operation) => operation.method === 'GET')) {
        const result = await call('GET', concrete(operation.path, ids.restricted), undefined, cookies.restricted);
        const text = typeof result.data === 'string' ? result.data : JSON.stringify(result.data);
        const found = result.status < 300 ? sentinels.filter((value) => text.includes(value)) : [];
        const money =
          result.status < 300 && result.type.includes('json')
            ? moneyKeys(result.data).filter((path) => !restrictedMoney[key(operation)]?.test(path))
            : [];
        matrix.push({
          operation: key(operation),
          caller: 'office name and address only',
          status: result.status,
          ...(found.length || money.length ? { leaked: [...found, ...money].slice(0, 5) } : {}),
        });
        if (result.status < 300) reads.push(key(operation));
        if (found.length || money.length) leaks.push(`${key(operation)} ${[...found, ...money].slice(0, 3).join(',')}`);
      }
      assert.deepEqual(leaks, [], 'confidential values or money in responses to a name-and-address user');
      assert.deepEqual(
        reads.sort(),
        [...restrictedReads].sort(),
        'name-and-address users read exactly the expected routes',
      );

      // Their own schedule: the assigned visit only, with the client's name and the service address and nothing more.
      const visits = await ok('GET', '/visits', undefined, cookies.restricted);
      assert.deepEqual(
        visits.map((visit) => visit.id),
        [ids.restricted.visits],
      );
      assert.deepEqual(visits[0].job.client, { id: ids.restricted.clients, name: `Assigned client ${suffix}` });
      // With the service address's pin, when it has one (none here).
      assert.deepEqual(visits[0].job.property, {
        id: ids.restricted.properties,
        name: 'Sweep site',
        address: `12 Assigned Lane ${suffix}`,
        city: 'Kochi',
        postalCode: '682001',
        latitude: null,
        longitude: null,
        locationSource: null,
      });
      assert.equal(visits[0].job.title, `Assigned job ${suffix}`);
      assert.equal(visits[0].taxBps, undefined);
      assert.deepEqual(await ok('GET', '/visits?unscheduled=true', undefined, cookies.restricted), []);
      // Starting their assigned visit works and answers in the same shape; someone else's visit is not found; changing its time
      // needs "edit their own schedule".
      const started = await ok(
        'PATCH',
        `/visits/${ids.restricted.visits}`,
        { status: 'IN_PROGRESS' },
        cookies.restricted,
      );
      assert.deepEqual(
        [started.status, started.job.client, started.taxBps],
        ['IN_PROGRESS', { id: ids.restricted.clients, name: `Assigned client ${suffix}` }, undefined],
      );
      assert.equal(
        (await call('PATCH', `/visits/${ids.unassigned.visits}`, { status: 'IN_PROGRESS' }, cookies.restricted)).status,
        404,
      );
      assert.equal(
        (
          await call(
            'PATCH',
            `/visits/${ids.restricted.visits}`,
            { startAt: '2026-11-03T05:30:00.000Z', endAt: '2026-11-03T06:30:00.000Z' },
            cookies.restricted,
          )
        ).status,
        403,
      );
      // Their home shows the same visit in the same shape, and no client count or activity.
      const homePage = await ok('GET', '/dashboard', undefined, cookies.restricted);
      assert.deepEqual(
        [
          Object.keys(homePage.stats),
          homePage.upcomingVisits.map((visit) => visit.job.client),
          homePage.recentActivity,
        ],
        [['scheduledVisits'], [{ id: ids.restricted.clients, name: `Assigned client ${suffix}` }], []],
      );
      // A timer runs on their assigned visit, never on someone else's, and carries no cost.
      const elsewhere = await call(
        'POST',
        '/timers/start',
        { visitId: ids.unassigned.visits, idempotencyKey: randomUUID(), expectedActiveId: null },
        cookies.restricted,
      );
      assert.equal(elsewhere.status, 400, JSON.stringify(elsewhere.data).slice(0, 200));
      const timer = await ok(
        'POST',
        '/timers/start',
        { visitId: ids.restricted.visits, idempotencyKey: randomUUID(), expectedActiveId: null },
        cookies.restricted,
      );
      assert.deepEqual(
        [timer.entry.visitId, timer.entry.job.title, moneyKeys(timer)],
        [ids.restricted.visits, `Assigned job ${suffix}`, []],
      );
      await ok('POST', `/timers/${timer.entry.id}/stop`, { idempotencyKey: randomUUID() }, cookies.restricted);
      const entries = await ok('GET', '/time-entries', undefined, cookies.restricted);
      assert.deepEqual(
        [
          JSON.stringify(entries).includes(timer.entry.id),
          moneyKeys(entries).filter((path) => !/^\.(total|totals)/.test(path)),
        ],
        [true, []],
      );
      // Expenses are their own and general: no job is offered.
      assert.deepEqual((await ok('GET', '/expense-options', undefined, cookies.restricted)).jobs, []);
      // Routes the sweep reached without their query: with real records they are refused, or carry only their own work.
      for (const path of [
        `/notes?entityType=CLIENT&entityId=${ids.restricted.clients}`,
        `/notes?entityType=JOB&entityId=${ids.restricted.jobs}`,
        `/notes/mentionable?entityType=JOB&entityId=${ids.restricted.jobs}`,
        `/custom-fields/values?entityType=CLIENT&entityId=${ids.restricted.clients}`,
        `/custom-fields/values?entityType=PROPERTY&entityId=${ids.restricted.properties}`,
        `/email-recipients?kind=QUOTE&id=${ids.restricted.quotes}`,
        `/email-recipients?kind=JOB_FOLLOW_UP&id=${ids.restricted.jobs}`,
        `/email-attachments?kind=JOB&id=${ids.restricted.jobs}`,
      ]) {
        const result = await call('GET', path, undefined, cookies.restricted);
        assert.equal(result.status, 403, `${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 200)}`);
      }
      const range = 'from=2026-11-01T00:00:00.000Z&to=2026-11-10T00:00:00.000Z';
      const mine = await ok(
        'POST',
        '/schedule-tasks',
        {
          title: `Restricted task ${suffix}`,
          clientId: ids.restricted.clients,
          startAt: '2026-11-04T04:30:00.000Z',
          endAt: '2026-11-04T05:00:00.000Z',
          assignedUserIds: [users.restricted.id],
        },
        cookies.admin,
      );
      await ok(
        'POST',
        '/schedule-tasks',
        {
          title: `Other task ${suffix}`,
          clientId: ids.unassigned.clients,
          startAt: '2026-11-04T04:30:00.000Z',
          endAt: '2026-11-04T05:00:00.000Z',
          assignedUserIds: [users.field.id],
        },
        cookies.admin,
      );
      for (const path of [`/schedule-tasks?${range}`, `/schedule-events?${range}`, '/timesheets?date=2026-11-03']) {
        const result = await ok('GET', path, undefined, cookies.restricted);
        const text = JSON.stringify(result);
        // Durations (totalSeconds) are time, not money.
        assert.deepEqual(
          [
            sentinels.filter((value) => text.includes(value)),
            moneyKeys(result).filter((key) => !/^\.totals?$|Seconds$/.test(key)),
          ],
          [[], []],
          path,
        );
      }
      const tasks = await ok('GET', `/schedule-tasks?${range}`, undefined, cookies.restricted);
      assert.deepEqual(
        tasks.map((task) => [task.id, task.client]),
        [[mine[0]?.id ?? mine.id, { id: ids.restricted.clients, name: `Assigned client ${suffix}` }]],
      );
      // With "edit their own schedule" they add their own tasks, but a task they add names no client.
      await ok(
        'PUT',
        `/users/${users.restricted.id}/permissions`,
        { permissions: { ...chosen.permissions, schedule: 'EDIT_OWN' } },
        cookies.admin,
      );
      const task = {
        title: `Own task ${suffix}`,
        startAt: '2026-11-05T04:30:00.000Z',
        endAt: '2026-11-05T05:00:00.000Z',
        assignedUserIds: [users.restricted.id],
      };
      const named = await call(
        'POST',
        '/schedule-tasks',
        { ...task, clientId: ids.restricted.clients },
        cookies.restricted,
      );
      assert.deepEqual(
        [named.status, named.data.message],
        [403, 'View full client and property info permission required'],
      );
      assert.equal((await call('POST', '/schedule-tasks', task, cookies.restricted)).status, 201);
      assert.equal(
        (
          await call(
            'PATCH',
            `/schedule-tasks/${mine[0]?.id ?? mine.id}`,
            { clientId: ids.unassigned.clients },
            cookies.restricted,
          )
        ).status,
        403,
      );
      // Direct calls for their own client's record, property, job, request, quote and invoice are refused.
      for (const path of [
        `/clients/${ids.restricted.clients}`,
        `/properties/${ids.restricted.properties}`,
        `/jobs/${ids.restricted.jobs}`,
        `/requests/${ids.restricted.requests}`,
        `/quotes/${ids.restricted.quotes}`,
        `/invoices/${ids.restricted.invoices}`,
        '/clients',
        `/clients/${ids.restricted.clients}/files`,
        `/jobs/${ids.restricted.jobs}/attachments`,
        `/visits/${ids.restricted.visits}/checklists`,
      ]) {
        const result = await call('GET', path, undefined, cookies.restricted);
        assert.equal(result.status, 403, `${path}: ${result.status}`);
      }
      // And no change anywhere completes with an empty body; with valid bodies, client and record changes are refused.
      const changed = [];
      for (const operation of swept.filter((operation) => operation.method !== 'GET')) {
        const result = await call(operation.method, concrete(operation.path, ids.restricted), {}, cookies.restricted);
        matrix.push({
          operation: key(operation),
          caller: 'office name and address only (empty body)',
          status: result.status,
        });
        if (result.status < 300) changed.push(`${key(operation)} ${result.status}`);
      }
      assert.deepEqual(changed, [], 'changes a name-and-address user completed with an empty body');
      for (const [method, path, body] of [
        ['POST', '/clients', { name: `Restricted client ${suffix}` }],
        ['PATCH', `/clients/${ids.restricted.clients}`, { name: 'Renamed' }],
        ['POST', `/clients/${ids.restricted.clients}/properties`, { name: 'Another site', address: '1 Other Road' }],
        ['POST', `/jobs/${ids.restricted.jobs}/notes`, { body: 'Restricted note' }],
        [
          'POST',
          `/jobs/${ids.restricted.jobs}/attachments`,
          { fileName: 'site.jpg', contentType: 'image/jpeg', size: 1024 },
        ],
      ]) {
        const result = await call(method, path, body, cookies.restricted);
        assert.equal(
          result.status,
          403,
          `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 200)}`,
        );
      }
    },
  );

  await t.test('limited office users get the same refusal for every form of an address', async () => {
    const passwordHash = await hashPassword(password);
    const viewer = (await ok('GET', `/users/${users.viewer.id}/permissions`, undefined, cookies.admin)).presets.VIEWER;
    const limited = { 'name and address only': cookies.restricted };
    for (const [caller, changes] of Object.entries({
      'every work area and expenses off': {
        requests: 'NONE',
        quotes: 'NONE',
        jobs: 'NONE',
        invoices: 'NONE',
        expenses: 'NONE',
      },
      'clients off the menu': { menu: { ...viewer.menu, clients: false } },
    })) {
      const user = await db.user.create({
        data: {
          name: 'sweep-limited',
          role: 'OFFICE',
          companyId: home.id,
          passwordHash,
          email: `sweep-limited-${randomUUID().slice(0, 8)}@example.invalid`,
        },
      });
      await ok('PUT', `/users/${user.id}/permissions`, { permissions: { ...viewer, ...changes } }, cookies.admin);
      limited[caller] = await login(user);
    }
    const forms = {
      'capital letters': (path) =>
        path.replace(/[^/]+/g, (part) => (/^c[a-z0-9]{24}$/.test(part) ? part : part.toUpperCase())),
      'a slash at the end': (path) => `${path}/`,
    };
    const different = [];
    for (const [caller, cookie] of Object.entries(limited)) {
      let refused = 0;
      // Public pages need no session and limit how often one address asks.
      for (const operation of swept.filter((operation) => !operation.path.includes('/public/'))) {
        const path = `/api/v1${concrete(operation.path, ids.home)}`;
        const send = (address) =>
          call(operation.method, root + address, operation.method === 'GET' ? undefined : {}, cookie);
        const expected = await send(path);
        if (![403, 404].includes(expected.status)) continue;
        refused++;
        for (const [form, change] of Object.entries(forms)) {
          const result = await send(change(path));
          if (result.status !== expected.status || result.data.message !== expected.data.message)
            different.push(`${caller}: ${key(operation)} with ${form}: ${result.status}, not ${expected.status}`);
        }
      }
      assert.ok(refused > 20, `${caller}: only ${refused} operations refused`);
    }
    assert.deepEqual(different, []);
  });

  await t.test('office users on the Viewer preset cannot change records', async () => {
    const changed = [];
    for (const operation of swept.filter((operation) => operation.method !== 'GET')) {
      const result = await call(operation.method, concrete(operation.path, ids.home), {}, cookies.viewer);
      matrix.push({ operation: key(operation), caller: 'office viewer', status: result.status });
      if (result.status < 300) changed.push(`${key(operation)} ${result.status}`);
    }
    assert.deepEqual(changed, [], 'mutations a Viewer completed with an empty body');
    // With valid bodies the same routes are refused for permission, not validation.
    const probes = [
      ['POST', '/tags', { name: `Viewer tag ${suffix}` }],
      ['PATCH', `/tags/${ids.home.tags}`, { name: `Viewer rename ${suffix}` }],
      ['POST', '/lead-sources', { name: `Viewer source ${suffix}` }],
      ['PATCH', `/lead-sources/${ids.home['lead-sources']}`, { name: `Viewer source rename ${suffix}` }],
      ['POST', '/products', { name: `Viewer product ${suffix}`, type: 'SERVICE', unitPriceCents: 100 }],
      ['PATCH', `/products/${ids.home.products}`, { name: `Viewer product rename ${suffix}` }],
      ['DELETE', `/products/${ids.home.products}`, undefined],
      [
        'POST',
        `/jobs/${ids.home.jobs}/attachments`,
        { fileName: 'viewer.pdf', contentType: 'application/pdf', size: 100 },
      ],
      [
        'PATCH',
        `/visits/${ids.home.visits}`,
        { startAt: '2026-11-04T04:30:00.000Z', endAt: '2026-11-04T05:30:00.000Z' },
      ],
      ['PATCH', `/assessments/${ids.home.assessments}`, { instructions: 'Viewer note' }],
      ['POST', `/jobs/${ids.home.jobs}/notes`, { body: 'Viewer note' }],
      [
        'POST',
        `/jobs/${ids.home.jobs}/checklists`,
        { templateId: `c${randomUUID().replaceAll('-', '').slice(0, 24)}` },
      ],
      [
        'POST',
        `/visits/${ids.home.visits}/checklists`,
        { templateId: `c${randomUUID().replaceAll('-', '').slice(0, 24)}` },
      ],
      [
        'POST',
        `/assessments/${ids.home.assessments}/checklists`,
        { templateId: `c${randomUUID().replaceAll('-', '').slice(0, 24)}` },
      ],
      [
        'POST',
        `/checklist-instances/c${randomUUID().replaceAll('-', '').slice(0, 24)}/email`,
        { recipient: `viewer-${suffix}@example.invalid`, idempotencyKey: randomUUID() },
      ],
    ];
    for (const [method, path, body] of probes) {
      const result = await call(method, path, body, cookies.viewer);
      matrix.push({
        operation: `${method} ${path.replace(/c[a-z0-9]{24}/g, '{id}')}`,
        caller: 'office viewer (valid body)',
        status: result.status,
      });
      assert.equal(
        result.status,
        403,
        `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 200)}`,
      );
    }
    // An edit that names nothing is refused instead of being recorded as a change.
    assert.equal((await call('PATCH', `/visits/${ids.home.visits}`, {}, cookies.admin)).status, 400);
    assert.equal((await call('PATCH', `/assessments/${ids.home.assessments}`, {}, cookies.admin)).status, 400);
    // A crew lead (Manager preset) keeps these rights.
    assert.equal(
      (await call('PATCH', `/tags/${ids.home.tags}`, { name: `Manager rename ${suffix}` }, cookies.office)).status,
      200,
    );
    assert.equal(
      (await call('PATCH', `/products/${ids.home.products}`, { name: `Manager product ${suffix}` }, cookies.office))
        .status,
      200,
    );
  });

  mkdirSync('test-results/evidence', { recursive: true });
  const summary = Object.fromEntries(
    [...new Set(matrix.map((row) => row.caller))].map((caller) => [
      caller,
      matrix
        .filter((row) => row.caller === caller)
        .reduce((counts, row) => ({ ...counts, [row.status]: (counts[row.status] ?? 0) + 1 }), {}),
    ]),
  );
  writeFileSync(
    'test-results/evidence/authorization-matrix.json',
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        command: 'pnpm test:integration (tests/integration/authorization-matrix.test.mjs)',
        operations: swept.length,
        summary,
        matrix,
      },
      null,
      2,
    ) + '\n',
  );
});
