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
const password = `Deposit-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  worker;
const delivered = [];
const key = () => randomUUID();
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
async function login(user) {
  const response = await fetch(base + '/auth/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password }),
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}
// The API process stamps availableAt with a different clock than this test process; claim no earlier than the stamp.
async function claimableAt(outboxId) {
  const event = await db.outboxEvent.findUniqueOrThrow({ where: { id: outboxId } });
  return new Date(Math.max(Date.now(), event.availableAt.getTime()));
}
const newClient = () =>
  ok('POST', '/clients', { name: `Deposit client ${key()}`, email: `deposit-${key()}@example.invalid` });
const line = (unitPriceCents, extra = {}) => ({
  name: `Service ${key().slice(0, 6)}`,
  quantity: 1,
  unitPriceCents,
  ...extra,
});
const newQuote = (client, lineItems, deposit, extra = {}) =>
  ok('POST', '/quotes', {
    clientId: client.id,
    title: `Deposit quote ${key()}`,
    lineItems,
    ...(deposit ? { deposit } : {}),
    ...extra,
  });
const transition = (quote, action, cookie) => ok('POST', `/quotes/${quote.id}/transition`, { action }, cookie);
const record = (path, amountCents, extra = {}, cookie) =>
  ok('POST', path, { amountCents, method: 'BANK_TRANSFER', idempotencyKey: key(), ...extra }, cookie);
const invoice = (id) => ok('GET', `/invoices/${id}`);
const billing = (client) => ok('GET', `/clients/${client.id}/billing`);
async function portalFor(client) {
  const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
  const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
  return (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
}

before(async () => {
  company = await db.company.create({
    data: { name: `Deposit verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreignCompany = await db.company.create({ data: { name: `Deposit isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const users = await Promise.all([
    user('deposit-admin', 'ADMIN'),
    user('deposit-office', 'OFFICE'),
    user('deposit-field', 'FIELD'),
    user('deposit-outsider', 'ADMIN', foreignCompany.id),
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
    if (server.exitCode !== null) throw new Error(`Deposit API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Deposit API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(users.map(login));
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async (message) => {
      delivered.push(message);
      return { destination: 'TEST_CAPTURE' };
    },
  });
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

test('quote deposits and client credit', async (t) => {
  await t.test(
    'a quote requires a fixed or percentage deposit that follows its total and the client selection',
    async () => {
      const client = await newClient();
      const quote = await newQuote(client, [line(10000), line(4000, { optional: true, selected: false })], {
        kind: 'PERCENT',
        value: 2500,
      });
      assert.deepEqual(
        [quote.depositKind, quote.depositValue, quote.depositCents, quote.totalCents],
        ['PERCENT', 2500, 2500, 10000],
      );
      for (const deposit of [
        { kind: 'FIXED', value: 10001 },
        { kind: 'NONE', value: 1 },
        { kind: 'PERCENT', value: 10001 },
        { kind: 'FIXED' },
      ])
        assert.equal(
          (await api('POST', '/quotes', { clientId: client.id, title: 'Invalid', lineItems: [line(10000)], deposit }))
            .status,
          400,
          JSON.stringify(deposit),
        );
      const kept = await ok(
        'PATCH',
        `/quotes/${quote.id}`,
        {
          clientId: client.id,
          title: quote.title,
          lineItems: [line(12000), line(4000, { optional: true, selected: false })],
        },
        officeCookie,
      );
      assert.deepEqual(
        [kept.depositKind, kept.depositCents],
        ['PERCENT', 3000],
        'Without a new requirement the percentage follows the new total',
      );
      const fixed = await ok('PATCH', `/quotes/${quote.id}`, {
        clientId: client.id,
        title: quote.title,
        lineItems: [line(12000), line(4000, { optional: true, selected: false })],
        deposit: { kind: 'FIXED', value: 5000 },
      });
      assert.deepEqual([fixed.depositKind, fixed.depositValue, fixed.depositCents], ['FIXED', 5000, 5000]);
      const percent = await ok('PATCH', `/quotes/${quote.id}`, {
        clientId: client.id,
        title: quote.title,
        lineItems: [line(12000), line(4000, { optional: true, selected: false })],
        deposit: { kind: 'PERCENT', value: 2500 },
      });
      await transition(percent, 'send');
      const portal = await portalFor(client);
      const listed = (await portal('GET', '/portal')).data.quotes.find((row) => row.id === quote.id);
      assert.equal(listed.depositCents, 3000);
      const chosen = await portal('POST', `/portal/quotes/${quote.id}/selection`, {
        selectedItemIds: [percent.lineItems[1].id],
      });
      assert.equal(chosen.status, 201);
      assert.deepEqual(
        [chosen.data.totalCents, chosen.data.depositCents],
        [16000, 4000],
        'The client selection moves the percentage deposit',
      );
      const event = await db.outboxEvent.findFirstOrThrow({
        where: {
          companyId: company.id,
          type: 'quote.send_requested',
          payload: { path: ['quoteId'], equals: quote.id },
        },
      });
      assert.equal(await worker.runOnce(await claimableAt(event.id), event.id), true);
      assert.match(
        delivered.at(-1).text,
        /Total: INR 160\.00\nRequired deposit: INR 40\.00/,
        'Rendered at delivery, the email states the current total and required deposit',
      );
      const pdf = await fetch(`${base}/quotes/${quote.id}/pdf`, { headers: { Origin: origin, Cookie: adminCookie } });
      assert.equal(pdf.status, 200);
    },
  );

  await t.test(
    'staff record quote and client deposits; quote deposits need approval and stay within the quote total',
    async () => {
      const client = await newClient(),
        other = await newClient();
      const quote = await newQuote(client, [line(20000)], { kind: 'PERCENT', value: 2500 });
      await transition(quote, 'send');
      assert.equal(
        (
          await api('POST', `/quotes/${quote.id}/deposits`, {
            amountCents: 5000,
            method: 'CASH',
            idempotencyKey: key(),
          })
        ).status,
        409,
        'Recorded once the quote is approved',
      );
      await transition(quote, 'approve');
      for (const [cookie, status] of [
        [fieldCookie, 403],
        [null, 401],
        [foreignCookie, 404],
      ])
        assert.equal(
          (
            await api(
              'POST',
              `/quotes/${quote.id}/deposits`,
              { amountCents: 5000, method: 'CASH', idempotencyKey: key() },
              cookie,
            )
          ).status,
          status,
        );
      const retry = key();
      const deposit = await record(
        `/quotes/${quote.id}/deposits`,
        5000,
        { reference: 'Transfer 77', idempotencyKey: retry },
        officeCookie,
      );
      assert.deepEqual(
        [deposit.quoteId, deposit.clientId, deposit.amountCents, deposit.availableCents, deposit.method],
        [quote.id, client.id, 5000, 5000, 'BANK_TRANSFER'],
      );
      assert.equal(
        (await record(`/quotes/${quote.id}/deposits`, 5000, { reference: 'Transfer 77', idempotencyKey: retry })).id,
        deposit.id,
        'A retry returns the same deposit',
      );
      assert.equal(
        (
          await api('POST', `/quotes/${quote.id}/deposits`, {
            amountCents: 4000,
            method: 'BANK_TRANSFER',
            idempotencyKey: retry,
          })
        ).status,
        409,
      );
      assert.equal(
        (
          await api('POST', `/quotes/${quote.id}/deposits`, {
            amountCents: 15001,
            method: 'CASH',
            idempotencyKey: key(),
          })
        ).status,
        409,
        'Quote deposits never exceed the quote total',
      );
      for (const invalid of [
        { amountCents: 0, method: 'CASH', idempotencyKey: key() },
        { amountCents: 100, method: 'CRYPTO', idempotencyKey: key() },
        { amountCents: 100, method: 'CASH', idempotencyKey: key(), card: '4242' },
      ])
        assert.equal((await api('POST', `/clients/${client.id}/deposits`, invalid)).status, 400);
      const credit = await record(`/clients/${client.id}/deposits`, 3000, {
        method: 'CASH',
        receivedAt: '2026-10-15T10:00:00.000Z',
      });
      assert.equal(credit.quoteId, null);
      assert.equal(credit.receivedAt, '2026-10-15T10:00:00.000Z');
      assert.equal(
        (
          await api(
            'POST',
            `/clients/${other.id}/deposits`,
            { amountCents: 100, method: 'CASH', idempotencyKey: key() },
            foreignCookie,
          )
        ).status,
        404,
      );
      const account = await billing(client);
      assert.deepEqual(
        [account.outstandingCents, account.creditCents, account.balanceCents, account.deposits.length],
        [0, 8000, -8000, 2],
        'Unapplied deposits are credit on the account',
      );
      const detail = await ok('GET', `/quotes/${quote.id}`);
      assert.deepEqual(
        detail.deposits.map((row) => [row.id, row.availableCents]),
        [[deposit.id, 5000]],
      );
      assert.equal((await api('GET', `/clients/${client.id}/billing`, undefined, fieldCookie)).status, 403);
    },
  );

  await t.test(
    'invoicing the converted job applies its quote deposit automatically, and voiding releases it for the next invoice',
    async () => {
      const client = await newClient();
      const quote = await newQuote(client, [line(30000)], { kind: 'FIXED', value: 12000 });
      await transition(quote, 'send');
      await transition(quote, 'approve');
      const deposit = await record(`/quotes/${quote.id}/deposits`, 12000);
      const job = await ok('POST', `/quotes/${quote.id}/convert`);
      const draft = await ok('POST', `/jobs/${job.id}/invoice`, {});
      assert.deepEqual(
        [draft.status, draft.totalCents, draft.paidCents, draft.depositCents],
        ['DRAFT', 30000, 12000, 12000],
        'the linked deposit applies to the generated invoice',
      );
      assert.deepEqual(
        draft.depositApplications.map((row) => [row.depositId, row.amountCents, row.releasedAt]),
        [[deposit.id, 12000, null]],
      );
      assert.equal(draft.capabilities.canVoid, true);
      assert.equal(draft.capabilities.canApplyDeposit, true);
      const applied = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, entityId: draft.id, action: 'deposit.applied' },
      });
      assert.equal(applied.metadata.automatic, true);
      const issued = await ok('POST', `/invoices/${draft.id}/issue`, {});
      assert.deepEqual(
        [issued.status, issued.paidCents],
        ['PARTIALLY_PAID', 12000],
        'A draft carrying a deposit is partly paid when sent',
      );
      assert.equal((await billing(client)).outstandingCents, 18000);
      const voided = await ok('POST', `/invoices/${draft.id}/void`, { reason: 'CREATED_IN_ERROR' });
      assert.deepEqual([voided.status, voided.paidCents, voided.depositCents], ['VOID', 0, 0]);
      assert.deepEqual(
        voided.depositApplications.map((row) => row.releaseReason),
        ['INVOICE_VOIDED'],
      );
      assert.equal(
        await db.outboxEvent.count({
          where: {
            companyId: company.id,
            type: 'invoice.void_notice',
            payload: { path: ['invoiceId'], equals: draft.id },
          },
        }),
        1,
        'A sent, deposit-only paid invoice still notifies the client',
      );
      assert.equal((await billing(client)).creditCents, 12000, 'the deposit returns to the client account');
      const again = await ok('POST', `/jobs/${job.id}/invoice`, {});
      assert.deepEqual(
        [again.id !== draft.id, again.paidCents, again.depositCents],
        [true, 12000, 12000],
        'The released quote deposit applies to the replacement invoice',
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, entityId: draft.id, action: 'invoice.voided' },
      });
      assert.deepEqual(audit.metadata.releasedDeposits, [{ depositId: deposit.id, amountCents: 12000 }]);
    },
  );

  await t.test('staff apply and remove client credit; payments, void, bad debt and edits stay reconciled', async () => {
    const client = await newClient(),
      other = await newClient();
    const credit = await record(`/clients/${client.id}/deposits`, 6000, { method: 'CHECK', reference: 'Check 1001' });
    const foreignCredit = await record(`/clients/${other.id}/deposits`, 1000);
    const created = await ok('POST', '/invoices', {
      clientId: client.id,
      title: `Manual ${key()}`,
      lineItems: [line(10000)],
    });
    const sent = await ok('POST', `/invoices/${created.id}/issue`, {});
    const apply = (inv, depositId, amountCents, cookie, idempotencyKey = key()) =>
      api(
        'POST',
        `/invoices/${inv.id}/deposits`,
        { depositId, ...(amountCents ? { amountCents } : {}), idempotencyKey },
        cookie,
      );
    for (const [cookie, status] of [
      [fieldCookie, 403],
      [null, 401],
      [foreignCookie, 404],
    ])
      assert.equal((await apply(sent, credit.id, 1000, cookie)).status, status);
    assert.equal((await apply(sent, foreignCredit.id, 500)).status, 409, 'A deposit applies only to its own client');
    assert.equal((await apply(sent, credit.id, 6001)).status, 409, 'Never more than the deposit');
    const retry = key();
    const partly = await apply(sent, credit.id, 2500, officeCookie, retry);
    assert.equal(partly.status, 201);
    assert.deepEqual(
      [partly.data.status, partly.data.paidCents, partly.data.depositCents],
      ['PARTIALLY_PAID', 2500, 2500],
    );
    assert.equal(
      (await apply(sent, credit.id, 2500, adminCookie, retry)).data.paidCents,
      2500,
      'A retried application changes nothing',
    );
    assert.equal(
      (await api('POST', `/invoices/${sent.id}/payments`, { amountCents: 7501, method: 'CASH', idempotencyKey: key() }))
        .status,
      400,
      'Payments see the deposit-aware balance',
    );
    const paid = await ok('POST', `/invoices/${sent.id}/payments`, {
      amountCents: 7500,
      method: 'CASH',
      idempotencyKey: key(),
    });
    assert.deepEqual([paid.invoice.status, paid.invoice.paidCents], ['PAID', 10000]);
    assert.equal(
      (await api('POST', `/invoices/${sent.id}/void`, { reason: 'DUPLICATE' })).status,
      409,
      'A recorded payment still blocks void',
    );
    assert.equal((await apply(sent, credit.id, 100)).status, 409, 'A paid invoice takes no more credit');
    const applicationId = (await invoice(sent.id)).depositApplications[0].id;
    assert.equal(
      (await api('POST', `/deposits/${credit.id}/void`, { reason: 'DUPLICATE' })).status,
      409,
      'An applied deposit cannot be voided',
    );
    const removed = await ok('POST', `/invoices/${sent.id}/deposits/${applicationId}/remove`, undefined, officeCookie);
    assert.deepEqual(
      [removed.status, removed.paidCents, removed.depositCents],
      ['PARTIALLY_PAID', 7500, 0],
      'Removing a deposit reopens the balance',
    );
    assert.equal(
      (await ok('POST', `/invoices/${sent.id}/deposits/${applicationId}/remove`)).paidCents,
      7500,
      'Removing twice changes nothing',
    );
    const account = await billing(client);
    assert.deepEqual([account.creditCents, account.outstandingCents], [6000, 2500]);
    const full = await apply(sent, credit.id);
    assert.deepEqual(
      [full.data.status, full.data.paidCents],
      ['PAID', 10000],
      'Without an amount the balance is covered from the deposit',
    );
    assert.equal((await billing(client)).creditCents, 3500, 'The rest of the deposit stays credit');
    // A draft cannot fall below or move away from its applied deposits.
    const draft = await ok('POST', '/invoices', {
      clientId: client.id,
      title: `Draft ${key()}`,
      lineItems: [line(5000)],
    });
    const withDeposit = (await apply(draft, credit.id, 3000)).data;
    assert.deepEqual([withDeposit.status, withDeposit.paidCents], ['DRAFT', 3000]);
    assert.equal(
      (
        await api('PATCH', `/invoices/${draft.id}`, {
          clientId: client.id,
          title: draft.title,
          lineItems: [line(2999)],
        })
      ).status,
      409,
    );
    assert.equal(
      (await api('PATCH', `/invoices/${draft.id}`, { clientId: other.id, title: draft.title, lineItems: [line(5000)] }))
        .status,
      409,
    );
    assert.equal((await ok('POST', `/invoices/${draft.id}/mark-sent`, {})).status, 'PARTIALLY_PAID');
    const written = await ok('POST', `/invoices/${draft.id}/bad-debt`, {});
    assert.deepEqual(
      [written.status, written.badDebtCents],
      ['BAD_DEBT', 2000],
      'Only the balance after the deposit is written off',
    );
    const draftApplication = written.depositApplications.find((row) => !row.releasedAt).id;
    assert.equal(
      (await api('POST', `/invoices/${draft.id}/deposits/${draftApplication}/remove`)).status,
      409,
      'Bad-debt invoices keep their deposits',
    );
    // Void a deposit that is no longer applied anywhere.
    const spare = await record(`/clients/${client.id}/deposits`, 700, { method: 'OTHER' });
    const voidedDeposit = await ok('POST', `/deposits/${spare.id}/void`, { reason: 'RECORDED_IN_ERROR' });
    assert.deepEqual([voidedDeposit.voidReason, voidedDeposit.availableCents], ['RECORDED_IN_ERROR', 0]);
    assert.equal((await apply(sent, spare.id)).status, 409);
    assert.equal((await api('POST', `/deposits/${spare.id}/void`, { reason: 'OTHER' })).status, 400);
    // Reports count each deposit once as money received and show unapplied credit.
    const reports = await ok('GET', '/reports');
    const live = await db.deposit.findMany({
      where: { companyId: company.id, voidedAt: null },
      include: { applications: { where: { releasedAt: null } } },
    });
    assert.equal(
      reports.totals.depositsReceivedCents,
      live.reduce((sum, row) => sum + row.amountCents, 0),
      'Voided deposits are not received money',
    );
    assert.equal(
      reports.totals.clientCreditCents,
      live.reduce(
        (sum, row) => sum + row.amountCents - row.applications.reduce((applied, item) => applied + item.amountCents, 0),
        0,
      ),
    );
    assert.equal((await billing(client)).creditCents, 500, 'This client keeps the unapplied rest of its check');
    const payments = await db.payment.aggregate({ where: { companyId: company.id }, _sum: { amountCents: true } });
    assert.equal(reports.totals.receivedCents, (payments._sum.amountCents ?? 0) + reports.totals.depositsReceivedCents);
    // The database rejects a paid amount that does not match payments and applied deposits. Since migration027 the
    // status must also match the amount, so the tampered row is made status-consistent to reach the commit-time check.
    await assert.rejects(
      db.invoice.update({ where: { id: sent.id }, data: { paidCents: 9000 } }),
      /Invoice_status_amount_check/,
    );
    await assert.rejects(
      db.invoice.update({ where: { id: sent.id }, data: { paidCents: 9000, status: 'PARTIALLY_PAID' } }),
      /Invoice_paid_check|paid amounts do not equal/,
    );
  });

  await t.test('the portal shows the deposit applied to an invoice and the credit on account', async () => {
    const client = await newClient();
    const credit = await record(`/clients/${client.id}/deposits`, 4000);
    const created = await ok('POST', '/invoices', {
      clientId: client.id,
      title: `Portal ${key()}`,
      lineItems: [line(10000)],
    });
    await ok('POST', `/invoices/${created.id}/issue`, {});
    await ok('POST', `/invoices/${created.id}/deposits`, {
      depositId: credit.id,
      amountCents: 2500,
      idempotencyKey: key(),
    });
    const portal = await portalFor(client);
    const overview = (await portal('GET', '/portal')).data;
    const shown = overview.invoices.find((row) => row.id === created.id);
    assert.deepEqual([shown.depositCents, shown.paidCents, shown.balanceCents], [2500, 2500, 7500]);
    assert.equal(overview.creditCents, 1500);
    const pdf = await fetch(`${base}/invoices/${created.id}/pdf`, { headers: { Origin: origin, Cookie: adminCookie } });
    assert.equal(pdf.status, 200);
  });

  await t.test('a deposit is not recorded with a date in the future', async () => {
    const client = await newClient();
    const ahead = await api('POST', `/clients/${client.id}/deposits`, {
      amountCents: 100,
      method: 'CASH',
      receivedAt: new Date(Date.now() + 3 * 86400_000).toISOString(),
      idempotencyKey: key(),
    });
    assert.deepEqual([ahead.status, ahead.data.message], [400, 'The date received cannot be in the future']);
    assert.equal((await billing(client)).deposits.length, 0);
  });

  await t.test(
    'the account balance counts every open invoice and deposit of a client with a long history',
    async () => {
      const client = await newClient();
      const count = 505;
      await db.invoice.createMany({
        data: Array.from({ length: count }, (_, index) => ({
          companyId: company.id,
          clientId: client.id,
          number: 900_000 + index,
          title: 'Weekly visit',
          subtotalCents: 1000,
          taxCents: 0,
          totalCents: 1000,
        })),
      });
      await db.invoice.updateMany({
        where: { clientId: client.id },
        data: { status: 'ISSUED', issuedAt: new Date('2025-05-01T06:30:00Z') },
      });
      await db.deposit.createMany({
        data: Array.from({ length: count }, () => ({
          companyId: company.id,
          clientId: client.id,
          amountCents: 100,
          method: 'CASH',
          receivedAt: new Date('2025-05-02T06:30:00Z'),
          idempotencyKey: key(),
        })),
      });
      const account = await billing(client);
      assert.deepEqual(
        [account.outstandingCents, account.creditCents, account.balanceCents],
        [count * 1000, count * 100, count * 900],
      );
      assert.equal((await ok('GET', `/clients/${client.id}/statement`)).closingCents, account.balanceCents);
    },
  );
});
