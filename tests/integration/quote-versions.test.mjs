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
const password = `Quote-version-verification-${randomUUID()}`;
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
  office;
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data = raw;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type') };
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
const newClient = () =>
  ok('POST', '/clients', { name: `Version client ${key()}`, email: `version-${key()}@example.invalid` });
const items = (price = 10000) => [
  { name: 'Patio restoration', quantity: 1, unitPriceCents: price, unitCostCents: 4000 },
  { name: 'Edging', quantity: 1, unitPriceCents: 2000, optional: true, selected: false },
];
const body = (client, quote, extra = {}) => ({
  clientId: client.id,
  title: quote?.title ?? `Version quote ${key()}`,
  description: 'Includes cleanup',
  lineItems: items(),
  taxBps: 1000,
  deposit: { kind: 'PERCENT', value: 2500 },
  ...extra,
});
const transition = (quote, action, cookie) => ok('POST', `/quotes/${quote.id}/transition`, { action }, cookie);
async function portalFor(client) {
  const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
  const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
  return (method, path, payload) => api(method, path, payload, null, { 'x-portal-token': token });
}
async function approvedViaPortal(client) {
  const quote = await ok('POST', '/quotes', body(client));
  const { sentAt } = await transition(quote, 'send');
  const portal = await portalFor(client);
  const approved = await portal('POST', `/portal/quotes/${quote.id}/approve`, {
    expectedSentAt: sentAt,
    name: 'Version Client',
    selectedItemIds: [quote.lineItems[1].id],
  });
  assert.equal(approved.status, 201);
  return { quote: await ok('GET', `/quotes/${quote.id}`), portal };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Quote version verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Quote version isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const users = await Promise.all([
    user('version-admin', 'ADMIN'),
    user('version-office', 'OFFICE'),
    user('version-field', 'FIELD'),
    user('version-outsider', 'ADMIN', foreignCompany.id),
  ]);
  office = users[1];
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
    if (server.exitCode !== null) throw new Error(`Quote version API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Quote version API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(users.map(login));
});
after(async () => {
  // This API runs with mail disabled, so its sends stay queued; cancel them so they never reach later suites' workers.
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

test('accepted quote versions', async (t) => {
  await t.test('a client answers only the version of the quote they were shown', async () => {
    const client = await newClient(),
      portal = await portalFor(client);
    const shown = async (quote) => (await portal('GET', '/portal')).data.quotes.find((row) => row.id === quote.id);
    const quote = await ok('POST', '/quotes', body(client, null, { lineItems: [items()[0]] }));
    await transition(quote, 'send');
    const first = await shown(quote);
    await transition(quote, 'request_changes');
    await ok('PATCH', `/quotes/${quote.id}`, body(client, quote, { lineItems: [items(90000)[0]] }));
    await transition(quote, 'send');
    const second = await shown(quote);
    assert.deepEqual([first.totalCents, second.totalCents], [11000, 99000]);
    const answers = (expectedSentAt) => [
      ['approve', { name: 'Version Client', expectedSentAt }],
      ['request-changes', { message: 'Please start in May', expectedSentAt }],
    ];
    for (const [action, payload] of answers(first.sentAt)) {
      const refused = await portal('POST', `/portal/quotes/${quote.id}/${action}`, payload);
      assert.deepEqual([refused.status, refused.data.code], [409, 'QUOTE_UPDATED'], action);
      assert.match(refused.data.message, /updated after you opened it/);
    }
    // The version is always named; leaving it out is refused.
    for (const [action, payload] of answers(undefined))
      assert.equal((await portal('POST', `/portal/quotes/${quote.id}/${action}`, payload)).status, 400, action);
    const stored = await ok('GET', `/quotes/${quote.id}`);
    assert.deepEqual([stored.status, stored.changeRequest, stored.versions.length], ['AWAITING_RESPONSE', null, 0]);
    const [[, approval]] = answers(second.sentAt);
    const approved = await portal('POST', `/portal/quotes/${quote.id}/approve`, approval);
    assert.deepEqual([approved.status, approved.data.status, approved.data.totalCents], [201, 'APPROVED', 99000]);
  });

  await t.test('every approval stores the accepted terms as an immutable version', async () => {
    const client = await newClient();
    const { quote } = await approvedViaPortal(client);
    assert.equal(quote.status, 'APPROVED');
    assert.equal(quote.acceptanceRemoved, false);
    assert.deepEqual(
      [quote.acceptance.version, quote.acceptance.acceptanceMethod, quote.acceptance.typedName],
      [1, 'PORTAL_TYPED_NAME', 'Version Client'],
    );
    const stored = await db.quoteVersion.findFirstOrThrow({ where: { quoteId: quote.id } });
    assert.deepEqual(
      [stored.snapshot.totalCents, stored.snapshot.depositCents, stored.snapshot.description],
      [13200, 3300, 'Includes cleanup'],
      'The selection made with the approval is what was accepted',
    );
    assert.deepEqual(
      stored.snapshot.lineItems.map((line) => [line.name, line.selected]),
      [
        ['Patio restoration', true],
        ['Edging', true],
      ],
    );
    const recorded = await ok('POST', '/quotes', body(client));
    await transition(recorded, 'send');
    await transition(recorded, 'approve', officeCookie);
    const staff = await ok('GET', `/quotes/${recorded.id}`);
    assert.deepEqual([staff.acceptance.acceptanceMethod, staff.acceptance.typedName], ['STAFF_RECORDED', null]);
    assert.equal((await db.quoteVersion.findFirstOrThrow({ where: { quoteId: recorded.id } })).acceptedById, office.id);
  });

  await t.test(
    'editing accepted terms needs acknowledgement, keeps the approved status and supersedes the acceptance',
    async () => {
      const client = await newClient(),
        other = await newClient();
      const { quote, portal } = await approvedViaPortal(client);
      const renamed = await ok(
        'PATCH',
        `/quotes/${quote.id}`,
        body(client, quote, {
          title: 'Renamed after approval',
          lineItems: quote.lineItems.map(
            ({ name, quantity, unitPriceCents, unitCostCents, taxable, optional, selected }) => ({
              name,
              quantity: Number(quantity),
              unitPriceCents,
              unitCostCents,
              taxable,
              optional,
              selected,
            }),
          ),
        }),
      );
      assert.equal(renamed.title, 'Renamed after approval');
      assert.equal(
        (await ok('GET', `/quotes/${quote.id}`)).acceptance.version,
        1,
        'A title change keeps the acceptance',
      );
      const { description: _, ...untouched } = body(client, quote, {
        title: 'Renamed after approval',
        lineItems: renamed.lineItems.map((item) => ({ ...items()[item.position], selected: item.selected })),
      });
      const kept = await ok('PATCH', `/quotes/${quote.id}`, untouched);
      assert.equal(kept.description, 'Includes cleanup');
      assert.equal(
        (await ok('GET', `/quotes/${quote.id}`)).acceptance.version,
        1,
        'A description that was not sent is not a change',
      );
      const revised = body(client, quote, { title: 'Renamed after approval', lineItems: items(11000) });
      const refused = await api('PATCH', `/quotes/${quote.id}`, revised);
      assert.equal(refused.status, 409);
      assert.match(refused.data.message, /removes the client's approval/);
      assert.equal(
        (await api('PATCH', `/quotes/${quote.id}`, { ...revised, clientId: other.id, acknowledgeApprovalChange: true }))
          .status,
        409,
        'An approved quote keeps its client',
      );
      for (const [cookie, status] of [
        [fieldCookie, 403],
        [foreignCookie, 404],
      ])
        assert.equal(
          (await api('PATCH', `/quotes/${quote.id}`, { ...revised, acknowledgeApprovalChange: true }, cookie)).status,
          status,
        );
      const edited = await ok(
        'PATCH',
        `/quotes/${quote.id}`,
        { ...revised, acknowledgeApprovalChange: true },
        officeCookie,
      );
      assert.deepEqual(
        [edited.status, edited.totalCents],
        ['APPROVED', 12100],
        'editing does not remove the Approved status',
      );
      const detail = await ok('GET', `/quotes/${quote.id}`);
      assert.deepEqual(
        [detail.acceptanceRemoved, detail.acceptance, detail.versions.map((row) => [row.version, !!row.supersededAt])],
        [true, null, [[1, true]]],
      );
      const audits = await db.auditLog.findMany({
        where: { entityId: quote.id, action: { in: ['quote.acceptance_superseded', 'quote.revised_after_approval'] } },
        orderBy: { createdAt: 'asc' },
      });
      assert.deepEqual(
        audits.map((row) => row.action),
        ['quote.acceptance_superseded', 'quote.revised_after_approval'],
      );
      assert.deepEqual(
        [audits[1].metadata.totalBefore, audits[1].metadata.totalAfter, audits[1].metadata.supersededVersion],
        [13200, 12100, 1],
      );
      const versionId = detail.versions[0].id;
      const pdf = await api('GET', `/quotes/${quote.id}/versions/${versionId}/pdf`);
      assert.equal(pdf.status, 200);
      assert.match(pdf.type, /application\/pdf/);
      assert.equal(
        (await api('GET', `/quotes/${quote.id}/versions/${versionId}/pdf`, undefined, fieldCookie)).status,
        403,
      );
      assert.equal(
        (await api('GET', `/quotes/${quote.id}/versions/${versionId}/pdf`, undefined, foreignCookie)).status,
        404,
      );
      const shown = (await portal('GET', '/portal')).data.quotes.find((row) => row.id === quote.id);
      assert.deepEqual(
        [shown.status, shown.versions.length, shown.totalCents],
        ['APPROVED', 0, 12100],
        'The portal sees an approved quote without a standing acceptance',
      );
      // Ask for approval again and let the client accept the revised terms.
      const asked = await ok('POST', `/quotes/${quote.id}/transition`, { action: 'request_reapproval' }, officeCookie);
      assert.equal(asked.status, 'AWAITING_RESPONSE');
      assert.equal(
        await db.outboxEvent.count({
          where: {
            companyId: company.id,
            type: 'quote.send_requested',
            payload: { path: ['quoteId'], equals: quote.id },
          },
        }),
        2,
        'The revised quote is sent again',
      );
      const again = await portal('POST', `/portal/quotes/${quote.id}/approve`, {
        expectedSentAt: asked.sentAt,
        name: 'Version Client',
      });
      assert.equal(again.status, 201);
      const final = await ok('GET', `/quotes/${quote.id}`);
      assert.deepEqual(
        [final.acceptance.version, final.versions.map((row) => [row.version, !!row.supersededAt])],
        [
          2,
          [
            [2, false],
            [1, true],
          ],
        ],
      );
      assert.equal(
        (await db.quoteVersion.findFirstOrThrow({ where: { quoteId: quote.id, version: 2 } })).snapshot.totalCents,
        12100,
      );
    },
  );

  await t.test(
    're-approval needs a removed acceptance; converted quotes and recorded deposits limit revisions; the database freezes accepted terms',
    async () => {
      const client = await newClient();
      const { quote } = await approvedViaPortal(client);
      assert.equal(
        (await api('POST', `/quotes/${quote.id}/transition`, { action: 'request_reapproval' })).status,
        409,
        'A standing acceptance is not withdrawn by status',
      );
      await ok('POST', `/quotes/${quote.id}/deposits`, { amountCents: 9000, method: 'CASH', idempotencyKey: key() });
      assert.equal(
        (
          await api('PATCH', `/quotes/${quote.id}`, {
            ...body(client, quote, { lineItems: [{ name: 'Smaller', quantity: 1, unitPriceCents: 8000 }] }),
            acknowledgeApprovalChange: true,
          })
        ).status,
        409,
        'The total cannot fall below recorded deposits',
      );
      assert.equal(
        (await ok('GET', `/quotes/${quote.id}`)).acceptance.version,
        1,
        'A refused revision leaves the acceptance standing',
      );
      const line = await db.quoteLineItem.findFirstOrThrow({ where: { quoteId: quote.id, position: 0 } });
      await assert.rejects(
        db.quoteLineItem.update({ where: { id: line.id }, data: { unitCostCents: 1 } }),
        /cannot change while it is approved/,
      );
      await assert.rejects(
        db.quote.update({ where: { id: quote.id }, data: { description: 'Quietly changed' } }),
        /accepted terms of quote/,
      );
      await assert.rejects(
        db.quoteVersion.delete({
          where: { id: (await db.quoteVersion.findFirstOrThrow({ where: { quoteId: quote.id } })).id },
        }),
        /never deleted/,
      );
      await ok('POST', `/quotes/${quote.id}/convert`);
      assert.equal(
        (await api('PATCH', `/quotes/${quote.id}`, { ...body(client, quote), acknowledgeApprovalChange: true })).status,
        409,
        'Converted quotes are not revised',
      );
      assert.equal(
        (await ok('GET', `/quotes/${quote.id}`)).acceptance.version,
        1,
        'Conversion keeps the accepted version',
      );
    },
  );
});
