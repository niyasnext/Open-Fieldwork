import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Optional authenticator-app MFA, off by default.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const { recoveryCodeHash, totpCode, totpStep } = require('../../apps/api/dist/auth/mfa-policy.js');
const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Mfa-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  users = {},
  cookies = {},
  worker,
  secret,
  recoveryCodes;
const delivered = [];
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
const login = (user, secretPassword = password) =>
  api('POST', '/auth/login', { email: user.email, password: secretPassword });
/** The app's code for the current step plus `ahead` (one step of drift is allowed, so tests never wait). */
const codeAt = (ahead) => totpCode(secret, totpStep(new Date()) + ahead);

before(async () => {
  company = await db.company.create({
    data: { name: `MFA verification ${suffix}`, currency: 'AED', timeZone: 'Asia/Dubai' },
  });
  const foreign = await db.company.create({ data: { name: `MFA isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  for (const [key, role, companyId] of [
    ['admin', 'ADMIN'],
    ['office', 'OFFICE'],
    ['field', 'FIELD'],
    ['plain', 'FIELD'],
    ['hasty', 'FIELD'],
    ['outsider', 'ADMIN', foreign.id],
  ])
    users[key] = await db.user.create({
      data: {
        name: `mfa-${key}`,
        role,
        companyId: companyId ?? company.id,
        passwordHash,
        email: `mfa-${key}-${suffix}@example.invalid`,
      },
    });
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled', MFA_ENCRYPTION_KEY: randomBytes(32).toString('base64') },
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
    if (server.exitCode !== null) throw new Error(`MFA API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `MFA API readiness failed: ${logs}`);
  for (const key of ['admin', 'office', 'field', 'plain', 'hasty']) cookies[key] = (await login(users[key])).cookie;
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

test('optional two-step sign-in', async (t) => {
  await t.test(
    'it is off for everyone until a person turns it on, confirmed with their password and a first code',
    async () => {
      for (const key of ['admin', 'field'])
        assert.deepEqual((await api('GET', '/account/mfa', undefined, cookies[key])).data, {
          enabled: false,
          enabledAt: null,
          recoveryCodesLeft: 0,
          available: true,
        });
      assert.equal(
        await db.userMfa.count({ where: { userId: { in: Object.values(users).map((user) => user.id) } } }),
        0,
      );
      assert.equal((await api('GET', '/account/mfa')).status, 401);
      const wrong = await api('POST', '/account/mfa/setup', { currentPassword: 'not-my-password' }, cookies.field);
      assert.deepEqual([wrong.status, wrong.data.message], [403, 'Your password is not correct']);
      const setup = await api('POST', '/account/mfa/setup', { currentPassword: password }, cookies.field);
      assert.equal(setup.status, 200);
      secret = setup.data.secret;
      assert.match(secret, /^[A-Z2-7]{32}$/);
      assert.ok(
        setup.data.otpauthUrl.startsWith(`otpauth://totp/${encodeURIComponent(`${company.name} (Open Fieldwork)`)}:`),
      );
      const pending = await db.userMfa.findUniqueOrThrow({ where: { userId: users.field.id } });
      assert.deepEqual([pending.secretSealed, pending.enabledAt, !!pending.pendingSecretSealed], [null, null, true]);
      assert.ok(!JSON.stringify(pending).includes(secret), 'the secret is sealed, never stored as is');
      assert.equal((await api('POST', '/account/mfa/enable', { code: '000000' }, cookies.field)).status, 400);
      const enabled = await api('POST', '/account/mfa/enable', { code: codeAt(0) }, cookies.field);
      assert.equal(enabled.status, 200);
      recoveryCodes = enabled.data.recoveryCodes;
      assert.equal(recoveryCodes.length, 10);
      const stored = await db.mfaRecoveryCode.findMany({ where: { userId: users.field.id } });
      assert.equal(stored.length, 10);
      assert.ok(
        stored.every((row) => !recoveryCodes.some((code) => row.codeHash.includes(code.replace('-', '')))),
        'only hashes are stored',
      );
      const status = (await api('GET', '/account/mfa', undefined, cookies.field)).data;
      assert.deepEqual([status.enabled, status.recoveryCodesLeft], [true, 10]);
      assert.equal(
        (await api('POST', '/account/mfa/setup', { currentPassword: password }, cookies.field)).status,
        409,
        'already on',
      );
      assert.ok(
        await db.auditLog.findFirst({
          where: { companyId: company.id, action: 'auth.mfa_enabled', entityId: users.field.id },
        }),
      );
      assert.equal(
        (await api('GET', '/auth/me', undefined, cookies.field)).status,
        200,
        'turning it on keeps the current session',
      );
    },
  );

  await t.test(
    'signing in then needs a code: wrong codes count, a code works once, five wrong codes end the step',
    async () => {
      const first = await login(users.field);
      assert.deepEqual(
        [first.status, first.data.mfaRequired, first.cookie, first.data.id],
        [201, true, undefined, undefined],
        'no session and no user before the code',
      );
      const wrong = await api('POST', '/auth/login/mfa', { challenge: first.data.challenge, code: '000000' });
      assert.equal(wrong.status, 401);
      assert.match(wrong.data.message, /not right/);
      const code = codeAt(1);
      const signedIn = await api('POST', '/auth/login/mfa', { challenge: first.data.challenge, code });
      assert.deepEqual([signedIn.status, signedIn.data.id, !!signedIn.cookie], [201, users.field.id, true]);
      assert.equal((await api('GET', '/auth/me', undefined, signedIn.cookie)).status, 200);
      assert.equal(
        (await api('POST', '/auth/login/mfa', { challenge: first.data.challenge, code })).status,
        401,
        'the step is used',
      );
      const again = await login(users.field);
      assert.equal(
        (await api('POST', '/auth/login/mfa', { challenge: again.data.challenge, code })).status,
        401,
        'the same code is never accepted twice',
      );
      for (let count = 0; count < 4; count++)
        await api('POST', '/auth/login/mfa', { challenge: again.data.challenge, code: '111111' });
      const dead = await api('POST', '/auth/login/mfa', { challenge: again.data.challenge, code: recoveryCodes[9] });
      assert.equal(dead.status, 401);
      assert.match(dead.data.message, /expired/);
      assert.equal((await api('POST', '/auth/login/mfa', { challenge: 'x'.repeat(43), code: '123456' })).status, 401);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'auth.login', actorId: users.field.id },
        orderBy: { createdAt: 'desc' },
      });
      assert.deepEqual(audit.metadata, { mfa: 'totp' });
    },
  );

  await t.test('a recovery code signs in once', async () => {
    const step = await login(users.field);
    const signedIn = await api('POST', '/auth/login/mfa', {
      challenge: step.data.challenge,
      code: recoveryCodes[0].toUpperCase().replace('-', ' '),
    });
    assert.equal(signedIn.status, 201);
    cookies.field = signedIn.cookie;
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'auth.login', actorId: users.field.id },
      orderBy: { createdAt: 'desc' },
    });
    assert.deepEqual(audit.metadata, { mfa: 'recovery_code', recoveryCodesLeft: 9 });
    const reuse = await login(users.field);
    const refused = await api('POST', '/auth/login/mfa', { challenge: reuse.data.challenge, code: recoveryCodes[0] });
    assert.deepEqual(
      [refused.status, refused.data.message],
      [401, 'That recovery code is not right or was already used.'],
    );
  });

  await t.test('a password reset never removes two-step sign-in', async () => {
    await api('POST', '/auth/password-reset', { email: users.field.email });
    const reset = await db.passwordReset.findFirstOrThrow({
      where: { userId: users.field.id, usedAt: null, revokedAt: null },
    });
    const event = await db.outboxEvent.findFirstOrThrow({
      where: { type: 'staff.password_reset', payload: { path: ['resetId'], equals: reset.id } },
    });
    delivered.length = 0;
    assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id), true);
    const token = /reset-password#token=([A-Za-z0-9_-]{43})/.exec(delivered[0].text)[1];
    const fresh = `Fresh-mfa-password-${suffix}`;
    assert.equal((await api('POST', '/auth/password-reset/complete', { token, password: fresh })).status, 200);
    assert.equal((await db.userMfa.findUniqueOrThrow({ where: { userId: users.field.id } })).enabledAt !== null, true);
    const afterReset = await login(users.field, fresh);
    assert.deepEqual(
      [afterReset.data.mfaRequired, afterReset.cookie],
      [true, undefined],
      'the new password still leads to the code step',
    );
    const signedIn = await api('POST', '/auth/login/mfa', {
      challenge: afterReset.data.challenge,
      code: recoveryCodes[1],
    });
    assert.equal(signedIn.status, 201);
    cookies.field = signedIn.cookie;
    users.field.password = fresh;
  });

  await t.test('replacing recovery codes and turning it off need the password and a code', async () => {
    const own = users.field.password;
    assert.equal(
      (await api('POST', '/account/mfa/recovery-codes', { currentPassword: own, code: '222222' }, cookies.field))
        .status,
      400,
    );
    const replaced = await api(
      'POST',
      '/account/mfa/recovery-codes',
      { currentPassword: own, code: recoveryCodes[2] },
      cookies.field,
    );
    assert.equal(replaced.status, 200);
    assert.equal(replaced.data.recoveryCodes.length, 10);
    const step = await login(users.field, own);
    assert.equal(
      (await api('POST', '/auth/login/mfa', { challenge: step.data.challenge, code: recoveryCodes[3] })).status,
      401,
      'old codes stopped working',
    );
    recoveryCodes = replaced.data.recoveryCodes;
    assert.equal(
      (
        await api(
          'POST',
          '/account/mfa/disable',
          { currentPassword: 'wrong-password', code: recoveryCodes[0] },
          cookies.field,
        )
      ).status,
      403,
    );
    assert.equal(
      (await api('POST', '/account/mfa/disable', { currentPassword: own, code: recoveryCodes[0] }, cookies.field)).data
        .enabled,
      false,
    );
    assert.equal(await db.userMfa.count({ where: { userId: users.field.id } }), 0);
    assert.equal(await db.mfaRecoveryCode.count({ where: { userId: users.field.id } }), 0);
    const plainLogin = await login(users.field, own);
    assert.deepEqual(
      [plainLogin.status, !!plainLogin.cookie, plainLogin.data.mfaRequired],
      [201, true, undefined],
      'password only again',
    );
    assert.ok(
      await db.auditLog.findFirst({
        where: { companyId: company.id, action: 'auth.mfa_disabled', entityId: users.field.id },
      }),
    );
  });

  await t.test(
    "an administrator removes a member's two-step sign-in only as an audited, confirmed recovery",
    async () => {
      // The office user turns it on.
      const setup = await api('POST', '/account/mfa/setup', { currentPassword: password }, cookies.office);
      secret = setup.data.secret;
      assert.equal((await api('POST', '/account/mfa/enable', { code: codeAt(0) }, cookies.office)).status, 200);
      const team = (await api('GET', '/users', undefined, cookies.admin)).data;
      assert.deepEqual(
        Object.fromEntries(
          team
            .filter((user) => user.id === users.office.id || user.id === users.plain.id)
            .map((user) => [user.name, user.mfaEnabled]),
        ),
        { 'mfa-office': true, 'mfa-plain': false },
      );
      const remove = (target, body, cookie = cookies.admin) =>
        api('POST', `/users/${target.id}/mfa/remove`, body, cookie);
      assert.equal(
        (await remove(users.office, { currentPassword: password }, cookies.office)).status,
        403,
        'office users cannot',
      );
      assert.equal((await remove(users.outsider, { currentPassword: password })).status, 404);
      assert.equal((await remove(users.office, { currentPassword: 'wrong-password' })).status, 403);
      assert.equal((await remove(users.admin, { currentPassword: password })).status, 403, 'not their own');
      assert.equal((await remove(users.plain, { currentPassword: password })).status, 409, 'nothing to remove');
      const removed = await remove(users.office, { currentPassword: password });
      assert.deepEqual([removed.status, removed.data], [200, { removed: true, to: users.office.email }]);
      assert.equal(await db.userMfa.count({ where: { userId: users.office.id } }), 0);
      assert.equal((await api('GET', '/auth/me', undefined, cookies.office)).status, 401, 'signed out everywhere');
      const notice = await db.outboxEvent.findFirstOrThrow({
        where: { companyId: company.id, type: 'staff.mfa_removed' },
      });
      delivered.length = 0;
      assert.equal(await worker.runOnce(new Date(Math.max(Date.now(), notice.availableAt.getTime())), notice.id), true);
      assert.deepEqual([delivered[0].to, delivered[0].system], [[users.office.email], true]);
      assert.match(delivered[0].text, /mfa-admin, an administrator of .*, turned off two-step sign-in/);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'auth.mfa_removed_by_admin', entityId: users.office.id },
      });
      assert.deepEqual([audit.actorId, audit.metadata.sessionsEnded >= 1], [users.admin.id, true]);
      assert.equal((await login(users.office)).data.mfaRequired, undefined, 'their password signs them in again');
    },
  );

  await t.test(
    'ten wrong codes across sign-in steps pause the code step for 15 minutes, even on steps opened earlier',
    async () => {
      const setup = await api('POST', '/account/mfa/setup', { currentPassword: password }, cookies.plain);
      const own = setup.data.secret;
      assert.equal(
        (await api('POST', '/account/mfa/enable', { code: totpCode(own, totpStep(new Date())) }, cookies.plain)).status,
        200,
      );
      const steps = [];
      for (let count = 0; count < 3; count++) steps.push((await login(users.plain)).data.challenge);
      for (const challenge of steps.slice(0, 2))
        for (let count = 0; count < 5; count++)
          assert.equal((await api('POST', '/auth/login/mfa', { challenge, code: '000000' })).status, 401);
      const paused = await api('POST', '/auth/login/mfa', {
        challenge: steps[2],
        code: totpCode(own, totpStep(new Date()) + 1),
      });
      assert.deepEqual(
        [paused.status, paused.data.message, paused.cookie],
        [429, 'Too many incorrect codes. Wait 15 minutes, then sign in again.', undefined],
        'a step opened earlier is paused too, even with the right code',
      );
      const again = await login(users.plain);
      assert.deepEqual([again.status, again.data.challenge], [429, undefined], 'no new step while paused');
      const moved =
        await db.$executeRaw`UPDATE "MfaChallenge" SET "createdAt" = "createdAt" - interval '16 minutes', "expiresAt" = "expiresAt" - interval '16 minutes' WHERE "userId" = ${users.plain.id}`;
      assert.equal(moved, 3);
      const later = await login(users.plain);
      assert.equal(later.data.mfaRequired, true);
      const signedIn = await api('POST', '/auth/login/mfa', {
        challenge: later.data.challenge,
        code: totpCode(own, totpStep(new Date()) + 1),
      });
      assert.equal(signedIn.status, 201, 'after the window the right code signs in');
    },
  );

  const answers = async (count, send) =>
    (await Promise.all(Array.from({ length: count }, send))).map((response) => response.status).sort();
  const times = (count, status) => Array.from({ length: count }, () => status);

  await t.test('wrong passwords sent at the same time count like wrong passwords one after another', async () => {
    assert.deepEqual(await answers(2, () => login(users.hasty)), [201, 201], 'a sign-in sent twice works twice');
    const confirm = (currentPassword) => () => api('POST', '/account/mfa/setup', { currentPassword }, cookies.hasty);
    assert.deepEqual(await answers(2, confirm(password)), [200, 200]);
    assert.deepEqual(await answers(8, confirm('not-my-password')), [...times(5, 403), ...times(3, 429)]);
    assert.equal((await confirm(password)()).status, 429, 'the right password waits too');
    assert.deepEqual(await answers(12, () => login(users.hasty, 'not-my-password')), [
      ...times(8, 401),
      ...times(4, 429),
    ]);
    assert.equal((await login(users.hasty)).status, 429);
    assert.equal((await login(users.admin)).status, 201, 'nobody else is held up');
  });

  await t.test('five wrong codes lock changes to two-step sign-in for 15 minutes', async () => {
    const change = (code) => () =>
      api('POST', '/account/mfa/recovery-codes', { currentPassword: password, code }, cookies.plain);
    assert.deepEqual(await answers(7, change('no such code')), [...times(5, 400), ...times(2, 429)]);
    assert.equal((await change('no such code')()).status, 429);
  });

  await t.test('a code sent while the fifth wrong one is counted gets the same answer, right or wrong', async () => {
    const unused = 'aaaaa-bbbbb';
    await db.mfaRecoveryCode.create({ data: { userId: users.plain.id, codeHash: recoveryCodeHash(unused) } });
    const { challenge } = (await login(users.plain)).data;
    const where = { tokenHash: createHash('sha256').update(challenge).digest('hex') };
    await db.mfaChallenge.update({ where, data: { attempts: 4 } });
    const sent = await db.$transaction(
      async (tx) => {
        await tx.mfaChallenge.update({ where, data: { attempts: 5 } });
        const requests = [unused, 'ccccc-ddddd'].map((code) => api('POST', '/auth/login/mfa', { challenge, code }));
        let waiting = 0;
        for (let attempt = 0; attempt < 100 && waiting < 2; attempt++) {
          await delay(50);
          [{ waiting }] = await db.$queryRaw`SELECT count(DISTINCT pid)::int AS waiting FROM pg_locks
            WHERE NOT granted AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())`;
        }
        assert.equal(waiting, 2, 'both codes wait for the count');
        return requests;
      },
      { timeout: 10_000 },
    );
    const [right, wrong] = await Promise.all(sent);
    assert.deepEqual([right.status, right.data.message], [401, 'This sign-in step expired. Sign in again.']);
    assert.deepEqual([wrong.status, wrong.data.message], [right.status, right.data.message]);
  });

  await t.test('no secret, code or recovery code appears in the server logs', () => {
    assert.ok(!logs.includes(secret));
    for (const code of recoveryCodes) assert.ok(!logs.includes(code));
  });
});
