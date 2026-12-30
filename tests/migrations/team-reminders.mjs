// node --env-file=.env tests/migrations/team-reminders.mjs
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
const database = `fieldwork_migration_trem_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_trem_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/team-reminders.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Team reminder fixture','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Hedges',0,0,0,${at});
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",anytime,status,"completedAt","updatedAt") VALUES
      ('v-timed','co-a','job-a','2026-11-02T04:30:00','2026-11-02T05:30:00',false,'SCHEDULED',NULL,${at}),
      ('v-anytime','co-a','job-a','2026-11-01T18:30:00','2026-11-02T18:30:00',true,'SCHEDULED',NULL,${at}),
      ('v-later','co-a','job-a',NULL,NULL,false,'SCHEDULED',NULL,${at}),
      ('v-done','co-a','job-a','2026-10-01T04:30:00','2026-10-01T05:30:00',false,'COMPLETED','2026-10-01T05:30:00',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('r1','co-a','client-a','Timed',${at}),('r2','co-a','client-a','Later',${at});
    INSERT INTO "RequestAssessment" (id,"companyId","requestId","startAt","endAt",anytime,status,"updatedAt") VALUES
      ('a-timed','co-a','r1','2026-11-03T04:30:00','2026-11-03T05:30:00',false,'SCHEDULED',${at}),
      ('a-later','co-a','r2',NULL,NULL,false,'SCHEDULED',${at});
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload,status) VALUES
      ('out-notice','co-a','team.assignment_notice','{"kind":"VISIT","id":"v-timed","userIds":["u1"]}','DELIVERED_LOCAL'),
      ('out-notice-2','co-a','team.assignment_notice','{"kind":"VISIT","id":"v-timed","userIds":["u1"]}','PENDING');
    COMMIT;`);
  // Every offered choice is accepted, on timed, anytime and unscheduled work alike (the worker only acts on timed starts).
  sql(`UPDATE "Visit" SET "teamReminderMinutes"=0 WHERE id='v-timed'; UPDATE "Visit" SET "teamReminderMinutes"=30 WHERE id='v-anytime'; UPDATE "Visit" SET "teamReminderMinutes"=1440 WHERE id='v-later';
    UPDATE "RequestAssessment" SET "teamReminderMinutes"=60 WHERE id='a-timed'; UPDATE "RequestAssessment" SET "teamReminderMinutes"=300 WHERE id='a-later'; UPDATE "RequestAssessment" SET "teamReminderMinutes"=120 WHERE id='a-timed'; UPDATE "RequestAssessment" SET "teamReminderMinutes"=NULL WHERE id='a-later';`);
  // One reminder per appointment and start: another start, another appointment or another kind is a separate reminder.
  sql(`INSERT INTO "OutboxEvent" (id,"companyId",type,payload) VALUES
    ('rem-1','co-a','team.reminder','{"kind":"VISIT","id":"v-timed","startAt":"2026-11-02T04:30:00.000Z","minutesBefore":0}'),
    ('rem-2','co-a','team.reminder','{"kind":"VISIT","id":"v-timed","startAt":"2026-11-02T06:30:00.000Z","minutesBefore":0}'),
    ('rem-3','co-a','team.reminder','{"kind":"ASSESSMENT","id":"v-timed","startAt":"2026-11-02T04:30:00.000Z","minutesBefore":0}'),
    ('rem-4','co-a','team.reminder','{"kind":"ASSESSMENT","id":"a-timed","startAt":"2026-11-03T04:30:00.000Z","minutesBefore":120}');`);
  assert.equal(sql(`SELECT count(*) FROM "OutboxEvent" WHERE type='team.reminder';`), '4');
  evidence.checks.push(
    'Every offered choice is stored on visits and assessments; reminders for another start, another appointment or another kind are separate',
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
    'a visit reminder outside the offered choices',
    `UPDATE "Visit" SET "teamReminderMinutes"=45 WHERE id='v-timed';`,
    'Visit_team_reminder_check',
  );
  reject(
    'a negative visit reminder',
    `INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt","updatedAt","teamReminderMinutes") VALUES ('v-new','co-a','job-a','2026-11-05T04:30:00','2026-11-05T05:30:00',${at},-30);`,
    'Visit_team_reminder_check',
  );
  reject(
    'an assessment reminder outside the offered choices',
    `UPDATE "RequestAssessment" SET "teamReminderMinutes"=2880 WHERE id='a-timed';`,
    'RequestAssessment_team_reminder_check',
  );
  reject(
    'a second reminder for the same visit and start',
    `INSERT INTO "OutboxEvent" (id,"companyId",type,payload) VALUES ('rem-dup','co-a','team.reminder','{"kind":"VISIT","id":"v-timed","startAt":"2026-11-02T04:30:00.000Z","minutesBefore":30}');`,
    'OutboxEvent_team_reminder_key',
  );
  reject(
    'a second reminder for the same assessment and start, even once the first was sent',
    `BEGIN; UPDATE "OutboxEvent" SET status='DELIVERED_LOCAL' WHERE id='rem-4'; INSERT INTO "OutboxEvent" (id,"companyId",type,payload) VALUES ('rem-dup-2','co-a','team.reminder','{"kind":"ASSESSMENT","id":"a-timed","startAt":"2026-11-03T04:30:00.000Z","minutesBefore":60}'); COMMIT;`,
    'OutboxEvent_team_reminder_key',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array((SELECT "teamReminderMinutes" FROM "Visit" WHERE id='v-timed'), (SELECT "teamReminderMinutes" FROM "RequestAssessment" WHERE id='a-timed'), (SELECT count(*) FROM "Visit" WHERE id='v-new'), (SELECT count(*) FROM "OutboxEvent" WHERE type='team.reminder'), (SELECT status FROM "OutboxEvent" WHERE id='rem-4'));`,
    ),
    [0, 120, 0, 4, 'PENDING'],
    'rejected statements changed nothing',
  );
  // Other outbox events keep no such limit.
  sql(
    `INSERT INTO "OutboxEvent" (id,"companyId",type,payload) VALUES ('out-notice-3','co-a','team.assignment_notice','{"kind":"VISIT","id":"v-timed","userIds":["u1"]}');`,
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: reminder times outside the offered choices on visits and assessments, and a second reminder for the same appointment and start (also after the first was sent); other outbox events are unaffected`,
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
  const output = resolve(root, 'test-results/evidence/team-reminders-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Team reminder rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
