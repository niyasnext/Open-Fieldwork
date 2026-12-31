import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// A record shown inside another view follows its own permission: areas that are off, clients of assigned work, prices,
// other people's time and expenses.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Access-rules-${randomUUID()}`;
const root = `http://127.0.0.1:${process.env.PORT}`,
  base = `${root}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  worker;
const users = {},
  cookies = {},
  // The records of one client, one or more in every area, by the path segment before their id.
  ids = {},
  // For each area, what tells its records apart: titles, line items and notes.
  marks = { requests: [], quotes: [], jobs: [], invoices: [] };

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
  return { status: response.status, data, text };
}
async function ok(method, path, body, cookie = cookies.admin) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${result.text.slice(0, 400)}`,
  );
  return result.data;
}
// Hours before and after a fixed day.
const hours = (count) => new Date(Date.UTC(2026, 9, 5) + count * 3_600_000).toISOString();

/** An office user with everything a Manager has, except for `changes`. */
async function officeUser(key, changes) {
  users[key] = await db.user.create({
    data: {
      name: `access-${key}`,
      role: 'OFFICE',
      companyId: company.id,
      passwordHash: users.admin.passwordHash,
      email: `access-${key}-${suffix}@example.invalid`,
    },
  });
  const { presets } = await ok('GET', `/users/${users[key].id}/permissions`);
  await ok('PUT', `/users/${users[key].id}/permissions`, { permissions: { ...presets.MANAGER, ...changes } });
  cookies[key] = await login(users[key]);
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

before(async () => {
  company = await db.company.create({
    data: { name: `Access rules ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  users.admin = await db.user.create({
    data: {
      name: 'access-admin',
      role: 'ADMIN',
      companyId: company.id,
      passwordHash,
      email: `access-admin-${suffix}@example.invalid`,
    },
  });
  server = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, MAIL_MODE: 'disabled' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  for (const stream of [server.stdout, server.stderr])
    stream.on('data', (chunk) => {
      logs += chunk.toString();
    });
  let ready = false;
  for (let attempt = 0; attempt < 240 && !ready; attempt++) {
    if (server.exitCode !== null) throw new Error(`Access rules API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Access rules API readiness failed: ${logs}`);
  cookies.admin = await login(users.admin);
  process.env.MAIL_MODE = 'local';
  const { CommunicationsService } = require('../../apps/api/dist/communications/communications.service.js');
  const { DocumentsService } = require('../../apps/api/dist/documents/documents.service.js');
  worker = new CommunicationsService(
    db,
    { config: { enabled: true }, deliver: async () => ({ destination: 'TEST_CAPTURE' }) },
    undefined,
    undefined,
    new DocumentsService(db),
  );
  await seed();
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

async function seed() {
  const title = (word) => `Marked ${word} ${suffix}`;
  const line = (word, unitPriceCents) => [{ name: `Marked ${word} line ${suffix}`, quantity: 1, unitPriceCents }];
  const mark = (area, segment, record, ...texts) => {
    ids[segment] = record.id;
    marks[area].push(...texts);
    return record;
  };
  const reminders = await ok('GET', '/reminder-settings');
  const rules = (list) => list.map((rule) => ({ ...rule, enabled: true }));
  await ok('PATCH', '/reminder-settings', {
    version: reminders.version,
    quoteRules: rules(reminders.quoteRules),
    invoiceRules: rules(reminders.invoiceRules),
  });
  const client = await ok('POST', '/clients', { name: `Client ${suffix}`, email: `client-${suffix}@example.invalid` });
  ids.clients = client.id;
  const property = await ok('POST', `/clients/${client.id}/properties`, { name: 'Home', address: '7 Synthetic Way' });
  ids.properties = property.id;
  const place = { clientId: client.id, propertyId: property.id };
  const request = mark(
    'requests',
    'requests',
    await ok('POST', '/requests', { ...place, title: title('request') }),
    title('request'),
  );
  mark(
    'requests',
    'assessments',
    await ok('POST', `/requests/${request.id}/assessment`, {
      startAt: hours(24),
      endAt: hours(25),
      assignedUserIds: [],
    }),
  );
  // One piece of work, step by step; each step gets its own title and items.
  const quote = await ok('POST', `/requests/${request.id}/convert`, { target: 'quote' });
  await ok('PATCH', `/quotes/${quote.id}`, { ...place, title: title('quote'), lineItems: line('quote', 7654321) });
  mark('quotes', 'quotes', quote, title('quote'), `Marked quote line ${suffix}`);
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
  await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
  mark(
    'quotes',
    'deposits',
    await ok('POST', `/quotes/${quote.id}/deposits`, {
      amountCents: 1919191,
      method: 'CASH',
      idempotencyKey: randomUUID(),
    }),
  );
  const job = await ok('POST', `/quotes/${quote.id}/convert`, {});
  await ok('PATCH', `/jobs/${job.id}`, { title: title('job'), lineItems: line('job', 2828282) });
  mark('jobs', 'jobs', job, title('job'), `Marked job line ${suffix}`);
  mark(
    'jobs',
    'visits',
    await ok('POST', `/jobs/${job.id}/visits`, { startAt: hours(26), endAt: hours(27), assignedUserIds: [] }),
  );
  // A closed job that still has to be invoiced.
  const closed = await ok('POST', '/jobs', { ...place, title: title('job'), lineItems: line('job', 2828282) });
  await ok('POST', `/jobs/${closed.id}/complete`, {});
  ids['invoicing-reminders'] = (await ok('GET', '/invoicing-reminders')).items[0].id;
  const invoice = await ok('POST', `/jobs/${job.id}/invoice`, {});
  await ok('PATCH', `/invoices/${invoice.id}`, {
    ...place,
    title: title('invoice'),
    lineItems: line('invoice', 4826039),
  });
  mark('invoices', 'invoices', invoice, title('invoice'), `Marked invoice line ${suffix}`);
  await ok('POST', `/invoices/${invoice.id}/issue`, {});
  mark(
    'invoices',
    'payments',
    (
      await ok('POST', `/invoices/${invoice.id}/payments`, {
        amountCents: 100000,
        method: 'CASH',
        idempotencyKey: randomUUID(),
      })
    ).payment,
  );
  const note = async (area, entityType, entityId) => {
    const body = `Marked ${entityType} note ${suffix}`;
    ids.notes = (await ok('POST', '/notes', { entityType, entityId, body })).id;
    marks[area].push(body);
  };
  await note('requests', 'REQUEST', request.id);
  await note('quotes', 'QUOTE', quote.id);
  await note('jobs', 'JOB', job.id);
  await note('invoices', 'INVOICE', invoice.id);
  const entry = await ok('POST', '/time-entries', {
    userId: users.admin.id,
    jobId: job.id,
    startedAt: hours(-3),
    endedAt: hours(-2),
  });
  ids['time-entries'] = entry.id;
  const expense = await ok('POST', '/expenses', {
    name: `Fuel ${suffix}`,
    jobId: job.id,
    amountCents: 1200,
    expenseDate: hours(-24).slice(0, 10),
    idempotencyKey: randomUUID(),
  });
  ids.expenses = expense.id;
  const task = await ok('POST', '/schedule-tasks', {
    title: `Task ${suffix}`,
    clientId: client.id,
    startAt: hours(28),
    endAt: hours(29),
    assignedUserIds: [],
  });
  ids['schedule-tasks'] = task.id;
  await ok('POST', `/jobs/${job.id}/follow-ups`, { survey: true });
  for (const event of await db.outboxEvent.findMany({ where: { companyId: company.id } }))
    await worker.runOnce(new Date(Math.max(Date.now(), event.availableAt.getTime()) + 1000), event.id);
}
/** The path of every documented GET. */
async function documentedReads() {
  const document = await (await fetch(`${root}/api/docs-json`)).json();
  return Object.keys(document.paths)
    .filter((path) => document.paths[path].get)
    .map((path) => path.replace(/^\/api\/v1/, ''));
}
/** A documented path with these records' ids; an id the seed does not have is a well-formed unknown one. */
const concrete = (template) => {
  const parts = template.split('/');
  return parts
    .map((part, index) =>
      /^\{.+\}$/.test(part) ? (ids[parts[index - 1]] ?? `c${randomUUID().replaceAll('-', '').slice(0, 24)}`) : part,
    )
    .join('/');
};

test('records inside other views follow their own permission', async (t) => {
  await t.test('no route shows the records of an area that is off', async () => {
    const paths = await documentedReads();
    // A record names the one it comes from or belongs to by number and title, and invoicing names the jobs to
    // invoice; nothing else of those shows.
    const named = {
      quotes: ['/jobs/{id}'],
      jobs: [
        '/quotes/{id}',
        '/invoices/{id}',
        '/time-entries',
        '/time-entries/{id}/history',
        '/expenses',
        '/expenses/{id}',
        '/reports/timesheets',
        '/reports/timesheets/csv',
        '/invoicing-options',
        '/invoicing-reminders',
        '/invoicing-reminders/{id}',
        '/invoice-batches/options',
      ],
    };
    const shown = [];
    for (const area of Object.keys(marks)) {
      // Notes follow the areas the user can view.
      await officeUser(`no-${area}`, {
        [area]: 'NONE',
        notes: 'RECORDS',
        ...(area === 'jobs' ? { jobCosting: false } : {}),
      });
      for (const path of paths) {
        const result = await api('GET', concrete(path), undefined, cookies[`no-${area}`]);
        const found = marks[area].filter(
          (value) => result.text.includes(value) && !(named[area]?.includes(path) && value === marks[area][0]),
        );
        if (found.length) shown.push(`${area} off: GET ${path} ${found.join(', ')}`);
      }
    }
    assert.deepEqual(shown, []);
  });

  await t.test('without Show pricing no answer states an amount, in numbers or in text', async () => {
    await officeUser('no-prices', { showPricing: false });
    const amounts = [7654321, 1919191, 2828282, 4826039];
    const texts = [
      ...amounts.map((cents) => `"${cents}"|:${cents}\\b`),
      ...amounts.map((cents) => (cents / 100).toLocaleString('en', { minimumFractionDigits: 2 }).replace('.', '\\.')),
    ];
    const paths = (await documentedReads()).map(concrete);
    // Every email of the client, not only one.
    const emails = (await ok('GET', `/clients/${ids.clients}/communications`)).items;
    assert.ok(emails.length >= 4, 'quote, invoice, receipt and follow-up emails');
    const stated = [];
    for (const path of [...paths, ...emails.map((item) => `/clients/${ids.clients}/communications/${item.id}`)]) {
      const result = await api('GET', path, undefined, cookies['no-prices']);
      const found = texts.filter((value) => new RegExp(value).test(result.text));
      if (found.length) stated.push(`GET ${path} ${found.join(' ')}`);
    }
    assert.deepEqual(stated, []);
    // The filled message of a quote or invoice states its total, so previewing one needs prices too.
    for (const [kind, documentId] of [
      ['QUOTE', ids.quotes],
      ['INVOICE', ids.invoices],
    ]) {
      assert.equal((await api('POST', '/email-templates/preview', { kind, documentId })).status, 201);
      const refused = await api('POST', '/email-templates/preview', { kind, documentId }, cookies['no-prices']);
      assert.deepEqual([refused.status, refused.data.message], [403, 'Show pricing permission required'], kind);
    }
  });

  await t.test(
    'a client’s emails follow the area each one is about, in the list, one by one and in the report',
    async () => {
      const all = (await ok('GET', `/clients/${ids.clients}/communications`)).items;
      const about = { quotes: ['QUOTE'], jobs: ['JOB'], invoices: ['INVOICE'] };
      for (const [area, kinds] of Object.entries(about)) {
        const cookie = cookies[`no-${area}`];
        const hidden = all.filter((item) => kinds.includes(item.reference.kind)),
          kept = all.filter((item) => !hidden.includes(item));
        assert.ok(hidden.length && kept.length, area);
        const list = await ok('GET', `/clients/${ids.clients}/communications`, undefined, cookie);
        assert.deepEqual(
          list.items.map((item) => item.id),
          kept.map((item) => item.id),
          area,
        );
        assert.ok(!kinds.includes(list.lastSent.reference.kind));
        const report = await ok('GET', '/reports/client-communications', undefined, cookie);
        assert.deepEqual(report.rows.map((row) => row.id).sort(), kept.map((item) => item.id).sort());
        for (const item of all)
          assert.equal(
            (await api('GET', `/clients/${ids.clients}/communications/${item.id}`, undefined, cookie)).status,
            hidden.includes(item) ? 404 : 200,
            `${area} off: ${item.type}`,
          );
      }
      // Without prices the emails are listed; the text of those that state amounts is not.
      const list = await ok('GET', `/clients/${ids.clients}/communications`, undefined, cookies['no-prices']);
      assert.equal(list.items.length, all.length);
      for (const item of all) {
        const own = ['JOB', 'REQUEST'].includes(item.reference.kind);
        const one = await ok(
          'GET',
          `/clients/${ids.clients}/communications/${item.id}`,
          undefined,
          cookies['no-prices'],
        );
        assert.deepEqual([one.hasCopy, !!one.email], [own && item.hasCopy, own && item.hasCopy], item.type);
      }
    },
  );

  await t.test('the files listed for a client are the files the person may open', async () => {
    const attach = (data) =>
      db.attachment.create({
        data: {
          companyId: company.id,
          uploadedById: users.admin.id,
          objectKey: `${company.id}/${randomUUID()}`,
          contentType: 'image/png',
          size: 10,
          status: 'READY',
          completedAt: new Date(),
          ...data,
        },
      });
    const files = { client: await attach({ fileName: 'client.png', clientId: ids.clients }) };
    files.job = await attach({ fileName: 'job.png', jobId: ids.jobs });
    for (const [name, entityType, entityId] of [
      ['clientNote', 'CLIENT', ids.clients],
      ['requestNote', 'REQUEST', ids.requests],
      ['quoteNote', 'QUOTE', ids.quotes],
      ['jobNote', 'JOB', ids.jobs],
      ['invoiceNote', 'INVOICE', ids.invoices],
    ]) {
      const note = await ok('POST', '/notes', { entityType, entityId, body: `File on ${name}` });
      files[name] = await attach({ fileName: `${name}.png`, noteId: note.id });
    }
    await officeUser('job-notes', { notes: 'JOBS' });
    await officeUser('no-jobs-all-notes', { jobs: 'NONE', jobCosting: false, notes: 'VIEW_ALL' });
    const every = Object.keys(files);
    const expected = {
      admin: every,
      'job-notes': ['client', 'job', 'jobNote'],
      'no-requests': every.filter((name) => name !== 'requestNote'),
      'no-quotes': every.filter((name) => name !== 'quoteNote'),
      'no-jobs': every.filter((name) => !name.startsWith('job')),
      'no-invoices': every.filter((name) => name !== 'invoiceNote'),
      'no-jobs-all-notes': every.filter((name) => !name.startsWith('job')),
    };
    for (const [key, names] of Object.entries(expected)) {
      const listed = (await ok('GET', `/clients/${ids.clients}/files`, undefined, cookies[key])).items;
      assert.deepEqual(listed.map((item) => item.fileName.replace('.png', '')).sort(), [...names].sort(), key);
      for (const [name, file] of Object.entries(files)) {
        const open = await api('GET', `/attachments/${file.id}/download`, undefined, cookies[key]);
        assert.equal(open.status, names.includes(name) ? 200 : 403, `${key} opens ${name}`);
        if (names.includes(name)) continue;
        const zip = await api(
          'POST',
          `/clients/${ids.clients}/files/download`,
          { files: [{ kind: 'ATTACHMENT', id: file.id }] },
          cookies[key],
        );
        assert.equal(zip.status, 404, `${key} downloads ${name}`);
      }
    }
    ids.files = files;
  });

  await t.test('without the client list, only the clients of assigned work have notes, files and fields', async () => {
    const { menu } = (await ok('GET', `/users/${users['job-notes'].id}/permissions`)).presets.MANAGER;
    await officeUser('assigned', { menu: { ...menu, clients: false } });
    const cookie = cookies.assigned;
    const own = await ok('POST', '/clients', { name: `Own client ${suffix}` });
    const job = await ok('POST', '/jobs', {
      clientId: own.id,
      title: `Own job ${suffix}`,
      lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 100 }],
    });
    await ok('POST', `/jobs/${job.id}/visits`, {
      startAt: hours(30),
      endAt: hours(31),
      assignedUserIds: [users.assigned.id],
    });
    const gate = 'The gate code is 2468';
    const note = await ok('POST', '/notes', { entityType: 'CLIENT', entityId: ids.clients, body: gate });
    const query = (entityType, entityId) => `entityType=${entityType}&entityId=${entityId}`;
    const file = ids.files.client.id,
      noteFile = ids.files.clientNote.id;
    const attempts = [
      ['GET', `/clients/${ids.clients}`],
      ['GET', `/properties/${ids.properties}`],
      ['GET', `/notes?${query('CLIENT', ids.clients)}`],
      ['GET', `/notes/mentionable?${query('CLIENT', ids.clients)}`],
      ['POST', '/notes', { entityType: 'CLIENT', entityId: ids.clients, body: 'Hello' }],
      ['PATCH', `/notes/${note.id}`, { body: 'Changed' }],
      ['DELETE', `/notes/${note.id}`],
      ['POST', `/notes/${note.id}/attachments`, { fileName: 'a.png', contentType: 'image/png', size: 10 }],
      ['GET', `/custom-fields/values?${query('CLIENT', ids.clients)}`],
      ['GET', `/custom-fields/values?${query('PROPERTY', ids.properties)}`],
      ['PUT', '/custom-fields/values', { entityType: 'CLIENT', entityId: ids.clients, values: {} }],
      ['PUT', '/custom-fields/values', { entityType: 'PROPERTY', entityId: ids.properties, values: {} }],
      ['GET', `/attachments/${file}/download`],
      ['POST', `/attachments/${file}/complete`],
      ['GET', `/attachments/${noteFile}/download`],
      ['POST', '/item-images/copy', { kind: 'ATTACHMENT', id: file }],
      ['POST', '/item-images/copy', { kind: 'ATTACHMENT', id: noteFile }],
    ];
    for (const [method, path, body] of attempts)
      assert.equal((await api(method, path, body, cookie)).status, 404, `${method} ${path}`);
    assert.equal((await db.note.findUniqueOrThrow({ where: { id: note.id } })).body, gate);
    // The same requests work for the client of their own work.
    await ok('GET', `/notes?${query('CLIENT', own.id)}`, undefined, cookie);
    await ok('GET', `/custom-fields/values?${query('CLIENT', own.id)}`, undefined, cookie);
    const mine = await ok('POST', '/notes', { entityType: 'CLIENT', entityId: own.id, body: 'Call first' }, cookie);
    await ok('PATCH', `/notes/${mine.id}`, { body: 'Call an hour before' }, cookie);
    // A client's notes that show on its quotes and jobs stay with the client too, and nobody is mentioned on a note
    // they cannot read.
    const linked = (await ok('GET', `/notes?${query('QUOTE', ids.quotes)}`)).linked.map((row) => row.body);
    assert.ok(linked.includes(gate));
    const shown = await ok('GET', `/notes?${query('QUOTE', ids.quotes)}`, undefined, cookie);
    assert.ok(!shown.linked.some((row) => row.clientId));
    const people = async (clientId) =>
      (await ok('GET', `/notes/mentionable?${query('CLIENT', clientId)}`)).map((person) => person.id);
    assert.deepEqual(
      [(await people(ids.clients)).includes(users.assigned.id), (await people(own.id)).includes(users.assigned.id)],
      [false, true],
    );
  });

  await t.test('a job shows time, expenses and wages by the person’s own levels', async () => {
    await officeUser('own-records', { timesheets: 'OWN', expenses: 'OWN', jobCosting: false });
    await officeUser('no-expenses', { expenses: 'NONE', jobCosting: false });
    const mine = await ok(
      'POST',
      '/time-entries',
      { userId: users['own-records'].id, jobId: ids.jobs, startedAt: hours(-6), endedAt: hours(-5) },
      cookies['own-records'],
    );
    const bought = await ok(
      'POST',
      '/expenses',
      {
        name: `Gloves ${suffix}`,
        jobId: ids.jobs,
        amountCents: 700,
        expenseDate: hours(-24).slice(0, 10),
        idempotencyKey: randomUUID(),
      },
      cookies['own-records'],
    );
    const view = async (key) => {
      const job = await ok('GET', `/jobs/${ids.jobs}`, undefined, cookies[key]);
      return [
        job.timeEntries.map((row) => row.id).sort(),
        job.expenses.map((row) => row.id).sort(),
        job.timeEntries.every((row) => 'hourlyCostCents' in row),
      ];
    };
    const time = [ids['time-entries'], mine.id].sort(),
      expenses = [ids.expenses, bought.id].sort();
    assert.deepEqual(await view('admin'), [time, expenses, true]);
    assert.deepEqual(await view('own-records'), [[mine.id], [bought.id], false]);
    assert.deepEqual(await view('no-expenses'), [time, [], false]);
    // With invoices off a job names the invoice it is billed on by number only.
    const invoice = await ok('GET', `/invoices/${ids.invoices}`);
    const job = await ok('GET', `/jobs/${ids.jobs}`, undefined, cookies['no-invoices']);
    assert.deepEqual([job.invoices, job.invoice], [[], { id: invoice.id, number: invoice.number }]);
  });

  await t.test('approved time is changed by people who manage everyone’s time', async () => {
    const entry = await ok(
      'POST',
      '/time-entries',
      { userId: users['own-records'].id, startedAt: hours(-9), endedAt: hours(-8) },
      cookies['own-records'],
    );
    const longer = (version) => ({ version, endedAt: hours(-7) });
    await ok('POST', '/timesheets/approve', {
      userIds: [users['own-records'].id],
      throughDate: hours(24).slice(0, 10),
      idempotencyKey: randomUUID(),
    });
    const approved = await db.timeEntry.findUniqueOrThrow({ where: { id: entry.id } });
    assert.equal(approved.status, 'APPROVED');
    const listed = (await ok('GET', '/time-entries', undefined, cookies['own-records'])).find(
      (row) => row.id === entry.id,
    );
    assert.deepEqual([listed.canEdit, listed.canDelete], [false, false]);
    assert.equal(
      (await api('PATCH', `/time-entries/${entry.id}`, longer(approved.version), cookies['own-records'])).status,
      403,
    );
    await ok('PATCH', `/time-entries/${entry.id}`, longer(approved.version), cookies['no-expenses']);
  });

  await t.test('recent activity on the home page says what happened, by the person’s permissions', async () => {
    const balance = await ok('POST', `/clients/${ids.clients}/initial-balances`, {
      amountCents: 4321,
      idempotencyKey: randomUUID(),
    });
    assert.ok(balance.billing.outstandingCents);
    const recent = async (key) => (await ok('GET', '/dashboard', undefined, cookies[key])).recentActivity;
    const about = (rows) => rows.map((row) => row.entityType);
    const seen = await recent('admin');
    assert.ok(seen.some((row) => row.action === 'client.initial_balance_set'));
    assert.ok(seen.every((row) => !('metadata' in row)));
    assert.ok(!(await recent('no-invoices')).some((row) => row.action === 'client.initial_balance_set'));
    const own = await recent('own-records');
    assert.equal(own.length, 8, 'other entries take the free places');
    assert.ok(!about(own).some((type) => ['timeEntry', 'expense'].includes(type)));
  });

  await t.test('an opening balance is set without invoices; the billing answer needs them', async () => {
    const other = await ok('POST', '/clients', { name: `Opening ${suffix}` });
    const set = await ok(
      'POST',
      `/clients/${other.id}/initial-balances`,
      { amountCents: 900, idempotencyKey: randomUUID() },
      cookies['no-invoices'],
    );
    assert.deepEqual([set.initialBalance.amountCents, 'billing' in set], [900, false]);
    const removed = await ok(
      'DELETE',
      `/clients/${other.id}/initial-balances/${set.initialBalance.id}`,
      undefined,
      cookies['no-invoices'],
    );
    assert.ok(!('billing' in removed));
  });

  await t.test('insights keep their totals; clients with balances need invoices and the client list', async () => {
    const cashflow = async (key) => (await ok('GET', '/insights/cashflow', undefined, cookies[key])).receivables;
    const full = await cashflow('admin');
    assert.ok(full.top.length && full.totalCents > 0);
    for (const key of ['no-invoices', 'assigned']) assert.deepEqual(await cashflow(key), { ...full, top: null }, key);
  });
});
