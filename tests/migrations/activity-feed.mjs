// node --env-file=.env tests/migrations/activity-feed.mjs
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
const database = `fieldwork_migration_activity_feed_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_activity_feed_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/activity-feed.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Activity feed fixture A','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role,"scheduleSettings") VALUES
      ('u-a','co-a','feed-a@example.invalid','Admin A','x','ADMIN',NULL),
      ('u-o','co-a','feed-o@example.invalid','Office O','x','OFFICE','{"appointmentLayout":"STACKED","completedStyle":"GRAYED","dayOrientation":"VERTICAL","showWeekends":false}'),
      ('u-f','co-a','feed-f@example.invalid','Field F','x','FIELD',NULL);
    INSERT INTO "AuditLog" (id,"companyId","actorId",action,"entityType","entityId",metadata) VALUES
      ('a-1','co-a','u-a','client.created','client','c-1',NULL),
      ('a-2','co-a','u-o','visit.updated','visit','v-1','{"status":"COMPLETED"}');
    COMMIT;`);
  assert.equal(
    sql(
      `SELECT string_agg(id || ':' || cardinality("activityFeedHidden") || ':' || ("activityFeedSeenAt" IS NULL), ',' ORDER BY id) FROM "User";`,
    ),
    'u-a:0:true,u-f:0:true,u-o:0:true',
  );
  evidence.checks.push('A user starts with no hidden types and has never opened the feed');
  sql(`UPDATE "User" SET "activityFeedHidden" = ARRAY['NOTES','TIMESHEETS'], "activityFeedSeenAt" = '2026-10-18T08:00:00' WHERE id = 'u-o';
       UPDATE "User" SET "activityFeedHidden" = ARRAY['CLIENTS','REQUESTS','QUOTES','JOBS','VISITS','INVOICES','PAYMENTS','NOTES','JOB_COSTS','TIMESHEETS'] WHERE id = 'u-a';
       UPDATE "User" SET "activityFeedHidden" = ARRAY[]::TEXT[] WHERE id = 'u-a';`);
  assert.equal(
    sql(`SELECT array_to_string("activityFeedHidden", ',') FROM "User" WHERE id = 'u-o';`),
    'NOTES,TIMESHEETS',
  );
  evidence.checks.push('Hidden types (none, some or all ten) and the time the feed was opened store');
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
  const hide = (list) => `UPDATE "User" SET "activityFeedHidden" = ${list} WHERE id = 'u-o';`;
  reject('an unknown type', hide(`ARRAY['REVIEWS']`), /User_activity_feed_hidden_check/);
  reject('a type named in lower case', hide(`ARRAY['notes']`), /User_activity_feed_hidden_check/);
  reject('a type listed twice', hide(`ARRAY['NOTES','NOTES']`), /User_activity_feed_hidden_check/);
  reject('a null entry', hide(`ARRAY['NOTES',NULL]`), /User_activity_feed_hidden_check/);
  reject('no list at all', hide('NULL'), /activityFeedHidden|not-null|23502/);
  evidence.rejectedMutations = rejected;
  assert.equal(
    sql(`SELECT array_to_string("activityFeedHidden", ',') FROM "User" WHERE id = 'u-o';`),
    'NOTES,TIMESHEETS',
    'refused writes change nothing',
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: an unknown type, a lower-case type, a type listed twice, a null entry and a missing list; the stored choice is unchanged`,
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
  const output = resolve(root, 'test-results/evidence/activity-feed-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Activity feed rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
