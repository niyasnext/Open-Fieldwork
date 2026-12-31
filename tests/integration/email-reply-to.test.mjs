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
const password = `Email-reply-to-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  worker,
  client;
const delivered = [];
async function api(method, path, body, cookie = cookies.admin, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
}
async function ok(method, path, body, cookie = cookies.admin, headers = {}) {
  const result = await api(method, path, body, cookie, headers);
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
async function deliver(event) {
  const before = delivered.length;
  await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime()) + 1000), event.id);
  return delivered.length > before ? delivered.at(-1) : null;
}
const latest = (type, path, value) =>
  db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type, ...(path ? { payload: { path: [path], equals: value } } : {}) },
    orderBy: { createdAt: 'desc' },
  });
const sentQuote = async (title, body = {}, cookie = cookies.admin) => {
  const quote = await ok(
    'POST',
    '/quotes',
    {
      clientId: client.id,
      title: `${title} ${suffix}`,
      lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4000 }],
    },
    cookie,
  );
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send', ...body }, cookie);
  return quote;
};

before(async () => {
  company = await db.company.create({
    data: {
      name: `Reply-to ${suffix}`,
      currency: 'INR',
      timeZone: 'Asia/Kolkata',
      email: `office-rt-${suffix}@example.invalid`,
    },
  });
  other = await db.company.create({ data: { name: `Reply-to isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['admin2', 'ADMIN'],
    ['office', 'OFFICE'],
    ['viewer', 'OFFICE'],
    ['field', 'FIELD'],
    ['outsider', 'ADMIN', other.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `${key} ${suffix}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `${key}-rt-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Reply-to API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Reply-to API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  process.env.MAIL_MODE = 'local';
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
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
    undefined,
    new DocumentsService(db),
  );
  client = await ok('POST', '/clients', { name: `Mira Shah ${suffix}`, email: `mira-rt-${suffix}@example.invalid` });
});
after(async () => {
  for (const row of [company, other])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('email replies and notifications', async (t) => {
  await t.test(
    'every type starts with replies to the sender; administrators choose the company email or a team member who edits the type',
    async () => {
      const listed = await ok('GET', '/email-reply-to', undefined, cookies.office);
      assert.deepEqual(
        [listed.companyEmail, listed.canManage, listed.items.map((item) => [item.itemType, item.target])],
        [
          company.email,
          false,
          [
            ['REQUESTS', 'SENDER'],
            ['QUOTES', 'SENDER'],
            ['JOBS', 'SENDER'],
            ['INVOICES', 'SENDER'],
          ],
        ],
      );
      assert.deepEqual(
        listed.items[1].choices.map((person) => person.id).sort(),
        [users.admin.id, users.admin2.id, users.office.id].sort(),
        'administrators and the manager; not the viewer, the field user or another company',
      );
      assert.equal((await api('PUT', '/email-reply-to/QUOTES', { target: 'COMPANY' }, cookies.office)).status, 403);
      for (const [body, label] of [
        [{ target: 'USER' }, 'no person'],
        [{ target: 'COMPANY', userId: users.office.id }, 'a person with the company'],
        [{ target: 'USER', userId: users.viewer.id }, 'a viewer'],
        [{ target: 'USER', userId: users.field.id }, 'a field user'],
        [{ target: 'USER', userId: users.outsider.id }, 'another company'],
        [{ target: 'ELSEWHERE' }, 'an unknown target'],
      ])
        assert.equal((await api('PUT', '/email-reply-to/QUOTES', body)).status, 400, label);
      assert.equal((await api('PUT', '/email-reply-to/VISITS', { target: 'COMPANY' })).status, 400, 'an unknown type');
      const saved = await ok('PUT', '/email-reply-to/QUOTES', { target: 'USER', userId: users.office.id });
      assert.deepEqual(saved.items.find((item) => item.itemType === 'QUOTES').userName, `office ${suffix}`);
      assert.equal(
        (await ok('GET', '/settings')).quoteReplyUserId,
        users.office.id,
        'the earlier "Quote replies go to" follows the Quotes choice',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'company.email_reply_to_updated' },
      });
      assert.deepEqual(
        [audit.metadata.itemType, audit.metadata.before.target, audit.metadata.after.target],
        ['QUOTES', 'SENDER', 'USER'],
      );
      await ok('PUT', '/email-reply-to/QUOTES', { target: 'SENDER' });
      assert.equal((await ok('GET', '/settings')).quoteReplyUserId, null);
    },
  );

  await t.test(
    "client emails carry a Reply-To: the sender by default, the chosen person or company email, or this email's own choice",
    async () => {
      const first = await sentQuote('Default reply');
      const quote = await deliver(await latest('quote.send_requested', 'quoteId', first.id));
      assert.equal(quote.replyTo, users.admin.email, 'the person who sent it');
      await ok('PUT', '/email-reply-to/QUOTES', { target: 'USER', userId: users.office.id });
      const chosen = await sentQuote('Chosen reply');
      assert.equal(
        (await deliver(await latest('quote.send_requested', 'quoteId', chosen.id))).replyTo,
        users.office.email,
      );
      const own = await sentQuote('Own reply', { replyTo: { target: 'COMPANY' } });
      assert.equal(
        (await deliver(await latest('quote.send_requested', 'quoteId', own.id))).replyTo,
        company.email,
        'changed for this email',
      );
      assert.equal(
        (await api('POST', `/quotes/${first.id}/transition`, { action: 'archive', replyTo: { target: 'COMPANY' } }))
          .status,
        400,
        'a reply-to goes with sending',
      );
      const refused = await ok('POST', '/quotes', {
        clientId: client.id,
        title: `Refused ${suffix}`,
        lineItems: [{ name: 'Hedge', quantity: 1, unitPriceCents: 100 }],
      });
      assert.equal(
        (
          await api('POST', `/quotes/${refused.id}/transition`, {
            action: 'send',
            replyTo: { target: 'USER', userId: users.viewer.id },
          })
        ).status,
        400,
        'not a person who edits quotes',
      );
      // A chosen person who leaves returns replies to the sender.
      await db.user.update({ where: { id: users.office.id }, data: { active: false } });
      const gone = await sentQuote('Gone reply', {}, cookies.admin2);
      assert.equal(
        (await deliver(await latest('quote.send_requested', 'quoteId', gone.id))).replyTo,
        users.admin2.email,
      );
      await db.user.update({ where: { id: users.office.id }, data: { active: true } });
      // An invoice email changed on the send screen, and an automatic receipt replying to the person who recorded the payment.
      const job = await ok('POST', '/jobs', {
        clientId: client.id,
        title: `Reply job ${suffix}`,
        lineItems: [{ name: 'Mow', quantity: 1, unitPriceCents: 3000 }],
      });
      const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
      await ok('POST', `/invoices/${invoice.id}/issue`, { replyTo: { target: 'USER', userId: users.admin2.id } });
      assert.equal(
        (await deliver(await latest('invoice.send_requested', 'invoiceId', invoice.id))).replyTo,
        users.admin2.email,
      );
      await ok(
        'POST',
        `/invoices/${invoice.id}/payments`,
        { amountCents: 1000, method: 'CASH', idempotencyKey: randomUUID() },
        cookies.office,
      );
      assert.equal(
        (await deliver(await latest('payment.receipt_requested', 'invoiceId', invoice.id))).replyTo,
        users.office.email,
        'the person who recorded it',
      );
      // A client hub request has no sender: replies go to the company email.
      const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
      const created = await ok('POST', '/portal/requests', { title: 'Gutter cleaning' }, null, {
        'x-portal-token': new URL(link.url).hash.replace('#token=', ''),
      });
      assert.equal(
        (await deliver(await latest('request.received_confirmation', 'requestId', created.id))).replyTo,
        company.email,
      );
      // Emails of no one type reply to whoever sent them: a general email and the client hub login email.
      const general = await ok(
        'POST',
        `/clients/${client.id}/email`,
        { subject: 'Gate code', message: 'The gate code changed.' },
        cookies.office,
      );
      assert.equal(
        (await deliver(await db.outboxEvent.findUniqueOrThrow({ where: { id: general.eventId } }))).replyTo,
        users.office.email,
      );
      const login = await ok('POST', `/clients/${client.id}/portal-login-email`, {}, cookies.office);
      assert.equal(
        (await deliver(await db.outboxEvent.findUniqueOrThrow({ where: { id: login.eventId } }))).replyTo,
        users.office.email,
      );
    },
  );

  await t.test("notices go to the type's chosen person, the company email, or every administrator", async () => {
    const quote = await sentQuote('Notice quote');
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = new URL(link.url).hash.replace('#token=', '');
    assert.equal(
      (
        await api(
          'POST',
          `/portal/quotes/${quote.id}/request-changes`,
          { message: 'A different colour please.', expectedSentAt: (await ok('GET', `/quotes/${quote.id}`)).sentAt },
          null,
          { 'x-portal-token': token },
        )
      ).status,
      201,
    );
    const notice = await deliver(await latest('quote.reply_notification', 'quoteId', quote.id));
    assert.deepEqual(
      [notice.to, notice.replyTo ?? null],
      [[users.office.email], null],
      'the Quotes person; staff notices carry no Reply-To',
    );
    await ok('PUT', '/email-reply-to/JOBS', { target: 'COMPANY' });
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Feedback job ${suffix}`,
      lineItems: [{ name: 'Mow', quantity: 1, unitPriceCents: 3000 }],
    });
    const sent = await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: true });
    const email = await deliver(await db.outboxEvent.findUniqueOrThrow({ where: { id: sent.outboxId } }));
    assert.equal(email.replyTo, company.email, 'the follow-up replies to the Jobs choice');
    const answerToken = email.text.match(/\/feedback\/([A-Za-z0-9_-]{43})/)[1];
    assert.equal(
      (await api('POST', `/public/job-follow-ups/${answerToken}`, { score: 8, comment: 'Tidy work' }, null)).status,
      200,
    );
    const feedback = await deliver(await latest('job.follow_up_answered', 'followUpId', sent.id));
    assert.deepEqual(feedback.to, [company.email], 'the person set for job replies hears about feedback');
    assert.equal(feedback.subject, `Feedback on job #${job.number} from Mira Shah ${suffix}: 8/10`);
    assert.match(feedback.text, /Comment: Tidy work/);
    await ok('PUT', '/email-reply-to/JOBS', { target: 'SENDER' });
    // The earlier "Quote replies go to" still sets Quotes and Requests through the company settings.
    assert.equal(
      (await ok('PATCH', '/settings', { quoteReplyUserId: users.admin2.id })).quoteReplyUserId,
      users.admin2.id,
    );
    const both = await ok('GET', '/email-reply-to');
    assert.deepEqual(
      both.items
        .filter((item) => ['QUOTES', 'REQUESTS'].includes(item.itemType))
        .map((item) => [item.itemType, item.target, item.userId]),
      [
        ['REQUESTS', 'USER', users.admin2.id],
        ['QUOTES', 'USER', users.admin2.id],
      ],
    );
    await ok('PATCH', '/settings', { quoteReplyUserId: null });
    assert.deepEqual(
      (await ok('GET', '/email-reply-to')).items.map((item) => item.target),
      ['SENDER', 'SENDER', 'SENDER', 'SENDER'],
    );
    assert.equal((await api('GET', '/email-reply-to', undefined, cookies.field)).status, 403, 'field users');
  });
});
