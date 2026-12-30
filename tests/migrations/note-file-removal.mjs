// node --env-file=.env tests/migrations/note-file-removal.mjs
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
const database = `fieldwork_migration_nfrm_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_nfrm_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/note-file-removal.mjs',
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
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','File removal fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','file-removal-a@example.invalid','Admin A','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Hedges',0,0,0,${at});
    INSERT INTO "Note" (id,"companyId","clientId","authorId",body,linked) VALUES ('n-client','co-a','client-a','u-a','Gate photo',false);
    INSERT INTO "Attachment" (id,"companyId","noteId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt") VALUES ('f-note','co-a','n-client','u-a','gate.png','image/png',900,'k-note','READY',${at}),('f-note-2','co-a','n-client','u-a','side.png','image/png',800,'k-note-2','READY',${at});
    INSERT INTO "Attachment" (id,"companyId","noteId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('f-pending','co-a','n-client','u-a','late.png','image/png',700,'k-pending');
    INSERT INTO "Attachment" (id,"companyId","jobId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt") VALUES ('f-job','co-a','job-a','u-a','plan.pdf','application/pdf',1200,'k-job','READY',${at});
    INSERT INTO "Attachment" (id,"companyId","clientId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt") VALUES ('f-client','co-a','client-a','u-a','deed.pdf','application/pdf',1100,'k-client','READY',${at});
    COMMIT;`);
  sql(`UPDATE "Attachment" SET "removedAt"=${at}, "removedById"='u-a' WHERE id='f-note';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "removedAt" IS NOT NULL, "objectKey") ORDER BY id) FROM "Attachment" WHERE "noteId" IS NOT NULL;`,
    ),
    [
      ['f-note', true, 'k-note'],
      ['f-note-2', false, 'k-note-2'],
      ['f-pending', false, 'k-pending'],
    ],
  );
  evidence.checks.push('A completed note file can be removed (when and by whom), keeping its row and stored object');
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
    'a removal names who removed it',
    `UPDATE "Attachment" SET "removedAt"=${at} WHERE id='f-note-2';`,
    'Attachment_removal_check',
  );
  reject(
    'a job file is not removed',
    `UPDATE "Attachment" SET "removedAt"=${at}, "removedById"='u-a' WHERE id='f-job';`,
    'Attachment_removal_check',
  );
  reject(
    'a client file is not removed',
    `UPDATE "Attachment" SET "removedAt"=${at}, "removedById"='u-a' WHERE id='f-client';`,
    'Attachment_removal_check',
  );
  reject(
    'an unfinished upload is not removed',
    `UPDATE "Attachment" SET "removedAt"=${at}, "removedById"='u-a' WHERE id='f-pending';`,
    'Attachment_removal_check',
  );
  reject(
    'a removed file is not restored',
    `UPDATE "Attachment" SET "removedAt"=NULL, "removedById"=NULL WHERE id='f-note';`,
    'Attachment_removed_fixed',
  );
  reject(
    'a removal keeps its person',
    `UPDATE "Attachment" SET "removedById"='u-b' WHERE id='f-note';`,
    'Attachment_removed_fixed',
  );
  assert.deepEqual(
    data(`SELECT jsonb_agg(jsonb_build_array(id, "removedAt" IS NOT NULL) ORDER BY id) FROM "Attachment";`),
    [
      ['f-client', false],
      ['f-job', false],
      ['f-note', true],
      ['f-note-2', false],
      ['f-pending', false],
    ],
    'rejected statements changed nothing',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: a removal without its person, removing a job file, a client file or an unfinished upload, restoring a removed file and changing who removed it`,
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
  const output = resolve(root, 'test-results/evidence/note-file-removal-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Note file removal rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
