// node --env-file=.env tests/migrations/schedule-tasks.mjs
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
const database = `fieldwork_migration_tasks_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_tasks_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/schedule-tasks.mjs',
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
  const at = "'2026-10-18T07:00:00.000'";
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Tasks fixture','Asia/Kolkata'),('co-b','Other fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('user-a','co-a','tasks-a@example.invalid','Admin','x','ADMIN'),('user-a2','co-a','tasks-a2@example.invalid','Crew','x','FIELD'),('user-b','co-b','tasks-b@example.invalid','Other','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-gone','co-a','Client Gone',${at}),('client-b','co-b','Client B',${at});
    COMMIT;`);
  const task = (id, values = {}) => {
    const row = {
      id,
      companyId: 'co-a',
      clientId: null,
      title: 'Pick up mulch',
      instructions: null,
      startAt: '2026-10-20T03:30:00.000',
      endAt: '2026-10-20T04:30:00.000',
      anytime: false,
      seriesId: null,
      teamReminderMinutes: null,
      completedAt: null,
      completedById: null,
      createdById: 'user-a',
      updatedAt: '2026-10-18T07:00:00.000',
      ...values,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "ScheduleTask" (${columns.map(identifier).join(',')}) VALUES (${columns.map((key) => (row[key] === null ? 'NULL' : typeof row[key] === 'number' || typeof row[key] === 'boolean' ? row[key] : quote(row[key]))).join(',')});`;
  };
  sql(
    [
      task('t-timed', { teamReminderMinutes: 60, instructions: 'Two bags of cedar mulch' }),
      task('t-day', { anytime: true, startAt: '2026-10-20T18:30:00.000', endAt: '2026-10-21T18:30:00.000' }),
      task('t-client', { clientId: 'client-a', title: 'Call about the hedge' }),
      task('t-gone', { clientId: 'client-gone', title: 'Measure the yard' }),
      task('t-series-1', { seriesId: 'series-1' }),
      task('t-series-2', {
        seriesId: 'series-1',
        startAt: '2026-10-27T03:30:00.000',
        endAt: '2026-10-27T04:30:00.000',
      }),
      task('t-done', { completedAt: '2026-10-18T08:00:00.000', completedById: 'user-a2' }),
      `INSERT INTO "ScheduleTaskAssignment" ("companyId","taskId","userId") VALUES ('co-a','t-timed','user-a'),('co-a','t-timed','user-a2'),('co-a','t-gone','user-a2');`,
    ].join('\n'),
  );
  assert.equal(sql(`SELECT count(*) FROM "ScheduleTask";`), '7');
  evidence.checks.push(
    'Timed (with a reminder and instructions), all-day, client, series and completed tasks store, with assignments',
  );
  const rejected = [];
  const reject = (label, statement, expected) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(expected.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
      reason: output.match(/ERROR:\s+\w{5}:\s+([^\n]+)/)?.[1]?.slice(0, 200) ?? null,
    });
  };
  const record = /ScheduleTask_record_check/;
  reject('an empty title', task('bad', { title: '' }), record);
  reject('an untrimmed title', task('bad', { title: ' Pick up mulch' }), record);
  reject('a title over 200 characters', task('bad', { title: 'x'.repeat(201) }), record);
  reject('blank instructions', task('bad', { instructions: '   ' }), record);
  reject('instructions over 5000 characters', task('bad', { instructions: 'x'.repeat(5001) }), record);
  reject('an end before the start', task('bad', { endAt: '2026-10-20T03:00:00.000' }), record);
  reject('a task over seven days', task('bad', { endAt: '2026-10-28T04:30:00.000' }), record);
  reject('an unknown reminder', task('bad', { teamReminderMinutes: 45 }), record);
  reject(
    'a reminder on an all-day task',
    task('bad', {
      anytime: true,
      startAt: '2026-10-20T18:30:00.000',
      endAt: '2026-10-21T18:30:00.000',
      teamReminderMinutes: 60,
    }),
    record,
  );
  reject('completed without who completed it', task('bad', { completedAt: '2026-10-18T08:00:00.000' }), record);
  reject("another company's client", task('bad', { clientId: 'client-b' }), /ScheduleTask_client_scope_fkey/);
  reject("another company's creator", task('bad', { createdById: 'user-b' }), /ScheduleTask_creator_scope_fkey/);
  reject(
    "another company's completer",
    task('bad', { completedAt: '2026-10-18T08:00:00.000', completedById: 'user-b' }),
    /ScheduleTask_completer_scope_fkey/,
  );
  reject(
    "an assignment of another company's person",
    `INSERT INTO "ScheduleTaskAssignment" ("companyId","taskId","userId") VALUES ('co-a','t-day','user-b');`,
    /ScheduleTaskAssignment_user_scope_fkey/,
  );
  reject(
    "an assignment to another company's task",
    `INSERT INTO "ScheduleTaskAssignment" ("companyId","taskId","userId") VALUES ('co-b','t-day','user-b');`,
    /ScheduleTaskAssignment_task_scope_fkey/,
  );
  reject(
    'the same person twice',
    `INSERT INTO "ScheduleTaskAssignment" ("companyId","taskId","userId") VALUES ('co-a','t-timed','user-a');`,
    /ScheduleTaskAssignment_pkey/,
  );
  assert.equal(sql(`SELECT count(*) FROM "ScheduleTask" WHERE id='bad';`), '0');
  // A deleted client takes its tasks and their assignments along; deleting a task takes its assignments.
  sql(`DELETE FROM "Client" WHERE id='client-gone'; DELETE FROM "ScheduleTask" WHERE id='t-timed';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array((SELECT count(*) FROM "ScheduleTask" WHERE id IN ('t-gone','t-timed')), (SELECT count(*) FROM "ScheduleTaskAssignment"));`,
    ),
    [0, 0],
  );
  evidence.checks.push(
    'Deleting a client removes its tasks and their assignments; deleting a task removes its assignments',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: empty, untrimmed or long titles, blank or long instructions, an end before the start or over seven days, an unknown reminder or one on an all-day task, completion without its person, another company's client, creator, completer, assignee or task, and a repeated assignee`,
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
  const output = resolve(root, 'test-results/evidence/schedule-tasks-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Schedule tasks rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
