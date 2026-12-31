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
const password = `Job-signature-verification-${randomUUID()}`;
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
    data: { name: `Job signature verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  const foreign = await db.company.create({ data: { name: `Job signature isolation ${suffix}` } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id, active = true) =>
    db.user.create({
      data: { name, role, companyId, active, passwordHash, email: `${name}-${suffix}@example.invalid` },
    });
  const [admin, office, field, outsider, departed] = await Promise.all([
    user('js-admin', 'ADMIN'),
    user('js-office', 'OFFICE'),
    user('js-field', 'FIELD'),
    user('js-outsider', 'ADMIN', foreign.id),
    user('js-departed', 'OFFICE', company.id, false),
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
    if (server.exitCode !== null) throw new Error(`Job signature API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Job signature API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  client = await ok('POST', '/clients', { name: `Signature client ${suffix}`, email: `js-${suffix}@example.invalid` });
});
after(async () => {
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  // Signature copies queue local test-mailbox events; leave none pending for other suites.
  if (company)
    await db.outboxEvent.updateMany({
      where: { companyId: company.id, status: 'PENDING' },
      data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
    });
  await db.$disconnect();
});

// The contract in docs/features/job-signatures.md.
const key = () => randomUUID();
const png =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const newJob = (owner = client) =>
  ok('POST', '/jobs', {
    clientId: owner.id,
    title: `Signed job ${key().slice(0, 6)}`,
    lineItems: [
      { name: 'Hedge trimming', quantity: 2, unitPriceCents: 7500 },
      { name: 'Green waste removal', quantity: 1, unitPriceCents: 2500 },
    ],
    taxBps: 1800,
  });
// The version of the job that the client was shown, and a key of its own for each signature.
const sign = (job, body, cookie) =>
  api(
    'POST',
    `/jobs/${job.id}/signatures`,
    { expectedUpdatedAt: job.updatedAt, idempotencyKey: key(), ...body },
    cookie,
  );
const pdfOf = async (path) => {
  const response = await fetch(base + path, { headers: { Origin: origin, Cookie: adminCookie } });
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    bytes: Buffer.from(await response.arrayBuffer()),
  };
};

test('job signatures', async (t) => {
  let job, signature;
  await t.test('the job PDF shows the job; access is office users with pricing', async () => {
    job = await newJob();
    const pdf = await pdfOf(`/jobs/${job.id}/pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.type, 'application/pdf');
    assert.equal(pdf.bytes.subarray(0, 5).toString(), '%PDF-');
    assert.match(pdf.bytes.toString('latin1'), new RegExp(`\\(Job #${job.number}\\)`));
    for (const [cookie, status] of [
      [fieldCookie, 403],
      [null, 401],
      [foreignCookie, 404],
    ]) {
      assert.equal((await api('GET', `/jobs/${job.id}/pdf`, undefined, cookie)).status, status);
      assert.equal((await api('GET', `/jobs/${job.id}/signatures`, undefined, cookie)).status, status);
      assert.equal((await sign(job, { signerName: 'Asha', image: png }, cookie)).status, status);
    }
  });

  await t.test('a signature needs a name and a valid PNG', async () => {
    for (const [body, message] of [
      [{ signerName: ' ', image: png }],
      [{ signerName: 'Asha', image: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==' }, /PNG/],
      [{ signerName: 'Asha', image: 'data:image/png;base64,aGVsbG8gd29ybGQ=' }, /not a valid PNG/],
      [{ signerName: 'Asha', image: png, extra: true }],
      [{ signerName: 'a'.repeat(121), image: png }],
      [{ signerName: 'Asha', image: png, expectedUpdatedAt: undefined }, /expectedUpdatedAt/],
      [{ signerName: 'Asha', image: png, idempotencyKey: undefined }, /idempotencyKey/],
    ]) {
      const result = await sign(job, body);
      assert.equal(result.status, 400, JSON.stringify(body).slice(0, 80));
      if (message) assert.match(JSON.stringify(result.data), message);
    }
    assert.equal(await db.jobSignature.count({ where: { jobId: job.id } }), 0);
  });

  await t.test('collecting a signature keeps the job as signed, notes it and can send the client a copy', async () => {
    const result = await sign(job, { signerName: 'Asha Client', image: png, sendCopy: true }, officeCookie);
    assert.equal(result.status, 201, JSON.stringify(result.data));
    signature = result.data;
    assert.deepEqual([signature.signerName, signature.recordedBy.id], ['Asha Client', users.office.id]);
    const stored = await db.jobSignature.findUniqueOrThrow({ where: { id: signature.id } });
    assert.deepEqual(
      [stored.snapshot.number, stored.snapshot.totalCents, stored.snapshot.lineItems.length, stored.snapshot.kind],
      [job.number, job.totalCents, 2, 'job'],
    );
    const note = await db.note.findFirstOrThrow({ where: { jobId: job.id }, orderBy: { createdAt: 'desc' } });
    assert.match(
      note.body,
      /^Client signature: signed by Asha Client on \d{4}-\d{2}-\d{2}\. The signed job PDF is under Signatures on this job\. A copy was sent/,
    );
    const copy = await db.outboxEvent.findFirstOrThrow({
      where: { companyId: company.id, type: 'job.signature_copy' },
    });
    assert.equal(copy.payload.signatureId, signature.id);
    assert.ok(
      await db.auditLog.findFirst({ where: { companyId: company.id, entityId: job.id, action: 'job.signed' } }),
    );
    const list = await ok('GET', `/jobs/${job.id}/signatures`);
    assert.deepEqual(
      list.map((row) => [row.id, row.signerName, row.recordedBy.name]),
      [[signature.id, 'Asha Client', users.office.name]],
    );
  });

  await t.test('a client signs the version of the job they were shown', async () => {
    const shown = await newJob();
    // The same total, for other work.
    const changed = await ok('PATCH', `/jobs/${shown.id}`, {
      lineItems: [{ name: 'Tree felling', quantity: 1, unitPriceCents: 17500 }],
    });
    assert.equal(changed.totalCents, shown.totalCents);
    const refused = await sign(shown, { signerName: 'Asha Client', image: png, sendCopy: true });
    assert.equal(refused.status, 409);
    assert.deepEqual(
      [refused.data.code, refused.data.message],
      ['JOB_UPDATED', 'This job was updated after you opened it. Look at the current version before the client signs.'],
    );
    const stored = async () => ({
      signatures: await db.jobSignature.count({ where: { jobId: shown.id } }),
      notes: await db.note.count({ where: { jobId: shown.id } }),
      audits: await db.auditLog.count({ where: { companyId: company.id, entityId: shown.id, action: 'job.signed' } }),
    });
    assert.deepEqual(await stored(), { signatures: 0, notes: 0, audits: 0 });
    const current = await ok('GET', `/jobs/${shown.id}`);
    assert.equal((await sign(current, { signerName: 'Asha Client', image: png })).status, 201);
    assert.deepEqual(await stored(), { signatures: 1, notes: 1, audits: 1 });
  });

  await t.test('a signature sent twice is recorded once', async () => {
    const target = await newJob();
    const body = { signerName: 'Asha Client', image: png, sendCopy: true, idempotencyKey: key() };
    const copies = () => db.outboxEvent.count({ where: { companyId: company.id, type: 'job.signature_copy' } });
    const before = await copies();
    const both = await Promise.all([sign(target, body), sign(target, body)]);
    assert.deepEqual(
      both.map((result) => result.status),
      [201, 201],
    );
    // The answer was lost and the job changed meanwhile: the same request still finds its signature.
    await ok('PATCH', `/jobs/${target.id}`, { title: 'Changed after signing' });
    const again = await sign(target, body);
    assert.equal(again.status, 201);
    assert.deepEqual([both[1].data, again.data], [both[0].data, both[0].data]);
    assert.deepEqual(
      [
        await db.jobSignature.count({ where: { jobId: target.id } }),
        await db.note.count({ where: { jobId: target.id } }),
        (await copies()) - before,
      ],
      [1, 1, 1],
    );
    const other = await sign(target, { ...body, signerName: 'Somebody else' });
    assert.equal(other.status, 409);
    assert.match(other.data.message, /already used for a different signature/);
  });

  await t.test('the signed PDF does not change when the job does', async () => {
    const before = await pdfOf(`/jobs/${job.id}/signatures/${signature.id}/pdf`);
    assert.equal(before.status, 200);
    assert.equal(before.type, 'application/pdf');
    const unsigned = await pdfOf(`/jobs/${job.id}/pdf`);
    assert.ok(before.bytes.length > unsigned.bytes.length, 'the signed PDF carries the signature');
    await ok('PATCH', `/jobs/${job.id}`, {
      lineItems: [{ name: 'Hedge trimming', quantity: 5, unitPriceCents: 7500 }],
    });
    const stored = await db.jobSignature.findUniqueOrThrow({ where: { id: signature.id } });
    assert.equal(stored.snapshot.totalCents, job.totalCents, 'the snapshot keeps the signed total');
    const after = await pdfOf(`/jobs/${job.id}/signatures/${signature.id}/pdf`);
    assert.equal(after.status, 200);
    assert.equal((await api('GET', `/jobs/${job.id}/signatures/${randomUUID()}/pdf`)).status, 404);
    const other = await newJob();
    assert.equal(
      (await api('GET', `/jobs/${other.id}/signatures/${signature.id}/pdf`)).status,
      404,
      'a signature belongs to its job',
    );
  });

  await t.test('a copy needs a client email; a signed job is kept', async () => {
    const quiet = await ok('POST', '/clients', { name: `No email client ${suffix}` });
    const unmailed = await newJob(quiet);
    const refused = await sign(unmailed, { signerName: 'Ravi', image: png, sendCopy: true });
    assert.equal(refused.status, 409);
    assert.match(refused.data.message, /no email/);
    assert.equal((await sign(unmailed, { signerName: 'Ravi', image: png })).status, 201, 'without a copy it is fine');
    const remove = await api('DELETE', `/jobs/${unmailed.id}`, {});
    assert.equal(remove.status, 409);
    assert.match(remove.data.message, /1 client signature/);
  });
});
