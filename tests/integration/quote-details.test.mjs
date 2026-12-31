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
const password = `Quote-details-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  client,
  token;
async function api(method, path, body, cookie = adminCookie, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const raw = await response.arrayBuffer();
  const text = Buffer.from(raw).toString('utf8');
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type'), bytes: raw.byteLength };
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
const line = (unitPriceCents = 10000, extra = {}) => ({
  name: 'Garden clean-up',
  quantity: 2,
  unitPriceCents,
  ...extra,
});
const newQuote = (extra) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `INTERNAL QUOTE ${randomUUID().slice(0, 6)}`,
    lineItems: [line()],
    ...extra,
  });
const approve = async (id) => {
  await ok('POST', `/quotes/${id}/transition`, { action: 'send' });
  return ok('POST', `/quotes/${id}/transition`, { action: 'approve' });
};
const shown = { showQuantities: true, showUnitPrices: true, showLineTotals: true, showTotals: true };
const details = (quote) => ({
  salespersonId: quote.salespersonId,
  clientMessage: quote.clientMessage,
  disclaimer: quote.disclaimer,
  showQuantities: quote.showQuantities,
  showUnitPrices: quote.showUnitPrices,
  showLineTotals: quote.showLineTotals,
  showTotals: quote.showTotals,
});

before(async () => {
  company = await db.company.create({
    data: { name: `Quote details verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Quote details isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('qd-admin', 'ADMIN'),
    user('qd-office', 'OFFICE'),
    user('qd-field', 'FIELD'),
    user('qd-outsider', 'ADMIN', foreign.id),
    user('qd-departed', 'OFFICE', company.id, false),
  ]);
  users = { admin, office, field, outsider, departed };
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
    if (server.exitCode !== null) throw new Error(`Quote details API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Quote details API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', {
    name: `Quote details client ${suffix}`,
    email: `qd-${suffix}@example.invalid`,
  });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('quote salesperson, client message, disclaimer and client view', async (t) => {
  let quote;
  await t.test('administrators set the default disclaimer; new quotes start with it and everything shown', async () => {
    assert.equal((await ok('GET', '/settings')).quoteDisclaimer, null);
    const saved = await ok('PATCH', '/settings', { quoteDisclaimer: '  Prices are valid for 30 days.  ' });
    assert.equal(saved.quoteDisclaimer, 'Prices are valid for 30 days.');
    assert.equal(
      (await ok('GET', '/settings', undefined, officeCookie)).quoteDisclaimer,
      'Prices are valid for 30 days.',
    );
    assert.equal((await api('PATCH', '/settings', { quoteDisclaimer: 'Office change' }, officeCookie)).status, 403);
    assert.equal((await api('PATCH', '/settings', { quoteDisclaimer: 'x'.repeat(5001) })).status, 400);
    const plain = await newQuote();
    assert.deepEqual(details(plain), {
      salespersonId: null,
      clientMessage: null,
      disclaimer: 'Prices are valid for 30 days.',
      ...shown,
    });
    assert.equal(
      (await newQuote({ disclaimer: '' })).disclaimer,
      null,
      'an explicit empty disclaimer leaves the default out',
    );
  });

  await t.test(
    'a quote records its salesperson, message and client view; invalid salespeople and texts are rejected',
    async () => {
      quote = await newQuote({
        salespersonId: users.office.id,
        clientMessage: 'Thank you for the opportunity.\nWe can start next week.',
        disclaimer: 'Materials remain ours until paid.',
        showUnitPrices: false,
      });
      assert.deepEqual(details(quote), {
        salespersonId: users.office.id,
        clientMessage: 'Thank you for the opportunity.\nWe can start next week.',
        disclaimer: 'Materials remain ours until paid.',
        ...shown,
        showUnitPrices: false,
      });
      const created = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'quote.created', entityId: quote.id },
      });
      assert.deepEqual(created.metadata, { salespersonId: users.office.id });
      const detail = await ok('GET', `/quotes/${quote.id}`, undefined, officeCookie);
      assert.deepEqual(detail.salesperson, { id: users.office.id, name: 'qd-office' });
      assert.equal(
        (await newQuote({ salespersonId: users.field.id })).salespersonId,
        users.field.id,
        'any active team member can be the salesperson',
      );
      for (const salespersonId of [users.outsider.id, users.departed.id, 'missing-user'])
        assert.equal(
          (
            await api('POST', '/quotes', {
              clientId: client.id,
              title: 'Bad seller',
              lineItems: [line()],
              salespersonId,
            })
          ).status,
          400,
          salespersonId,
        );
      for (const invalid of [
        { clientMessage: 'x'.repeat(4001) },
        { clientMessage: 'Thanks 😀' },
        { showTotals: 'no' },
        { lineItems: Array.from({ length: 101 }, () => line(100)) },
      ]) {
        assert.equal(
          (await api('POST', '/quotes', { clientId: client.id, title: 'Invalid', lineItems: [line()], ...invalid }))
            .status,
          400,
          JSON.stringify(invalid).slice(0, 60),
        );
      }
      assert.equal(
        (
          await api('POST', '/quotes', {
            clientId: client.id,
            title: 'Hundred',
            lineItems: Array.from({ length: 100 }, () => line(100)),
          })
        ).status,
        201,
      );
      assert.equal(
        (await api('POST', '/quotes', { clientId: client.id, title: 'Field', lineItems: [line()] }, fieldCookie))
          .status,
        403,
      );
    },
  );

  await t.test(
    'updates keep omitted details; salesperson changes are audited; only administrators apply a new default',
    async () => {
      const body = { clientId: client.id, title: quote.title, lineItems: [line()] };
      const kept = await ok('PATCH', `/quotes/${quote.id}`, body, officeCookie);
      assert.deepEqual(details(kept), details(quote));
      const changed = await ok(
        'PATCH',
        `/quotes/${quote.id}`,
        { ...body, salespersonId: users.admin.id, clientMessage: '', showTotals: false },
        officeCookie,
      );
      assert.deepEqual(details(changed), {
        ...details(quote),
        salespersonId: users.admin.id,
        clientMessage: null,
        showTotals: false,
      });
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'quote.updated', entityId: quote.id },
        orderBy: { createdAt: 'desc' },
      });
      assert.deepEqual(audit.metadata, { salespersonFrom: users.office.id, salespersonTo: users.admin.id });
      // A deactivated salesperson already on a quote can stay; choosing one cannot happen.
      await db.quote.update({ where: { id: quote.id }, data: { salespersonId: users.departed.id } });
      assert.equal((await ok('PATCH', `/quotes/${quote.id}`, body)).salespersonId, users.departed.id);
      assert.equal(
        (
          await api('PATCH', `/quotes/${quote.id}`, {
            ...body,
            salespersonId: users.departed.id,
            clientMessage: 'Changed',
          })
        ).status,
        200,
      );
      await ok('PATCH', `/quotes/${quote.id}`, { ...body, salespersonId: users.office.id });
      const prior = await ok('GET', `/quotes/${quote.id}`);
      assert.equal(
        (
          await api(
            'PATCH',
            `/quotes/${quote.id}`,
            { ...body, disclaimer: 'Office default attempt', applyDisclaimerToFutureQuotes: true },
            officeCookie,
          )
        ).status,
        403,
      );
      assert.equal(
        (await ok('GET', `/quotes/${quote.id}`)).disclaimer,
        prior.disclaimer,
        'a refused default leaves the quote unchanged',
      );
      assert.equal((await ok('GET', '/settings')).quoteDisclaimer, 'Prices are valid for 30 days.');
      await ok('PATCH', `/quotes/${quote.id}`, {
        ...body,
        disclaimer: 'Work is guaranteed for 12 months.',
        applyDisclaimerToFutureQuotes: true,
      });
      assert.equal((await ok('GET', '/settings')).quoteDisclaimer, 'Work is guaranteed for 12 months.');
      assert.equal(
        await db.auditLog.count({
          where: { companyId: company.id, action: 'settings.quote_disclaimer_updated', entityId: company.id },
        }),
        1,
      );
      assert.equal((await newQuote()).disclaimer, 'Work is guaranteed for 12 months.');
      const fresh = await newQuote({ disclaimer: 'Created as the new default.', applyDisclaimerToFutureQuotes: true });
      assert.equal(fresh.disclaimer, 'Created as the new default.');
      assert.equal((await ok('GET', '/settings')).quoteDisclaimer, 'Created as the new default.');
      await ok('PATCH', '/settings', { quoteDisclaimer: '' });
      assert.equal((await ok('GET', '/settings')).quoteDisclaimer, null);
    },
  );

  await t.test(
    'the client message and disclaimer are accepted terms; the salesperson and client view are not',
    async () => {
      const accepted = await newQuote({
        salespersonId: users.office.id,
        clientMessage: 'Original message',
        disclaimer: 'Original terms',
      });
      await approve(accepted.id);
      const body = { clientId: client.id, title: accepted.title, lineItems: [line()] };
      const reassigned = await ok('PATCH', `/quotes/${accepted.id}`, {
        ...body,
        salespersonId: users.admin.id,
        showQuantities: false,
        showTotals: false,
      });
      assert.deepEqual(
        [reassigned.salespersonId, reassigned.showQuantities, reassigned.showTotals, reassigned.status],
        [users.admin.id, false, false, 'APPROVED'],
      );
      assert.ok((await ok('GET', `/quotes/${accepted.id}`)).acceptance, 'the approval still stands');
      const refused = await api('PATCH', `/quotes/${accepted.id}`, { ...body, clientMessage: 'New message' });
      assert.equal(refused.status, 409);
      assert.match(refused.data.message, /removes the client's approval/);
      assert.equal((await api('PATCH', `/quotes/${accepted.id}`, { ...body, disclaimer: 'New terms' })).status, 409);
      await ok('PATCH', `/quotes/${accepted.id}`, {
        ...body,
        clientMessage: 'New message',
        acknowledgeApprovalChange: true,
      });
      const revised = await ok('GET', `/quotes/${accepted.id}`);
      assert.equal(revised.acceptance, null);
      const version = await db.quoteVersion.findFirstOrThrow({ where: { quoteId: accepted.id } });
      assert.deepEqual(
        [version.snapshot.clientMessage, version.snapshot.disclaimer, version.supersededAt instanceof Date],
        ['Original message', 'Original terms', true],
      );
      const pdf = await api('GET', `/quotes/${accepted.id}/versions/${version.id}/pdf`);
      assert.deepEqual([pdf.status, pdf.type], [200, 'application/pdf']);
      // The database refuses a direct change to accepted terms while an acceptance stands.
      await ok('POST', `/quotes/${accepted.id}/transition`, { action: 'request_reapproval' });
      await ok('POST', `/quotes/${accepted.id}/transition`, { action: 'approve' });
      await assert.rejects(
        () => db.quote.update({ where: { id: accepted.id }, data: { disclaimer: 'Sneaky change' } }),
        /Quote_acceptance_locked_check/,
      );
    },
  );

  await t.test(
    'the portal withholds hidden amounts and shows the message and disclaimer; PDFs follow the client view',
    async () => {
      const hidden = await newQuote({
        clientMessage: 'Portal message',
        disclaimer: 'Portal terms',
        showQuantities: false,
        showUnitPrices: false,
        showLineTotals: false,
        showTotals: false,
        deposit: { kind: 'FIXED', value: 5000 },
        lineItems: [line(), line(4000, { name: 'Hedge trim', optional: true, selected: false })],
      });
      const open = await newQuote({ clientMessage: null, lineItems: [line()] });
      for (const id of [hidden.id, open.id]) await ok('POST', `/quotes/${id}/transition`, { action: 'send' });
      const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
      token = new URL(link.url).hash.replace('#token=', '');
      const overview = await portal('GET', '/portal');
      assert.equal(overview.status, 200);
      const seen = overview.data.quotes.find((row) => row.id === hidden.id);
      assert.deepEqual(seen.clientView, {
        showQuantities: false,
        showUnitPrices: false,
        showLineTotals: false,
        showTotals: false,
      });
      assert.deepEqual(
        [seen.subtotalCents, seen.discountCents, seen.taxCents, seen.totalCents, seen.depositCents],
        [null, null, null, null, 5000],
      );
      assert.ok(
        seen.lineItems.every(
          (item) => item.quantity === null && item.unitPriceCents === null && item.totalCents === null,
        ),
      );
      assert.deepEqual([seen.clientMessage, seen.disclaimer], ['Portal message', 'Portal terms']);
      for (const key of ['showTotals', 'salespersonId', 'unitCostCents'])
        assert.equal(key in seen || seen.lineItems.some((item) => key in item), false, key);
      const visible = overview.data.quotes.find((row) => row.id === open.id);
      assert.deepEqual(
        [
          visible.totalCents,
          visible.lineItems[0].quantity,
          visible.lineItems[0].unitPriceCents,
          visible.clientView.showTotals,
        ],
        [20000, '2', 10000, true],
      );
      const optional = seen.lineItems.find((item) => item.name === 'Hedge trim');
      const selection = await portal('POST', `/portal/quotes/${hidden.id}/selection`, {
        selectedItemIds: [optional.id],
      });
      assert.equal(selection.status, 201);
      assert.deepEqual([selection.data.totalCents, selection.data.lineItems[1].totalCents], [null, null]);
      assert.equal(
        (await ok('GET', `/quotes/${hidden.id}`)).totalCents,
        28000,
        'the stored total still follows the selection',
      );
      const approved = await portal('POST', `/portal/quotes/${hidden.id}/approve`, {
        name: 'Portal Client',
        expectedSentAt: selection.data.sentAt,
      });
      assert.equal(approved.status, 201);
      assert.deepEqual(
        [approved.data.status, approved.data.totalCents, approved.data.clientView.showTotals],
        ['APPROVED', null, false],
      );
      const changed = await newQuote({ ...shown, showTotals: false });
      await ok('POST', `/quotes/${changed.id}/transition`, { action: 'send' });
      const requested = await portal('POST', `/portal/quotes/${changed.id}/request-changes`, {
        message: 'Smaller',
        expectedSentAt: (await ok('GET', `/quotes/${changed.id}`)).sentAt,
      });
      assert.equal(requested.status, 201);
      assert.deepEqual(
        [requested.data.status, requested.data.totalCents, requested.data.clientView.showTotals],
        ['CHANGES_REQUESTED', null, false],
      );
      const full = await api('GET', `/quotes/${open.id}/pdf`),
        trimmed = await api('GET', `/quotes/${hidden.id}/pdf`);
      assert.deepEqual(
        [full.status, full.type, trimmed.status, trimmed.type],
        [200, 'application/pdf', 200, 'application/pdf'],
      );
      const unprintable = await newQuote();
      await db.quote.update({ where: { id: unprintable.id }, data: { clientMessage: 'Stored 😀' } });
      assert.equal(
        (await api('GET', `/quotes/${unprintable.id}/pdf`)).status,
        422,
        'text stored outside the API still fails explicitly',
      );
    },
  );

  await t.test(
    'the salesperson carries to the job and its invoices, including combined invoices from one salesperson',
    async () => {
      const sold = await newQuote({ salespersonId: users.office.id });
      await approve(sold.id);
      const job = await ok('POST', `/quotes/${sold.id}/convert`, {});
      assert.equal(job.salespersonId, users.office.id);
      assert.deepEqual((await ok('GET', `/jobs/${job.id}`)).salesperson, { id: users.office.id, name: 'qd-office' });
      const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
      assert.equal(invoice.salespersonId, users.office.id);
      assert.deepEqual((await ok('GET', `/invoices/${invoice.id}`)).salesperson, {
        id: users.office.id,
        name: 'qd-office',
      });
      async function soldJob(salespersonId) {
        const q = await newQuote({ salespersonId });
        await approve(q.id);
        return ok('POST', `/quotes/${q.id}/convert`, {});
      }
      async function combined(jobs) {
        const input = {
          selectionMode: 'EXPLICIT_JOBS',
          selections: jobs.map((row) => ({ jobId: row.id, kind: 'ONE_OFF' })),
        };
        const preview = await ok('POST', '/invoice-batches/preview', input);
        assert.equal(preview.eligible, true, JSON.stringify(preview.reasons));
        const created = await ok('POST', '/invoice-batches', {
          ...input,
          previewToken: preview.previewToken,
          idempotencyKey: randomUUID(),
        });
        assert.equal(created.invoices.length, 1);
        return ok('GET', `/invoices/${created.invoices[0].id}`);
      }
      assert.equal(
        (await combined([await soldJob(users.office.id), await soldJob(users.office.id)])).salespersonId,
        users.office.id,
      );
      assert.equal(
        (await combined([await soldJob(users.office.id), await soldJob(users.admin.id)])).salespersonId,
        null,
      );
      assert.equal(
        (
          await combined([
            await soldJob(users.office.id),
            await ok('POST', '/jobs', { clientId: client.id, title: 'Unsold', lineItems: [line()] }),
          ])
        ).salespersonId,
        null,
      );
    },
  );

  await t.test("other companies cannot read or use another company's quotes and salespeople", async () => {
    assert.equal((await api('GET', `/quotes/${quote.id}`, undefined, foreignCookie)).status, 404);
    const foreignClient = await ok('POST', '/clients', { name: `Foreign client ${suffix}` }, foreignCookie);
    assert.equal(
      (
        await api(
          'POST',
          '/quotes',
          {
            clientId: foreignClient.id,
            title: 'Cross-company seller',
            lineItems: [line()],
            salespersonId: users.office.id,
          },
          foreignCookie,
        )
      ).status,
      400,
    );
  });
});
