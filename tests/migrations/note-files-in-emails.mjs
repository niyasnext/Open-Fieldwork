// node --env-file=.env tests/migrations/note-files-in-emails.mjs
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
const database = `fieldwork_migration_note_email_files_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_note_email_files_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/note-files-in-emails.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Email files fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','email-files-a@example.invalid','Admin A','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Hedges',0,0,0,${at});
    INSERT INTO "Note" (id,"companyId","clientId","authorId",body,linked,"linkedTo") VALUES ('n-client','co-a','client-a','u-a','Gate photo',false,'{}');
    INSERT INTO "Attachment" (id,"companyId","noteId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt","createdAt") VALUES ('f-note','co-a','n-client','u-a','gate.png','image/png',900,'k-note','READY',${at},${at}),('f-removed','co-a','n-client','u-a','old.png','image/png',800,'k-removed','READY',${at},${at});
    INSERT INTO "Attachment" (id,"companyId","noteId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('f-pending','co-a','n-client','u-a','late.png','image/png',700,'k-pending');
    INSERT INTO "Attachment" (id,"companyId","jobId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt") VALUES ('f-job','co-a','job-a','u-a','plan.pdf','application/pdf',1200,'k-job','READY',${at});
    UPDATE "Attachment" SET "removedAt" = ${at}, "removedById" = 'u-a' WHERE id = 'f-removed';
    COMMIT;`);
  sql(
    `UPDATE "Attachment" SET "sentToClientAt" = '2026-10-18T08:00:00' WHERE id = 'f-note'; UPDATE "Attachment" SET "sentToClientAt" = '2026-10-18T08:00:00' WHERE id = 'f-removed';`,
  );
  sql(`UPDATE "Attachment" SET "sentToClientAt" = '2026-10-18T08:00:00' WHERE id = 'f-note';`);
  evidence.checks.push(
    'A ready note file (also one removed later from its note) records when it went to a client; setting the same time again is accepted',
  );
  const rejected = [];
  const reject = (label, statement, expected) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(expected.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
      reason: output.match(/ERROR:\s+\w{5}:\s+([^\n]+)/)?.[1]?.slice(0, 200) ?? null,
    });
  };
  reject(
    'a file still uploading',
    `UPDATE "Attachment" SET "sentToClientAt" = '2026-10-18T08:00:00' WHERE id = 'f-pending';`,
    /Attachment_sent_check/,
  );
  reject(
    'a job file (not a note file)',
    `UPDATE "Attachment" SET "sentToClientAt" = '2026-10-18T08:00:00' WHERE id = 'f-job';`,
    /Attachment_sent_check/,
  );
  reject(
    'a time before the upload',
    `UPDATE "Attachment" SET "sentToClientAt" = '2026-10-18T06:00:00' WHERE id = 'f-pending' OR id = 'f-removed';`,
    /Attachment_sent_check|Attachment_sent_fixed/,
  );
  reject(
    'a later time over the first',
    `UPDATE "Attachment" SET "sentToClientAt" = '2026-10-19T08:00:00' WHERE id = 'f-note';`,
    /Attachment_sent_fixed/,
  );
  reject(
    'making a sent file internal again',
    `UPDATE "Attachment" SET "sentToClientAt" = NULL WHERE id = 'f-note';`,
    /Attachment_sent_fixed/,
  );
  evidence.rejectedMutations = rejected;
  assert.equal(
    sql(
      `SELECT string_agg(id || ':' || coalesce(to_char("sentToClientAt", 'YYYY-MM-DD HH24:MI'), '-'), ',' ORDER BY id) FROM "Attachment";`,
    ),
    'f-job:-,f-note:2026-10-18 08:00,f-pending:-,f-removed:2026-10-18 08:00',
    'refused writes change nothing',
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: a file still uploading, a job file, a time before the upload, a later time over the first and clearing a sent file; stored times unchanged`,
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
  const output = resolve(root, 'test-results/evidence/note-files-in-emails-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Note files in emails rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
