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
const password = `Request-form-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreign,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  users,
  worker,
  google;
const delivered = [];
async function api(method, path, body, cookie = adminCookie, headers = {}) {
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

before(async () => {
  company = await db.company.create({
    data: { name: `Request form verification ${suffix}`, currency: 'INR', timeZone: 'Asia/Kolkata' },
  });
  foreign = await db.company.create({ data: { name: `Request form isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, admin2, office, field, outsider] = await Promise.all([
    user('rf-admin', 'ADMIN'),
    user('rf-admin2', 'ADMIN'),
    user('rf-office', 'OFFICE'),
    user('rf-field', 'FIELD'),
    user('rf-outsider', 'ADMIN', foreign.id),
  ]);
  users = { admin, admin2, office, field, outsider };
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
    if (server.exitCode !== null) throw new Error(`Request form API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Request form API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
  google = await ok('POST', '/lead-sources', { name: `Google ${suffix}` });
  process.env.MAIL_MODE = 'local';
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
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  for (const row of [company, foreign])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  await db.$disconnect();
});

// The contract in docs/features/request-forms.md.
const sections = () => [
  {
    id: 'details',
    title: 'Service details',
    questions: [
      { id: 'describe', type: 'LONG', label: 'What would you like done?', required: true },
      { id: 'size', type: 'RADIO', label: 'Lawn size', required: true, options: ['Small', 'Medium', 'Large'] },
      { id: 'extras', type: 'CHECKBOXES', label: 'Extras', required: false, options: ['Edging', 'Weeding'] },
      { id: 'area', type: 'AREA', label: 'Lawn area', required: false },
    ],
  },
  {
    id: 'more',
    title: 'About you',
    questions: [
      { id: 'pets', type: 'YES_NO', label: 'Pets at the property?', required: false },
      { id: 'heard', type: 'LEAD_SOURCE', label: 'How did you hear about us?', required: false },
    ],
  },
];
const contact = (extra = {}) => ({
  firstName: 'Asha',
  lastName: 'Rao',
  email: `asha-${suffix}@example.invalid`,
  phone: '+91 90000 00000',
  address: '12 Synthetic Lane',
  city: 'Pune',
  postalCode: '411001',
  ...extra,
});
const answers = (extra = {}) => ({
  describe: 'Mow the back lawn and edge the beds.',
  size: 'Medium',
  extras: ['Weeding', 'Edging'],
  area: { length: 12, width: 8, unit: 'm' },
  pets: true,
  heard: google.id,
  ...extra,
});
const submit = (slug, body, sender) =>
  api(
    'POST',
    `/public/request-forms/${slug}/submissions`,
    { contact: contact(), consent: true, answers: answers(), idempotencyKey: randomUUID(), ...body },
    null,
    { 'X-Forwarded-For': sender },
  );

test('online request forms', async (t) => {
  let lawn, quick;
  await t.test('administrators build and publish forms, with one default at a time', async () => {
    const listed = await ok('GET', '/request-forms');
    assert.deepEqual(
      listed.starter.map((row) => row.id),
      ['details'],
    );
    lawn = await ok('POST', '/request-forms', {
      title: 'Lawn care request',
      description: 'Tell us about your lawn.',
      pages: true,
      active: true,
      isDefault: true,
      sections: sections(),
      confirmationTitle: 'Thanks!',
      confirmationMessage: 'We will call you within a day.',
    });
    assert.match(lawn.slug, /^[a-z0-9]{16}$/);
    quick = await ok('POST', '/request-forms', {
      title: 'Quick question',
      pages: false,
      active: true,
      isDefault: true,
      sections: [],
      confirmationUrl: 'https://example.invalid/thanks',
    });
    assert.deepEqual(
      (await ok('GET', '/request-forms')).forms.map((form) => [form.title, form.isDefault]),
      [
        ['Quick question', true],
        ['Lawn care request', false],
      ],
      'the new default replaces the old one',
    );
    for (const [body, label] of [
      [
        {
          sections: [
            { id: 'bad1', title: 'A', questions: [{ id: 'size', type: 'SELECT', label: 'Size', required: false }] },
          ],
        },
        'a choice without options',
      ],
      [
        {
          sections: [
            { id: 'same', title: 'A', questions: [] },
            { id: 'same', title: 'B', questions: [] },
          ],
        },
        'repeated keys',
      ],
      [{ confirmationUrl: 'http://example.invalid' }, 'an http redirect'],
      [
        { sections: Array.from({ length: 11 }, (_, index) => ({ id: `sect${index}`, title: 'S', questions: [] })) },
        'eleven sections',
      ],
    ])
      assert.equal(
        (
          await api('POST', '/request-forms', {
            title: 'Invalid',
            pages: true,
            active: true,
            isDefault: false,
            sections: [],
            ...body,
          })
        ).status,
        400,
        label,
      );
    for (const cookie of [officeCookie, fieldCookie])
      assert.equal((await api('GET', '/request-forms', undefined, cookie)).status, 403);
  });

  await t.test(
    'a published form shows its questions and lead sources at its link; unpublished or unknown links answer 404',
    async () => {
      const shown = await ok('GET', `/public/request-forms/${lawn.slug}`, undefined, null);
      assert.deepEqual(
        [shown.title, shown.description, shown.pages, shown.company.name, shown.sections.length],
        ['Lawn care request', 'Tell us about your lawn.', true, company.name, 2],
      );
      assert.ok(
        shown.leadSources.some((row) => row.id === google.id),
        'the active lead sources for "How did you hear about us?"',
      );
      assert.equal(shown.id, undefined, 'only what the form needs');
      await ok('PATCH', `/request-forms/${quick.id}`, {
        title: 'Quick question',
        pages: false,
        active: false,
        isDefault: true,
        sections: [],
        confirmationUrl: 'https://example.invalid/thanks',
      });
      for (const slug of [quick.slug, 'unknownlink00000', 'BAD!'])
        assert.equal(
          (await api('GET', `/public/request-forms/${encodeURIComponent(slug)}`, undefined, null)).status,
          404,
          slug,
        );
      assert.equal((await submit(quick.slug, {}, '10.0.0.1')).status, 404, 'an unpublished form takes no submissions');
    },
  );

  await t.test(
    'a submission creates a lead client, the service address and a request with the answers and consent',
    async () => {
      const key = randomUUID();
      const result = await submit(lawn.slug, { idempotencyKey: key }, '10.0.0.2');
      assert.equal(result.status, 201, JSON.stringify(result.data));
      assert.deepEqual(result.data, {
        companyName: company.name,
        title: 'Thanks!',
        message: 'We will call you within a day.',
        url: null,
        booking: null,
      });
      const request = await db.serviceRequest.findFirstOrThrow({
        where: { companyId: company.id, submissionKey: key },
        include: { client: true, property: true },
      });
      assert.deepEqual(
        [request.title, request.status, request.formId, request.consentGiven, request.requestedAt, request.fromPortal],
        ['Lawn care request', 'NEW', lawn.id, true, null, false],
        'an online request has no requested service date until staff set one',
      );
      assert.deepEqual(
        [request.client.name, request.client.email, request.client.phone, request.client.leadSourceId],
        ['Asha Rao', `asha-${suffix}@example.invalid`, '+91 90000 00000', google.id],
      );
      assert.deepEqual(
        [
          request.client.firstName,
          request.client.lastName,
          request.client.companyName,
          request.client.companyNamePrimary,
          request.client.notes,
        ],
        ['Asha', 'Rao', null, false, null],
        ': the name parts from the form are kept',
      );
      assert.deepEqual(
        [request.property.address, request.property.city, request.property.postalCode],
        ['12 Synthetic Lane', 'Pune', '411001'],
      );
      assert.deepEqual(
        request.answers.map((row) => [row.questionId, row.section, row.value]),
        [
          ['describe', 'Service details', 'Mow the back lawn and edge the beds.'],
          ['size', 'Service details', 'Medium'],
          ['extras', 'Service details', ['Edging', 'Weeding']],
          ['area', 'Service details', { length: 12, width: 8, unit: 'm' }],
          ['pets', 'About you', true],
          ['heard', 'About you', `Google ${suffix}`],
        ],
      );
      const audit = await db.auditLog.findFirstOrThrow({
        where: { companyId: company.id, action: 'request.submitted_online', entityId: request.id },
      });
      assert.deepEqual([audit.actorId, audit.metadata.newClient, audit.metadata.newProperty], [null, true, true]);
      const staff = await ok('GET', `/requests/${request.id}`, undefined, officeCookie);
      assert.deepEqual([staff.consentGiven, staff.answers.length], [true, 6], 'staff see the answers');
      const history = await ok('GET', `/requests/${request.id}/activity?type=created`, undefined, officeCookie);
      assert.deepEqual(
        history.items.map((item) => [item.action, item.type, item.summary, item.actor]),
        [['request.submitted_online', 'created', 'Submitted the request online', null]],
        'the history starts with the online submission',
      );
      // A double submit with the same key is the same request.
      assert.equal((await submit(lawn.slug, { idempotencyKey: key }, '10.0.0.2')).status, 201);
      assert.equal(await db.serviceRequest.count({ where: { companyId: company.id, formId: lawn.id } }), 1);
      const event = await db.outboxEvent.findFirstOrThrow({
        where: { companyId: company.id, type: 'request.form_submitted' },
      });
      assert.equal(await worker.runOnce(new Date(Date.now() + 1000), event.id), true);
      const message = delivered.at(-1);
      assert.deepEqual(
        [message.to.sort(), message.subject],
        [[users.admin.email, users.admin2.email].sort(), 'New request from Asha Rao: Lawn care request'],
      );
      for (const line of [
        'Email: asha-',
        'Address: 12 Synthetic Lane, Pune, 411001',
        'Agreed to emails and texts: yes',
        'Lawn size: Medium',
        'Extras: Edging, Weeding',
        'Lawn area: 12 × 8 m',
        'Pets at the property?: Yes',
        `/requests/${request.id}`,
      ])
        assert.ok(message.text.includes(line), line);
    },
  );

  await t.test('a similar email with an underscore is another client', async () => {
    const email = `asha_${suffix}@example.invalid`;
    assert.equal((await submit(lawn.slug, { contact: contact({ email }) }, '10.0.0.4')).status, 201);
    const client = await db.client.findFirstOrThrow({
      where: { companyId: company.id, email },
      include: { requests: true },
    });
    assert.equal(client.requests.length, 1);
  });

  await t.test('a returning client is matched by email; problems are named per field and create nothing', async () => {
    const before = await db.client.count({ where: { companyId: company.id } });
    assert.equal(
      (
        await submit(
          lawn.slug,
          { contact: contact({ email: `ASHA-${suffix}@example.invalid`, address: '12 synthetic lane' }) },
          '10.0.0.3',
        )
      ).status,
      201,
    );
    assert.equal(
      (
        await submit(
          lawn.slug,
          { contact: contact({ address: '40 Other Road', postalCode: '411002' }), consent: false },
          '10.0.0.3',
        )
      ).status,
      201,
    );
    const client = await db.client.findFirstOrThrow({
      where: { companyId: company.id, email: `asha-${suffix}@example.invalid` },
      include: { properties: true, requests: true },
    });
    assert.deepEqual(
      [await db.client.count({ where: { companyId: company.id } }), client.properties.length, client.requests.length],
      [before, 2, 3],
      'the same client, a second address, three requests',
    );
    assert.equal(
      client.requests.filter((row) => row.consentGiven === false).length,
      1,
      'each request keeps its own consent choice',
    );
    const counts = async () => [
      await db.client.count({ where: { companyId: company.id } }),
      await db.serviceRequest.count({ where: { companyId: company.id } }),
    ];
    const kept = await counts();
    const missing = await submit(
      lawn.slug,
      { contact: { firstName: 'Ravi' }, answers: { size: 'Huge', sneaky: 'x', area: { length: -1, width: 2 } } },
      '10.0.0.3',
    );
    assert.equal(missing.status, 400);
    assert.deepEqual(
      [Object.keys(missing.data.contact).sort(), Object.keys(missing.data.answers).sort()],
      [
        ['address', 'contact', 'name'],
        ['area', 'describe', 'size', 'sneaky'],
      ],
    );
    assert.equal((await submit(lawn.slug, { idempotencyKey: 'not-a-uuid' }, '10.0.0.3')).status, 400);
    // The hidden field: an automated submission gets the usual answer and creates nothing.
    const bot = await submit(
      lawn.slug,
      { website: 'https://spam.example.invalid', contact: contact({ email: `bot-${suffix}@example.invalid` }) },
      '10.0.0.3',
    );
    assert.deepEqual([bot.status, bot.data.title], [201, 'Thanks!']);
    assert.deepEqual(await counts(), kept);
  });

  await t.test('each sender may submit ten times in ten minutes', async () => {
    for (let index = 0; index < 10; index++)
      assert.equal((await submit(lawn.slug, { contact: {} }, '10.0.0.9')).status, 400);
    assert.equal((await submit(lawn.slug, {}, '10.0.0.9')).status, 429);
    assert.equal((await submit(lawn.slug, { contact: {} }, '10.0.0.10')).status, 400, 'another sender is not held up');
  });

  await t.test(
    'deleting a form takes its link down and keeps its requests; forms stay within the company',
    async () => {
      assert.equal((await ok('GET', '/request-forms')).forms.find((form) => form.id === lawn.id).requestCount, 4);
      for (const [method, path] of [
        ['GET', `/request-forms/${lawn.id}`],
        ['PATCH', `/request-forms/${lawn.id}`],
        ['DELETE', `/request-forms/${lawn.id}`],
      ])
        assert.equal(
          (
            await api(
              method,
              path,
              method === 'PATCH'
                ? { title: 'Theirs', pages: true, active: true, isDefault: false, sections: [] }
                : undefined,
              foreignCookie,
            )
          ).status,
          404,
          `${method} ${path}`,
        );
      assert.deepEqual((await ok('GET', '/request-forms', undefined, foreignCookie)).forms, []);
      await ok('DELETE', `/request-forms/${lawn.id}`);
      assert.equal((await api('GET', `/public/request-forms/${lawn.slug}`, undefined, null)).status, 404);
      const kept = (await db.serviceRequest.findMany({ where: { companyId: company.id } })).filter(
        (row) => row.answers !== null,
      );
      assert.ok(
        kept.length === 4 && kept.every((row) => row.formId === null && row.answers.length > 0),
        'the requests keep their answers',
      );
    },
  );
});

test('a submission from an archived client reactivates the client', async () => {
  const form = await ok('POST', '/request-forms', {
    title: 'Come back',
    pages: false,
    active: true,
    isDefault: false,
    sections: [],
  });
  const email = `returning-${suffix}@example.invalid`;
  const client = await ok('POST', '/clients', { name: `Returning ${suffix}`, email });
  await ok('PATCH', `/clients/${client.id}`, { archived: true });
  const invalid = await submit(form.slug, { contact: contact({ email, address: '' }), answers: {} }, '10.0.0.9');
  assert.equal(invalid.status, 400);
  assert.equal((await ok('GET', `/clients/${client.id}`)).archived, true, 'a refused submission changes nothing');
  for (let index = 0; index < 2; index++)
    assert.equal((await submit(form.slug, { contact: contact({ email }), answers: {} }, '10.0.0.9')).status, 201);
  const row = await db.client.findUniqueOrThrow({ where: { id: client.id }, include: { requests: true } });
  assert.deepEqual([row.archived, row.archivedAt, row.requests.length], [false, null, 2]);
  const audited = await db.auditLog.findMany({
    where: { companyId: company.id, entityId: client.id, action: 'client.reactivated' },
  });
  assert.deepEqual(
    audited.map((entry) => [entry.actorId, entry.metadata]),
    [[null, { origin: 'ONLINE_FORM', formId: form.id }]],
    'once',
  );
});
