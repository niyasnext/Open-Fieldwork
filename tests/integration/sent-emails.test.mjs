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
const password = `Sent-emails-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users = {},
  cookies = {},
  worker,
  client,
  neighbour;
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
async function deliver(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime()) + 1000), outboxId);
  const after = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  assert.equal(after.status, 'DELIVERED_LOCAL', JSON.stringify(after.lastError));
  return delivered.at(-1);
}
const view = (clientId, eventId, cookie) =>
  api('GET', `/clients/${clientId}/communications/${eventId}`, undefined, cookie);

before(async () => {
  company = await db.company.create({
    data: { name: `Sent emails ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({ data: { name: `Sent emails isolation ${suffix}` } });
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
        email: `${key}-se-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Sent emails API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Sent emails API readiness failed: ${logs}`);
  for (const key of Object.keys(users)) cookies[key] = await login(users[key]);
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
  client = await ok('POST', '/clients', { name: `Leela Nair ${suffix}`, email: `leela-se-${suffix}@example.invalid` });
  neighbour = await ok('POST', '/clients', {
    name: `Neighbour ${suffix}`,
    email: `neighbour-se-${suffix}@example.invalid`,
  });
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

test('copies of client emails as sent', async (t) => {
  let general;
  await t.test("a sent email is kept as it went out and opens from the client's Communication tab", async () => {
    general = await ok(
      'POST',
      `/clients/${client.id}/email`,
      { subject: 'Gate code', message: 'The new gate code is 2468.' },
      cookies.office,
    );
    const queuedView = await ok(
      'GET',
      `/clients/${client.id}/communications/${general.eventId}`,
      undefined,
      cookies.office,
    );
    assert.deepEqual([queuedView.hasCopy, queuedView.email], [false, null], 'not sent yet: no copy');
    const message = await deliver(general.eventId);
    const listed = (await ok('GET', `/clients/${client.id}/communications`, undefined, cookies.office)).items.find(
      (item) => item.id === general.eventId,
    );
    assert.equal(listed.hasCopy, true);
    const opened = await ok(
      'GET',
      `/clients/${client.id}/communications/${general.eventId}`,
      undefined,
      cookies.office,
    );
    assert.deepEqual(
      [
        opened.id,
        opened.email.subject,
        opened.email.body,
        opened.email.recipients,
        opened.email.copies,
        opened.email.attachments,
      ],
      [general.eventId, message.subject, message.text, message.to, [], []],
    );
    assert.ok(Date.parse(opened.email.sentAt) > 0);
  });

  await t.test("link codes are removed from the copy; the client's email keeps the working link", async () => {
    const login = await ok('POST', `/clients/${client.id}/portal-login-email`, {}, cookies.office);
    const message = await deliver(login.eventId);
    const token = message.text.match(/#token=([A-Za-z0-9_-]+)/)[1];
    assert.ok(token.length >= 32);
    const copy = (await ok('GET', `/clients/${client.id}/communications/${login.eventId}`)).email;
    assert.ok(!copy.body.includes(token), 'no link code in the copy');
    assert.match(copy.body, /#token=\[link code removed\]/);
    assert.equal(
      (await api('GET', '/portal', undefined, null, { 'x-portal-token': token })).status,
      200,
      'the emailed link still works',
    );
  });

  await t.test("a follow-up's copy shows the blind copy and opens from the Job Follow-Up Emails report", async () => {
    const job = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Copied follow-up ${suffix}`,
      lineItems: [{ name: 'Mow', quantity: 1, unitPriceCents: 3000 }],
    });
    const sent = await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: true, copyToSender: true });
    await deliver(sent.outboxId);
    const copy = (await ok('GET', `/clients/${client.id}/communications/${sent.outboxId}`)).email;
    assert.deepEqual(copy.copies, [users.admin.email]);
    assert.match(copy.body, /\/feedback\/\[link code removed\]/);
    const listed = (await ok('GET', `/clients/${client.id}/communications`)).items.find(
      (item) => item.id === sent.outboxId,
    );
    assert.deepEqual(listed.recipients, [client.email], 'a follow-up records its recipients through the copy');
    const row = (await ok('GET', '/reports/job-follow-ups')).rows.find((entry) => entry.id === sent.id);
    assert.deepEqual([row.outboxId, row.hasCopy, row.clientId], [sent.outboxId, true, client.id]);
  });

  await t.test('staff notices are not kept, and copies stay with their client and company', async () => {
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      title: `Notice ${suffix}`,
      lineItems: [{ name: 'Hedge', quantity: 1, unitPriceCents: 100 }],
    });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    assert.equal(
      (
        await api(
          'POST',
          `/portal/quotes/${quote.id}/request-changes`,
          { message: 'Smaller hedge please.', expectedSentAt: (await ok('GET', `/quotes/${quote.id}`)).sentAt },
          null,
          {
            'x-portal-token': new URL(link.url).hash.replace('#token=', ''),
          },
        )
      ).status,
      201,
    );
    const notice = await db.outboxEvent.findFirstOrThrow({
      where: {
        companyId: company.id,
        type: 'quote.reply_notification',
        payload: { path: ['quoteId'], equals: quote.id },
      },
    });
    await deliver(notice.id);
    assert.equal(await db.sentEmail.count({ where: { outboxId: notice.id } }), 0, 'a staff notice');
    assert.equal((await view(neighbour.id, general.eventId)).status, 404, "another client's email");
    assert.equal((await view(client.id, general.eventId, cookies.outsider)).status, 404, 'another company');
    assert.equal((await view(client.id, general.eventId, cookies.field)).status, 403, 'field users');
    assert.equal((await view(client.id, 'missing-event')).status, 404);
  });
});
