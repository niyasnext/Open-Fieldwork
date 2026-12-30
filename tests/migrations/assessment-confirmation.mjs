// node --env-file=.env tests/migrations/assessment-confirmation.mjs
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
const database = `fieldwork_migration_acnf_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_acnf_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/assessment-confirmation.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Confirmation fixture','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('r1','co-a','client-a','Timed',${at}),('r2','co-a','client-a','Anytime',${at}),('r3','co-a','client-a','Later',${at}),('r4','co-a','client-a','Done',${at});
    INSERT INTO "RequestAssessment" (id,"companyId","requestId","startAt","endAt",anytime,status,"updatedAt") VALUES
      ('a-timed','co-a','r1','2026-11-02T04:30:00','2026-11-02T05:30:00',false,'SCHEDULED',${at}),
      ('a-anytime','co-a','r2','2026-11-01T18:30:00','2026-11-02T18:30:00',true,'SCHEDULED',${at}),
      ('a-later','co-a','r3',NULL,NULL,false,'SCHEDULED',${at}),
      ('a-done','co-a','r4','2026-10-01T04:30:00','2026-10-01T05:30:00',false,'COMPLETED',${at});
    COMMIT;`);
  sql(`UPDATE "RequestAssessment" SET "clientConfirmedAt"=${at} WHERE id IN ('a-timed','a-anytime','a-done');
    UPDATE "RequestAssessment" SET "startAt"='2026-11-03T04:30:00', "endAt"='2026-11-03T05:30:00', "clientConfirmedAt"=NULL WHERE id='a-timed';
    UPDATE "RequestAssessment" SET "startAt"=NULL, "endAt"=NULL, anytime=false, "clientConfirmedAt"=NULL WHERE id='a-anytime';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "clientConfirmedAt" IS NOT NULL) ORDER BY id) FROM "RequestAssessment";`,
    ),
    [
      ['a-anytime', false],
      ['a-done', true],
      ['a-later', false],
      ['a-timed', false],
    ],
  );
  evidence.checks.push(
    'Dated assessments can be confirmed; a new time or moving to "Schedule later" with the confirmation cleared is allowed',
  );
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
    'an unscheduled assessment cannot be confirmed',
    `UPDATE "RequestAssessment" SET "clientConfirmedAt"=${at} WHERE id='a-later';`,
    'RequestAssessment_confirmation_check',
  );
  reject(
    'unscheduling keeps no confirmation',
    `UPDATE "RequestAssessment" SET "startAt"=NULL, "endAt"=NULL WHERE id='a-done';`,
    'RequestAssessment_confirmation_check',
  );
  reject(
    'a new unscheduled assessment is not confirmed',
    `INSERT INTO "RequestAssessment" (id,"companyId","requestId","startAt","endAt",anytime,status,"clientConfirmedAt","updatedAt") VALUES ('x1','co-a','r3',NULL,NULL,false,'SCHEDULED',${at},${at});`,
    'RequestAssessment_confirmation_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "clientConfirmedAt" IS NOT NULL, "startAt" IS NOT NULL) ORDER BY id) FROM "RequestAssessment" WHERE id IN ('a-later','a-done');`,
    ),
    [
      ['a-done', true, true],
      ['a-later', false, false],
    ],
    'rejected statements changed nothing',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: confirming an unscheduled assessment, unscheduling a confirmed one without clearing it, and inserting a confirmed unscheduled one`,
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
  const output = resolve(root, 'test-results/evidence/assessment-confirmation-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Assessment confirmation rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
