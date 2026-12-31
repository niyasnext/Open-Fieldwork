import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomBytes, randomUUID } from 'node:crypto';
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
const password = `Client-hub-sign-in-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  clients = {},
  worker,
  key;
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
async function ok(method, path, body, cookie = cookies.admin) {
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
/** A sign-in request from the public page, as a visitor at `sender` (the local proxy forwards the visitor's address). */
const signIn = (email, sender, hubKey = key) =>
  api('POST', `/public/client-hub/${hubKey}/sign-in`, { email }, null, { 'X-Forwarded-For': sender });
const reply = (name) =>
  `If this email address belongs to a client of ${name}, a link to your client hub is on its way. The link works for 7 days. If it does not arrive in a few minutes, check your spam folder.`;
const selfServiceEvents = (companyId) =>
  db.outboxEvent.findMany({
    where: { companyId, type: 'portal.login_email', payload: { path: ['requestedBy'], equals: 'CLIENT' } },
    orderBy: { createdAt: 'asc' },
  });
async function deliver(eventId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
  assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
  return {
    message: delivered[delivered.length - 1],
    event: await db.outboxEvent.findUniqueOrThrow({ where: { id: eventId } }),
  };
}
const portalToken = (url) => new URLSearchParams(new URL(url).hash.slice(1)).get('token');
const linkIn = (text) => text.match(/https?:\/\/\S+\/portal#token=[A-Za-z0-9_-]+/)?.[0];

before(async () => {
  company = await db.company.create({
    data: { name: `Client hub sign-in ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other hub company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  users = { admin: await user('hub-admin', 'ADMIN'), office: await user('hub-office', 'OFFICE') };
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
    if (server.exitCode !== null) throw new Error(`Client hub sign-in API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client hub sign-in API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  // The stored address has capitals; clients type it however they like.
  clients.main = await ok('POST', '/clients', {
    name: `Hub client ${suffix}`,
    email: `Hub-Main-${suffix}@Example.invalid`,
  });
  clients.twinA = await ok('POST', '/clients', {
    name: `Twin A ${suffix}`,
    email: `hub-twin-${suffix}@example.invalid`,
  });
  clients.twinB = await ok('POST', '/clients', {
    name: `Twin B ${suffix}`,
    email: `hub-twin-${suffix}@example.invalid`,
  });
  clients.archived = await ok('POST', '/clients', {
    name: `Archived hub client ${suffix}`,
    email: `hub-archived-${suffix}@example.invalid`,
  });
  await db.client.update({ where: { id: clients.archived.id }, data: { archived: true, archivedAt: new Date() } });
  clients.foreign = await db.client.create({
    data: { companyId: other.id, name: `Foreign hub client ${suffix}`, email: `hub-foreign-${suffix}@example.invalid` },
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  for (const row of [company, other])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

// docs/features/client-hub-sign-in.md.
test('client hub sign-in page', async (t) => {
  await t.test('settings show the sign-in address; the public page names the company and nothing else', async () => {
    const settings = await ok('GET', '/settings');
    const match = settings.clientHubSignInUrl?.match(/^http:\/\/localhost:3100\/client-hub\/([0-9a-f]{32})$/);
    assert.ok(match, settings.clientHubSignInUrl);
    key = match[1];
    assert.equal(key, (await db.company.findUniqueOrThrow({ where: { id: company.id } })).clientHubKey);
    assert.equal('clientHubKey' in settings, false, 'settings return the address, not the raw key');
    assert.notEqual(
      key,
      (await db.company.findUniqueOrThrow({ where: { id: other.id } })).clientHubKey,
      'every company has its own page',
    );
    assert.deepEqual(await api('GET', `/public/client-hub/${key}`, undefined, null), {
      status: 200,
      data: { companyName: company.name, hasLogo: false, brandColor: null },
    });
    for (const unknown of [randomBytes(16).toString('hex'), key.toUpperCase(), 'settings', `${key}0`]) {
      assert.deepEqual(
        await api('GET', `/public/client-hub/${unknown}`, undefined, null),
        { status: 404, data: { message: 'This sign-in page is not available', error: 'Not Found', statusCode: 404 } },
        unknown,
      );
      assert.equal((await signIn(`hub-main-${suffix}@example.invalid`, '203.0.113.1', unknown)).status, 404);
    }
    assert.equal((await api('GET', `/public/client-hub/${key}/logo`, undefined, null)).status, 404, 'no logo yet');
    assert.equal((await signIn('not-an-address', '203.0.113.1')).status, 400);
    assert.equal(
      (
        await api(
          'POST',
          `/public/client-hub/${key}/sign-in`,
          { email: `hub-main-${suffix}@example.invalid`, clientId: clients.main.id },
          null,
          { 'X-Forwarded-For': '203.0.113.1' },
        )
      ).status,
      400,
      'only an email address is accepted',
    );
  });

  await t.test("a client's stored address is sent a working link; every answer is the same", async () => {
    for (const email of [
      `  HUB-main-${suffix}@example.INVALID `,
      `nobody-${suffix}@example.invalid`,
      `hub_main-${suffix}@example.invalid`,
      `hub-foreign-${suffix}@example.invalid`,
    ]) {
      assert.deepEqual(
        await signIn(email, '203.0.113.2'),
        { status: 202, data: { message: reply(company.name) } },
        email,
      );
    }
    const events = await selfServiceEvents(company.id);
    assert.deepEqual(
      events.map((event) => event.payload),
      [{ clientId: clients.main.id, email: `Hub-Main-${suffix}@Example.invalid`, requestedBy: 'CLIENT' }],
      "one email, to the stored address; none for an unknown or similar address or another company's client",
    );
    assert.deepEqual(await selfServiceEvents(other.id), []);
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'portal.sign_in_link_requested', entityId: clients.main.id },
    });
    assert.deepEqual([audit.actorId, audit.entityType, audit.metadata], [null, 'client', { eventId: events[0].id }]);
    const { message, event } = await deliver(events[0].id);
    assert.equal(event.status, 'DELIVERED_LOCAL', 'the test worker captures it locally');
    assert.deepEqual(message.to, [`Hub-Main-${suffix}@Example.invalid`]);
    assert.equal(message.subject, `Sign in to your client hub with ${company.name}`);
    assert.match(
      message.text,
      new RegExp(
        `^Hi Hub client ${suffix},\\n\\nHere is the link you asked for to sign in to your client hub with ${company.name}\\.`,
      ),
    );
    assert.match(message.text, /If you did not ask for this link, you can ignore this email\.$/);
    const portal = await api('GET', '/portal', undefined, null, {
      'x-portal-token': portalToken(linkIn(message.text)),
    });
    assert.equal(portal.status, 200);
    assert.equal(portal.data.client.id, clients.main.id);
    const staff = await ok('GET', `/clients/${clients.main.id}/communications`);
    assert.ok(JSON.stringify(staff).includes(event.id), "the email shows in the client's communication history");
  });

  await t.test('clients sharing an address each get their own link; archived clients keep theirs', async () => {
    assert.equal((await signIn(`hub-twin-${suffix}@example.invalid`, '203.0.113.3')).status, 202);
    assert.equal((await signIn(`hub-archived-${suffix}@example.invalid`, '203.0.113.3')).status, 202);
    const byClient = (await selfServiceEvents(company.id)).map((event) => event.payload.clientId);
    assert.deepEqual(byClient.slice(1).sort(), [clients.twinA.id, clients.twinB.id, clients.archived.id].sort());
    const twin = (await selfServiceEvents(company.id)).find((event) => event.payload.clientId === clients.twinB.id);
    const { message } = await deliver(twin.id);
    assert.match(message.text, new RegExp(`^Hi Twin B ${suffix},`));
  });

  await t.test('three links per client an hour, ten requests per visitor in ten minutes', async () => {
    for (const sender of ['203.0.113.4', '203.0.113.5'])
      assert.equal((await signIn(`hub-main-${suffix}@example.invalid`, sender)).status, 202);
    assert.equal(
      (await selfServiceEvents(company.id)).filter((event) => event.payload.clientId === clients.main.id).length,
      3,
    );
    assert.deepEqual(
      await signIn(`hub-main-${suffix}@example.invalid`, '203.0.113.6'),
      { status: 202, data: { message: reply(company.name) } },
      'the answer does not change',
    );
    assert.equal(
      (await selfServiceEvents(company.id)).filter((event) => event.payload.clientId === clients.main.id).length,
      3,
      'no fourth email',
    );
    const throttled = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'portal.sign_in_link_throttled', entityId: clients.main.id },
    });
    assert.deepEqual(throttled.metadata, { linksInLastHour: 3 });
    // A staff-sent login email does not use up the client's self-service allowance, and is still sent.
    const staffSent = await ok('POST', `/clients/${clients.main.id}/portal-login-email`, {});
    assert.equal(staffSent.queued, true);
    for (let attempt = 0; attempt < 10; attempt++)
      assert.equal(
        (await signIn(`nobody-${attempt}-${suffix}@example.invalid`, '203.0.113.7')).status,
        202,
        `request ${attempt + 1}`,
      );
    assert.deepEqual(await signIn(`nobody-${suffix}@example.invalid`, '203.0.113.7'), {
      status: 429,
      data: { message: 'Too many requests; please try again in a few minutes' },
    });
    assert.equal(
      (await signIn(`nobody-${suffix}@example.invalid`, '203.0.113.8')).status,
      202,
      'another visitor is not affected',
    );
  });

  await t.test('an expired or replaced link points to the sign-in page; an unknown link does not', async () => {
    const expired = await ok('POST', `/clients/${clients.twinA.id}/portal-access`, { expiresInHours: 1 });
    await db.portalAccess.updateMany({
      where: { companyId: company.id, clientId: clients.twinA.id, revokedAt: null },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expectedRefusal = {
      status: 401,
      data: {
        code: 'PORTAL_LINK_EXPIRED',
        message:
          'This client hub link has expired or was replaced by a newer one. Enter your email address to get a new link.',
        signIn: key,
      },
    };
    assert.deepEqual(
      await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(expired.url) }),
      expectedRefusal,
    );
    const first = await ok('POST', `/clients/${clients.archived.id}/portal-access`, {});
    await ok('POST', `/clients/${clients.archived.id}/portal-access`, {});
    assert.deepEqual(
      await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(first.url) }),
      expectedRefusal,
      'a replaced link',
    );
    assert.deepEqual(
      await api('GET', '/portal', undefined, null, { 'x-portal-token': randomBytes(32).toString('base64url') }),
      {
        status: 401,
        data: {
          message: 'Portal link is invalid or expired. Ask the company for a new link.',
          error: 'Unauthorized',
          statusCode: 401,
        },
      },
    );
  });

  await t.test(
    'an administrator replaces the sign-in address; the old page stops working and sent links keep working',
    async () => {
      const link = await ok('POST', `/clients/${clients.twinA.id}/portal-access`, {});
      assert.equal((await api('POST', '/settings/client-hub/sign-in-link', {}, cookies.office)).status, 403);
      assert.equal((await api('POST', '/settings/client-hub/sign-in-link', { key: 'mine' })).status, 400);
      const replaced = await ok('POST', '/settings/client-hub/sign-in-link', {});
      const next = replaced.clientHubSignInUrl.match(/\/client-hub\/([0-9a-f]{32})$/)?.[1];
      assert.ok(next && next !== key);
      assert.equal((await api('GET', `/public/client-hub/${key}`, undefined, null)).status, 404);
      assert.equal((await signIn(`hub-twin-${suffix}@example.invalid`, '203.0.113.9')).status, 404);
      assert.equal((await api('GET', `/public/client-hub/${next}`, undefined, null)).status, 200);
      assert.equal((await ok('GET', '/settings')).clientHubSignInUrl, replaced.clientHubSignInUrl);
      assert.equal(
        (await api('GET', '/portal', undefined, null, { 'x-portal-token': portalToken(link.url) })).status,
        200,
      );
      assert.ok(
        await db.auditLog.findFirst({
          where: {
            companyId: company.id,
            action: 'settings.client_hub_sign_in_link_replaced',
            actorId: users.admin.id,
          },
        }),
      );
      key = next;
    },
  );
});
