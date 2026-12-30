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
const password = `Payment-terms-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie;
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
// Company-local (Asia/Kolkata) dates.
const localDay = (instant) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(instant));
const today = () => localDay(Date.now());
const shift = (day, count) => {
  const value = new Date(`${day}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
};
const monthEnd = (day, months = 0) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m + months, 0)).toISOString().slice(0, 10);
};
const draft = (clientId) =>
  ok('POST', '/invoices', {
    clientId,
    title: `Terms ${suffix}`,
    lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }],
  });

before(async () => {
  company = await db.company.create({
    data: { name: `Payment terms verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Payment terms isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('pt-admin', 'ADMIN'),
    user('pt-office', 'OFFICE'),
    user('pt-field', 'FIELD'),
    user('pt-outsider', 'ADMIN', foreign.id),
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
    if (server.exitCode !== null) throw new Error(`Payment terms API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Payment terms API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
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

test('payment terms', async (t) => {
  let net10;
  await t.test("built-in terms, residential and commercial defaults, and the company's own terms", async () => {
    const terms = await ok('GET', '/payment-terms', undefined, officeCookie);
    assert.deepEqual(
      [terms.residentialTermKey, terms.commercialTermKey, terms.terms.map((term) => term.name)],
      [
        'DUE_ON_RECEIPT',
        'NET_30',
        ['Due upon receipt', 'Net 7', 'Net 15', 'Net 30', 'Net 45', 'Net 60', 'End of the month', 'End of next month'],
      ],
    );
    net10 = await ok('POST', '/payment-terms', { name: ' Net 10 ', days: 10 });
    assert.deepEqual(
      [net10.name, net10.days, net10.builtIn, net10.key.startsWith('custom:')],
      ['Net 10', 10, false, true],
    );
    for (const name of ['net 10', 'NET 30'])
      assert.equal((await api('POST', '/payment-terms', { name, days: 3 })).status, 409, name);
    for (const body of [
      { name: '', days: 1 },
      { name: 'Long', days: 366 },
      { name: 'Half', days: 1.5 },
    ])
      assert.equal((await api('POST', '/payment-terms', body)).status, 400, JSON.stringify(body));
    const changed = await ok('PUT', '/payment-terms/defaults', {
      residentialTermKey: 'NET_7',
      commercialTermKey: net10.key,
    });
    assert.deepEqual(
      [changed.residentialTermKey, changed.commercialTermKey, changed.terms.at(-1).name],
      ['NET_7', net10.key, 'Net 10'],
    );
    assert.equal(
      (await api('PUT', '/payment-terms/defaults', { residentialTermKey: 'NET_90', commercialTermKey: 'NET_30' }))
        .status,
      400,
    );
    assert.equal(
      (
        await api('PUT', '/payment-terms/defaults', {
          residentialTermKey: 'custom:abcdefgh1234',
          commercialTermKey: 'NET_30',
        })
      ).status,
      400,
      'a term of no company',
    );
    for (const [method, path, body] of [
      ['PUT', '/payment-terms/defaults', { residentialTermKey: 'NET_7', commercialTermKey: 'NET_30' }],
      ['POST', '/payment-terms', { name: 'Office', days: 2 }],
      ['DELETE', `/payment-terms/${net10.key.slice(7)}`, {}],
    ])
      assert.equal((await api(method, path, body, officeCookie)).status, 403, `office ${method} ${path}`);
    assert.equal((await api('GET', '/payment-terms', undefined, fieldCookie)).status, 403);
    assert.equal((await api('GET', '/payment-terms', undefined, null)).status, 401);
    const foreign = await ok('GET', '/payment-terms', undefined, foreignCookie);
    assert.equal(foreign.terms.length, 8, 'another company sees only the built-in terms');
    assert.equal((await api('DELETE', `/payment-terms/${net10.key.slice(7)}`, {}, foreignCookie)).status, 404);
    assert.equal(
      (await api('DELETE', `/payment-terms/${net10.key.slice(7)}`, {})).status,
      409,
      'a default cannot be removed',
    );
    await ok('PUT', '/payment-terms/defaults', { residentialTermKey: 'DUE_ON_RECEIPT', commercialTermKey: 'NET_30' });
  });

  await t.test(
    "sending an invoice without a due date sets it from the client's term; a chosen due date stays",
    async () => {
      const residential = await ok('POST', '/clients', {
        firstName: 'Asha',
        lastName: `Rao ${suffix}`,
        email: `asha-${suffix}@example.invalid`,
      });
      const commercial = await ok('POST', '/clients', {
        companyName: `Alder Works ${suffix}`,
        companyNamePrimary: true,
        email: `alder-${suffix}@example.invalid`,
      });
      const monthly = await ok('POST', '/clients', {
        name: `Monthly ${suffix}`,
        email: `monthly-${suffix}@example.invalid`,
        paymentTermKey: 'END_OF_NEXT_MONTH',
      });
      const ownTerm = await ok('PATCH', `/clients/${residential.id}`, { paymentTermKey: net10.key });
      assert.equal(ownTerm.paymentTermKey, net10.key);
      assert.equal(
        (await api('PATCH', `/clients/${residential.id}`, { paymentTermKey: 'custom:abcdefgh1234' })).status,
        400,
        'a term of another company',
      );
      assert.equal((await api('PATCH', `/clients/${residential.id}`, { paymentTermKey: 'NET_14' })).status, 400);
      const sent = async (client, route = 'mark-sent') => {
        const invoice = await draft(client.id);
        await ok('POST', `/invoices/${invoice.id}/${route}`, {});
        return db.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
      };
      const own = await sent(residential, 'issue');
      assert.deepEqual(
        [localDay(own.dueAt), own.paymentTermName],
        [shift(localDay(own.issuedAt), 10), 'Net 10'],
        "the client's own term, on sending by email",
      );
      const company30 = await sent(commercial);
      assert.deepEqual(
        [localDay(company30.dueAt), company30.paymentTermName],
        [shift(localDay(company30.issuedAt), 30), 'Net 30'],
        'commercial default',
      );
      const nextMonth = await sent(monthly);
      assert.deepEqual(
        [localDay(nextMonth.dueAt), nextMonth.paymentTermName],
        [monthEnd(localDay(nextMonth.issuedAt), 1), 'End of next month'],
      );
      await ok('PATCH', `/clients/${residential.id}`, { paymentTermKey: null });
      const receipt = await sent(residential);
      assert.deepEqual(
        [localDay(receipt.dueAt), receipt.paymentTermName],
        [localDay(receipt.issuedAt), 'Due upon receipt'],
        'residential default after clearing the client term',
      );
      assert.equal(
        new Date(receipt.dueAt).toISOString().slice(11, 16),
        '06:30',
        'noon in Kolkata, as a chosen due date is stored',
      );
      const chosenLines = [{ name: 'Service', quantity: 1, unitPriceCents: 10000 }];
      const chosen = await ok('POST', '/invoices', {
        clientId: commercial.id,
        title: `Chosen ${suffix}`,
        dueAt: `${shift(today(), 3)}T06:30:00.000Z`,
        lineItems: chosenLines,
      });
      await ok('POST', `/invoices/${chosen.id}/mark-sent`, {});
      const kept = await db.invoice.findUniqueOrThrow({ where: { id: chosen.id } });
      assert.deepEqual(
        [localDay(kept.dueAt), kept.paymentTermName],
        [shift(today(), 3), null],
        'a due date chosen on the draft wins',
      );
      const { clientId, title } = chosen;
      const cleared = await ok('POST', '/invoices', { clientId, title, dueAt: chosen.dueAt, lineItems: chosenLines });
      const edit = (body) =>
        ok('PATCH', `/invoices/${cleared.id}`, { clientId, title, lineItems: chosenLines, ...body });
      assert.equal((await edit({})).dueAt, chosen.dueAt, 'an edit without a due date keeps it');
      assert.equal((await edit({ dueAt: null })).dueAt, null, 'null removes it');
      await ok('POST', `/invoices/${cleared.id}/mark-sent`, {});
      assert.equal(
        (await db.invoice.findUniqueOrThrow({ where: { id: cleared.id } })).paymentTermName,
        'Net 30',
        "after which the client's term applies again",
      );
      const audits = await db.auditLog.findMany({
        where: { companyId: company.id, action: { in: ['payment_term.created', 'payment_terms.defaults_updated'] } },
      });
      assert.equal(audits.length, 3);
    },
  );

  await t.test('an own term in use by a client cannot be removed; an unused one can', async () => {
    const holder = await ok('POST', '/clients', { name: `Holder ${suffix}`, paymentTermKey: net10.key });
    assert.equal((await api('DELETE', `/payment-terms/${net10.key.slice(7)}`, {})).status, 409);
    await ok('PATCH', `/clients/${holder.id}`, { paymentTermKey: null });
    assert.deepEqual(await ok('DELETE', `/payment-terms/${net10.key.slice(7)}`, {}), {
      id: net10.key.slice(7),
      removed: true,
    });
    assert.equal((await ok('GET', '/payment-terms')).terms.length, 8);
  });
});
