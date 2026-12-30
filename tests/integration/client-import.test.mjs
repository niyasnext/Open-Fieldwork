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
const password = `Client-import-verification-${randomUUID()}`;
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
    data: { name: `Client import verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Client import isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('ci-admin', 'ADMIN'),
    user('ci-office', 'OFFICE'),
    user('ci-field', 'FIELD'),
    user('ci-outsider', 'ADMIN', foreign.id),
    user('ci-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Client import API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Client import API readiness failed: ${logs}`);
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
  await db.$disconnect();
});

const headers = [
  'First name',
  'Last name',
  'Company',
  'Is Company?',
  'Email',
  'Main Phone',
  'Mobile Phone',
  'Street',
  'City',
  'Postal Code',
  'Billing Street',
  'Tags',
  'Lead Source',
  'Archived',
  'Gate code',
  'Title',
];
const mapping = [
  'firstName',
  'lastName',
  'companyName',
  'isCompany',
  'email',
  'mainPhone',
  'mobilePhone',
  'street',
  'city',
  'postalCode',
  'billingStreet',
  'tags',
  'leadSource',
  'archived',
  'customField',
  'ignore',
];
const row = (values) => headers.map((header) => values[header] ?? '');
const preview = (body, cookie = adminCookie) =>
  api('POST', '/client-imports/preview', { headers, mapping, ...body }, cookie);
const run = (body, cookie = adminCookie) => api('POST', '/client-imports', { headers, mapping, ...body }, cookie);
let source;

test('client spreadsheet import', async (t) => {
  const rows = [
    row({
      'First name': 'Meera',
      'Last name': `Sharma ${suffix}`,
      Email: `meera-${suffix}@example.invalid`,
      'Main Phone': '90000 11111',
      'Mobile Phone': '90000 22222',
      Street: '18 Garden Avenue',
      City: 'Chennai',
      'Postal Code': '600001',
      'Billing Street': 'PO Box 4',
      Tags: `VIP ${suffix}, Garden ${suffix}`,
      'Lead Source': `Flyer ${suffix}`,
      'Gate code': '4417#',
      Title: 'Ms',
    }),
    row({
      'First name': 'meera',
      'Last name': `sharma ${suffix}`,
      Email: `MEERA-${suffix}@example.invalid`,
      'Main Phone': '90000 11111',
      Street: '4 Lake Lane',
      City: 'Chennai',
      'Postal Code': '600002',
    }),
    row({
      'First name': 'Meera',
      'Last name': `Sharma ${suffix}`,
      Email: `meera-${suffix}@example.invalid`,
      Street: '18 garden avenue',
      City: 'CHENNAI',
      'Postal Code': '600001',
    }),
    row({}),
    row({
      Company: `Cedar Clinic ${suffix}`,
      'Is Company?': 'TRUE',
      'First name': 'Asha',
      Email: `office-${suffix}@example.invalid`,
      Street: '40 West Road',
      City: 'Chennai',
      Archived: 'yes',
    }),
    row({ 'First name': `Ben ${suffix}`, City: 'Pune' }),
    row({ 'First name': `Bad ${suffix}`, Email: 'not-an-email', Archived: 'maybe' }),
    row({ 'First name': `Lead ${suffix}`, 'Lead Source': 'Billboard' }),
    row({ Email: `nobody-${suffix}@example.invalid` }),
  ];
  let checked;
  await t.test(
    'administrators preview: rows are validated, repeated clients grouped and duplicate properties found',
    async () => {
      source = await ok('POST', '/lead-sources', { name: `Flyer ${suffix}` });
      assert.equal((await preview({ rows }, officeCookie)).status, 403, 'administrators only');
      assert.equal((await preview({ rows }, fieldCookie)).status, 403);
      const result = await preview({ rows });
      assert.equal(result.status, 201, JSON.stringify(result.data));
      checked = result.data;
      assert.deepEqual(
        { ...checked.summary, newTags: [...checked.summary.newTags].sort() },
        {
          rows: 8,
          valid: 5,
          invalid: 3,
          newClients: 3,
          existingClients: 0,
          newProperties: 3,
          duplicateProperties: 1,
          newTags: [`Garden ${suffix}`, `VIP ${suffix}`],
          newCustomFields: ['Gate code'],
          openingBalances: 0,
          openingBalanceCents: 0,
        },
      );
      assert.deepEqual(
        checked.items.map((item) => [item.line, item.status, item.property]),
        [
          [2, 'NEW_CLIENT', 'NEW'],
          [3, 'SAME_CLIENT', 'NEW'],
          [4, 'SAME_CLIENT', 'DUPLICATE'],
          [6, 'NEW_CLIENT', 'NEW'],
          [7, 'NEW_CLIENT', 'NONE'],
          [8, 'INVALID', 'NONE'],
          [9, 'INVALID', 'NONE'],
          [10, 'INVALID', 'NONE'],
        ],
        'the blank row 5 is skipped but keeps its number',
      );
      assert.deepEqual(
        checked.items[5].errors.map((error) => error.column),
        ['Email', 'Archived'],
      );
      assert.match(checked.items[6].errors[0].message, /no lead source “Billboard”/);
      assert.equal(checked.items[7].errors[0].message, 'Add a name, first name, last name or company name.');
      assert.deepEqual(checked.items[4].warnings, ['No street address, so no property is created for this row.']);
      assert.deepEqual(
        checked.items[2].warnings,
        ["The client details differ from row 2; that row's details are used.", 'Same property as row 2.'],
        'row 4 has no phone or billing street',
      );
      assert.match(checked.items[1].warnings[0], /differ from row 2/, 'a repeated row with other details is flagged');
      assert.equal(checked.items[3].name, `Cedar Clinic ${suffix}`);
    },
  );

  await t.test('importing needs the preview and a decision about invalid rows; a changed file is refused', async () => {
    assert.equal((await run({ rows })).status, 400, 'preview first');
    assert.equal(
      (await run({ rows, previewToken: checked.previewToken })).status,
      400,
      'invalid rows need skipInvalid',
    );
    const changed = rows.map((cells) => [...cells]);
    changed[5][0] = `Benjamin ${suffix}`;
    assert.equal((await run({ rows: changed, previewToken: checked.previewToken, skipInvalid: true })).status, 409);
    for (const [label, body] of [
      ['duplicate target', { mapping: mapping.map((target) => (target === 'lastName' ? 'firstName' : target)) }],
      [
        'no name column',
        {
          mapping: mapping.map((target) =>
            ['firstName', 'lastName', 'companyName'].includes(target) ? 'ignore' : target,
          ),
        },
      ],
      ['mapping length', { mapping: mapping.slice(1) }],
    ])
      assert.equal((await preview({ rows, ...body })).status, 400, label);
  });

  await t.test('importing the valid rows creates clients, properties, tags and text fields in one go', async () => {
    const done = await run({ rows, previewToken: checked.previewToken, skipInvalid: true });
    assert.equal(done.status, 201, JSON.stringify(done.data));
    assert.deepEqual(
      { ...done.data, clientIds: done.data.clientIds.length },
      {
        rows: 8,
        importedRows: 5,
        skippedRows: 3,
        clients: 3,
        existingClients: 0,
        properties: 3,
        duplicateProperties: 1,
        tags: 2,
        customFields: 1,
        openingBalances: 0,
        openingBalanceCents: 0,
        clientIds: 3,
      },
    );
    const meera = await db.client.findFirstOrThrow({
      where: { companyId: company.id, name: `Meera Sharma ${suffix}` },
      include: { properties: { orderBy: { address: 'asc' } }, tagLinks: { include: { tag: true } } },
    });
    assert.deepEqual(
      [
        meera.email,
        meera.phone,
        meera.phoneType,
        meera.otherPhones,
        meera.billingAddress,
        meera.notes,
        meera.leadSourceId,
      ],
      [
        `meera-${suffix}@example.invalid`,
        '90000 11111',
        'MAIN',
        [{ number: '90000 22222', type: 'MOBILE', receivesMessages: false }],
        'PO Box 4',
        null,
        source.id,
      ],
      ': the mobile phone is kept as a typed phone, not in the notes',
    );
    assert.deepEqual(
      meera.properties.map((property) => [property.name, property.address, property.city, property.postalCode]),
      [
        ['18 Garden Avenue', '18 Garden Avenue', 'Chennai', '600001'],
        ['4 Lake Lane', '4 Lake Lane', 'Chennai', '600002'],
      ],
    );
    assert.deepEqual(meera.tagLinks.map((link) => link.tag.name).sort(), [`Garden ${suffix}`, `VIP ${suffix}`]);
    const field = await db.customField.findFirstOrThrow({
      where: { companyId: company.id, target: 'CLIENT', name: 'Gate code' },
    });
    assert.deepEqual(
      (await db.customFieldValue.findFirstOrThrow({ where: { fieldId: field.id, entityId: meera.id } })).value,
      '4417#',
    );
    const cedar = await db.client.findFirstOrThrow({
      where: { companyId: company.id, name: `Cedar Clinic ${suffix}` },
    });
    assert.deepEqual([cedar.archived, !!cedar.archivedAt], [true, true]);
    assert.equal(await db.property.count({ where: { client: { name: `Ben ${suffix}`, companyId: company.id } } }), 0);
    assert.equal(await db.auditLog.count({ where: { companyId: company.id, action: 'client.imported' } }), 3);
    assert.equal(
      (await db.auditLog.findFirstOrThrow({ where: { companyId: company.id, action: 'client_import.completed' } }))
        .metadata.clients,
      3,
    );
  });

  await t.test(
    're-importing matches existing clients: only new properties are added, nothing is duplicated',
    async () => {
      const valid = [rows[0], rows[1], rows[4], rows[5]];
      const again = (await preview({ rows: valid })).data;
      assert.deepEqual(
        [
          again.summary.newClients,
          again.summary.existingClients,
          again.summary.newProperties,
          again.summary.duplicateProperties,
        ],
        [0, 3, 0, 3],
      );
      assert.match(again.items[0].warnings[0], /already in Open Fieldwork/);
      assert.equal((await run({ rows: valid, previewToken: again.previewToken })).status, 400, 'nothing to import');
      const extra = [
        ...valid,
        row({
          'First name': 'Meera',
          'Last name': `Sharma ${suffix}`,
          Email: `meera-${suffix}@example.invalid`,
          Street: '9 Hill Road',
          City: 'Ooty',
          Tags: `New tag ${suffix}`,
        }),
      ];
      const more = (await preview({ rows: extra })).data;
      assert.deepEqual(
        [more.summary.newClients, more.summary.newProperties, more.summary.newTags],
        [0, 1, []],
        'a tag nobody would get is not created',
      );
      const added = (await run({ rows: extra, previewToken: more.previewToken })).data;
      assert.deepEqual([added.clients, added.properties, added.tags], [0, 1, 0]);
      assert.equal(await db.tag.count({ where: { companyId: company.id, name: `New tag ${suffix}` } }), 0);
      const meera = await db.client.findFirstOrThrow({
        where: { companyId: company.id, name: `Meera Sharma ${suffix}` },
        include: { properties: true, tagLinks: true },
      });
      assert.deepEqual(
        [meera.properties.length, meera.tagLinks.length],
        [3, 2],
        'existing client details (tags) are not changed',
      );
    },
  );

  await t.test(
    'the plan is checked again when importing: clients added meanwhile are matched, not duplicated',
    async () => {
      const fresh = [
        row({ 'First name': `Late ${suffix}`, Email: `late-${suffix}@example.invalid`, Street: '1 Late Street' }),
      ];
      const seen = (await preview({ rows: fresh })).data;
      await ok('POST', '/clients', { name: `Late ${suffix}`, email: `late-${suffix}@example.invalid` });
      assert.equal((await run({ rows: fresh, previewToken: seen.previewToken })).status, 409);
    },
  );

  await t.test('only client text fields take imported values; other companies’ clients are never matched', async () => {
    await ok('POST', '/custom-fields', { target: 'CLIENT', name: 'Access', valueType: 'DROPDOWN', options: ['Front'] });
    const access = (
      await api('POST', '/client-imports/preview', {
        headers: ['Name', 'Access'],
        mapping: ['name', 'customField'],
        rows: [[`Dropdown ${suffix}`, 'Front']],
      })
    ).data;
    assert.match(access.columnErrors[0].message, /drop-down custom field; only text fields/);
    assert.equal(access.summary.invalid, 1);
    const outsider = (
      await api(
        'POST',
        '/client-imports/preview',
        {
          headers: ['Name', 'Email'],
          mapping: ['name', 'email'],
          rows: [[`Meera Sharma ${suffix}`, `meera-${suffix}@example.invalid`]],
        },
        foreignCookie,
      )
    ).data;
    assert.deepEqual([outsider.summary.newClients, outsider.summary.existingClients], [1, 0]);
  });

  await t.test("an account balance column sets each new client's initial balance", async () => {
    const balanceHeaders = ['Name', 'Email', 'Street', 'Account balance'],
      balanceMapping = ['name', 'email', 'street', 'accountBalance'];
    const existing = await ok('POST', '/clients', {
      name: `Balance existing ${suffix}`,
      email: `balance-existing-${suffix}@example.invalid`,
    });
    const rows = [
      [`Balance owed ${suffix}`, `owed-${suffix}@example.invalid`, '1 Owed Road', '₹1,250.50'],
      [`Balance owed ${suffix}`, `owed-${suffix}@example.invalid`, '2 Owed Road', '99'],
      [`Balance credit ${suffix}`, `credit-${suffix}@example.invalid`, '', '-40'],
      [`Balance zero ${suffix}`, `zero-${suffix}@example.invalid`, '', '0.00'],
      [`Balance existing ${suffix}`, `balance-existing-${suffix}@example.invalid`, '9 Existing Road', '500'],
      [`Balance bad ${suffix}`, `bad-${suffix}@example.invalid`, '', 'twelve'],
    ];
    const checked = (
      await api('POST', '/client-imports/preview', { headers: balanceHeaders, mapping: balanceMapping, rows })
    ).data;
    assert.deepEqual(
      [
        checked.summary.newClients,
        checked.summary.openingBalances,
        checked.summary.openingBalanceCents,
        checked.summary.invalid,
      ],
      [3, 1, 125050, 1],
    );
    const warnings = (line) => checked.items.find((item) => item.line === line).warnings;
    assert.ok(warnings(3).includes("The account balance differs from row 2; that row's balance is used."));
    assert.ok(warnings(4).includes('A credit balance is not imported; record it as a deposit on account.'));
    assert.ok(warnings(6).includes('The account balance is not imported for a client already in Open Fieldwork.'));
    assert.deepEqual(checked.items.find((item) => item.line === 7).errors, [
      { column: 'Account balance', message: 'Use a number for the account balance, such as 1250.50.' },
    ]);
    const done = (
      await api('POST', '/client-imports', {
        headers: balanceHeaders,
        mapping: balanceMapping,
        rows,
        previewToken: checked.previewToken,
        skipInvalid: true,
      })
    ).data;
    assert.deepEqual([done.clients, done.openingBalances, done.openingBalanceCents], [3, 1, 125050]);
    const owed = await db.client.findFirstOrThrow({ where: { companyId: company.id, name: `Balance owed ${suffix}` } });
    const balance = await db.clientInitialBalance.findFirstOrThrow({ where: { clientId: owed.id } });
    assert.deepEqual(
      [balance.amountCents, balance.details, balance.idempotencyKey, balance.createdById, balance.removedAt],
      [125050, 'Account balance from the client import', `client-import:${owed.id}`, users.admin.id, null],
    );
    const billing = await ok('GET', `/clients/${owed.id}/billing`);
    assert.equal(billing.initialBalanceCents, 125050, 'the billing page shows it');
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'client.initial_balance_set', entityId: owed.id },
    });
    assert.deepEqual([audit.metadata.amountCents, audit.metadata.imported], [125050, true]);
    assert.equal(
      await db.clientInitialBalance.count({
        where: {
          clientId: {
            in: (
              await db.client.findMany({
                where: { companyId: company.id, name: { in: [`Balance credit ${suffix}`, `Balance zero ${suffix}`] } },
                select: { id: true },
              })
            ).map((row) => row.id),
          },
        },
      }),
      0,
      'a credit or zero sets nothing',
    );
    assert.equal(
      await db.clientInitialBalance.count({ where: { clientId: existing.id } }),
      0,
      'an existing client keeps its balance',
    );
  });

  await t.test('5,000 rows import in one transaction; more are refused', async () => {
    const many = Array.from({ length: 5000 }, (_, i) => [
      `Bulk ${suffix} ${i}`,
      `bulk-${i}-${suffix}@example.invalid`,
      `${i} Bulk Street`,
    ]);
    const body = { headers: ['Name', 'Email', 'Street'], mapping: ['name', 'email', 'street'], rows: many };
    const seen = (await api('POST', '/client-imports/preview', body)).data;
    assert.deepEqual([seen.summary.newClients, seen.summary.newProperties], [5000, 5000]);
    const started = Date.now();
    const done = await api('POST', '/client-imports', { ...body, previewToken: seen.previewToken });
    assert.equal(done.status, 201, JSON.stringify(done.data).slice(0, 300));
    assert.deepEqual([done.data.clients, done.data.properties], [5000, 5000]);
    assert.ok(Date.now() - started < 60000);
    assert.equal(
      await db.client.count({ where: { companyId: company.id, name: { startsWith: `Bulk ${suffix}` } } }),
      5000,
    );
    assert.equal(
      (await api('POST', '/client-imports/preview', { ...body, rows: [...many, ['One more', '', '']] })).status,
      400,
    );
  });
});
