// node --env-file=.env tests/migrations/visit-scheduling.mjs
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
const database = `fieldwork_migration_visitsched_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_visitsched_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/visit-scheduling.mjs',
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
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Visit fixture A','Asia/Kolkata'),('co-b','Visit fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('crew-a','co-a','crew-a@example.invalid','Crew A','x','FIELD'),('crew-b','co-b','crew-b@example.invalid','Crew B','x','FIELD');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123');
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Job A','ACTIVE',1000,0,1000,'2026-10-15T09:00:00.000');
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",status,"completedAt","updatedAt") VALUES
      ('v-scheduled','co-a','job-a','2026-10-20T04:30:00.123','2026-10-20T05:30:00.456','SCHEDULED',null,'2026-10-15T09:01:00.000'),
      ('v-progress','co-a','job-a','2026-10-16T04:30:00.000','2026-10-16T06:30:00.000','IN_PROGRESS',null,'2026-10-15T09:02:00.000'),
      ('v-completed','co-a','job-a','2026-10-14T04:30:00.000','2026-10-14T05:30:00.000','COMPLETED','2026-10-14T05:31:07.890','2026-10-15T09:03:00.000'),
      ('v-cancelled','co-a','job-a','2026-10-21T04:30:00.000','2026-10-21T05:30:00.000','CANCELLED',null,'2026-10-15T09:04:00.000');
    INSERT INTO "VisitAssignment" ("visitId","userId") VALUES ('v-scheduled','crew-a');
    COMMIT;`);
  sql(`INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",status,"updatedAt") VALUES ('v-unscheduled','co-a','job-a',null,null,'SCHEDULED','2026-10-16T01:00:00.000');
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",anytime,status,"updatedAt") VALUES ('v-anytime','co-a','job-a','2026-10-22T18:30:00.000','2026-10-23T18:30:00.000',true,'SCHEDULED','2026-10-16T01:00:00.000');
    UPDATE "Visit" SET "completedById"='crew-a' WHERE id='v-completed';
    UPDATE "Visit" SET status='CANCELLED' WHERE id='v-unscheduled';
    UPDATE "Visit" SET status='SCHEDULED' WHERE id='v-unscheduled';
    UPDATE "Visit" SET "startAt"='2026-10-24T04:30:00.000', "endAt"='2026-10-24T05:30:00.000', status='COMPLETED', "completedAt"='2026-10-24T05:30:00.000', "completedById"='crew-a' WHERE id='v-unscheduled';
    UPDATE "Visit" SET "startAt"=null, "endAt"=null WHERE id='v-scheduled';`);
  evidence.checks.push(
    'An unscheduled visit (no dates) can wait, be cancelled, and be scheduled then completed by a same-company user; an anytime visit spans one local day; a scheduled visit can be unscheduled; a historical completed visit can name who completed it',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'start and end are set together',
    `UPDATE "Visit" SET "endAt"=null WHERE id='v-cancelled';`,
    'Visit_schedule_check',
  );
  reject(
    'an unscheduled visit cannot start',
    `UPDATE "Visit" SET status='IN_PROGRESS' WHERE id='v-scheduled';`,
    'Visit_schedule_check',
  );
  reject(
    'an in-progress visit keeps its date',
    `UPDATE "Visit" SET "startAt"=null, "endAt"=null WHERE id='v-progress';`,
    'Visit_schedule_check',
  );
  reject(
    'a completed visit keeps its date',
    `UPDATE "Visit" SET "startAt"=null, "endAt"=null WHERE id='v-completed';`,
    'Visit_schedule_check',
  );
  reject(
    'an anytime visit has a date',
    `UPDATE "Visit" SET "startAt"=null, "endAt"=null WHERE id='v-anytime';`,
    'Visit_schedule_check',
  );
  reject(
    'an anytime visit spans one day',
    `UPDATE "Visit" SET "endAt"="startAt" + interval '2 hours' WHERE id='v-anytime';`,
    'Visit_anytime_day_check',
  );
  reject(
    'a timed visit cannot become anytime with a short span',
    `UPDATE "Visit" SET anytime=true WHERE id='v-cancelled';`,
    'Visit_anytime_day_check',
  );
  reject(
    'only completed visits name who completed them',
    `UPDATE "Visit" SET "completedById"='crew-a' WHERE id='v-cancelled';`,
    'Visit_completed_by_check',
  );
  reject(
    'who completed a visit belongs to its company',
    `UPDATE "Visit" SET "completedById"='crew-b' WHERE id='v-completed';`,
    'Visit_completed_by_scope_fkey',
  );
  reject(
    'dates still end after they start',
    `UPDATE "Visit" SET "endAt"="startAt" WHERE id='v-cancelled';`,
    'Visit_dates_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('scheduled', (SELECT jsonb_build_array("startAt", status) FROM "Visit" WHERE id='v-scheduled'), 'completed', (SELECT "completedById" FROM "Visit" WHERE id='v-completed'), 'anytime', (SELECT ("endAt" - "startAt")::text FROM "Visit" WHERE id='v-anytime'));`,
    ),
    { scheduled: [null, 'SCHEDULED'], completed: 'crew-a', anytime: '1 day' },
    'Rejected statements leave rows unchanged',
  );
  assert.equal(sql(`SELECT count(*) FROM pg_indexes WHERE indexname='Visit_unscheduled_idx';`), '1');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid schedules and completion actors rejected by named constraints; valid rows unchanged; the partial unscheduled index exists`,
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
  const output = resolve(root, 'test-results/evidence/visit-scheduling-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Visit scheduling rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
