import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

// Versioned legal documents. Contract: docs/features/legal-documents.md.
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const { PrismaService } = require('../../apps/api/dist/common/prisma.js');
const { hashPassword } = require('../../apps/api/dist/auth/password.js');
const connection = new URL(process.env.DATABASE_URL);
assert.match(connection.pathname, /^\/open_fieldwork_test(_\d+)?$/);
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname));
const db = new PrismaService(),
  suffix = randomUUID().slice(0, 8);
const password = `Legal-verification-${randomUUID()}`;
const base = `http://127.0.0.1:${process.env.PORT}/api/v1`,
  origin = 'http://localhost:3100';
let server,
  logs = '',
  company,
  foreignCompany,
  users,
  adminCookie,
  officeCookie,
  fieldCookie,
  foreignCookie,
  hubKey;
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
async function ok(method, path, body, cookie = adminCookie, headers) {
  const result = await api(method, path, body, cookie, headers);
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
// Company-local days in Asia/Dubai (the company's time zone).
function day(offset = 0) {
  const text = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dubai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const date = new Date(`${text}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}
const overview = () => ok('GET', '/legal-documents');
const documentOf = async (kind) => (await overview()).documents.find((row) => row.kind === kind);
const start = (kind, startFrom = 'STARTER') => ok('POST', '/legal-documents', { kind, startFrom });
const edit = (draft, change) => ok('PATCH', `/legal-documents/${draft.id}`, { revision: draft.revision, ...change });
const publish = (draft, effectiveDate = day()) =>
  ok('POST', `/legal-documents/${draft.id}/publish`, { revision: draft.revision, effectiveDate });
const publicPage = (slug, query = '') => api('GET', `/public/legal/${hubKey}/${slug}${query}`, undefined, null);
const finished =
  'Example Services keeps client names, addresses and invoices.\n\n## Contact\n\nWrite to privacy@example.invalid.';

before(async () => {
  company = await db.company.create({
    data: { name: `Legal verification ${suffix}`, currency: 'AED', timeZone: 'Asia/Dubai' },
  });
  foreignCompany = await db.company.create({ data: { name: `Legal isolation ${suffix}`, timeZone: 'Asia/Kolkata' } });
  hubKey = company.clientHubKey;
  const passwordHash = await hashPassword(password);
  const user = (name, role, companyId = company.id) =>
    db.user.create({ data: { name, role, companyId, passwordHash, email: `${name}-${suffix}@example.invalid` } });
  const [admin, office, field, outsider] = await Promise.all([
    user('legal-admin', 'ADMIN'),
    user('legal-office', 'OFFICE'),
    user('legal-field', 'FIELD'),
    user('legal-outsider', 'ADMIN', foreignCompany.id),
  ]);
  users = { admin, office, field, outsider };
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
    if (server.exitCode !== null) throw new Error(`Legal API exited: ${logs}`);
    try {
      ready = (await fetch(base + '/health')).ok;
    } catch {}
    if (!ready) await delay(250);
  }
  assert.ok(ready, `Legal API readiness failed: ${logs}`);
  [adminCookie, officeCookie, fieldCookie, foreignCookie] = await Promise.all(
    [admin, office, field, outsider].map(login),
  );
});
after(async () => {
  for (const row of [company, foreignCompany])
    if (row)
      await db.outboxEvent.updateMany({
        where: { companyId: row.id, status: 'PENDING' },
        data: { status: 'CANCELED', lastError: 'TEST_CLEANUP' },
      });
  if (server && server.exitCode === null) {
    const exited = new Promise((resolve) => server.once('exit', resolve));
    server.kill();
    await exited;
  }
  await db.$disconnect();
});

test('legal documents', async (t) => {
  await t.test(
    'nothing is published until an administrator publishes it; managing documents is for administrators',
    async () => {
      const initial = await overview();
      assert.deepEqual(
        initial.documents.map((row) => [row.kind, row.current, row.draft, row.history.length]),
        [
          ['PRIVACY_POLICY', null, null, 0],
          ['CLIENT_HUB_TERMS', null, null, 0],
          ['DATA_RETENTION_POLICY', null, null, 0],
        ],
      );
      assert.equal(initial.today, day());
      assert.match(initial.documents[0].publicUrl, new RegExp(`/legal/${hubKey}/privacy-policy$`));
      for (const [cookie, status] of [
        [officeCookie, 403],
        [fieldCookie, 403],
        [null, 401],
      ]) {
        assert.equal((await api('GET', '/legal-documents', undefined, cookie)).status, status);
        assert.equal(
          (await api('POST', '/legal-documents', { kind: 'PRIVACY_POLICY', startFrom: 'BLANK' }, cookie)).status,
          status,
        );
      }
      assert.deepEqual((await ok('GET', `/public/legal/${hubKey}`, undefined, null)).documents, []);
      assert.equal((await publicPage('privacy-policy')).status, 404);
    },
  );

  await t.test('a starter draft is edited, refused while placeholders remain, and published from today', async () => {
    let draft = await start('PRIVACY_POLICY');
    assert.deepEqual(
      [draft.status, draft.version, draft.revision, draft.startedFrom, draft.title],
      ['DRAFT', 1, 1, 'STARTER', 'Privacy Policy'],
    );
    assert.ok(draft.placeholders.length >= 4 && draft.placeholders[0].startsWith('[[Review note:'));
    assert.deepEqual(draft.publishProblems, ['PLACEHOLDERS_LEFT']);
    assert.equal((await publicPage('privacy-policy')).status, 404, 'a draft is never public');
    const twice = await api('POST', '/legal-documents', { kind: 'PRIVACY_POLICY', startFrom: 'BLANK' });
    assert.deepEqual([twice.status, twice.data.code], [409, 'DRAFT_EXISTS']);
    const refused = await api('POST', `/legal-documents/${draft.id}/publish`, {
      revision: draft.revision,
      effectiveDate: day(),
    });
    assert.deepEqual(
      [refused.status, refused.data.code, refused.data.problems],
      [409, 'CANNOT_PUBLISH', ['PLACEHOLDERS_LEFT']],
    );
    for (const invalid of [
      { revision: draft.revision, title: '' },
      { revision: draft.revision, effectiveDate: '2026-02-30' },
      { revision: draft.revision, requiresAcknowledgment: 'yes' },
      { revision: draft.revision, status: 'PUBLISHED' },
      { title: 'No revision' },
    ])
      assert.equal((await api('PATCH', `/legal-documents/${draft.id}`, invalid)).status, 400, JSON.stringify(invalid));
    assert.equal(
      (await api('PATCH', `/legal-documents/${draft.id}`, { revision: draft.revision, requiresAcknowledgment: true }))
        .status,
      400,
      'only the Client Hub Terms ask for acceptance',
    );
    const saved = await edit(draft, { body: finished, changeSummary: 'First version', effectiveDate: day() });
    assert.deepEqual([saved.revision, saved.placeholders, saved.publishProblems], [2, [], []]);
    const stale = await api('PATCH', `/legal-documents/${draft.id}`, {
      revision: draft.revision,
      title: 'Lost update',
    });
    assert.deepEqual([stale.status, stale.data.code], [409, 'STALE_REVISION']);
    draft = saved;
    const past = await api('POST', `/legal-documents/${draft.id}/publish`, {
      revision: draft.revision,
      effectiveDate: day(-1),
    });
    assert.deepEqual([past.status, past.data.problems], [409, ['EFFECTIVE_DATE_PAST']]);
    const published = await publish(draft);
    assert.deepEqual(
      [published.status, published.effectiveDate, published.publishedBy.id, published.revision],
      ['PUBLISHED', day(), users.admin.id, 3],
    );
    const shown = await publicPage('privacy-policy');
    assert.equal(shown.status, 200);
    assert.deepEqual(
      [
        shown.data.title,
        shown.data.body,
        shown.data.version,
        shown.data.effectiveDate,
        shown.data.isCurrent,
        shown.data.changeSummary,
        shown.data.companyName,
      ],
      ['Privacy Policy', finished, 1, day(), true, 'First version', company.name],
    );
    assert.equal(shown.data.body.includes('[['), false);
    for (const [method, path, body] of [
      ['PATCH', `/legal-documents/${draft.id}`, { revision: 3, body: 'Changed' }],
      ['DELETE', `/legal-documents/${draft.id}`, { revision: 3 }],
      ['POST', `/legal-documents/${draft.id}/publish`, { revision: 3, effectiveDate: day(1) }],
    ]) {
      const result = await api(method, path, body);
      assert.deepEqual([result.status, result.data.code], [409, 'VERSION_PUBLISHED'], `${method} ${path}`);
    }
    await assert.rejects(
      db.legalDocumentVersion.update({
        where: { id: draft.id },
        data: { body: 'Edited in the database', revision: { increment: 1 } },
      }),
      /published_immutable/,
    );
    const audits = await db.auditLog.findMany({
      where: { companyId: company.id, entityId: draft.id },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      audits.map((row) => row.action),
      ['legal_document.draft_started', 'legal_document.draft_saved', 'legal_document.published'],
    );
    assert.deepEqual(audits[2].metadata, {
      kind: 'PRIVACY_POLICY',
      version: 1,
      title: 'Privacy Policy',
      effectiveDate: day(),
      requiresAcknowledgment: false,
    });
  });

  await t.test(
    'a new version is scheduled from a later date; earlier versions stay readable; drafts can be discarded',
    async () => {
      let next = await start('PRIVACY_POLICY', 'PREVIOUS');
      assert.deepEqual([next.version, next.body, next.startedFrom], [2, finished, 'PREVIOUS']);
      next = await edit(next, { body: `${finished}\n\n- Property photos`, changeSummary: 'Adds property photos' });
      await publish(next, day(10));
      let page = await publicPage('privacy-policy');
      assert.deepEqual(
        [page.data.version, page.data.upcoming],
        [1, { version: 2, effectiveDate: day(10) }],
        'version 1 stays in effect until version 2 starts',
      );
      assert.equal(
        (await publicPage('privacy-policy', '?version=2')).status,
        404,
        'a scheduled version is not public before its day',
      );
      assert.equal((await publicPage('privacy-policy', '?version=1')).data.isCurrent, true);
      const third = await start('PRIVACY_POLICY', 'PREVIOUS');
      const early = await api('POST', `/legal-documents/${third.id}/publish`, {
        revision: third.revision,
        effectiveDate: day(5),
      });
      assert.deepEqual([early.status, early.data.problems], [409, ['EFFECTIVE_BEFORE_PREVIOUS']]);
      const discarded = await ok('DELETE', `/legal-documents/${third.id}`, { revision: third.revision });
      assert.deepEqual(discarded, { id: third.id, discarded: true });
      assert.equal(await db.legalDocumentVersion.count({ where: { id: third.id } }), 0);
      assert.ok(
        await db.auditLog.findFirst({
          where: { companyId: company.id, entityId: third.id, action: 'legal_document.draft_discarded' },
        }),
      );
      const document = await documentOf('PRIVACY_POLICY');
      assert.deepEqual(
        [
          document.current.version,
          document.upcoming.version,
          document.draft,
          document.history.map((row) => row.version),
        ],
        [1, 2, null, [2, 1]],
      );
      // When version 2's day comes (moved there in the database for this check), it is the one in effect and version 1 is history.
      await db.$executeRawUnsafe(`ALTER TABLE "LegalDocumentVersion" DISABLE TRIGGER "LegalDocumentVersion_guard"`);
      try {
        await db.legalDocumentVersion.updateMany({
          where: { companyId: company.id, kind: 'PRIVACY_POLICY', version: 2 },
          data: { effectiveDate: day() },
        });
      } finally {
        await db.$executeRawUnsafe(`ALTER TABLE "LegalDocumentVersion" ENABLE TRIGGER "LegalDocumentVersion_guard"`);
      }
      page = await publicPage('privacy-policy');
      assert.deepEqual(
        [page.data.version, page.data.changeSummary, page.data.versions.map((row) => [row.version, row.current])],
        [
          2,
          'Adds property photos',
          [
            [2, true],
            [1, false],
          ],
        ],
      );
      const earlier = await publicPage('privacy-policy', '?version=1');
      assert.deepEqual([earlier.data.version, earlier.data.isCurrent, earlier.data.body], [1, false, finished]);
      assert.deepEqual(
        (await ok('GET', `/public/legal/${hubKey}`, undefined, null)).documents.map((row) => [row.slug, row.version]),
        [['privacy-policy', 2]],
      );
    },
  );

  await t.test(
    'public pages: unknown keys, documents and versions are not found; other companies are separate',
    async () => {
      assert.equal((await api('GET', '/public/legal/not-a-key/privacy-policy', undefined, null)).status, 404);
      assert.equal((await api('GET', `/public/legal/${'0'.repeat(32)}/privacy-policy`, undefined, null)).status, 404);
      assert.equal((await publicPage('cookie-policy')).status, 404);
      assert.equal((await publicPage('client-hub-terms')).status, 404, 'not published');
      assert.equal((await publicPage('privacy-policy', '?version=x')).status, 400);
      assert.deepEqual(
        (await ok('GET', `/public/legal/${foreignCompany.clientHubKey}`, undefined, null)).documents,
        [],
      );
      const ours = (await documentOf('PRIVACY_POLICY')).current;
      assert.equal((await api('GET', `/legal-documents/${ours.id}`, undefined, foreignCookie)).status, 404);
      assert.equal(
        (await api('PATCH', `/legal-documents/${ours.id}`, { revision: 1, title: 'Theirs' }, foreignCookie)).status,
        404,
      );
      assert.deepEqual(
        (await ok('GET', '/legal-documents', undefined, foreignCookie)).documents.map((row) => row.current),
        [null, null, null],
      );
    },
  );

  await t.test('clients accept Client Hub Terms that ask for it before acting in the client hub', async () => {
    const client = await ok('POST', '/clients', {
      name: `Hub client ${suffix}`,
      email: `hub-${suffix}@example.invalid`,
    });
    const quote = await ok('POST', '/quotes', {
      clientId: client.id,
      title: `Hedge trim ${suffix}`,
      lineItems: [{ name: 'Hedge trim', quantity: 1, unitPriceCents: 20000 }],
    });
    await ok('POST', `/quotes/${quote.id}/transition`, { action: 'send' });
    const invoice = await ok(
      'POST',
      `/invoices/${(await ok('POST', '/invoices', { clientId: client.id, title: `Visit ${suffix}`, lineItems: [{ name: 'Visit', quantity: 1, unitPriceCents: 10000 }] })).id}/issue`,
      {},
    );
    const link = await ok('POST', `/clients/${client.id}/portal-access`, {});
    const token = new URLSearchParams(new URL(link.url).hash.slice(1)).get('token');
    const hub = (method, path, body) => api(method, path, body, null, { 'x-portal-token': token });
    // Terms that do not ask for acceptance are only linked.
    let terms = await start('CLIENT_HUB_TERMS', 'BLANK');
    terms = await edit(terms, { body: 'Use of the client hub.' });
    await publish(terms);
    let view = (await hub('GET', '/portal')).data;
    assert.equal(view.legal.termsToAccept, null);
    assert.deepEqual(
      view.legal.documents.map((row) => row.kind),
      ['PRIVACY_POLICY', 'CLIENT_HUB_TERMS'],
    );
    assert.match(view.legal.documents[1].url, new RegExp(`/legal/${hubKey}/client-hub-terms$`));
    // Version 2 asks for acceptance from today.
    let second = await start('CLIENT_HUB_TERMS', 'PREVIOUS');
    second = await edit(second, { body: 'Use of the client hub, version 2.', requiresAcknowledgment: true });
    await publish(second);
    view = (await hub('GET', '/portal')).data;
    assert.deepEqual(
      [view.legal.termsToAccept.versionId, view.legal.termsToAccept.version, view.legal.termsToAccept.body],
      [second.id, 2, 'Use of the client hub, version 2.'],
    );
    const { sentAt: expectedSentAt } = await ok('GET', `/quotes/${quote.id}`);
    for (const [path, body] of [
      [`/portal/quotes/${quote.id}/approve`, { name: 'Hub client', expectedSentAt }],
      [`/portal/quotes/${quote.id}/request-changes`, { message: 'Smaller hedge', expectedSentAt }],
      ['/portal/requests', { title: 'Gutter cleaning' }],
      [`/portal/invoices/${invoice.id}/pay`, {}],
    ]) {
      const refused = await hub('POST', path, body);
      assert.deepEqual(
        [refused.status, refused.data.code, refused.data.versionId],
        [409, 'TERMS_ACCEPTANCE_REQUIRED', second.id],
        path,
      );
    }
    assert.equal(
      (await hub('GET', `/portal/invoices/${invoice.id}/pdf`)).status,
      200,
      'reading and downloading do not wait',
    );
    const wrong = await hub('POST', '/portal/legal/accept', { versionId: terms.id });
    assert.deepEqual([wrong.status, wrong.data.code], [409, 'TERMS_NOT_CURRENT']);
    assert.equal((await hub('POST', '/portal/legal/accept', {})).status, 400);
    assert.equal(
      (await api('POST', '/portal/legal/accept', { versionId: second.id }, null)).status,
      401,
      'a client hub link is needed',
    );
    const accepted = (await hub('POST', '/portal/legal/accept', { versionId: second.id })).data;
    const again = (await hub('POST', '/portal/legal/accept', { versionId: second.id })).data;
    assert.equal(again.acknowledgedAt, accepted.acknowledgedAt, 'accepting again changes nothing');
    assert.equal(await db.legalAcknowledgment.count({ where: { clientId: client.id } }), 1);
    assert.equal((await hub('GET', '/portal')).data.legal.termsToAccept, null);
    assert.equal(
      (await hub('POST', '/portal/requests', { title: 'Gutter cleaning' })).status,
      201,
      'acting works once accepted',
    );
    const audit = await db.auditLog.findFirstOrThrow({
      where: { companyId: company.id, action: 'legal_document.accepted', entityId: client.id },
    });
    assert.deepEqual([audit.actorId, audit.metadata.versionId, audit.metadata.version], [null, second.id, 2]);
    const list = await ok('GET', `/legal-documents/${second.id}/acknowledgments`);
    assert.deepEqual([list.total, list.items.map((row) => row.client.id)], [1, [client.id]]);
    assert.equal((await documentOf('CLIENT_HUB_TERMS')).current.acknowledgments, 1);
    assert.equal(
      (await api('GET', `/legal-documents/${second.id}/acknowledgments`, undefined, officeCookie)).status,
      403,
    );
    await assert.rejects(db.legalAcknowledgment.deleteMany({ where: { clientId: client.id } }), /append_only/);
    // The staff preview shows the same state, read-only.
    const preview = await ok('GET', `/clients/${client.id}/portal-preview`);
    assert.equal(preview.legal.termsToAccept, null);

    // An accepted client is kept on deletion; a merge moves the acceptance to the kept client.
    const deletion = await ok('GET', `/clients/${client.id}/deletion`);
    assert.ok(deletion.blockers.includes('1 client hub terms acceptance'), JSON.stringify(deletion.blockers));
    const lone = await ok('POST', '/clients', {
      name: `Lone hub client ${suffix}`,
      email: `lone-${suffix}@example.invalid`,
    });
    const loneLink = await ok('POST', `/clients/${lone.id}/portal-access`, {});
    const loneToken = new URLSearchParams(new URL(loneLink.url).hash.slice(1)).get('token');
    await ok('POST', '/portal/legal/accept', { versionId: second.id }, null, { 'x-portal-token': loneToken });
    assert.equal((await api('DELETE', `/clients/${lone.id}`, { confirm: true })).data.code, 'CLIENT_HAS_RECORDS');
    await ok('POST', `/clients/${client.id}/merge`, { secondaryClientId: lone.id });
    assert.deepEqual(
      (await db.legalAcknowledgment.findMany({ where: { versionId: second.id }, select: { clientId: true } })).map(
        (row) => row.clientId,
      ),
      [client.id, client.id],
    );
    assert.equal(await db.client.count({ where: { id: lone.id } }), 0);
  });

  await t.test('request forms link the documents in effect', async () => {
    const form = await ok('POST', '/request-forms', {
      title: `Legal links ${suffix}`,
      pages: false,
      active: true,
      isDefault: true,
      sections: [],
      confirmationTitle: 'Thanks!',
      confirmationMessage: 'We will be in touch.',
    });
    const shown = await ok('GET', `/public/request-forms/${form.slug}`, undefined, null);
    assert.deepEqual(
      shown.legal.map((row) => [row.kind, row.version]),
      [
        ['PRIVACY_POLICY', 2],
        ['CLIENT_HUB_TERMS', 2],
      ],
    );
    assert.match(shown.legal[0].url, /\/legal\/[0-9a-f]{32}\/privacy-policy$/);
  });
});
