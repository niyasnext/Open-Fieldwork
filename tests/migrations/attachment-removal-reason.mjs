// node --env-file=.env tests/migrations/attachment-removal-reason.mjs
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
const database = `fieldwork_migration_file_removal_reason_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_file_removal_reason_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/attachment-removal-reason.mjs',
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
  const at = 'CURRENT_TIMESTAMP';
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','File removal reason fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','file-reason-a@example.invalid','Admin A','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Hedges',0,0,0,${at});
    INSERT INTO "Note" (id,"companyId","clientId","authorId",body,linked) VALUES ('n-client','co-a','client-a','u-a','Gate photo',false);
    INSERT INTO "Attachment" (id,"companyId","jobId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt") VALUES ('f-job','co-a','job-a','u-a','roof.png','image/png',900,'k-job','READY',${at}),('f-job-2','co-a','job-a','u-a','gutter.png','image/png',900,'k-job-2','READY',${at});
    INSERT INTO "Attachment" (id,"companyId","clientId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt") VALUES ('f-client','co-a','client-a','u-a','plan.pdf','application/pdf',900,'k-client','READY',${at});
    INSERT INTO "Attachment" (id,"companyId","noteId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt") VALUES ('f-note','co-a','n-client','u-a','gate.png','image/png',900,'k-note','READY',${at}),('f-note-old','co-a','n-client','u-a','old.png','image/png',900,'k-note-old','READY',${at});
    INSERT INTO "Attachment" (id,"companyId","jobId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('f-pending','co-a','job-a','u-a','late.png','image/png',700,'k-pending');
    UPDATE "Attachment" SET "removedAt"=${at},"removedById"='u-a' WHERE id='f-note-old';
    COMMIT;`);

  sql(
    `BEGIN; UPDATE "Attachment" SET "removedAt"=CURRENT_TIMESTAMP,"removedById"='u-a',"removalReason"='Uploaded to the wrong job' WHERE id='f-job'; COMMIT;`,
  );
  sql(
    `BEGIN; UPDATE "Attachment" SET "removedAt"=CURRENT_TIMESTAMP,"removedById"='u-a',"removalReason"='Superseded plan' WHERE id='f-client'; COMMIT;`,
  );
  sql(`BEGIN; UPDATE "Attachment" SET "removedAt"=CURRENT_TIMESTAMP,"removedById"='u-a' WHERE id='f-note'; COMMIT;`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "removedAt" IS NOT NULL, "removalReason") ORDER BY id) FROM "Attachment";`,
    ),
    [
      ['f-client', true, 'Superseded plan'],
      ['f-job', true, 'Uploaded to the wrong job'],
      ['f-job-2', false, null],
      ['f-note', true, null],
      ['f-note-old', true, null],
      ['f-pending', false, null],
    ],
  );
  evidence.checks.push(
    'A job file and a client file are removed with reasons; a note file is still removed without one',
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
  const remove = (id, reason) =>
    `UPDATE "Attachment" SET "removedAt"=CURRENT_TIMESTAMP,"removedById"='u-a',"removalReason"=${reason === null ? 'NULL' : quote(reason)} WHERE id='${id}';`;
  reject('a job file removed without a reason', remove('f-job-2', null), 'Attachment_removal_check');
  reject('an empty reason', remove('f-job-2', '   '), 'Attachment_removal_check');
  reject('a reason with surrounding spaces', remove('f-job-2', ' Wrong job '), 'Attachment_removal_check');
  reject('a reason over 500 characters', remove('f-job-2', 'x'.repeat(501)), 'Attachment_removal_check');
  reject(
    'a reason without a removal',
    `UPDATE "Attachment" SET "removalReason"='Not removed' WHERE id='f-job-2';`,
    'Attachment_removal_check',
  );
  reject('removing an unfinished upload', remove('f-pending', 'Never finished'), 'Attachment_removal_check');
  reject(
    'a removal without who',
    `UPDATE "Attachment" SET "removedAt"=CURRENT_TIMESTAMP,"removalReason"='Wrong job' WHERE id='f-job-2';`,
    'Attachment_removal_check',
  );
  reject(
    'changing the reason afterwards',
    `UPDATE "Attachment" SET "removalReason"='Another reason' WHERE id='f-job';`,
    'Attachment_removed_fixed',
  );
  reject(
    'putting a removed file back',
    `UPDATE "Attachment" SET "removedAt"=NULL,"removedById"=NULL,"removalReason"=NULL WHERE id='f-client';`,
    'Attachment_removed_fixed',
  );
  reject(
    'adding a reason to an earlier note removal',
    `UPDATE "Attachment" SET "removalReason"='Late reason' WHERE id='f-note-old';`,
    'Attachment_removed_fixed',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "removedAt" IS NOT NULL, "removalReason") ORDER BY id) FROM "Attachment";`,
    ),
    [
      ['f-client', true, 'Superseded plan'],
      ['f-job', true, 'Uploaded to the wrong job'],
      ['f-job-2', false, null],
      ['f-note', true, null],
      ['f-note-old', true, null],
      ['f-pending', false, null],
    ],
    'rejected writes changed nothing',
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
  const output = resolve(root, 'test-results/evidence/attachment-removal-reason-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Attachment removal reason rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
