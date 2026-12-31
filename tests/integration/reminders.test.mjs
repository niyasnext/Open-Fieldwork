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
const db = new PrismaService();
const suffix = randomUUID().slice(0, 8),
  password = `Reminder-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  admin,
  office,
  field,
  outsider;
let adminCookie, officeCookie, fieldCookie, foreignCookie, client, contact, otherContact;
let reminders, worker;
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie) {
  const r = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: r.status, data, headers: r.headers };
}
async function ok(method, path, body, cookie = adminCookie) {
  const r = await api(method, path, body, cookie);
  assert.ok(r.status >= 200 && r.status < 300, `${method} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}
async function login(user) {
  const r = await api('POST', '/auth/login', { email: user.email, password }, null);
  assert.equal(r.status, 201);
  return r.headers.get('set-cookie').split(';')[0];
}
const documentBody = (extra) => ({
  clientId: client.id,
  title: `Reminder document ${key()}`,
  lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
  ...extra,
});
const newQuote = (extra) => ok('POST', '/quotes', documentBody(extra));
const newInvoice = (extra) => ok('POST', '/invoices', documentBody(extra));
const sendQuote = (id) => ok('POST', `/quotes/${id}/transition`, { action: 'send' });
const documentReminders = (kind, id, cookie) =>
  ok('GET', `/${kind === 'QUOTE' ? 'quotes' : 'invoices'}/${id}/reminders`, undefined, cookie);

before(async () => {
  company = await db.company.create({
    data: { name: `Reminder verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Reminder isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  [admin, office, field, outsider] = await Promise.all([
    user('reminder-admin', 'ADMIN'),
    user('reminder-office', 'OFFICE'),
    user('reminder-field', 'FIELD'),
    user('reminder-outsider', 'ADMIN', foreignCompany.id),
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
  for (let attempt = 0; attempt < 240; attempt++) {
    if (server.exitCode !== null) throw new Error(`Reminder API exited: ${logs}`);
    try {
      if ((await fetch(base + '/health')).ok) {
        ready = true;
        break;
      }
    } catch {}
    await delay(250);
  }
  assert.ok(ready, `Reminder API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: 'Reminder test client', email: `primary-${suffix}@example.invalid` });
  contact = await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Original billing contact',
    email: `billing-${suffix}@example.invalid`,
    isBillingContact: true,
  });
  otherContact = await ok('POST', `/clients/${client.id}/contacts`, {
    name: 'Nonbilling contact',
    email: `nonbilling-${suffix}@example.invalid`,
  });
  const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
  process.env.MAIL_MODE = 'local';
  reminders = new RemindersService(db);
  worker = new CommunicationsService(db, new LocalMailAdapter(), undefined, reminders);
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  // Reminders scheduled days ahead would come due later and fill the shared outbox queue that other suites drain oldest
  // first (on 2026-10-21 the reminders of 2026-10-15's runs did, and the workflow suite's own email was never reached).
  const companies = [company?.id, foreignCompany?.id].filter(Boolean);
  if (companies.length)
    await db.outboxEvent.updateMany({
      where: { companyId: { in: companies }, status: { in: ['PENDING', 'NEEDS_CONFIGURATION'] } },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

const rulesOnly = (settings) => ({ quoteRules: settings.quoteRules, invoiceRules: settings.invoiceRules });
async function updateRules(change) {
  const current = await ok('GET', '/reminder-settings');
  return ok('PATCH', '/reminder-settings', {
    version: current.version,
    ...change(structuredClone(rulesOnly(current))),
  });
}
async function reconcile(now = new Date()) {
  for (let count = 0; count < 100; count++) if (!(await reminders.reconcileOnce(now, company.id))) return;
  throw new Error('Reminder reconciliation failed to settle within bounded test calls');
}
// The API process (or a database default) stamps availableAt with a different clock than this test process; on
// Windows that clock can read a few milliseconds ahead, so claim no earlier than the stored stamp.
async function claimableAt(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  return new Date(Math.max(Date.now(), event.availableAt.getTime()));
}
async function captureOriginal(kind, id) {
  const detail = await documentReminders(kind, id);
  assert.ok(detail.episode);
  assert.equal(
    await worker.runOnce(await claimableAt(detail.episode.originalOutboxId), detail.episode.originalOutboxId),
    true,
  );
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: detail.episode.originalOutboxId } });
  assert.equal(event.status, 'DELIVERED_LOCAL');
  return documentReminders(kind, id);
}
async function queued(kind, documentId, slot = 1) {
  const detail = await documentReminders(kind, documentId);
  const occurrence = detail.occurrences.find((row) => row.episodeId === detail.episode.id && row.slot === slot);
  assert.ok(occurrence, 'Current episode must retain each stable slot');
  return ok('POST', `/reminders/${occurrence.id}/send`, { version: occurrence.version, idempotencyKey: key() });
}
async function captureReminder(outboxId, now) {
  assert.equal(await worker.runOnce(now ?? (await claimableAt(outboxId)), outboxId), true);
  return db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
}

test('reminder configuration, preview and recipient preferences', async (t) => {
  await t.test('safe disabled defaults, office read access and strict administration boundaries', async () => {
    const settings = await ok('GET', '/reminder-settings');
    assert.equal(settings.timeZone, 'Asia/Kolkata');
    assert.equal(settings.adapter, 'DISABLED');
    assert.deepEqual(
      settings.quoteRules.map((rule) => rule.daysAfter),
      [2, 5],
    );
    assert.deepEqual(
      settings.invoiceRules.map((rule) => rule.daysAfter),
      [0, 3],
    );
    assert.ok([...settings.quoteRules, ...settings.invoiceRules].every((rule) => rule.enabled === false));
    const read = await ok('GET', '/reminder-settings', undefined, officeCookie);
    assert.equal(read.capabilities.canEdit, false);
    assert.equal(
      (await api('PATCH', '/reminder-settings', { version: settings.version, ...rulesOnly(settings) }, officeCookie))
        .status,
      403,
    );
    for (const path of ['/reminder-settings', '/reminders'])
      assert.equal((await api('GET', path, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', '/reminders', undefined, null)).status, 401);
  });
  await t.test('optimistic settings reject stale edits and malformed rules or unsafe templates', async () => {
    const initial = await ok('GET', '/reminder-settings');
    const saved = await ok('PATCH', '/reminder-settings', { version: initial.version, ...rulesOnly(initial) });
    assert.equal(saved.version, initial.version + 1);
    assert.equal(
      (await api('PATCH', '/reminder-settings', { version: initial.version, ...rulesOnly(initial) })).status,
      409,
    );
    const invalid = [
      (rules) => {
        rules.quoteRules[0].daysAfter = 91;
      },
      (rules) => {
        rules.invoiceRules[0].daysAfter = -1;
      },
      (rules) => {
        rules.invoiceRules[0].localTime = '24:00';
      },
      (rules) => {
        rules.quoteRules[0].subject = 'Subject\r\nBcc: stranger@example.invalid';
      },
      (rules) => {
        rules.quoteRules[0].body = '{{private_job_notes}}';
      },
      (rules) => {
        rules.quoteRules[0].body = '{{client_name';
      },
      (rules) => {
        rules.quoteRules[1].slot = 1;
      },
      (rules) => {
        rules.quoteRules[0].enabled = true;
        rules.quoteRules[1].enabled = true;
        rules.quoteRules[1].daysAfter = rules.quoteRules[0].daysAfter;
      },
    ];
    for (const mutate of invalid) {
      const rules = structuredClone(rulesOnly(saved));
      mutate(rules);
      assert.equal((await api('PATCH', '/reminder-settings', { version: saved.version, ...rules })).status, 400);
    }
    assert.equal((await ok('GET', '/reminder-settings')).version, saved.version);
  });
  await t.test('preview renders scoped public values without creating messages or enrollment', async () => {
    const quote = await newQuote();
    const settings = await ok('GET', '/reminder-settings');
    const rules = structuredClone(rulesOnly(settings));
    rules.quoteRules[0].subject = 'Quote {{document_number}} for {{client_name}}';
    rules.quoteRules[0].body = '{{company_name}} | {{document_total}} | {{balance}} | {{due_date}}';
    const events = await db.outboxEvent.count({ where: { companyId: company.id } });
    const result = await ok('POST', '/reminder-settings/preview', { ...rules, kind: 'QUOTE', documentId: quote.id });
    assert.equal(result.legacy, true);
    assert.match(result.subjectPreview[0].subject, /Reminder test client/);
    assert.match(result.subjectPreview[0].body, /100/);
    assert.equal((await documentReminders('QUOTE', quote.id)).episode, null);
    assert.equal(await db.outboxEvent.count({ where: { companyId: company.id } }), events);
    assert.equal(
      (
        await api(
          'POST',
          '/reminder-settings/preview',
          { ...rules, kind: 'QUOTE', documentId: quote.id },
          foreignCookie,
        )
      ).status,
      404,
    );
    assert.equal(
      (await api('POST', '/reminder-settings/preview', { ...rules, kind: 'QUOTE', documentId: quote.id }, fieldCookie))
        .status,
      403,
    );
    assert.equal(
      (
        await api('POST', '/reminder-settings/preview', {
          ...rules,
          kind: 'QUOTE',
          documentId: quote.id,
          now: '2030-01-01',
        })
      ).status,
      400,
    );
  });
  // Variables: "Days ago quote was sent" for quotes, days overdue and the sent date
  // for invoices, and the client's first name, the title, the company phone and today's date for both.
  await t.test('the added follow-up variables fill from the quote and the invoice, each kind its own', async () => {
    const localDay = (offset) =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(Date.now() + offset * 86_400_000));
    const settings = await ok('GET', '/reminder-settings');
    assert.deepEqual(
      [
        settings.tokensByKind.QUOTE.includes('days_since_sent'),
        settings.tokensByKind.QUOTE.includes('days_overdue'),
        settings.tokensByKind.INVOICE.includes('days_overdue'),
        settings.tokensByKind.INVOICE.includes('sent_date'),
      ],
      [true, false, true, true],
    );
    await db.company.update({ where: { id: company.id }, data: { phone: '+91 90000 12345' } });
    const named = await ok('POST', '/clients', {
      firstName: 'Riya',
      lastName: `Sen ${suffix}`,
      email: `riya-${suffix}@example.invalid`,
    });
    const quote = await newQuote({ clientId: named.id, title: 'Hedge refresh' });
    await db.quote.update({ where: { id: quote.id }, data: { sentAt: new Date(Date.now() - 4 * 86_400_000) } });
    const rules = structuredClone(rulesOnly(settings));
    rules.quoteRules[0].body =
      '{{client_first_name}} | {{document_title}} | {{company_phone}} | {{current_date}} | {{days_since_sent}}';
    const quotePreview = await ok('POST', '/reminder-settings/preview', {
      ...rules,
      kind: 'QUOTE',
      documentId: quote.id,
    });
    assert.equal(quotePreview.subjectPreview[0].body, `Riya | Hedge refresh | +91 90000 12345 | ${localDay(0)} | 4`);
    const invoice = await newInvoice({ title: 'October care' });
    await db.invoice.update({
      where: { id: invoice.id },
      data: {
        status: 'ISSUED',
        issuedAt: new Date(Date.now() - 10 * 86_400_000),
        dueAt: new Date(Date.now() - 3 * 86_400_000),
      },
    });
    rules.invoiceRules[0].body = '{{document_title}} | {{sent_date}} | {{days_overdue}}';
    const invoicePreview = await ok('POST', '/reminder-settings/preview', {
      ...rules,
      kind: 'INVOICE',
      documentId: invoice.id,
    });
    assert.equal(invoicePreview.subjectPreview[0].body, `October care | ${localDay(-10)} | 3`);
    const wrong = structuredClone(rules);
    wrong.quoteRules[0].body = 'Overdue {{days_overdue}} days';
    const refused = await api('PATCH', '/reminder-settings', { version: settings.version, ...wrong });
    assert.equal(refused.status, 400, 'a quote follow-up cannot use an invoice-only variable');
    assert.match(JSON.stringify(refused.data), /days_overdue is not available for quote follow-ups/);
    const plain = await newQuote();
    rules.quoteRules[0].body = '{{client_first_name}}';
    assert.equal(
      (await ok('POST', '/reminder-settings/preview', { ...rules, kind: 'QUOTE', documentId: plain.id }))
        .subjectPreview[0].body,
      client.name,
      'without a first name the client name is used',
    );
  });
  await t.test(
    'independent client and contact follow-up preferences persist without granting billing authority',
    async () => {
      assert.equal(client.quoteFollowupsEnabled, true);
      assert.equal(client.invoiceRemindersEnabled, true);
      assert.equal(contact.quoteFollowupsEnabled, true);
      assert.equal(contact.invoiceRemindersEnabled, true);
      await ok('PATCH', `/clients/${client.id}`, { quoteFollowupsEnabled: false });
      await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { invoiceRemindersEnabled: false });
      const current = await ok('GET', `/clients/${client.id}`);
      assert.equal(current.quoteFollowupsEnabled, false);
      assert.equal(current.invoiceRemindersEnabled, true);
      const selected = current.contacts.find((item) => item.id === contact.id);
      assert.equal(selected.quoteFollowupsEnabled, true);
      assert.equal(selected.invoiceRemindersEnabled, false);
      assert.equal(current.contacts.find((item) => item.id === otherContact.id).isBillingContact, false);
      assert.equal(
        (
          await api(
            'PATCH',
            `/clients/${client.id}/contacts/${contact.id}`,
            { quoteFollowupsEnabled: false },
            foreignCookie,
          )
        ).status,
        404,
      );
      assert.equal(
        (await api('PATCH', `/clients/${client.id}`, { quoteFollowupsEnabled: true }, fieldCookie)).status,
        403,
      );
      await ok('PATCH', `/clients/${client.id}`, { quoteFollowupsEnabled: true });
      await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { invoiceRemindersEnabled: true });
    },
  );
});

test('original send evidence, recipient scope and explicit reminder controls', async (t) => {
  await t.test(
    'original recipient limit rejects oversize sends atomically and permits the documented boundary',
    async () => {
      const bulk = await ok('POST', '/clients', {
        name: 'Bounded recipients fixture',
        email: `bounded-primary-${suffix}@example.invalid`,
      });
      await db.clientContact.createMany({
        data: Array.from({ length: 100 }, (_, index) => ({
          companyId: company.id,
          clientId: bulk.id,
          name: `Billing ${index}`,
          email: `bounded-${index}-${suffix}@example.invalid`,
          isBillingContact: true,
        })),
      });
      const quote = await newQuote({ clientId: bulk.id }),
        invoice = await newInvoice({ clientId: bulk.id });
      const beforeEvents = await db.outboxEvent.count({ where: { companyId: company.id } });
      assert.equal((await api('POST', `/quotes/${quote.id}/transition`, { action: 'send' })).status, 400);
      assert.equal((await api('POST', `/invoices/${invoice.id}/issue`, {})).status, 400);
      assert.equal((await ok('GET', `/quotes/${quote.id}`)).status, 'DRAFT');
      assert.equal((await ok('GET', `/invoices/${invoice.id}`)).status, 'DRAFT');
      assert.equal(
        await db.reminderEpisode.count({ where: { OR: [{ quoteId: quote.id }, { invoiceId: invoice.id }] } }),
        0,
      );
      assert.equal(await db.outboxEvent.count({ where: { companyId: company.id } }), beforeEvents);
      const last = await db.clientContact.findFirstOrThrow({ where: { clientId: bulk.id }, orderBy: { id: 'desc' } });
      await ok('PATCH', `/clients/${bulk.id}/contacts/${last.id}`, { active: false });
      await sendQuote(quote.id);
      const accepted = await captureOriginal('QUOTE', quote.id);
      assert.equal(accepted.episode.originalRecipients.length, 100);
      assert.equal(accepted.episode.acceptedRecipients.length, 100);
    },
  );
  await t.test('offline issue and quote marking allow no email without inventing a later recipient', async () => {
    const offline = await ok('POST', '/clients', { name: 'Offline recipient fixture' });
    const quote = await newQuote({ clientId: offline.id }),
      invoice = await newInvoice({ clientId: offline.id });
    await sendQuote(quote.id);
    await ok('POST', `/invoices/${invoice.id}/issue`, {});
    for (const [kind, id] of [
      ['QUOTE', quote.id],
      ['INVOICE', invoice.id],
    ]) {
      const requested = await documentReminders(kind, id);
      assert.deepEqual(requested.episode.originalRecipients, []);
      assert.equal(
        await worker.runOnce(await claimableAt(requested.episode.originalOutboxId), requested.episode.originalOutboxId),
        true,
      );
      const current = await documentReminders(kind, id);
      assert.equal(current.episode.acceptedRecipients, null);
      assert.equal(current.capabilities.canRetryOriginal, false);
      assert.ok(current.reasons.includes('ORIGINAL_RECIPIENTS_EMPTY'));
      assert.equal(current.attempts.length, 0);
    }
    await ok('PATCH', `/clients/${offline.id}`, { email: `added-after-offline-${suffix}@example.invalid` });
    const updated = await documentReminders('INVOICE', invoice.id);
    assert.deepEqual(updated.episode.originalRecipients, []);
    assert.equal(updated.capabilities.canRetryOriginal, false);
    await ok('POST', `/invoices/${invoice.id}/payments`, { amountCents: 10000, method: 'CASH', idempotencyKey: key() });
    assert.equal((await ok('GET', `/invoices/${invoice.id}`)).status, 'PAID');
  });
  await t.test('new send snapshots original TO recipients and requires initial local acceptance', async () => {
    await updateRules((rules) => {
      rules.quoteRules.forEach((rule) => {
        rule.enabled = true;
      });
      rules.invoiceRules.forEach((rule) => {
        rule.enabled = true;
      });
      return rules;
    });
    await reconcile();
    const quote = await newQuote();
    await sendQuote(quote.id);
    const detail = await documentReminders('QUOTE', quote.id);
    assert.equal(detail.legacy, false);
    assert.deepEqual(
      detail.episode.originalRecipients.map((row) => row.email).sort(),
      [client.email, contact.email].sort(),
    );
    assert.equal(detail.episode.originalDeliveryStatus, 'PENDING');
    assert.equal(detail.occurrences.length, 2);
    const occurrence = detail.occurrences.find((row) => row.slot === 1);
    assert.equal(
      (await api('POST', `/reminders/${occurrence.id}/send`, { version: occurrence.version, idempotencyKey: key() }))
        .status,
      409,
    );
    const captured = await captureOriginal('QUOTE', quote.id);
    assert.equal(captured.episode.originalDeliveryStatus, 'DELIVERED_LOCAL');
    assert.equal(captured.occurrences.find((row) => row.slot === 1).capabilities.canSendNow, true);
    assert.equal((await api('GET', `/quotes/${quote.id}/reminders`, undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', `/quotes/${quote.id}/reminders`, undefined, foreignCookie)).status, 404);
  });
  await t.test('manual send replay consumes one slot and stores actual immutable local capture', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    const detail = await captureOriginal('QUOTE', quote.id);
    const occurrence = detail.occurrences.find((row) => row.slot === 1),
      body = { version: occurrence.version, idempotencyKey: key() };
    const results = await Promise.all([
      ok('POST', `/reminders/${occurrence.id}/send`, body),
      ok('POST', `/reminders/${occurrence.id}/send`, body),
    ]);
    assert.deepEqual(results[0], results[1]);
    assert.equal(
      (await api('POST', `/reminders/${occurrence.id}/send`, { ...body, version: body.version + 100 })).status,
      409,
    );
    assert.equal((await captureReminder(results[0].outboxId)).status, 'DELIVERED_LOCAL');
    const saved = await documentReminders('QUOTE', quote.id);
    assert.equal(saved.occurrences.find((row) => row.id === occurrence.id).state, 'DELIVERED_LOCAL');
    assert.equal(saved.attempts.length, 1);
    assert.equal(saved.attempts[0].result, 'DELIVERED_LOCAL');
    assert.equal(saved.attempts[0].balanceCents, 10000);
    assert.deepEqual(saved.attempts[0].recipients.map((row) => row.email).sort(), [client.email, contact.email].sort());
    assert.ok(saved.attempts[0].subject && saved.attempts[0].body);
    // The message states the total, so reading it needs Show pricing.
    const { permissions } = await ok('GET', `/users/${office.id}/permissions`);
    await ok('PUT', `/users/${office.id}/permissions`, { permissions: { ...permissions, showPricing: false } });
    const [unpriced] = (await documentReminders('QUOTE', quote.id, officeCookie)).attempts;
    assert.deepEqual([unpriced.result, unpriced.subject, unpriced.body], ['DELIVERED_LOCAL', null, null]);
    await ok('PUT', `/users/${office.id}/permissions`, { permissions });
    assert.equal(
      (
        await api('POST', `/reminders/${occurrence.id}/cancel`, {
          version: saved.occurrences.find((row) => row.id === occurrence.id).version,
          reason: 'Too late',
        })
      ).status,
      409,
    );
    const mailbox = await (await fetch('http://127.0.0.1:58025/api/v1/messages?limit=1000')).json();
    const actual = mailbox.messages.filter(
      (message) =>
        message.MessageID === `outbox-${results[0].outboxId}@open-fieldwork.invalid` ||
        message.MessageID === `<outbox-${results[0].outboxId}@open-fieldwork.invalid>`,
    );
    assert.equal(actual.length, 1, 'Exact reminder was captured by actual local SMTP');
    assert.deepEqual(actual[0].To.map((address) => address.Address).sort(), [client.email, contact.email].sort());
    assert.match(actual[0].Subject, /^\[Local sandbox\]/);
  });
  await t.test(
    'new contacts and changed addresses never join a prior episode, and opt-outs block manual send',
    async () => {
      const quote = await newQuote();
      await sendQuote(quote.id);
      await captureOriginal('QUOTE', quote.id);
      const newContact = await ok('POST', `/clients/${client.id}/contacts`, {
        name: 'Added later',
        email: `later-${suffix}@example.invalid`,
        isBillingContact: true,
      });
      await ok('PATCH', `/clients/${client.id}`, { email: `changed-${suffix}@example.invalid` });
      await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { quoteFollowupsEnabled: false });
      const detail = await documentReminders('QUOTE', quote.id),
        occurrence = detail.occurrences.find((row) => row.slot === 1);
      assert.equal(occurrence.capabilities.canSendNow, false);
      assert.equal(
        (await api('POST', `/reminders/${occurrence.id}/send`, { version: occurrence.version, idempotencyKey: key() }))
          .status,
        409,
      );
      await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { quoteFollowupsEnabled: true });
      const request = await queued('QUOTE', quote.id);
      assert.equal((await captureReminder(request.outboxId)).status, 'DELIVERED_LOCAL');
      const saved = await documentReminders('QUOTE', quote.id);
      assert.deepEqual(
        saved.attempts[0].recipients.map((row) => row.email),
        [contact.email],
      );
      await ok('PATCH', `/clients/${client.id}`, { email: client.email });
      await ok('PATCH', `/clients/${client.id}/contacts/${newContact.id}`, { active: false });
    },
  );
  await t.test('pause/resume and permanent cancellation respect versions and retain a consumed slot', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    let detail = await captureOriginal('QUOTE', quote.id);
    const version = detail.episode.version;
    detail = await ok('PATCH', `/quotes/${quote.id}/reminders`, { version, paused: true });
    assert.equal(detail.episode.paused, true);
    assert.ok(detail.occurrences.every((row) => row.state === 'CANCELED'));
    assert.equal((await api('PATCH', `/quotes/${quote.id}/reminders`, { version, paused: false })).status, 409);
    detail = await ok('PATCH', `/quotes/${quote.id}/reminders`, { version: detail.episode.version, paused: false });
    assert.ok(detail.occurrences.every((row) => row.state === 'SCHEDULED'));
    const first = detail.occurrences.find((row) => row.slot === 1);
    await ok('POST', `/reminders/${first.id}/cancel`, {
      version: first.version,
      reason: 'Client asked to skip this follow-up',
    });
    await updateRules((rules) => {
      rules.quoteRules[0].subject = 'Updated follow-up #{{document_number}}';
      return rules;
    });
    await reconcile();
    detail = await documentReminders('QUOTE', quote.id);
    const canceled = detail.occurrences.find((row) => row.id === first.id);
    assert.equal(canceled.state, 'CANCELED');
    assert.equal(canceled.userCanceled, true);
    assert.equal(
      (await api('POST', `/reminders/${first.id}/send`, { version: canceled.version, idempotencyKey: key() })).status,
      409,
    );
    assert.equal(
      (
        await api(
          'POST',
          `/reminders/${first.id}/cancel`,
          { version: canceled.version, reason: 'Foreign attempt' },
          foreignCookie,
        )
      ).status,
      404,
    );
  });
  await t.test(
    'a recipient excluded from the original capture cannot gain follow-ups by later reactivation',
    async () => {
      const quote = await newQuote();
      await sendQuote(quote.id);
      await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { active: false });
      await captureOriginal('QUOTE', quote.id);
      await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { active: true });
      const request = await queued('QUOTE', quote.id);
      assert.equal((await captureReminder(request.outboxId)).status, 'DELIVERED_LOCAL');
      const saved = await documentReminders('QUOTE', quote.id);
      assert.deepEqual(
        saved.attempts[0].recipients.map((row) => row.email),
        [client.email],
      );
    },
  );
});

test('document transitions and delivery authorization prevent obsolete reminders', async (t) => {
  await t.test('staff approval, changes and archive cancel queued work before authorization', async () => {
    for (const action of ['approve', 'request_changes', 'archive']) {
      const quote = await newQuote();
      await sendQuote(quote.id);
      await captureOriginal('QUOTE', quote.id);
      const request = await queued('QUOTE', quote.id);
      await ok('POST', `/quotes/${quote.id}/transition`, { action });
      assert.equal(await worker.runOnce(await claimableAt(request.outboxId), request.outboxId), false);
      const saved = await documentReminders('QUOTE', quote.id);
      assert.equal(saved.attempts.length, 0);
      assert.ok(saved.occurrences.every((row) => row.state === 'CANCELED'));
      assert.equal((await api('POST', `/communications/${request.outboxId}/retry`, {})).status, 409);
    }
  });
  await t.test('portal approval cancels reminders through the customer mutation path', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    await captureOriginal('QUOTE', quote.id);
    const request = await queued('QUOTE', quote.id);
    const access = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = new URLSearchParams(new URL(access.url).hash.slice(1)).get('token');
    const response = await fetch(`${base}/portal/quotes/${quote.id}/approve`, {
      method: 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', 'x-portal-token': token },
      body: JSON.stringify({
        name: 'Synthetic client approval',
        expectedSentAt: (await ok('GET', `/quotes/${quote.id}`)).sentAt,
      }),
    });
    assert.equal(response.status, 201);
    assert.equal(await worker.runOnce(await claimableAt(request.outboxId), request.outboxId), false);
    assert.equal((await documentReminders('QUOTE', quote.id)).attempts.length, 0);
  });
  await t.test('quote resend creates a fresh episode and cannot revive the previous slot', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    const first = await captureOriginal('QUOTE', quote.id);
    const request = await queued('QUOTE', quote.id);
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'request_changes' });
    await sendQuote(quote.id);
    const current = await documentReminders('QUOTE', quote.id);
    assert.notEqual(current.episode.id, first.episode.id);
    assert.notEqual(current.episode.originalOutboxId, first.episode.originalOutboxId);
    assert.equal(current.occurrences.filter((row) => row.episodeId === current.episode.id).length, 2);
    assert.ok(
      current.occurrences.filter((row) => row.episodeId === first.episode.id).every((row) => row.state === 'CANCELED'),
    );
    assert.equal((await api('POST', `/communications/${request.outboxId}/retry`, {})).status, 409);
  });
  // A quote awaiting a response is sent again without leaving that state; the
  // new email starts a new follow-up schedule and the pending one is cancelled.
  await t.test('Resend from Awaiting response sends the quote again and replaces the follow-up schedule', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    const first = await captureOriginal('QUOTE', quote.id);
    const firstSent = (await db.quote.findUniqueOrThrow({ where: { id: quote.id } })).sentAt;
    const resent = await ok('POST', `/quotes/${quote.id}/transition`, { action: 'resend' });
    assert.equal(resent.status, 'AWAITING_RESPONSE');
    assert.ok(new Date(resent.sentAt) > firstSent, 'the sent date moves to the resend');
    const current = await documentReminders('QUOTE', quote.id);
    assert.notEqual(current.episode.id, first.episode.id);
    assert.equal(current.occurrences.filter((row) => row.episodeId === current.episode.id).length, 2, 'a new schedule');
    assert.ok(
      current.occurrences.filter((row) => row.episodeId === first.episode.id).every((row) => row.state === 'CANCELED'),
      'the earlier schedule is cancelled',
    );
    const sends = await db.outboxEvent.findMany({
      where: { companyId: company.id, type: 'quote.send_requested', payload: { path: ['quoteId'], equals: quote.id } },
    });
    assert.equal(sends.length, 2, 'a second quote email is queued');
    assert.ok(
      await db.auditLog.findFirst({ where: { companyId: company.id, action: 'quote.resend', entityId: quote.id } }),
    );
    const draft = await newQuote();
    const refused = await api('POST', `/quotes/${draft.id}/transition`, { action: 'resend' });
    assert.deepEqual([refused.status, refused.data.message], [409, 'A quote that is a draft cannot be sent again']);
    assert.equal((await api('POST', `/quotes/${quote.id}/transition`, { action: 'resend' }, fieldCookie)).status, 403);
  });
  await t.test(
    'partial payment renders the current balance, while full payment cancels the remaining slot',
    async () => {
      const invoice = await newInvoice({ dueAt: new Date(Date.now() - 86400000).toISOString() });
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      await captureOriginal('INVOICE', invoice.id);
      const request = await queued('INVOICE', invoice.id);
      await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 2500,
        method: 'CASH',
        idempotencyKey: key(),
      });
      assert.equal((await captureReminder(request.outboxId)).status, 'DELIVERED_LOCAL');
      let detail = await documentReminders('INVOICE', invoice.id);
      assert.equal(detail.attempts[0].balanceCents, 7500);
      assert.equal(detail.attempts[0].documentStatus, 'PARTIALLY_PAID');
      assert.match(detail.attempts[0].body, /75/);
      const next = await queued('INVOICE', invoice.id, 2);
      await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 7500,
        method: 'CASH',
        idempotencyKey: key(),
      });
      assert.equal(await worker.runOnce(await claimableAt(next.outboxId), next.outboxId), false);
      detail = await documentReminders('INVOICE', invoice.id);
      assert.equal(detail.attempts.length, 1);
      assert.equal(detail.occurrences.find((row) => row.slot === 2).state, 'CANCELED');
      const episodeId = detail.episode.id;
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      assert.equal((await documentReminders('INVOICE', invoice.id)).episode.id, episodeId);
    },
  );
  await t.test('future due dates, missing due dates and zero invoices cannot manually dispatch', async () => {
    for (const extra of [
      { dueAt: new Date(Date.now() + 86400000 * 7).toISOString() },
      {},
      { dueAt: new Date().toISOString(), lineItems: [{ name: 'No-charge service', quantity: 1, unitPriceCents: 0 }] },
    ]) {
      const invoice = await newInvoice(extra);
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      // Sending now fills a missing due date from the client's payment term, so an invoice
      // without one is one sent before migration 077; clear it before its original send is captured.
      if (!extra.dueAt)
        await db.invoice.update({ where: { id: invoice.id }, data: { dueAt: null, paymentTermName: null } });
      const detail = await captureOriginal('INVOICE', invoice.id);
      assert.ok(detail.occurrences.every((row) => row.capabilities.canSendNow === false));
      for (const occurrence of detail.occurrences)
        assert.equal(
          (
            await api('POST', `/reminders/${occurrence.id}/send`, {
              version: occurrence.version,
              idempotencyKey: key(),
            })
          ).status,
          409,
        );
    }
  });
  await t.test(
    'recipient opt-out committed after queueing suppresses delivery and records no authorized envelope',
    async () => {
      const quote = await newQuote();
      await sendQuote(quote.id);
      await captureOriginal('QUOTE', quote.id);
      const request = await queued('QUOTE', quote.id);
      await ok('PATCH', `/clients/${client.id}`, { quoteFollowupsEnabled: false });
      await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { quoteFollowupsEnabled: false });
      await worker.runOnce(await claimableAt(request.outboxId), request.outboxId);
      const detail = await documentReminders('QUOTE', quote.id);
      assert.equal(detail.attempts.length, 0);
      assert.notEqual(
        (await db.outboxEvent.findUniqueOrThrow({ where: { id: request.outboxId } })).status,
        'DELIVERED_LOCAL',
      );
      assert.equal((await api('POST', `/communications/${request.outboxId}/retry`, {})).status, 409);
      await ok('PATCH', `/clients/${client.id}`, { quoteFollowupsEnabled: true });
      await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { quoteFollowupsEnabled: true });
    },
  );
  await t.test('settings disable is effective before reconciliation and generic retry cannot bypass it', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    await captureOriginal('QUOTE', quote.id);
    const request = await queued('QUOTE', quote.id);
    await updateRules((rules) => {
      rules.quoteRules.forEach((rule) => {
        rule.enabled = false;
      });
      return rules;
    });
    await worker.runOnce(await claimableAt(request.outboxId), request.outboxId);
    assert.equal((await documentReminders('QUOTE', quote.id)).attempts.length, 0);
    assert.equal((await api('POST', `/communications/${request.outboxId}/retry`, {})).status, 409);
    await reconcile();
    await updateRules((rules) => {
      rules.quoteRules.forEach((rule) => {
        rule.enabled = true;
      });
      return rules;
    });
    await reconcile();
  });
});

test('leased reminder delivery, retries and documented in-flight boundaries', async (t) => {
  await t.test('authorization waits for an overlapping contact opt-out and rechecks after its commit', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    await captureOriginal('QUOTE', quote.id);
    const request = await queued('QUOTE', quote.id);
    await ok('PATCH', `/clients/${client.id}`, { quoteFollowupsEnabled: false });
    const locked = Promise.withResolvers(),
      release = Promise.withResolvers();
    const mutation = db.$transaction(
      async (tx) => {
        const [{ pid }] = await tx.$queryRaw`SELECT pg_backend_pid() AS pid`;
        await tx.clientContact.update({ where: { id: contact.id }, data: { quoteFollowupsEnabled: false } });
        locked.resolve(pid);
        await release.promise;
      },
      { timeout: 20000 },
    );
    let delivery;
    try {
      const pid = await Promise.race([
        locked.promise,
        delay(5000).then(() => {
          throw new Error('Contact mutation did not acquire its row');
        }),
      ]);
      delivery = worker.runOnce(await claimableAt(request.outboxId), request.outboxId);
      let gateWaiting = false;
      for (let count = 0; count < 100; count++) {
        const [{ waiting }] =
          await db.$queryRaw`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND ${pid}::int = ANY(pg_blocking_pids(pid)) AND query LIKE '%ClientContact%' AND query LIKE '%FOR UPDATE%') AS waiting`;
        if (waiting) {
          gateWaiting = true;
          break;
        }
        await delay(25);
      }
      assert.equal(gateWaiting, true, 'Final authorization must wait on the in-progress recipient mutation');
    } finally {
      release.resolve();
      await mutation;
      if (delivery) await delivery;
    }
    const detail = await documentReminders('QUOTE', quote.id);
    assert.equal(detail.attempts.length, 0);
    assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: request.outboxId } })).status, 'CANCELED');
    await ok('PATCH', `/clients/${client.id}`, { quoteFollowupsEnabled: true });
    await ok('PATCH', `/clients/${client.id}/contacts/${contact.id}`, { quoteFollowupsEnabled: true });
  });
  await t.test('two workers cannot authorize the same leased event concurrently', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    await captureOriginal('QUOTE', quote.id);
    const request = await queued('QUOTE', quote.id);
    const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
    const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
    const second = new CommunicationsService(db, new LocalMailAdapter(), undefined, reminders);
    const outcomes = await Promise.all([
      worker.runOnce(await claimableAt(request.outboxId), request.outboxId),
      second.runOnce(await claimableAt(request.outboxId), request.outboxId),
    ]);
    assert.equal(outcomes.filter(Boolean).length, 1);
    const detail = await documentReminders('QUOTE', quote.id);
    assert.equal(detail.attempts.length, 1);
    assert.equal(detail.attempts[0].result, 'DELIVERED_LOCAL');
  });
  await t.test(
    'failed delivery retains an immutable attempt and retry renders a new partial-payment balance',
    async () => {
      const invoice = await newInvoice({ dueAt: new Date(Date.now() - 86400000).toISOString() });
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      await captureOriginal('INVOICE', invoice.id);
      const request = await queued('INVOICE', invoice.id);
      await db.outboxEvent.update({ where: { id: request.outboxId }, data: { attempts: 4 } });
      const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
      const failing = new CommunicationsService(
        db,
        {
          config: { enabled: true },
          deliver: async () => {
            throw Object.assign(new Error('Synthetic local SMTP failure'), { code: 'ECONNREFUSED' });
          },
        },
        undefined,
        reminders,
      );
      await failing.runOnce(await claimableAt(request.outboxId), request.outboxId);
      let detail = await documentReminders('INVOICE', invoice.id);
      assert.equal(detail.attempts.length, 1);
      assert.equal(detail.attempts[0].result, 'FAILED');
      assert.equal(detail.attempts[0].balanceCents, 10000);
      const firstAttempt = structuredClone(detail.attempts[0]);
      assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: request.outboxId } })).status, 'FAILED');
      await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 2000,
        method: 'CASH',
        idempotencyKey: key(),
      });
      await ok('POST', `/communications/${request.outboxId}/retry`, {});
      assert.equal((await captureReminder(request.outboxId)).status, 'DELIVERED_LOCAL');
      detail = await documentReminders('INVOICE', invoice.id);
      assert.equal(detail.attempts.length, 2);
      assert.deepEqual(
        detail.attempts.find((attempt) => attempt.id === firstAttempt.id),
        firstAttempt,
      );
      const latest = detail.attempts.find((attempt) => attempt.result === 'DELIVERED_LOCAL');
      assert.equal(latest.balanceCents, 8000);
      assert.match(latest.body, /80/);
    },
  );
  await t.test('an authorized in-flight capture can finish after payment and cannot be falsely recalled', async () => {
    const invoice = await newInvoice({ dueAt: new Date(Date.now() - 86400000).toISOString() });
    await ok('POST', `/invoices/${invoice.id}/issue`, {});
    await captureOriginal('INVOICE', invoice.id);
    const request = await queued('INVOICE', invoice.id);
    const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
    const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
    const actual = new LocalMailAdapter();
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers();
    const delayed = new CommunicationsService(
      db,
      {
        config: actual.config,
        deliver: async (input) => {
          entered.resolve();
          await release.promise;
          return actual.deliver(input);
        },
      },
      undefined,
      reminders,
    );
    const running = delayed.runOnce(await claimableAt(request.outboxId), request.outboxId);
    try {
      await Promise.race([
        entered.promise,
        delay(10000).then(() => {
          throw new Error('Delivery authorization was not reached');
        }),
      ]);
      const during = await documentReminders('INVOICE', invoice.id);
      assert.equal(during.attempts[0].result, 'AUTHORIZED');
      const occurrence = during.occurrences.find((row) => row.id === request.occurrence.id);
      assert.equal(
        (
          await api('POST', `/reminders/${occurrence.id}/cancel`, {
            version: occurrence.version,
            reason: 'Cannot recall after authorization',
          })
        ).status,
        409,
      );
      await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 10000,
        method: 'CASH',
        idempotencyKey: key(),
      });
    } finally {
      release.resolve();
      await running;
    }
    const saved = await documentReminders('INVOICE', invoice.id);
    assert.equal(saved.attempts[0].result, 'DELIVERED_LOCAL');
    assert.equal(
      saved.attempts[0].balanceCents,
      10000,
      'Retained attempt reflects its pre-payment authorization boundary',
    );
    assert.equal((await ok('GET', `/invoices/${invoice.id}`)).status, 'PAID');
  });
});

async function dispatchUntil(predicate, now) {
  for (let count = 0; count < 200; count++) {
    if (await predicate()) return;
    if (!(await reminders.dispatchOnce(now, company.id))) break;
  }
  assert.ok(await predicate(), 'Scoped reminder dispatcher must reach the target within its bounded work');
}
test('durable timing, configuration reconciliation and queue scope', async (t) => {
  await t.test('zero-day quote is scheduled on a new send and dispatches after original capture', async () => {
    await updateRules((rules) => {
      rules.quoteRules[0].daysAfter = 0;
      rules.quoteRules[1].daysAfter = 5;
      return rules;
    });
    const quote = await newQuote();
    await sendQuote(quote.id);
    const initial = await documentReminders('QUOTE', quote.id);
    const first = initial.occurrences.find((row) => row.slot === 1);
    assert.equal(first.state, 'SCHEDULED');
    assert.ok(new Date(first.dueAt) <= new Date());
    await reconcile();
    assert.equal(
      (await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } })).state,
      'SCHEDULED',
      'Configuration reconciliation must retain a newly sent current-version zero-day slot',
    );
    const beforeCapture = new Date();
    await dispatchUntil(
      async () =>
        (await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } })).reason ===
        'ORIGINAL_NOT_DELIVERED',
      beforeCapture,
    );
    const awaitingCapture = await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(awaitingCapture.state, 'SCHEDULED');
    assert.equal(awaitingCapture.outboxId, null);
    await captureOriginal('QUOTE', quote.id);
    const afterBackoff = new Date(beforeCapture.getTime() + 61000);
    await dispatchUntil(
      async () => (await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } })).state === 'QUEUED',
      afterBackoff,
    );
    const scheduled = await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal((await captureReminder(scheduled.outboxId, afterBackoff)).status, 'DELIVERED_LOCAL');
    await updateRules((rules) => {
      rules.quoteRules[0].subject = 'Changed after delivery #{{document_number}}';
      return rules;
    });
    await reconcile();
    const after = await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(after.state, 'DELIVERED_LOCAL');
    assert.equal(after.outboxId, scheduled.outboxId);
  });
  await t.test('activation and template edits never catch up newly computed past dates', async () => {
    await updateRules((rules) => {
      rules.quoteRules[0].enabled = false;
      return rules;
    });
    await reconcile();
    const quote = await newQuote();
    await sendQuote(quote.id);
    await captureOriginal('QUOTE', quote.id);
    await updateRules((rules) => {
      rules.quoteRules[0].enabled = true;
      return rules;
    });
    await reconcile();
    const detail = await documentReminders('QUOTE', quote.id),
      first = detail.occurrences.find((row) => row.slot === 1);
    assert.equal(first.state, 'SKIPPED');
    assert.equal(first.reason, 'PAST_CONFIGURATION');
    assert.equal(detail.attempts.length, 0);
    assert.equal(first.capabilities.canSendNow, false);
  });
  await t.test('timezone revision recomputes future invoice clocks and preserves original send evidence', async () => {
    const invoice = await newInvoice({ dueAt: new Date(Date.now() + 86400000 * 30).toISOString() });
    await ok('POST', `/invoices/${invoice.id}/issue`, {});
    const first = await captureOriginal('INVOICE', invoice.id);
    const old = first.occurrences.find((row) => row.slot === 1),
      settings = await ok('GET', '/reminder-settings');
    await ok('PATCH', '/settings', { timeZone: 'America/New_York' });
    const changed = await ok('GET', '/reminder-settings');
    assert.equal(changed.version, settings.version + 1);
    assert.equal(changed.reconciliation.version, changed.version);
    await reconcile();
    const current = await documentReminders('INVOICE', invoice.id),
      updated = current.occurrences.find((row) => row.slot === 1);
    assert.equal(updated.timeZone, 'America/New_York');
    assert.match(updated.dueLocal, /08:00$/);
    assert.notEqual(updated.dueAt, old.dueAt);
    assert.deepEqual(current.episode.originalRecipients, first.episode.originalRecipients);
    await ok('PATCH', '/settings', { timeZone: 'Asia/Kolkata' });
    await reconcile();
  });
  await t.test(
    'only the newest overdue slot queues after an outage and a new scheduler instance preserves its identity',
    async () => {
      await updateRules((rules) => {
        rules.quoteRules[0].daysAfter = 2;
        rules.quoteRules[1].daysAfter = 5;
        return rules;
      });
      await reconcile();
      const quote = await newQuote();
      await sendQuote(quote.id);
      const detail = await captureOriginal('QUOTE', quote.id);
      const first = detail.occurrences.find((row) => row.slot === 1),
        second = detail.occurrences.find((row) => row.slot === 2);
      const future = new Date(Math.max(Date.parse(first.dueAt), Date.parse(second.dueAt)) + 1000);
      const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
      const restarted = new RemindersService(db);
      const previous = reminders;
      reminders = restarted;
      try {
        await dispatchUntil(
          async () => (await db.reminderOccurrence.findUniqueOrThrow({ where: { id: second.id } })).state === 'QUEUED',
          future,
        );
        const a = await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } }),
          b = await db.reminderOccurrence.findUniqueOrThrow({ where: { id: second.id } });
        assert.equal(a.state, 'SKIPPED');
        assert.ok(a.reason);
        assert.ok(b.outboxId);
        assert.equal((await captureReminder(b.outboxId, future)).status, 'DELIVERED_LOCAL');
        await restarted.dispatchOnce(future, company.id);
        assert.equal(
          (await db.reminderOccurrence.findUniqueOrThrow({ where: { id: second.id } })).outboxId,
          b.outboxId,
        );
      } finally {
        reminders = previous;
      }
    },
  );
  await t.test('an already captured newer slot suppresses an older missed slot after an outage', async () => {
    const quote = await newQuote();
    await sendQuote(quote.id);
    const detail = await captureOriginal('QUOTE', quote.id);
    const first = detail.occurrences.find((row) => row.slot === 1),
      second = detail.occurrences.find((row) => row.slot === 2);
    const manual = await queued('QUOTE', quote.id, 2);
    assert.equal((await captureReminder(manual.outboxId)).status, 'DELIVERED_LOCAL');
    const future = new Date(Math.max(Date.parse(first.dueAt), Date.parse(second.dueAt)) + 1000);
    await dispatchUntil(
      async () => (await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } })).state === 'SKIPPED',
      future,
    );
    const skipped = await db.reminderOccurrence.findUniqueOrThrow({ where: { id: first.id } });
    assert.equal(skipped.outboxId, null);
    assert.equal(await db.reminderAttempt.count({ where: { occurrenceId: first.id } }), 0);
    assert.equal(
      (await db.reminderOccurrence.findUniqueOrThrow({ where: { id: second.id } })).outboxId,
      manual.outboxId,
    );
  });
  await t.test('list pagination, state filters and company boundaries apply to retained occurrences', async () => {
    const first = await ok('GET', '/reminders?limit=2');
    assert.equal(first.items.length, 2);
    assert.ok(first.total > 2);
    assert.equal(first.hasMore, true);
    const second = await ok('GET', '/reminders?limit=2&offset=2');
    assert.ok(second.items.every((item) => !first.items.some((before) => before.id === item.id)));
    const captured = await ok('GET', '/reminders?state=DELIVERED_LOCAL&limit=100');
    assert.ok(captured.items.length > 0);
    assert.ok(captured.items.every((item) => item.state === 'DELIVERED_LOCAL'));
    assert.equal((await ok('GET', '/reminders', undefined, foreignCookie)).total, 0);
    assert.equal((await api('GET', '/reminders?documentId=foreign')).status, 400);
    assert.equal((await api('GET', '/reminders?from=2020-01-01T00:00:00Z&to=2023-01-01T00:00:00Z')).status, 400);
    assert.equal((await api('GET', '/reminders?from=2020-01-01T00:00:00Z')).status, 400);
    assert.equal((await api('GET', '/reminders?state=MADE_UP')).status, 400);
  });
});
