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
const password = `Email-templates-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  worker;
const delivered = [];
async function api(method, path, body, cookie = cookies.admin) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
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
const lines = [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4500 }];
async function sent(type, key, id) {
  const event = await db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type, payload: { path: [key], equals: id } },
    orderBy: { createdAt: 'desc' },
  });
  assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
  return { event, message: delivered.at(-1) };
}

before(async () => {
  company = await db.company.create({
    data: { name: `Templates ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({ data: { name: `Templates isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['office', 'OFFICE'],
    ['field', 'FIELD'],
    ['outsider', 'ADMIN', other.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-tpl-${suffix}@example.invalid`,
      },
    });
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
    if (server.exitCode !== null) throw new Error(`Templates API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Templates API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
  process.env.MAIL_MODE = 'local';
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
    new RemindersService(db),
    new DocumentsService(db),
  );
});
after(async () => {
  await db.outboxEvent.updateMany({
    where: { companyId: { in: [company.id, other.id] }, status: 'PENDING' },
    data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
  });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('email templates and per-message editing', async (t) => {
  let client, quote;
  await t.test('built-in templates until an administrator saves one; variables are checked per kind', async () => {
    const list = await ok('GET', '/email-templates', undefined, cookies.office);
    // Migration 086 adds the client emails Open Fieldwork already sends.
    assert.deepEqual(
      list.items.map((item) => [item.kind, item.custom]),
      [
        ['QUOTE', false],
        ['INVOICE', false],
        ['RECEIPT', false],
        ['QUOTE_APPROVED', false],
        ['STATEMENT', false],
        ['SIGNED_DOCUMENT', false],
        ['BOOKING_CONFIRMED', false],
        ['REQUEST_RECEIVED', false],
        ['CHECKLIST', false],
        ['CHEMICAL_TREATMENT', false],
        ['JOB_FOLLOW_UP', false],
      ],
    );
    assert.deepEqual(list.items.find((item) => item.kind === 'RECEIPT').tokens, [
      'client_name',
      'company_name',
      'amount',
      'payment_method',
      'payment_date',
    ]);
    assert.ok(list.items[1].tokens.includes('balance') && !list.items[0].tokens.includes('balance'));
    assert.equal((await api('GET', '/email-templates', undefined, cookies.field)).status, 403);
    const custom = {
      subject: 'Your {{document_word}} #{{document_number}} ({{company_name}})',
      body: 'Dear {{client_name}},\n\nPlease find {{document_word}} {{document_number}} for {{document_total}}.',
    };
    assert.equal(
      (await api('PUT', '/email-templates/QUOTE', custom, cookies.office)).status,
      403,
      'administrators edit templates',
    );
    for (const [body, label] of [
      [{ ...custom, body: 'Owing {{balance}}' }, 'a variable of another kind'],
      [{ ...custom, subject: 'Two\nlines' }, 'a two-line subject'],
      [{ ...custom, extra: 1 }, 'unknown fields'],
    ])
      assert.equal((await api('PUT', '/email-templates/QUOTE', body)).status, 400, label);
    assert.equal((await api('PUT', '/email-templates/REMINDER', custom)).status, 400, 'not a template kind');
    const saved = await ok('PUT', '/email-templates/QUOTE', custom);
    assert.deepEqual([saved.custom, saved.subject], [true, custom.subject]);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'email_template.updated' },
    });
    assert.equal(audit.metadata.kind, 'QUOTE');
  });

  await t.test('preview: sample values, a real quote, unsaved text; permissions and isolation', async () => {
    client = await ok('POST', '/clients', {
      name: `Template client ${suffix}`,
      email: `client-tpl-${suffix}@example.invalid`,
    });
    quote = await ok('POST', '/quotes', { clientId: client.id, title: `Template quote ${suffix}`, lineItems: lines });
    const sample = await ok('POST', '/email-templates/preview', { kind: 'QUOTE' }, cookies.office);
    assert.equal(sample.subject, `Your quote #123 (${company.name})`);
    const real = await ok('POST', '/email-templates/preview', { kind: 'QUOTE', documentId: quote.id }, cookies.office);
    assert.equal(real.body, `Dear ${client.name},\n\nPlease find quote ${quote.number} for ₹45.00.`);
    const unsaved = await ok('POST', '/email-templates/preview', {
      kind: 'INVOICE',
      subject: 'Bill for {{client_name}}',
      body: 'Owing {{balance}}',
    });
    assert.deepEqual(unsaved, { subject: 'Bill for Alex Morgan', body: 'Owing ₹1,250.00' });
    assert.equal(
      (await api('POST', '/email-templates/preview', { kind: 'INVOICE', subject: 'x' })).status,
      400,
      'subject and message together',
    );
    assert.equal(
      (await api('POST', '/email-templates/preview', { kind: 'QUOTE', documentId: quote.id }, cookies.outsider)).status,
      404,
    );
    assert.equal((await api('POST', '/email-templates/preview', { kind: 'QUOTE' }, cookies.field)).status, 403);
  });

  await t.test(
    'a send uses the template, or the message as the sender changed it; the facts follow unchanged',
    async () => {
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      let { message } = await sent('quote.send_requested', 'quoteId', quote.id);
      assert.equal(message.subject, `Your quote #${quote.number} (${company.name})`);
      assert.match(
        message.text,
        new RegExp(
          `^Dear ${client.name},\\n\\nPlease find quote ${quote.number} for ₹45\\.00\\.\\n\\nQuote: #${quote.number}\\nTotal: INR 45\\.00`,
        ),
      );
      const second = await ok('POST', '/quotes', {
        clientId: client.id,
        title: `Edited quote ${suffix}`,
        lineItems: lines,
      });
      assert.equal(
        (
          await api('POST', `/quotes/${second.id}/transition`, {
            action: 'archive',
            message: { subject: 'x', body: 'y' },
          })
        ).status,
        400,
        'a message goes with sending only',
      );
      await ok('POST', `/quotes/${second.id}/transition`, {
        action: 'send',
        message: {
          subject: 'A note about your hedges',
          body: 'Hi again,\n\nAs promised, here is the price. {{not_a_variable}}',
        },
      });
      ({ message } = await sent('quote.send_requested', 'quoteId', second.id));
      assert.equal(message.subject, 'A note about your hedges');
      assert.match(
        message.text,
        /^Hi again,\n\nAs promised, here is the price\. \{\{not_a_variable\}\}\n\nQuote: #\d+\nTotal: INR 45\.00/,
        'the changed message is sent as written',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'quote.send', entityId: second.id },
      });
      assert.equal(audit.metadata.messageEdited, true);
      assert.equal(
        (
          await db.emailTemplate.findUniqueOrThrow({
            where: { companyId_kind: { companyId: company.id, kind: 'QUOTE' } },
          })
        ).body.startsWith('Dear'),
        true,
        'changing one message leaves the template',
      );
    },
  );

  await t.test(
    'invoices: the built-in template, a changed message on issue, and one invoice per changed message',
    async () => {
      const invoice = await ok('POST', '/invoices', {
        clientId: client.id,
        title: `Template invoice ${suffix}`,
        lineItems: lines,
      });
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      let { message } = await sent('invoice.send_requested', 'invoiceId', invoice.id);
      assert.equal(message.subject, `Invoice #${invoice.number} from ${company.name}`);
      assert.match(
        message.text,
        new RegExp(
          `^Hi ${client.name},\\n\\nHere is your invoice from ${company.name} for ₹45\\.00\\.\\n\\nInvoice #${invoice.number} from ${company.name}\\.\\nBalance: INR 45\\.00`,
        ),
      );
      const draft = await ok('POST', '/invoices', {
        clientId: client.id,
        title: `Edited invoice ${suffix}`,
        lineItems: lines,
      });
      await ok('POST', `/invoices/${draft.id}/issue`, {
        message: { subject: 'Your October visit', body: 'Thanks for having us.' },
      });
      ({ message } = await sent('invoice.send_requested', 'invoiceId', draft.id));
      assert.deepEqual(
        [message.subject, message.text.split('\n\n')[0]],
        ['Your October visit', 'Thanks for having us.'],
      );
      const input = { method: 'EMAIL', attachPdf: false, message: { subject: 'Again', body: 'Reminder copy' } };
      assert.equal(
        (await api('POST', '/invoice-deliveries/preview', { ...input, invoiceIds: [invoice.id, draft.id] })).status,
        400,
        'a changed message belongs to one invoice',
      );
      const preview = await ok('POST', '/invoice-deliveries/preview', { ...input, invoiceIds: [invoice.id] });
      const result = await ok('POST', '/invoice-deliveries', {
        ...input,
        invoiceIds: [invoice.id],
        previewToken: preview.previewToken,
        idempotencyKey: `tpl-${suffix}`,
      });
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: result.items[0].outboxEventId } });
      assert.deepEqual(event.payload.message, input.message);
    },
  );

  await t.test(
    'a saved receipt template opens the next receipt; automatic emails preview with sample values only',
    async () => {
      const receipt = {
        subject: 'Thanks, {{client_name}}: {{amount}} received',
        body: 'Hello {{client_name}},\n\nWe received {{amount}} by {{payment_method}} on {{payment_date}}.',
      };
      assert.equal(
        (await api('PUT', '/email-templates/RECEIPT', { ...receipt, body: 'Total {{document_total}}' })).status,
        400,
        'a variable receipts do not have',
      );
      await ok('PUT', '/email-templates/RECEIPT', receipt);
      assert.equal(
        (await api('POST', '/email-templates/preview', { kind: 'RECEIPT', documentId: quote.id })).status,
        400,
        'receipts preview with sample values only',
      );
      assert.equal(
        (await ok('POST', '/email-templates/preview', { kind: 'RECEIPT' })).subject,
        'Thanks, Alex Morgan: ₹400.00 received',
      );
      const invoice = await ok('POST', '/invoices', {
        clientId: client.id,
        title: `Receipt invoice ${suffix}`,
        lineItems: lines,
      });
      await ok('POST', `/invoices/${invoice.id}/issue`, {});
      const payment = await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 2000,
        method: 'BANK_TRANSFER',
        idempotencyKey: randomUUID(),
      });
      const event = await db.outboxEvent.findFirstOrThrow({
        where: {
          companyId: company.id,
          type: 'payment.receipt_requested',
          payload: { path: ['invoiceId'], equals: invoice.id },
        },
      });
      assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
      const message = delivered.at(-1);
      assert.equal(message.subject, `Thanks, ${client.name}: INR 20.00 received`);
      assert.match(
        message.text,
        new RegExp(
          `^Hello ${client.name},\\n\\nWe received INR 20\\.00 by Bank transfer on \\d{4}-\\d{2}-\\d{2}\\.\\n\\n.* recorded INR 20\\.00 by Bank transfer on \\d{4}-\\d{2}-\\d{2}\\.`,
        ),
      );
      assert.match(message.text, /This records an offline payment/, 'the record of the payment follows the template');
      assert.ok(payment);
      await ok('DELETE', '/email-templates/RECEIPT', {});
    },
  );

  await t.test('resetting brings back the built-in template', async () => {
    assert.equal((await api('DELETE', '/email-templates/QUOTE', {}, cookies.office)).status, 403);
    const reset = await ok('DELETE', '/email-templates/QUOTE', {});
    assert.deepEqual(
      [reset.custom, reset.subject],
      [false, '{{document_title}} #{{document_number}} from {{company_name}}'],
    );
    assert.ok(await db.auditLog.findFirst({ where: { companyId: company.id, action: 'email_template.reset' } }));
    assert.equal((await ok('DELETE', '/email-templates/QUOTE', {})).custom, false, 'resetting again changes nothing');
    assert.equal(
      await db.auditLog.count({
        where: { companyId: company.id, action: 'email_template.reset', metadata: { path: ['kind'], equals: 'QUOTE' } },
      }),
      1,
      'one reset of the quote template',
    );
  });
});
