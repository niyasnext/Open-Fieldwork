// node --env-file=.env tests/migrations/unscheduled-order.mjs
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
const database = `fieldwork_migration_uord_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_uord_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/unscheduled-order.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Unscheduled order fixture A','Asia/Kolkata'),('co-b','Unscheduled order fixture B','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Gutter clean',0,0,0,${at}),('job-b','co-b',1,'client-b','Other job',0,0,0,${at});
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",anytime,status,"completedAt","updatedAt") VALUES
      ('v-timed','co-a','job-a','2026-10-20T04:30:00.000','2026-10-20T05:30:00.000',false,'SCHEDULED',NULL,${at}),
      ('v-anytime','co-a','job-a','2026-10-21T18:30:00.000','2026-10-22T18:30:00.000',true,'SCHEDULED',NULL,${at}),
      ('v-done','co-a','job-a','2026-10-15T04:30:00.000','2026-10-15T05:30:00.000',false,'COMPLETED',${at},${at}),
      ('v-later-1','co-a','job-a',NULL,NULL,false,'SCHEDULED',NULL,${at}),
      ('v-later-2','co-a','job-a',NULL,NULL,false,'SCHEDULED',NULL,${at}),
      ('v-later-3','co-a','job-a',NULL,NULL,false,'SCHEDULED',NULL,${at}),
      ('v-dropped','co-a','job-a',NULL,NULL,false,'CANCELLED',NULL,${at}),
      ('v-other','co-b','job-b',NULL,NULL,false,'SCHEDULED',NULL,${at});
    COMMIT;`);
  const position = (id) => sql(`SELECT coalesce("queuePosition"::text, 'null') FROM "Visit" WHERE id=${quote(id)};`);
  sql(
    `UPDATE "Visit" SET "queuePosition"=0 WHERE id='v-later-2'; UPDATE "Visit" SET "queuePosition"=1 WHERE id='v-later-1'; UPDATE "Visit" SET "queuePosition"=2 WHERE id='v-later-3'; UPDATE "Visit" SET "queuePosition"=9999 WHERE id='v-other';`,
  );
  assert.deepEqual(['v-later-2', 'v-later-1', 'v-later-3', 'v-other'].map(position), ['0', '1', '2', '9999']);
  evidence.checks.push("Unscheduled visits still to be done take places 0–9999 in their company's order");
  sql(
    `UPDATE "Visit" SET "startAt"='2026-10-23T04:30:00.000', "endAt"='2026-10-23T05:30:00.000' WHERE id='v-later-2';`,
  );
  assert.equal(position('v-later-2'), 'null', 'giving a visit a date takes it out of the order');
  sql(`UPDATE "Visit" SET status='CANCELLED' WHERE id='v-later-3';`);
  assert.equal(position('v-later-3'), 'null', 'cancelling an unscheduled visit takes it out of the order');
  sql(
    `UPDATE "Visit" SET "startAt"='2026-10-24T04:30:00.000', "endAt"='2026-10-24T05:30:00.000', "queuePosition"=4 WHERE id='v-later-1';`,
  );
  assert.equal(
    position('v-later-1'),
    'null',
    'an update that dates a visit takes it out even if it also names a place',
  );
  sql(`UPDATE "Visit" SET status='COMPLETED', "completedAt"=${at} WHERE id='v-later-1';`);
  assert.equal(position('v-other'), '9999', "another company's order is untouched");
  evidence.checks.push(
    "Giving a placed visit a date (even in an update that also names a place), cancelling it, or completing it takes it out of the order; other companies' orders are untouched",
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
    'a timed visit has no place in the order',
    `UPDATE "Visit" SET "queuePosition"=0 WHERE id='v-timed';`,
    'Visit_queue_position_check',
  );
  reject(
    'an anytime visit has no place in the order',
    `UPDATE "Visit" SET "queuePosition"=0 WHERE id='v-anytime';`,
    'Visit_queue_position_check',
  );
  reject(
    'a completed visit has no place in the order',
    `UPDATE "Visit" SET "queuePosition"=0 WHERE id='v-done';`,
    'Visit_queue_position_check',
  );
  reject(
    'a cancelled unscheduled visit has no place in the order',
    `UPDATE "Visit" SET "queuePosition"=0 WHERE id='v-dropped';`,
    'Visit_queue_position_check',
  );
  reject(
    'places are not negative',
    `UPDATE "Visit" SET "queuePosition"=-1 WHERE id='v-other';`,
    'Visit_queue_position_check',
  );
  reject(
    'places stop at 9999',
    `UPDATE "Visit" SET "queuePosition"=10000 WHERE id='v-other';`,
    'Visit_queue_position_check',
  );
  reject(
    'a new dated visit cannot be placed',
    `INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt","updatedAt","queuePosition") VALUES ('v-new','co-a','job-a','2026-10-25T04:30:00.000','2026-10-25T05:30:00.000',${at},0);`,
    'Visit_queue_position_check',
  );
  sql(
    `INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt","updatedAt","queuePosition") VALUES ('v-new-later','co-a','job-a',NULL,NULL,${at},3);`,
  );
  assert.equal(position('v-new-later'), '3', 'a new unscheduled visit may be placed');
  assert.equal(position('v-other'), '9999', 'rejected statements left places unchanged');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} placements of timed, anytime, completed and cancelled visits (existing or new) and places outside 0–9999 rejected; a new unscheduled visit may be placed`,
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
  const output = resolve(root, 'test-results/evidence/unscheduled-order-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Unscheduled order rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
