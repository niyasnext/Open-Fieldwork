// node --env-file=.env tests/migrations/legal-documents.mjs
// Checks the rules of these tables in one exactly named throwaway local database with every migration applied, never
// the main database.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const connection = new URL(process.env.DATABASE_URL ?? '');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname));
assert.equal(connection.protocol, 'postgresql:');
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1';
const username = decodeURIComponent(connection.username);
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
assert.match(username, /^[A-Za-z_][A-Za-z0-9_]*$/);
const database = `fieldwork_migration_legal_documents_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_legal_documents_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactName);
assert.ok(database.length <= 63);
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
const sha = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
function sql(text, db = database, failure = false) {
  assert.ok(db === 'postgres' || db === database);
  const result = spawnSync(
    'docker',
    [
      'exec',
      '-i',
      container,
      'psql',
      '-X',
      '-q',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-v',
      'VERBOSITY=verbose',
      '-U',
      username,
      '-d',
      db,
    ],
    { input: text, encoding: 'utf8' },
  );
  if (failure) {
    assert.notEqual(result.status, 0, 'Expected database invariant rejection');
    return result.stderr;
  }
  if (result.error || result.status !== 0) throw new Error((result.error?.message ?? result.stderr).slice(0, 1800));
  return result.stdout.trim();
}
const data = (text) => JSON.parse(sql(text));
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/legal-documents.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
try {
  assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
  sql(`CREATE DATABASE ${identifier(database)};`, 'postgres');
  created = true;
  evidence.postgresqlVersion = sql('SHOW server_version;');
  const apply = (name) => {
    const source = readFileSync(resolve(dir, name, 'migration.sql'), 'utf8');
    sql(source);
    evidence.migrationSha256[name] = sha(source);
  };
  migrations.forEach(apply);
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone","currency") VALUES ('co-a','Legal fixture A','Asia/Dubai','AED'),('co-b','Legal fixture B','Asia/Kolkata','INR');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP),('client-a2','co-a','Client A2',CURRENT_TIMESTAMP),('client-b','co-b','Client B',CURRENT_TIMESTAMP);
    INSERT INTO "PortalAccess" ("id","companyId","clientId","tokenHash","expiresAt") VALUES ('pa-a','co-a','client-a','hash-a',CURRENT_TIMESTAMP + interval '7 days'),('pa-a2','co-a','client-a2','hash-a2',CURRENT_TIMESTAMP + interval '7 days'),('pa-b','co-b','client-b','hash-b',CURRENT_TIMESTAMP + interval '7 days');
    COMMIT;`);

  const draft = (id, kind, version, extra = {}) => {
    const row = {
      id,
      companyId: 'co-a',
      kind,
      version,
      title: 'Privacy Policy',
      body: 'Draft text',
      startedFrom: 'STARTER',
      createdById: 'u-a',
      updatedById: 'u-a',
      ...extra,
    };
    return `INSERT INTO "LegalDocumentVersion" (${Object.keys(row).map(identifier).join(',')}) VALUES (${Object.values(
      row,
    )
      .map((value) => (typeof value === 'number' || typeof value === 'boolean' ? String(value) : quote(value)))
      .join(',')});`;
  };
  const publish = (id, effective, extra = '') =>
    `UPDATE "LegalDocumentVersion" SET status='PUBLISHED',"publishedAt"=CURRENT_TIMESTAMP,"publishedById"='u-a',"effectiveDate"='${effective}',revision=revision+1,"updatedById"='u-a'${extra} WHERE id='${id}';`;
  // Privacy Policy: draft (with placeholders), edit to finished text, publish v1; draft v2, publish later; a v3 draft stays.
  sql(
    `BEGIN; ${draft('pp-1', 'PRIVACY_POLICY', 1, { body: '[[Legal name of your business]] collects client contact details.' })} COMMIT;`,
  );
  sql(
    `BEGIN; UPDATE "LegalDocumentVersion" SET body='Example Services collects client contact details.',revision=revision+1,"updatedAt"=CURRENT_TIMESTAMP WHERE id='pp-1'; COMMIT;`,
  );
  sql(`BEGIN; ${publish('pp-1', '2026-11-01')} COMMIT;`);
  sql(
    `BEGIN; ${draft('pp-2', 'PRIVACY_POLICY', 2, { body: 'Example Services collects client contact details and property addresses.', startedFrom: 'PREVIOUS' })} ${publish('pp-2', '2026-12-01', `,"changeSummary"='Adds property addresses'`)} COMMIT;`,
  );
  sql(`BEGIN; ${draft('pp-3', 'PRIVACY_POLICY', 3, { startedFrom: 'PREVIOUS' })} COMMIT;`);
  // Client Hub Terms that ask for acceptance, accepted by one client; a retention policy draft discarded and drafted again.
  sql(
    `BEGIN; ${draft('t-1', 'CLIENT_HUB_TERMS', 1, { title: 'Client Hub Terms', body: 'Use of the client hub.', requiresAcknowledgment: true, startedFrom: 'BLANK' })} ${publish('t-1', '2026-11-01')} COMMIT;`,
  );
  sql(
    `BEGIN; INSERT INTO "LegalAcknowledgment" (id,"companyId","versionId","clientId","portalAccessId") VALUES ('ack-1','co-a','t-1','client-a','pa-a'); COMMIT;`,
  );
  sql(`BEGIN; ${draft('r-1', 'DATA_RETENTION_POLICY', 1, { title: 'Data Retention and Deletion Policy' })} COMMIT;`);
  sql(
    `BEGIN; DELETE FROM "LegalDocumentVersion" WHERE id='r-1'; ${draft('r-1b', 'DATA_RETENTION_POLICY', 1, { title: 'Data Retention and Deletion Policy', startedFrom: 'BLANK' })} COMMIT;`,
  );
  // Another company numbers its own versions from 1.
  sql(
    `BEGIN; ${draft('b-1', 'PRIVACY_POLICY', 1, { companyId: 'co-b', createdById: 'u-b', updatedById: 'u-b' })} COMMIT;`,
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, kind, version, status, revision, "effectiveDate") ORDER BY id) FROM "LegalDocumentVersion";`,
    ),
    [
      ['b-1', 'PRIVACY_POLICY', 1, 'DRAFT', 1, null],
      ['pp-1', 'PRIVACY_POLICY', 1, 'PUBLISHED', 3, '2026-11-01'],
      ['pp-2', 'PRIVACY_POLICY', 2, 'PUBLISHED', 2, '2026-12-01'],
      ['pp-3', 'PRIVACY_POLICY', 3, 'DRAFT', 1, null],
      ['r-1b', 'DATA_RETENTION_POLICY', 1, 'DRAFT', 1, null],
      ['t-1', 'CLIENT_HUB_TERMS', 1, 'PUBLISHED', 2, '2026-11-01'],
    ],
  );
  evidence.checks.push(
    'A Privacy Policy draft is edited, its placeholder completed and published as version 1; version 2 is published with a later effective date and a change summary; a version 3 draft stays; Client Hub Terms asking for acceptance are published and accepted by one client; a retention policy draft is discarded and drafted again as version 1; another company numbers from 1',
  );

  const rejected = [];
  const reject = (label, statement, constraint) => {
    let output;
    try {
      output = sql(`BEGIN; ${statement} COMMIT;`, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(new RegExp(constraint).test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'editing a published version',
    `UPDATE "LegalDocumentVersion" SET body='Changed after publishing',revision=revision+1 WHERE id='pp-1';`,
    'LegalDocumentVersion_published_immutable',
  );
  reject(
    'unpublishing a version',
    `UPDATE "LegalDocumentVersion" SET status='DRAFT',"publishedAt"=NULL,"publishedById"=NULL,revision=revision+1 WHERE id='pp-2';`,
    'LegalDocumentVersion_published_immutable',
  );
  reject(
    'deleting a published version',
    `DELETE FROM "LegalDocumentVersion" WHERE id='pp-1';`,
    'LegalDocumentVersion_published_immutable',
  );
  reject(
    'a second draft of one document',
    draft('pp-x', 'PRIVACY_POLICY', 4),
    'LegalDocumentVersion_one_draft_key|23505',
  );
  reject(
    'a version inserted already published',
    `INSERT INTO "LegalDocumentVersion" (id,"companyId",kind,version,status,title,body,"startedFrom","createdById","updatedById","publishedAt","publishedById","effectiveDate") VALUES ('x1','co-a','CLIENT_HUB_TERMS',2,'PUBLISHED','Terms','Text','BLANK','u-a','u-a',CURRENT_TIMESTAMP,'u-a','2026-12-01');`,
    'LegalDocumentVersion_draft_first',
  );
  reject(
    'a version number out of order',
    draft('x2', 'CLIENT_HUB_TERMS', 5, { title: 'Terms' }),
    'LegalDocumentVersion_sequence',
  );
  reject(
    'an author of another company',
    draft('x3', 'CLIENT_HUB_TERMS', 2, { title: 'Terms', createdById: 'u-b', updatedById: 'u-b' }),
    'LegalDocumentVersion_scope',
  );
  reject('an unknown document kind', draft('x4', 'COOKIE_POLICY', 1), 'LegalDocumentVersion_record_check');
  reject(
    'a retention policy asking for acceptance',
    `UPDATE "LegalDocumentVersion" SET "requiresAcknowledgment"=true,revision=revision+1 WHERE id='r-1b';`,
    'LegalDocumentVersion_record_check',
  );
  reject(
    'an untrimmed title',
    `UPDATE "LegalDocumentVersion" SET title=' Privacy Policy',revision=revision+1 WHERE id='pp-3';`,
    'LegalDocumentVersion_record_check',
  );
  reject(
    'an invalid effective date',
    `UPDATE "LegalDocumentVersion" SET "effectiveDate"='2026-13-01',revision=revision+1 WHERE id='pp-3';`,
    'LegalDocumentVersion_record_check',
  );
  reject(
    'a draft saved without moving its revision',
    `UPDATE "LegalDocumentVersion" SET body='Lost update' WHERE id='pp-3';`,
    'LegalDocumentVersion_identity',
  );
  reject(
    'a draft moved to another document',
    `UPDATE "LegalDocumentVersion" SET kind='CLIENT_HUB_TERMS',revision=revision+1 WHERE id='pp-3';`,
    'LegalDocumentVersion_identity',
  );
  reject(
    'publishing with a placeholder left',
    `UPDATE "LegalDocumentVersion" SET body='[[Contact email for privacy questions]]',revision=revision+1 WHERE id='pp-3'; ${publish('pp-3', '2026-12-15')}`,
    'LegalDocumentVersion_status_check',
  );
  reject(
    'publishing an empty document',
    `UPDATE "LegalDocumentVersion" SET body='   ',revision=revision+1 WHERE id='pp-3'; ${publish('pp-3', '2026-12-15')}`,
    'LegalDocumentVersion_status_check',
  );
  reject(
    'publishing without an effective date',
    `UPDATE "LegalDocumentVersion" SET status='PUBLISHED',"publishedAt"=CURRENT_TIMESTAMP,"publishedById"='u-a',revision=revision+1 WHERE id='pp-3';`,
    'LegalDocumentVersion_status_check',
  );
  reject(
    'an effective date before the previous version',
    publish('pp-3', '2026-11-15'),
    'LegalDocumentVersion_effective_order',
  );
  reject(
    'published by a person of another company',
    `UPDATE "LegalDocumentVersion" SET status='PUBLISHED',"publishedAt"=CURRENT_TIMESTAMP,"publishedById"='u-b',"effectiveDate"='2026-12-15',revision=revision+1 WHERE id='pp-3';`,
    'LegalDocumentVersion_scope',
  );
  reject(
    'accepting a policy that does not ask for it',
    `INSERT INTO "LegalAcknowledgment" (id,"companyId","versionId","clientId","portalAccessId") VALUES ('x5','co-a','pp-1','client-a','pa-a');`,
    'LegalAcknowledgment_version',
  );
  reject(
    'accepting draft terms',
    `INSERT INTO "LegalAcknowledgment" (id,"companyId","versionId","clientId","portalAccessId") VALUES ('x6','co-a','pp-3','client-a','pa-a');`,
    'LegalAcknowledgment_version',
  );
  reject(
    "another client's client hub link",
    `INSERT INTO "LegalAcknowledgment" (id,"companyId","versionId","clientId","portalAccessId") VALUES ('x8','co-a','t-1','client-a2','pa-a');`,
    'LegalAcknowledgment_scope',
  );
  reject(
    'a client of another company',
    `INSERT INTO "LegalAcknowledgment" (id,"companyId","versionId","clientId","portalAccessId") VALUES ('x9','co-a','t-1','client-b','pa-b');`,
    'LegalAcknowledgment_scope',
  );
  reject(
    'moving an acknowledgment to another client outside a merge',
    `UPDATE "LegalAcknowledgment" SET "clientId"='client-a2' WHERE id='ack-1';`,
    'LegalAcknowledgment_append_only',
  );
  reject(
    'changing an acknowledgment',
    `UPDATE "LegalAcknowledgment" SET "acknowledgedAt"=CURRENT_TIMESTAMP - interval '1 day' WHERE id='ack-1';`,
    'LegalAcknowledgment_append_only',
  );
  reject(
    'deleting an acknowledgment',
    `DELETE FROM "LegalAcknowledgment" WHERE id='ack-1';`,
    'LegalAcknowledgment_append_only',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, status, body) ORDER BY id) FROM "LegalDocumentVersion" WHERE kind='PRIVACY_POLICY' AND "companyId"='co-a';`,
    ),
    [
      ['pp-1', 'PUBLISHED', 'Example Services collects client contact details.'],
      ['pp-2', 'PUBLISHED', 'Example Services collects client contact details and property addresses.'],
      ['pp-3', 'DRAFT', 'Draft text'],
    ],
    'rejected writes changed nothing',
  );
  assert.equal(sql(`SELECT count(*) FROM "LegalAcknowledgment";`), '1');
  // A sanctioned client merge moves an acceptance to the kept client, with nothing else changed.
  const moved = sql(
    `BEGIN; SELECT set_config('fieldwork.client_merge', 'client-a>client-a2', true) IS NOT NULL; UPDATE "LegalAcknowledgment" SET "clientId"='client-a2' WHERE id='ack-1'; SELECT "clientId" FROM "LegalAcknowledgment" WHERE id='ack-1'; ROLLBACK;`,
  );
  assert.match(moved, /client-a2$/);
  evidence.checks.push(
    'A client merge moves an acceptance to the kept client, and outside a merge the same change is refused',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(`${rejected.length} mutations rejected: ${rejected.map((row) => row.label).join('; ')}`);
  evidence.status = 'PASS';
} catch (error) {
  failure = error;
  evidence.status = 'FAIL';
  evidence.error = String(error.message ?? error).slice(0, 1800);
} finally {
  if (created) {
    try {
      assert.match(database, exactName);
      sql(`DROP DATABASE ${identifier(database)} WITH (FORCE);`, 'postgres');
      assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
      evidence.cleanup = 'EXACT_DATABASE_DROPPED_AND_ABSENCE_VERIFIED';
    } catch (error) {
      evidence.cleanup = 'FAILED';
      evidence.status = 'FAIL';
      evidence.cleanupError = String(error.message).slice(0, 1000);
      failure ??= error;
    }
  } else evidence.cleanup = 'DATABASE_NOT_CREATED';
  evidence.completedAt = new Date().toISOString();
  const output = resolve(root, 'test-results/evidence/legal-documents-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Legal documents rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
