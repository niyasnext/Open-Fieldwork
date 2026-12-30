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
const password = `Invoices-report-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  clients = {},
  property,
  job,
  field,
  invoices = {},
  worker;
async function api(method, path, body, cookie = cookies.admin) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data, type: response.headers.get('content-type') };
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
const key = () => randomUUID();
const localDay = (offset) =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offset * 86_400_000));
const today = localDay(0);
const report = (query = '', cookie) => ok('GET', `/reports/invoices${query}`, undefined, cookie);
const numbers = (result) => result.rows.map((row) => row.number);
async function csv(query, cookie = cookies.admin) {
  const response = await fetch(`${base}/reports/invoices/csv${query}`, { headers: { Origin: origin, Cookie: cookie } });
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    disposition: response.headers.get('content-disposition'),
    text: await response.text(),
  };
}
/** CSV rows as arrays of cell strings (every cell is quoted). */
const parseCsv = (text) =>
  text
    .replace(/^﻿/, '')
    .trim()
    .split('\r\n')
    .map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((match) => match[1].replaceAll('""', '"')));

before(async () => {
  company = await db.company.create({
    data: { name: `Invoices report verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('ir-admin', 'ADMIN'),
    office: await user('ir-office', 'OFFICE'),
    noreports: await user('ir-noreports', 'OFFICE'),
    ana: await user('ir-ana', 'FIELD'),
    ben: await user('ir-ben', 'FIELD'),
    foreign: await user('ir-foreign', 'ADMIN', other.id),
  };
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
    if (server.exitCode !== null) throw new Error(`Invoices report API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Invoices report API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
  await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
  await ok('PUT', `/users/${users.noreports.id}/permissions`, {
    permissions: {
      clients: 'EDIT',
      requests: 'EDIT',
      quotes: 'EDIT',
      jobs: 'EDIT',
      invoices: 'EDIT',
      schedule: 'EDIT_ALL',
      timesheets: 'ALL',
      showPricing: true,
      payments: true,
      jobCosting: false,
      reports: false,
      clientCommunications: true,
      filesAndMedia: true,
    },
  });
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  worker = new CommunicationsService(db, {
    config: { enabled: true },
    deliver: async () => ({ destination: 'TEST_CAPTURE' }),
  });
  clients.a = await ok('POST', '/clients', {
    name: `Asha Rao ${suffix}`,
    email: `ir-asha-${suffix}@example.invalid`,
    billingAddress: 'PO Box 9\nPune 411002',
  });
  clients.b = await ok('POST', '/clients', { name: `=Bina ${suffix}`, email: `ir-bina-${suffix}@example.invalid` });
  property = await ok('POST', `/clients/${clients.a.id}/properties`, {
    name: 'Home',
    address: '12 Lake Road',
    city: 'Pune',
    postalCode: '411001',
  });
  field = await ok('POST', '/custom-fields', { target: 'INVOICE', name: `PO number ${suffix}`, valueType: 'TEXT' });
  // 1: a job's invoice, worked by Ana and Ben, emailed, then paid in two parts.
  job = await ok('POST', '/jobs', {
    clientId: clients.a.id,
    propertyId: property.id,
    title: `Hedges ${suffix}`,
    lineItems: [{ name: 'Hedge trim', quantity: 2, unitPriceCents: 4500 }],
  });
  await ok('POST', `/jobs/${job.id}/visits`, {
    startAt: '2026-10-01T04:30:00.000Z',
    endAt: '2026-10-01T05:30:00.000Z',
    assignedUserIds: [users.ben.id, users.ana.id],
  });
  invoices.paid = await ok('POST', `/jobs/${job.id}/invoice`, {});
  await ok('PUT', '/custom-fields/values', {
    entityType: 'INVOICE',
    entityId: invoices.paid.id,
    values: { [field.id]: 'PO-4471' },
  });
  await ok('POST', `/invoices/${invoices.paid.id}/issue`, {});
  const send = await db.outboxEvent.findFirstOrThrow({
    where: {
      companyId: company.id,
      type: 'invoice.send_requested',
      payload: { path: ['invoiceId'], equals: invoices.paid.id },
    },
  });
  assert.equal(await worker.runOnce(new Date(), send.id), true);
  assert.equal((await db.outboxEvent.findUniqueOrThrow({ where: { id: send.id } })).status, 'DELIVERED_LOCAL');
  await ok('POST', `/invoices/${invoices.paid.id}/payments`, {
    amountCents: 4000,
    method: 'CASH',
    idempotencyKey: key(),
  });
  await ok('POST', `/invoices/${invoices.paid.id}/payments`, {
    amountCents: invoices.paid.totalCents - 4000,
    method: 'CASH',
    idempotencyKey: key(),
  });
  // 2: 12.5% tax with a discount, marked as sent (no email), part paid and past due.
  invoices.late = await ok('POST', '/invoices', {
    clientId: clients.a.id,
    title: `Lawn care ${suffix}`,
    taxBps: 1250,
    discountCents: 1000,
    lineItems: [
      { name: 'Lawn care', quantity: 1, unitPriceCents: 20000 },
      { name: 'Disposal', quantity: 1.5, unitPriceCents: 1000, taxable: false },
    ],
  });
  await ok('POST', `/invoices/${invoices.late.id}/mark-sent`, {});
  await ok('POST', `/invoices/${invoices.late.id}/payments`, {
    amountCents: 5000,
    method: 'CASH',
    idempotencyKey: key(),
  });
  await db.invoice.update({ where: { id: invoices.late.id }, data: { dueAt: new Date(Date.now() - 10 * 86_400_000) } });
  // 3: another client's draft, created 40 days ago. 4: sent, then voided.
  invoices.draft = await ok('POST', '/invoices', {
    clientId: clients.b.id,
    title: `Gutters ${suffix}`,
    lineItems: [{ name: 'Gutter clean', quantity: 1, unitPriceCents: 3000 }],
  });
  await db.invoice.update({
    where: { id: invoices.draft.id },
    data: { createdAt: new Date(Date.now() - 40 * 86_400_000) },
  });
  invoices.void = await ok('POST', '/invoices', {
    clientId: clients.a.id,
    title: `Mistake ${suffix}`,
    lineItems: [{ name: 'Pruning', quantity: 1, unitPriceCents: 7000 }],
  });
  await ok('POST', `/invoices/${invoices.void.id}/mark-sent`, {});
  await ok('POST', `/invoices/${invoices.void.id}/void`, { reason: 'CREATED_IN_ERROR' });
  for (const name of Object.keys(invoices)) invoices[name] = await ok('GET', `/invoices/${invoices[name].id}`);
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

// Docs: docs/features/reports/invoices.md.
test('financial, work and lead source reports', async (t) => {
  await t.test(
    'every invoice with its client, addresses, dates, team, jobs, status, lines, amounts and custom fields',
    async () => {
      const result = await report();
      assert.deepEqual(
        numbers(result),
        [invoices.void.number, invoices.draft.number, invoices.late.number, invoices.paid.number],
        'newest first',
      );
      assert.deepEqual(
        [result.dateField, result.from, result.to, result.currency, result.timeZone],
        ['CREATED', null, null, 'INR', 'Asia/Kolkata'],
      );
      assert.deepEqual(result.columns.at(-1), { key: `custom:${field.id}`, label: `PO number ${suffix}` });
      const paid = result.rows.find((row) => row.id === invoices.paid.id);
      assert.deepEqual(
        { ...paid, custom: undefined, id: undefined, clientId: undefined },
        {
          id: undefined,
          clientId: undefined,
          number: invoices.paid.number,
          status: 'PAID',
          statusLabel: 'Paid',
          statusGroup: 'PAID',
          clientName: `Asha Rao ${suffix}`,
          clientEmail: `ir-asha-${suffix}@example.invalid`,
          sentTo: [`ir-asha-${suffix}@example.invalid`],
          billingAddress: 'PO Box 9\nPune 411002',
          serviceStreet: '12 Lake Road',
          serviceCity: 'Pune',
          servicePostalCode: '411001',
          subject: invoices.paid.title,
          createdDate: today,
          issuedDate: today,
          dueDate: paid.dueDate,
          paidDate: today,
          daysToPaid: 0,
          visitsAssignedTo: ['ir-ana', 'ir-ben'],
          jobNumbers: [job.number],
          lineItems: 'Hedge trim (2, 90.00)',
          totalCents: invoices.paid.totalCents,
          paidCents: invoices.paid.totalCents,
          balanceCents: 0,
          taxBps: invoices.paid.taxBps,
          taxName: invoices.paid.taxName ?? null,
          depositCents: 0,
          discountCents: 0,
          taxCents: invoices.paid.taxCents,
          custom: undefined,
        },
      );
      assert.deepEqual(paid.custom, { [field.id]: 'PO-4471' });
      const late = result.rows.find((row) => row.id === invoices.late.id),
        draft = result.rows.find((row) => row.id === invoices.draft.id),
        voided = result.rows.find((row) => row.id === invoices.void.id);
      assert.deepEqual(
        [
          late.statusLabel,
          late.sentTo,
          late.balanceCents,
          late.taxBps,
          late.discountCents,
          late.lineItems,
          late.paidDate,
          late.daysToPaid,
          late.jobNumbers,
          late.visitsAssignedTo,
        ],
        [
          'Past due',
          [],
          invoices.late.totalCents - 5000,
          1250,
          1000,
          'Lawn care (1, 200.00); Disposal (1.5, 15.00)',
          null,
          null,
          [],
          [],
        ],
      );
      assert.deepEqual(
        [draft.statusLabel, draft.issuedDate, draft.createdDate, draft.clientName, draft.custom],
        ['Draft', null, localDay(-40), `=Bina ${suffix}`, { [field.id]: null }],
      );
      assert.deepEqual([voided.statusLabel, voided.balanceCents, voided.serviceStreet], ['Void', 0, null]);
      const all = Object.values(invoices);
      assert.deepEqual(result.summary, {
        count: 4,
        totalCents: all.reduce((sum, invoice) => sum + invoice.totalCents, 0),
        collectedCents: invoices.paid.totalCents + 5000,
        balanceCents: invoices.late.totalCents - 5000 + invoices.draft.totalCents,
        taxCents: all.reduce((sum, invoice) => sum + invoice.taxCents, 0),
      });
    },
  );

  await t.test('filters by client and by a created, issued, due or paid date range', async () => {
    const range = (field, from, to) => report(`?dateField=${field}&from=${from}&to=${to}`);
    assert.deepEqual(
      numbers(await range('CREATED', today, today)),
      [invoices.void.number, invoices.late.number, invoices.paid.number],
      'the back-dated draft is outside',
    );
    assert.deepEqual(numbers(await range('CREATED', localDay(-41), localDay(-39))), [invoices.draft.number]);
    assert.deepEqual(
      numbers(await range('ISSUED', today, today)),
      [invoices.void.number, invoices.late.number, invoices.paid.number],
      'drafts have no issued date',
    );
    assert.deepEqual(numbers(await range('DUE', localDay(-11), localDay(-9))), [invoices.late.number]);
    assert.deepEqual(numbers(await range('PAID', today, today)), [invoices.paid.number]);
    assert.deepEqual(numbers(await range('PAID', localDay(-30), localDay(-1))), []);
    assert.deepEqual(numbers(await report('?dateField=PAID')), [invoices.paid.number], 'all time');
    assert.deepEqual(numbers(await report(`?clientId=${clients.b.id}`)), [invoices.draft.number]);
    assert.deepEqual(numbers(await report(`?clientId=${clients.a.id}&dateField=ISSUED&from=${today}&to=${today}`)), [
      invoices.void.number,
      invoices.late.number,
      invoices.paid.number,
    ]);
    const statuses = await Promise.all(
      [`?from=${today}`, `?from=${today}&to=${localDay(-1)}`, '?dateField=SENT', '?extra=1', `?clientId=${key()}`].map(
        async (query) => (await api('GET', `/reports/invoices${query}`)).status,
      ),
    );
    assert.deepEqual(statuses, [400, 400, 400, 400, 404]);
    assert.deepEqual((await report('', cookies.foreign)).rows, [], 'another company sees only its own invoices');
    assert.equal(
      (await api('GET', `/reports/invoices?clientId=${clients.a.id}`, undefined, cookies.foreign)).status,
      404,
    );
  });

  // The total dollar value of invoices issued and payments collected, by week, each payment
  // matched to its invoice's issued date.
  await t.test(
    'the weekly chart: value issued and payments collected by issued week, without drafts or void',
    async () => {
      const weekStartsOn = (await db.timeSettings.findUnique({ where: { companyId: company.id } }))?.weekStartsOn ?? 1;
      const weekOf = (day) => {
        const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
        const date = new Date(`${day}T00:00:00Z`);
        date.setUTCDate(date.getUTCDate() - ((weekday - weekStartsOn + 7) % 7));
        return date.toISOString().slice(0, 10);
      };
      const thisWeek = {
        start: weekOf(today),
        count: 2,
        issuedCents: invoices.paid.totalCents + invoices.late.totalCents,
        collectedCents: invoices.paid.totalCents + 5000,
      };
      const ranged = await report(`?dateField=ISSUED&from=${localDay(-20)}&to=${today}`);
      assert.equal(ranged.weekly.weekStartsOn, weekStartsOn);
      assert.equal(ranged.weekly.weeks[0].start, weekOf(localDay(-20)), 'an issued-date range sets the first week');
      assert.deepEqual(ranged.weekly.weeks.at(-1), thisWeek, 'the void invoice and the draft are not charted');
      assert.ok(
        ranged.weekly.weeks.slice(0, -1).every((week) => week.count === 0 && week.issuedCents === 0),
        'earlier weeks are empty',
      );
      assert.equal(
        ranged.weekly.weeks.length,
        (Date.parse(thisWeek.start) - Date.parse(weekOf(localDay(-20)))) / (7 * 86_400_000) + 1,
      );
      const typed = await report('?status=PAID');
      assert.deepEqual(
        typed.rows.map((row) => row.number),
        [invoices.paid.number],
      );
      assert.deepEqual(
        typed.weekly.weeks,
        [thisWeek],
        'like the type counts, the chart ignores the type filter; without a range it spans the issued weeks',
      );
      assert.deepEqual(
        (await report(`?clientId=${clients.b.id}`)).weekly,
        { weekStartsOn, weeks: [], omittedWeeks: 0 },
        'a client with only a draft has nothing to chart',
      );
    },
  );

  await t.test('the CSV has every column or the chosen ones; reports need the Reports permission', async () => {
    const full = await csv('');
    assert.deepEqual(
      [full.status, full.type, full.disposition],
      [200, 'text/csv; charset=utf-8', 'attachment; filename="invoices-report.csv"'],
    );
    const rows = parseCsv(full.text);
    assert.deepEqual(rows[0], ['Invoices report', 'Created date: All time', 'Asia/Kolkata', 'INR']);
    assert.deepEqual(rows[1].slice(0, 4), ['Invoice #', 'Client name', 'Client email', 'Sent to']);
    assert.equal(rows[1].at(-1), `PO number ${suffix}`);
    assert.equal(rows.length, 6);
    const paidRow = rows.find((row) => row[0] === String(invoices.paid.number)),
      header = rows[1];
    const cell = (name) => paidRow[header.indexOf(name)];
    assert.deepEqual(
      [
        'Status',
        'Total',
        'Balance',
        'Visits assigned to',
        'Job #s',
        'Days to paid',
        'Line items',
        `PO number ${suffix}`,
      ].map(cell),
      [
        'Paid',
        (invoices.paid.totalCents / 100).toFixed(2),
        '0.00',
        'ir-ana, ir-ben',
        `#${job.number}`,
        '0',
        'Hedge trim (2, 90.00)',
        'PO-4471',
      ],
    );
    assert.equal(
      rows.find((row) => row[0] === String(invoices.draft.number))[1],
      `'=Bina ${suffix}`,
      'formulas are neutralised',
    );
    const chosen = parseCsv((await csv(`?columns=clientName,total&dateField=PAID`)).text);
    assert.deepEqual(chosen.slice(1), [
      ['Invoice #', 'Client name', 'Total'],
      [String(invoices.paid.number), `Asha Rao ${suffix}`, (invoices.paid.totalCents / 100).toFixed(2)],
    ]);
    assert.equal((await csv('?columns=clientName,secret')).status, 400);
    const statuses = await Promise.all(
      [
        [cookies.office, 200],
        [cookies.noreports, 403],
        [cookies.ana, 403],
      ].map(async ([cookie]) => (await api('GET', '/reports/invoices', undefined, cookie)).status),
    );
    assert.deepEqual(statuses, [200, 403, 403]);
    assert.deepEqual(
      [(await csv('', cookies.noreports)).status, (await api('GET', '/reports/invoices', undefined, null)).status],
      [403, 401],
    );
  });

  // "Invoice and Payment Reports": clicking an invoice type in the overview filters the report; Bad debt is the Bad debt report.
  await t.test('the overview counts each invoice type and a type filters the rows and the CSV', async () => {
    invoices.badDebt = await ok('POST', '/invoices', {
      clientId: clients.b.id,
      title: `Unpaid ${suffix}`,
      lineItems: [{ name: 'Leaf removal', quantity: 1, unitPriceCents: 6000 }],
    });
    await ok('POST', `/invoices/${invoices.badDebt.id}/mark-sent`, {});
    invoices.badDebt = await ok('POST', `/invoices/${invoices.badDebt.id}/bad-debt`, {});
    const result = await report();
    const counts = Object.fromEntries(
      Object.entries(result.statusCounts).map(([group, value]) => [group, value.count]),
    );
    assert.deepEqual(counts, { DRAFT: 1, AWAITING_PAYMENT: 0, PAST_DUE: 1, PAID: 1, BAD_DEBT: 1, VOID: 1 });
    assert.equal(result.statusCounts.BAD_DEBT.totalCents, invoices.badDebt.totalCents);
    const badDebt = await report('?status=BAD_DEBT');
    assert.deepEqual(
      [numbers(badDebt), badDebt.rows[0].statusLabel, badDebt.rows[0].balanceCents, badDebt.summary.count],
      [[invoices.badDebt.number], 'Bad debt', 0, 1],
    );
    assert.deepEqual(badDebt.statusCounts, result.statusCounts, 'the overview keeps every type while one is chosen');
    assert.deepEqual(numbers(await report('?status=PAST_DUE')), [invoices.late.number]);
    assert.deepEqual(numbers(await report('?status=AWAITING_PAYMENT')), []);
    const rows = parseCsv((await csv('?status=PAID&columns=status')).text);
    assert.deepEqual(rows, [
      ['Invoices report', 'Created date: All time', 'Status: Paid', 'Asia/Kolkata', 'INR'],
      ['Invoice #', 'Status'],
      [String(invoices.paid.number), 'Paid'],
    ]);
    assert.equal((await api('GET', '/reports/invoices?status=OVERDUE')).status, 400);
  });

  // Docs: docs/features/reports/client-balance.md.
  await t.test(
    'the client balance summary: owing and credit clients, matching each billing card over all time',
    async () => {
      await ok('POST', `/clients/${clients.b.id}/deposits`, {
        amountCents: 2500,
        method: 'CASH',
        idempotencyKey: key(),
      });
      clients.c = await ok('POST', '/clients', {
        name: `Chitra ${suffix}`,
        phone: '020 5550 0101',
        email: `ir-chitra-${suffix}@example.invalid`,
      });
      const summary = await ok('GET', '/reports/client-balances');
      const ours = summary.rows.filter((row) => [clients.a.id, clients.b.id, clients.c.id].includes(row.clientId));
      assert.deepEqual(
        ours.map((row) => [row.name, row.invoicedCents, row.writtenOffCents, row.paidCents, row.balanceCents]),
        [
          [
            `Asha Rao ${suffix}`,
            invoices.paid.totalCents + invoices.late.totalCents,
            0,
            invoices.paid.totalCents + 5000,
            invoices.late.totalCents - 5000,
          ],
          [`=Bina ${suffix}`, invoices.badDebt.totalCents, invoices.badDebt.totalCents, 2500, -2500],
        ],
        'Chitra has no activity; drafts and voided invoices are not owed',
      );
      for (const row of ours)
        assert.equal(
          row.balanceCents,
          (await ok('GET', `/clients/${row.clientId}/billing`)).balanceCents,
          `${row.name}: the billing card's balance`,
        );
      assert.deepEqual(summary.overview, {
        owing: { count: 1, totalCents: invoices.late.totalCents - 5000 },
        credit: { count: 1, totalCents: 2500 },
      });
      assert.deepEqual(
        (await ok('GET', '/reports/client-balances?show=OWING')).rows.map((row) => row.clientId),
        [clients.a.id],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/client-balances?show=CREDIT')).rows.map((row) => row.clientId),
        [clients.b.id],
      );
      assert.deepEqual(
        (await ok('GET', `/reports/client-balances?from=${today}&to=${today}`)).rows.map((row) => row.balanceCents),
        ours.map((row) => row.balanceCents),
        'everything happened today',
      );
      assert.deepEqual((await ok('GET', `/reports/client-balances?from=${localDay(-30)}&to=${localDay(-1)}`)).rows, []);
      const response = await fetch(`${base}/reports/client-balances/csv?show=CREDIT`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [response.status, response.headers.get('content-disposition')],
        [200, 'attachment; filename="client-balance-summary.csv"'],
      );
      assert.deepEqual(parseCsv(await response.text()), [
        ['Client balance summary', 'All time', 'Asia/Kolkata', 'INR'],
        ['Client', 'Balance', 'Paid to date', 'Invoiced', 'Initial balance', 'Written off', 'Phone', 'Email'],
        [
          `'=Bina ${suffix}`,
          '-25.00',
          '25.00',
          (invoices.badDebt.totalCents / 100).toFixed(2),
          '0.00',
          (invoices.badDebt.totalCents / 100).toFixed(2),
          '',
          `ir-bina-${suffix}@example.invalid`,
        ],
      ]);
      const statuses = await Promise.all(
        [[cookies.noreports], [cookies.ana], [null]].map(
          async ([cookie]) => (await api('GET', '/reports/client-balances', undefined, cookie)).status,
        ),
      );
      assert.deepEqual(statuses, [403, 403, 401]);
      assert.deepEqual(
        await Promise.all(
          [`?from=${today}`, '?show=DEBT', `?from=${today}&to=${localDay(-1)}`].map(
            async (query) => (await api('GET', `/reports/client-balances${query}`)).status,
          ),
        ),
        [400, 400, 400],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/client-balances', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own clients',
      );
    },
  );

  // Docs: docs/features/reports/products.md.
  await t.test(
    'products and services: uses on sent quotes, scheduled jobs and sent invoices, grouped by name',
    async () => {
      await ok('POST', '/products', { name: 'Hedge Trim', type: 'SERVICE', unitPriceCents: 4500 });
      const sent = await ok('POST', '/quotes', {
        clientId: clients.a.id,
        title: `Quote ${suffix}`,
        lineItems: [
          { name: 'Hedge trim', quantity: 1, unitPriceCents: 4500 },
          { name: '  hedge   TRIM ', quantity: 1, unitPriceCents: 1000 },
          { name: 'Sealant', quantity: 1, unitPriceCents: 3000, optional: true, selected: false },
          { name: 'Mulch', quantity: 2, unitPriceCents: 1250 },
        ],
      });
      await ok('POST', `/quotes/${sent.id}/transition`, { action: 'send' });
      await ok('POST', '/quotes', {
        clientId: clients.a.id,
        title: `Draft quote ${suffix}`,
        lineItems: [{ name: 'Hedge trim', quantity: 9, unitPriceCents: 4500 }],
      });
      // A progress invoice bills a share of each item: 30% of the deck.
      const deck = await ok('POST', '/jobs', {
        clientId: clients.a.id,
        title: `Deck ${suffix}`,
        lineItems: [{ name: 'Deck', quantity: 1, unitPriceCents: 10000 }],
      });
      const deckSchedule = await ok('PUT', `/jobs/${deck.id}/payment-schedule`, {
        kind: 'PERCENT',
        installments: [
          { description: 'Deposit', value: 3000 },
          { description: 'Final', value: 7000 },
        ],
      });
      const deckInvoice = await ok(
        'POST',
        `/jobs/${deck.id}/payment-schedule/${deckSchedule.installments[0].id}/invoice`,
        {},
      );
      await ok('POST', `/invoices/${deckInvoice.id}/mark-sent`, {});
      const result = await ok('GET', '/reports/products-services');
      const rows = result.rows.map((row) => [
        row.name,
        row.inCatalog,
        row.type,
        row.quotedCount,
        row.quotedCents,
        row.jobCount,
        row.jobCents,
        row.invoicedCount,
        row.invoicedCents,
      ]);
      assert.deepEqual(
        rows,
        [
          ['Lawn care', false, null, 0, 0, 0, 0, 1, 20000],
          ['Hedge trim', true, 'SERVICE', 2, 5500, 1, 9000, 1, 9000],
          ['Leaf removal', false, null, 0, 0, 0, 0, 1, 6000],
          ['Deck', false, null, 0, 0, 0, 0, 1, 3000],
          ['Disposal', false, null, 0, 0, 0, 0, 1, 1500],
          ['Mulch', false, null, 1, 2500, 0, 0, 0, 0],
        ],
        'drafts, voided invoices and an optional item the client left out are not uses; a progress invoice counts its share',
      );
      assert.deepEqual(result.totals, {
        quotedCount: 3,
        quotedCents: 8000,
        jobCount: 1,
        jobCents: 9000,
        invoicedCount: 5,
        invoicedCents: 39500,
      });
      const visitDay = await ok('GET', '/reports/products-services?from=2026-10-01&to=2026-10-01');
      assert.deepEqual(
        visitDay.rows.map((row) => [row.name, row.jobCount, row.quotedCount, row.invoicedCount]),
        [['Hedge trim', 1, 0, 0]],
        'a job counts on the day of its first visit',
      );
      assert.deepEqual((await ok('GET', `/reports/products-services?from=${today}&to=${today}`)).totals, {
        ...result.totals,
        jobCount: 0,
        jobCents: 0,
      });
      const file = await fetch(`${base}/reports/products-services/csv`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="products-and-services.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(lines.slice(0, 3), [
        ['Products and services report', 'All time', 'Asia/Kolkata', 'INR'],
        [
          'Item',
          'Type',
          'In catalog',
          'Quoted',
          'Quoted amount',
          'Jobs',
          'Scheduled amount',
          'Invoiced',
          'Invoiced amount',
        ],
        ['Lawn care', '', 'No', '0', '0.00', '0', '0.00', '1', '200.00'],
      ]);
      assert.deepEqual(lines.at(-1), ['Total', '', '', '3', '80.00', '1', '90.00', '5', '395.00']);
      // Chosen columns: the report names its columns; the CSV takes the chosen ones in the order asked.
      assert.deepEqual(
        result.columns.map((column) => column.key),
        ['type', 'inCatalog', 'quotedCount', 'quotedCents', 'jobCount', 'jobCents', 'invoicedCount', 'invoicedCents'],
      );
      const picked = parseCsv(
        await (
          await fetch(`${base}/reports/products-services/csv?columns=invoicedCents,quotedCount`, {
            headers: { Origin: origin, Cookie: cookies.office },
          })
        ).text(),
      );
      assert.deepEqual(
        [picked[1], picked.at(-1)],
        [
          ['Item', 'Invoiced amount', 'Quoted'],
          ['Total', '395.00', '3'],
        ],
      );
      assert.equal((await api('GET', '/reports/products-services/csv?columns=type,margin')).status, 400);
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/products-services', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        await Promise.all(
          [`?from=${today}`, `?from=${today}&to=${localDay(-1)}`, '?clientId=x'].map(
            async (query) => (await api('GET', `/reports/products-services${query}`)).status,
          ),
        ),
        [400, 400, 400],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/products-services', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own items',
      );
    },
  );

  // Docs: docs/features/reports/lead-sources.md.
  await t.test(
    'lead sources: leads created in the range, with requests, quotes, jobs, invoices and first-invoice value',
    async () => {
      const referral = await ok('POST', '/lead-sources', { name: `Referral ${suffix}` }),
        website = await ok('POST', '/lead-sources', { name: `Website ${suffix}` });
      const dev = await ok('POST', '/clients', { name: `Dev ${suffix}`, leadSourceId: referral.id });
      await ok('POST', '/requests', { clientId: dev.id, title: `Patio ${suffix}` });
      await ok('POST', '/quotes', {
        clientId: dev.id,
        title: `Patio quote ${suffix}`,
        lineItems: [{ name: 'Patio', quantity: 1, unitPriceCents: 50000 }],
      });
      await db.client.update({ where: { id: dev.id }, data: { createdAt: new Date(Date.now() - 40 * 86_400_000) } });
      const esha = await ok('POST', '/clients', { name: `Esha ${suffix}`, leadSourceId: website.id });
      await ok('POST', '/jobs', {
        clientId: esha.id,
        title: `Lawn ${suffix}`,
        lineItems: [{ name: 'Lawn care', quantity: 1, unitPriceCents: 3000 }],
      });
      const first = await ok('POST', '/invoices', {
        clientId: esha.id,
        title: `First ${suffix}`,
        lineItems: [{ name: 'Lawn care', quantity: 1, unitPriceCents: 3000 }],
      });
      await ok('POST', `/invoices/${first.id}/mark-sent`, {});
      const second = await ok('POST', '/invoices', {
        clientId: esha.id,
        title: `Second ${suffix}`,
        lineItems: [{ name: 'Lawn care', quantity: 1, unitPriceCents: 9000 }],
      });
      await ok('POST', `/invoices/${second.id}/mark-sent`, {});
      await ok('POST', '/clients', { name: `Farah ${suffix}`, leadSourceId: referral.id });
      const summary = await ok('GET', '/reports/lead-sources');
      const rows = summary.rows.map((row) => [
        row.name,
        row.leads,
        row.withRequest,
        row.withQuote,
        row.withJob,
        row.withInvoice,
        row.invoiceValueCents,
      ]);
      assert.deepEqual(
        rows,
        [
          [`Website ${suffix}`, 1, 0, 0, 1, 1, first.totalCents],
          [`Referral ${suffix}`, 2, 1, 1, 0, 0, 0],
          ['No lead source', 3, 0, 1, 1, 2, invoices.paid.totalCents + invoices.badDebt.totalCents],
        ],
        'only the first sent invoice counts; drafts and voided invoices are not invoices of the lead',
      );
      assert.deepEqual(summary.totals, {
        leads: 6,
        withRequest: 1,
        withQuote: 2,
        withJob: 2,
        withInvoice: 3,
        invoiceValueCents: first.totalCents + invoices.paid.totalCents + invoices.badDebt.totalCents,
      });
      const recent = await ok('GET', `/reports/lead-sources?from=${today}&to=${today}`);
      assert.deepEqual(
        recent.rows.find((row) => row.leadSourceId === referral.id),
        {
          leadSourceId: referral.id,
          name: `Referral ${suffix}`,
          active: true,
          leads: 1,
          withRequest: 0,
          withQuote: 0,
          withJob: 0,
          withInvoice: 0,
          invoiceValueCents: 0,
        },
        'leads are filtered by when they were created',
      );
      const file = await fetch(`${base}/reports/lead-sources/csv`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="lead-source-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(lines.slice(0, 3), [
        ['Lead source report', 'Leads created: all time', 'Asia/Kolkata', 'INR'],
        [
          'Lead source',
          'Leads',
          'Leads with request',
          'Leads with quote',
          'Leads with job',
          'Leads with invoice',
          'Invoice value',
        ],
        [`Website ${suffix}`, '1', '0', '0', '1', '1', (first.totalCents / 100).toFixed(2)],
      ]);
      assert.equal(lines.at(-1)[0], 'Total');
      // The CSV has all or the selected columns.
      assert.equal(recent.columns.length, 6);
      const picked = parseCsv(
        await (
          await fetch(`${base}/reports/lead-sources/csv?columns=withInvoice,leads`, {
            headers: { Origin: origin, Cookie: cookies.office },
          })
        ).text(),
      );
      assert.deepEqual(
        [picked[1], picked[2]],
        [
          ['Lead source', 'Leads with invoice', 'Leads'],
          [`Website ${suffix}`, '1', '1'],
        ],
      );
      assert.equal((await api('GET', '/reports/lead-sources/csv?columns=leads,cost')).status, 400);
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/lead-sources', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        await Promise.all(
          [`?from=${today}`, '?leadSourceId=x'].map(
            async (query) => (await api('GET', `/reports/lead-sources${query}`)).status,
          ),
        ),
        [400, 400],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/lead-sources', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own leads',
      );
    },
  );

  // Projected Income Report and its Aged Receivables view: docs/features/reports/receivables.md.
  await t.test('projected income by when invoices are due, and aged receivables by how late they are', async () => {
    const noon = (days) => new Date(`${localDay(days)}T06:30:00.000Z`);
    const open = {};
    for (const [name, due] of [
      ['today', 0],
      ['soon', 10],
      ['later', 45],
      ['far', 90],
      ['undated', null],
      ['forty', -40],
      ['hundred', -100],
    ]) {
      const invoice = await ok('POST', '/invoices', {
        clientId: clients.c.id,
        title: `Due ${name} ${suffix}`,
        lineItems: [{ name: 'Service', quantity: 1, unitPriceCents: 1000 }],
      });
      await ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
      await db.invoice.update({ where: { id: invoice.id }, data: { dueAt: due === null ? null : noon(due) } });
      open[name] = invoice;
    }
    const projected = await ok('GET', '/reports/projected-income');
    const mine = Object.fromEntries(
      Object.entries(open).map(([name, invoice]) => [name, projected.rows.find((row) => row.id === invoice.id)]),
    );
    assert.deepEqual(
      Object.values(mine).map((row) => [row.bucket, row.daysUntilDue, row.balanceCents]),
      [
        ['WITHIN_7_DAYS', 0, 1000],
        ['IN_7_TO_30_DAYS', 10, 1000],
        ['IN_31_TO_60_DAYS', 45, 1000],
        ['LATER', 90, 1000],
        ['NO_DUE_DATE', null, 1000],
        ['LATE', -40, 1000],
        ['LATE', -100, 1000],
      ],
    );
    assert.deepEqual(projected.rows.find((row) => row.id === invoices.late.id).bucket, 'LATE');
    assert.ok(
      !projected.rows.some((row) =>
        [invoices.paid.id, invoices.draft.id, invoices.void.id, invoices.badDebt.id].includes(row.id),
      ),
      'only invoices awaiting payment',
    );
    const order = projected.rows.map((row) => row.daysUntilDue ?? Infinity);
    assert.deepEqual(
      order,
      [...order].sort((a, b) => a - b),
      'late first; no due date last',
    );
    for (const category of projected.categories)
      assert.deepEqual(
        [category.count, category.balanceCents],
        [
          projected.rows.filter((row) => row.bucket === category.bucket).length,
          projected.rows
            .filter((row) => row.bucket === category.bucket)
            .reduce((sum, row) => sum + row.balanceCents, 0),
        ],
        category.bucket,
      );
    const late = await ok('GET', '/reports/projected-income?bucket=LATE');
    assert.deepEqual(
      [late.bucket, late.rows.every((row) => row.bucket === 'LATE'), late.categories],
      ['LATE', true, projected.categories],
    );
    const aged = await ok('GET', '/reports/aged-receivables');
    assert.deepEqual(
      aged.rows
        .filter((row) => [open.hundred.id, open.forty.id, invoices.late.id].includes(row.id))
        .map((row) => [row.id, row.bucket, row.daysLate]),
      [
        [open.hundred.id, 'OVERDUE_OVER_90', 100],
        [open.forty.id, 'OVERDUE_31_TO_60', 40],
        [invoices.late.id, 'OVERDUE_1_TO_30', 10],
      ],
      'the latest first',
    );
    assert.ok(
      aged.rows.every((row) => row.daysLate > 0),
      'only late invoices',
    );
    const { totals, invoiceAging } = await ok('GET', '/reports');
    const agedCents = aged.rows.reduce((sum, row) => sum + row.balanceCents, 0);
    assert.deepEqual(
      [totals.overdueCents, invoiceAging.currentCents],
      [agedCents, totals.outstandingCents - agedCents],
      'the business report counts the same invoices as overdue; one due today is current',
    );
    assert.deepEqual(
      (await ok('GET', '/reports/aged-receivables?bucket=OVERDUE_OVER_90')).rows
        .map((row) => row.id)
        .includes(open.hundred.id),
      true,
    );
    const file = await fetch(`${base}/reports/receivables/csv?view=AGED&bucket=OVERDUE_31_TO_60`, {
      headers: { Origin: origin, Cookie: cookies.office },
    });
    const lines = parseCsv(await file.text());
    assert.deepEqual(lines.slice(0, 2), [
      ['Aged receivables', `As of ${today}`, '31–60 days late', 'Asia/Kolkata', 'INR'],
      [
        'Invoice #',
        'Client',
        'Email',
        'Phone',
        'Subject',
        'Issued date',
        'Due date',
        'Days late',
        'Category',
        'Total',
        'Balance',
      ],
    ]);
    assert.ok(
      lines.some((line) => line[0] === String(open.forty.number) && line[7] === '40' && line[8] === '31–60 days late'),
    );
    assert.equal(lines.at(-1)[0], 'Total');
    // The report names its columns and the CSV takes the chosen ones in the order asked.
    assert.deepEqual(
      [
        projected.columns.length,
        projected.columns.find((column) => column.key === 'days').label,
        aged.columns.find((column) => column.key === 'days').label,
      ],
      [10, 'Days until due', 'Days late'],
    );
    const chosen = parseCsv(
      await (
        await fetch(`${base}/reports/receivables/csv?view=AGED&bucket=OVERDUE_31_TO_60&columns=balance,client,days`, {
          headers: { Origin: origin, Cookie: cookies.office },
        })
      ).text(),
    );
    assert.deepEqual(
      chosen[1],
      ['Invoice #', 'Balance', 'Client', 'Days late'],
      'Invoice # first, then the chosen columns as asked',
    );
    const forty = chosen.find((line) => line[0] === String(open.forty.number));
    assert.deepEqual([forty[1], forty[3]], ['10.00', '40']);
    assert.deepEqual([chosen.at(-1)[0], chosen.at(-1)[1] !== ''], ['Total', true], 'the total sits under Balance');
    const noBalance = parseCsv(
      await (
        await fetch(`${base}/reports/receivables/csv?view=PROJECTED&columns=client`, {
          headers: { Origin: origin, Cookie: cookies.office },
        })
      ).text(),
    );
    assert.deepEqual(
      [noBalance[1], noBalance.at(-1)],
      [
        ['Invoice #', 'Client'],
        ['Total', ''],
      ],
    );
    assert.equal(
      (await api('GET', '/reports/receivables/csv?view=AGED&columns=client,secret')).status,
      400,
      'unknown columns are refused',
    );
    assert.deepEqual(
      await Promise.all(
        [
          '/reports/projected-income?bucket=OVERDUE_1_TO_30',
          '/reports/aged-receivables?bucket=LATE',
          '/reports/receivables/csv?view=AGED&bucket=LATE',
          '/reports/receivables/csv?view=SOON',
        ].map(async (path) => (await api('GET', path)).status),
      ),
      [400, 400, 400, 400],
    );
    assert.deepEqual(
      await Promise.all(
        [cookies.noreports, cookies.ana, null].map(
          async (cookie) => (await api('GET', '/reports/aged-receivables', undefined, cookie)).status,
        ),
      ),
      [403, 403, 401],
    );
    assert.deepEqual(
      (await ok('GET', '/reports/projected-income', undefined, cookies.foreign)).rows,
      [],
      'another company sees only its own invoices',
    );
  });

  // Docs: docs/features/reports/quotes.md.
  await t.test(
    'quotes: client, salesperson, first send and sender, dates, deposits and status; overview, conversion, filters and CSV',
    async () => {
      const patio = await ok('POST', '/quotes', {
        clientId: clients.c.id,
        title: `Patio quote ${suffix}`,
        salespersonId: users.office.id,
        deposit: { kind: 'PERCENT', value: 2500 },
        lineItems: [{ name: 'Patio', quantity: 1, unitPriceCents: 40000 }],
      });
      await ok('POST', `/quotes/${patio.id}/transition`, { action: 'send' }, cookies.office);
      await ok('POST', `/quotes/${patio.id}/transition`, { action: 'approve' });
      await ok('POST', `/quotes/${patio.id}/deposits`, { amountCents: 5000, method: 'CASH', idempotencyKey: key() });
      const patioJob = await ok('POST', `/quotes/${patio.id}/convert`, {});
      const fence = await ok('POST', '/quotes', {
        clientId: clients.b.id,
        title: `Fence quote ${suffix}`,
        lineItems: [{ name: 'Fence', quantity: 1, unitPriceCents: 9000 }],
      });
      await ok('POST', `/quotes/${fence.id}/transition`, { action: 'send' });
      await ok('POST', `/quotes/${fence.id}/transition`, { action: 'request_changes' });
      const shed = await ok('POST', '/quotes', {
        clientId: clients.b.id,
        title: `Shed quote ${suffix}`,
        lineItems: [{ name: 'Shed', quantity: 1, unitPriceCents: 7000 }],
      });
      await ok('POST', `/quotes/${shed.id}/transition`, { action: 'send' }, cookies.office);
      await ok('POST', `/quotes/${shed.id}/transition`, { action: 'archive' });
      const report = await ok('GET', '/reports/quotes');
      const row = (id) => report.rows.find((item) => item.id === id);
      const converted = row(patio.id);
      assert.deepEqual(
        [
          converted.status,
          converted.statusLabel,
          converted.clientName,
          converted.salesperson,
          converted.sentBy,
          converted.sentTo,
          converted.draftedDate,
          converted.sentDate,
          converted.approvedDate,
          converted.convertedDate,
          converted.archivedDate,
          converted.jobNumbers,
          converted.requiredDepositCents,
          converted.collectedDepositCents,
          converted.lineItems,
        ],
        [
          'CONVERTED',
          'Converted',
          `Chitra ${suffix}`,
          'ir-office',
          'ir-office',
          [`ir-chitra-${suffix}@example.invalid`],
          today,
          today,
          today,
          today,
          null,
          [patioJob.number],
          patio.depositCents,
          5000,
          'Patio (1, 400.00)',
        ],
      );
      assert.deepEqual(
        [row(fence.id).statusLabel, row(fence.id).changesRequestedDate, row(fence.id).sentBy],
        ['Changes requested', today, 'ir-admin'],
      );
      assert.deepEqual(
        [row(shed.id).statusLabel, row(shed.id).archivedDate, row(shed.id).sentBy, row(shed.id).salesperson],
        ['Archived', today, 'ir-office', null],
      );
      const counts = Object.values(report.statusCounts).reduce((sum, value) => sum + value.count, 0);
      assert.equal(counts, report.rows.length, 'every quote has one status');
      assert.deepEqual(
        [
          report.statusCounts.CONVERTED.count,
          report.statusCounts.CHANGES_REQUESTED.count,
          report.statusCounts.ARCHIVED.count,
        ],
        [1, 1, 1],
      );
      const sent = report.rows.filter((item) => item.sentDate);
      const { monthly, ...figures } = report.conversion;
      assert.deepEqual(figures, {
        sentCount: sent.length,
        sentCents: sent.reduce((sum, item) => sum + item.totalCents, 0),
        convertedCount: 1,
        convertedCents: converted.totalCents,
        ratePercent: Math.round((1 / sent.length) * 1000) / 10,
      });
      // All
      // time charts the months with activity, here only this month, holding the same figures.
      assert.deepEqual(monthly, { omittedMonths: 0, months: [{ month: today.slice(0, 7), ...figures }] });
      const ids = async (query) => (await ok('GET', `/reports/quotes${query}`)).rows.map((item) => item.id);
      assert.deepEqual(await ids('?status=ARCHIVED'), [shed.id]);
      assert.deepEqual(await ids(`?salespersonId=${users.office.id}`), [patio.id]);
      assert.deepEqual(await ids('?dateField=CONVERTED'), [patio.id]);
      assert.deepEqual(await ids(`?dateField=APPROVED&from=${today}&to=${today}`), [patio.id]);
      assert.deepEqual(await ids(`?dateField=CONVERTED&from=${localDay(-30)}&to=${localDay(-1)}`), []);
      assert.deepEqual((await ids(`?clientId=${clients.b.id}`)).sort(), [fence.id, shed.id].sort());
      const ranged = await ok('GET', `/reports/quotes?from=${localDay(-30)}&to=${localDay(-1)}`);
      assert.deepEqual(
        [ranged.rows, ranged.conversion.sentCount, ranged.conversion.convertedCount, ranged.conversion.ratePercent],
        [[], 0, 0, null],
      );
      // A range sets the months shown, each empty here.
      const rangeMonths = [];
      for (
        let month = localDay(-30).slice(0, 7);
        month <= localDay(-1).slice(0, 7);
        month = month.endsWith('-12')
          ? `${Number(month.slice(0, 4)) + 1}-01`
          : `${month.slice(0, 5)}${String(Number(month.slice(5)) + 1).padStart(2, '0')}`
      )
        rangeMonths.push(month);
      assert.deepEqual(
        ranged.conversion.monthly.months.map((row) => [row.month, row.sentCount, row.convertedCount, row.ratePercent]),
        rangeMonths.map((month) => [month, 0, 0, null]),
      );
      const file = await fetch(
        `${base}/reports/quotes/csv?status=CONVERTED&columns=status,sentBy,convertedDate,collectedDeposit`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="quotes-report.csv"'],
      );
      assert.deepEqual(parseCsv(await file.text()), [
        ['Quotes report', 'Drafted within: All time', 'Status: Converted', 'Asia/Kolkata', 'INR'],
        ['Quote #', 'Status', 'Sent by user', 'Converted date', 'Collected deposit'],
        [String(patio.number), 'Converted', 'ir-office', today, '50.00'],
      ]);
      assert.deepEqual(
        await Promise.all(
          ['?status=LOST', '?dateField=SENT', `?from=${today}`].map(
            async (query) => (await api('GET', `/reports/quotes${query}`)).status,
          ),
        ),
        [400, 400, 400],
      );
      assert.deepEqual(
        await Promise.all(
          [`?salespersonId=${key()}`, `?clientId=${key()}`].map(
            async (query) => (await api('GET', `/reports/quotes${query}`)).status,
          ),
        ),
        [404, 404],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/quotes/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/quotes', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/quotes', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own quotes',
      );
    },
  );

  // Docs: docs/features/reports/requests.md.
  await t.test(
    'requests: client, address, assessment, team, quote and job numbers, status and answers; overview, filters and CSV',
    async () => {
      const survey = await ok('POST', '/requests', {
        clientId: clients.a.id,
        propertyId: property.id,
        title: `Survey ${suffix}`,
      });
      await ok('POST', `/requests/${survey.id}/assessment`, {
        startAt: '2040-03-05T04:30:00.000Z',
        endAt: '2040-03-05T05:30:00.000Z',
        assignedUserIds: [users.ben.id, users.ana.id],
      });
      // Answers as a request form stores them, with the consent choice (the form flows have their own suites).
      await db.serviceRequest.update({
        where: { id: survey.id },
        data: {
          answers: [
            {
              questionId: 'q1',
              section: 'About',
              label: 'How did you hear about us?',
              type: 'DROPDOWN',
              value: 'Friend',
            },
            { questionId: 'q2', section: 'About', label: 'Pets on site', type: 'CHECKBOX', value: false },
          ],
          consentGiven: true,
        },
      });
      const later = await ok('POST', '/requests', { clientId: clients.b.id, title: `Later ${suffix}` });
      await ok('POST', `/requests/${later.id}/assessment`, { schedule: 'UNSCHEDULED' });
      const toQuote = await ok('POST', '/requests', { clientId: clients.c.id, title: `Quote me ${suffix}` });
      await ok('POST', `/requests/${toQuote.id}/convert`, { target: 'quote' });
      const toJob = await ok('POST', '/requests', { clientId: clients.c.id, title: `Job me ${suffix}` });
      await ok('POST', `/requests/${toJob.id}/convert`, { target: 'job' });
      const old = await ok('POST', '/requests', { clientId: clients.b.id, title: `Old ${suffix}` });
      await ok('PATCH', `/requests/${old.id}`, { action: 'archive' });
      const links = await db.serviceRequest.findMany({
        where: { id: { in: [toQuote.id, toJob.id] } },
        select: { id: true, convertedQuoteId: true, convertedJobId: true },
      });
      const quoteNumber = (
        await db.quote.findUniqueOrThrow({
          where: { id: links.find((link) => link.id === toQuote.id).convertedQuoteId },
        })
      ).number;
      const jobNumber = (
        await db.job.findUniqueOrThrow({ where: { id: links.find((link) => link.id === toJob.id).convertedJobId } })
      ).number;
      const report = await ok('GET', '/reports/requests');
      const row = (id) => report.rows.find((item) => item.id === id);
      assert.deepEqual(
        [
          row(survey.id).clientName,
          row(survey.id).serviceStreet,
          row(survey.id).assessment,
          row(survey.id).assignedTo,
          row(survey.id).statusLabel,
          row(survey.id).requestedOn,
          row(survey.id).answers,
        ],
        [
          `Asha Rao ${suffix}`,
          '12 Lake Road',
          '2040-03-05',
          ['ir-ana', 'ir-ben'],
          'Assessment scheduled',
          today,
          { 'How did you hear about us?': 'Friend', 'Pets on site': 'No' },
        ],
      );
      assert.deepEqual(
        [
          row(later.id).assessment,
          row(toQuote.id).quoteNumbers,
          row(toQuote.id).statusLabel,
          row(toJob.id).jobNumbers,
          row(toJob.id).statusLabel,
          row(old.id).statusLabel,
          row(old.id).assessment,
        ],
        ['Unscheduled', [quoteNumber], 'Converted', [jobNumber], 'Converted', 'Archived', 'No assessment'],
      );
      assert.deepEqual(
        report.columns
          .filter((column) => column.key.startsWith('question:'))
          .map((column) => column.label)
          .sort(),
        ['How did you hear about us?', 'Pets on site'],
      );
      assert.equal(
        Object.values(report.statusCounts).reduce((sum, count) => sum + count, 0),
        report.rows.length,
      );
      const forB = await ok('GET', `/reports/requests?clientId=${clients.b.id}`);
      assert.deepEqual(
        [forB.rows.map((item) => item.id).sort(), forB.statusCounts],
        [[later.id, old.id].sort(), report.statusCounts],
        'the client filter leaves the overview as it is',
      );
      const ids = async (query) => (await ok('GET', `/reports/requests${query}`)).rows.map((item) => item.id).sort();
      assert.deepEqual(await ids('?status=CONVERTED'), [toQuote.id, toJob.id].sort());
      assert.deepEqual(await ids('?dateField=ASSESSMENT'), [survey.id], 'an unscheduled assessment is in no range');
      assert.deepEqual(await ids('?dateField=ASSESSMENT&from=2040-03-05&to=2040-03-05'), [survey.id]);
      assert.deepEqual(await ids(`?from=${localDay(-30)}&to=${localDay(-1)}`), []);
      const file = await fetch(
        `${base}/reports/requests/csv?clientId=${clients.a.id}&columns=title,assessment,assignedTo,${encodeURIComponent('question:Pets on site')}`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="requests-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(lines.slice(0, 2), [
        ['Requests report', 'Created within: All time', 'Asia/Kolkata'],
        ['Requested on', 'Request title', 'Assessment date', 'Assigned to', 'Pets on site'],
      ]);
      assert.ok(
        lines.some(
          (line) =>
            line[1] === `Survey ${suffix}` &&
            line[2] === '2040-03-05' &&
            line[3] === 'ir-ana, ir-ben' &&
            line[4] === 'No',
        ),
      );
      assert.deepEqual(
        await Promise.all(
          ['?status=LOST', '?dateField=REQUESTED', `?from=${today}`].map(
            async (query) => (await api('GET', `/reports/requests${query}`)).status,
          ),
        ),
        [400, 400, 400],
      );
      assert.equal((await api('GET', `/reports/requests?clientId=${key()}`)).status, 404);
      assert.equal(
        (
          await fetch(`${base}/reports/requests/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/requests', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/requests', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own requests',
      );
    },
  );

  // Docs: docs/features/reports/visits.md.
  await t.test(
    'visits: dates, team, completion, values, durations, tracked time and job fields; totals, filters and CSV',
    async () => {
      const gate = await ok('POST', '/custom-fields', {
        target: 'JOB',
        name: `Gate code ${suffix}`,
        valueType: 'TEXT',
      });
      const lawn = await ok('POST', '/jobs', {
        clientId: clients.c.id,
        title: `Lawn plan ${suffix}`,
        lineItems: [{ name: 'Mowing', quantity: 3, unitPriceCents: 1000 }],
      });
      await ok('PUT', '/custom-fields/values', {
        entityType: 'JOB',
        entityId: lawn.id,
        values: { [gate.id]: 'Gate 7' },
      });
      const first = await ok('POST', `/jobs/${lawn.id}/visits`, {
        startAt: '2043-02-01T04:30:00.000Z',
        endAt: '2043-02-01T06:00:00.000Z',
        assignedUserIds: [users.ana.id],
      });
      const second = await ok('POST', `/jobs/${lawn.id}/visits`, {
        startAt: '2043-02-08T04:30:00.000Z',
        endAt: '2043-02-08T06:00:00.000Z',
      });
      const third = await ok('POST', `/jobs/${lawn.id}/visits`, {
        date: '2043-02-15',
        assignedUserIds: [users.ben.id],
      });
      const unscheduled = await ok('POST', `/jobs/${lawn.id}/visits`, { schedule: 'UNSCHEDULED' });
      const dropped = await ok('POST', `/jobs/${lawn.id}/visits`, {
        startAt: '2043-02-22T04:30:00.000Z',
        endAt: '2043-02-22T06:00:00.000Z',
      });
      await ok('PATCH', `/visits/${dropped.id}`, { status: 'CANCELLED' });
      await ok('PATCH', `/visits/${first.id}`, { status: 'COMPLETED' });
      const category = (await ok('GET', '/time-categories')).find((item) => item.code === 'VISIT');
      await ok('POST', '/time-entries', {
        categoryId: category.id,
        visitId: first.id,
        startedAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
        endedAt: new Date(Date.now() - 2 * 3600_000 + 3900_000).toISOString(),
      });
      const weekly = await ok('POST', '/jobs', {
        clientId: clients.b.id,
        title: `Weekly sweep ${suffix}`,
        lineItems: [{ name: 'Sweep', quantity: 1, unitPriceCents: 2500 }],
      });
      const series = await ok('POST', `/jobs/${weekly.id}/recurrence`, {
        startAt: '2043-03-01T04:30:00Z',
        endAt: '2043-03-01T05:30:00Z',
        frequency: 'WEEKLY',
        occurrences: 2,
        assignedUserIds: [],
      });
      await ok('PATCH', `/jobs/${weekly.id}/billing`, { basis: 'PER_VISIT' });
      const lawnTotal = (await ok('GET', `/jobs/${lawn.id}`)).totalCents;
      const range = '?from=2043-01-01&to=2043-12-31';
      const report = await ok('GET', `/reports/visits${range}`);
      assert.deepEqual(
        report.rows.map((row) => row.id),
        [first.id, second.id, third.id, ...series.visits.map((visit) => visit.id)],
        'in start order, without the cancelled visit',
      );
      const row = (id) => report.rows.find((item) => item.id === id);
      const shares = [first, second, third].map((visit) => row(visit.id).oneOffCents);
      assert.equal(
        shares.reduce((sum, cents) => sum + cents, 0),
        lawnTotal,
        "a one-off job's value is split over its scheduled visits",
      );
      assert.deepEqual(
        [
          row(first.id).date,
          row(first.id).title,
          row(first.id).completed,
          row(first.id).assignedTo,
          row(first.id).scheduledHours,
          row(first.id).trackedSeconds,
          row(first.id).jobType,
          row(first.id).custom[gate.id],
          row(first.id).lineItems,
          row(first.id).visitBasedCents,
        ],
        [
          '2043-02-01',
          `Lawn plan ${suffix}`,
          true,
          ['ir-ana'],
          1.5,
          3900,
          'One-off',
          'Gate 7',
          'Mowing (3, 30.00)',
          null,
        ],
      );
      assert.deepEqual(
        [row(second.id).assignedTo, row(third.id).anytime, row(third.id).scheduledHours, row(third.id).assignedTo],
        [[], true, null, ['ir-ben']],
      );
      const sweep = row(series.visits[0].id);
      assert.deepEqual(
        [sweep.jobType, sweep.oneOffCents, sweep.visitBasedCents, sweep.scheduledHours, sweep.clientName],
        ['Recurring', null, 2500, 1, `=Bina ${suffix}`],
      );
      assert.deepEqual(report.totals, {
        oneOffCents: lawnTotal,
        recurringCents: 5000,
        totalCents: lawnTotal + 5000,
        visits: 5,
      });
      const ids = async (query) => (await ok('GET', `/reports/visits${range}${query}`)).rows.map((item) => item.id);
      assert.deepEqual(await ids('&completed=YES'), [first.id]);
      assert.deepEqual(await ids('&completed=NO'), [second.id, third.id, ...series.visits.map((visit) => visit.id)]);
      assert.deepEqual(await ids('&assignedTo=UNASSIGNED'), [second.id, ...series.visits.map((visit) => visit.id)]);
      assert.deepEqual(await ids(`&assignedTo=${users.ana.id}`), [first.id]);
      const mowing = await ok('GET', `/reports/visits${range}&item=${encodeURIComponent('  mowing ')}`);
      assert.deepEqual(
        [mowing.rows.map((item) => item.id), mowing.totals],
        [
          [first.id, second.id, third.id],
          { oneOffCents: lawnTotal, recurringCents: 0, totalCents: lawnTotal, visits: 3 },
        ],
        'the line item filter changes the totals',
      );
      const forC = await ok('GET', `/reports/visits${range}&clientId=${clients.c.id}`);
      assert.deepEqual(
        [forC.rows.map((item) => item.id), forC.totals],
        [[first.id, second.id, third.id], report.totals],
        'the client filter leaves the totals as they are',
      );
      const waiting = await ok('GET', '/reports/visits?dateMode=UNSCHEDULED');
      assert.deepEqual(
        [
          waiting.rows.find((item) => item.id === unscheduled.id)?.date,
          waiting.rows.find((item) => item.id === unscheduled.id)?.oneOffCents,
          waiting.rows.every((item) => item.date === null),
        ],
        [null, null, true],
      );
      const file = await fetch(
        `${base}/reports/visits/csv${range}&clientId=${clients.c.id}&columns=date,completed,assignedTo,oneOffValue,timeTracked,custom:${gate.id}`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="visits-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(lines.slice(0, 3), [
        ['Visits report', 'Start within 2043-01-01 to 2043-12-31', 'Asia/Kolkata', 'INR'],
        ['Job #', 'Date', 'Visit completed', 'Assigned to', 'One-off job', 'Time tracked', `Gate code ${suffix}`],
        [String(lawn.number), '2043-02-01', 'Yes', 'ir-ana', (shares[0] / 100).toFixed(2), '1:05', 'Gate 7'],
      ]);
      assert.equal(lines[4][1], '2043-02-15 (anytime)');
      assert.deepEqual(lines.at(-1), [
        'Totals',
        `One-off jobs ${(lawnTotal / 100).toFixed(2)}`,
        'Recurring jobs 50.00',
        `Total ${((lawnTotal + 5000) / 100).toFixed(2)}`,
      ]);
      assert.deepEqual(
        await Promise.all(
          [
            '?dateMode=UNSCHEDULED&from=2043-01-01&to=2043-01-02',
            '?completed=MAYBE',
            '?dateMode=LATER',
            '?from=2043-01-01',
          ].map(async (query) => (await api('GET', `/reports/visits${query}`)).status),
        ),
        [400, 400, 400, 400],
      );
      assert.deepEqual(
        await Promise.all(
          [`?assignedTo=${key()}`, `?clientId=${key()}`].map(
            async (query) => (await api('GET', `/reports/visits${query}`)).status,
          ),
        ),
        [404, 404],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/visits/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/visits', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/visits', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own visits',
      );
    },
  );

  // One-Off Jobs Report and Recurring Jobs Report: docs/features/reports/one-off-jobs.md and recurring-jobs.md.
  await t.test(
    'jobs: one-off jobs by visits, start, creation and closing with Job costing columns; recurring jobs by billing, activity and start; filters and CSV',
    async () => {
      const flyer = await ok('POST', '/lead-sources', { name: `Flyer ${suffix}` });
      const dee = await ok('POST', '/clients', {
        name: `Deepa ${suffix}`,
        email: `ir-deepa-${suffix}@example.invalid`,
        phone: '020 5550 0199',
        billingAddress: '7 Hill Street',
        leadSourceId: flyer.id,
      });
      const home = await ok('POST', `/clients/${dee.id}/properties`, {
        name: 'Home',
        address: '7 Hill Street',
        city: 'Pune',
        postalCode: '411007',
      });
      const crew = await ok('POST', '/custom-fields', {
        target: 'JOB',
        name: `Crew note ${suffix}`,
        valueType: 'TEXT',
      });
      // A one-off job from a discounted quote: a cancelled early visit, two scheduled visits, payable time, an expense and an invoice.
      const deckQuote = await ok('POST', '/quotes', {
        clientId: dee.id,
        propertyId: home.id,
        title: `Deck ${suffix}`,
        discountCents: 1000,
        lineItems: [{ name: 'Deck boards', quantity: 2, unitPriceCents: 10000, unitCostCents: 4000 }],
      });
      await ok('POST', `/quotes/${deckQuote.id}/transition`, { action: 'send' });
      await ok('POST', `/quotes/${deckQuote.id}/transition`, { action: 'approve' });
      const deck = await ok('POST', `/quotes/${deckQuote.id}/convert`, {});
      await ok('PUT', '/custom-fields/values', {
        entityType: 'JOB',
        entityId: deck.id,
        values: { [crew.id]: 'Bring the saw' },
      });
      const early = await ok('POST', `/jobs/${deck.id}/visits`, {
        startAt: '2044-02-01T04:30:00.000Z',
        endAt: '2044-02-01T06:00:00.000Z',
        assignedUserIds: [users.office.id],
      });
      await ok('PATCH', `/visits/${early.id}`, { status: 'CANCELLED' });
      const build = await ok('POST', `/jobs/${deck.id}/visits`, {
        startAt: '2044-03-05T04:30:00.000Z',
        endAt: '2044-03-05T08:30:00.000Z',
        assignedUserIds: [users.ben.id],
      });
      await ok('POST', `/jobs/${deck.id}/visits`, {
        startAt: '2044-03-12T04:30:00.000Z',
        endAt: '2044-03-12T06:30:00.000Z',
        assignedUserIds: [users.ana.id],
      });
      await ok('PATCH', `/users/${users.admin.id}`, { hourlyCostCents: 3600 });
      const category = (await ok('GET', '/time-categories')).find((item) => item.code === 'VISIT');
      await ok('POST', '/time-entries', {
        categoryId: category.id,
        visitId: build.id,
        startedAt: new Date(Date.now() - 30 * 3600_000).toISOString(),
        endedAt: new Date(Date.now() - 30 * 3600_000 + 5400_000).toISOString(),
      });
      await ok('POST', '/expenses', {
        name: `Saw blades ${suffix}`,
        amountCents: 2500,
        expenseDate: '2026-10-01',
        idempotencyKey: key(),
        jobId: deck.id,
      });
      const deckInvoice = await ok('POST', `/jobs/${deck.id}/invoice`, {});
      // A one-off job booked online, done and closed today; and one waiting to be scheduled.
      const gutter = await ok('POST', '/jobs', {
        clientId: dee.id,
        title: `Gutters ${suffix}`,
        lineItems: [{ name: 'Gutter clean', quantity: 1, unitPriceCents: 6000 }],
      });
      await ok('POST', `/jobs/${gutter.id}/visits`, {
        startAt: '2026-01-10T04:30:00.000Z',
        endAt: '2026-01-10T05:30:00.000Z',
      });
      await db.job.update({ where: { id: gutter.id }, data: { bookedAt: new Date() } });
      await ok('POST', `/jobs/${gutter.id}/complete`, { dueVisits: 'COMPLETE' });
      const shed = await ok('POST', '/jobs', {
        clientId: dee.id,
        title: `Shed ${suffix}`,
        lineItems: [{ name: 'Shed repair', quantity: 1, unitPriceCents: 3000 }],
      });
      await ok('POST', `/jobs/${shed.id}/visits`, { schedule: 'UNSCHEDULED' });
      // A weekly per-visit job, and a monthly fixed-price job closed after its first visit (its later visit is cancelled).
      const sweep = await ok('POST', '/jobs', {
        clientId: dee.id,
        propertyId: home.id,
        title: `Sweep ${suffix}`,
        lineItems: [{ name: 'Sweep', quantity: 1, unitPriceCents: 2500 }],
      });
      const sweeps = await ok('POST', `/jobs/${sweep.id}/recurrence`, {
        startAt: '2044-04-01T04:30:00Z',
        endAt: '2044-04-01T05:30:00Z',
        frequency: 'WEEKLY',
        occurrences: 3,
        assignedUserIds: [users.ana.id],
      });
      await ok('PATCH', `/jobs/${sweep.id}/billing`, { basis: 'PER_VISIT' });
      await ok('PATCH', `/visits/${sweeps.visits[0].id}`, { status: 'COMPLETED' });
      const pool = await ok('POST', '/jobs', {
        clientId: dee.id,
        title: `Pool care ${suffix}`,
        lineItems: [{ name: 'Pool care', quantity: 1, unitPriceCents: 8000 }],
      });
      const pools = await ok('POST', `/jobs/${pool.id}/recurrence`, {
        startAt: '2044-06-01T04:30:00Z',
        endAt: '2044-06-01T05:30:00Z',
        frequency: 'MONTHLY',
        occurrences: 2,
        assignedUserIds: [],
      });
      await ok('PATCH', `/jobs/${pool.id}/billing`, { basis: 'FIXED_PERIOD' });
      await ok('PATCH', `/visits/${pools.visits[0].id}`, { status: 'COMPLETED' });
      await ok('POST', `/jobs/${pool.id}/complete`, { laterVisits: 'CANCEL' });

      // One-off jobs: scheduled visits within a range; the cancelled visit neither lists the job nor starts it.
      const mine = `&clientId=${dee.id}`,
        ids = (result) => result.rows.map((row) => row.id);
      const oneOff = (query) => ok('GET', `/reports/one-off-jobs${query}`);
      const visits = await oneOff(`?dateField=SCHEDULED_VISITS&from=2044-01-01&to=2044-12-31${mine}`);
      assert.deepEqual(ids(visits), [deck.id], 'recurring jobs and jobs without visits in the range are left out');
      const row = visits.rows[0],
        costing = await ok('GET', `/jobs/${deck.id}/costing`);
      assert.deepEqual(
        [
          row.jobNumber,
          row.title,
          row.clientName,
          row.clientEmail,
          row.clientPhone,
          row.billingAddress,
          row.serviceStreet,
          row.serviceCity,
          row.servicePostalCode,
          row.leadSource,
          row.createdDate,
          row.closedDate,
          row.scheduleStartDate,
          row.visitsAssignedTo,
          row.totalRevenueCents,
          row.lineItems,
          row.invoiceNumbers,
          row.quoteNumber,
          row.quoteDiscountCents,
          row.onlineBooking,
          row.custom[crew.id],
        ],
        [
          deck.number,
          `Deck ${suffix}`,
          `Deepa ${suffix}`,
          `ir-deepa-${suffix}@example.invalid`,
          '020 5550 0199',
          '7 Hill Street',
          '7 Hill Street',
          'Pune',
          '411007',
          `Flyer ${suffix}`,
          today,
          null,
          '2044-03-05',
          ['ir-ana', 'ir-ben'],
          20000,
          'Deck boards (2, 200.00)',
          [deckInvoice.number],
          deckQuote.number,
          1000,
          false,
          'Bring the saw',
        ],
      );
      assert.deepEqual(row.costing, {
        expensesCents: 2500,
        trackedSeconds: 5400,
        laborCents: 5400,
        lineItemCostCents: 8000,
        totalCostCents: 15900,
        profitCents: 3100,
        revenueCents: 19000,
        profitPercent: 16.3,
      });
      assert.deepEqual(
        [
          costing.expenseCents,
          costing.laborCostCents,
          costing.lineItemCostCents,
          costing.totalCostCents,
          costing.profitCents,
          costing.revenueCents,
        ],
        [2500, 5400, 8000, 15900, 3100, 19000],
        "the job page's profit bar agrees",
      );
      assert.deepEqual(
        [visits.costing, visits.summary],
        [true, { jobs: 1, revenueCents: 20000, costCents: 15900, profitCents: 3100 }],
      );
      assert.ok(
        ['profit', 'profitPercent', 'timeTracked', `custom:${crew.id}`].every((key) =>
          visits.columns.some((column) => column.key === key),
        ),
      );
      assert.deepEqual(
        ids(await oneOff(`?dateField=SCHEDULED_VISITS&from=2044-02-01&to=2044-02-28${mine}`)),
        [],
        'a cancelled visit is not scheduled',
      );
      assert.deepEqual(ids(await oneOff(`?dateField=SCHEDULED_START&from=2044-03-01&to=2044-03-31${mine}`)), [deck.id]);
      assert.deepEqual(
        ids(await oneOff(`?dateField=SCHEDULED_START&from=2044-03-10&to=2044-03-31${mine}`)),
        [],
        'only the first visit starts the job',
      );
      const created = await oneOff(`?dateField=CREATED&from=${today}&to=${today}${mine}`);
      assert.deepEqual(
        [ids(created), created.summary.jobs, created.summary.revenueCents],
        [[shed.id, gutter.id, deck.id], 3, 29000],
        'newest first',
      );
      assert.ok(
        ids(await oneOff(`?dateField=CREATED&from=${today}&to=${today}`)).length > 3,
        'without the client filter, other clients appear',
      );
      const closed = await oneOff(`?dateField=CLOSED&from=${today}&to=${today}${mine}`);
      assert.deepEqual(ids(closed), [gutter.id]);
      assert.deepEqual(
        [
          closed.rows[0].closedDate,
          closed.rows[0].scheduleStartDate,
          closed.rows[0].onlineBooking,
          closed.rows[0].quoteNumber,
          closed.rows[0].quoteDiscountCents,
          closed.rows[0].costing.profitPercent,
        ],
        [today, '2026-01-10', true, null, null, 100],
      );
      assert.deepEqual(ids(await oneOff(`?dateField=UNSCHEDULED${mine}`)), [shed.id]);
      const file = await fetch(
        `${base}/reports/one-off-jobs/csv?dateField=CLOSED&from=${today}&to=${today}${mine}&columns=title,closedDate,onlineBooking,quoteNumber,totalRevenue,profitPercent`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="one-off-jobs-report.csv"'],
      );
      assert.deepEqual(parseCsv(await file.text()), [
        ['One-off jobs report', `Closed within: ${today} to ${today}`, 'Asia/Kolkata', 'INR'],
        ['Job #', 'Title', 'Closed date', 'Online booking', 'Quote #', 'Total revenue', 'Profit %'],
        [String(gutter.number), `Gutters ${suffix}`, today, 'Yes', '', '60.00', '100'],
      ]);
      // Without Job costing, no cost or profit at all.
      const nocost = await db.user.create({
        data: {
          name: 'ir-nocost',
          role: 'OFFICE',
          companyId: company.id,
          passwordHash: await hashPassword(password),
          email: `ir-nocost-${suffix}@example.invalid`,
        },
      });
      await ok('PUT', `/users/${nocost.id}/permissions`, {
        permissions: {
          clients: 'EDIT',
          requests: 'EDIT',
          quotes: 'EDIT',
          jobs: 'EDIT',
          invoices: 'EDIT',
          schedule: 'EDIT_ALL',
          timesheets: 'ALL',
          showPricing: true,
          payments: true,
          jobCosting: false,
          reports: true,
          clientCommunications: true,
          filesAndMedia: true,
        },
      });
      const nocostCookie = await login(nocost);
      const plain = await ok(
        'GET',
        `/reports/one-off-jobs?dateField=SCHEDULED_VISITS&from=2044-01-01&to=2044-12-31${mine}`,
        undefined,
        nocostCookie,
      );
      assert.deepEqual(
        [
          plain.costing,
          plain.columns.some((column) => ['profit', 'timeTracked', 'expensesTotal'].includes(column.key)),
          'costing' in plain.rows[0],
          'costCents' in plain.summary,
          plain.rows[0].totalRevenueCents,
        ],
        [false, false, false, false, 20000],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/one-off-jobs/csv?columns=profit`, {
            headers: { Origin: origin, Cookie: nocostCookie },
          })
        ).status,
        400,
      );

      // Recurring jobs: billing type, invoice reminders, completed visits and the schedule without cancelled visits.
      const recurring = (query) => ok('GET', `/reports/recurring-jobs${query}`);
      const all = await recurring(`?clientId=${dee.id}`);
      assert.deepEqual(ids(all), [pool.id, sweep.id]);
      const reminderLabel = {
        NONE: 'No automatic reminders',
        AFTER_VISIT: 'After each completed visit',
        ON_CLOSE: 'When the job closes',
        MONTH_END: 'At month end',
        CUSTOM: 'Custom calendar schedule',
      };
      const plans = {
        sweep: await ok('GET', `/jobs/${sweep.id}/invoicing-plan`),
        pool: await ok('GET', `/jobs/${pool.id}/invoicing-plan`),
      };
      const [poolRow, sweepRow] = all.rows;
      assert.deepEqual(
        [
          sweepRow.billingType,
          sweepRow.invoiceReminders,
          sweepRow.visitsAssignedTo,
          sweepRow.totalCents,
          sweepRow.completedVisits,
          sweepRow.invoiceCount,
          sweepRow.scheduleStartDate,
          sweepRow.scheduleEndDate,
          sweepRow.active,
          sweepRow.serviceStreet,
          sweepRow.lineItems,
        ],
        [
          'Per visit',
          reminderLabel[plans.sweep.mode],
          ['ir-ana'],
          2500,
          1,
          0,
          '2044-04-01',
          '2044-04-15',
          true,
          '7 Hill Street',
          'Sweep (1, 25.00)',
        ],
      );
      assert.deepEqual(
        [
          poolRow.billingType,
          poolRow.invoiceReminders,
          poolRow.completedVisits,
          poolRow.scheduleStartDate,
          poolRow.scheduleEndDate,
          poolRow.active,
          'costing' in poolRow,
        ],
        ['Fixed price', reminderLabel[plans.pool.mode], 1, '2044-06-01', '2044-06-01', false, false],
      );
      assert.deepEqual(all.summary, { jobs: 2, active: 1, completedVisits: 2 });
      assert.deepEqual(
        await Promise.all(
          [
            '&billing=PER_VISIT',
            '&billing=FIXED_PERIOD',
            '&active=ACTIVE',
            '&active=CLOSED',
            '&from=2044-04-01&to=2044-04-30',
            '&from=2044-06-01&to=2044-06-30',
            '&from=2044-07-01&to=2044-07-31',
          ].map(async (query) => ids(await recurring(`?clientId=${dee.id}${query}`))),
        ),
        [[sweep.id], [pool.id], [sweep.id], [pool.id], [sweep.id], [pool.id], []],
      );
      const recurringFile = await fetch(
        `${base}/reports/recurring-jobs/csv?clientId=${dee.id}&columns=title,billingType,completedVisits,scheduleEndDate`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [recurringFile.status, recurringFile.headers.get('content-disposition')],
        [200, 'attachment; filename="recurring-jobs-report.csv"'],
      );
      assert.deepEqual(parseCsv(await recurringFile.text()), [
        ['Recurring jobs report', 'Started: All time', 'Asia/Kolkata', 'INR'],
        ['Job #', 'Job title', 'Billing type', 'Completed visits', 'Schedule end date'],
        [String(pool.number), `Pool care ${suffix}`, 'Fixed price', '1', '2044-06-01'],
        [String(sweep.number), `Sweep ${suffix}`, 'Per visit', '1', '2044-04-15'],
      ]);

      // Invalid queries, access and company isolation.
      assert.deepEqual(
        await Promise.all(
          [
            '?dateField=LATER',
            '?from=2044-01-01',
            '?dateField=UNSCHEDULED&from=2044-01-01&to=2044-01-02',
            '?from=2044-02-01&to=2044-01-01',
            '?costing=1',
          ].map(async (query) => (await api('GET', `/reports/one-off-jobs${query}`)).status),
        ),
        [400, 400, 400, 400, 400],
      );
      assert.deepEqual(
        await Promise.all(
          ['?billing=MONTHLY', '?active=MAYBE', '?dateField=CREATED', '?to=2044-01-01'].map(
            async (query) => (await api('GET', `/reports/recurring-jobs${query}`)).status,
          ),
        ),
        [400, 400, 400, 400],
      );
      assert.deepEqual(
        await Promise.all(
          ['one-off-jobs', 'recurring-jobs'].map(
            async (path) => (await api('GET', `/reports/${path}?clientId=${key()}`)).status,
          ),
        ),
        [404, 404],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/recurring-jobs/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      for (const path of ['one-off-jobs', 'recurring-jobs']) {
        assert.deepEqual(
          await Promise.all(
            [cookies.noreports, cookies.ana, null].map(
              async (cookie) => (await api('GET', `/reports/${path}`, undefined, cookie)).status,
            ),
          ),
          [403, 403, 401],
          path,
        );
        assert.deepEqual(
          (await ok('GET', `/reports/${path}`, undefined, cookies.foreign)).rows,
          [],
          `another company sees only its own jobs (${path})`,
        );
      }
    },
  );

  // Docs: docs/features/reports/clients.md.
  await t.test(
    'clients: leads and active clients with sent quotes, jobs, sent invoices and conversion; status, lead source and created filters; CSV',
    async () => {
      const radio = await ok('POST', '/lead-sources', { name: `Radio ${suffix}` });
      // A lead with a sent quote and a draft one; an active client whose sent quote became a job with a sent and a draft invoice.
      const lena = await ok('POST', '/clients', { name: `Lena ${suffix}`, leadSourceId: radio.id });
      const lenaQuote = await ok('POST', '/quotes', {
        clientId: lena.id,
        title: `Lena quote ${suffix}`,
        lineItems: [{ name: 'Survey', quantity: 1, unitPriceCents: 5000 }],
      });
      await ok('POST', `/quotes/${lenaQuote.id}/transition`, { action: 'send' });
      await ok('POST', '/quotes', {
        clientId: lena.id,
        title: `Lena draft ${suffix}`,
        lineItems: [{ name: 'Survey', quantity: 9, unitPriceCents: 5000 }],
      });
      const mira = await ok('POST', '/clients', { name: `Mira ${suffix}` });
      const miraQuote = await ok('POST', '/quotes', {
        clientId: mira.id,
        title: `Mira quote ${suffix}`,
        lineItems: [{ name: 'Paving', quantity: 1, unitPriceCents: 8000 }],
      });
      await ok('POST', `/quotes/${miraQuote.id}/transition`, { action: 'send' });
      await ok('POST', `/quotes/${miraQuote.id}/transition`, { action: 'approve' });
      const miraJob = await ok('POST', `/quotes/${miraQuote.id}/convert`, {});
      const sentInvoice = await ok('POST', `/jobs/${miraJob.id}/invoice`, {});
      await ok('POST', `/invoices/${sentInvoice.id}/mark-sent`, {});
      await ok('POST', '/invoices', {
        clientId: mira.id,
        title: `Mira draft ${suffix}`,
        lineItems: [{ name: 'Paving', quantity: 5, unitPriceCents: 8000 }],
      });
      const gone = await ok('POST', '/clients', { name: `Gone ${suffix}`, leadSourceId: radio.id });
      await ok('PATCH', `/clients/${gone.id}`, { archived: true });
      const miraTotal = (await ok('GET', `/jobs/${miraJob.id}`)).totalCents,
        invoiceTotal = (await ok('GET', `/invoices/${sentInvoice.id}`)).totalCents;

      const clientsReport = (query) => ok('GET', `/reports/clients${query}`);
      const all = await clientsReport('');
      const find = (result, client) => result.rows.find((row) => row.id === client.id);
      assert.deepEqual(find(all, lena), {
        id: lena.id,
        clientName: `Lena ${suffix}`,
        status: 'Lead',
        createdDate: today,
        leadSource: `Radio ${suffix}`,
        utmSource: null,
        utmMedium: null,
        utmCampaign: null,
        utmContent: null,
        sentQuotes: 1,
        sentQuotesCents: 5000,
        jobs: 0,
        jobsCents: 0,
        sentInvoices: 0,
        sentInvoicesCents: 0,
        conversionRate: 0,
      });
      assert.deepEqual(find(all, mira), {
        id: mira.id,
        clientName: `Mira ${suffix}`,
        status: 'Active',
        createdDate: today,
        leadSource: null,
        utmSource: null,
        utmMedium: null,
        utmCampaign: null,
        utmContent: null,
        sentQuotes: 1,
        sentQuotesCents: miraQuote.totalCents,
        jobs: 1,
        jobsCents: miraTotal,
        sentInvoices: 1,
        sentInvoicesCents: invoiceTotal,
        conversionRate: 100,
      });
      assert.equal(find(all, gone), undefined, 'archived clients are left out');
      assert.deepEqual(all.summary, {
        clients: all.rows.length,
        leads: all.rows.filter((row) => row.status === 'Lead').length,
        sentQuotesCents: all.rows.reduce((sum, row) => sum + row.sentQuotesCents, 0),
        jobsCents: all.rows.reduce((sum, row) => sum + row.jobsCents, 0),
        sentInvoicesCents: all.rows.reduce((sum, row) => sum + row.sentInvoicesCents, 0),
      });
      assert.ok(
        all.rows.findIndex((row) => row.id === lena.id) < all.rows.findIndex((row) => row.id === mira.id),
        'by name',
      );
      const shows = async (query) => {
        const result = await clientsReport(query);
        return [!!find(result, lena), !!find(result, mira), !!find(result, gone)];
      };
      const yesterday = localDay(-1);
      assert.deepEqual(
        await Promise.all(
          [
            '?status=LEAD',
            '?status=ACTIVE',
            '?leadSource=WITH',
            '?leadSource=WITHOUT',
            `?from=${today}&to=${today}`,
            `?from=${yesterday}&to=${yesterday}`,
            '?status=LEAD&leadSource=WITHOUT',
          ].map(shows),
        ),
        [
          [true, false, false],
          [false, true, false],
          [true, false, false],
          [false, true, false],
          [true, true, false],
          [false, false, false],
          [false, false, false],
        ],
      );
      assert.ok(
        (await clientsReport('?status=LEAD')).rows.every((row) => row.status === 'Lead') &&
          (await clientsReport('?status=ACTIVE')).rows.every((row) => row.status === 'Active'),
      );
      const file = await fetch(
        `${base}/reports/clients/csv?leadSource=WITH&columns=status,leadSource,sentQuotes,sentQuotesValue,conversionRate`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="clients-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(lines.slice(0, 2), [
        ['Clients report', 'Created: All time', 'Asia/Kolkata', 'INR'],
        ['Client', 'Status', 'Lead source', 'Sent quotes', 'Sent quotes value', 'Conversion rate'],
      ]);
      assert.deepEqual(
        lines.find((line) => line[0] === `Lena ${suffix}`),
        [`Lena ${suffix}`, 'Lead', `Radio ${suffix}`, '1', '50.00', '0'],
      );
      assert.equal(
        lines.find((line) => line[0] === `Mira ${suffix}`),
        undefined,
      );
      assert.deepEqual(
        await Promise.all(
          [
            '?status=ARCHIVED',
            '?leadSource=MAYBE',
            `?from=${today}`,
            `?from=${today}&to=${yesterday}`,
            '?clientId=x',
          ].map(async (query) => (await api('GET', `/reports/clients${query}`)).status),
        ),
        [400, 400, 400, 400, 400],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/clients/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/clients', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/clients', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own clients',
      );
    },
  );

  // Docs: docs/features/reports/team-productivity.md.
  await t.test(
    'team productivity: visits, revenue split by tracked time or equally, custom visit prices, job and general time, productivity; ranges, access and CSV',
    async () => {
      const member = async (name) =>
        db.user.create({
          data: {
            name,
            role: 'FIELD',
            companyId: company.id,
            passwordHash: await hashPassword(password),
            email: `${name}-${suffix}@example.invalid`,
          },
        });
      const pia = await member('ir-pia'),
        raj = await member('ir-raj'),
        sam = await member('ir-sam');
      const categories = await ok('GET', '/time-categories'),
        visitCategory = categories.find((item) => item.code === 'VISIT'),
        general = categories.find((item) => item.code === 'GENERAL');
      const hoursAgo = (hours) => new Date(Date.now() - hours * 3600_000).toISOString();
      // A one-off job: Pia alone on the first visit; Pia (2 hours) and Raj (1 hour) on the last, which carries the job's value.
      const patio = await ok('POST', '/jobs', {
        clientId: clients.c.id,
        title: `Patio ${suffix}`,
        lineItems: [{ name: 'Patio', quantity: 1, unitPriceCents: 30000 }],
      });
      const first = await ok('POST', `/jobs/${patio.id}/visits`, {
        startAt: '2045-01-10T04:30:00.000Z',
        endAt: '2045-01-10T06:30:00.000Z',
        assignedUserIds: [pia.id],
      });
      const last = await ok('POST', `/jobs/${patio.id}/visits`, {
        startAt: '2045-01-20T04:30:00.000Z',
        endAt: '2045-01-20T07:30:00.000Z',
        assignedUserIds: [pia.id, raj.id],
      });
      await ok('POST', '/time-entries', {
        userId: pia.id,
        categoryId: visitCategory.id,
        visitId: last.id,
        startedAt: hoursAgo(50),
        endedAt: hoursAgo(48),
      });
      await ok('POST', '/time-entries', {
        userId: raj.id,
        categoryId: visitCategory.id,
        visitId: last.id,
        startedAt: hoursAgo(50),
        endedAt: hoursAgo(49),
      });
      await ok('POST', '/time-entries', {
        userId: pia.id,
        categoryId: general.id,
        startedAt: hoursAgo(60),
        endedAt: hoursAgo(59.5),
      });
      // A weekly per-visit job for both (nobody tracks time: equal shares); a monthly fixed-price job for Raj with one customized visit.
      const hedges = await ok('POST', '/jobs', {
        clientId: clients.c.id,
        title: `Hedge plan ${suffix}`,
        lineItems: [{ name: 'Hedges', quantity: 1, unitPriceCents: 6000 }],
      });
      await ok('POST', `/jobs/${hedges.id}/recurrence`, {
        startAt: '2045-02-01T04:30:00Z',
        endAt: '2045-02-01T05:30:00Z',
        frequency: 'WEEKLY',
        occurrences: 2,
        assignedUserIds: [pia.id, raj.id],
      });
      await ok('PATCH', `/jobs/${hedges.id}/billing`, { basis: 'PER_VISIT' });
      const pool = await ok('POST', '/jobs', {
        clientId: clients.c.id,
        title: `Pool ${suffix}`,
        lineItems: [{ name: 'Pool care', quantity: 1, unitPriceCents: 8000 }],
      });
      const pools = await ok('POST', `/jobs/${pool.id}/recurrence`, {
        startAt: '2045-06-01T04:30:00Z',
        endAt: '2045-06-01T05:30:00Z',
        frequency: 'MONTHLY',
        occurrences: 2,
        assignedUserIds: [raj.id],
      });
      await ok('PATCH', `/jobs/${pool.id}/billing`, { basis: 'FIXED_PERIOD' });
      await ok('PATCH', `/visits/${pools.visits[1].id}/pricing`, {
        lineItems: [{ name: 'Pool care and filter', quantity: 1, unitPriceCents: 9500 }],
      });
      // A visit nobody is assigned to, and a deactivated member's visit.
      const gate = await ok('POST', '/jobs', {
        clientId: clients.c.id,
        title: `Gate ${suffix}`,
        lineItems: [{ name: 'Gate', quantity: 1, unitPriceCents: 5000 }],
      });
      await ok('POST', `/jobs/${gate.id}/visits`, {
        startAt: '2045-03-01T04:30:00.000Z',
        endAt: '2045-03-01T05:30:00.000Z',
      });
      const shed = await ok('POST', '/jobs', {
        clientId: clients.c.id,
        title: `Shed ${suffix}`,
        lineItems: [{ name: 'Shed', quantity: 1, unitPriceCents: 4000 }],
      });
      await ok('POST', `/jobs/${shed.id}/visits`, {
        startAt: '2045-04-01T04:30:00.000Z',
        endAt: '2045-04-01T05:30:00.000Z',
        assignedUserIds: [sam.id],
      });
      await ok('PATCH', `/users/${sam.id}`, { active: false });

      const productivity = (query) => ok('GET', `/reports/team-productivity${query}`);
      const pick = (result, user) => {
        const row = result.rows.find((item) => item.userId === user.id);
        return (
          row && [
            row.visits,
            row.jobRevenueCents,
            row.jobSeconds,
            row.generalSeconds,
            row.totalSeconds,
            row.jobProductivityCents,
            row.overallProductivityCents,
            row.active,
          ]
        );
      };
      const all = await productivity('');
      assert.deepEqual(
        pick(all, pia),
        [4, 26000, 7200, 1800, 9000, 13000, 10400, true],
        'Pia: two thirds of the patio by tracked time, half of each hedge visit',
      );
      assert.deepEqual(
        pick(all, raj),
        [5, 25500, 3600, 0, 3600, 25500, 25500, true],
        'Raj: a third of the patio, half of each hedge visit, the customized pool visit',
      );
      assert.deepEqual(
        pick(all, sam),
        [1, 4000, 0, 0, 0, null, null, false],
        'deactivated members with work still show',
      );
      assert.deepEqual(
        pick(all, users.noreports),
        [0, 0, 0, 0, 0, null, null, true],
        'active members without work show with nothing',
      );
      assert.deepEqual(
        all.summary.jobRevenueCents,
        all.rows.reduce((sum, row) => sum + row.jobRevenueCents, 0),
      );
      const year = await productivity('?from=2045-01-01&to=2045-12-31');
      assert.deepEqual(
        [year.summary, pick(year, pia), pick(year, raj)],
        [
          { visits: 8, jobRevenueCents: 55500, unattributedCents: 5000, jobSeconds: 0, generalSeconds: 0 },
          [4, 26000, 0, 0, 0, null, null, true],
          [5, 25500, 0, 0, 0, null, null, true],
        ],
        'time counts when it was tracked, visits when they start',
      );
      assert.deepEqual(
        [
          pick(await productivity('?from=2045-01-15&to=2045-01-31'), pia),
          pick(await productivity('?from=2045-01-01&to=2045-01-15'), pia),
        ],
        [
          [1, 20000, 0, 0, 0, null, null, true],
          [1, 0, 0, 0, 0, null, null, true],
        ],
        "a one-off job's value comes with its last visit",
      );
      assert.equal(
        all.rows.findIndex((row) => row.userId === pia.id) < all.rows.findIndex((row) => row.userId === raj.id),
        true,
        'by name',
      );
      const file = await fetch(
        `${base}/reports/team-productivity/csv?columns=visits,jobRevenue,jobTime,jobProductivity`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="team-productivity-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(
        [lines[0], lines[1], lines.find((line) => line[0] === 'ir-pia'), lines.find((line) => line[0] === 'ir-sam')],
        [
          ['Team productivity report', 'Visits: All time', 'Asia/Kolkata', 'INR'],
          ['Name', 'Visits', 'Job revenue', 'Time tracked on jobs', 'Job productivity'],
          ['ir-pia', '4', '260.00', '2:00', '130.00'],
          ['ir-sam', '1', '40.00', '0:00', ''],
        ],
      );
      // Everyone's timesheets are needed as well as Reports.
      const ownSheets = await db.user.create({
        data: {
          name: 'ir-ownsheets',
          role: 'OFFICE',
          companyId: company.id,
          passwordHash: await hashPassword(password),
          email: `ir-ownsheets-${suffix}@example.invalid`,
        },
      });
      await ok('PUT', `/users/${ownSheets.id}/permissions`, {
        permissions: {
          clients: 'VIEW',
          requests: 'VIEW',
          quotes: 'VIEW',
          jobs: 'VIEW',
          invoices: 'VIEW',
          schedule: 'VIEW_ALL',
          timesheets: 'OWN',
          showPricing: true,
          payments: false,
          jobCosting: false,
          reports: true,
          clientCommunications: false,
          filesAndMedia: false,
        },
      });
      const ownCookie = await login(ownSheets);
      assert.deepEqual(
        await Promise.all(
          ['/reports/team-productivity', '/reports/team-productivity/csv', '/reports/clients'].map(
            async (path) => (await api('GET', path, undefined, ownCookie)).status,
          ),
        ),
        [403, 403, 200],
      );
      assert.deepEqual(
        await Promise.all(
          ['?from=2045-01-01', '?from=2045-02-01&to=2045-01-01', '?userId=x', '?from=2045-02-30&to=2045-03-01'].map(
            async (query) => (await api('GET', `/reports/team-productivity${query}`)).status,
          ),
        ),
        [400, 400, 400, 400],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/team-productivity/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/team-productivity', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/team-productivity', undefined, cookies.foreign)).rows.map((row) => row.name),
        ['ir-foreign'],
        'another company sees only its own team',
      );
    },
  );

  // Docs: docs/features/reports/client-reengagement.md.
  await t.test(
    'client re-engagement: clients whose last closed job is more than 12 months old, newest first; active jobs, archived clients, the boundary and CSV',
    async () => {
      const [year, month, day] = today.split('-').map(Number);
      const lastDay = new Date(Date.UTC(year - 1, month, 0)).getUTCDate();
      const since = `${year - 1}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`,
        cutoff = new Date(`${since}T00:00:00+05:30`);
      const closedJob = async (client, closedAt) => {
        const job = await ok('POST', '/jobs', {
          clientId: client.id,
          title: `Done ${suffix}`,
          lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
        });
        await ok('POST', `/jobs/${job.id}/complete`, {});
        if (closedAt) await db.job.update({ where: { id: job.id }, data: { completedAt: closedAt } });
        return job;
      };
      const client = (name, extra = {}) => ok('POST', '/clients', { name: `${name} ${suffix}`, ...extra });
      const daysAgo = (days) => new Date(Date.now() - days * 86_400_000);
      const olga = await client('Olga', {
        phone: '020 5550 0111',
        email: `ir-olga-${suffix}@example.invalid`,
        billingAddress: '1 Old Road',
      });
      await closedJob(olga, daysAgo(400));
      const pavel = await client('Pavel');
      await closedJob(pavel, daysAgo(400));
      await closedJob(pavel);
      const quinn = await client('Quinn');
      await closedJob(quinn, daysAgo(500));
      await ok('POST', '/jobs', {
        clientId: quinn.id,
        title: `Ongoing ${suffix}`,
        lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
      });
      const rosa = await client('Rosa');
      await ok('POST', '/jobs', {
        clientId: rosa.id,
        title: `Open ${suffix}`,
        lineItems: [{ name: 'Work', quantity: 1, unitPriceCents: 1000 }],
      });
      const sven = await client('Sven');
      await closedJob(sven, daysAgo(400));
      await ok('PATCH', `/clients/${sven.id}`, { archived: true });
      const tara = await client('Tara');
      await closedJob(tara, new Date(cutoff.getTime() - 60_000));
      const uma = await client('Uma');
      await closedJob(uma, cutoff);
      const report = await ok('GET', '/reports/client-reengagement');
      assert.equal(report.since, since);
      assert.deepEqual(
        report.rows.map((row) => row.id),
        [tara.id, olga.id, quinn.id],
        'closed before the same date last year, most recent first; recent, never-closed and archived clients are left out',
      );
      const localDayOf = (instant) =>
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(instant);
      assert.deepEqual(report.rows[1], {
        id: olga.id,
        name: `Olga ${suffix}`,
        phone: '020 5550 0111',
        email: `ir-olga-${suffix}@example.invalid`,
        billingAddress: '1 Old Road',
        lastJobClosedDate: localDayOf(daysAgo(400)),
      });
      assert.equal(report.rows[0].lastJobClosedDate, localDayOf(new Date(cutoff.getTime() - 60_000)));
      const file = await fetch(`${base}/reports/client-reengagement/csv?columns=phone,lastJobClosedDate`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="client-reengagement-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(lines.slice(0, 3), [
        ['Client re-engagement report', `No job closed since ${since}`, 'Asia/Kolkata'],
        ['Name', 'Phone #', 'Last job closed'],
        [`Tara ${suffix}`, '', report.rows[0].lastJobClosedDate],
      ]);
      assert.deepEqual(
        await Promise.all(
          ['?from=2026-01-01', '?clientId=x'].map(
            async (query) => (await api('GET', `/reports/client-reengagement${query}`)).status,
          ),
        ),
        [400, 400],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/client-reengagement/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/client-reengagement', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/client-reengagement', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own clients',
      );
    },
  );

  // Docs: docs/features/reports/delete-log.md.
  await t.test(
    'delete log: each deletion with its type, title, client, who and when, newest first; the user filter, CSV and access',
    async () => {
      // A kept job for an expense, a note and a time entry that are deleted; a client with a property and an empty job, all deleted.
      const fence = await ok('POST', '/jobs', {
        clientId: clients.c.id,
        title: `Fence ${suffix}`,
        lineItems: [{ name: 'Fence', quantity: 1, unitPriceCents: 1000 }],
      });
      const expense = await ok('POST', '/expenses', {
        name: `Nails ${suffix}`,
        amountCents: 900,
        expenseDate: '2026-10-01',
        idempotencyKey: key(),
        jobId: fence.id,
      });
      await ok('DELETE', `/expenses/${expense.id}`, { version: expense.version, reason: 'Entered twice' });
      const note = await ok('POST', '/notes', {
        entityType: 'JOB',
        entityId: fence.id,
        body: `Gate code is 4471 ${suffix}`,
      });
      await ok('DELETE', `/notes/${note.id}`, {});
      const jobCategory = (await ok('GET', '/time-categories')).find((item) => item.code === 'JOB');
      const entry = await ok('POST', '/time-entries', {
        categoryId: jobCategory.id,
        jobId: fence.id,
        startedAt: new Date(Date.now() - 80 * 3600_000).toISOString(),
        endedAt: new Date(Date.now() - 79 * 3600_000).toISOString(),
      });
      await ok('POST', `/time-entries/${entry.id}/delete`, { version: entry.version, idempotencyKey: key() });
      const vera = await ok('POST', '/clients', { name: `Vera ${suffix}` });
      const cabin = await ok('POST', `/clients/${vera.id}/properties`, { name: 'Cabin', address: '3 Pine Road' });
      const shed = await ok('POST', '/jobs', {
        clientId: vera.id,
        title: `Shed ${suffix}`,
        lineItems: [{ name: 'Shed', quantity: 1, unitPriceCents: 1000 }],
      });
      const visit = await ok('POST', `/jobs/${shed.id}/visits`, {
        startAt: '2046-01-05T04:30:00.000Z',
        endAt: '2046-01-05T06:00:00.000Z',
      });
      await ok('DELETE', `/visits/${visit.id}`, {});
      await ok('DELETE', `/jobs/${shed.id}`, {});
      await ok('DELETE', `/properties/${cabin.id}`, { confirm: true });
      await ok('DELETE', `/clients/${vera.id}`, { confirm: true });
      const mulch = await ok('POST', '/products', {
        name: `Old mulch ${suffix}`,
        type: 'SERVICE',
        unitPriceCents: 100,
      });
      await ok('DELETE', `/products/${mulch.id}`, {}, cookies.office);
      // Schedule tasks, schedule events and payment terms: a type and a title, and no client.
      const [order] = await ok('POST', '/schedule-tasks', {
        title: `Order mulch ${suffix}`,
        startAt: '2046-01-08T04:30:00.000Z',
        endAt: '2046-01-08T05:00:00.000Z',
      });
      await ok('DELETE', `/schedule-tasks/${order.id}`, {});
      const lunch = await ok('POST', '/schedule-events', { title: `Team lunch ${suffix}`, date: '2046-01-09' });
      await ok('DELETE', `/schedule-events/${lunch.id}`, {});
      const term = await ok('POST', '/payment-terms', { name: `Net 45 ${suffix}`, days: 45 });
      await ok('DELETE', `/payment-terms/${term.key.slice(7)}`, {});

      const log = await ok('GET', '/reports/delete-log');
      const view = (row) => [row.type, row.title, row.client, row.deletedBy, row.deletedOn];
      const entryDay = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(entry.startedAt));
      assert.deepEqual(
        log.rows.slice(0, 11).map(view),
        [
          ['Payment term', `Net 45 ${suffix}`, null, 'ir-admin', today],
          ['Schedule event', `Team lunch ${suffix} (2046-01-09)`, null, 'ir-admin', today],
          ['Schedule task', `Order mulch ${suffix}`, null, 'ir-admin', today],
          ['Product or service', `Old mulch ${suffix}`, null, 'ir-office', today],
          ['Client', `Vera ${suffix}`, `Vera ${suffix}`, 'ir-admin', today],
          ['Property', 'Cabin — 3 Pine Road', `Vera ${suffix}`, 'ir-admin', today],
          ['Job', `Job #${shed.number} — Shed ${suffix}`, `Vera ${suffix}`, 'ir-admin', today],
          ['Visit', `Visit on job #${shed.number} (2046-01-05)`, `Vera ${suffix}`, 'ir-admin', today],
          ['Time entry', `${entry.categoryName} on ${entryDay}`, `Chitra ${suffix}`, 'ir-admin', today],
          ['Note', `Gate code is 4471 ${suffix}`, `Chitra ${suffix}`, 'ir-admin', today],
          ['Expense', `Nails ${suffix}`, `Chitra ${suffix}`, 'ir-admin', today],
        ],
        'newest first; clients of deleted jobs and clients come from the deletion records',
      );
      assert.deepEqual([log.total, log.truncated], [log.rows.length, false]);
      const byOffice = await ok('GET', `/reports/delete-log?userId=${users.office.id}`);
      assert.ok(
        byOffice.rows.length >= 1 &&
          byOffice.rows.every((row) => row.deletedBy === 'ir-office') &&
          byOffice.rows[0].title === `Old mulch ${suffix}`,
        'filtered by who deleted',
      );
      const file = await fetch(`${base}/reports/delete-log/csv?userId=${users.office.id}`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="delete-log.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(lines.slice(0, 3), [
        ['Delete log', `${byOffice.total} ${byOffice.total === 1 ? 'deletion' : 'deletions'}`, 'Asia/Kolkata'],
        ['Type', 'Title', 'Client', 'Deleted by', 'Deleted on'],
        ['Product or service', `Old mulch ${suffix}`, '', 'ir-office', today],
      ]);
      const everyone = await fetch(`${base}/reports/delete-log/csv`, {
        headers: { Origin: origin, Cookie: cookies.admin },
      });
      assert.deepEqual(parseCsv(await everyone.text()).slice(2, 5), [
        ['Payment term', `Net 45 ${suffix}`, '', 'ir-admin', today],
        ['Schedule event', `Team lunch ${suffix} (2046-01-09)`, '', 'ir-admin', today],
        ['Schedule task', `Order mulch ${suffix}`, '', 'ir-admin', today],
      ]);
      assert.deepEqual(
        await Promise.all(
          ['?type=JOB', '?from=2026-01-01'].map(
            async (query) => (await api('GET', `/reports/delete-log${query}`)).status,
          ),
        ),
        [400, 400],
      );
      assert.equal((await api('GET', `/reports/delete-log?userId=${key()}`)).status, 404);
      assert.equal(
        (
          await fetch(`${base}/reports/delete-log/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/delete-log', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/delete-log', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own deletions',
      );
    },
  );

  // Client contact info and Property list: docs/features/reports/contact-info.md.
  await t.test(
    'client contact info and property list: active clients with lead state and contact details, properties with address and tax; CSV and access',
    async () => {
      const levy = await ok('POST', '/taxes', { name: `Levy ${suffix}`, rateBps: 825 });
      const radio = await ok('POST', '/lead-sources', { name: `Radio ad ${suffix}` });
      const wren = await ok('POST', '/clients', {
        name: `Wren ${suffix}`,
        phone: '020 5550 0177',
        email: `ir-wren-${suffix}@example.invalid`,
        billingAddress: '9 Wren Lane',
        leadSourceId: radio.id,
      });
      const yara = await ok('POST', '/clients', { name: `Yara ${suffix}` });
      await ok('POST', '/jobs', {
        clientId: yara.id,
        title: `Patio ${suffix}`,
        lineItems: [{ name: 'Patio', quantity: 1, unitPriceCents: 1000 }],
      });
      const zeke = await ok('POST', '/clients', { name: `Zeke ${suffix}` });
      const loft = await ok('POST', `/clients/${wren.id}/properties`, {
        name: 'Loft',
        address: '9 Wren Lane',
        city: 'Pune',
        postalCode: '411009',
        taxId: levy.id,
      });
      const barn = await ok('POST', `/clients/${wren.id}/properties`, { name: 'Barn', address: '1 Field Road' });
      await ok('POST', `/clients/${zeke.id}/properties`, { name: 'Shed', address: '5 Old Road' });
      await ok('PATCH', `/clients/${zeke.id}`, { archived: true });

      const contacts = await ok('GET', '/reports/client-contacts');
      const find = (result, id) => result.rows.find((row) => row.id === id);
      assert.deepEqual(find(contacts, wren.id), {
        id: wren.id,
        name: `Wren ${suffix}`,
        lead: 'Yes',
        phone: '020 5550 0177',
        email: `ir-wren-${suffix}@example.invalid`,
        billingAddress: '9 Wren Lane',
        createdDate: today,
        leadSource: `Radio ad ${suffix}`,
      });
      assert.deepEqual(
        [find(contacts, yara.id).lead, find(contacts, yara.id).leadSource, find(contacts, zeke.id)],
        ['No', null, undefined],
        'a job makes a client active; archived clients are left out',
      );
      assert.deepEqual(
        [contacts.summary.clients, contacts.summary.leads],
        [contacts.rows.length, contacts.rows.filter((row) => row.lead === 'Yes').length],
      );
      assert.ok(
        contacts.rows.findIndex((row) => row.id === wren.id) < contacts.rows.findIndex((row) => row.id === yara.id),
        'by name',
      );
      const properties = await ok('GET', '/reports/properties');
      assert.deepEqual(
        properties.rows.filter((row) => row.clientId === wren.id),
        [
          {
            id: barn.id,
            clientId: wren.id,
            clientName: `Wren ${suffix}`,
            propertyName: 'Barn',
            street: '1 Field Road',
            city: null,
            postalCode: null,
            taxName: null,
            taxRate: null,
          },
          {
            id: loft.id,
            clientId: wren.id,
            clientName: `Wren ${suffix}`,
            propertyName: 'Loft',
            street: '9 Wren Lane',
            city: 'Pune',
            postalCode: '411009',
            taxName: `Levy ${suffix}`,
            taxRate: '8.25',
          },
        ],
        "by client, then property name; only a property's own tax",
      );
      assert.equal(
        properties.rows.some((row) => row.clientId === zeke.id),
        false,
        'properties of archived clients are left out',
      );
      const contactFile = await fetch(`${base}/reports/client-contacts/csv?columns=lead,phone,leadSource`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [contactFile.status, contactFile.headers.get('content-disposition')],
        [200, 'attachment; filename="client-contact-info.csv"'],
      );
      const contactLines = parseCsv(await contactFile.text());
      assert.deepEqual(
        [contactLines[0], contactLines[1], contactLines.find((line) => line[0] === `Wren ${suffix}`)],
        [
          ['Client contact info', `Lead as of ${today}`, 'Asia/Kolkata'],
          ['Contact', 'Lead', 'Phone', 'Lead source'],
          [`Wren ${suffix}`, 'Yes', '020 5550 0177', `Radio ad ${suffix}`],
        ],
      );
      const propertyFile = await fetch(`${base}/reports/properties/csv?columns=propertyName,taxName,taxRate`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [propertyFile.status, propertyFile.headers.get('content-disposition')],
        [200, 'attachment; filename="property-list.csv"'],
      );
      const propertyLines = parseCsv(await propertyFile.text());
      assert.deepEqual(
        [propertyLines[1], propertyLines.find((line) => line[1] === 'Loft' && line[0] === `Wren ${suffix}`)],
        [
          ['Client name', 'Property name', 'Tax name', 'Tax rate (%)'],
          [`Wren ${suffix}`, 'Loft', `Levy ${suffix}`, '8.25'],
        ],
      );
      for (const path of ['client-contacts', 'properties']) {
        assert.equal((await api('GET', `/reports/${path}?status=LEAD`)).status, 400, path);
        assert.equal(
          (
            await fetch(`${base}/reports/${path}/csv?columns=secret`, {
              headers: { Origin: origin, Cookie: cookies.admin },
            })
          ).status,
          400,
          path,
        );
        assert.deepEqual(
          await Promise.all(
            [cookies.noreports, cookies.ana, null].map(
              async (cookie) => (await api('GET', `/reports/${path}`, undefined, cookie)).status,
            ),
          ),
          [403, 403, 401],
          path,
        );
        assert.deepEqual(
          (await ok('GET', `/reports/${path}`, undefined, cookies.foreign)).rows,
          [],
          `another company sees only its own records (${path})`,
        );
      }
    },
  );

  // Docs: docs/features/reports/client-communications.md.
  await t.test(
    'client communications: every client email with sent date, recipients, status and type, newest first; the range, CSV and access',
    async () => {
      const iris = await ok('POST', '/clients', { name: `Iris ${suffix}`, email: `ir-iris-${suffix}@example.invalid` });
      const outbox = (type, path, value) =>
        db.outboxEvent.findFirstOrThrow({
          where: { companyId: company.id, type, payload: { path: [path], equals: value } },
        });
      // A captured quote, a waiting statement and a quote whose delivery failed.
      const delivered = await ok('POST', '/quotes', {
        clientId: iris.id,
        title: `Iris pond ${suffix}`,
        lineItems: [{ name: 'Pond', quantity: 1, unitPriceCents: 5000 }],
      });
      await ok('POST', `/quotes/${delivered.id}/transition`, { action: 'send' });
      assert.equal(
        await worker.runOnce(new Date(), (await outbox('quote.send_requested', 'quoteId', delivered.id)).id),
        true,
      );
      await ok('POST', `/clients/${iris.id}/statement/email`, { range: 'LIFETIME' });
      const bounced = await ok('POST', '/quotes', {
        clientId: iris.id,
        title: `Iris path ${suffix}`,
        lineItems: [{ name: 'Path', quantity: 1, unitPriceCents: 3000 }],
      });
      await ok('POST', `/quotes/${bounced.id}/transition`, { action: 'send' });
      await db.outboxEvent.update({
        where: { id: (await outbox('quote.send_requested', 'quoteId', bounced.id)).id },
        data: { status: 'FAILED', attempts: 3, lastError: 'Synthetic rejection' },
      });

      const range = `?from=${today}&to=${today}`;
      const report = await ok('GET', `/reports/client-communications${range}`);
      const mine = report.rows.filter((row) => row.clientId === iris.id);
      assert.deepEqual(
        mine.map((row) => [
          row.clientName,
          row.type,
          row.status,
          row.sentDate,
          row.reference.kind,
          row.reference.number,
          row.via,
        ]),
        [
          [`Iris ${suffix}`, 'Quote', 'Failed', null, 'QUOTE', bounced.number, 'Email'],
          [`Iris ${suffix}`, 'Account statement', 'Not sent', null, 'CLIENT', null, 'Email'],
          [`Iris ${suffix}`, 'Quote', 'Sent', today, 'QUOTE', delivered.number, 'Email'],
        ],
        'newest first; a captured message is Sent, a waiting one Not sent, a failed one Failed',
      );
      assert.deepEqual(mine[2].to, [`ir-iris-${suffix}@example.invalid`], 'the recipients recorded when it was sent');
      assert.deepEqual(report.summary, {
        messages: report.rows.length,
        sent: report.rows.filter((row) => row.status === 'Sent').length,
        notSent: report.rows.filter((row) => row.status.startsWith('Not sent')).length,
        failed: report.rows.filter((row) => row.status === 'Failed').length,
      });
      const clientIds = new Set(report.rows.map((row) => row.clientId));
      assert.ok(clientIds.has(clients.a.id), "other clients' emails are listed too (the paid invoice sent in setup)");
      assert.deepEqual(
        (await ok('GET', `/reports/client-communications?from=${localDay(-1)}&to=${localDay(-1)}`)).rows.filter(
          (row) => row.clientId === iris.id,
        ),
        [],
        'by when the email was requested',
      );
      const tab = await ok('GET', `/clients/${iris.id}/communications`);
      assert.deepEqual(
        tab.items.map((item) => item.id),
        mine.map((row) => row.id),
        "the client's Communication tab lists the same emails",
      );
      const file = await fetch(`${base}/reports/client-communications/csv${range}&columns=status,type,sentDate`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="client-communications-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(
        [lines[0], lines[1], lines.filter((line) => line[0] === `Iris ${suffix}`)],
        [
          ['Client communications report', `Requested: ${today} to ${today}`, 'Asia/Kolkata'],
          ['Client name', 'Status', 'Type', 'Sent date'],
          [
            [`Iris ${suffix}`, 'Failed', 'Quote', ''],
            [`Iris ${suffix}`, 'Not sent', 'Account statement', ''],
            [`Iris ${suffix}`, 'Sent', 'Quote', today],
          ],
        ],
      );
      assert.deepEqual(
        await Promise.all(
          [`?from=${today}`, `?from=${today}&to=${localDay(-1)}`, '?status=SENT'].map(
            async (query) => (await api('GET', `/reports/client-communications${query}`)).status,
          ),
        ),
        [400, 400, 400],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/client-communications/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/client-communications', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/client-communications', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own emails',
      );
    },
  );

  // Docs: docs/features/reports/salesperson-performance.md.
  await t.test(
    'salesperson performance: quotes drafted in the range by salesperson, sent, converted, drafted and archived, conversion and issued invoices; CSV and access',
    async () => {
      const sol = await db.user.create({
        data: {
          name: 'ir-sol',
          role: 'OFFICE',
          companyId: company.id,
          passwordHash: await hashPassword(password),
          email: `ir-sol-${suffix}@example.invalid`,
        },
      });
      const quote = (title, cents) =>
        ok('POST', '/quotes', {
          clientId: clients.c.id,
          title: `${title} ${suffix}`,
          salespersonId: sol.id,
          lineItems: [{ name: title, quantity: 1, unitPriceCents: cents }],
        });
      const won = await quote('Deck', 10000),
        waiting = await quote('Porch', 4000),
        draft = await quote('Gazebo', 3000),
        dropped = await quote('Arbour', 2000);
      for (const id of [won.id, waiting.id]) await ok('POST', `/quotes/${id}/transition`, { action: 'send' });
      await ok('POST', `/quotes/${won.id}/transition`, { action: 'approve' });
      const wonJob = await ok('POST', `/quotes/${won.id}/convert`, {});
      await ok('POST', `/quotes/${dropped.id}/transition`, { action: 'archive' });
      const invoice = await ok('POST', `/jobs/${wonJob.id}/invoice`, {});
      await ok('POST', `/invoices/${invoice.id}/mark-sent`, {});
      const issuedTotal = (await ok('GET', `/invoices/${invoice.id}`)).totalCents;

      const report = await ok('GET', `/reports/salesperson-performance?from=${today}&to=${today}`);
      const row = report.rows.find((item) => item.userId === sol.id);
      assert.deepEqual(row, {
        userId: sol.id,
        name: 'ir-sol',
        active: true,
        sent: 2,
        sentCents: won.totalCents + waiting.totalCents,
        converted: 1,
        convertedCents: won.totalCents,
        conversionRate: 50,
        drafted: 4,
        draftedCents: won.totalCents + waiting.totalCents + draft.totalCents + dropped.totalCents,
        archived: 1,
        archivedCents: dropped.totalCents,
        issued: 1,
        issuedCents: issuedTotal,
      });
      assert.deepEqual(
        [report.summary.salespeople, report.summary.sentCents],
        [report.rows.length, report.rows.reduce((sum, item) => sum + item.sentCents, 0)],
      );
      assert.equal(
        (await ok('GET', `/reports/salesperson-performance?from=${localDay(-1)}&to=${localDay(-1)}`)).rows.some(
          (item) => item.userId === sol.id,
        ),
        false,
        'quotes drafted in the range',
      );
      const file = await fetch(
        `${base}/reports/salesperson-performance/csv?from=${today}&to=${today}&columns=sentQuotes,convertedQuotesValue,conversionRate,issuedInvoices`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="salesperson-performance-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(
        [lines[0], lines[1], lines.find((line) => line[0] === 'ir-sol')],
        [
          ['Salesperson performance report', `Drafted within: ${today} to ${today}`, 'Asia/Kolkata', 'INR'],
          ['Salesperson', 'Sent quotes', 'Converted quotes value', 'Conversion rate', 'Issued invoices'],
          ['ir-sol', '2', (won.totalCents / 100).toFixed(2), '50', '1'],
        ],
      );
      assert.deepEqual(
        await Promise.all(
          [`?from=${today}`, `?from=${today}&to=${localDay(-1)}`, '?salespersonId=x'].map(
            async (query) => (await api('GET', `/reports/salesperson-performance${query}`)).status,
          ),
        ),
        [400, 400, 400],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/salesperson-performance/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/salesperson-performance', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/salesperson-performance', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own salespeople',
      );
    },
  );

  // Docs: docs/features/reports/timesheets.md.
  await t.test(
    'timesheets: finished time entries by person and start, what they were for, client, totals; range, CSV and access',
    async () => {
      const member = async (name) =>
        db.user.create({
          data: {
            name,
            role: 'FIELD',
            companyId: company.id,
            passwordHash: await hashPassword(password),
            email: `${name}-${suffix}@example.invalid`,
          },
        });
      const una = await member('ir-una'),
        val = await member('ir-val');
      const categories = await ok('GET', '/time-categories'),
        category = (code) => categories.find((item) => item.code === code).id;
      const roof = await ok('POST', '/jobs', {
        clientId: clients.c.id,
        title: `Roof ${suffix}`,
        lineItems: [{ name: 'Roof', quantity: 1, unitPriceCents: 1000 }],
      });
      const roofVisit = await ok('POST', `/jobs/${roof.id}/visits`, {
        startAt: '2046-02-01T04:30:00.000Z',
        endAt: '2046-02-01T06:30:00.000Z',
        assignedUserIds: [una.id],
      });
      const at = (hours) => new Date(Date.now() - hours * 3600_000);
      const visitEntry = await ok('POST', '/time-entries', {
        userId: una.id,
        categoryId: category('VISIT'),
        visitId: roofVisit.id,
        startedAt: at(30).toISOString(),
        endedAt: at(28.5).toISOString(),
        note: 'Replaced flashing',
      });
      const generalEntry = await ok('POST', '/time-entries', {
        userId: una.id,
        categoryId: category('GENERAL'),
        startedAt: at(27).toISOString(),
        endedAt: at(26.75).toISOString(),
      });
      const valEntry = await ok('POST', '/time-entries', {
        userId: val.id,
        categoryId: category('JOB'),
        jobId: roof.id,
        startedAt: at(29).toISOString(),
        endedAt: at(28).toISOString(),
      });
      const gone = await ok('POST', '/time-entries', {
        userId: val.id,
        categoryId: category('GENERAL'),
        startedAt: at(26).toISOString(),
        endedAt: at(25).toISOString(),
      });
      await ok('POST', `/time-entries/${gone.id}/delete`, { version: gone.version, idempotencyKey: key() });
      const local = (instant) => ({
        date: new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(instant),
        time: new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Asia/Kolkata',
          hour: '2-digit',
          minute: '2-digit',
          hourCycle: 'h23',
        }).format(instant),
      });

      const report = await ok('GET', '/reports/timesheets');
      const mine = report.rows.filter((row) => [una.id, val.id].includes(row.userId));
      const view = (row) => [
        row.name,
        row.date,
        row.startTime,
        row.endTime,
        row.hours,
        row.workingOn,
        row.note,
        row.clientName,
      ];
      const entryView = (name, entry, hours, workingOn, note, clientName) => [
        name,
        local(new Date(entry.startedAt)).date,
        local(new Date(entry.startedAt)).time,
        local(new Date(entry.endedAt)).time,
        hours,
        workingOn,
        note,
        clientName,
      ];
      assert.deepEqual(
        mine.map(view),
        [
          entryView(
            'ir-una',
            visitEntry,
            1.5,
            `${visitEntry.categoryName}: Job #${roof.number} — Roof ${suffix}`,
            'Replaced flashing',
            `Chitra ${suffix}`,
          ),
          entryView('ir-una', generalEntry, 0.25, generalEntry.categoryName, null, null),
          entryView(
            'ir-val',
            valEntry,
            1,
            `${valEntry.categoryName}: Job #${roof.number} — Roof ${suffix}`,
            null,
            `Chitra ${suffix}`,
          ),
        ],
        'by person, then start; deleted entries are left out',
      );
      const person = (id) => report.summary.people.find((item) => item.userId === id);
      assert.deepEqual([person(una.id).hours, person(val.id).hours], [1.75, 1]);
      assert.equal(
        report.summary.hours,
        Math.round((report.rows.reduce((sum, row) => sum + row.seconds, 0) / 3600) * 100) / 100,
      );
      const day = local(new Date(valEntry.startedAt)).date;
      assert.ok(
        (await ok('GET', `/reports/timesheets?from=${day}&to=${day}`)).rows.some((row) => row.id === valEntry.id),
        'by when the time started',
      );
      assert.equal(
        (await ok('GET', '/reports/timesheets?from=2046-01-01&to=2046-01-31')).rows.some(
          (row) => row.userId === una.id,
        ),
        false,
      );
      // The Growth and Cumulative views (Created and Approved hours by day or week, and their running totals).
      const dayReport = await ok('GET', `/reports/timesheets?from=${day}&to=${day}`);
      const dayHours = (rows) => Math.round(rows.reduce((sum, row) => sum + row.seconds, 0) / 36) / 100;
      assert.deepEqual(
        [
          dayReport.chart.groupBy,
          dayReport.chart.regrouped,
          dayReport.chart.points.length,
          dayReport.chart.points[0].start,
        ],
        ['day', false, 1, day],
      );
      assert.equal(
        dayReport.chart.points[0].createdHours,
        dayHours(dayReport.rows),
        "Created is the day's finished hours",
      );
      assert.equal(dayReport.chart.points[0].cumulativeCreatedHours, dayReport.chart.points[0].createdHours);
      assert.equal(dayReport.chart.points[0].approvedHours, dayHours(dayReport.rows.filter((row) => row.approved)));
      // Approval covers entries that end by the next local midnight, so approve through the entry's end day (it can cross
      // midnight; a full run at 04:00 local found that approving through its start day left it out).
      await ok('POST', '/timesheets/approve', {
        userIds: [val.id],
        throughDate: local(new Date(valEntry.endedAt)).date,
        idempotencyKey: key(),
      });
      const approvedReport = await ok('GET', `/reports/timesheets?from=${day}&to=${day}`);
      assert.ok(
        approvedReport.rows.filter((row) => row.userId === val.id).every((row) => row.approved),
        'the approval reached the report',
      );
      assert.equal(
        approvedReport.chart.points[0].approvedHours,
        dayHours(approvedReport.rows.filter((row) => row.approved)),
        "Approved is the day's approved (or paid) hours",
      );
      assert.ok(approvedReport.chart.points[0].approvedHours > dayReport.chart.points[0].approvedHours);
      const weekStartsOn = (await ok('GET', '/time-settings')).weekStartsOn;
      const weekly = await ok('GET', `/reports/timesheets?from=${day}&to=${day}&groupBy=week`);
      const startOfWeek = (() => {
        const at = new Date(`${day}T00:00:00Z`);
        at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() - weekStartsOn + 7) % 7));
        return at.toISOString().slice(0, 10);
      })();
      assert.deepEqual(
        [
          weekly.chart.groupBy,
          weekly.chart.points.length,
          weekly.chart.points[0].start,
          weekly.chart.points[0].createdHours,
        ],
        ['week', 1, startOfWeek, approvedReport.chart.points[0].createdHours],
        'weeks start on the company week start',
      );
      assert.equal((await api('GET', `/reports/timesheets?from=${day}&to=${day}&groupBy=month`)).status, 400);
      const file = await fetch(`${base}/reports/timesheets/csv?columns=hours,workingOn,clientName`, {
        headers: { Origin: origin, Cookie: cookies.office },
      });
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="timesheets-report.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(
        [lines[0][0], lines[0][1], lines[1], lines.filter((line) => line[0] === 'ir-val')],
        [
          'Timesheets report',
          'Started: All time',
          ['Name', 'Hours', 'Working on', 'Client name'],
          [['ir-val', '1', `${valEntry.categoryName}: Job #${roof.number} — Roof ${suffix}`, `Chitra ${suffix}`]],
        ],
      );
      // Everyone's timesheets are needed as well as Reports.
      const ownSheets = await db.user.create({
        data: {
          name: 'ir-ownsheets-ts',
          role: 'OFFICE',
          companyId: company.id,
          passwordHash: await hashPassword(password),
          email: `ir-ownsheets-ts-${suffix}@example.invalid`,
        },
      });
      await ok('PUT', `/users/${ownSheets.id}/permissions`, {
        permissions: {
          clients: 'VIEW',
          requests: 'VIEW',
          quotes: 'VIEW',
          jobs: 'VIEW',
          invoices: 'VIEW',
          schedule: 'VIEW_ALL',
          timesheets: 'OWN',
          showPricing: true,
          payments: false,
          jobCosting: false,
          reports: true,
          clientCommunications: false,
          filesAndMedia: false,
        },
      });
      const ownCookie = await login(ownSheets);
      assert.deepEqual(
        await Promise.all(
          ['/reports/timesheets', '/reports/timesheets/csv'].map(
            async (path) => (await api('GET', path, undefined, ownCookie)).status,
          ),
        ),
        [403, 403],
      );
      assert.deepEqual(
        await Promise.all(
          ['?from=2046-01-01', '?from=2046-02-01&to=2046-01-01', '?userId=x'].map(
            async (query) => (await api('GET', `/reports/timesheets${query}`)).status,
          ),
        ),
        [400, 400, 400],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/timesheets/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/timesheets', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/timesheets', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own time',
      );
    },
  );

  // Docs: docs/features/reports/transactions.md.
  await t.test(
    'transaction list: invoices issued and payments, deposits and refunds by entry date; paid less tax, refunded on, the overview, type filter and CSV',
    async () => {
      const kian = await ok('POST', '/clients', { name: `Kian ${suffix}` });
      const yard = await ok('POST', `/clients/${kian.id}/properties`, {
        name: 'Yard',
        address: '4 Kiln Road',
        postalCode: '411022',
      });
      const taxed = await ok('POST', '/invoices', {
        clientId: kian.id,
        propertyId: yard.id,
        title: `Kian yard ${suffix}`,
        taxBps: 1000,
        lineItems: [{ name: 'Yard work', quantity: 1, unitPriceCents: 10000 }],
      });
      await ok('POST', `/invoices/${taxed.id}/mark-sent`, {});
      const issued = await ok('GET', `/invoices/${taxed.id}`);
      const payment = (
        await ok('POST', `/invoices/${taxed.id}/payments`, {
          amountCents: 5500,
          method: 'CHECK',
          reference: '100234',
          idempotencyKey: key(),
        })
      ).payment;
      const quote = await ok('POST', '/quotes', {
        clientId: kian.id,
        title: `Kian fence ${suffix}`,
        lineItems: [{ name: 'Fence', quantity: 1, unitPriceCents: 9000 }],
      });
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
      await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
      const deposit = await ok('POST', `/quotes/${quote.id}/deposits`, {
        amountCents: 3000,
        method: 'BANK_TRANSFER',
        idempotencyKey: key(),
      });
      const refund = await ok('POST', `/invoices/${taxed.id}/payments/${payment.id}/refunds`, {
        amountCents: 2000,
        method: 'CASH',
        note: 'Gate left unpainted',
        idempotencyKey: key(),
      });
      assert.equal(issued.totalCents, 11000);

      const range = `from=${today}&to=${today}`;
      const list = async (type) => ok('GET', `/reports/transactions?type=${type}&${range}`);
      const all = await list('ALL');
      const mine = all.rows.filter((row) => row.clientId === kian.id);
      const view = (row) => [
        row.type,
        row.totalCents,
        row.method,
        row.reference,
        row.note,
        row.invoiceNumbers,
        row.postalCode,
        row.paidLessTaxCents,
        row.refundedOn,
        row.date,
      ];
      assert.deepEqual(
        mine.map(view),
        [
          ['Refund', 2000, 'CASH', null, 'Gate left unpainted', [issued.number], '411022', 1818, null, today],
          ['Deposit', 3000, 'BANK_TRANSFER', null, null, [], null, null, null, today],
          ['Payment', 5500, 'CHECK', '100234', null, [issued.number], '411022', 5000, today, today],
          ['Invoice', 11000, null, null, null, [issued.number], '411022', 10000, null, today],
        ],
        'newest first; a payment shows when it was refunded; an unapplied deposit has no tax split',
      );
      assert.deepEqual([mine[2].id, mine[3].id], [payment.id, taxed.id]);
      const sum = (rows, types) =>
        rows.filter((row) => types.includes(row.type)).reduce((total, row) => total + row.totalCents, 0);
      const count = (rows, types) => rows.filter((row) => types.includes(row.type)).length;
      assert.deepEqual(all.overview, {
        paid: { count: count(all.rows, ['Payment', 'Deposit']), cents: sum(all.rows, ['Payment', 'Deposit']) },
        refunded: { count: count(all.rows, ['Refund']), cents: sum(all.rows, ['Refund']) },
        invoiced: { count: count(all.rows, ['Invoice']), cents: sum(all.rows, ['Invoice']) },
        balanceCents: sum(all.rows, ['Invoice']) - sum(all.rows, ['Payment', 'Deposit']) + sum(all.rows, ['Refund']),
      });
      // 2026-10-20 (Growth and Cumulative): one point for the day, each figure the overview's; the type filter leaves the chart whole.
      const point = ({
        start,
        paidCents,
        refundedCents,
        invoicedCents,
        cumulativePaidCents,
        cumulativeInvoicedCents,
      }) => [start, paidCents, refundedCents, invoicedCents, cumulativePaidCents, cumulativeInvoicedCents];
      assert.deepEqual([all.chart.groupBy, all.chart.regrouped, all.chart.points.length], ['day', false, 1]);
      assert.deepEqual(point(all.chart.points[0]), [
        today,
        all.overview.paid.cents,
        all.overview.refunded.cents,
        all.overview.invoiced.cents,
        all.overview.paid.cents,
        all.overview.invoiced.cents,
      ]);
      const weekly = await ok('GET', `/reports/transactions?type=PAID&${range}&groupBy=week`);
      assert.deepEqual(
        [
          weekly.chart.groupBy,
          weekly.chart.points.length,
          weekly.chart.points[0].invoicedCents,
          weekly.chart.points[0].refundedCents,
        ],
        ['week', 1, all.overview.invoiced.cents, all.overview.refunded.cents],
      );
      assert.ok(
        weekly.chart.points[0].start <= today && weekly.chart.points[0].start > localDay(-7),
        'labelled by the first day of its week',
      );
      for (const [type, kinds] of [
        ['PAID', ['Payment', 'Deposit']],
        ['REFUNDED', ['Refund']],
        ['INVOICED', ['Invoice']],
      ]) {
        const filtered = await list(type);
        assert.deepEqual(
          [
            filtered.rows.every((row) => kinds.includes(row.type)),
            filtered.rows.filter((row) => row.clientId === kian.id).length,
            filtered.overview,
          ],
          [true, mine.filter((row) => kinds.includes(row.type)).length, all.overview],
          `${type}: the list narrows, the overview stays`,
        );
      }
      assert.equal(
        (await ok('GET', `/reports/transactions?from=${localDay(-1)}&to=${localDay(-1)}`)).rows.some(
          (row) => row.clientId === kian.id,
        ),
        false,
        'by entry date',
      );
      const file = await fetch(
        `${base}/reports/transactions/csv?${range}&type=PAID&columns=type,total,reference,paidLessTax,refundedOn`,
        { headers: { Origin: origin, Cookie: cookies.office } },
      );
      assert.deepEqual(
        [file.status, file.headers.get('content-disposition')],
        [200, 'attachment; filename="transaction-list.csv"'],
      );
      const lines = parseCsv(await file.text());
      assert.deepEqual(
        [lines[0], lines[1], lines.filter((line) => line[0] === `Kian ${suffix}`)],
        [
          ['Transaction list', `Entry date: ${today} to ${today}`, 'Asia/Kolkata', 'INR'],
          ['Client name', 'Type', 'Total', 'Reference / check #', 'Paid - tax', 'Refunded on'],
          [
            [`Kian ${suffix}`, 'Deposit', '30.00', '', '', ''],
            [`Kian ${suffix}`, 'Payment', '55.00', '100234', '50.00', today],
          ],
        ],
      );
      assert.deepEqual(
        await Promise.all(
          [`?from=${today}`, `?from=${today}&to=${localDay(-1)}`, '?type=VOIDED', '?clientId=x', '?groupBy=month'].map(
            async (query) => (await api('GET', `/reports/transactions${query}`)).status,
          ),
        ),
        [400, 400, 400, 400, 400],
      );
      assert.equal(
        (
          await fetch(`${base}/reports/transactions/csv?${range}&groupBy=week`, {
            headers: { Origin: origin, Cookie: cookies.office },
          })
        ).status,
        200,
        'the CSV takes the chart grouping and lists rows',
      );
      assert.equal(
        (
          await fetch(`${base}/reports/transactions/csv?columns=secret`, {
            headers: { Origin: origin, Cookie: cookies.admin },
          })
        ).status,
        400,
      );
      assert.deepEqual(
        await Promise.all(
          [cookies.noreports, cookies.ana, null].map(
            async (cookie) => (await api('GET', '/reports/transactions', undefined, cookie)).status,
          ),
        ),
        [403, 403, 401],
      );
      assert.deepEqual(
        (await ok('GET', '/reports/transactions', undefined, cookies.foreign)).rows,
        [],
        'another company sees only its own transactions',
      );
    },
  );
});
