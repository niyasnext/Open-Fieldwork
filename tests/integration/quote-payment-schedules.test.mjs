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
const password = `Quote-schedule-verification-${randomUUID()}`;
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
    data: { name: `Quote schedule verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Quote schedule isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('qs-admin', 'ADMIN'),
    user('qs-office', 'OFFICE'),
    user('qs-field', 'FIELD'),
    user('qs-outsider', 'ADMIN', foreign.id),
    user('qs-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Quote schedule API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Quote schedule API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Quote schedule client ${suffix}`,
    email: `qs-${suffix}@example.invalid`,
  });
  const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
  token = new URL(link.url).hash.replace('#token=', '');
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  // Quote sends queue local test-mailbox events; leave none pending for other suites.
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

// Quote payment schedules: the contract in docs/features/progress-invoicing.md.
const key = () => randomUUID();
const rows = (...items) => items.map(([description, value]) => ({ description, value }));
const scheduleOf = (id) => ok('GET', `/quotes/${id}/payment-schedule`);
const setSchedule = (id, body, cookie) => ok('PUT', `/quotes/${id}/payment-schedule`, body, cookie);
const lines = () => [
  { name: 'Deck build', quantity: 1, unitPriceCents: 80000 },
  { name: 'Railings', quantity: 1, unitPriceCents: 20000 },
  { name: 'Lighting', quantity: 1, unitPriceCents: 10000, optional: true, selected: true },
];
const newQuote1 = (extra = {}) => newQuote({ title: `Deck quote ${key().slice(0, 6)}`, lineItems: lines(), ...extra });
const transition = (id, action) => ok('POST', `/quotes/${id}/transition`, { action });
const edit = (quote, extra = {}) =>
  api('PATCH', `/quotes/${quote.id}`, { clientId: client.id, title: quote.title, lineItems: lines(), ...extra });

test('quote payment schedules', async (t) => {
  let quote, schedule;
  await t.test(
    'a quote gets a schedule that adds up to 100% or its total; the first installment can be the deposit',
    async () => {
      quote = await newQuote1();
      assert.equal(quote.totalCents, 110000);
      assert.deepEqual((await scheduleOf(quote.id)).scheduled, false);
      const invalid = [
        [{ kind: 'PERCENT', installments: rows(['Deposit', 3000], ['Final', 6000]) }, 400, /90%, not 100%/],
        [{ kind: 'FIXED', installments: rows(['Deposit', 30000], ['Final', 70000]) }, 400, /not the quote total/],
        [{ kind: 'PERCENT', installments: rows(['Only', 10000]) }, 400],
        [{ kind: 'PERCENT', installments: rows(['A', 5000], ['B', 5000]), extra: 1 }, 400],
      ];
      for (const [body, status, message] of invalid) {
        const result = await api('PUT', `/quotes/${quote.id}/payment-schedule`, body);
        assert.equal(result.status, status, JSON.stringify(body));
        if (message) assert.match(result.data.message, message);
      }
      const body = { kind: 'PERCENT', installments: rows(['A', 5000], ['B', 5000]) };
      for (const [cookie, status] of [
        [fieldCookie, 403],
        [null, 401],
        [foreignCookie, 404],
      ]) {
        assert.equal((await api('PUT', `/quotes/${quote.id}/payment-schedule`, body, cookie)).status, status);
        assert.equal((await api('GET', `/quotes/${quote.id}/payment-schedule`, undefined, cookie)).status, status);
      }
      schedule = await setSchedule(
        quote.id,
        {
          kind: 'PERCENT',
          installments: rows(['Deposit', 2500], ['Framing', 2500], ['Final payment', 5000]),
          firstIsDeposit: true,
        },
        officeCookie,
      );
      assert.deepEqual(
        schedule.installments.map((row) => [row.position, row.description, row.value, row.amountCents, row.deposit]),
        [
          [1, 'Deposit', 2500, 27500, true],
          [2, 'Framing', 2500, 27500, false],
          [3, 'Final payment', 5000, 55000, false],
        ],
      );
      const detail = await ok('GET', `/quotes/${quote.id}`);
      assert.deepEqual(
        [detail.scheduleDeposit, detail.depositKind, detail.depositValue, detail.depositCents],
        [true, 'PERCENT', 2500, 27500],
        'the first installment is the required deposit',
      );
      assert.ok(
        await db.auditLog.findFirst({
          where: { companyId: company.id, entityId: quote.id, action: 'quote.payment_schedule_set' },
        }),
      );
    },
  );

  await t.test(
    'quote edits keep the schedule: amounts follow the total and the deposit stays its first installment',
    async () => {
      const refused = await edit(quote, { deposit: { kind: 'FIXED', value: 10000 } });
      assert.equal(refused.status, 409);
      assert.match(refused.data.message, /first installment/);
      const grown = await edit(quote, {
        lineItems: [...lines(), { name: 'Steps', quantity: 1, unitPriceCents: 10000 }],
        deposit: { kind: 'PERCENT', value: 2500 },
      });
      assert.equal(grown.status, 200, JSON.stringify(grown.data));
      assert.deepEqual([grown.data.totalCents, grown.data.depositCents], [120000, 30000]);
      assert.deepEqual(
        (await scheduleOf(quote.id)).installments.map((row) => row.amountCents),
        [30000, 30000, 60000],
      );
      quote = grown.data;
    },
  );

  await t.test(
    'fixed amounts: the last installment takes the rest, and the quote cannot drop below the others',
    async () => {
      const fixed = await newQuote1();
      await setSchedule(fixed.id, { kind: 'FIXED', installments: rows(['Deposit', 40000], ['Balance', 70000]) });
      const smaller = await edit(fixed, { lineItems: [{ name: 'Deck build', quantity: 1, unitPriceCents: 60000 }] });
      assert.equal(smaller.status, 200);
      assert.deepEqual(
        (await scheduleOf(fixed.id)).installments.map((row) => row.amountCents),
        [40000, 20000],
        'the balance shrinks with the total',
      );
      const tooSmall = await edit(fixed, { lineItems: [{ name: 'Deck build', quantity: 1, unitPriceCents: 40000 }] });
      assert.equal(tooSmall.status, 409);
      assert.match(tooSmall.data.message, /payment schedule/);
      // The client's optional choices are held to the same rule in the portal.
      const optional = await newQuote1();
      await setSchedule(optional.id, { kind: 'FIXED', installments: rows(['Deposit', 100000], ['Balance', 10000]) });
      await transition(optional.id, 'send');
      const choice = await portal('POST', `/portal/quotes/${optional.id}/selection`, { selectedItemIds: [] });
      assert.equal(choice.status, 409);
      assert.match(choice.data.message, /payment schedule/);
    },
  );

  await t.test("the client hub shows the schedule with the quote, following the client's choices", async () => {
    await transition(quote.id, 'send');
    const shown = (await portal('GET', '/portal')).data.quotes.find((row) => row.id === quote.id);
    assert.deepEqual(
      [
        shown.quoteSchedule.firstIsDeposit,
        shown.quoteSchedule.installments.map((row) => [row.description, row.amountCents, row.deposit]),
      ],
      [
        true,
        [
          ['Deposit', 30000, true],
          ['Framing', 30000, false],
          ['Final payment', 60000, false],
        ],
      ],
    );
    assert.equal(shown.installments, undefined, 'raw rows are not sent');
    const optionalLine = shown.lineItems.find((line) => line.optional);
    const chosen = await portal('POST', `/portal/quotes/${quote.id}/selection`, { selectedItemIds: [] });
    assert.equal(chosen.status, 201, JSON.stringify(chosen.data));
    assert.deepEqual(
      chosen.data.quoteSchedule.installments.map((row) => row.amountCents),
      [27500, 27500, 55000],
      'leaving out the lighting moves every installment',
    );
    await portal('POST', `/portal/quotes/${quote.id}/selection`, { selectedItemIds: [optionalLine.id] });
    const sent = await api('PUT', `/quotes/${quote.id}/payment-schedule`, {
      kind: 'PERCENT',
      installments: rows(['A', 5000], ['B', 5000]),
    });
    assert.equal(sent.status, 409, 'a sent quote keeps its schedule');
    const pdf = await api('GET', `/quotes/${quote.id}/pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.type, 'application/pdf');
  });

  await t.test('the schedule is an accepted term: changing it after approval needs acknowledgement', async () => {
    await transition(quote.id, 'approve');
    const accepted = await db.quoteVersion.findFirstOrThrow({ where: { quoteId: quote.id, supersededAt: null } });
    assert.deepEqual(
      [accepted.snapshot.scheduleDeposit, accepted.snapshot.installments.map((row) => [row.description, row.value])],
      [
        true,
        [
          ['Deposit', 2500],
          ['Framing', 2500],
          ['Final payment', 5000],
        ],
      ],
    );
    const same = await setSchedule(quote.id, {
      kind: 'PERCENT',
      installments: rows(['Deposit', 2500], ['Framing', 2500], ['Final payment', 5000]),
      firstIsDeposit: true,
    });
    assert.equal(same.installments.length, 3, 'saving the same schedule keeps the approval');
    const changed = {
      kind: 'PERCENT',
      installments: rows(['Deposit', 3000], ['Framing', 2000], ['Final payment', 5000]),
      firstIsDeposit: true,
    };
    const refused = await api('PUT', `/quotes/${quote.id}/payment-schedule`, changed);
    assert.equal(refused.status, 409);
    assert.match(refused.data.message, /removes the client's approval/);
    await setSchedule(quote.id, { ...changed, acknowledgeApprovalChange: true });
    const detail = await ok('GET', `/quotes/${quote.id}`);
    assert.deepEqual(
      [detail.status, detail.acceptanceRemoved, detail.depositValue, detail.depositCents],
      ['APPROVED', true, 3000, 36000],
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, entityId: quote.id, action: 'quote.payment_schedule_updated' },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(audit.metadata.supersededVersion, 1);
    const versionPdf = await api('GET', `/quotes/${quote.id}/versions/${accepted.id}/pdf`);
    assert.equal(versionPdf.status, 200, 'the accepted version still prints with its schedule');
    await transition(quote.id, 'request_reapproval');
    await portal('POST', `/portal/quotes/${quote.id}/approve`, {
      name: 'Schedule Client',
      expectedSentAt: (await ok('GET', `/quotes/${quote.id}`)).sentAt,
    });
  });

  await t.test('creating the job carries the schedule; the quote deposit pays the first installment', async () => {
    await ok('POST', `/quotes/${quote.id}/deposits`, {
      amountCents: 36000,
      method: 'BANK_TRANSFER',
      idempotencyKey: key(),
    });
    const job = await ok('POST', `/quotes/${quote.id}/convert`, {});
    const view = await ok('GET', `/jobs/${job.id}/payment-schedule`);
    assert.deepEqual(
      view.installments.map((row) => [row.position, row.description, row.kind, row.value, row.plannedCents]),
      [
        [1, 'Deposit', 'PERCENT', 3000, 36000],
        [2, 'Framing', 'PERCENT', 2000, 24000],
        [3, 'Final payment', 'PERCENT', 5000, 60000],
      ],
    );
    const first = await ok('POST', `/jobs/${job.id}/payment-schedule/${view.installments[0].id}/invoice`, {});
    assert.deepEqual(
      [first.totalCents, first.depositCents, first.paidCents],
      [36000, 36000, 36000],
      'the deposit pays the deposit installment',
    );
    assert.equal(
      (
        await api('PUT', `/quotes/${quote.id}/payment-schedule`, {
          kind: 'PERCENT',
          installments: rows(['A', 5000], ['B', 5000]),
        })
      ).status,
      409,
      'a converted quote keeps its schedule',
    );
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, entityId: job.id, action: 'job.payment_schedule_set' },
      }),
    );
  });

  await t.test(
    'a fixed schedule converts with the last installment as the rest; similar quotes copy the schedule',
    async () => {
      const fixed = await newQuote1();
      await setSchedule(fixed.id, {
        kind: 'FIXED',
        installments: rows(['Deposit', 40000], ['Balance', 70000]),
        firstIsDeposit: true,
      });
      const similar = await ok('POST', `/quotes/${fixed.id}/similar`, {});
      assert.deepEqual([similar.scheduleDeposit, similar.depositKind, similar.depositValue], [true, 'FIXED', 40000]);
      assert.deepEqual(
        (await scheduleOf(similar.id)).installments.map((row) => [row.description, row.value]),
        [
          ['Deposit', 40000],
          ['Balance', 70000],
        ],
      );
      await transition(fixed.id, 'send');
      await portal('POST', `/portal/quotes/${fixed.id}/selection`, { selectedItemIds: [] });
      await transition(fixed.id, 'approve');
      const job = await ok('POST', `/quotes/${fixed.id}/convert`, {});
      assert.equal(job.totalCents, 100000);
      const view = await ok('GET', `/jobs/${job.id}/payment-schedule`);
      assert.deepEqual(
        view.installments.map((row) => [row.kind, row.value, row.plannedCents]),
        [
          ['FIXED', 40000, 40000],
          ['FIXED', 60000, 60000],
        ],
        'the balance is what is left of the job total',
      );
    },
  );

  await t.test(
    'a schedule can be removed; the deposit requirement stays; hidden totals hide the schedule',
    async () => {
      const work = await newQuote1();
      await setSchedule(work.id, {
        kind: 'PERCENT',
        installments: rows(['Deposit', 2000], ['Rest', 8000]),
        firstIsDeposit: true,
      });
      const removed = await ok('DELETE', `/quotes/${work.id}/payment-schedule`, {});
      assert.equal(removed.scheduled, false);
      const detail = await ok('GET', `/quotes/${work.id}`);
      assert.deepEqual([detail.scheduleDeposit, detail.depositKind, detail.depositValue], [false, 'PERCENT', 2000]);
      assert.equal((await api('DELETE', `/quotes/${work.id}/payment-schedule`, {})).status, 404);
      const hidden = await newQuote1({ showTotals: false });
      await setSchedule(hidden.id, { kind: 'PERCENT', installments: rows(['A', 5000], ['B', 5000]) });
      await transition(hidden.id, 'send');
      assert.equal(
        (await portal('GET', '/portal')).data.quotes.find((row) => row.id === hidden.id).quoteSchedule,
        null,
        'amounts would reveal the hidden total',
      );
    },
  );
});
