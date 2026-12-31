import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { crc32, deflateSync } from 'node:zlib';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Item-images-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  other,
  users,
  cookies = {},
  client,
  images = {};
async function api(method, path, body, cookie = cookies.admin, headers = {}) {
  const response = await fetch(base + path, {
    method,
    headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined && method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await response.text();
  let data = text;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: response.status, data };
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
/** A real width×height RGB PNG, so the server can decode it. */
function png(width, height, rgb = [120, 160, 90]) {
  const row = width * 3 + 1,
    raw = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(rgb, y * row + 1 + x * 3);
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
/** Request, PUT and complete an upload; returns the completion response. */
async function upload(
  bytes,
  { contentType = 'image/png', cookie = cookies.admin, declared = bytes.length, fileName = 'planter.png' } = {},
) {
  const intent = await api('POST', '/item-images', { fileName, contentType, size: declared }, cookie);
  if (intent.status !== 201) return intent;
  const put = await fetch(intent.data.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: bytes,
  });
  return {
    ...(await api('POST', `/item-images/${intent.data.id}/complete`, {}, cookie)),
    id: intent.data.id,
    putStatus: put.status,
  };
}
const bytesOf = async (path, headers = {}) => {
  const response = await fetch(base + path, { headers: { Origin: origin, ...headers } });
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    bytes: Buffer.from(await response.arrayBuffer()),
  };
};
const tokenOf = (link) => new URL(link.url).hash.replace('#token=', '');
const line = (name, cents, extra = {}) => ({ name: `${name} ${suffix}`, quantity: 1, unitPriceCents: cents, ...extra });

before(async () => {
  company = await db.company.create({
    data: { name: `Item images verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  other = await db.company.create({
    data: { name: `Other company ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  users = {
    admin: await user('ii-admin', 'ADMIN'),
    office: await user('ii-office', 'OFFICE'),
    viewer: await user('ii-viewer', 'OFFICE'),
    field: await user('ii-field', 'FIELD'),
    outsider: await user('ii-outsider', 'ADMIN', other.id),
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
    if (server.exitCode !== null) throw new Error(`Item images API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Item images API readiness failed: ${logs}`);
  for (const [key, value] of Object.entries(users)) cookies[key] = await login(value);
  await ok('PUT', `/users/${users.viewer.id}/permissions`, { preset: 'VIEWER' });
  client = await ok('POST', '/clients', {
    name: `Image client ${suffix}`,
    email: `ii-client-${suffix}@example.invalid`,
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

// Docs/features/catalog.md.
test('catalog and quote line item images', async (t) => {
  await t.test('an uploaded PNG or JPEG is checked, sealed once and served to office users', async () => {
    const bytes = png(4, 3);
    const sealed = await upload(bytes, { cookie: cookies.office });
    assert.equal(sealed.status, 201, JSON.stringify(sealed.data));
    assert.deepEqual([sealed.data.width, sealed.data.height, sealed.data.contentType], [4, 3, 'image/png']);
    images.one = sealed.data.id;
    const again = await api('POST', `/item-images/${images.one}/complete`, {}, cookies.office);
    assert.deepEqual([again.status, again.data.id], [201, images.one], 'completing twice returns the sealed image');
    assert.equal(
      await db.auditLog.count({ where: { companyId: company.id, action: 'item_image.sealed', entityId: images.one } }),
      1,
      'sealed and audited once',
    );
    const served = await bytesOf(`/item-images/${images.one}`, { Cookie: cookies.viewer });
    assert.deepEqual(
      [served.status, served.type, served.bytes.equals(bytes)],
      [200, 'image/png', true],
      'a view-only office user sees it',
    );
    images.two = (await upload(png(6, 6, [200, 80, 60]))).data.id;
    images.foreign = (await upload(png(2, 2), { cookie: cookies.outsider })).data.id;
    assert.equal(
      (await bytesOf(`/item-images/${images.foreign}`, { Cookie: cookies.admin })).status,
      404,
      "another company's image",
    );
    assert.equal((await bytesOf(`/item-images/${images.one}`, { Cookie: cookies.field })).status, 403);
  });

  await t.test(
    'uploads are refused for other types, sizes, bytes that are not the declared image, and without editing rights',
    async () => {
      assert.equal(
        (await api('POST', '/item-images', { fileName: 'a.gif', contentType: 'image/gif', size: 10 })).status,
        400,
      );
      assert.equal(
        (await api('POST', '/item-images', { fileName: 'a.png', contentType: 'image/png', size: 10 * 1024 * 1024 + 1 }))
          .status,
        400,
      );
      const text = await upload(Buffer.from('not really a picture'), { fileName: 'fake.png' });
      assert.deepEqual([text.putStatus, text.status], [200, 400], 'text bytes declared as PNG');
      const short = await upload(png(4, 4), { declared: png(4, 4).length + 5 });
      assert.deepEqual(
        [short.putStatus, short.status],
        [403, 400],
        'storage refuses bytes of another size, so completing finds no upload',
      );
      const pending = await db.itemImage.findMany({
        where: { id: { in: [text.id, short.id] } },
        select: { status: true },
      });
      assert.deepEqual(
        pending.map((row) => row.status),
        ['PENDING', 'PENDING'],
        'refused uploads are never sealed',
      );
      images.pending = text.id;
      assert.equal(
        (await api('POST', '/item-images', { fileName: 'a.png', contentType: 'image/png', size: 10 }, cookies.viewer))
          .status,
        403,
      );
      assert.equal(
        (await api('POST', '/item-images', { fileName: 'a.png', contentType: 'image/png', size: 10 }, cookies.field))
          .status,
        403,
      );
    },
  );

  await t.test('a catalog item has one sealed image of the company, which can be replaced or removed', async () => {
    const product = await ok('POST', '/products', {
      name: `Cedar planter ${suffix}`,
      type: 'PRODUCT',
      unitPriceCents: 4500,
      imageId: images.one,
    });
    assert.equal(product.imageId, images.one);
    assert.equal((await ok('PATCH', `/products/${product.id}`, { imageId: images.two })).imageId, images.two);
    const audit = await db.auditLog.findFirst({
      where: { companyId: company.id, action: 'product.updated', entityId: product.id },
      orderBy: { createdAt: 'desc' },
    });
    assert.deepEqual(audit.metadata.changed, ['imageId']);
    for (const imageId of [images.foreign, images.pending, 'missing-image']) {
      const refused = await api('PATCH', `/products/${product.id}`, { imageId });
      assert.deepEqual(
        [refused.status, refused.data.message],
        [400, 'Choose an uploaded image for each item'],
        imageId,
      );
    }
    assert.equal((await ok('PATCH', `/products/${product.id}`, { imageId: null })).imageId, null);
    assert.equal((await ok('GET', '/products')).find((row) => row.id === product.id).imageId, null);
  });

  await t.test('quote items carry images into the client hub, a similar quote and the converted job', async () => {
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      title: `Planters ${suffix}`,
      lineItems: [line('Planter', 4500, { imageId: images.one }), line('Soil', 1500)],
    });
    assert.deepEqual(
      quote.lineItems.map((item) => item.imageId ?? null),
      [images.one, null],
    );
    const refused = await api('PATCH', `/quotes/${quote.id}`, {
      clientId: client.id,
      title: quote.title,
      lineItems: [line('Planter', 4500, { imageId: images.foreign }), line('Soil', 1500)],
    });
    assert.deepEqual([refused.status, refused.data.message], [400, 'Choose an uploaded image for each item']);
    const edited = await ok('PATCH', `/quotes/${quote.id}`, {
      clientId: client.id,
      title: quote.title,
      lineItems: [line('Planter', 4500, { imageId: images.two }), line('Soil', 1500, { imageId: null })],
    });
    assert.deepEqual(
      edited.lineItems.map((item) => item.imageId ?? null),
      [images.two, null],
      'replacing an image on a draft',
    );
    // The client hub shows a sent quote's images, scoped to that client's visible quotes.
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = { 'x-portal-token': tokenOf(link) };
    const draftItem = edited.lineItems[0];
    assert.equal(
      (await bytesOf(`/portal/quotes/${quote.id}/items/${draftItem.id}/image`, token)).status,
      404,
      'a draft is not visible to the client',
    );
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    const overview = await api('GET', '/portal', undefined, null, token);
    assert.equal(overview.status, 200, JSON.stringify(overview.data).slice(0, 300));
    const portal = overview.data;
    const seen = portal.quotes.find((row) => row.id === quote.id);
    assert.deepEqual(
      seen.lineItems.map((item) => item.imageId ?? null),
      [images.two, null],
    );
    const served = await bytesOf(`/portal/quotes/${quote.id}/items/${seen.lineItems[0].id}/image`, token);
    assert.deepEqual([served.status, served.type], [200, 'image/png']);
    assert.equal(
      (await bytesOf(`/portal/quotes/${quote.id}/items/${seen.lineItems[1].id}/image`, token)).status,
      404,
      'an item without an image',
    );
    assert.equal(
      (await bytesOf(`/portal/quotes/${quote.id}/items/${seen.lineItems[0].id}/image`)).status,
      401,
      'no link',
    );
    const otherClient = await ok('POST', '/clients', { name: `Other client ${suffix}` });
    const otherLink = await ok('POST', `/clients/${otherClient.id}/portal-access`, {});
    assert.equal(
      (
        await bytesOf(`/portal/quotes/${quote.id}/items/${seen.lineItems[0].id}/image`, {
          'x-portal-token': tokenOf(otherLink),
        })
      ).status,
      404,
      "another client's quote",
    );
    // A similar quote copies the images; conversion copies included items' images to the job.
    const similar = await ok('POST', `/quotes/${quote.id}/similar`, {});
    assert.deepEqual(
      similar.lineItems.map((item) => item.imageId ?? null),
      [images.two, null],
    );
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'approve' });
    const job = await ok('POST', `/quotes/${quote.id}/convert`, {});
    assert.deepEqual(
      job.lineItems.map((item) => item.imageId ?? null),
      [images.two, null],
    );
    // On the job the image is read-only: an edit keeps it or drops it, but cannot bring in another image.
    const jobLines = job.lineItems.map(({ name, quantity, unitPriceCents, imageId }) => ({
      name,
      quantity: Number(quantity),
      unitPriceCents,
      ...(imageId ? { imageId } : {}),
    }));
    const kept = await ok('PATCH', `/jobs/${job.id}`, {
      lineItems: jobLines.map((item) => ({ ...item, unitPriceCents: item.unitPriceCents + 100 })),
    });
    assert.deepEqual(
      kept.lineItems.map((item) => item.imageId ?? null),
      [images.two, null],
      'a price edit keeps the image',
    );
    const retitled = await ok('PATCH', `/jobs/${job.id}`, { title: `Planters job ${suffix}` });
    assert.deepEqual(
      retitled.lineItems.map((item) => item.imageId ?? null),
      [images.two, null],
      'an edit without items keeps them with their images',
    );
    // A recurring job keeps its images too; the prices of its open visits follow the edit.
    for (const action of ['send', 'approve']) await ok('POST', `/quotes/${similar.id}/transition`, { action });
    const recurring = await ok('POST', `/quotes/${similar.id}/convert`, {});
    await ok('POST', `/jobs/${recurring.id}/recurrence`, {
      startDate: '2055-03-01',
      repeat: { every: 'WEEK', interval: 1, weekdays: [1] },
      ends: { after: 2, unit: 'WEEKS' },
    });
    const repriced = await ok('PATCH', `/jobs/${recurring.id}`, {
      lineItems: jobLines.map((item) => ({ ...item, unitPriceCents: item.unitPriceCents + 100 })),
    });
    assert.deepEqual(
      repriced.lineItems.map((item) => item.imageId ?? null),
      [images.two, null],
    );
    const visits = await db.visit.findMany({
      where: { jobId: recurring.id },
      include: { lineItems: { orderBy: { position: 'asc' } } },
    });
    assert.deepEqual(
      visits.map((visit) => visit.lineItems.map((item) => item.unitPriceCents)),
      visits.map(() => repriced.lineItems.map((item) => item.unitPriceCents)),
    );
    assert.equal(visits.length, 2);
    const swapped = await api('PATCH', `/jobs/${job.id}`, {
      lineItems: [{ ...jobLines[0], imageId: images.one }, jobLines[1]],
    });
    assert.deepEqual(
      [swapped.status, swapped.data.message],
      [400, 'Job item images come from the quote; change them on the quote'],
    );
    const direct = await ok('POST', '/jobs', {
      clientId: client.id,
      title: `Direct ${suffix}`,
      lineItems: [line('Mulch', 900)],
    });
    const directImage = await api('PATCH', `/jobs/${direct.id}`, {
      lineItems: [line('Mulch', 900, { imageId: images.one })],
    });
    assert.equal(directImage.status, 400, 'a job without a quote has no item images');
    const dropped = await ok('PATCH', `/jobs/${job.id}`, {
      lineItems: jobLines.map(({ imageId: _imageId, ...item }) => item),
    });
    assert.deepEqual(
      dropped.lineItems.map((item) => item.imageId ?? null),
      [null, null],
      'removing the image from the job',
    );
  });

  await t.test('quote templates have no images', async () => {
    const refused = await api('POST', '/quote-templates', {
      name: `Template ${suffix}`,
      title: 'Planters',
      lineItems: [line('Planter', 4500, { imageId: images.one })],
    });
    assert.equal(refused.status, 400);
  });
});
