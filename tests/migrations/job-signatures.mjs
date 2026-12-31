// node --env-file=.env tests/migrations/job-signatures.mjs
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
const database = `fieldwork_migration_jobsig_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_jobsig_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/job-signatures.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-16T07:00:00.000'";
// The smallest PNG: 1×1, transparent.
const png =
  "decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=','base64')";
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Signature fixture A','Asia/Kolkata'),('co-b','Signature fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Office A','x','OFFICE'),('u-b','co-b','b@example.invalid','Office B','x','OFFICE');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('job-a','co-a',1,'client-a','Job A','ACTIVE',1000,0,1000,${at}),('job-plain','co-a',2,'client-a','Job plain','ACTIVE',0,0,0,${at}),('job-b','co-b',1,'client-b','Job B','ACTIVE',1000,0,1000,${at});
    COMMIT;`);
  const signature = (
    id,
    {
      company = 'co-a',
      job = 'job-a',
      name = 'Asha Client',
      type = 'image/png',
      image = png,
      snap = `'{"number":1,"totalCents":1000}'`,
      recorder = 'u-a',
      key = null,
      fingerprint = key && 'f'.repeat(64),
    } = {},
  ) =>
    `INSERT INTO "JobSignature" (id,"companyId","jobId","signerName",image,"imageType",snapshot,"recordedById","idempotencyKey",fingerprint) VALUES (${quote(id)},${quote(company)},${quote(job)},${quote(name)},${image},${quote(type)},${snap},${quote(recorder)},${key === null ? 'NULL' : quote(key)},${fingerprint === null ? 'NULL' : quote(fingerprint)});`;
  sql(signature('sig-1'));
  evidence.checks.push('A PNG signature with a job snapshot commits');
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
  reject('a signer name', signature('x1', { name: '  ' }), 'JobSignature_content_check');
  reject('a trimmed signer name', signature('x2', { name: ' Asha' }), 'JobSignature_content_check');
  reject('at most 120 characters', signature('x3', { name: 'a'.repeat(121) }), 'JobSignature_content_check');
  reject('PNG only', signature('x4', { type: 'image/jpeg' }), 'JobSignature_content_check');
  reject(
    'PNG bytes',
    signature('x5', { image: "decode('ffd8ffe000104a46494600010101004800480000ffdb','hex')" }),
    'JobSignature_content_check',
  );
  reject(
    'at most 1 MiB',
    signature('x6', { image: `${png} || decode(repeat('00', 1048576),'hex')` }),
    'JobSignature_content_check',
  );
  reject('a snapshot object', signature('x7', { snap: `'[1,2]'` }), 'JobSignature_content_check');
  reject('a key of 8 characters', signature('x10', { key: 'short' }), 'JobSignature_idempotency_check');
  reject(
    'a key with a fingerprint',
    signature('x11', { key: 'signature-1', fingerprint: null }),
    'JobSignature_idempotency_check',
  );
  sql(`BEGIN; ${signature('sig-key', { key: 'signature-1' })} ROLLBACK;`);
  reject(
    'one signature for a key',
    `BEGIN; ${signature('sig-key', { key: 'signature-1' })} ${signature('x12', { key: 'signature-1' })} COMMIT;`,
    'JobSignature_companyId_idempotencyKey_key',
  );
  reject('a job of the same company', signature('x8', { job: 'job-b' }), 'JobSignature_job_scope_fkey');
  reject('a recorder of the same company', signature('x9', { recorder: 'u-b' }), 'JobSignature_recorder_scope_fkey');
  reject(
    'signatures are not edited',
    `UPDATE "JobSignature" SET "signerName"='Someone else' WHERE id='sig-1';`,
    'JobSignature_append_only_check',
  );
  reject(
    'signatures are not removed',
    `DELETE FROM "JobSignature" WHERE id='sig-1';`,
    'JobSignature_append_only_check',
  );
  reject('a signed job is not deleted', `DELETE FROM "Job" WHERE id='job-a';`, 'JobSignature_');
  assert.equal(sql(`SELECT count(*) FROM "JobSignature";`), '1', 'rejected statements left rows unchanged');
  sql(`DELETE FROM "Job" WHERE id='job-plain';`);
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid names, images and snapshots, cross-company jobs or recorders, edits, removals and deleting a signed job rejected; an unsigned job can still be deleted`,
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
  const output = resolve(root, 'test-results/evidence/job-signatures-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Job signature rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
