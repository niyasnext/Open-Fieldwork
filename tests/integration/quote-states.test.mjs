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
const password = `Quote-state-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  users,
  client,
  token;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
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
const lines = [{ name: 'Hedge trimming', quantity: 1, unitPriceCents: 25000 }];
const edit = (quote) => ({ clientId: client.id, title: quote.title, lineItems: lines });
const transition = (id, action, cookie) => api('POST', `/quotes/${id}/transition`, { action }, cookie);
const move = async (id, action) => assert.equal((await transition(id, action)).status, 201, `${action} ${id}`);
const statusOf = async (id) => (await db.quote.findUniqueOrThrow({ where: { id }, select: { status: true } })).status;
/** A fresh quote in the given state, reached only through the API. */
async function reach(state) {
  const quote = await ok('POST', '/quotes', {
    clientId: client.id,
    title: `State ${state} ${randomUUID().slice(0, 6)}`,
    lineItems: lines,
  });
  const steps = {
    DRAFT: [],
    AWAITING_RESPONSE: ['send'],
    CHANGES_REQUESTED: ['send', 'request_changes'],
    APPROVED: ['send', 'approve'],
    CONVERTED: ['send', 'approve'],
    ARCHIVED: ['archive'],
  }[state];
  for (const action of steps) await move(quote.id, action);
  if (state === 'CONVERTED') await ok('POST', `/quotes/${quote.id}/convert`, {});
  assert.equal(await statusOf(quote.id), state);
  return quote;
}

before(async () => {
  company = await db.company.create({
    data: { name: `Quote state verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field] = await Promise.all([
    user('qs-admin', 'ADMIN'),
    user('qs-office', 'OFFICE'),
    user('qs-field', 'FIELD'),
  ]);
  users = { admin, office, field };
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
    if (server.exitCode !== null) throw new Error(`Quote state API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Quote state API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie] = await Promise.all([admin, office, field].map(login));
  client = await ok('POST', '/clients', {
    name: `Quote state client ${suffix}`,
    email: `qs-${suffix}@example.invalid`,
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  // Unsent document events would otherwise queue ahead of later suites' outbox workers (as in quote-versions).
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

const states = ['DRAFT', 'AWAITING_RESPONSE', 'CHANGES_REQUESTED', 'APPROVED', 'CONVERTED', 'ARCHIVED'];

test('quote states and the archive workflow', async (t) => {
  await t.test('every state accepts only its documented staff actions and edits', async () => {
    // Each action that a state allows lands in the expected state; every other action is 409 and changes nothing.
    const allowed = {
      'DRAFT:send': 'AWAITING_RESPONSE',
      'DRAFT:archive': 'ARCHIVED',
      'DRAFT:edit': 'DRAFT',
      'AWAITING_RESPONSE:approve': 'APPROVED',
      'AWAITING_RESPONSE:request_changes': 'CHANGES_REQUESTED',
      'AWAITING_RESPONSE:archive': 'ARCHIVED',
      'CHANGES_REQUESTED:send': 'AWAITING_RESPONSE',
      'CHANGES_REQUESTED:archive': 'ARCHIVED',
      'CHANGES_REQUESTED:edit': 'CHANGES_REQUESTED',
      'APPROVED:archive': 'ARCHIVED',
      'APPROVED:convert': 'CONVERTED',
      'APPROVED:edit': 'APPROVED',
      // Converting again returns the same job (see the conversion link test).
      'CONVERTED:convert': 'CONVERTED',
    };
    const results = [];
    for (const state of states)
      for (const action of ['send', 'approve', 'request_changes', 'archive', 'request_reapproval', 'convert', 'edit']) {
        const quote = await reach(state);
        const result =
          action === 'convert'
            ? await api('POST', `/quotes/${quote.id}/convert`, {})
            : action === 'edit'
              ? await api('PATCH', `/quotes/${quote.id}`, { ...edit(quote), title: `${quote.title} (edited)` })
              : await transition(quote.id, action);
        const expected = allowed[`${state}:${action}`];
        if (expected)
          assert.ok(
            result.status === 200 || result.status === 201,
            `${state} ${action}: ${result.status} ${JSON.stringify(result.data)}`,
          );
        else assert.equal(result.status, 409, `${state} ${action}: ${result.status} ${JSON.stringify(result.data)}`);
        assert.equal(await statusOf(quote.id), expected ?? state, `${state} ${action}`);
        results.push(`${state}:${action}:${result.status}`);
      }
    assert.equal(results.length, 42);
    // Approved with a standing acceptance refuses re-approval (above); after a terms edit removes the acceptance it is allowed.
    const approved = await reach('APPROVED');
    await ok('PATCH', `/quotes/${approved.id}`, {
      ...edit(approved),
      lineItems: [{ ...lines[0], unitPriceCents: 30000 }],
      acknowledgeApprovalChange: true,
    });
    assert.equal((await transition(approved.id, 'request_reapproval')).status, 201);
    assert.equal(await statusOf(approved.id), 'AWAITING_RESPONSE');
    const refused = await transition((await reach('ARCHIVED')).id, 'send');
    assert.equal(refused.data.message, 'A quote that is archived cannot be sent');
  });

  await t.test('archiving needs the quote Delete level and is refused to field users', async () => {
    const draft = await reach('DRAFT');
    assert.equal((await transition(draft.id, 'archive', fieldCookie)).status, 403);
    const manager = (await ok('GET', `/users/${users.office.id}/permissions`)).permissions;
    await ok('PUT', `/users/${users.office.id}/permissions`, { permissions: { ...manager, quotes: 'EDIT' } });
    assert.equal((await transition(draft.id, 'archive', officeCookie)).status, 403);
    assert.equal(await statusOf(draft.id), 'DRAFT');
    assert.equal((await transition(draft.id, 'send', officeCookie)).status, 201, 'the Edit level still sends');
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    assert.equal((await transition(draft.id, 'archive', officeCookie)).status, 201);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'quote.archive', entityId: draft.id },
    });
    assert.equal(audit.actorId, users.office.id);
  });

  await t.test(
    'an archived quote stops follow-ups, leaves the portal and keeps deposits as client credit',
    async () => {
      const settings = await ok('GET', '/reminder-settings');
      const quoteRules = structuredClone(settings.quoteRules);
      quoteRules[0].enabled = true;
      await ok('PATCH', '/reminder-settings', {
        version: settings.version,
        quoteRules,
        invoiceRules: settings.invoiceRules,
      });
      const awaiting = await reach('AWAITING_RESPONSE');
      const pending = () =>
        db.reminderOccurrence.findMany({ where: { companyId: company.id, episode: { quoteId: awaiting.id } } });
      const scheduled = (await pending()).filter((row) => row.state === 'SCHEDULED').map((row) => row.id);
      assert.equal(scheduled.length, 1, 'sending schedules the enabled quote follow-up');
      const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
      token = new URL(link.url).hash.replace('#token=', '');
      assert.ok((await portal('GET', '/portal')).data.quotes.some((row) => row.id === awaiting.id));
      const { sentAt: expectedSentAt } = await ok('GET', `/quotes/${awaiting.id}`);
      await move(awaiting.id, 'archive');
      const after = await pending();
      assert.deepEqual(
        after.filter((row) => scheduled.includes(row.id)).map((row) => [row.state, row.reason]),
        [['CANCELED', 'DOCUMENT_INELIGIBLE']],
        'archiving cancels the pending follow-up',
      );
      assert.ok(!after.some((row) => row.state === 'SCHEDULED'));
      assert.ok(
        !(await portal('GET', '/portal')).data.quotes.some((row) => row.id === awaiting.id),
        'the client no longer sees it',
      );
      assert.equal(
        (await portal('POST', `/portal/quotes/${awaiting.id}/approve`, { name: 'Late Client', expectedSentAt })).status,
        404,
      );
      assert.equal(
        (await portal('POST', `/portal/quotes/${awaiting.id}/request-changes`, { message: 'Too late', expectedSentAt }))
          .status,
        404,
      );
      assert.equal(await statusOf(awaiting.id), 'ARCHIVED');

      const approved = await reach('APPROVED');
      const deposit = await ok('POST', `/quotes/${approved.id}/deposits`, {
        amountCents: 5000,
        method: 'CASH',
        idempotencyKey: randomUUID(),
      });
      await move(approved.id, 'archive');
      const billing = await ok('GET', `/clients/${client.id}/billing`);
      const held = billing.deposits.find((row) => row.id === deposit.id);
      assert.deepEqual(
        [held.quoteId, held.availableCents, held.voidedAt],
        [approved.id, 5000, null],
        'the deposit stays as client credit',
      );
      assert.ok(billing.creditCents >= 5000);
      assert.equal(
        (
          await api('POST', `/quotes/${approved.id}/deposits`, {
            amountCents: 100,
            method: 'CASH',
            idempotencyKey: randomUUID(),
          })
        ).status,
        409,
      );
      assert.equal((await api('POST', `/quotes/${approved.id}/convert`, {})).status, 409);
      assert.equal((await api('PATCH', `/quotes/${approved.id}`, edit(approved))).status, 409);
      const shown = await ok('GET', `/quotes/${approved.id}`);
      assert.deepEqual(
        [shown.status, shown.job, shown.deposits.length],
        ['ARCHIVED', null, 1],
        'archived quotes stay in the records',
      );
      await ok('PATCH', '/reminder-settings', {
        version: (await ok('GET', '/reminder-settings')).version,
        quoteRules: settings.quoteRules,
        invoiceRules: settings.invoiceRules,
      });
    },
  );

  await t.test('conversion links stay in place and the database refuses invalid moves', async () => {
    const quote = await reach('APPROVED');
    const job = await ok('POST', `/quotes/${quote.id}/convert`, {});
    assert.equal(
      (await ok('POST', `/quotes/${quote.id}/convert`, {})).id,
      job.id,
      'converting again returns the same job',
    );
    const converted = await ok('GET', `/quotes/${quote.id}`);
    assert.deepEqual([converted.status, converted.job.id, converted.job.number], ['CONVERTED', job.id, job.number]);
    const detail = await ok('GET', `/jobs/${job.id}`);
    assert.deepEqual(detail.quote, { id: quote.id, number: quote.number, title: quote.title });
    assert.equal((await transition(quote.id, 'archive')).status, 409, 'converted quotes stay final');
    await assert.rejects(
      db.quote.update({ where: { id: quote.id }, data: { status: 'ARCHIVED' } }),
      /Quote_status_transition_check/,
    );
    await assert.rejects(db.job.update({ where: { id: job.id }, data: { quoteId: null } }), /Job_quote_link_check/);
    const draft = await reach('DRAFT');
    await assert.rejects(
      db.quote.update({ where: { id: draft.id }, data: { status: 'APPROVED' } }),
      /Quote_status_transition_check/,
    );
    const approved = await reach('APPROVED');
    await assert.rejects(
      db.quote.update({ where: { id: approved.id }, data: { status: 'CONVERTED' } }),
      /Quote_conversion_link_check/,
    );
    assert.deepEqual(
      [await statusOf(quote.id), await statusOf(draft.id), await statusOf(approved.id)],
      ['CONVERTED', 'DRAFT', 'APPROVED'],
    );
    assert.equal((await db.job.findUniqueOrThrow({ where: { id: job.id } })).quoteId, quote.id);
  });
});
