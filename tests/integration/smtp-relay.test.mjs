import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

// MAIL_MODE=smtp sends through an SMTP relay. Here the relay is the local Mailpit
// (SMTP_SECURE=none is allowed only for this machine), so the real SMTP conversation runs without any credentials.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { LocalMailAdapter } = require('../../apps/api/dist/communications/local-mail.adapter.js');
const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
const { RemindersService } = require('../../apps/api/dist/reminders/reminders.service.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Relay-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100',
  mailpit = 'http://127.0.0.1:58025/api/v1';
const relayEnv = [
  'MAIL_MODE',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_SECURE',
  'SMTP_USER',
  'SMTP_PASSWORD',
  'MAIL_FROM',
  'MAIL_ALLOWED_RECIPIENT_DOMAINS',
  'MAIL_SEND_FROM',
];
const saved = Object.fromEntries(relayEnv.map((key) => [key, process.env[key]]));
const sendFrom = new Date(Date.now() - 60 * 60_000);
let server,
  logs = '',
  company,
  admin,
  adminCookie,
  allowed,
  outside,
  worker,
  mail;
async function api(method, path, body, cookie = adminCookie) {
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
async function ok(method, path, body) {
  const result = await api(method, path, body);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data)}`,
  );
  return result.data;
}
async function sentQuote(client, title) {
  const quote = await ok('POST', '/quotes', {
    clientId: client.id,
    title: `${title} ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 4500 }],
  });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
  const event = await db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type: 'quote.send_requested', payload: { path: ['quoteId'], equals: quote.id } },
  });
  return { quote, event };
}
const claimableAt = (event) => new Date(Math.max(Date.now(), event.availableAt.getTime()));
async function captured(messageId) {
  const mailbox = await (await fetch(`${mailpit}/messages?limit=500`)).json();
  const summary = mailbox.messages.find((row) => row.MessageID === messageId);
  return summary ? (await fetch(`${mailpit}/message/${summary.ID}`)).json() : null;
}

before(async () => {
  company = await db.company.create({
    data: { name: `Relay verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  admin = await db.user.create({
    data: {
      name: 'relay-admin',
      role: 'ADMIN',
      companyId: company.id,
      active: true,
      passwordHash: await hashPassword(password),
      email: `relay-admin-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Relay API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Relay API readiness failed: ${logs}`);
  const login = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: admin.email, password }),
  });
  assert.equal(login.status, 201);
  adminCookie = login.headers.get('set-cookie').split(';')[0];
  // The session tells screens how email leaves; this server has mail turned off.
  assert.equal((await login.json()).mailDelivery, 'DISABLED');
  assert.equal((await ok('GET', '/auth/me')).mailDelivery, 'DISABLED');
  allowed = await ok('POST', '/clients', { name: `Relay client ${suffix}`, email: `relay-${suffix}@example.invalid` });
  outside = await ok('POST', '/clients', {
    name: `Outside client ${suffix}`,
    email: `outside-${suffix}@real-client.example`,
  });
  // The relay settings this process's adapter reads: Mailpit on this machine, an allowlist, and a backlog cut-off.
  for (const key of ['SMTP_USER', 'SMTP_PASSWORD']) delete process.env[key];
  Object.assign(process.env, {
    MAIL_MODE: 'smtp',
    SMTP_HOST: '127.0.0.1',
    SMTP_PORT: process.env.SMTP_PORT ?? '51025',
    SMTP_SECURE: 'none',
    MAIL_FROM: `Relay QA ${suffix} <relay-qa@open-fieldwork-relay.example>`,
    MAIL_ALLOWED_RECIPIENT_DOMAINS: 'example.invalid',
    MAIL_SEND_FROM: sendFrom.toISOString(),
  });
  mail = new LocalMailAdapter();
  assert.deepEqual([mail.config.enabled, mail.config.mode, mail.config.reason], [true, 'SMTP_RELAY', undefined]);
  worker = new CommunicationsService(db, mail, undefined, new RemindersService(db));
});
after(async () => {
  for (const key of relayEnv)
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

/** A relay that refuses every address containing "gone" and takes the rest; `taken` lists the recipients per message. */
async function refusingRelay() {
  const taken = [];
  const relay = createServer((socket) => {
    let pending = '',
      body = false,
      recipients = [];
    const line = (text) => {
      if (body) {
        if (text !== '.') return;
        body = false;
        taken.push(recipients);
        recipients = [];
        return socket.write('250 queued\r\n');
      }
      const address = /^RCPT TO:<([^>]+)>/i.exec(text)?.[1];
      if (address?.includes('gone')) return socket.write('550 5.1.1 no such user\r\n');
      if (address) recipients.push(address);
      if (/^DATA/i.test(text)) {
        body = true;
        return socket.write('354 go ahead\r\n');
      }
      if (/^QUIT/i.test(text)) return socket.end('221 bye\r\n');
      socket.write('250 ok\r\n');
    };
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      const lines = (pending + chunk.toString()).split('\r\n');
      pending = lines.pop();
      lines.forEach(line);
    });
    socket.write('220 ready\r\n');
  });
  await new Promise((resolve) => relay.listen(0, '127.0.0.1', resolve));
  return { port: relay.address().port, taken, close: () => new Promise((resolve) => relay.close(resolve)) };
}

test('SMTP relay: real sending from MAIL_FROM, allowlisted recipients, a held backlog', async (t) => {
  await t.test('a quote email goes through the relay as written and is recorded as DELIVERED', async () => {
    const { quote, event } = await sentQuote(allowed, 'Relay quote');
    assert.equal(await worker.runOnce(claimableAt(event), event.id), true);
    const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    assert.deepEqual([stored.status, stored.lastError, !!stored.processedAt], ['DELIVERED', null, true]);
    const message = await captured(`outbox-${event.id}@open-fieldwork-relay.example`);
    assert.ok(message, "the relay accepted it under the sender domain's Message-ID");
    assert.deepEqual(
      [message.From.Address, message.From.Name, message.To.map((to) => to.Address)],
      ['relay-qa@open-fieldwork-relay.example', `Relay QA ${suffix}`, [`relay-${suffix}@example.invalid`]],
    );
    assert.ok(
      !message.Subject.startsWith('[Local sandbox]') && message.Subject.includes(String(quote.number)),
      message.Subject,
    );
    assert.ok(!message.Text.includes('Local test message captured by Mailpit'), 'no sandbox footer');
    // The quote's follow-up reminders count the email as delivered to its recipients.
    const episode = await db.reminderEpisode.findFirstOrThrow({ where: { originalOutboxId: event.id } });
    assert.ok(
      episode.capturedAt &&
        episode.acceptedRecipients.some((recipient) => recipient.email === `relay-${suffix}@example.invalid`),
    );
    // The client's Communication tab lists it as sent.
    const communications = await ok('GET', `/clients/${allowed.id}/communications`);
    const row = (communications.items ?? communications).find((item) => item.id === event.id);
    assert.equal(row.status, 'DELIVERED');
  });

  await t.test('a recipient outside the allowed domains is never written to; the email needs attention', async () => {
    const { event } = await sentQuote(outside, 'Outside quote');
    assert.equal(await worker.runOnce(claimableAt(event), event.id), true);
    const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    assert.deepEqual([stored.status, stored.lastError], ['NEEDS_CONFIGURATION', 'RECIPIENT_NOT_ALLOWED']);
    assert.equal(await captured(`outbox-${event.id}@open-fieldwork-relay.example`), null);
  });

  await t.test('a refused address is listed, and the others get the email once', async () => {
    const client = await ok('POST', '/clients', {
      name: `Two addresses ${suffix}`,
      email: `kept-${suffix}@example.invalid`,
    });
    await ok('POST', `/clients/${client.id}/contacts`, {
      name: 'Accounts',
      email: `gone-${suffix}@example.invalid`,
      isBillingContact: true,
    });
    const relay = await refusingRelay();
    const port = process.env.SMTP_PORT;
    process.env.SMTP_PORT = String(relay.port);
    try {
      const refusing = new CommunicationsService(db, new LocalMailAdapter(), undefined, new RemindersService(db));
      const { event } = await sentQuote(client, 'Partly refused quote');
      assert.equal(await refusing.runOnce(claimableAt(event), event.id), true);
      const stored = await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
      assert.deepEqual([stored.status, stored.attempts, stored.lastError], ['DELIVERED', 1, null]);
      assert.equal(
        await refusing.runOnce(new Date(Date.now() + 86_400_000), event.id),
        false,
        'there is no second attempt',
      );
      assert.deepEqual(relay.taken, [[`kept-${suffix}@example.invalid`]]);
    } finally {
      process.env.SMTP_PORT = port;
      await relay.close();
    }
    const [row] = (await ok('GET', `/clients/${client.id}/communications`)).items;
    assert.deepEqual(
      [row.status, row.recipients, row.refused],
      ['DELIVERED', [`kept-${suffix}@example.invalid`], [`gone-${suffix}@example.invalid`]],
    );
  });

  await t.test('an email queued before MAIL_SEND_FROM stays held in the outbox', async () => {
    const { event } = await sentQuote(allowed, 'Backlog quote');
    await db.outboxEvent.update({
      where: { id: event.id },
      data: { createdAt: new Date(sendFrom.getTime() - 60_000) },
    });
    assert.equal(await worker.runOnce(claimableAt(event), event.id), false, 'not claimed');
    assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status, 'PENDING');
    const listed = await worker.list({
      id: admin.id,
      companyId: company.id,
      role: 'ADMIN',
      name: admin.name,
      email: admin.email,
      hourlyCostCents: 0,
    });
    assert.deepEqual(
      [listed.adapter.mode, listed.adapter.configured, listed.adapter.heldBefore, listed.retryPolicy.deliveryGuarantee],
      ['SMTP_RELAY', true, sendFrom.toISOString(), 'AT_LEAST_ONCE'],
    );
    assert.match(listed.adapter.detail, /Only example\.invalid recipients/);
  });

  await t.test('an incomplete relay setting turns sending off with a reason and sends nothing', async () => {
    const savedFrom = process.env.MAIL_FROM;
    delete process.env.MAIL_FROM;
    try {
      const off = new LocalMailAdapter();
      assert.deepEqual([off.config.enabled, off.config.mode], [false, 'SMTP_RELAY']);
      assert.match(off.config.reason, /MAIL_FROM/);
      const { event } = await sentQuote(allowed, 'Unconfigured quote');
      assert.equal(await new CommunicationsService(db, off).runOnce(claimableAt(event), event.id), false);
      assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: event.id } })).status, 'PENDING');
    } finally {
      process.env.MAIL_FROM = savedFrom;
    }
  });
});
