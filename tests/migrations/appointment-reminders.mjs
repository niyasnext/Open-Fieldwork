// node --env-file=.env tests/migrations/appointment-reminders.mjs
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
const database = `fieldwork_migration_appt_reminders_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_appt_reminders_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/appointment-reminders.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Reminder fixture A','Asia/Kolkata'),('co-b','Reminder fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('admin-a','co-a','admin-a@example.invalid','Admin A','x','ADMIN'),('admin-b','co-b','admin-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,email,"updatedAt") VALUES ('client-a','co-a','Client A','client-a@example.invalid','2026-10-15T06:59:59.123'),('client-b','co-b','Client B','client-b@example.invalid','2026-10-15T06:59:59.123');
    INSERT INTO "ClientContact" (id,"companyId","clientId",name,email,"updatedAt") VALUES ('contact-a','co-a','client-a','Site contact','site-a@example.invalid','2026-10-15T07:00:00.000');
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Garden care','ACTIVE',0,0,0,'2026-10-15T07:00:00.000'),('job-b','co-b',1,'client-b','Foreign','ACTIVE',0,0,0,'2026-10-15T07:00:00.000');
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",status,"updatedAt") VALUES
      ('visit-a','co-a','job-a','2026-10-20T04:30:00.000','2026-10-20T05:30:00.000','SCHEDULED','2026-10-15T07:00:00.000'),
      ('visit-done','co-a','job-a','2026-10-10T04:30:00.000','2026-10-10T05:30:00.000','COMPLETED','2026-10-10T06:00:00.000'),
      ('visit-b','co-b','job-b','2026-10-20T14:00:00.000','2026-10-20T15:00:00.000','SCHEDULED','2026-10-15T07:00:00.000');
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-a','co-a','client-a','Assessment request','2026-10-15T07:00:00.000');
    INSERT INTO "RequestAssessment" (id,"companyId","requestId","startAt","endAt","updatedAt") VALUES ('assess-a','co-a','req-a','2026-10-21T05:00:00.000','2026-10-21T06:00:00.000','2026-10-15T07:00:00.000');
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload) VALUES ('out-1','co-a','appointment.reminder','{}'),('out-2','co-a','appointment.reminder','{}'),('out-3','co-a','appointment.reminder','{}'),('out-b','co-b','appointment.reminder','{}');
    COMMIT;`);
  const rows = (table) => data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM ${identifier(table)} t;`);
  assert.ok(
    [...rows('Client'), ...rows('ClientContact')].every((row) => row.appointmentRemindersEnabled === true),
    'Clients and contacts receive appointment reminders by default',
  );
  assert.ok(rows('Visit').every((row) => row.clientConfirmedAt === null));
  evidence.checks.push('Clients and contacts default to receiving appointment reminders; a visit starts unconfirmed');
  const cols =
    '(id,"companyId",kind,"visitId","assessmentId",slot,manual,"appointmentStartAt","dueAt","timeZone",state,reason,recipients,subject,body,"outboxId","sentById","configVersion","updatedAt")';
  sql(
    `INSERT INTO "AppointmentReminderSettings" (id,"companyId",version,rules,"updatedAt") VALUES ('settings-a','co-a',2,'{"visit":[],"assessment":[]}',now());`,
  );
  sql(`INSERT INTO "AppointmentReminder" ${cols} VALUES
    ('r-1','co-a','VISIT','visit-a',null,1,false,'2026-10-20T04:30:00.000','2026-10-19T04:30:00.000','Asia/Kolkata','QUEUED',null,'["client-a@example.invalid"]','Visit tomorrow','See you tomorrow','out-1',null,2,now()),
    ('r-2','co-a','VISIT','visit-a',null,2,false,'2026-10-20T04:30:00.000','2026-10-20T02:30:00.000','Asia/Kolkata','SKIPPED','OLDER_MISSED_SLOT','[]','Visit today','See you today',null,null,2,now()),
    ('r-3','co-a','ASSESSMENT',null,'assess-a',1,false,'2026-10-21T05:00:00.000','2026-10-20T05:00:00.000','Asia/Kolkata','QUEUED',null,'["client-a@example.invalid"]','Assessment tomorrow','We assess tomorrow','out-2',null,2,now()),
    ('r-4','co-a','VISIT','visit-a',null,0,true,'2026-10-20T04:30:00.000',null,'Asia/Kolkata','QUEUED',null,'["client-a@example.invalid","site-a@example.invalid"]','Manual reminder','Edited by staff','out-3','admin-a',null,now());`);
  sql(`UPDATE "AppointmentReminder" SET state='DELIVERED_LOCAL' WHERE id='r-1';`);
  sql(
    `UPDATE "AppointmentReminder" SET state='FAILED',reason='SMTP_DOWN' WHERE id='r-3'; UPDATE "AppointmentReminder" SET state='QUEUED',reason=null WHERE id='r-3'; UPDATE "AppointmentReminder" SET state='CANCELED',reason='RESCHEDULED' WHERE id='r-3';`,
  );
  sql(
    `INSERT INTO "AppointmentReminder" ${cols} VALUES ('r-5','co-a','VISIT','visit-a',null,1,false,'2026-10-22T04:30:00.000','2026-10-21T04:30:00.000','Asia/Kolkata','SKIPPED','NO_ELIGIBLE_RECIPIENTS','[]','Visit tomorrow','See you tomorrow',null,null,2,now());`,
  );
  sql(`UPDATE "Visit" SET "clientConfirmedAt"=now() WHERE id='visit-a';`);
  evidence.checks.push(
    'Automatic visit and assessment reminders, a skipped older slot, a delivered reminder, a failed reminder retried then cancelled, a manual reminder, a reminder for a rescheduled start (same slot, new start) and a client confirmation are stored',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  const row = (id, overrides) => {
    const base = {
      id,
      companyId: 'co-a',
      kind: 'VISIT',
      visitId: 'visit-a',
      assessmentId: null,
      slot: 1,
      manual: false,
      appointmentStartAt: '2026-10-25T04:30:00.000',
      dueAt: '2026-10-24T04:30:00.000',
      timeZone: 'Asia/Kolkata',
      state: 'SKIPPED',
      reason: 'X',
      recipients: '[]',
      subject: 'S',
      body: 'B',
      outboxId: null,
      sentById: null,
      configVersion: 2,
      ...overrides,
    };
    return `INSERT INTO "AppointmentReminder" ${cols} VALUES (${Object.values(base)
      .map((value) =>
        value === null
          ? 'null'
          : typeof value === 'boolean' || typeof value === 'number'
            ? String(value)
            : quote(value),
      )
      .join(',')},now());`;
  };
  reject('a visit reminder names its visit', row('x-1', { visitId: null }), 'AppointmentReminder_record_check');
  reject(
    'a manual reminder names its sender',
    row('x-2', { manual: true, slot: 0, dueAt: null, configVersion: null }),
    'AppointmentReminder_record_check',
  );
  reject('an automatic reminder has a due time', row('x-3', { dueAt: null }), 'AppointmentReminder_record_check');
  reject('a queued reminder has its outbox event', row('x-4', { state: 'QUEUED' }), 'AppointmentReminder_record_check');
  reject('states use the reminder vocabulary', row('x-5', { state: 'SENT' }), 'AppointmentReminder_record_check');
  reject(
    'one automatic reminder per start and slot',
    row('x-6', { appointmentStartAt: '2026-10-20T04:30:00.000', dueAt: '2026-10-19T04:30:00.000' }),
    'AppointmentReminder_visit_slot_key',
  );
  reject(
    'reminders stay inside the company',
    row('x-7', { visitId: 'visit-b' }),
    'AppointmentReminder_visit_scope_fkey',
  );
  reject(
    'a manual sender belongs to the company',
    row('x-8', { manual: true, slot: 0, dueAt: null, configVersion: null, sentById: 'admin-b' }),
    'AppointmentReminder_sender_scope_fkey',
  );
  reject(
    'the outbox event belongs to the company',
    row('x-9', { state: 'QUEUED', outboxId: 'out-b' }),
    'AppointmentReminder_outbox_scope_fkey',
  );
  reject(
    'reminder history is never deleted',
    `DELETE FROM "AppointmentReminder" WHERE id='r-1';`,
    'AppointmentReminder_append_only',
  );
  reject(
    'a reminder message is never rewritten',
    `UPDATE "AppointmentReminder" SET subject='Changed' WHERE id='r-4';`,
    'AppointmentReminder_append_only',
  );
  reject(
    'a delivered reminder is final',
    `UPDATE "AppointmentReminder" SET state='QUEUED' WHERE id='r-1';`,
    'AppointmentReminder_append_only',
  );
  reject(
    'a skipped reminder is final',
    `UPDATE "AppointmentReminder" SET state='QUEUED' WHERE id='r-2';`,
    'AppointmentReminder_append_only',
  );
  reject(
    'settings store a rules object',
    `UPDATE "AppointmentReminderSettings" SET rules='[]' WHERE id='settings-a';`,
    'AppointmentReminderSettings_record_check',
  );
  assert.equal(sql(`SELECT count(*) FROM "AppointmentReminder";`), '5');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid reminder, state, scope and settings mutations rejected by named constraints or triggers; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/appointment-reminders-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Appointment reminder rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log('PASS: appointment reminder invariants enforced; disposable database cleanup verified.');
