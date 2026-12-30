import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Staff password reset by email, self-service and
// administrator-initiated.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Reset-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
const REPLY =
  'If this email address belongs to an active Open Fieldwork user, a password reset link is on its way. It works once, for one hour. If it does not arrive in a few minutes, check your spam folder.';
let server,
  logs = '',
  company,
  users = {},
  cookies = {},
  worker;
const delivered = [],
  tokens = [];
async function api(method, path, body, cookie) {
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
  return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}
const login = async (user, secret = password) => api('POST', '/auth/login', { email: user.email, password: secret });
const sha = (value) => createHash('sha256').update(value).digest('hex');
/** Runs the worker on the newest reset email of a person and returns the token from the link, or null when cancelled. */
async function sendNewest(user) {
  const reset = await db.passwordReset.findFirstOrThrow({
    where: { userId: user.id },
    orderBy: { requestedAt: 'desc' },
  });
  const event = await db.outboxEvent.findFirstOrThrow({
    where: { companyId: company.id, type: 'staff.password_reset', payload: { path: ['resetId'], equals: reset.id } },
  });
  return send(event);
}
async function send(event) {
  delivered.length = 0;
  assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
  if (!delivered.length) return null;
  const token = /reset-password#token=([A-Za-z0-9_-]{43})/.exec(delivered[0].text)?.[1];
  assert.ok(token, delivered[0].text);
  tokens.push(token);
  return token;
}

before(async () => {
  company = await db.company.create({
    data: { name: `Reset verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Reset isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (key, role, companyId = company.id, active = true) =>
    db.user.create({
      data: {
        name: `reset-${key}`,
        role,
        companyId,
        active,
        passwordHash,
        email: `reset-${key}-${suffix}@example.invalid`,
      },
    });
  for (const [key, role, companyId, active] of [
    ['admin', 'ADMIN'],
    ['admin2', 'ADMIN'],
    ['office', 'OFFICE'],
    ['field', 'FIELD'],
    ['field2', 'FIELD'],
    ['field3', 'FIELD'],
    ['inactive', 'FIELD', company.id, false],
    ['outsider', 'ADMIN', foreign.id],
    ['foreignField', 'FIELD', foreign.id],
  ])
    users[key] = await user(key, role, companyId ?? company.id, active ?? true);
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
    if (server.exitCode !== null) throw new Error(`Reset API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Reset API readiness failed: ${logs}`);
  for (const key of ['admin', 'office', 'field']) cookies[key] = (await login(users[key])).cookie;
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
});
after(async () => {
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

test('staff password reset', async (t) => {
  await t.test('every address gets the same answer; only an active staff member gets a request', async () => {
    for (const email of [`nobody-${suffix}@example.invalid`, users.inactive.email]) {
      const result = await api('POST', '/auth/password-reset', { email });
      assert.deepEqual([result.status, result.data.message], [202, REPLY]);
    }
    assert.equal(await db.passwordReset.count({ where: { userId: users.inactive.id } }), 0);
    const result = await api('POST', '/auth/password-reset', { email: users.field.email.toUpperCase() });
    assert.deepEqual([result.status, result.data.message], [202, REPLY]);
    const reset = await db.passwordReset.findFirstOrThrow({ where: { userId: users.field.id } });
    assert.deepEqual(
      [reset.requestedById, reset.tokenHash, reset.usedAt, Math.round((reset.expiresAt - reset.requestedAt) / 60_000)],
      [null, null, null, 60],
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'auth.password_reset_requested', entityId: users.field.id },
    });
    assert.equal(audit.actorId, null);
    assert.equal((await api('POST', '/auth/password-reset', { email: 'not-an-email' })).status, 400);
  });

  let token;
  await t.test("the email goes to the person alone with a one-time link; only the link's hash is stored", async () => {
    token = await sendNewest(users.field);
    const message = delivered[0];
    assert.deepEqual(
      [message.to, message.system, message.subject, message.replyTo, message.bcc],
      [[users.field.email], true, 'Reset your Open Fieldwork password', null, undefined],
    );
    assert.match(message.text, /Someone asked to reset the password/);
    assert.ok(message.text.includes(`http://localhost:3100/reset-password#token=${token}`));
    const reset = await db.passwordReset.findFirstOrThrow({ where: { userId: users.field.id } });
    assert.equal(reset.tokenHash, sha(token));
    const event = await db.outboxEvent.findFirstOrThrow({
      where: { type: 'staff.password_reset', payload: { path: ['resetId'], equals: reset.id } },
    });
    assert.deepEqual(event.payload, { resetId: reset.id });
    assert.ok(
      !JSON.stringify(reset).includes(token) && !JSON.stringify(event).includes(token),
      'the token is not in the database',
    );
    assert.deepEqual((await api('POST', '/auth/password-reset/check', { token })).data, { valid: true });
    assert.deepEqual((await api('POST', '/auth/password-reset/check', { token: 'x'.repeat(43) })).data, {
      valid: false,
    });
  });

  await t.test('a new password is checked; using the link ends every session and works once', async () => {
    for (const [secret, message] of [
      ['too-short', /at least 12/],
      [users.field.email, /email address/],
      [password, /different from your current one/],
    ]) {
      const refused = await api('POST', '/auth/password-reset/complete', { token, password: secret });
      assert.equal(refused.status, 400);
      assert.match(refused.data.message, message);
    }
    assert.equal((await api('GET', '/auth/me', undefined, cookies.field)).status, 200);
    const fresh = `New-field-password-${suffix}`;
    assert.deepEqual((await api('POST', '/auth/password-reset/complete', { token, password: fresh })).data, {
      ok: true,
    });
    assert.equal((await api('GET', '/auth/me', undefined, cookies.field)).status, 401, 'the old session ended');
    assert.equal((await login(users.field)).status, 401, 'the old password stopped working');
    assert.equal((await login(users.field, fresh)).status, 201);
    const again = await api('POST', '/auth/password-reset/complete', { token, password: `Another-password-${suffix}` });
    assert.equal(again.status, 400);
    assert.match(again.data.message, /expired or was already used/);
    assert.deepEqual((await api('POST', '/auth/password-reset/check', { token })).data, { valid: false });
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'auth.password_reset_completed', entityId: users.field.id },
    });
    assert.deepEqual(
      [audit.actorId, audit.metadata.sessionsEnded >= 1, audit.metadata.sentByAdministrator],
      [users.field.id, true, false],
    );
  });

  await t.test('a newer request replaces the older link; an expired link no longer works', async () => {
    await api('POST', '/auth/password-reset', { email: users.field2.email });
    const older = await db.passwordReset.findFirstOrThrow({ where: { userId: users.field2.id } });
    await api('POST', '/auth/password-reset', { email: users.field2.email });
    assert.ok(
      (await db.passwordReset.findUniqueOrThrow({ where: { id: older.id } })).revokedAt,
      'the older request is revoked',
    );
    const olderEvent = await db.outboxEvent.findFirstOrThrow({
      where: { type: 'staff.password_reset', payload: { path: ['resetId'], equals: older.id } },
    });
    assert.equal(await send(olderEvent), null, 'the replaced email is not sent');
    assert.deepEqual(
      await db.outboxEvent.findUniqueOrThrow({
        where: { id: olderEvent.id },
        select: { status: true, lastError: true },
      }),
      { status: 'CANCELED', lastError: 'RESET_REPLACED' },
    );
    const newer = await sendNewest(users.field2);
    assert.deepEqual((await api('POST', '/auth/password-reset/check', { token: newer })).data, { valid: true });
    // An hour-old link: stored as it would be, then refused.
    // A fresh token every run: the test database keeps rows between runs.
    const stale = randomBytes(32).toString('base64url');
    await db.passwordReset.updateMany({
      where: { userId: users.field3.id, usedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await db.passwordReset.create({
      data: {
        companyId: company.id,
        userId: users.field3.id,
        requestedAt: new Date(Date.now() - 2 * 3_600_000),
        expiresAt: new Date(Date.now() - 3_600_000),
        tokenHash: sha(stale),
        tokenIssuedAt: new Date(Date.now() - 2 * 3_600_000),
      },
    });
    assert.deepEqual((await api('POST', '/auth/password-reset/check', { token: stale })).data, { valid: false });
    assert.equal(
      (await api('POST', '/auth/password-reset/complete', { token: stale, password: `Stale-password-${suffix}` }))
        .status,
      400,
    );
  });

  await t.test('an administrator sends a link to a team member, confirmed with their own password', async () => {
    const send = (target, body, cookie = cookies.admin) =>
      api('POST', `/users/${target.id}/password-reset`, body, cookie);
    assert.equal(
      (await send(users.field3, { currentPassword: password }, cookies.office)).status,
      403,
      'office users cannot',
    );
    assert.equal(
      (await send(users.foreignField, { currentPassword: password })).status,
      404,
      "another company's member is not found",
    );
    const wrong = await send(users.field3, { currentPassword: 'not-my-password' });
    assert.deepEqual([wrong.status, wrong.data.message], [403, 'Your password is not correct']);
    assert.equal((await send(users.field3, {})).status, 400);
    const self = await send(users.admin, { currentPassword: password });
    assert.equal(self.status, 403);
    assert.match(self.data.message, /Forgot password/);
    assert.equal((await send(users.inactive, { currentPassword: password })).status, 403);
    const sent = await send(users.field3, { currentPassword: password });
    assert.deepEqual([sent.status, sent.data], [202, { queued: true, to: users.field3.email }]);
    const reset = await db.passwordReset.findFirstOrThrow({
      where: { userId: users.field3.id, usedAt: null, revokedAt: null },
    });
    assert.equal(reset.requestedById, users.admin.id);
    await sendNewest(users.field3);
    assert.match(delivered[0].text, new RegExp(`reset-admin, an administrator of ${company.name}, sent you a link`));
    assert.ok(!delivered[0].text.includes(password), 'the email holds no password');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'auth.password_reset_sent_by_admin', entityId: users.field3.id },
    });
    assert.equal(audit.actorId, users.admin.id);
    assert.equal(
      (await send(users.admin2, { currentPassword: password })).status,
      202,
      'another administrator (the same role) may be sent one',
    );
    assert.equal((await login(users.field3)).status, 201, 'the current password keeps working until the link is used');
  });

  await t.test('at most three links an hour per person, and ten requests per sender in ten minutes', async () => {
    for (let count = 0; count < 3; count++) await api('POST', '/auth/password-reset', { email: users.office.email });
    const before = await db.passwordReset.count({ where: { userId: users.office.id } });
    assert.equal(
      (await api('POST', '/auth/password-reset', { email: users.office.email })).status,
      202,
      'the same answer',
    );
    assert.equal(await db.passwordReset.count({ where: { userId: users.office.id } }), before, 'no fourth link');
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, action: 'auth.password_reset_throttled', entityId: users.office.id },
      }),
    );
    let limited = false;
    for (let count = 0; count < 12 && !limited; count++)
      limited =
        (await api('POST', '/auth/password-reset', { email: `nobody-${suffix}@example.invalid` })).status === 429;
    assert.ok(limited, 'the sender is slowed down');
  });

  await t.test('wrong passwords sent at the same time count before a link is sent', async () => {
    const confirm = (currentPassword) =>
      api('POST', `/users/${users.field3.id}/password-reset`, { currentPassword }, cookies.admin);
    const sent = await Promise.all(Array.from({ length: 8 }, () => confirm('not-my-password')));
    assert.deepEqual(sent.map((response) => response.status).sort(), [403, 403, 403, 403, 403, 429, 429, 429]);
    assert.equal((await confirm(password)).status, 429);
  });

  await t.test('no reset token appears in the server logs', () => {
    assert.ok(tokens.length >= 3);
    for (const token of tokens) assert.ok(!logs.includes(token));
  });
});
