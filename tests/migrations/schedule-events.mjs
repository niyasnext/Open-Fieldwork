// node --env-file=.env tests/migrations/schedule-events.mjs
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
const database = `fieldwork_migration_events_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_events_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/schedule-events.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Events fixture','Asia/Kolkata'),('co-b','Other fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('user-a','co-a','events-a@example.invalid','Admin','x','ADMIN'),('user-b','co-b','events-b@example.invalid','Other','x','ADMIN');
    COMMIT;`);
  const event = (id, values = {}) => {
    const row = {
      id,
      companyId: 'co-a',
      title: 'Team meeting',
      details: null,
      startAt: '2026-10-20T03:30:00.000',
      endAt: '2026-10-20T04:30:00.000',
      anytime: false,
      createdById: 'user-a',
      updatedAt: '2026-10-18T07:00:00.000',
      ...values,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "ScheduleEvent" (${columns.map(identifier).join(',')}) VALUES (${columns.map((key) => (row[key] === null ? 'NULL' : typeof row[key] === 'boolean' ? row[key] : quote(row[key]))).join(',')});`;
  };
  sql(
    event('e-timed', { details: 'Quarterly safety talk' }) +
      event('e-day', {
        title: 'Company BBQ',
        anytime: true,
        startAt: '2026-10-23T18:30:00.000',
        endAt: '2026-10-24T18:30:00.000',
      }),
  );
  assert.equal(sql(`SELECT count(*) FROM "ScheduleEvent";`), '2');
  evidence.checks.push('A timed event with details and an all-day event store');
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
  const record = /ScheduleEvent_record_check/;
  reject('an empty name', event('bad', { title: '' }), record);
  reject('an untrimmed name', event('bad', { title: 'Team meeting ' }), record);
  reject('a name over 200 characters', event('bad', { title: 'x'.repeat(201) }), record);
  reject('blank details', event('bad', { details: '  ' }), record);
  reject('details over 5000 characters', event('bad', { details: 'x'.repeat(5001) }), record);
  reject('an end before the start', event('bad', { endAt: '2026-10-20T03:00:00.000' }), record);
  reject('an event over seven days', event('bad', { endAt: '2026-10-28T04:30:00.000' }), record);
  reject("another company's creator", event('bad', { createdById: 'user-b' }), /ScheduleEvent_creator_scope_fkey/);
  assert.equal(sql(`SELECT count(*) FROM "ScheduleEvent" WHERE id='bad';`), '0');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: empty, untrimmed or long names, blank or long details, an end before the start or over seven days, and another company's creator`,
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
  const output = resolve(root, 'test-results/evidence/schedule-events-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Schedule events rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
