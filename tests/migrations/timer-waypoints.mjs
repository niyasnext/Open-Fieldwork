// node --env-file=.env tests/migrations/timer-waypoints.mjs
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
const database = `fieldwork_migration_waypoints_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_waypoints_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/timer-waypoints.mjs',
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
  const entry = (
    id,
    company,
    user,
    source,
    start,
    end,
  ) => `INSERT INTO "TimeEntry" ("id","companyId","userId","categoryId","categoryCode","categoryName","source","startedAt","endedAt","durationSeconds","durationMinutes","hourlyCostCents","updatedAt")
    VALUES (${quote(id)},${quote(company)},${quote(user)},${quote(`c-${company}`)},'GENERAL','General',${quote(source)},${quote(start)},${end ? quote(end) : 'NULL'},${end ? 3600 : 0},${end ? 60 : 0},1000,CURRENT_TIMESTAMP);`;
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone") VALUES ('co-a','Waypoint fixture','Asia/Kolkata'), ('co-b','Other fixture','Asia/Dubai');
    INSERT INTO "User" ("id","companyId","name","email","passwordHash","role") VALUES ('worker-a','co-a','Worker A','a@example.invalid','x','FIELD'), ('worker-a2','co-a','Worker A2','a2@example.invalid','x','FIELD'), ('worker-b','co-b','Worker B','b@example.invalid','x','FIELD');
    INSERT INTO "TimeCategory" (id,"companyId",code,name,payable,"builtIn",active,version,"updatedAt") VALUES ('c-co-a','co-a','GENERAL','General',true,true,true,1,now()), ('c-co-b','co-b','GENERAL','General',true,true,true,1,now());
    INSERT INTO "TimeSettings" ("companyId","weekStartsOn","displayFormat","version") VALUES ('co-a',1,'HOURS_MINUTES',2);
    ${entry('e-stopped', 'co-a', 'worker-a', 'TIMER', '2026-01-01T09:00:00', '2026-01-01T10:00:00')}
    ${entry('e-running', 'co-a', 'worker-a2', 'TIMER', '2026-01-02T09:00:00', null)}
    ${entry('e-manual', 'co-a', 'worker-a', 'MANUAL', '2026-01-03T09:00:00', '2026-01-03T10:00:00')}
    ${entry('e-other', 'co-b', 'worker-b', 'TIMER', '2026-01-01T09:00:00', '2026-01-01T10:00:00')}
    COMMIT;`);
  assert.equal(sql(`SELECT count(*) FROM "TimeSettings" WHERE "recordTimerLocation";`), '0', 'locations start off');
  evidence.checks.push('Timer locations start off');
  const point = (id, entryId, kind, extra = {}) => {
    const v = { companyId: 'co-a', latitude: 9.9312, longitude: 76.2673, accuracyMeters: 25, ...extra };
    return `INSERT INTO "TimeWaypoint" ("id","companyId","entryId","kind","latitude","longitude","accuracyMeters","capturedAt") VALUES (${quote(id)},${quote(v.companyId)},${quote(entryId)},${quote(kind)},${v.latitude},${v.longitude},${v.accuracyMeters},CURRENT_TIMESTAMP);`;
  };
  sql(
    `${point('w-start', 'e-stopped', 'START')} ${point('w-stop', 'e-stopped', 'STOP', { accuracyMeters: 100000 })} ${point('w-running', 'e-running', 'START', { latitude: -90, longitude: 180 })}`,
  );
  evidence.checks.push(
    'Start and stop locations of a stopped timer and the start of a running one are stored, at the edges of the ranges',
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
  // The range cases use a start of the running timer, so that only the check refuses them (the trigger runs first).
  reject('an unknown kind', point('x1', 'e-running', 'MIDDLE'), 'TimeWaypoint_check');
  reject('a latitude beyond the pole', point('x2', 'e-running', 'START', { latitude: 90.5 }), 'TimeWaypoint_check');
  reject(
    'a longitude beyond the date line',
    point('x3', 'e-running', 'START', { longitude: -181 }),
    'TimeWaypoint_check',
  );
  reject(
    'a coordinate that is not a number',
    point('x4', 'e-running', 'START', { latitude: "'NaN'" }),
    'TimeWaypoint_check',
  );
  reject('no accuracy', point('x5', 'e-running', 'START', { accuracyMeters: 0 }), 'TimeWaypoint_check');
  reject(
    'an accuracy over 100 km',
    point('x6', 'e-running', 'START', { accuracyMeters: 100001 }),
    'TimeWaypoint_check',
  );
  reject('a manual entry', point('x7', 'e-manual', 'START'), 'TimeWaypoint_guard');
  reject("another company's entry", point('x8', 'e-other', 'START'), 'TimeWaypoint_guard');
  reject('a stop of a running timer', point('x9', 'e-running', 'STOP'), 'TimeWaypoint_guard');
  reject('a second start for one timer', point('x10', 'e-stopped', 'START'), 'TimeWaypoint_entryId_kind_key');
  reject('a changed location', `UPDATE "TimeWaypoint" SET "latitude"=10 WHERE id='w-start';`, 'TimeWaypoint_guard');
  reject('a deleted location', `DELETE FROM "TimeWaypoint" WHERE id='w-stop';`, 'TimeWaypoint_guard');
  reject(
    'a time entry with locations deleted',
    `DELETE FROM "TimeEntry" WHERE id='e-stopped';`,
    'TimeWaypoint_entryId_fkey|TimeEntry',
  );
  assert.deepEqual(
    data(`SELECT jsonb_agg(jsonb_build_array(id, kind, latitude) ORDER BY id) FROM "TimeWaypoint";`),
    [
      ['w-running', 'START', -90],
      ['w-start', 'START', 9.9312],
      ['w-stop', 'STOP', 9.9312],
    ],
    'refused changes leave the rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: an unknown kind, places out of range or not a number, accuracies of nothing or over 100 km, a manual entry, another company's entry, a stop of a running timer, a second start, and changing or deleting a location or its entry`,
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
  const output = resolve(root, 'test-results/evidence/timer-waypoints-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Timer waypoints rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
