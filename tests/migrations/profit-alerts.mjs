// node --env-file=.env tests/migrations/profit-alerts.mjs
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
const database = `fieldwork_migration_profit_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_profit_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/profit-alerts.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-16T07:00:00.000'";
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Profit fixture A','Asia/Kolkata'),('co-b','Profit fixture B','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('job-a','co-a',1,'client-a','Job A','ACTIVE',1000,0,1000,${at}),('job-a2','co-a',2,'client-a','Job A2','COMPLETED',1000,0,1000,${at}),('job-b','co-b',1,'client-b','Job B','ACTIVE',1000,0,1000,${at});
    COMMIT;`);
  assert.equal(
    sql(`SELECT count(*) FROM "Company" WHERE "profitAlertBps" IS NOT NULL OR "profitDigestSentAt" IS NOT NULL;`),
    '0',
    'A company starts with the alert off',
  );
  evidence.checks.push('A company starts with the alert off');
  sql(`UPDATE "Company" SET "profitAlertBps"=5000 WHERE id='co-a';`);
  const flag = (id, { company = 'co-a', job = 'job-a', margin = 4200, threshold = 5000 } = {}) =>
    `INSERT INTO "JobProfitFlag" (id,"companyId","jobId","marginBps","thresholdBps","flaggedAt") VALUES (${quote(id)},${quote(company)},${quote(job)},${margin},${threshold},${at});`;
  sql(flag('flag-1'));
  sql(flag('flag-2', { job: 'job-a2', margin: -2000000000 }));
  evidence.checks.push('A 50% alert and flags at 42% and at a large loss commit');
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
  reject('an alert above 0%', `UPDATE "Company" SET "profitAlertBps"=0 WHERE id='co-b';`, 'Company_profit_alert_check');
  reject(
    'an alert of at most 100%',
    `UPDATE "Company" SET "profitAlertBps"=10001 WHERE id='co-b';`,
    'Company_profit_alert_check',
  );
  reject(
    'a flagged margin below the alert',
    flag('x1', { job: 'job-b', company: 'co-b', margin: 5000 }),
    'JobProfitFlag_margin_check',
  );
  reject(
    'a flag threshold of at most 100%',
    flag('x2', { job: 'job-b', company: 'co-b', margin: 100, threshold: 10001 }),
    'JobProfitFlag_margin_check',
  );
  reject(
    'a flag threshold above 0%',
    flag('x3', { job: 'job-b', company: 'co-b', margin: -1, threshold: 0 }),
    'JobProfitFlag_margin_check',
  );
  reject('one flag per job', flag('x4'), 'JobProfitFlag_jobId_key');
  reject('a job of the same company', flag('x5', { job: 'job-b' }), 'JobProfitFlag_job_scope_fkey');
  assert.equal(sql(`SELECT count(*) FROM "JobProfitFlag";`), '2', 'rejected statements left rows unchanged');
  sql(`UPDATE "Company" SET "profitAlertBps"=NULL WHERE id='co-a';`);
  sql(`DELETE FROM "Job" WHERE id='job-a2';`);
  assert.equal(
    sql(`SELECT count(*) FROM "JobProfitFlag" WHERE "jobId"='job-a2';`),
    '0',
    'a deleted job takes its flag with it',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} out-of-range alerts and thresholds, margins not below the alert, duplicate flags and cross-company jobs rejected; the alert can be turned off, and deleting a job removes its flag`,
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
  const output = resolve(root, 'test-results/evidence/profit-alerts-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Profit alert rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
