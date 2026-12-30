// node --env-file=.env tests/migrations/offline-sync.mjs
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
const database = `fieldwork_migration_offs_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_offs_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/offline-sync.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-17T07:00:00.000'";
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
  const sealed = 'a'.repeat(64);
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Offline fixture A','Asia/Kolkata'),('co-b','Offline fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Field A','x','FIELD'),('u-b','co-b','b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Roof repair',0,0,0,${at}),('job-b','co-b',1,'client-b','Other job',0,0,0,${at});
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt","updatedAt") VALUES ('visit-a','co-a','job-a','2026-10-20T04:30:00.000','2026-10-20T05:30:00.000',${at});
    INSERT INTO "Note" (id,"companyId","jobId","authorId",body,linked,"createdAt") VALUES ('note-old','co-a','job-a','u-a','Ladder on site',false,${at});
    INSERT INTO "Attachment" (id,"companyId","jobId","uploadedById","fileName","contentType",size,"objectKey",status,"createdAt","completedAt") VALUES ('file-old','co-a','job-a','u-a','roof.jpg','image/jpeg',2048,'co-a/job-a/old','READY',${at},${at});
    INSERT INTO "ChecklistTemplate" (id,"companyId",name,"updatedAt") VALUES ('tpl-a','co-a','Roof check',${at});
    INSERT INTO "ChecklistTemplateRevision" (id,"companyId","templateId",version,name,definition) VALUES ('rev-a','co-a','tpl-a',1,'Roof check','{"sections":[]}');
    UPDATE "ChecklistTemplate" SET "currentRevisionId"='rev-a' WHERE id='tpl-a';
    INSERT INTO "ChecklistInstance" (id,"companyId","templateId","templateRevisionId","jobId","visitId","updatedAt") VALUES ('inst-a','co-a','tpl-a','rev-a','job-a','visit-a',${at});
    INSERT INTO "ChecklistAsset" (id,"companyId","instanceId","fieldId",kind,"fileName","contentType",size,"objectKey","sealedKey",sha256,width,height,status,"uploadedById","completedAt") VALUES ('asset-old','co-a','inst-a','field1','IMAGE','gutter.png','image/png',4096,'co-a/checklists/inst-a/pending/old','co-a/checklists/inst-a/sealed/old',${quote(sealed)},640,480,'READY','u-a',${at});
    COMMIT;`);
  const key = (suffix, length = 36) => `key-${suffix}`.padEnd(length, '0');
  const insert = (table, id, row) => {
    const columns = Object.keys(row);
    return `INSERT INTO ${identifier(table)} (id,${columns.map(identifier).join(',')}) VALUES (${quote(id)},${columns.map((column) => (row[column] === null ? 'NULL' : typeof row[column] === 'number' ? String(row[column]) : quote(row[column]))).join(',')});`;
  };
  const note = (id, fields = {}) =>
    insert('Note', id, {
      companyId: 'co-a',
      jobId: 'job-a',
      authorId: 'u-a',
      body: 'Written offline',
      linked: false,
      idempotencyKey: key(id),
      fingerprint: 'f'.repeat(64),
      ...fields,
    });
  const file = (id, fields = {}) =>
    insert('Attachment', id, {
      companyId: 'co-a',
      jobId: 'job-a',
      uploadedById: 'u-a',
      fileName: 'gutter.jpg',
      contentType: 'image/jpeg',
      size: 1024,
      objectKey: `co-a/job-a/${id}`,
      idempotencyKey: key(id),
      fingerprint: 'f'.repeat(64),
      ...fields,
    });
  const asset = (id, fields = {}) =>
    insert('ChecklistAsset', id, {
      companyId: 'co-a',
      instanceId: 'inst-a',
      fieldId: 'field1',
      kind: 'IMAGE',
      fileName: 'gutter.jpg',
      contentType: 'image/jpeg',
      size: 1024,
      objectKey: `co-a/checklists/inst-a/pending/${id}`,
      uploadedById: 'u-a',
      idempotencyKey: key(id),
      fingerprint: 'f'.repeat(64),
      ...fields,
    });
  sql(note('note-new'));
  sql(note('note-plain', { idempotencyKey: null, fingerprint: null }));
  sql(file('file-new'));
  sql(asset('asset-new'));
  sql(note('note-other', { companyId: 'co-b', jobId: 'job-b', authorId: 'u-b', idempotencyKey: key('note-new') }));
  sql(note('note-short', { idempotencyKey: '12345678' }));
  sql(note('note-long', { idempotencyKey: 'k'.repeat(150) }));
  evidence.checks.push(
    'Keyed notes, job files and checklist uploads commit; a note without a key still commits; another company may use the same key; keys of 8 and 150 characters commit',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a note key is used once per company',
    note('x1', { idempotencyKey: key('note-new') }),
    'Note_companyId_idempotencyKey_key',
  );
  reject('a note key comes with its fingerprint', note('x2', { fingerprint: null }), 'Note_idempotency_check');
  reject('a note fingerprint comes with its key', note('x3', { idempotencyKey: null }), 'Note_idempotency_check');
  reject('a note key has at least 8 characters', note('x4', { idempotencyKey: '1234567' }), 'Note_idempotency_check');
  reject(
    'a note key has at most 150 characters',
    note('x5', { idempotencyKey: 'k'.repeat(151) }),
    'Note_idempotency_check',
  );
  reject(
    'a file key is used once per company',
    file('x6', { idempotencyKey: key('file-new') }),
    'Attachment_companyId_idempotencyKey_key',
  );
  reject('a file key comes with its fingerprint', file('x7', { fingerprint: null }), 'Attachment_idempotency_check');
  reject(
    'a file key has at least 8 characters',
    file('x8', { idempotencyKey: 'short' }),
    'Attachment_idempotency_check',
  );
  reject(
    'a checklist upload key is used once per company',
    asset('x9', { idempotencyKey: key('asset-new') }),
    'ChecklistAsset_companyId_idempotencyKey_key',
  );
  reject(
    'a checklist upload fingerprint comes with its key',
    asset('x10', { idempotencyKey: null }),
    'ChecklistAsset_idempotency_check',
  );
  reject(
    'a checklist upload key has at most 150 characters',
    asset('x11', { idempotencyKey: 'k'.repeat(151) }),
    'ChecklistAsset_idempotency_check',
  );
  assert.equal(sql(`SELECT count(*) FROM "Note";`), '6', 'rejected statements left notes unchanged');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} reused keys within a company, keys without fingerprints (and the reverse) and keys shorter than 8 or longer than 150 characters rejected for notes, job files and checklist uploads`,
  );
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
  const output = resolve(root, 'test-results/evidence/offline-sync-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Offline sync rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
