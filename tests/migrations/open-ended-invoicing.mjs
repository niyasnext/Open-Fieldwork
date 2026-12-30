// node --env-file=.env tests/migrations/open-ended-invoicing.mjs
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
const database = `fieldwork_migration_open_ended_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_open_ended_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/open-ended-invoicing.mjs',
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
  const jobs = ['finite', 'custom', 'close', 'close-start', 'none', 'visit', 'open', 'open-custom'];
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone") VALUES ('co-a','Open-ended fixture','Asia/Dubai');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP);
    INSERT INTO "Job" ("id","companyId","number","clientId","title","status","recurringRule","billingBasis","subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ${jobs.map((name, index) => `('job-${name}','co-a',${index + 1},'client-a','Job ${name}','ACTIVE','{"frequency":"MONTHLY"}','FIXED_PERIOD',10000,0,10000,CURRENT_TIMESTAMP)`).join(',\n      ')};
    INSERT INTO "JobInvoicingPlan" ("id","companyId","jobId","mode","origin","startDate","endDate","custom","timeZone","updatedAt") VALUES
      ('plan-finite','co-a','job-finite','MONTH_END','EXPLICIT','2026-01-15','2026-12-31',NULL,'Asia/Dubai',CURRENT_TIMESTAMP),
      ('plan-custom','co-a','job-custom','CUSTOM','EXPLICIT','2026-01-01','2030-12-31','{"unit":"MONTH","interval":1,"monthDays":[1]}','Asia/Dubai',CURRENT_TIMESTAMP),
      ('plan-close','co-a','job-close','ON_CLOSE','DEFAULT',NULL,NULL,NULL,'Asia/Dubai',CURRENT_TIMESTAMP),
      ('plan-close-start','co-a','job-close-start','ON_CLOSE','EXPLICIT','2026-02-01',NULL,NULL,'Asia/Dubai',CURRENT_TIMESTAMP),
      ('plan-none','co-a','job-none','NONE','EXPLICIT',NULL,NULL,NULL,'Asia/Dubai',CURRENT_TIMESTAMP),
      ('plan-visit','co-a','job-visit','AFTER_VISIT','EXPLICIT',NULL,NULL,NULL,'Asia/Dubai',CURRENT_TIMESTAMP);
    COMMIT;`);
  sql(`INSERT INTO "JobInvoicingPlan" ("id","companyId","jobId","mode","origin","startDate","endDate","custom","timeZone","updatedAt") VALUES
      ('plan-open','co-a','job-open','MONTH_END','EXPLICIT','2026-10-01',NULL,NULL,'Asia/Dubai',CURRENT_TIMESTAMP),
      ('plan-open-custom','co-a','job-open-custom','CUSTOM','EXPLICIT','2020-01-06',NULL,'{"unit":"WEEK","interval":2,"weekdays":[1]}','Asia/Dubai',CURRENT_TIMESTAMP);
    UPDATE "JobInvoicingPlan" SET "endDate"=NULL, version=version+1 WHERE id='plan-finite';
    UPDATE "JobInvoicingPlan" SET "endDate"='2027-03-31', version=version+1 WHERE id='plan-open';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "endDate") ORDER BY id) FROM "JobInvoicingPlan" WHERE id IN ('plan-finite','plan-open','plan-open-custom');`,
    ),
    [
      ['plan-finite', null],
      ['plan-open', '2027-03-31'],
      ['plan-open-custom', null],
    ],
  );
  evidence.checks.push(
    'Month-end and custom plans can have no end date (including one started years earlier), a finite plan can drop its end date and an open-ended one can gain one',
  );
  const rejected = [];
  // An impossible date fails the check's date cast (22008) before the check can name itself; it is refused all the same.
  const reject = (label, statement, expected = /JobInvoicingPlan_dates_check/) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(expected.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      constraint: output.includes('JobInvoicingPlan_dates_check') ? 'JobInvoicingPlan_dates_check' : null,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  };
  reject(
    'a calendar plan without a start',
    `UPDATE "JobInvoicingPlan" SET "startDate"=NULL WHERE id='plan-open-custom';`,
  );
  reject('an end before the start', `UPDATE "JobInvoicingPlan" SET "endDate"='2026-09-30' WHERE id='plan-open';`);
  reject(
    'an end more than five years after the start',
    `UPDATE "JobInvoicingPlan" SET "endDate"='2031-10-02' WHERE id='plan-open';`,
  );
  reject(
    'an end date on an on-close plan',
    `UPDATE "JobInvoicingPlan" SET "endDate"='2026-12-31' WHERE id='plan-close-start';`,
  );
  reject(
    'dates on a plan with no reminders',
    `UPDATE "JobInvoicingPlan" SET "startDate"='2026-01-01' WHERE id='plan-none';`,
  );
  reject('dates on an after-visit plan', `UPDATE "JobInvoicingPlan" SET "endDate"='2026-12-31' WHERE id='plan-visit';`);
  reject(
    'a date that does not exist',
    `UPDATE "JobInvoicingPlan" SET "startDate"='2026-02-30' WHERE id='plan-open-custom';`,
    /JobInvoicingPlan_dates_check|22008/,
  );
  reject(
    'a date outside the supported years',
    `UPDATE "JobInvoicingPlan" SET "startDate"='1899-12-31' WHERE id='plan-open-custom';`,
  );
  assert.equal(
    sql(`SELECT coalesce("endDate",'none') || ':' || "startDate" FROM "JobInvoicingPlan" WHERE id='plan-open-custom';`),
    'none:2020-01-06',
    'refused changes leave the row unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: a calendar plan without a start, an end before the start or over five years after it, an end date on an on-close plan, dates on a none or after-visit plan, and invalid or out-of-range dates`,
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
  const output = resolve(root, 'test-results/evidence/open-ended-invoicing-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Open-ended invoicing rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
