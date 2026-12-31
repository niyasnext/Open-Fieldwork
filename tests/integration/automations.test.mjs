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
const password = `Automation-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  client,
  other,
  automations,
  worker;
const delivered = [];
async function api(method, path, body, cookie = adminCookie) {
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
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}

before(async () => {
  company = await db.company.create({
    data: { name: `Automation verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({ data: { name: `Automation isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('au-admin', 'ADMIN'),
    user('au-office', 'OFFICE'),
    user('au-field', 'FIELD'),
    user('au-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, office, field, outsider };
  // The API's own worker check stays out of the way; this suite runs the check at chosen times.
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', AUTOMATION_SWEEP_MS: '86400000' },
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
    if (server.exitCode !== null) throw new Error(`Automation API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Automation API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Alder Works ${suffix}`, email: `au-${suffix}@example.invalid` });
  other = await ok('POST', '/clients', { name: `Birch Studio ${suffix}`, email: `au2-${suffix}@example.invalid` });
  process.env.AUTOMATION_SWEEP_MS = '0';
  process.env.MAIL_MODE = 'local';
  const { AutomationsService } = require('../../apps/api/dist/automations/automations.module.js');
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  automations = new AutomationsService(db);
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
});
after(async () => {
  // Later suites' workers must not run these rules or deliver these messages.
  for (const row of [company, foreign])
    if (row) {
      await db.automationRule.updateMany({ where: { companyId: row.id }, data: { active: false } });
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
    }
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

// The contract in docs/features/automations.md.
const key = () => randomUUID();
function day(offset = 0) {
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const date = new Date(`${text}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const at = (offset, clock) => new Date(`${day(offset)}T${clock}:00+05:30`);
const runsOf = (rule) => db.automationRun.findMany({ where: { ruleId: rule.id }, orderBy: { ranAt: 'asc' } });
const newQuote = (title, owner = client) =>
  ok('POST', '/quotes', {
    clientId: owner.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: title, quantity: 1, unitPriceCents: 10000 }],
  });
const issued = async (title, lines, extra = {}, owner = client) => {
  const invoice = await ok('POST', '/invoices', {
    clientId: owner.id,
    title: `${title} ${suffix}`,
    lineItems: lines,
    ...extra,
  });
  return ok('POST', `/invoices/${invoice.id}/issue`, {});
};

test('custom automations', async (t) => {
  let vip, late, archived, fertiliser, archiveRule, tagRule, notifyRule;
  await t.test(
    'administrators build rules from the available parts, checked against the company tags and products',
    async () => {
      vip = await ok('POST', '/tags', { name: `VIP ${suffix}` });
      late = await ok('POST', '/tags', { name: `Late payer ${suffix}` });
      archived = await ok('POST', '/tags', { name: `Old ${suffix}` });
      await ok('PATCH', `/tags/${archived.id}`, { active: false });
      fertiliser = await ok('POST', '/products', {
        name: `Lawn fertiliser ${suffix}`,
        type: 'SERVICE',
        unitPriceCents: 4000,
      });
      const options = (await ok('GET', '/automations')).options;
      assert.deepEqual(
        [options.quoteStatuses, options.invoiceStatuses, options.maxDays],
        [['AWAITING_RESPONSE', 'CHANGES_REQUESTED', 'APPROVED', 'CONVERTED', 'ARCHIVED'], ['DUE', 'PAID'], 90],
      );
      assert.ok(
        options.tags.some((tag) => tag.id === vip.id) && !options.tags.some((tag) => tag.id === archived.id),
        'active tags only',
      );
      archiveRule = await ok('POST', '/automations', {
        title: 'Archive quotes after 30 days of no response',
        entity: 'QUOTE',
        event: 'SENT',
        timing: 'DAYS_AFTER',
        days: 30,
        conditions: [{ type: 'STATUS', op: 'IS', value: 'AWAITING_RESPONSE' }],
        action: { type: 'ARCHIVE_QUOTE' },
      });
      tagRule = await ok('POST', '/automations', {
        title: 'Tag late payers',
        entity: 'INVOICE',
        event: 'DUE',
        timing: 'MORNING',
        conditions: [
          { type: 'STATUS', op: 'IS', value: 'DUE' },
          { type: 'CLIENT_TAG', op: 'EXCLUDES', tagId: vip.id },
        ],
        action: { type: 'ADD_TAG', tagId: late.id },
      });
      notifyRule = await ok('POST', '/automations', {
        title: 'Lawn care reminder',
        entity: 'INVOICE',
        event: 'PAID',
        timing: 'DAYS_AFTER',
        days: 14,
        conditions: [{ type: 'LINE_ITEM', op: 'INCLUDES', productId: fertiliser.id }],
        action: {
          type: 'NOTIFY',
          subject: 'Your lawn after fertilising',
          message: 'Keep pets off the lawn for 14 days after the treatment.',
        },
      });
      assert.equal(
        notifyRule.conditions[0].productName,
        fertiliser.name,
        'the product name is kept with the condition',
      );
      const foreignTag = await ok('POST', '/tags', { name: `Foreign ${suffix}` }, foreignCookie);
      for (const [body, label] of [
        [{ ...tagRuleBody(), action: { type: 'ADD_TAG', tagId: foreignTag.id } }, "another company's tag"],
        [{ ...tagRuleBody(), action: { type: 'ADD_TAG', tagId: archived.id } }, 'an archived tag to add'],
        [
          { ...tagRuleBody(), conditions: [{ type: 'LINE_ITEM', op: 'INCLUDES', productId: 'c'.repeat(25) }] },
          'an unknown product',
        ],
        [
          {
            ...tagRuleBody(),
            conditions: Array.from({ length: 7 }, () => ({ type: 'STATUS', op: 'IS', value: 'DUE' })),
          },
          'seven conditions',
        ],
        [{ ...tagRuleBody(), action: { type: 'ARCHIVE_QUOTE' } }, 'archiving an invoice'],
        [{ ...tagRuleBody(), timing: 'DAYS_AFTER', days: 91 }, 'over 90 days'],
      ])
        assert.equal((await api('POST', '/automations', body)).status, 400, label);
      function tagRuleBody() {
        return {
          title: 'Invalid',
          entity: 'INVOICE',
          event: 'DUE',
          timing: 'MORNING',
          conditions: [],
          action: { type: 'ADD_TAG', tagId: late.id },
        };
      }
      const listed = await ok('GET', '/automations');
      assert.deepEqual(
        listed.rules
          .filter((rule) => [archiveRule.id, tagRule.id, notifyRule.id].includes(rule.id))
          .map((rule) => rule.label),
        ['30 days after quotes are sent', 'The morning invoices are due', '14 days after invoices are paid'],
      );
      assert.ok(
        await db.auditLog.findFirst({
          where: { companyId: company.id, action: 'automation.created', entityId: archiveRule.id },
        }),
      );
    },
  );

  await t.test(
    'the check archives quotes once their trigger time comes, only while the conditions hold, and never retroactively',
    async () => {
      const stale = await newQuote('Gutter clean');
      await ok('POST', `/quotes/${stale.id}/transition`, { action: 'send' });
      const approved = await newQuote('Window wash');
      await ok('POST', `/quotes/${approved.id}/transition`, { action: 'send' });
      await ok('POST', `/quotes/${approved.id}/transition`, { action: 'approve' });
      const old = await newQuote('Fence paint');
      await ok('POST', `/quotes/${old.id}/transition`, { action: 'send' });
      // Sent 40 days ago: its 30-day trigger passed before the rule existed.
      await db.quote.update({ where: { id: old.id }, data: { sentAt: new Date(Date.now() - 40 * 86_400_000) } });
      await automations.sweepOnce(at(29, '09:00'));
      assert.equal((await runsOf(archiveRule)).length, 0, 'nothing before the trigger time');
      await automations.sweepOnce(at(30, '08:30'));
      const runs = await runsOf(archiveRule);
      assert.deepEqual(
        runs.map((run) => [run.entityId, run.outcome, run.detail]).sort(),
        [
          [stale.id, 'DONE', null],
          [approved.id, 'SKIPPED', 'CONDITIONS_NOT_MET'],
        ].sort(),
      );
      assert.equal(
        runs.find((run) => run.entityId === stale.id).triggerAt.toISOString(),
        at(30, '08:00').toISOString(),
        '08:00 thirty days after sending',
      );
      assert.equal((await db.quote.findUniqueOrThrow({ where: { id: stale.id } })).status, 'ARCHIVED');
      assert.equal((await db.quote.findUniqueOrThrow({ where: { id: approved.id } })).status, 'APPROVED');
      assert.equal(
        (await db.quote.findUniqueOrThrow({ where: { id: old.id } })).status,
        'AWAITING_RESPONSE',
        'not retroactive',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'quote.archive', entityId: stale.id },
      });
      assert.deepEqual(
        [audit.actorId, audit.metadata.automationId, audit.metadata.from],
        [null, archiveRule.id, 'AWAITING_RESPONSE'],
      );
      await automations.sweepOnce(at(31, '09:00'));
      assert.equal((await runsOf(archiveRule)).length, 2, 'each rule acts once per event');
      const history = await ok('GET', `/automations/${archiveRule.id}/runs`);
      assert.deepEqual(history.items.map((run) => run.record?.number).sort(), [stale.number, approved.number].sort());
      const summary = (await ok('GET', '/automations')).rules.find((rule) => rule.id === archiveRule.id).runs;
      assert.deepEqual([summary.done, summary.skipped, summary.failed, !!summary.lastRunAt], [1, 1, 0, true]);
    },
  );

  await t.test(
    'invoice rules tag clients the morning invoices are due and notify after paid invoices with a chosen line item',
    async () => {
      const dueTomorrow = await issued('Spring service', [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }], {
        dueAt: at(1, '10:00').toISOString(),
      });
      const vipInvoice = await issued(
        'VIP service',
        [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }],
        { dueAt: at(1, '10:00').toISOString() },
        other,
      );
      await ok('PATCH', `/clients/${other.id}`, { tagIds: [vip.id] });
      await automations.sweepOnce(at(1, '07:59'));
      assert.equal((await runsOf(tagRule)).length, 0, 'not before 08:00');
      await automations.sweepOnce(at(1, '08:01'));
      let runs = await runsOf(tagRule);
      assert.deepEqual(
        runs.map((run) => [run.entityId, run.outcome, run.detail]).sort(),
        [
          [dueTomorrow.id, 'DONE', null],
          [vipInvoice.id, 'SKIPPED', 'CONDITIONS_NOT_MET'],
        ].sort(),
      );
      assert.ok(
        await db.clientTag.findUnique({ where: { clientId_tagId: { clientId: client.id, tagId: late.id } } }),
        'the client is tagged',
      );
      const second = await issued('Summer service', [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }], {
        dueAt: at(2, '09:00').toISOString(),
      });
      await automations.sweepOnce(at(2, '08:05'));
      runs = await runsOf(tagRule);
      assert.equal(runs.find((run) => run.entityId === second.id).detail, 'ALREADY_TAGGED');
      // Paid invoices with the chosen product (matched by name, ignoring case) are followed up 14 days later.
      const treated = await issued('Lawn treatment', [
        { name: fertiliser.name.toUpperCase(), quantity: 1, unitPriceCents: 4000 },
      ]);
      await ok('POST', `/invoices/${treated.id}/payments`, {
        amountCents: treated.totalCents,
        method: 'CASH',
        idempotencyKey: key(),
      });
      const plain = await issued('Hedge trim', [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 3000 }]);
      await ok('POST', `/invoices/${plain.id}/payments`, {
        amountCents: plain.totalCents,
        method: 'CASH',
        idempotencyKey: key(),
      });
      await automations.sweepOnce(at(15, '08:30'));
      runs = await runsOf(notifyRule);
      const sent = runs.find((run) => run.entityId === treated.id);
      assert.deepEqual([sent.outcome, runs.find((run) => run.entityId === plain.id).outcome], ['DONE', 'SKIPPED']);
      assert.ok(sent.outboxEventId, 'the message is queued');
      assert.equal(await worker.runOnce(at(15, '08:31'), sent.outboxEventId), true);
      const message = delivered.at(-1);
      assert.deepEqual([message.to, message.subject], [[client.email], 'Your lawn after fertilising']);
      assert.match(
        message.text,
        new RegExp(
          `^Keep pets off the lawn for 14 days after the treatment\\.\\n\\nAbout invoice #${treated.number} from Automation verification ${suffix}\\.$`,
        ),
      );
      assert.equal(
        (await db.outboxEvent.findUniqueOrThrow({ where: { id: sent.outboxEventId } })).status,
        'DELIVERED_LOCAL',
      );
      assert.equal((await api('PATCH', `/tags/${late.id}`, { active: false })).status, 200);
      const afterArchive = await issued(
        'Autumn service',
        [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }],
        { dueAt: at(3, '09:00').toISOString() },
        await ok('POST', '/clients', { name: `Cedar House ${suffix}` }),
      );
      await automations.sweepOnce(at(3, '08:05'));
      assert.deepEqual(
        [
          (await runsOf(tagRule)).find((run) => run.entityId === afterArchive.id).outcome,
          (await runsOf(tagRule)).find((run) => run.entityId === afterArchive.id).detail,
        ],
        ['FAILED', 'TAG_ARCHIVED'],
        'an archived tag is not added',
      );
    },
  );

  await t.test('a due-date email goes only for open invoices and to clients who accept invoice reminders', async () => {
    const rule = await ok('POST', '/automations', {
      title: 'Due today',
      entity: 'INVOICE',
      event: 'DUE',
      timing: 'MORNING',
      conditions: [],
      action: { type: 'NOTIFY', subject: 'Your invoice is due today', message: 'Please pay when you can.' },
    });
    const dueOn = (offset, owner) =>
      issued(
        'Due service',
        [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }],
        { dueAt: at(offset, '10:00').toISOString() },
        owner,
      );
    const pay = (invoice) =>
      ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: invoice.totalCents,
        method: 'CASH',
        idempotencyKey: key(),
      });
    const quiet = await ok('POST', '/clients', {
      name: `Quiet client ${suffix}`,
      email: `au-quiet-${suffix}@example.invalid`,
      invoiceRemindersEnabled: false,
    });
    const [open, paid, optedOut, paidLater, optedOutLater] = [
      await dueOn(4),
      await dueOn(4),
      await dueOn(4, quiet),
      await dueOn(4),
      await dueOn(4, other),
    ];
    await pay(paid);
    await automations.sweepOnce(at(4, '08:05'));
    const runs = await runsOf(rule);
    const run = (invoice) => runs.find((row) => row.entityId === invoice.id);
    assert.deepEqual(
      [open, paid, optedOut, paidLater, optedOutLater].map((invoice) => [run(invoice).outcome, run(invoice).detail]),
      [
        ['DONE', null],
        ['SKIPPED', 'INVOICE_NOT_OPEN'],
        ['SKIPPED', 'REMINDERS_TURNED_OFF'],
        ['DONE', null],
        ['DONE', null],
      ],
    );
    // Checked again when sending.
    await pay(paidLater);
    await ok('PATCH', `/clients/${other.id}`, { invoiceRemindersEnabled: false });
    const before = delivered.length;
    for (const invoice of [open, paidLater, optedOutLater])
      assert.equal(await worker.runOnce(at(4, '08:06'), run(invoice).outboxEventId), true);
    const outcome = async (invoice) => {
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: run(invoice).outboxEventId } });
      return [event.status, event.lastError];
    };
    assert.deepEqual(
      [await outcome(open), await outcome(paidLater), await outcome(optedOutLater)],
      [
        ['DELIVERED_LOCAL', null],
        ['CANCELED', 'INVOICE_NOT_OPEN'],
        ['CANCELED', 'REMINDERS_TURNED_OFF'],
      ],
    );
    assert.deepEqual(
      delivered.slice(before).map((message) => message.to),
      [[client.email]],
    );
    await ok('POST', `/automations/${rule.id}/deactivate`);
  });

  await t.test('an invoice settled by a deposit is followed up once, whatever changes on it later', async () => {
    const rule = await ok('POST', '/automations', {
      title: 'Thank you',
      entity: 'INVOICE',
      event: 'PAID',
      timing: 'DAYS_AFTER',
      days: 1,
      conditions: [],
      action: { type: 'NOTIFY', subject: 'Thank you', message: 'Thank you for your business.' },
    });
    const owner = await ok('POST', '/clients', {
      name: `Deposit client ${suffix}`,
      email: `au-deposit-${suffix}@example.invalid`,
    });
    const deposit = await ok('POST', `/clients/${owner.id}/deposits`, {
      amountCents: 5000,
      method: 'CASH',
      idempotencyKey: key(),
    });
    const invoice = await issued('Settled', [{ name: 'Mowing', quantity: 1, unitPriceCents: 5000 }], {}, owner);
    if ((await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } })).status !== 'PAID')
      await ok('POST', `/invoices/${invoice.id}/deposits`, {
        depositId: deposit.id,
        amountCents: 5000,
        idempotencyKey: key(),
      });
    const settled = await db.invoice.findUniqueOrThrow({
      where: { id: invoice.id },
      include: { depositApplications: true, payments: true },
    });
    assert.deepEqual([settled.status, settled.payments.length], ['PAID', 0]);
    await automations.sweepOnce(at(1, '08:05'));
    const runs = async () => (await runsOf(rule)).filter((row) => row.entityId === invoice.id);
    assert.deepEqual(
      (await runs()).map((row) => [row.outcome, row.eventAt.getTime()]),
      [['DONE', settled.depositApplications[0].appliedAt.getTime()]],
    );
    // A later change of the invoice is not a new payment.
    await db.invoice.update({ where: { id: invoice.id }, data: { updatedAt: at(3, '12:00') } });
    await automations.sweepOnce(at(5, '08:05'));
    assert.equal((await runs()).length, 1);
    // A run that an earlier version kept at the invoice's last change counts as well.
    await db.automationRun.deleteMany({ where: { ruleId: rule.id, entityId: invoice.id } });
    await db.automationRun.create({
      data: {
        companyId: company.id,
        ruleId: rule.id,
        entityId: invoice.id,
        eventAt: new Date(settled.depositApplications[0].appliedAt.getTime() + 60_000),
        triggerAt: at(1, '08:00'),
        outcome: 'DONE',
      },
    });
    await automations.sweepOnce(at(5, '09:05'));
    assert.equal((await runs()).length, 1);
    await ok('POST', `/automations/${rule.id}/deactivate`);
  });

  await t.test('deactivating stops a rule; reactivating and editing start it again from that moment', async () => {
    await ok('POST', `/automations/${archiveRule.id}/deactivate`);
    assert.equal((await api('POST', `/automations/${archiveRule.id}/deactivate`)).status, 409);
    const waiting = await newQuote('Deck stain');
    await ok('POST', `/quotes/${waiting.id}/transition`, { action: 'send' });
    await automations.sweepOnce(at(30, '09:00'));
    assert.equal(
      (await runsOf(archiveRule)).filter((run) => run.entityId === waiting.id).length,
      0,
      'an inactive rule does nothing',
    );
    const before = (await db.automationRule.findUniqueOrThrow({ where: { id: archiveRule.id } })).activatedAt;
    const activated = await ok('POST', `/automations/${archiveRule.id}/activate`);
    assert.ok(new Date(activated.activatedAt) > before, 'reactivating starts again from now');
    const edited = await ok('PATCH', `/automations/${archiveRule.id}`, {
      title: 'Archive quotes after 45 days',
      entity: 'QUOTE',
      event: 'SENT',
      timing: 'DAYS_AFTER',
      days: 45,
      conditions: [{ type: 'STATUS', op: 'IS', value: 'AWAITING_RESPONSE' }],
      action: { type: 'ARCHIVE_QUOTE' },
    });
    assert.ok(new Date(edited.activatedAt) >= new Date(activated.activatedAt));
    await automations.sweepOnce(at(46, '09:00'));
    assert.equal(
      (await runsOf(archiveRule)).find((run) => run.entityId === waiting.id)?.outcome,
      'DONE',
      'the edited rule acts on new trigger times',
    );
    assert.equal((await db.automationRule.findUniqueOrThrow({ where: { id: archiveRule.id } })).days, 45);
  });

  await t.test('automations are for administrators and stay within the company', async () => {
    for (const cookie of [officeCookie, fieldCookie])
      assert.equal((await api('GET', '/automations', undefined, cookie)).status, 403);
    assert.equal((await api('POST', '/automations', {}, officeCookie)).status, 403);
    assert.equal((await api('GET', '/automations', undefined, null)).status, 401);
    for (const [method, path] of [
      ['GET', `/automations/${notifyRule.id}/runs`],
      ['POST', `/automations/${notifyRule.id}/deactivate`],
      ['PATCH', `/automations/${notifyRule.id}`],
    ])
      assert.equal(
        (
          await api(
            method,
            path,
            method === 'PATCH'
              ? {
                  title: 'Theirs',
                  entity: 'QUOTE',
                  event: 'SENT',
                  timing: 'MORNING',
                  conditions: [],
                  action: { type: 'ARCHIVE_QUOTE' },
                }
              : undefined,
            foreignCookie,
          )
        ).status,
        404,
        `${method} ${path}`,
      );
    assert.deepEqual((await ok('GET', '/automations', undefined, foreignCookie)).rules, []);
  });

  // Two workers that check at the same moment act once per event.
  await t.test('two workers checking at once act once; later checks change nothing', async () => {
    const rule = await ok('POST', '/automations', {
      title: 'Thanks for your interest',
      entity: 'QUOTE',
      event: 'SENT',
      timing: 'MORNING',
      conditions: [],
      action: { type: 'NOTIFY', subject: 'About your quote', message: 'We are happy to answer any questions.' },
    });
    const quote = await newQuote('Pond clean');
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    const { AutomationsService } = require('../../apps/api/dist/automations/automations.module.js');
    const other = new AutomationsService(db);
    const when = at(2, '09:00');
    await Promise.all([automations.sweepOnce(when), other.sweepOnce(when)]);
    await Promise.all([automations.sweepOnce(at(2, '10:00')), other.sweepOnce(at(3, '09:00'))]);
    const runs = (await runsOf(rule)).filter((run) => run.entityId === quote.id);
    assert.equal(runs.length, 1, 'one run for the event');
    assert.deepEqual([runs[0].outcome, !!runs[0].outboxEventId], ['DONE', true]);
    const events = await db.outboxEvent.findMany({
      where: { companyId: company.id, type: 'automation.notify', payload: { path: ['entityId'], equals: quote.id } },
    });
    assert.deepEqual(
      events.map((event) => event.id),
      [runs[0].outboxEventId],
      'one message queued',
    );
    assert.equal(
      await db.auditLog.count({ where: { companyId: company.id, action: 'automation.notified', entityId: quote.id } }),
      1,
    );
    // However the two checks interleave, the database takes one run per rule, record and event; the message and audit
    // entry are written in the same transaction as the run, so a refused duplicate leaves nothing behind.
    await assert.rejects(
      db.automationRun.create({
        data: {
          companyId: company.id,
          ruleId: rule.id,
          entityId: quote.id,
          eventAt: runs[0].eventAt,
          triggerAt: runs[0].triggerAt,
          outcome: 'DONE',
        },
      }),
      /Unique constraint/,
    );
  });
});
