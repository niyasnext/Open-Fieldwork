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
const password = `Client-export-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {};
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
  return {
    status: response.status,
    data,
    type: response.headers.get('content-type') ?? '',
    disposition: response.headers.get('content-disposition') ?? '',
  };
}
async function ok(method, path, body, cookie = cookies.admin) {
  const result = await api(method, path, body, cookie);
  assert.ok(
    result.status >= 200 && result.status < 300,
    `${method} ${path}: ${result.status} ${JSON.stringify(result.data).slice(0, 400)}`,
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
/** RFC 4180 reader for the export (quoted cells, doubled quotes, CRLF), without the byte-order mark. */
function parseCsv(text) {
  const rows = [];
  let row = [],
    cell = '',
    quoted = false;
  const source = text.replace(/^﻿/, '');
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\r' && source[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
// The import field each exported heading is read as (Created date is read but not imported).
const targets = {
  'Full name': 'name',
  Title: 'title',
  'First name': 'firstName',
  'Last name': 'lastName',
  'Company name': 'companyName',
  'Is company?': 'isCompany',
  Email: 'email',
  'Main phone': 'mainPhone',
  'Mobile phone': 'mobilePhone',
  'Home phone': 'homePhone',
  'Work phone': 'workPhone',
  Fax: 'faxPhone',
  'Other phone': 'otherPhone',
  'Billing street': 'billingStreet',
  Notes: 'notes',
  Tags: 'tags',
  'Lead source': 'leadSource',
  Archived: 'archived',
  'Quote follow-ups': 'quoteFollowups',
  'Invoice reminders': 'invoiceFollowups',
  'Visit and assessment reminders': 'appointmentReminders',
  'Job follow-ups': 'jobFollowUps',
  'Created date': 'ignore',
  'Property name': 'propertyName',
  Street: 'street',
  City: 'city',
  'Postal code': 'postalCode',
  'Access notes': 'accessNotes',
};
const importBody = (csv) => {
  const [headers, ...rows] = parseCsv(csv);
  return { headers, rows, mapping: headers.map((header) => targets[header] ?? 'customField') };
};

before(async () => {
  company = await db.company.create({
    data: { name: `Client export verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Client export receiver ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('ce-admin', 'ADMIN'),
    manager: await user('ce-manager', 'OFFICE'),
    field: await user('ce-field', 'FIELD'),
    receiver: await user('ce-receiver', 'ADMIN', other.id),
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
    if (server.exitCode !== null) throw new Error(`Client export API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client export API readiness failed: ${logs}`);
  for (const [name, value] of Object.entries(users)) cookies[name] = await login(value);
});

after(async () => {
  if (server && server.exitCode === null) {
    server.kill();
    await new Promise((resolve) => server.once('exit', resolve));
  }
  await db.$disconnect();
});

// Docs/features/client-import.md#client-export.
test('clients: exporting the client list', async (t) => {
  const tag = async (name) => ok('POST', '/tags', { name: `${name} ${suffix}` });
  const [gold, weekly] = [await tag('Gold'), await tag('Weekly')];
  const source = await ok('POST', '/lead-sources', { name: `Referral ${suffix}` });
  const gate = await ok('POST', '/custom-fields', { target: 'CLIENT', name: `Gate code ${suffix}`, valueType: 'TEXT' });
  const asha = await ok('POST', '/clients', {
    name: `Asha Rao ${suffix}`,
    email: `asha-${suffix}@example.invalid`,
    phone: '555 0100',
    billingAddress: '1 Example Road\nChennai 600001',
    notes: 'Prefers mornings, "side gate"',
    leadSourceId: source.id,
    tagIds: [gold.id, weekly.id],
    jobFollowUpsEnabled: false,
  });
  await ok('POST', `/clients/${asha.id}/properties`, {
    name: 'Home',
    address: '1 Example Road',
    city: 'Chennai',
    postalCode: '600001',
    accessNotes: 'Dog in the yard',
  });
  await ok('POST', `/clients/${asha.id}/properties`, { name: 'Shop', address: '22 Market Street', city: 'Chennai' });
  await ok('PUT', '/custom-fields/values', { entityType: 'CLIENT', entityId: asha.id, values: { [gate.id]: '4417' } });
  const bina = await ok('POST', '/clients', {
    name: `=Bina ${suffix}`,
    email: `bina-${suffix}@example.invalid`,
    tagIds: [gold.id],
  });
  const chen = await ok('POST', '/clients', { name: `Chen ${suffix}`, phone: '555 0199' });
  await db.client.update({ where: { id: chen.id }, data: { archived: true, archivedAt: new Date() } });
  const foreign = await db.client.create({ data: { companyId: other.id, name: `Elsewhere ${suffix}` } });

  await t.test('only administrators export, and only their company, with tags of their company', async () => {
    for (const [cookie, status] of [
      [cookies.manager, 403],
      [cookies.field, 403],
      [null, 401],
    ]) {
      assert.equal((await api('GET', '/client-exports/csv', undefined, cookie)).status, status);
      assert.equal((await api('GET', '/client-exports/vcard', undefined, cookie)).status, status);
    }
    assert.equal(
      (
        await api(
          'GET',
          `/client-exports/csv?tagIds=${(await db.tag.create({ data: { companyId: other.id, name: `Theirs ${suffix}`, normalizedName: `theirs ${suffix}` } })).id}`,
        )
      ).status,
      400,
      "another company's tag",
    );
    assert.equal((await api('GET', '/client-exports/csv?status=all')).status, 400, 'unknown filters');
    const theirs = await api('GET', '/client-exports/csv', undefined, cookies.receiver);
    assert.equal(theirs.status, 200);
    assert.deepEqual(
      parseCsv(theirs.data)
        .slice(1)
        .map((row) => row[0]),
      [foreign.name],
      'each company exports its own clients',
    );
  });

  let exported;
  await t.test('the CSV has a row per property, the import headings, custom fields and safe cells', async () => {
    const result = await api('GET', '/client-exports/csv');
    assert.deepEqual(
      [result.status, result.type, result.disposition],
      [200, 'text/csv; charset=utf-8', 'attachment; filename="clients.csv"'],
    );
    const raw = new Uint8Array(
      await (
        await fetch(`${base}/client-exports/csv`, { headers: { Origin: origin, Cookie: cookies.admin } })
      ).arrayBuffer(),
    );
    assert.deepEqual([...raw.slice(0, 3)], [0xef, 0xbb, 0xbf], 'a UTF-8 byte-order mark (text() drops it)');
    exported = result.data;
    const [headers, ...rows] = parseCsv(result.data);
    assert.deepEqual(headers, [...Object.keys(targets), gate.name]);
    const ours = rows.filter((row) => row[0].includes(suffix));
    assert.deepEqual(
      ours.map((row) => [row[0], row[23], row[24]]),
      [
        [`'=Bina ${suffix}`, '', ''],
        [asha.name, 'Home', '1 Example Road'],
        [asha.name, 'Shop', '22 Market Street'],
        [chen.name, '', ''],
      ],
      'by name; a formula is neutralised',
    );
    const home = ours[1];
    assert.deepEqual(home.slice(1, 6), ['', '', '', '', ''], 'a client with a single name has no name parts');
    assert.deepEqual(
      home.slice(8, 13),
      ['', '', '', '', ''],
      'only a main phone, so the other phone columns are empty',
    );
    // Job follow-ups follows the other communication settings.
    assert.deepEqual(
      [home[6], home[7], ...home.slice(13, 23)],
      [
        asha.email,
        '555 0100',
        '1 Example Road\nChennai 600001',
        'Prefers mornings, "side gate"',
        [gold.name, weekly.name].sort().join(', '),
        source.name,
        'FALSE',
        'TRUE',
        'TRUE',
        'TRUE',
        'FALSE',
        home[22],
      ],
    );
    assert.match(home[22], /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual([home[25], home[26], home[27], home[28]], ['Chennai', '600001', 'Dog in the yard', '4417']);
    assert.equal(ours[3][17], 'TRUE', 'archived clients are included and marked');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'client_export.downloaded' },
      orderBy: { createdAt: 'desc' },
    });
    assert.deepEqual(
      [audit.metadata.format, audit.metadata.clients, audit.metadata.rows, audit.actorId],
      ['CSV', 3, 4, users.admin.id],
    );
  });

  await t.test('choosing tags exports only the clients with every one of them', async () => {
    const both = parseCsv((await api('GET', `/client-exports/csv?tagIds=${gold.id},${weekly.id}`)).data)
      .slice(1)
      .map((row) => row[0]);
    assert.deepEqual([...new Set(both)], [asha.name]);
    const goldOnly = parseCsv((await api('GET', `/client-exports/csv?tagIds=${gold.id}`)).data)
      .slice(1)
      .map((row) => row[0]);
    assert.deepEqual([...new Set(goldOnly)], [`'=Bina ${suffix}`, asha.name]);
  });

  await t.test('the vCard has a card per client with name, contact details, addresses, tags and notes', async () => {
    const result = await api('GET', `/client-exports/vcard?tagIds=${gold.id}`);
    assert.deepEqual(
      [result.status, result.type, result.disposition],
      [200, 'text/vcard; charset=utf-8', 'attachment; filename="clients.vcf"'],
    );
    const cards = result.data.split('END:VCARD\r\n').filter(Boolean);
    assert.equal(cards.length, 2);
    const card = cards.find((text) => text.includes(`FN:Asha Rao ${suffix}`));
    for (const line of [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `N:${suffix};Asha Rao;;;`,
      `EMAIL;TYPE=INTERNET:${asha.email}`,
      'TEL;TYPE=VOICE:555 0100',
      'ADR;TYPE=POSTAL:;;1 Example Road\\nChennai 600001;;;;',
      'ADR:;;1 Example Road;Chennai;;600001;',
      'ADR:;;22 Market Street;Chennai;;;',
      'NOTE:Prefers mornings\\, "side gate"',
    ])
      assert.ok(card.split('\r\n').includes(line), `${line} in ${card}`);
    assert.match(card, /CATEGORIES:Gold [0-9a-f]{8},Weekly [0-9a-f]{8}/);
    assert.ok(
      result.data.split('\r\n').every((line) => Buffer.byteLength(line) <= 75),
      'lines are folded at 75 octets',
    );
  });

  await t.test(
    'an export imports again: into the same company it matches every client, into another it recreates them',
    async () => {
      const own = await ok('POST', '/client-imports/preview', importBody(exported));
      const mine = own.items.filter((item) => item.name?.includes(suffix));
      assert.deepEqual(
        mine.map((item) => item.name),
        [bina.name, asha.name, asha.name, chen.name],
        'without the apostrophe that the export puts before a formula',
      );
      assert.ok(
        mine.every((item) => item.status === 'EXISTING_CLIENT'),
        JSON.stringify(mine.map((item) => [item.name, item.status, item.errors])),
      );
      assert.ok(
        mine.every((item) => item.property !== 'NEW'),
        'no property is new',
      );
      // The receiving company has the same lead source; the import creates the tags and the text field.
      await ok('POST', '/lead-sources', { name: `Referral ${suffix}` }, cookies.receiver);
      const body = importBody(exported);
      const subset = { ...body, rows: body.rows.filter((row) => row[0].includes(suffix)) };
      const preview = await ok('POST', '/client-imports/preview', subset, cookies.receiver);
      assert.deepEqual([preview.summary.newClients, preview.summary.newProperties, preview.summary.invalid], [3, 2, 0]);
      await ok('POST', '/client-imports', { ...subset, previewToken: preview.previewToken }, cookies.receiver);
      const again = parseCsv((await api('GET', '/client-exports/csv', undefined, cookies.receiver)).data);
      // The created date is the day each company created the client; it is left out by name.
      const created = again[0].indexOf('Created date');
      assert.ok(created > 0);
      const strip = (rows) =>
        rows
          .filter((row) => row[0].includes(suffix) && !row[0].startsWith('Elsewhere'))
          .map((row) => row.filter((_, index) => index !== created));
      assert.deepEqual(
        strip(again.slice(1)),
        strip(subset.rows),
        'the re-export matches what was imported (created dates aside)',
      );
    },
  );

  await t.test('an exported client without an email is found again by any of its phones', async () => {
    const dev = await ok('POST', '/clients', {
      name: `Dev ${suffix}`,
      phone: '+44 20 7946 0001',
      phoneType: 'WORK',
      otherPhones: [{ number: '+44 7700 900001', type: 'MOBILE', receivesMessages: false }],
    });
    const body = importBody((await api('GET', '/client-exports/csv')).data);
    const subset = { ...body, rows: body.rows.filter((row) => row[0] === dev.name) };
    const own = await ok('POST', '/client-imports/preview', subset);
    assert.deepEqual(
      own.items.map((item) => [item.name, item.status]),
      [[dev.name, 'EXISTING_CLIENT']],
    );
    const theirs = await ok('POST', '/client-imports/preview', subset, cookies.receiver);
    await ok('POST', '/client-imports', { ...subset, previewToken: theirs.previewToken }, cookies.receiver);
    const copy = await db.client.findFirstOrThrow({ where: { companyId: other.id, name: dev.name } });
    assert.deepEqual(
      [copy.phone, copy.otherPhones.map((phone) => phone.number)],
      ['+44 7700 900001', ['+44 20 7946 0001']],
      'a spreadsheet lists the mobile phone first, and no phone keeps an apostrophe',
    );
  });
});
