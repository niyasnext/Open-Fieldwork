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
const password = `Quote-options-verification-${randomUUID()}`;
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
  worker;
const delivered = [];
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
// The API process stamps availableAt with a different clock than this test process; claim no earlier than the stamp.
async function claimableAt(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  return new Date(Math.max(Date.now(), event.availableAt.getTime()));
}
const newClient = () =>
  ok('POST', '/clients', { name: `Options client ${key()}`, email: `options-${key()}@example.invalid` });
async function portalFor(client) {
  const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
  const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
  const call = (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
  return {
    call,
    ok: async (method, path, body) => {
      const result = await call(method, path, body);
      assert.ok(
        result.status >= 200 && result.status < 300,
        `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
      );
      return result.data;
    },
  };
}
// Base 100.00 (taxed), pressure wash 40.00 (optional, preselected, taxed), hedge edging 2 x 12.50 (optional, left out,
// tax exempt); 10% tax and a 5.00 discount that consumes included tax-exempt value first.
const scope = () => [
  { name: 'Base service', quantity: 1, unitPriceCents: 10000, unitCostCents: 4000 },
  { name: 'Pressure wash', quantity: 1, unitPriceCents: 4000, optional: true },
  { name: 'Hedge edging', quantity: 2, unitPriceCents: 1250, taxable: false, optional: true, selected: false },
];
const totals = (quote) => [quote.subtotalCents, quote.taxCents, quote.totalCents];
const byName = (quote, name) => quote.lineItems.find((item) => item.name === name);
const newQuote = (client, lineItems = scope(), extra = {}) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `Options quote ${key()}`,
    lineItems,
    taxBps: 1000,
    discountCents: 500,
    ...extra,
  });
const send = (quote) => ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
const sentAt = async (quote) => (await ok('GET', `/quotes/${quote.id}`)).sentAt;

before(async () => {
  company = await db.company.create({
    data: { name: `Quote options verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Quote options isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const users = await Promise.all([
    user('options-admin', 'ADMIN'),
    user('options-office', 'OFFICE'),
    user('options-field', 'FIELD'),
    user('options-outsider', 'ADMIN', foreignCompany.id),
  ]);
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
    if (server.exitCode !== null) throw new Error(`Quote options API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Quote options API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(users.map(login));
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

test('optional quote items', async (t) => {
  await t.test('staff mark items optional and totals count required and selected optional items only', async () => {
    const client = await newClient();
    const quote = await newQuote(client, scope(), {});
    assert.deepEqual(
      quote.lineItems.map((item) => [item.name, item.optional, item.selected, item.totalCents]),
      [
        ['Base service', false, true, 10000],
        ['Pressure wash', true, true, 4000],
        ['Hedge edging', true, false, 2500],
      ],
    );
    assert.deepEqual(
      totals(quote),
      [14000, 1350, 14850],
      'The excluded item is outside subtotal and tax; the discount reduces the taxable base when no exempt item is included',
    );
    const edited = await ok(
      'PATCH',
      `/quotes/${quote.id}`,
      {
        clientId: client.id,
        title: quote.title,
        lineItems: scope().map((item) => ({ ...item, selected: true })),
        taxBps: 1000,
        discountCents: 500,
      },
      officeCookie,
    );
    assert.deepEqual(
      totals(edited),
      [16500, 1400, 17400],
      'Including the exempt edging lets the discount consume it before the taxable base',
    );
    const restored = await ok('PATCH', `/quotes/${quote.id}`, {
      clientId: client.id,
      title: quote.title,
      lineItems: scope(),
      taxBps: 1000,
      discountCents: 500,
    });
    assert.deepEqual(totals(restored), [14000, 1350, 14850]);
    for (const lineItems of [
      [{ name: 'Base', quantity: 1, unitPriceCents: 100, selected: false }],
      [{ name: 'Base', quantity: 1, unitPriceCents: 100, optional: 'yes' }],
      [{ name: 'Base', quantity: 1, unitPriceCents: 100, packageId: 'x' }],
    ])
      assert.equal(
        (await api('POST', '/quotes', { clientId: client.id, title: 'Invalid', lineItems })).status,
        400,
        JSON.stringify(lineItems),
      );
    assert.equal(
      (
        await api('POST', '/quotes', {
          clientId: client.id,
          title: 'Over discount',
          lineItems: [{ name: 'Add-on', quantity: 1, unitPriceCents: 100, optional: true, selected: false }],
          discountCents: 1,
        })
      ).status,
      400,
      'The discount cannot exceed the included value',
    );
    assert.equal(
      (
        await api('POST', '/jobs', {
          clientId: client.id,
          title: 'Job',
          lineItems: [{ name: 'Item', quantity: 1, unitPriceCents: 100, optional: true }],
        })
      ).status,
      400,
      'Jobs have no optional items',
    );
    assert.equal(
      (
        await api('POST', '/invoices', {
          clientId: client.id,
          title: 'Invoice',
          lineItems: [{ name: 'Item', quantity: 1, unitPriceCents: 100, optional: true }],
        })
      ).status,
      400,
      'Invoices have no optional items',
    );
    assert.equal(
      (await api('POST', '/quotes', { clientId: client.id, title: 'Field', lineItems: scope() }, fieldCookie)).status,
      403,
    );
    const pdf = await api('GET', `/quotes/${quote.id}/pdf`);
    assert.equal(pdf.status, 200);
    assert.match(pdf.type, /application\/pdf/);
    await assert.rejects(
      db.$transaction(async (tx) => {
        await tx.quoteLineItem.update({ where: { id: byName(restored, 'Hedge edging').id }, data: { selected: true } });
      }),
      /Quote_selected_totals_check/,
      'The database rejects a selection whose quote totals were not recalculated',
    );
  });

  await t.test(
    'the client chooses optional items in the portal, the approval covers exactly that selection and conversion drops the rest',
    async () => {
      const client = await newClient(),
        other = await newClient();
      const quote = await newQuote(client),
        sent = await send(quote);
      const portal = await portalFor(client),
        otherPortal = await portalFor(other);
      const listed = (await portal.ok('GET', '/portal')).quotes.find((item) => item.id === quote.id);
      assert.deepEqual(
        listed.lineItems.map((item) => [item.optional, item.selected]),
        [
          [false, true],
          [true, true],
          [true, false],
        ],
      );
      assert.equal(
        listed.lineItems.some((item) => 'unitCostCents' in item),
        false,
        'Internal costs stay private',
      );
      const [baseItem, wash, edging] = ['Base service', 'Pressure wash', 'Hedge edging'].map((name) =>
        byName(sent, name),
      );
      const chosen = await portal.ok('POST', `/portal/quotes/${quote.id}/selection`, { selectedItemIds: [edging.id] });
      assert.deepEqual(
        chosen.lineItems.map((item) => item.selected),
        [true, false, true],
      );
      assert.deepEqual(totals(chosen), [12500, 1000, 13000]);
      const changes = () =>
        db.auditLog.findMany({
          where: { companyId: company.id, entityId: quote.id, action: 'quote.portal_selection_changed' },
        });
      assert.deepEqual(
        (await changes()).map((entry) => [
          entry.metadata.previousTotalCents,
          entry.metadata.totalCents,
          entry.metadata.selectedItemIds,
        ]),
        [[14850, 13000, [edging.id]]],
      );
      await portal.ok('POST', `/portal/quotes/${quote.id}/selection`, { selectedItemIds: [edging.id] });
      assert.equal((await changes()).length, 1, 'An unchanged selection records nothing');
      for (const body of [
        { selectedItemIds: [baseItem.id] },
        { selectedItemIds: ['unknown'] },
        { selectedItemIds: [edging.id, edging.id] },
        { selectedItemIds: [], extra: true },
        {},
      ])
        assert.equal(
          (await portal.call('POST', `/portal/quotes/${quote.id}/selection`, body)).status,
          400,
          JSON.stringify(body),
        );
      assert.equal(
        (await otherPortal.call('POST', `/portal/quotes/${quote.id}/selection`, { selectedItemIds: [] })).status,
        404,
        'Another client cannot see the quote',
      );
      assert.equal(
        (await api('POST', `/portal/quotes/${quote.id}/selection`, { selectedItemIds: [] }, null)).status,
        401,
      );
      assert.equal(
        (await api('PATCH', `/quotes/${quote.id}`, { clientId: client.id, title: quote.title, lineItems: scope() }))
          .status,
        409,
        'Staff cannot edit a sent quote',
      );
      await assert.rejects(
        db.quoteLineItem.update({ where: { id: wash.id }, data: { unitPriceCents: 1, totalCents: 1 } }),
        /cannot change while it is awaiting_response/,
        'Only the selection changes while a quote awaits a response',
      );
      const approved = await portal.ok('POST', `/portal/quotes/${quote.id}/approve`, {
        expectedSentAt: await sentAt(quote),
        name: 'Options Client',
        selectedItemIds: [wash.id],
      });
      assert.equal(approved.status, 'APPROVED');
      assert.deepEqual(
        approved.lineItems.map((item) => item.selected),
        [true, true, false],
      );
      assert.deepEqual(
        totals(approved),
        [14000, 1350, 14850],
        'The selection sent with the approval is applied in the same transaction',
      );
      const approval = await db.auditLog.findFirstOrThrow({
        where: { entityId: quote.id, action: 'quote.portal_approved' },
      });
      assert.deepEqual(approval.metadata.selectionChanged, {
        selectedItemIds: [wash.id],
        previousTotalCents: 13000,
        totalCents: 14850,
      });
      assert.equal(approval.metadata.quoteSnapshot.totalCents, 14850);
      assert.deepEqual(
        approval.metadata.quoteSnapshot.lineItems.map((item) => [item.name, item.optional, item.selected]),
        [
          ['Base service', false, true],
          ['Pressure wash', true, true],
          ['Hedge edging', true, false],
        ],
      );
      assert.equal(
        (await portal.call('POST', `/portal/quotes/${quote.id}/selection`, { selectedItemIds: [] })).status,
        409,
        'An approved selection is final',
      );
      await assert.rejects(
        db.$transaction(async (tx) => {
          await tx.quoteLineItem.update({ where: { id: edging.id }, data: { selected: true } });
          await tx.quote.update({
            where: { id: quote.id },
            data: { subtotalCents: 16500, taxCents: 1400, totalCents: 17400 },
          });
        }),
        /cannot change while it is approved/,
        'Prisma reports the trigger message (QuoteLineItem_locked_check) without its name',
      );
      const job = await ok('POST', `/quotes/${quote.id}/convert`, undefined, officeCookie);
      assert.deepEqual(
        job.lineItems.map((item) => [item.name, item.position, item.unitCostCents]),
        [
          ['Base service', 0, 4000],
          ['Pressure wash', 1, 0],
        ],
        'Selected optional items become regular job items; the excluded item is dropped',
      );
      assert.equal('optional' in job.lineItems[0], false);
      assert.deepEqual([job.subtotalCents, job.discountCents, job.taxCents, job.totalCents], [14000, 500, 1350, 14850]);
      const converted = await db.auditLog.findFirstOrThrow({
        where: { entityId: quote.id, action: 'quote.converted' },
      });
      assert.deepEqual(converted.metadata.excludedItemIds, [edging.id]);
      assert.equal((await ok('POST', `/quotes/${quote.id}/convert`)).id, job.id, 'Conversion stays idempotent');
    },
  );

  await t.test('an approval needs an included item and a selection cannot go below the discount', async () => {
    const client = await newClient(),
      portal = await portalFor(client);
    const tiers = await newQuote(
      client,
      [
        { name: 'Basic tier', quantity: 1, unitPriceCents: 3000, optional: true, selected: false },
        { name: 'Premium tier', quantity: 1, unitPriceCents: 6000, optional: true, selected: false },
      ],
      { taxBps: 0, discountCents: 0 },
    );
    assert.deepEqual(totals(tiers), [0, 0, 0], 'An all-optional quote may start with nothing selected');
    await send(tiers);
    assert.equal(
      (await api('POST', `/quotes/${tiers.id}/transition`, { action: 'approve' })).status,
      409,
      'Staff cannot record approval of an empty selection',
    );
    const empty = await portal.call('POST', `/portal/quotes/${tiers.id}/approve`, {
      expectedSentAt: await sentAt(tiers),
      name: 'Client',
      selectedItemIds: [],
    });
    assert.equal(empty.status, 409);
    assert.match(empty.data.message, /at least one item/);
    const premium = byName(tiers, 'Premium tier');
    assert.equal(
      (await portal.ok('POST', `/portal/quotes/${tiers.id}/selection`, { selectedItemIds: [premium.id] })).totalCents,
      6000,
    );
    const recorded = await ok('POST', `/quotes/${tiers.id}/transition`, { action: 'approve' }, officeCookie);
    assert.deepEqual(
      [recorded.status, recorded.totalCents],
      ['APPROVED', 6000],
      'Staff record approval of the client’s current selection',
    );
    const discounted = await newQuote(
      client,
      [
        { name: 'Lawn', quantity: 1, unitPriceCents: 3000, optional: true },
        { name: 'Beds', quantity: 1, unitPriceCents: 3000, optional: true },
      ],
      { taxBps: 0, discountCents: 4000 },
    );
    await send(discounted);
    const below = await portal.call('POST', `/portal/quotes/${discounted.id}/selection`, {
      selectedItemIds: [byName(discounted, 'Lawn').id],
    });
    assert.equal(below.status, 409);
    assert.match(below.data.message, /less than the quote's discount/);
    const unchanged = await db.quote.findUniqueOrThrow({ where: { id: discounted.id }, include: { lineItems: true } });
    assert.deepEqual(
      [unchanged.totalCents, unchanged.lineItems.every((item) => item.selected)],
      [2000, true],
      'A refused selection changes nothing',
    );
    assert.equal(
      (
        await portal.call('POST', `/portal/quotes/${discounted.id}/approve`, {
          expectedSentAt: await sentAt(discounted),
          name: 'Client',
          selectedItemIds: [],
        })
      ).status,
      409,
    );
    assert.equal((await db.quote.findUniqueOrThrow({ where: { id: discounted.id } })).status, 'AWAITING_RESPONSE');
  });

  await t.test('the quote email says the client can choose optional items', async () => {
    const client = await newClient(),
      quote = await newQuote(client);
    await send(quote);
    const event = await db.outboxEvent.findFirstOrThrow({
      where: { companyId: company.id, type: 'quote.send_requested', payload: { path: ['quoteId'], equals: quote.id } },
    });
    assert.equal(await worker.runOnce(await claimableAt(event.id), event.id), true);
    const message = delivered.find((item) => item.subject === `Quote #${quote.number} from ${company.name}`);
    assert.ok(message, 'The quote email was delivered to the test capture');
    assert.match(message.text, /Total: INR 148\.50/);
    assert.match(message.text, /This quote has 2 optional items you can include or leave out before approving/);
    assert.equal(
      (await api('GET', `/quotes/${quote.id}`, undefined, foreignCookie)).status,
      404,
      'Other companies cannot read the quote',
    );
  });
});
