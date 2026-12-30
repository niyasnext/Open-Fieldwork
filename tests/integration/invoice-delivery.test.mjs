import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { PDFDocument } = require('pdf-lib');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Delivery-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  admin,
  office,
  field,
  outsider,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie;
let worker, mailWorker, reminders;
const delivered = [];
const key = () => randomUUID();
async function api(method, path, body, cookie = adminCookie) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const type = response.headers.get('content-type') || '',
    raw = type.includes('application/pdf') ? Buffer.from(await response.arrayBuffer()) : await response.text();
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {}
  }
  return { status: response.status, data, headers: response.headers };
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
  const result = await api('POST', '/auth/login', { email: user.email, password }, null);
  assert.equal(result.status, 201);
  return result.headers.get('set-cookie').split(';')[0];
}
const dayMs = 86400000;
const newClient = (extra) => ok('POST', '/clients', { name: `Delivery client ${key()}`, ...extra });
const newInvoice = (client, extra = {}) =>
  ok('POST', '/invoices', {
    clientId: client.id,
    title: `Delivery invoice ${key()}`,
    lineItems: [{ name: 'Delivered service', quantity: 1, unitPriceCents: 10000 }],
    ...extra,
  });
const issued = async (client, extra) => {
  const invoice = await newInvoice(client, extra);
  return ok('POST', `/invoices/${invoice.id}/issue`, {});
};
const email = (invoices, attachPdf = false) => ({
  method: 'EMAIL',
  attachPdf,
  invoiceIds: invoices.map((row) => row.id),
});
const print = (invoices, labelFormat = 'AVERY_5160') => ({
  method: 'PRINT',
  labelFormat,
  invoiceIds: invoices.map((row) => row.id),
});
const preview = (input) => ok('POST', '/invoice-deliveries/preview', input);
async function request(input, idempotencyKey = key()) {
  const seen = await preview(input);
  assert.equal(seen.eligible, true, JSON.stringify(seen.reasons));
  return { ...input, previewToken: seen.previewToken, idempotencyKey };
}
const deliver = async (input, cookie = adminCookie) => ok('POST', '/invoice-deliveries', await request(input), cookie);
const item = (result, invoice) => result.items.find((row) => row.invoiceId === invoice.id);
async function counts() {
  const where = { companyId: company.id };
  return Promise.all([
    db.invoiceDelivery.count({ where }),
    db.invoiceDeliveryItem.count({ where }),
    db.outboxEvent.count({ where }),
    db.reminderEpisode.count({ where }),
    db.payment.count({ where }),
    db.invoice.count({ where: { ...where, status: 'DRAFT' } }),
  ]);
}

// The API process (or a database default) stamps availableAt with a different clock than this test process; on
// Windows that clock can read a few milliseconds ahead, so claim no earlier than the stored stamp.
async function claimableAt(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  return new Date(Math.max(Date.now(), event.availableAt.getTime()));
}
before(async () => {
  company = await db.company.create({
    data: {
      name: `Delivery verification ${suffix}`,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      address: '1 Synthetic Return Lane\nPune',
    },
  });
  foreignCompany = await db.company.create({ data: { name: `Delivery isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  [admin, office, field, outsider] = await Promise.all([
    user('delivery-admin', 'ADMIN'),
    user('delivery-office', 'OFFICE'),
    user('delivery-field', 'FIELD'),
    user('delivery-outsider', 'ADMIN', foreignCompany.id),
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
    if (server.exitCode !== null) throw new Error(`Delivery API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Delivery API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
  const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
  process.env.MAIL_MODE = 'local';
  reminders = new RemindersService(db);
  const documents = new DocumentsService(db);
  worker = new CommunicationsService(
    db,
    {
      config: { enabled: true },
      deliver: async (message) => {
        delivered.push(message);
        return { destination: 'TEST_CAPTURE' };
      },
    },
    undefined,
    reminders,
    documents,
  );
  mailWorker = new CommunicationsService(db, new LocalMailAdapter(), undefined, reminders, documents);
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

test('batch invoice delivery', async (t) => {
  const primary = await newClient({
    email: `primary-${suffix}@example.invalid`,
    billingAddress: '10 Synthetic Road\nPune 411001',
  });
  const billing = await ok('POST', `/clients/${primary.id}/contacts`, {
    name: 'Billing contact',
    email: `billing-${suffix}@example.invalid`,
    isBillingContact: true,
  });
  const offline = await newClient({ billingAddress: '20 Offline Street\nMumbai' });
  const noAddress = await newClient({ email: `no-address-${suffix}@example.invalid` });

  await t.test('options group deliverable invoices and enforce office access and input boundaries', async () => {
    const draft = await newInvoice(primary),
      awaiting = await issued(primary, { dueAt: new Date(Date.now() + 5 * dayMs).toISOString() });
    const pastDue = await issued(primary, { dueAt: new Date(Date.now() - 3 * dayMs).toISOString() });
    const paid = await issued(primary);
    await ok('POST', `/invoices/${paid.id}/payments`, {
      amountCents: paid.totalCents,
      method: 'CASH',
      idempotencyKey: key(),
    });
    const partial = await issued(offline);
    await ok('POST', `/invoices/${partial.id}/payments`, { amountCents: 2500, method: 'CASH', idempotencyKey: key() });
    const options = await ok('GET', '/invoice-deliveries/options?method=EMAIL', undefined, officeCookie);
    const group = (name) => options.groups.find((row) => row.group === name);
    assert.deepEqual(
      options.groups.map((row) => row.group),
      ['DRAFT', 'AWAITING_PAYMENT', 'PAST_DUE'],
    );
    assert.equal(options.companyTimeZone, 'Asia/Kolkata');
    assert.equal(options.limits.invoices, 100);
    assert.ok(group('DRAFT').items.some((row) => row.id === draft.id));
    assert.ok(group('AWAITING_PAYMENT').items.some((row) => row.id === awaiting.id));
    assert.equal(
      group('AWAITING_PAYMENT').items.find((row) => row.id === partial.id).balanceCents,
      partial.totalCents - 2500,
    );
    assert.ok(group('PAST_DUE').items.some((row) => row.id === pastDue.id));
    assert.ok(
      !options.groups.some((row) => row.items.some((entry) => entry.id === paid.id)),
      'Paid invoices are not offered',
    );
    const printOptions = await ok(
      'GET',
      `/invoice-deliveries/options?method=PRINT&search=${encodeURIComponent(primary.name)}`,
    );
    assert.deepEqual(
      printOptions.groups.map((row) => row.group),
      ['AWAITING_PAYMENT', 'PAST_DUE'],
      'Print never offers drafts',
    );
    assert.ok(printOptions.groups.flatMap((row) => row.items).every((row) => row.client.id === primary.id));
    for (const [method, path, body] of [
      ['GET', '/invoice-deliveries/options?method=EMAIL'],
      ['POST', '/invoice-deliveries/preview', email([draft])],
      ['POST', '/invoice-deliveries', { ...email([draft]), previewToken: 'a'.repeat(64), idempotencyKey: key() }],
    ]) {
      assert.equal((await api(method, path, body, fieldCookie)).status, 403);
      assert.equal((await api(method, path, body, null)).status, 401);
    }
    assert.equal((await api('POST', '/invoice-deliveries/preview', email([draft]), foreignCookie)).status, 404);
    for (const invalid of [
      { ...email([draft]), companyId: foreignCompany.id },
      { method: 'EMAIL', invoiceIds: [draft.id, draft.id] },
      { ...email([draft]), labelFormat: 'AVERY_5160' },
      { ...print([awaiting]), attachPdf: true },
      { method: 'PRINT', invoiceIds: [awaiting.id] },
      { method: 'EMAIL', invoiceIds: [] },
    ])
      assert.equal(
        (await api('POST', '/invoice-deliveries/preview', invalid)).status,
        400,
        JSON.stringify(invalid).slice(0, 90),
      );
    assert.equal((await api('GET', '/invoice-deliveries/options?method=EMAIL&status=DRAFT')).status, 400);
  });

  await t.test(
    'email delivery issues drafts, re-sends without new reminder episodes and skips explicitly',
    async () => {
      const draft = await newInvoice(primary, { dueAt: new Date(Date.now() + 10 * dayMs).toISOString() });
      const pastDue = await issued(primary, { dueAt: new Date(Date.now() - 2 * dayMs).toISOString() });
      const silent = await issued(offline),
        settled = await issued(primary);
      await ok('POST', `/invoices/${settled.id}/payments`, {
        amountCents: settled.totalCents,
        method: 'CASH',
        idempotencyKey: key(),
      });
      const episodeFacts = async () =>
        (
          await db.reminderEpisode.findMany({
            where: { invoiceId: pastDue.id },
            orderBy: { id: 'asc' },
            include: { occurrences: { orderBy: { slot: 'asc' } } },
          })
        ).map((row) => ({
          id: row.id,
          requestedAt: row.requestedAt.toISOString(),
          supersededAt: row.supersededAt,
          originalOutboxId: row.originalOutboxId,
          occurrences: row.occurrences.map((slot) => [slot.id, slot.slot, slot.dueAt.toISOString()]),
        }));
      const episodesBefore = await episodeFacts();
      const input = email([draft, pastDue, silent, settled], true),
        seen = await preview(input);
      const planned = (row) => seen.items.find((entry) => entry.invoiceId === row.id);
      assert.equal(planned(draft).outcome, 'ISSUE_AND_EMAIL');
      assert.equal(planned(pastDue).outcome, 'EMAIL');
      assert.equal(planned(pastDue).group, 'PAST_DUE');
      assert.deepEqual([planned(silent).outcome, planned(silent).reason], ['SKIP', 'NO_EMAIL_RECIPIENTS']);
      assert.deepEqual([planned(settled).outcome, planned(settled).reason], ['SKIP', 'NOT_DELIVERABLE_STATUS']);
      assert.deepEqual(
        planned(draft)
          .recipients.map((row) => row.email)
          .sort(),
        [primary.email, billing.email].sort(),
      );
      assert.deepEqual(seen.summary, {
        issueAndEmail: 1,
        email: 1,
        remindersStarted: 0,
        print: 0,
        skip: 2,
        labels: 0,
        labelsMissing: 0,
      });
      assert.equal(planned(draft).startsReminders, true);
      assert.equal(planned(pastDue).startsReminders, false, 'An already emailed invoice keeps its episode');
      const before = await counts();
      assert.deepEqual(await counts(), before, 'Preview writes nothing');
      const body = { ...input, previewToken: seen.previewToken, idempotencyKey: key() };
      const made = await ok('POST', '/invoice-deliveries', body, officeCookie);
      assert.deepEqual([item(made, draft).outcome, item(made, draft).statusAfter], ['ISSUED_AND_QUEUED', 'ISSUED']);
      assert.equal(item(made, pastDue).outcome, 'QUEUED');
      assert.equal(item(made, silent).outcome, 'SKIPPED');
      assert.equal(item(made, settled).reason, 'NOT_DELIVERABLE_STATUS');
      assert.deepEqual(
        await ok('POST', '/invoice-deliveries', body, officeCookie),
        made,
        'An exact retry replays the stored result',
      );
      assert.equal(
        (await api('POST', '/invoice-deliveries', { ...body, attachPdf: false }, officeCookie)).status,
        409,
        'A reused key with different input conflicts',
      );
      assert.deepEqual(await ok('GET', `/invoice-deliveries/${made.deliveryId}`), made);
      const after = await counts();
      assert.deepEqual(
        after.map((value, index) => value - before[index]),
        [1, 4, 2, 1, 0, -1],
        'One run, four outcomes, two local sends, one new episode for the issued draft, no payment',
      );
      assert.equal((await ok('GET', `/invoices/${draft.id}`)).status, 'ISSUED');
      assert.equal((await ok('GET', `/invoices/${silent.id}`)).status, 'ISSUED', 'Skipped invoices are untouched');
      const episodesAfter = await episodeFacts();
      assert.equal(episodesBefore.length, 1);
      assert.deepEqual(episodesAfter, episodesBefore, 'A re-send keeps the existing reminder episode and its slots');
      const draftEvent = await db.outboxEvent.findUniqueOrThrow({ where: { id: item(made, draft).outboxEventId } }),
        resendEvent = await db.outboxEvent.findUniqueOrThrow({ where: { id: item(made, pastDue).outboxEventId } });
      assert.equal(draftEvent.payload.attachPdf, true);
      assert.equal(typeof draftEvent.payload.episodeId, 'string');
      assert.equal(resendEvent.payload.episodeId, undefined);
      delivered.length = 0;
      for (const event of [draftEvent, resendEvent])
        assert.equal(await worker.runOnce(await claimableAt(event.id), event.id), true);
      assert.equal(delivered.length, 2);
      for (const message of delivered) {
        assert.equal(message.attachments.length, 1);
        assert.match(message.attachments[0].filename, /^invoice-\d+\.pdf$/);
        assert.equal(message.attachments[0].content.subarray(0, 5).toString(), '%PDF-');
        assert.match(message.text, /PDF is attached/);
        assert.deepEqual([...message.to].sort(), [primary.email, billing.email].sort());
      }
      assert.ok(
        (await db.reminderEpisode.findFirstOrThrow({ where: { originalOutboxId: draftEvent.id } })).capturedAt,
        'The issued draft captures its original recipients',
      );
      const options = await ok('GET', '/invoice-deliveries/options?method=EMAIL');
      assert.equal(
        options.groups.flatMap((row) => row.items).find((row) => row.id === pastDue.id).lastDelivery.outcome,
        'QUEUED',
      );
    },
  );

  // One edited template for the run; each invoice fills its own.
  await t.test('a batch email can use an edited template that each invoice fills with its own values', async () => {
    const first = await issued(primary),
      second = await newInvoice(primary);
    const template = {
      subject: 'Invoice #{{document_number}} for {{client_name}}',
      body: 'Hello {{client_name}},\nInvoice #{{document_number}} has a balance of {{balance}}.',
    };
    // An unknown variable, a two-line subject and a template on printing are refused before anything is planned.
    for (const invalid of [
      { ...email([first, second]), template: { ...template, body: 'Total {{amount}}' } },
      { ...email([first, second]), template: { ...template, subject: 'Two\nlines' } },
      { ...print([first]), template },
    ]) {
      assert.equal(
        (await api('POST', '/invoice-deliveries/preview', invalid)).status,
        400,
        JSON.stringify(invalid).slice(0, 120),
      );
    }
    const both = await api('POST', '/invoice-deliveries', {
      ...email([first]),
      template,
      message: { subject: 'Hi', body: 'There' },
      previewToken: 'a'.repeat(64),
      idempotencyKey: key(),
    });
    assert.deepEqual(
      [both.status, both.data.message],
      [400, 'Change the message or the template for this delivery, not both'],
    );
    const made = await deliver({ ...email([first, second]), template });
    const events = await Promise.all(
      [first, second].map((row) => db.outboxEvent.findUniqueOrThrow({ where: { id: item(made, row).outboxEventId } })),
    );
    for (const event of events) assert.deepEqual(event.payload.messageTemplate, template);
    delivered.length = 0;
    for (const event of events) assert.equal(await worker.runOnce(await claimableAt(event.id), event.id), true);
    const numbers = [first, second].map((row) => db.invoice.findUniqueOrThrow({ where: { id: row.id } }));
    const [one, two] = await Promise.all(numbers);
    assert.deepEqual(
      delivered.map((message) => message.subject).sort(),
      [`Invoice #${one.number} for ${primary.name}`, `Invoice #${two.number} for ${primary.name}`].sort(),
    );
    for (const message of delivered)
      assert.match(message.text, new RegExp(`^Hello ${primary.name},\\nInvoice #\\d+ has a balance of `));
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'invoice.delivery_queued', entityId: first.id },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(audit.metadata.templateEdited, true);
  });

  await t.test('the SMTP transport accepts the attached invoice PDF', async () => {
    const invoice = await issued(primary),
      made = await deliver(email([invoice], true));
    const outboxId = item(made, invoice).outboxEventId;
    assert.equal(await mailWorker.runOnce(await claimableAt(outboxId), outboxId), true);
    assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } })).status, 'DELIVERED_LOCAL');
    const mailbox = await (await fetch('http://127.0.0.1:58025/api/v1/messages?limit=500')).json();
    const message = mailbox.messages.find((row) => row.MessageID === `outbox-${outboxId}@open-fieldwork.invalid`);
    assert.ok(message, 'Captured in the local Mailpit sandbox');
    assert.equal(message.Attachments, 1);
  });

  await t.test('stale previews and changed recipients are rejected without writes', async () => {
    const paidLater = await issued(primary),
      changing = await issued(noAddress),
      issuedElsewhere = await newInvoice(primary);
    const bodies = [
      await request(email([paidLater])),
      await request(email([changing])),
      await request(email([issuedElsewhere])),
    ];
    await ok('POST', `/invoices/${paidLater.id}/payments`, {
      amountCents: paidLater.totalCents,
      method: 'CASH',
      idempotencyKey: key(),
    });
    await ok('POST', `/clients/${noAddress.id}/contacts`, {
      name: 'Late billing contact',
      email: `late-${suffix}@example.invalid`,
      isBillingContact: true,
    });
    await ok('POST', `/invoices/${issuedElsewhere.id}/issue`, {});
    const before = await counts();
    for (const body of bodies) assert.equal((await api('POST', '/invoice-deliveries', body)).status, 409);
    assert.deepEqual(await counts(), before);
    const nothing = await preview(email([paidLater]));
    assert.equal(nothing.eligible, false);
    assert.equal(nothing.previewToken, null);
    assert.equal(nothing.reasons[0].code, 'NOTHING_TO_DELIVER');
    assert.equal(
      (
        await api('POST', '/invoice-deliveries', {
          ...email([paidLater]),
          previewToken: 'f'.repeat(64),
          idempotencyKey: key(),
        })
      ).status,
      409,
    );
  });

  await t.test('a draft whose send would exceed the recipient limit is skipped and stays a draft', async () => {
    const crowded = await newClient({ email: `crowded-${suffix}@example.invalid` });
    await db.clientContact.createMany({
      data: Array.from({ length: 100 }, (_, index) => ({
        companyId: company.id,
        clientId: crowded.id,
        name: `Contact ${index}`,
        email: `crowded-${index}-${suffix}@example.invalid`,
        isBillingContact: true,
      })),
    });
    const draft = await newInvoice(crowded),
      other = await newInvoice(primary);
    const made = await deliver(email([draft, other]));
    assert.deepEqual([item(made, draft).outcome, item(made, draft).reason], ['SKIPPED', 'TOO_MANY_RECIPIENTS']);
    assert.equal((await ok('GET', `/invoices/${draft.id}`)).status, 'DRAFT');
    assert.equal(item(made, other).outcome, 'ISSUED_AND_QUEUED');
  });

  await t.test('print delivery records outcomes and renders merged invoices and reviewed labels', async () => {
    const a = await issued(primary),
      b = await issued(offline),
      c = await issued(noAddress),
      d = await newInvoice(primary),
      e = await issued(primary);
    const seen = await preview(print([a, b, c, d, e]));
    const planned = (row) => seen.items.find((entry) => entry.invoiceId === row.id);
    assert.deepEqual([planned(d).outcome, planned(d).reason], ['SKIP', 'DRAFT_NOT_PRINTABLE']);
    assert.deepEqual(planned(a).labelAddress, [primary.name, '10 Synthetic Road', 'Pune 411001']);
    assert.equal(planned(c).labelAddress, null);
    assert.deepEqual(seen.summary, {
      issueAndEmail: 0,
      email: 0,
      remindersStarted: 0,
      print: 4,
      skip: 1,
      labels: 2,
      labelsMissing: 1,
    });
    assert.equal(planned(a).recipients.length, 0, 'Print previews expose no email recipients');
    const before = await counts(),
      made = await deliver(print([a, b, c, d, e]));
    const after = await counts();
    assert.deepEqual(
      after.map((value, index) => value - before[index]),
      [1, 5, 0, 0, 0, 0],
      'Printing queues no email and changes no status',
    );
    assert.deepEqual(made.items.map((row) => row.outcome).sort(), [
      'PRINTED',
      'PRINTED',
      'PRINTED',
      'PRINTED',
      'SKIPPED',
    ]);
    assert.equal(made.downloads.invoices, `invoice-deliveries/${made.deliveryId}/print/invoices`);
    const invoices = await api('GET', `/${made.downloads.invoices}`, undefined, officeCookie);
    assert.equal(invoices.status, 200);
    assert.equal(invoices.headers.get('cache-control'), 'private, no-store');
    assert.match(
      invoices.headers.get('content-disposition'),
      /attachment; filename="invoice-delivery-.+-invoices\.pdf"/,
    );
    const singlePages = [];
    for (const row of [a, b, c, e])
      singlePages.push((await PDFDocument.load((await api('GET', `/invoices/${row.id}/pdf`)).data)).getPageCount());
    assert.equal(
      (await PDFDocument.load(invoices.data)).getPageCount(),
      singlePages.reduce((sum, pages) => sum + pages, 0),
    );
    const labels = await api('GET', `/${made.downloads.labels}`);
    assert.equal(labels.status, 200);
    const labelPdf = await PDFDocument.load(labels.data);
    assert.equal(labelPdf.getPageCount(), 1);
    assert.deepEqual(labelPdf.getPage(0).getSize(), { width: 612, height: 792 });
    for (const cookie of [fieldCookie, null])
      assert.ok([401, 403].includes((await api('GET', `/${made.downloads.invoices}`, undefined, cookie)).status));
    assert.equal((await api('GET', `/${made.downloads.labels}`, undefined, foreignCookie)).status, 404);
    const envelopes = await deliver(print([a, b], 'ENVELOPE_10'));
    assert.equal(
      (await PDFDocument.load((await api('GET', `/${envelopes.downloads.labels}`)).data)).getPageCount(),
      2,
      'One envelope per client',
    );
    const unlabeled = await deliver(print([c]));
    assert.equal(unlabeled.downloads.labels, null);
    assert.equal((await api('GET', `/invoice-deliveries/${unlabeled.deliveryId}/print/labels`)).status, 409);
    const emailed = await deliver(email([a]));
    assert.equal(
      (await api('GET', `/invoice-deliveries/${emailed.deliveryId}/print/invoices`)).status,
      409,
      'Email runs have no printable files',
    );

    // To the person who asks.
    const queued = await ok('POST', `/invoice-deliveries/${made.deliveryId}/print/email`, {}, officeCookie);
    assert.deepEqual([queued.queued, queued.to], [true, office.email]);
    const printEvent = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.eventId } });
    assert.deepEqual(
      [printEvent.type, printEvent.payload],
      ['invoice.print_files', { deliveryId: made.deliveryId, userId: office.id }],
    );
    delivered.length = 0;
    assert.equal(await worker.runOnce(await claimableAt(printEvent.id), printEvent.id), true);
    const [printMail] = delivered;
    assert.deepEqual(printMail.to, [office.email]);
    assert.equal(printMail.subject, `Printable invoices and mailing labels: ${made.summary.printed} invoices`);
    assert.deepEqual(
      printMail.attachments.map((file) => file.filename),
      [
        `invoice-delivery-${made.deliveryId.slice(-8)}-invoices.pdf`,
        `invoice-delivery-${made.deliveryId.slice(-8)}-labels.pdf`,
      ],
    );
    assert.equal(
      (await PDFDocument.load(printMail.attachments[0].content)).getPageCount(),
      (await PDFDocument.load(invoices.data)).getPageCount(),
      'the same invoices as the download',
    );
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, action: 'invoice.delivery_print_emailed', entityId: made.deliveryId },
      }),
    );
    const unlabeledMail = await ok('POST', `/invoice-deliveries/${unlabeled.deliveryId}/print/email`, {});
    delivered.length = 0;
    assert.equal(await worker.runOnce(await claimableAt(unlabeledMail.eventId), unlabeledMail.eventId), true);
    assert.equal(delivered[0].attachments.length, 1, 'no labels when no client has a billing address');
    assert.match(delivered[0].text, /no mailing labels/);
    assert.equal((await api('POST', `/invoice-deliveries/${emailed.deliveryId}/print/email`, {})).status, 409);
    assert.equal(
      (await api('POST', `/invoice-deliveries/${made.deliveryId}/print/email`, {}, fieldCookie)).status,
      403,
    );
    assert.equal(
      (await api('POST', `/invoice-deliveries/${made.deliveryId}/print/email`, {}, foreignCookie)).status,
      404,
    );
    // Without Show pricing the invoices can neither be downloaded nor sent to oneself.
    const { presets } = await ok('GET', `/users/${office.id}/permissions`);
    await ok('PUT', `/users/${office.id}/permissions`, { permissions: { ...presets.VIEWER, showPricing: false } });
    for (const [method, route] of [
      ['GET', 'print/invoices'],
      ['POST', 'print/email'],
    ]) {
      const refused = await api(
        method,
        `/invoice-deliveries/${made.deliveryId}/${route}`,
        method === 'POST' ? {} : undefined,
        officeCookie,
      );
      assert.deepEqual([refused.status, refused.data.message], [403, 'Show pricing permission required'], route);
    }
    await ok('PUT', `/users/${office.id}/permissions`, { preset: 'MANAGER' });
    assert.equal(
      (await api('POST', `/invoice-deliveries/${made.deliveryId}/print/email`, { to: 'other@example.invalid' })).status,
      400,
    );
  });

  await t.test('mark as sent issues a draft without any message, and its first email starts reminders', async () => {
    const draft = await newInvoice(primary, { dueAt: new Date(Date.now() + 7 * dayMs).toISOString() }),
      zero = await newInvoice(primary, { lineItems: [{ name: 'No charge', quantity: 1, unitPriceCents: 0 }] });
    for (const [cookie, status] of [
      [fieldCookie, 403],
      [null, 401],
      [foreignCookie, 404],
    ])
      assert.equal((await api('POST', `/invoices/${draft.id}/mark-sent`, {}, cookie)).status, status);
    const before = await counts();
    const marked = await ok('POST', `/invoices/${draft.id}/mark-sent`, {}, officeCookie);
    assert.equal(marked.status, 'ISSUED');
    assert.ok(marked.issuedAt);
    assert.equal(
      (await ok('POST', `/invoices/${zero.id}/mark-sent`, {})).status,
      'PAID',
      'A zero total is settled on sending, like issue',
    );
    const again = await ok('POST', `/invoices/${draft.id}/mark-sent`, {});
    assert.equal(again.issuedAt, marked.issuedAt, 'Repeating mark as sent changes nothing');
    const after = await counts();
    assert.deepEqual(
      after.map((value, index) => value - before[index]),
      [0, 0, 0, 0, 0, -2],
      'No delivery, outbox event, reminder episode or payment',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, entityId: draft.id, action: 'invoice.issued' },
    });
    assert.deepEqual(audit.metadata, { delivery: 'MARKED_SENT' });
    const reminders = await ok('GET', `/invoices/${draft.id}/reminders`);
    assert.equal(reminders.episode, null, 'No reminder episode until the invoice is emailed');
    const seen = await preview(email([draft]));
    assert.equal(seen.items[0].outcome, 'EMAIL');
    assert.equal(seen.items[0].startsReminders, true);
    assert.equal(seen.summary.remindersStarted, 1);
    const made = await deliver(email([draft]));
    assert.equal(item(made, draft).remindersStarted, true);
    const episode = await db.reminderEpisode.findFirstOrThrow({ where: { invoiceId: draft.id, supersededAt: null } });
    assert.equal(episode.originalOutboxId, item(made, draft).outboxEventId, 'The first email is the original send');
    assert.equal(await worker.runOnce(await claimableAt(episode.originalOutboxId), episode.originalOutboxId), true);
    assert.ok((await db.reminderEpisode.findUniqueOrThrow({ where: { id: episode.id } })).capturedAt);
    const second = await deliver(email([draft]));
    assert.equal(item(second, draft).remindersStarted, false);
    assert.equal(
      await db.reminderEpisode.count({ where: { invoiceId: draft.id } }),
      1,
      'Later emails keep that episode',
    );
    const issuedDraft = await newInvoice(primary);
    await ok('POST', `/invoices/${issuedDraft.id}/issue`, {});
    const events = await db.outboxEvent.count({ where: { companyId: company.id } });
    assert.equal((await ok('POST', `/invoices/${issuedDraft.id}/mark-sent`, {})).status, 'ISSUED');
    assert.equal(
      await db.outboxEvent.count({ where: { companyId: company.id } }),
      events,
      'Marking an issued invoice queues nothing',
    );
  });

  await t.test('an invoice voided before its email went out is not emailed, also not by a retry', async () => {
    const client = await newClient({ email: `voided-${suffix}@example.invalid` });
    const emailOf = async (invoice) =>
      db.outboxEvent.findFirstOrThrow({
        where: { type: 'invoice.send_requested', payload: { path: ['invoiceId'], equals: invoice.id } },
      });
    const sentBefore = delivered.length;
    const waiting = await issued(client),
      queued = await emailOf(waiting);
    await ok('POST', `/invoices/${waiting.id}/void`, { reason: 'DUPLICATE' });
    assert.equal(await worker.runOnce(await claimableAt(queued.id), queued.id), true);
    const canceled = await db.outboxEvent.findUniqueOrThrow({ where: { id: queued.id } });
    assert.deepEqual([canceled.status, canceled.lastError, canceled.leaseToken], ['CANCELED', 'INVOICE_VOIDED', null]);

    const failing = await issued(client),
      failed = await emailOf(failing);
    await db.outboxEvent.update({ where: { id: failed.id }, data: { status: 'FAILED', lastError: 'ECONNREFUSED' } });
    await ok('POST', `/invoices/${failing.id}/void`, { reason: 'DUPLICATE' });
    const retry = await api('POST', `/communications/${failed.id}/retry`, {});
    assert.deepEqual([retry.status, retry.data.message], [409, 'This invoice was voided, so its email is not sent']);
    const items = (await ok('GET', `/clients/${client.id}/communications`)).items.filter(
      (row) => row.type === 'invoice.send_requested',
    );
    assert.deepEqual(
      items.map((row) => [row.status, row.error, row.cancelReason]),
      [
        ['CANCELED', null, 'INVOICE_VOIDED'],
        ['CANCELED', null, 'INVOICE_VOIDED'],
      ],
    );
    assert.equal(delivered.length, sentBefore);
  });

  await t.test('the existing single-invoice issue route keeps its behavior', async () => {
    const draft = await newInvoice(primary),
      first = await ok('POST', `/invoices/${draft.id}/issue`, {});
    const events = await db.outboxEvent.count({ where: { companyId: company.id, type: 'invoice.send_requested' } });
    const second = await ok('POST', `/invoices/${draft.id}/issue`, {});
    assert.equal(first.status, 'ISSUED');
    assert.equal(second.status, 'ISSUED');
    assert.equal(
      await db.outboxEvent.count({ where: { companyId: company.id, type: 'invoice.send_requested' } }),
      events,
      'Issuing twice queues nothing new',
    );
    const event = await db.outboxEvent.findFirstOrThrow({
      where: {
        companyId: company.id,
        type: 'invoice.send_requested',
        payload: { path: ['invoiceId'], equals: draft.id },
      },
    });
    assert.deepEqual(
      Object.keys(event.payload).sort(),
      ['episodeId', 'invoiceId', 'senderId'],
      'No delivery fields on a plain issue; the sender is kept for its Reply-To',
    );
    assert.equal(event.payload.senderId, admin.id);
  });
});
