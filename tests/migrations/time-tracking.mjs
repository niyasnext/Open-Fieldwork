// Run from any working directory:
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
assert.ok(
  ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(connection.hostname),
  'Migration check requires a local DATABASE_URL',
);
assert.equal(connection.protocol, 'postgresql:', 'Expected PostgreSQL DATABASE_URL');
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1';
const username = decodeURIComponent(connection.username);
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
assert.match(username, /^[A-Za-z_][A-Za-z0-9_]*$/);
// The generated name is never accepted from environment or command line.
const database = `fieldwork_migration_time_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactDisposableName = /^fieldwork_migration_time_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactDisposableName);
assert.ok(database.length <= 63);
assert.notEqual(database, 'open_fieldwork');
assert.notEqual(database, 'open_fieldwork_test');
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
function sql(text, target = database, expectedFailure = false) {
  assert.ok(target === 'postgres' || target === database, 'Unexpected SQL target');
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
      target,
    ],
    {
      input: text,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  if (expectedFailure) {
    assert.notEqual(result.status, 0, 'Expected SQL invariant violation');
    return result.stderr;
  }
  if (result.error || result.status !== 0)
    throw new Error(`PostgreSQL check failed: ${(result.error?.message ?? result.stderr).slice(0, 1600)}`);
  return result.stdout.trim();
}
const data = (text) => JSON.parse(sql(text));
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/time-tracking.mjs',
  database,
  status: 'RUNNING',
  cleanup: 'PENDING',
  checks: [],
  migrationSha256: {},
};
let created = false;
let failure;
try {
  assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
  sql(`CREATE DATABASE ${identifier(database)};`, 'postgres');
  created = true;
  evidence.postgresqlVersion = sql('SHOW server_version;');
  for (const migration of migrations) {
    const source = readFileSync(resolve(dir, migration, 'migration.sql'), 'utf8');
    sql(source);
    evidence.migrationSha256[migration] = sha256(source);
  }
  sql(`
    INSERT INTO "Company" ("id","name") VALUES ('legacy-company-a','Migration fixture A'),('legacy-company-b','Migration fixture B');
    INSERT INTO "User" ("id","companyId","name","email","passwordHash","hourlyCostCents") VALUES
      ('legacy-worker-a','legacy-company-a','Worker A','migration-a@example.invalid','non-authenticating-test-placeholder',99999),
      ('legacy-worker-a2','legacy-company-a','Worker A2','migration-a2@example.invalid','non-authenticating-test-placeholder',88888),
      ('legacy-worker-b','legacy-company-b','Worker B','migration-b@example.invalid','non-authenticating-test-placeholder',77777);
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES
      ('legacy-client-a','legacy-company-a','Client A','2024-01-01'),('legacy-client-b','legacy-company-b','Client B','2024-01-01');
    INSERT INTO "Job" ("id","companyId","number","clientId","title","subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('legacy-job-a','legacy-company-a',1,'legacy-client-a','Job A',10000,0,10000,'2024-01-01'),
      ('legacy-job-b','legacy-company-b',1,'legacy-client-b','Job B',20000,0,20000,'2024-01-01');
    INSERT INTO "Visit" ("id","companyId","jobId","startAt","endAt","updatedAt") VALUES
      ('legacy-visit-a','legacy-company-a','legacy-job-a','2024-01-01T09:00:00','2024-01-01T10:00:00','2024-01-01');
    INSERT INTO "TimeCategory" ("id","companyId","code","name","builtIn","updatedAt") VALUES
      ('category-job-a','legacy-company-a','JOB','Job',true,'2024-01-01'),('category-visit-a','legacy-company-a','VISIT','Visit',true,'2024-01-01'),
      ('category-general-a','legacy-company-a','GENERAL','General',true,'2024-01-01'),
      ('category-job-b','legacy-company-b','JOB','Job',true,'2024-01-01'),('category-general-b','legacy-company-b','GENERAL','General',true,'2024-01-01');
    INSERT INTO "TimeEntry" ("id","companyId","userId","categoryId","categoryCode","categoryName","jobId","visitId","startedAt","endedAt","durationSeconds","durationMinutes","hourlyCostCents","note","updatedAt") VALUES
      ('legacy-600ms','legacy-company-a','legacy-worker-a','category-job-a','JOB','Job','legacy-job-a',NULL,'2024-01-01T09:00:00.100','2024-01-01T09:00:00.700',1,0,12345,'600ms, stored as one second','2024-01-01T12:34:56.789'),
      ('legacy-1600ms','legacy-company-a','legacy-worker-a','category-visit-a','VISIT','Visit','legacy-job-a','legacy-visit-a','2024-01-01T09:01:00.200','2024-01-01T09:01:01.800',2,0,67890,'Worker''s visit – stored as two seconds','2024-01-02T03:04:05.678'),
      ('legacy-61seconds','legacy-company-b','legacy-worker-b','category-job-b','JOB','Job','legacy-job-b',NULL,'2024-02-01T10:00:00.000','2024-02-01T10:01:01.000',61,1,98765,NULL,'2024-02-02T03:04:05.678');
  `);
  const snapshot = () => data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "TimeEntry" t WHERE id LIKE 'legacy-%';`);
  const before = snapshot();
  assert.ok(
    before.every((row) => row.payable && row.source === 'MANUAL' && row.status === 'UNAPPROVED' && row.version === 1),
    'an entry starts payable, manual and unapproved',
  );
  evidence.checks.push('Finished job and visit entries store with rounded seconds and start payable and unapproved');
  const running = (id, companyId, userId) => `INSERT INTO "TimeEntry"
    ("id","companyId","userId","categoryId","categoryCode","categoryName","source","startedAt","durationSeconds","durationMinutes","hourlyCostCents","updatedAt")
    SELECT ${quote(id)},${quote(companyId)},${quote(userId)},"id",'GENERAL','General','TIMER','2026-01-01T09:00:00',0,0,1000,'2026-01-01T09:00:00'
    FROM "TimeCategory" WHERE "companyId"=${quote(companyId)} AND "code"='GENERAL';`;
  sql(running('timer-a', 'legacy-company-a', 'legacy-worker-a'));
  const duplicate = sql(running('timer-a-duplicate', 'legacy-company-a', 'legacy-worker-a'), database, true);
  assert.match(duplicate, /23505/);
  assert.match(duplicate, /TimeEntry_one_active_per_employee/);
  sql(running('timer-a2', 'legacy-company-a', 'legacy-worker-a2'));
  sql(running('timer-b', 'legacy-company-b', 'legacy-worker-b'));
  assert.equal(sql(`SELECT count(*) FROM "TimeEntry" WHERE "endedAt" IS NULL AND "deletedAt" IS NULL;`), '3');
  sql(`UPDATE "TimeEntry" SET "endedAt"="startedAt","version"="version"+1 WHERE "id"='timer-a';`);
  assert.equal(sql(`SELECT "durationSeconds" FROM "TimeEntry" WHERE "id"='timer-a' AND "endedAt"="startedAt";`), '0');
  sql(running('timer-a-replacement', 'legacy-company-a', 'legacy-worker-a'));
  assert.equal(sql(`SELECT count(*) FROM "TimeEntry" WHERE "userId"='legacy-worker-a' AND "endedAt" IS NULL;`), '1');
  const invalidManual = sql(`UPDATE "TimeEntry" SET "source"='MANUAL' WHERE "id"='timer-a';`, database, true);
  assert.match(invalidManual, /23514/);
  assert.match(invalidManual, /TimeEntry_dates_check/);
  assert.deepEqual(snapshot(), before, 'Constraint exercises must not alter the finished entries');
  evidence.checks.push(
    'Database rejects a second active timer with 23505; different employees/companies can run independently; zero-length TIMER stop releases uniqueness; zero-length MANUAL is rejected with 23514',
  );
  evidence.status = 'PASS';
} catch (error) {
  failure = error;
  evidence.status = 'FAIL';
  evidence.error = String(error.message ?? error).slice(0, 1800);
} finally {
  if (created) {
    try {
      // Only this exact successfully created name is ever eligible for cleanup.
      assert.match(database, exactDisposableName);
      sql(`DROP DATABASE ${identifier(database)} WITH (FORCE);`, 'postgres');
      assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
      evidence.cleanup = 'EXACT_DATABASE_DROPPED_AND_ABSENCE_VERIFIED';
    } catch (error) {
      evidence.cleanup = 'FAILED';
      evidence.status = 'FAIL';
      evidence.cleanupError = String(error.message ?? error).slice(0, 1000);
      failure ??= error;
    }
  } else evidence.cleanup = 'DATABASE_NOT_CREATED';
  evidence.completedAt = new Date().toISOString();
  const output = resolve(root, 'test-results/evidence/time-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(
    `Time tracking rules failed; see test-results/evidence/time-migration.json. ${String(failure.message).slice(0, 500)}`,
  );
  process.exitCode = 1;
} else {
  console.log('PASS: time entry defaults and database timer constraints. Disposable database cleanup verified.');
}
