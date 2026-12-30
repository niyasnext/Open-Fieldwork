// node --env-file=.env tests/migrations/request-statuses.mjs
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
const database = `fieldwork_migration_requeststatus_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_requeststatus_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/request-statuses.mjs',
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
  // These rows start in a later state, which the triggers refuse; they rest during this one statement.
  sql(`SET session_replication_role = replica;
    BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Request status fixture A','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123'),('client-b','co-a','Client B','2026-10-15T06:59:59.123');
    INSERT INTO "Property" (id,"companyId","clientId",name,address,"updatedAt") VALUES ('prop-a1','co-a','client-a','Home','1 Synthetic Lane','2026-10-15T07:00:00.000'),('prop-a2','co-a','client-a','Shop','2 Synthetic Lane','2026-10-15T07:00:00.000');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('quote-1','co-a',1,'client-a','From request',0,0,0,'2026-10-15T07:00:00.000');
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-1','co-a',1,'client-a','From request','ACTIVE',0,0,0,'2026-10-15T07:00:00.000');
    INSERT INTO "ServiceRequest" (id,"companyId","clientId","propertyId",title,"updatedAt") VALUES
      ('r-new','co-a','client-a','prop-a1','New','2026-10-15T07:00:00.000'),
      ('r-new2','co-a','client-a',null,'New, to archive','2026-10-15T07:00:00.000'),
      ('r-sched','co-a','client-a','prop-a1','Scheduled assessment','2026-10-15T07:00:00.000'),
      ('r-done','co-a','client-a',null,'Assessed','2026-10-15T07:00:00.000'),
      ('r-quote','co-a','client-a',null,'Converted to quote','2026-10-15T07:00:00.000'),
      ('r-job','co-a','client-a',null,'Converted to job','2026-10-15T07:00:00.000'),
      ('r-arch','co-a','client-a',null,'Archived with assessment','2026-10-15T07:00:00.000'),
      ('r-arch2','co-a','client-a',null,'Archived','2026-10-15T07:00:00.000');
    INSERT INTO "RequestAssessment" (id,"companyId","requestId","startAt","endAt",status,"completedAt","updatedAt") VALUES
      ('a-sched','co-a','r-sched','2026-10-21T05:00:00.000','2026-10-21T06:00:00.000','SCHEDULED',null,'2026-10-15T07:00:00.000'),
      ('a-done','co-a','r-done','2026-10-14T05:00:00.000','2026-10-14T06:00:00.000','COMPLETED','2026-10-14T06:00:00.000','2026-10-15T07:00:00.000'),
      ('a-arch','co-a','r-arch','2026-10-22T05:00:00.000','2026-10-22T06:00:00.000','CANCELLED',null,'2026-10-15T07:00:00.000');
    UPDATE "ServiceRequest" SET status='ASSESSMENT' WHERE id='r-sched';
    UPDATE "ServiceRequest" SET status='ASSESSMENT_COMPLETED' WHERE id='r-done';
    UPDATE "ServiceRequest" SET status='CONVERTED', "convertedQuoteId"='quote-1' WHERE id='r-quote';
    UPDATE "ServiceRequest" SET status='CONVERTED', "convertedJobId"='job-1' WHERE id='r-job';
    UPDATE "ServiceRequest" SET status='ARCHIVED' WHERE id IN ('r-arch','r-arch2');
    COMMIT;`);
  const statuses = () => data(`SELECT jsonb_object_agg(id, status) FROM "ServiceRequest";`);
  sql(`BEGIN;
    INSERT INTO "RequestAssessment" (id,"companyId","requestId","startAt","endAt",instructions,"updatedAt") VALUES ('a-later','co-a','r-new',null,null,'Bring a ladder',now());
    UPDATE "ServiceRequest" SET status='ASSESSMENT', "propertyId"='prop-a2' WHERE id='r-new';
    UPDATE "RequestAssessment" SET "startAt"='2026-10-22T18:30:00.000', "endAt"='2026-10-23T18:30:00.000', anytime=true WHERE id='a-later';
    UPDATE "RequestAssessment" SET status='CANCELLED' WHERE id='a-sched';
    UPDATE "ServiceRequest" SET status='NEW' WHERE id='r-sched';
    UPDATE "ServiceRequest" SET status='ARCHIVED' WHERE id='r-new2';
    UPDATE "ServiceRequest" SET title='Assessed, renamed' WHERE id='r-done';
    COMMIT;
    BEGIN;
    UPDATE "RequestAssessment" SET status='COMPLETED', "completedAt"=now() WHERE id='a-later';
    UPDATE "ServiceRequest" SET status='ASSESSMENT_COMPLETED' WHERE id='r-new';
    COMMIT;
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('r-fresh','co-a','client-b','Fresh',now());`);
  const allowed = {
    'r-new': 'ASSESSMENT_COMPLETED',
    'r-new2': 'ARCHIVED',
    'r-sched': 'NEW',
    'r-done': 'ASSESSMENT_COMPLETED',
    'r-quote': 'CONVERTED',
    'r-job': 'CONVERTED',
    'r-arch': 'ARCHIVED',
    'r-arch2': 'ARCHIVED',
    'r-fresh': 'NEW',
  };
  assert.deepEqual(statuses(), allowed);
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array(anytime, instructions, "propertyId") FROM "RequestAssessment" a JOIN "ServiceRequest" r ON r.id=a."requestId" WHERE a.id='a-later';`,
    ),
    [true, 'Bring a ladder', 'prop-a2'],
  );
  evidence.checks.push(
    'Allowed moves succeed: an unscheduled assessment with instructions, given an anytime date and completed (new → assessment → assessment completed), a property change within the client, cancelling an assessment (assessment → new), archiving a new request, a non-status edit and a new request',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a new request starts as new',
    `INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,status,"updatedAt") VALUES ('x1','co-a','client-a','Born scheduled','ASSESSMENT',now());`,
    'ServiceRequest_status_transition_check',
  );
  reject(
    'a request keeps its client',
    `UPDATE "ServiceRequest" SET "clientId"='client-b', "propertyId"=null WHERE id='r-sched';`,
    'ServiceRequest_client_check',
  );
  reject(
    'a converted request stays converted',
    `UPDATE "ServiceRequest" SET status='NEW', "convertedQuoteId"=null WHERE id='r-quote';`,
    'ServiceRequest_status_transition_check',
  );
  reject(
    'an archived request stays archived',
    `UPDATE "ServiceRequest" SET status='NEW' WHERE id='r-arch2';`,
    'ServiceRequest_status_transition_check',
  );
  reject(
    'a completed assessment is not reopened through the request',
    `UPDATE "ServiceRequest" SET status='ASSESSMENT' WHERE id='r-done';`,
    'ServiceRequest_status_transition_check',
  );
  reject(
    'an assessment is completed before the request says so',
    `UPDATE "ServiceRequest" SET status='ASSESSMENT_COMPLETED' WHERE id='r-fresh';`,
    'ServiceRequest_status_transition_check',
  );
  reject(
    'conversion names a quote or job',
    `UPDATE "ServiceRequest" SET status='CONVERTED' WHERE id='r-fresh';`,
    'ServiceRequest_conversion_check',
  );
  reject(
    'conversion names one document',
    `UPDATE "ServiceRequest" SET "convertedJobId"='job-1' WHERE id='r-quote';`,
    'ServiceRequest_conversion_check',
  );
  reject(
    'only converted requests name a document',
    `UPDATE "ServiceRequest" SET "convertedQuoteId"='quote-1' WHERE id='r-fresh';`,
    'ServiceRequest_conversion_check',
  );
  reject(
    'start and end come together',
    `UPDATE "RequestAssessment" SET "endAt"=null WHERE id='a-done';`,
    'RequestAssessment_schedule_check',
  );
  reject(
    'an assessment ends after it starts (migration002)',
    `UPDATE "RequestAssessment" SET "endAt"="startAt" WHERE id='a-done';`,
    'RequestAssessment_dates_check',
  );
  reject(
    'an anytime assessment has a date',
    `UPDATE "RequestAssessment" SET "startAt"=null, "endAt"=null, anytime=true, status='CANCELLED' WHERE id='a-arch';`,
    'RequestAssessment_schedule_check',
  );
  reject(
    'an unscheduled assessment is not completed',
    `BEGIN; INSERT INTO "RequestAssessment" (id,"companyId","requestId","updatedAt") VALUES ('x2','co-a','r-fresh',now()); UPDATE "RequestAssessment" SET status='COMPLETED' WHERE id='x2'; COMMIT;`,
    'RequestAssessment_schedule_check',
  );
  reject(
    'an anytime assessment spans one local day',
    `UPDATE "RequestAssessment" SET anytime=true WHERE id='a-done';`,
    'RequestAssessment_anytime_day_check',
  );
  reject(
    'instructions are not empty',
    `UPDATE "RequestAssessment" SET instructions='' WHERE id='a-done';`,
    'RequestAssessment_instructions_check',
  );
  assert.deepEqual(statuses(), allowed, 'Rejected statements leave rows unchanged');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid request statuses, client changes, conversion links and assessment schedules rejected by named checks and the trigger; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/request-statuses-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Request status rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
