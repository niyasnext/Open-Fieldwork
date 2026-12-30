// node --env-file=.env tests/migrations/relay-delivery-state.mjs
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
const database = `fieldwork_migration_relay_state_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_relay_state_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/relay-delivery-state.mjs',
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
    const text = readFileSync(resolve(dir, name, 'migration.sql'), 'utf8');
    sql(text);
    evidence.migrationSha256[name] = sha(text);
  };
  migrations.forEach(apply);
  const rules = JSON.stringify({
    quoteRules: [
      { slot: 1, enabled: true, daysAfter: 2 },
      { slot: 2, enabled: true, daysAfter: 5 },
    ],
    invoiceRules: [
      { slot: 1, enabled: false, daysAfter: 0 },
      { slot: 2, enabled: false, daysAfter: 3 },
    ],
  });
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Relay fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('admin-a','co-a','admin-a@example.invalid','Admin A','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,email,"updatedAt") VALUES ('client-a','co-a','Client A','client-a@example.invalid',now());
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('quote-a','co-a',1,'client-a','Garden plan','DRAFT',0,0,0,now());
    UPDATE "Quote" SET status='AWAITING_RESPONSE',"sentAt"=now() WHERE id='quote-a';
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Garden care','ACTIVE',0,0,0,now());
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",status,"updatedAt") VALUES ('visit-a','co-a','job-a','2026-10-20T04:30:00.000','2026-10-20T05:30:00.000','SCHEDULED',now());
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload,status,attempts,"processedAt") VALUES ('send-a','co-a','quote.send_requested','{"quoteId":"quote-a"}','DELIVERED',1,now());
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload) VALUES ('rem-1','co-a','reminder.send_requested','{}'),('rem-2','co-a','reminder.send_requested','{}'),('appt-1','co-a','appointment.reminder','{}'),('appt-2','co-a','appointment.reminder','{}');
    INSERT INTO "ReminderSettings" (id,"companyId","timeZone",rules,"updatedAt") VALUES ('settings-a','co-a','Asia/Kolkata',${quote(rules)},now());
    INSERT INTO "ReminderEpisode" (id,"companyId",kind,"quoteId","originalOutboxId","requestedAt","timeZone","originalRecipients") VALUES ('episode-a','co-a','QUOTE','quote-a','send-a',now(),'Asia/Kolkata','[{"email":"client-a@example.invalid"}]');
    INSERT INTO "ReminderOccurrence" (id,"companyId","episodeId",slot,"configVersion","dueAt","dueLocal","timeZone",rule,state,"outboxId","updatedAt") VALUES
      ('occ-1','co-a','episode-a',1,1,now(),'2026-10-21 09:00','Asia/Kolkata','{"slot":1,"enabled":true,"daysAfter":2}','QUEUED','rem-1',now()),
      ('occ-2','co-a','episode-a',2,1,now(),'2026-10-24 09:00','Asia/Kolkata','{"slot":2,"enabled":true,"daysAfter":5}','QUEUED','rem-2',now());
    INSERT INTO "ReminderAttempt" (id,"companyId","occurrenceId","outboxId","leaseToken","authorizedAt",recipients,subject,body,"documentStatus","balanceCents") VALUES
      ('att-1','co-a','occ-1','rem-1','lease-1',now(),'[{"email":"client-a@example.invalid"}]','Quote reminder','Synthetic verification','AWAITING_RESPONSE',10000);
    INSERT INTO "AppointmentReminder" (id,"companyId",kind,"visitId",slot,manual,"appointmentStartAt","dueAt","timeZone",state,recipients,subject,body,"outboxId","configVersion","updatedAt") VALUES
      ('appt-r1','co-a','VISIT','visit-a',1,false,'2026-10-20T04:30:00.000','2026-10-19T04:30:00.000','Asia/Kolkata','QUEUED','["client-a@example.invalid"]','Visit tomorrow','See you tomorrow','appt-1',1,now()),
      ('appt-r2','co-a','VISIT','visit-a',2,false,'2026-10-20T04:30:00.000','2026-10-20T02:30:00.000','Asia/Kolkata','QUEUED','["client-a@example.invalid"]','Visit today','See you today','appt-2',1,now());
    COMMIT;`);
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
  sql(`UPDATE "ReminderOccurrence" SET state='DELIVERED',"deliveredAt"=now() WHERE id='occ-1';
    UPDATE "ReminderAttempt" SET result='DELIVERED',"finishedAt"=now() WHERE id='att-1';
    UPDATE "ReminderOccurrence" SET state='DELIVERED_LOCAL',"deliveredAt"=now() WHERE id='occ-2';
    UPDATE "AppointmentReminder" SET state='DELIVERED' WHERE id='appt-r1';
    UPDATE "AppointmentReminder" SET state='DELIVERED_LOCAL' WHERE id='appt-r2';`);
  evidence.checks.push(
    'A reminder occurrence, its attempt and an appointment reminder become DELIVERED; DELIVERED_LOCAL still works',
  );
  reject(
    'a delivered occurrence has a delivery time',
    `UPDATE "ReminderOccurrence" SET "deliveredAt"=null WHERE id='occ-1';`,
    /ReminderOccurrence_state_check/,
  );
  reject(
    'an occurrence state stays in the list',
    `UPDATE "ReminderOccurrence" SET state='SENT' WHERE id='occ-2';`,
    /ReminderOccurrence_state_check/,
  );
  reject(
    'an attempt result stays in the list',
    `UPDATE "ReminderAttempt" SET result='SENT' WHERE id='att-1';`,
    /ReminderAttempt_state_check/,
  );
  reject(
    'a delivered appointment reminder is final',
    `UPDATE "AppointmentReminder" SET state='QUEUED' WHERE id='appt-r1';`,
    /AppointmentReminder_append_only: a delivered reminder cannot become queued/,
  );
  reject(
    'a locally captured appointment reminder is still final',
    `UPDATE "AppointmentReminder" SET state='FAILED' WHERE id='appt-r2';`,
    /AppointmentReminder_append_only/,
  );
  reject(
    'only state and reason change',
    `UPDATE "AppointmentReminder" SET subject='Changed' WHERE id='appt-r1';`,
    /AppointmentReminder_append_only: only the state and reason/,
  );
  reject(
    'reminder history is never deleted',
    `DELETE FROM "AppointmentReminder" WHERE id='appt-r1';`,
    /AppointmentReminder_append_only: reminder history is never deleted/,
  );
  reject(
    'an appointment reminder state stays in the list',
    `INSERT INTO "AppointmentReminder" (id,"companyId",kind,"visitId",slot,manual,"appointmentStartAt","dueAt","timeZone",state,recipients,subject,body,"outboxId","configVersion","updatedAt") VALUES ('appt-x','co-a','VISIT','visit-a',1,false,'2026-10-27T04:30:00.000','2026-10-26T04:30:00.000','Asia/Kolkata','SENT','[]','S','B','appt-1',1,now());`,
    /AppointmentReminder_record_check/,
  );
  evidence.rejectedMutations = rejected;
  assert.equal(
    sql(`SELECT string_agg(id || ':' || state, ',' ORDER BY id) FROM "AppointmentReminder";`),
    'appt-r1:DELIVERED,appt-r2:DELIVERED_LOCAL',
    'refused writes change nothing',
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: a delivered occurrence without a time, unknown states and results, a delivered or captured appointment reminder changing state, other field changes, deletion and an unknown state on insert`,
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
  const output = resolve(root, 'test-results/evidence/relay-delivery-state-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Relay delivery state rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
