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
const password = `Catalog-transfer-verification-${randomUUID()}`;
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
    data: { name: `Catalog transfer verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Catalog transfer isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('cat-admin', 'ADMIN'),
    user('cat-office', 'OFFICE'),
    user('cat-field', 'FIELD'),
    user('cat-outsider', 'ADMIN', foreign.id),
    user('cat-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Catalog transfer API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Catalog transfer API readiness failed: ${logs}`);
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

const headers = ['Name', 'Description', 'Unit Price', 'Unit Cost', 'Taxable', 'Category', 'Active', 'Bookable'];
const preview = (rows, updateExisting = false, cookie = adminCookie, extra = {}) =>
  api('POST', '/products/import/preview', { headers, rows, updateExisting, ...extra }, cookie);
const run = (rows, previewToken, updateExisting = false, cookie = adminCookie) =>
  api('POST', '/products/import', { headers, rows, updateExisting, previewToken }, cookie);
const rows = () => [
  // Bookable is imported, and TRUE needs a duration, so this row leaves it blank.
  [`Lawn mowing ${suffix}`, 'Front and back', '45.00', '12', '', 'Service', '', ''],
  [`Mulch ${suffix}`, 'Hardwood', '8.50', '', 'FALSE', '', 'TRUE', ''],
  ['', '', '', '', '', '', '', ''],
  [`=Formula ${suffix}`, '', '1', '0', 'TRUE', 'Product', 'FALSE', ''],
];

test('catalog import and export', async (t) => {
  await t.test('the preview validates rows and the import creates items with online booking defaults', async () => {
    const bad = (
      await preview([
        ...rows(),
        ['Bad', '', '$5', '', 'maybe', 'Tool', '', ''],
        [`lawn MOWING ${suffix}`, '', '1', '', '', '', '', ''],
      ])
    ).data;
    assert.deepEqual([bad.summary.rows, bad.summary.invalid, bad.summary.new], [5, 2, 3]);
    assert.deepEqual(bad.items.find((item) => item.line === 6).errors, [
      'Unit Price must be a number without a currency symbol.',
      'Category must be Product or Service.',
      'Taxable must be TRUE or FALSE.',
    ]);
    assert.deepEqual(bad.items.find((item) => item.line === 7).errors, [`Repeats “lawn MOWING ${suffix}” from row 2.`]);
    assert.deepEqual(bad.ignored, [], 'online-booking columns are imported');
    assert.equal(
      (await run([...rows(), ['Bad', '', '$5', '', '', '', '', '']], bad.previewToken)).status,
      409,
      'a different file',
    );
    const checked = (await preview(rows())).data;
    assert.deepEqual(checked.summary, { rows: 3, invalid: 0, new: 3, update: 0, unchanged: 0, skipped: 0 });
    assert.equal(
      (await api('POST', '/products/import', { headers, rows: rows(), updateExisting: false }, adminCookie)).status,
      400,
      'preview first',
    );
    const done = await run(rows(), checked.previewToken);
    assert.deepEqual([done.status, done.data], [201, { created: 3, updated: 0, unchanged: 0, skipped: 0 }]);
    const mowing = await db.product.findFirstOrThrow({
      where: { companyId: company.id, name: `Lawn mowing ${suffix}` },
    });
    assert.deepEqual(
      [mowing.type, mowing.unitPriceCents, mowing.unitCostCents, mowing.taxable, mowing.active],
      ['SERVICE', 4500, 1200, true, true],
    );
    const mulch = await db.product.findFirstOrThrow({ where: { companyId: company.id, name: `Mulch ${suffix}` } });
    assert.deepEqual(
      [mulch.type, mulch.unitCostCents, mulch.taxable],
      ['PRODUCT', 0, false],
      'Category blank means Product; a blank cost is zero for a new item',
    );
    assert.equal(
      (await db.auditLog.findFirstOrThrow({ where: { companyId: company.id, action: 'catalog_import.completed' } }))
        .metadata.created,
      3,
    );
  });

  await t.test(
    'the export round-trips: re-importing it changes nothing; Update existing items overwrites by name',
    async () => {
      const exported = await fetch(`${base}/products/export.csv`, { headers: { Origin: origin, Cookie: adminCookie } });
      assert.equal(exported.status, 200);
      assert.match(exported.headers.get('content-type'), /text\/csv/);
      assert.match(exported.headers.get('content-disposition'), /products-and-services\.csv/);
      const csv = await exported.text();
      assert.ok(
        csv.startsWith(
          '"Name","Description","Unit Price","Unit Cost","Taxable","Category","Active","Bookable","Duration mins","Quantity enabled","Minimum quantity","Maximum quantity"\r\n',
        ),
      );
      assert.ok(csv.includes(`"'=Formula ${suffix}"`), 'formula-like names are guarded');
      const lines = csv
        .trim()
        .split('\r\n')
        .slice(1)
        .map((line) => line.slice(1, -1).split('","'));
      const again = (
        await api('POST', '/products/import/preview', {
          headers: [
            'Name',
            'Description',
            'Unit Price',
            'Unit Cost',
            'Taxable',
            'Category',
            'Active',
            'Bookable',
            'Duration mins',
            'Quantity enabled',
            'Minimum quantity',
            'Maximum quantity',
          ],
          rows: lines,
        })
      ).data;
      assert.deepEqual(
        [again.summary.unchanged, again.summary.new, again.summary.update],
        [3, 0, 0],
        'the exported values import unchanged (the formula guard is removed)',
      );
      const priced = [[`lawn mowing ${suffix}`, 'Front and back', '50.00', '', '', 'Service', '', '']];
      const skipped = (await preview(priced)).data;
      assert.deepEqual(
        [skipped.summary.skipped, skipped.items[0].changes],
        [1, ['unitPriceCents']],
        'a blank cost keeps the item’s cost',
      );
      assert.equal(
        (await run(priced, skipped.previewToken)).status,
        400,
        'nothing to import without Update existing items',
      );
      const update = (await preview(priced, true)).data;
      assert.deepEqual([update.summary.update, update.items[0].status], [1, 'UPDATE']);
      assert.deepEqual((await run(priced, update.previewToken, true)).data, {
        created: 0,
        updated: 1,
        unchanged: 0,
        skipped: 0,
      });
      const mowing = await db.product.findFirstOrThrow({
        where: { companyId: company.id, name: `Lawn mowing ${suffix}` },
      });
      assert.deepEqual([mowing.unitPriceCents, mowing.unitCostCents], [5000, 1200]);
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'product.updated', entityId: mowing.id },
      });
      assert.deepEqual(
        [audit.metadata.before.unitPriceCents, audit.metadata.after.unitPriceCents, audit.metadata.source],
        [4500, 5000, 'import'],
      );
    },
  );

  await t.test('a column the file does not have keeps the item’s value', async () => {
    const name = `Pest control ${suffix}`;
    const item = await ok('POST', '/products', {
      name,
      description: 'Monthly',
      type: 'SERVICE',
      unitPriceCents: 5000,
      unitCostCents: 2000,
      taxable: false,
    });
    await ok('PATCH', `/products/${item.id}`, { active: false });
    const body = { headers: ['Name', 'Unit Price'], rows: [[name, '1,055.00']], updateExisting: true };
    const checked = await ok('POST', '/products/import/preview', body);
    const [row] = checked.items;
    assert.deepEqual(
      [row.status, row.changes, row.unitPriceCents, row.currentUnitPriceCents],
      ['UPDATE', ['unitPriceCents'], 105500, 5000],
    );
    await ok('POST', '/products/import', { ...body, previewToken: checked.previewToken });
    const kept = await db.product.findUniqueOrThrow({ where: { id: item.id } });
    assert.deepEqual(
      [kept.description, kept.type, kept.unitPriceCents, kept.unitCostCents, kept.taxable, kept.active],
      ['Monthly', 'SERVICE', 105500, 2000, false, false],
    );
    const blank = await ok('POST', '/products/import/preview', {
      ...body,
      headers: ['Name', 'Unit Price', 'Description'],
      rows: [[name, '1055', '']],
    });
    assert.deepEqual(blank.items[0].changes, ['description'], 'a blank cell still clears the description');
  });

  await t.test('ambiguous names and missing columns are refused; access follows the catalog rules', async () => {
    await ok('POST', '/products', { name: `Twin ${suffix}`, unitPriceCents: 100 });
    await ok('POST', '/products', { name: `twin ${suffix}`, unitPriceCents: 200 });
    const twin = (await preview([[`Twin ${suffix}`, '', '3', '', '', '', '', '']], true)).data;
    assert.match(twin.items[0].errors[0], /2 catalog items are named/);
    assert.deepEqual(
      (await api('POST', '/products/import/preview', { headers: ['Description'], rows: [['x']] })).data.problems,
      ['The file needs a Name column.', 'The file needs a Unit Price column.'],
    );
    assert.equal((await preview(rows(), false, fieldCookie)).status, 403);
    assert.equal((await api('GET', '/products/export.csv', undefined, fieldCookie)).status, 403);
    const foreign = (await preview(rows(), false, foreignCookie)).data;
    assert.equal(foreign.summary.new, 3, 'another company does not see these items');
    await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'VIEWER' });
    try {
      assert.equal(
        (await api('GET', '/products/export.csv', undefined, officeCookie)).status,
        200,
        'viewers with Show pricing may export',
      );
      assert.equal((await preview(rows(), false, officeCookie)).status, 403, 'but not import');
    } finally {
      await ok('PUT', `/users/${users.office.id}/permissions`, { preset: 'MANAGER' });
    }
  });
});
