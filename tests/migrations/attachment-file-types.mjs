// node --env-file=.env tests/migrations/attachment-file-types.mjs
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
const database = `fieldwork_migration_files_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_files_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/attachment-file-types.mjs',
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
  const at = "'2026-10-18T07:00:00.000'";
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','File types fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','files@example.invalid','Admin','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Roof repair',0,0,0,${at});
    INSERT INTO "Attachment" (id,"companyId","jobId","clientId","uploadedById","fileName","contentType",size,"objectKey",status,"createdAt","completedAt") VALUES
      ('file-jpeg','co-a','job-a',NULL,'u-a','roof.jpg','image/jpeg',2048,'co-a/job-a/jpeg','READY',${at},${at}),
      ('file-png','co-a',NULL,'client-a','u-a','gate.png','image/png',20971520,'co-a/client-a/png','READY',${at},${at}),
      ('file-webp','co-a','job-a',NULL,'u-a','deck.webp','image/webp',1024,'co-a/job-a/webp','PENDING',${at},NULL),
      ('file-pdf','co-a',NULL,'client-a','u-a','survey.pdf','application/pdf',4096,'co-a/client-a/pdf','READY',${at},${at});
    COMMIT;`);
  const types = [
    'image/gif',
    'image/avif',
    'text/csv',
    'text/plain',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'video/mp4',
    'audio/aac',
    'audio/mpeg',
    'audio/wav',
  ];
  sql(
    types
      .map(
        (type, index) =>
          `INSERT INTO "Attachment" (id,"companyId","clientId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('new-${index}','co-a','client-a','u-a','file-${index}',${quote(type)},${index === 10 ? 500000000 : 100},'co-a/client-a/new-${index}');`,
      )
      .join('\n'),
  );
  assert.equal(sql(`SELECT count(*) FROM "Attachment" WHERE id LIKE 'new-%';`), String(types.length));
  assert.equal(sql(`SELECT size FROM "Attachment" WHERE "contentType"='video/mp4';`), '500000000');
  evidence.checks.push(`${types.length} other types store, and a 500 MB video`);
  const rejected = [];
  const reject = (label, constraint, statement) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  const insert = (id, type, size) =>
    `INSERT INTO "Attachment" (id,"companyId","clientId","uploadedById","fileName","contentType",size,"objectKey") VALUES (${quote(id)},'co-a','client-a','u-a','x',${quote(type)},${size},${quote(`co-a/${id}`)});`;
  reject('a file over 500 MB', 'Attachment_size_check', insert('too-big', 'video/mp4', 500000001));
  reject('an empty file', 'Attachment_size_check', insert('empty', 'text/plain', 0));
  reject('HTML', 'Attachment_content_type_check', insert('html', 'text/html', 10));
  reject('SVG', 'Attachment_content_type_check', insert('svg', 'image/svg+xml', 10));
  reject('an executable', 'Attachment_content_type_check', insert('exe', 'application/x-msdownload', 10));
  reject('a QuickTime video', 'Attachment_content_type_check', insert('mov', 'video/quicktime', 10));
  reject('an upper-case type', 'Attachment_content_type_check', insert('upper', 'IMAGE/PNG', 10));
  reject(
    'changing a stored type to HTML',
    'Attachment_content_type_check',
    `UPDATE "Attachment" SET "contentType"='text/html' WHERE id='file-pdf';`,
  );
  assert.equal(
    sql(`SELECT "contentType" FROM "Attachment" WHERE id='file-pdf';`),
    'application/pdf',
    'rejected changes leave the row unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: over 500 MB, empty, HTML, SVG, an executable, a QuickTime video, an upper-case type and changing a stored type to HTML`,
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
  const output = resolve(root, 'test-results/evidence/attachment-file-types-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Attachment file types rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
