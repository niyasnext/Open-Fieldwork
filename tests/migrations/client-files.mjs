// node --env-file=.env tests/migrations/client-files.mjs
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
const database = `fieldwork_migration_cfil_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_cfil_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-files.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Client files fixture A','Asia/Kolkata'),('co-b','Client files fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','files-a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','files-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-a2','co-a','Client A2',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Roof repair',0,0,0,${at}),('job-b','co-b',1,'client-b','Other job',0,0,0,${at});
    INSERT INTO "Attachment" (id,"companyId","jobId","uploadedById","fileName","contentType",size,"objectKey",status,"createdAt","completedAt") VALUES
      ('file-ready','co-a','job-a','u-a','roof.jpg','image/jpeg',2048,'co-a/job-a/ready','READY',${at},${at}),
      ('file-pending','co-a','job-a','u-a','plan.pdf','application/pdf',4096,'co-a/job-a/pending','PENDING',${at},NULL),
      ('file-b','co-b','job-b','u-b','other.png','image/png',1024,'co-b/job-b/other','READY',${at},${at});
    COMMIT;`);
  sql(`INSERT INTO "Attachment" (id,"companyId","clientId","uploadedById","fileName","contentType",size,"objectKey") VALUES
      ('file-client','co-a','client-a','u-a','site-survey.pdf','application/pdf',8192,'co-a/clients/client-a/survey'),
      ('file-client2','co-a','client-a2','u-a','gate.jpg','image/jpeg',512,'co-a/clients/client-a2/gate');
    UPDATE "Attachment" SET status='READY',"completedAt"=${at} WHERE id IN ('file-client','file-pending');`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, status) ORDER BY id) FROM "Attachment" WHERE id IN ('file-client','file-pending');`,
    ),
    [
      ['file-client', 'READY'],
      ['file-pending', 'READY'],
    ],
  );
  evidence.checks.push('Client files can be added and completed; a pending job file still completes');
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
  const insert = (id, owner) => {
    const columns = Object.keys(owner)
        .map((column) => `${identifier(column)},`)
        .join(''),
      values = Object.values(owner)
        .map((value) => `${quote(value)},`)
        .join('');
    return `INSERT INTO "Attachment" (id,"companyId",${columns}"uploadedById","fileName","contentType",size,"objectKey") VALUES (${quote(id)},'co-a',${values}'u-a','x.pdf','application/pdf',10,${quote(`co-a/${id}`)});`;
  };
  reject('a file needs an owner', insert('no-owner', {}), 'Attachment_owner_check');
  reject(
    'a file has one owner, not a job and a client',
    insert('two-owners', { jobId: 'job-a', clientId: 'client-a' }),
    'Attachment_owner_check',
  );
  reject(
    'a client file belongs to a client of its company',
    insert('foreign-client', { clientId: 'client-b' }),
    'Attachment_company_check',
  );
  reject(
    'a job file belongs to a job of its company',
    insert('foreign-job', { jobId: 'job-b' }),
    'Attachment_company_check',
  );
  reject(
    'a client file cannot move to another client',
    `UPDATE "Attachment" SET "clientId"='client-a2' WHERE id='file-client';`,
    'Attachment_owner_fixed',
  );
  reject(
    'a job file cannot become a client file',
    `UPDATE "Attachment" SET "jobId"=NULL,"clientId"='client-a' WHERE id='file-ready';`,
    'Attachment_owner_fixed',
  );
  reject(
    'a client with files cannot be deleted',
    `DELETE FROM "Client" WHERE id='client-a2';`,
    'Attachment_clientId_fkey',
  );
  assert.deepEqual(
    data(`SELECT jsonb_agg(jsonb_build_array(id, "jobId", "clientId") ORDER BY id) FROM "Attachment";`),
    [
      ['file-b', 'job-b', null],
      ['file-client', null, 'client-a'],
      ['file-client2', null, 'client-a2'],
      ['file-pending', 'job-a', null],
      ['file-ready', 'job-a', null],
    ],
    'rejected statements changed nothing',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: a file without an owner or with two, an owner from another company, moving a file to another owner, and deleting a client that has files`,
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
  const output = resolve(root, 'test-results/evidence/client-files-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client files rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
