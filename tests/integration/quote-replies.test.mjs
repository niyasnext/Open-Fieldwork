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
const password = `Quote-reply-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  users,
  client,
  token,
  worker,
  foreignUser;
const delivered = [];
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.text();
  let data = raw;
  try {
    data = JSON.parse(raw);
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
const portal = (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
async function sentQuote(title) {
  const quote = await ok('POST', '/quotes', {
    clientId: client.id,
    title,
    lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 12500 }],
  });
  return ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
}
const events = (quoteId, type) =>
  db.outboxEvent.findMany({
    where: { companyId: company.id, type, payload: { path: ['quoteId'], equals: quoteId } },
    orderBy: { createdAt: 'asc' },
  });
async function deliver(event) {
  assert.equal(
    await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime())), event.id),
    true,
    `deliver ${event.type}`,
  );
  return delivered.at(-1);
}

before(async () => {
  company = await db.company.create({
    data: { name: `Quote reply verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Quote reply isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, extra = {}) =>
    db.user.create({
      data: { name, role, companyId: company.id, passwordHash, email: `${name}-${suffix}@example.invalid`, ...extra },
    });
  const [admin, admin2, retired, office, field] = await Promise.all([
    user('reply-admin', 'ADMIN'),
    user('reply-admin2', 'ADMIN'),
    user('reply-retired', 'ADMIN', { active: false }),
    user('reply-office', 'OFFICE'),
    user('reply-field', 'FIELD'),
  ]);
  users = { admin, admin2, retired, office, field };
  foreignUser = await db.user.create({
    data: {
      name: 'reply-foreign',
      role: 'ADMIN',
      companyId: foreign.id,
      passwordHash,
      email: `reply-foreign-${suffix}@example.invalid`,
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
    if (server.exitCode !== null) throw new Error(`Quote reply API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Quote reply API readiness failed: ${logs}`);
  [adminCookie, officeCookie] = await Promise.all([admin, office].map(login));
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
  client = await ok('POST', '/clients', {
    name: `Reply client ${suffix}`,
    email: `reply-client-${suffix}@example.invalid`,
  });
  const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
  token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
});
after(async () => {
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

test('quote approval confirmations and reply notifications', async (t) => {
  await t.test('a portal approval confirms to the client and notifies active administrators by default', async () => {
    const quote = await sentQuote('Hedge care');
    const { sentAt: expectedSentAt } = quote;
    assert.equal(
      (await portal('POST', `/portal/quotes/${quote.id}/approve`, { name: 'Reply Client', expectedSentAt })).status,
      201,
    );
    const [confirmation] = await events(quote.id, 'quote.approval_confirmation');
    const message = await deliver(confirmation);
    assert.deepEqual(message.to, [`reply-client-${suffix}@example.invalid`]);
    assert.match(message.subject, new RegExp(`Quote #${quote.number} approved: thank you`));
    assert.match(message.text, /Approved total: INR 125\.00/);
    assert.match(message.text, /will contact you to schedule the work/);
    const [notice] = await events(quote.id, 'quote.reply_notification');
    assert.deepEqual(notice.payload, { quoteId: quote.id, kind: 'APPROVED' });
    const staff = await deliver(notice);
    assert.deepEqual(staff.to, [users.admin.email, users.admin2.email].sort(), 'Active administrators only');
    assert.equal(staff.subject, `Quote #${quote.number} approved by ${client.name}`);
    assert.match(staff.text, new RegExp(`/quotes/${quote.id}`));
  });

  await t.test(
    'administrators choose the reply recipient; only active office or admin users of the company qualify',
    async () => {
      assert.equal((await api('PATCH', '/settings', { quoteReplyUserId: users.office.id }, officeCookie)).status, 403);
      for (const candidate of [users.field.id, users.retired.id, foreignUser.id, 'missing-user'])
        assert.equal((await api('PATCH', '/settings', { quoteReplyUserId: candidate })).status, 400, candidate);
      assert.equal(
        (await ok('PATCH', '/settings', { quoteReplyUserId: users.office.id })).quoteReplyUserId,
        users.office.id,
      );
      assert.equal((await ok('GET', '/settings')).quoteReplyUserId, users.office.id);
    },
  );

  await t.test(
    'a change request is stored on the quote, hides it from the portal and goes to the reply recipient',
    async () => {
      const quote = await sentQuote('Patio sealing');
      assert.ok((await portal('GET', '/portal')).data.quotes.some((row) => row.id === quote.id));
      assert.equal(
        (
          await portal('POST', `/portal/quotes/${quote.id}/request-changes`, {
            message: 'Please add the side path and quote it separately.',
            expectedSentAt: quote.sentAt,
          })
        ).status,
        201,
      );
      const staffView = await ok('GET', `/quotes/${quote.id}`, undefined, officeCookie);
      assert.deepEqual(
        [staffView.status, staffView.changeRequest],
        ['CHANGES_REQUESTED', 'Please add the side path and quote it separately.'],
      );
      assert.ok(staffView.changesRequestedAt);
      assert.equal(
        (await portal('GET', '/portal')).data.quotes.some((row) => row.id === quote.id),
        false,
        'hidden until resent',
      );
      assert.equal(
        (await events(quote.id, 'quote.approval_confirmation')).length,
        0,
        'No client confirmation for change requests',
      );
      const [notice] = await events(quote.id, 'quote.reply_notification');
      const staff = await deliver(notice);
      assert.deepEqual(staff.to, [users.office.email]);
      assert.equal(staff.subject, `Changes requested on quote #${quote.number} by ${client.name}`);
      assert.match(staff.text, /Please add the side path and quote it separately\./);
      assert.match(staff.text, /hidden from the portal until you send it again/);
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      assert.ok(
        (await portal('GET', '/portal')).data.quotes.some(
          (row) => row.id === quote.id && row.status === 'AWAITING_RESPONSE',
        ),
        'Resending shows it again',
      );
    },
  );

  await t.test(
    'staff approvals send no client confirmation; a deactivated recipient falls back to administrators',
    async () => {
      const staffApproved = await sentQuote('Gutter clean');
      await ok('POST', `/quotes/${staffApproved.id}/transition`, { action: 'approve' });
      assert.equal((await events(staffApproved.id, 'quote.approval_confirmation')).length, 0);
      assert.equal((await events(staffApproved.id, 'quote.reply_notification')).length, 0);
      const quote = await sentQuote('Fence stain');
      assert.equal(
        (
          await portal('POST', `/portal/quotes/${quote.id}/request-changes`, {
            message: 'Different colour please.',
            expectedSentAt: quote.sentAt,
          })
        ).status,
        201,
      );
      await db.user.update({ where: { id: users.office.id }, data: { active: false } });
      const staff = await deliver((await events(quote.id, 'quote.reply_notification'))[0]);
      assert.deepEqual(staff.to, [users.admin.email, users.admin2.email].sort());
      await db.user.update({ where: { id: users.office.id }, data: { active: true } });
      assert.equal((await ok('PATCH', '/settings', { quoteReplyUserId: null })).quoteReplyUserId, null);
    },
  );

  // Clients draw or type their name to approve the quote, and the client hub settings.
  await t.test('client hub settings: drawn, typed or no signatures; change requests; tabs and times', async () => {
    const png =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const settings = await ok('GET', '/settings');
    assert.deepEqual(
      [
        settings.portalQuotesInvoicesMenu,
        settings.portalRequireSignature,
        settings.portalChangeRequests,
        settings.portalAppointmentTimes,
      ],
      [true, true, true, true],
      'every setting starts on',
    );
    // Required (the default): a name, and a drawn signature only with a name and as a real PNG.
    const drawnQuote = await sentQuote(`Drawn ${suffix}`);
    const approve = (quote, body) =>
      portal('POST', `/portal/quotes/${quote.id}/approve`, { ...body, expectedSentAt: quote.sentAt });
    const refused = await Promise.all(
      [
        {},
        { signature: png },
        { name: 'Asha', signature: 'data:image/png;base64,aGVsbG8gd29ybGQ=' },
        { name: 'Asha', signature: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' },
      ].map(async (body) => (await approve(drawnQuote, body)).status),
    );
    assert.deepEqual(refused, [400, 400, 400, 400], 'no name, a drawing without a name, a broken PNG and a JPEG');
    assert.equal((await approve(drawnQuote, { name: 'Asha Rao', signature: png })).status, 201);
    const accepted = (await ok('GET', `/quotes/${drawnQuote.id}`)).versions[0];
    assert.deepEqual(
      [accepted.acceptanceMethod, accepted.typedName, accepted.signatureType],
      ['PORTAL_TYPED_NAME', 'Asha Rao', 'image/png'],
    );
    const pdf = await fetch(`${base}/quotes/${drawnQuote.id}/versions/${accepted.id}/pdf`, {
      headers: { Cookie: adminCookie },
    });
    assert.equal(pdf.status, 200, 'the accepted version prints the drawn signature');
    const audit = await db.auditLog.findFirst({ where: { entityId: drawnQuote.id, action: 'quote.portal_approved' } });
    assert.equal(audit.metadata.method, 'DRAWN_SIGNATURE');
    // Not required: the client approves without signing.
    await ok('PATCH', '/settings', {
      portalRequireSignature: false,
      portalChangeRequests: false,
      portalQuotesInvoicesMenu: false,
      portalAppointmentTimes: false,
    });
    const hub = (await portal('GET', '/portal')).data.company;
    assert.deepEqual(
      [hub.portalQuotesInvoicesMenu, hub.portalRequireSignature, hub.portalChangeRequests, hub.portalAppointmentTimes],
      [false, false, false, false],
      'client hub learns the settings',
    );
    const unsigned = await sentQuote(`Unsigned ${suffix}`);
    assert.equal((await approve(unsigned, {})).status, 201);
    const unsignedVersion = (await ok('GET', `/quotes/${unsigned.id}`)).versions[0];
    assert.deepEqual([unsignedVersion.acceptanceMethod, unsignedVersion.typedName ?? null], ['PORTAL_APPROVED', null]);
    // Change requests off: refused.
    const noChanges = await sentQuote(`No changes ${suffix}`);
    const change = await portal('POST', `/portal/quotes/${noChanges.id}/request-changes`, {
      message: 'Smaller hedge',
      expectedSentAt: noChanges.sentAt,
    });
    assert.deepEqual(
      [change.status, change.data.message],
      [403, 'Change requests are not taken in this client hub; contact your service provider'],
    );
    assert.equal((await ok('GET', `/quotes/${noChanges.id}`)).status, 'AWAITING_RESPONSE');
    await ok('PATCH', '/settings', {
      portalRequireSignature: true,
      portalChangeRequests: true,
      portalQuotesInvoicesMenu: true,
      portalAppointmentTimes: true,
    });
    assert.equal((await api('PATCH', '/settings', { portalRequireSignature: 'yes' })).status, 400);
  });
});
