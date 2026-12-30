// node --env-file=.env tests/migrations/reminders.mjs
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
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1',
  username = decodeURIComponent(connection.username);
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
assert.match(username, /^[A-Za-z_][A-Za-z0-9_]*$/);
const database = `fieldwork_migration_reminder_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_reminder_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactName);
assert.ok(database.length <= 63);
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
const sha = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
function sql(text, target = database, failure = false) {
  assert.ok(target === 'postgres' || target === database);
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
      target,
    ],
    { input: text, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 2 * 1024 * 1024 },
  );
  if (failure) {
    assert.notEqual(result.status, 0, 'Expected invariant rejection');
    return result.stderr;
  }
  if (result.error || result.status !== 0) throw new Error((result.error?.message ?? result.stderr).slice(0, 1600));
  return result.stdout.trim();
}
const data = (text) => JSON.parse(sql(text));
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/reminders.mjs',
  database,
  status: 'RUNNING',
  cleanup: 'PENDING',
  checks: [],
  migrationSha256: {},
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
  sql(`
    -- These rows start in a later state, which the triggers refuse; they rest during this one statement.
    SET session_replication_role = replica;
    INSERT INTO "Company" ("id","name","timeZone") VALUES ('legacy-a','Fixture A','America/New_York'),('legacy-b','Fixture B','Asia/Kolkata');
    INSERT INTO "Client" ("id","companyId","name","email","updatedAt") VALUES ('client-a','legacy-a','Client A','original@example.invalid','2024-01-01'),('client-b','legacy-b','Client B',null,'2024-01-01');
    INSERT INTO "ClientContact" ("id","companyId","clientId","name","email","isBillingContact","updatedAt") VALUES ('contact-a','legacy-a','client-a','Original contact','billing@example.invalid',true,'2024-03-10T06:59:59.123'),('contact-b','legacy-b','client-b','No email',null,false,'2024-11-03T05:59:59.789');
    INSERT INTO "Quote" ("id","companyId","number","clientId","title","status","subtotalCents","taxCents","totalCents","sentAt","updatedAt") VALUES
      ('quote-a','legacy-a',1,'client-a','Historical awaiting quote','AWAITING_RESPONSE',10000,0,10000,'2024-03-10T06:59:59.123','2024-03-10T06:59:59.123'),
      ('quote-b','legacy-b',1,'client-b','Historical approved quote','APPROVED',20000,0,20000,'2024-02-29T23:59:59.999','2024-03-01T00:01:02.345');
    INSERT INTO "Invoice" ("id","companyId","number","clientId","title","status","subtotalCents","taxCents","totalCents","paidCents","issuedAt","dueAt","updatedAt") VALUES
      ('invoice-a','legacy-a',1,'client-a','Historical outstanding invoice','PARTIALLY_PAID',10000,0,10000,1234,'2024-10-31T12:30:00.123','2024-11-03T05:59:59.789','2024-11-04T12:00:00.456'),
      ('invoice-b','legacy-b',1,'client-b','Historical paid invoice','PAID',20000,0,20000,20000,'2024-02-29T23:59:59.999',null,'2024-03-01T00:01:02.345');
    INSERT INTO "OutboxEvent" ("id","companyId","type","payload","status","attempts","availableAt","processedAt") VALUES
      ('event-a','legacy-a','quote.send_requested','{"quoteId":"quote-a"}','DELIVERED_LOCAL',2,'2024-03-10T06:59:59.123','2024-03-10T07:00:10.456'),
      ('event-b','legacy-b','invoice.send_requested','{"invoiceId":"invoice-b"}','NEEDS_CONFIGURATION',1,'2024-03-01T00:01:02.345',null);
  `);
  for (const table of ['Client', 'ClientContact'])
    assert.equal(
      sql(
        `SELECT count(*) FROM ${identifier(table)} WHERE "quoteFollowupsEnabled"=true AND "invoiceRemindersEnabled"=true;`,
      ),
      '2',
    );
  evidence.checks.push('Clients and contacts start with quote follow-ups and invoice reminders allowed');
  const rules = JSON.stringify({
    quoteRules: [
      { slot: 1, enabled: false, daysAfter: 2 },
      { slot: 2, enabled: false, daysAfter: 5 },
    ],
    invoiceRules: [
      { slot: 1, enabled: false, daysAfter: 0 },
      { slot: 2, enabled: false, daysAfter: 3 },
    ],
  });
  sql(`
    INSERT INTO "ReminderSettings" ("id","companyId","timeZone","rules","updatedAt") VALUES ('settings-a','legacy-a','America/New_York',${quote(rules)},CURRENT_TIMESTAMP);
    INSERT INTO "ReminderEpisode" ("id","companyId","kind","quoteId","invoiceId","originalOutboxId","requestedAt","timeZone","originalRecipients") VALUES
      ('episode-a','legacy-a','QUOTE','quote-a',null,'event-a',CURRENT_TIMESTAMP,'America/New_York','[]'),
      ('episode-b','legacy-b','INVOICE',null,'invoice-b','event-b',CURRENT_TIMESTAMP,'Asia/Kolkata','[]');
    INSERT INTO "ReminderOccurrence" ("id","companyId","episodeId","slot","configVersion","dueAt","dueLocal","timeZone","rule","updatedAt") VALUES
      ('occurrence-a','legacy-a','episode-a',1,1,CURRENT_TIMESTAMP,'2026-10-15 08:00','America/New_York','{"slot":1,"enabled":true,"daysAfter":2}',CURRENT_TIMESTAMP),
      ('occurrence-b','legacy-b','episode-b',1,1,CURRENT_TIMESTAMP,'2026-10-15 08:00','Asia/Kolkata','{"slot":1,"enabled":true,"daysAfter":2}',CURRENT_TIMESTAMP);
    INSERT INTO "OutboxEvent" ("id","companyId","type","payload") VALUES ('reminder-event-a','legacy-a','quote.reminder_requested','{}'),('reminder-event-b','legacy-b','invoice.reminder_requested','{}');
    INSERT INTO "ReminderAttempt" ("id","companyId","occurrenceId","outboxId","leaseToken","authorizedAt","recipients","subject","body","documentStatus","balanceCents") VALUES
      ('attempt-a','legacy-a','occurrence-a','reminder-event-a','lease-a',CURRENT_TIMESTAMP,'[{"email":"original@example.invalid"}]','Quote reminder','Synthetic verification','AWAITING_RESPONSE',10000);
  `);
  const rejected = [];
  const reject = (label, statement, constraint) => {
    assert.match(sql(statement, database, true), new RegExp(constraint));
    rejected.push(label);
  };
  reject(
    'settings positive version',
    `UPDATE "ReminderSettings" SET "version"=0 WHERE id='settings-a';`,
    'ReminderSettings_state_check',
  );
  reject(
    'settings two rule arrays',
    `UPDATE "ReminderSettings" SET "rules"='{}' WHERE id='settings-a';`,
    'ReminderSettings_state_check',
  );
  reject(
    'episode exactly one target',
    `UPDATE "ReminderEpisode" SET "invoiceId"='invoice-a' WHERE id='episode-a';`,
    'ReminderEpisode_state_check',
  );
  reject(
    'episode captured evidence pairing',
    `UPDATE "ReminderEpisode" SET "capturedAt"=CURRENT_TIMESTAMP WHERE id='episode-a';`,
    'ReminderEpisode_state_check',
  );
  reject(
    'episode foreign document',
    `UPDATE "ReminderEpisode" SET "quoteId"='quote-b' WHERE id='episode-a';`,
    'ReminderEpisode_quote_owner',
  );
  reject(
    'episode foreign original event',
    `UPDATE "ReminderEpisode" SET "originalOutboxId"='reminder-event-b' WHERE id='episode-a';`,
    'ReminderEpisode_outbox_owner',
  );
  reject(
    'one current episode',
    `INSERT INTO "ReminderEpisode" ("id","companyId","kind","quoteId","originalOutboxId","requestedAt","timeZone","originalRecipients") VALUES ('duplicate-episode','legacy-a','QUOTE','quote-a','reminder-event-a',CURRENT_TIMESTAMP,'America/New_York','[]');`,
    'ReminderEpisode_current_quote',
  );
  reject(
    'stable slots one or two',
    `UPDATE "ReminderOccurrence" SET "slot"=3 WHERE id='occurrence-a';`,
    'ReminderOccurrence_state_check',
  );
  reject(
    'rule slot agrees with occurrence',
    `UPDATE "ReminderOccurrence" SET "rule"='{"slot":2,"enabled":true,"daysAfter":2}' WHERE id='occurrence-a';`,
    'ReminderOccurrence_state_check',
  );
  reject(
    'queued occurrence needs outbox',
    `UPDATE "ReminderOccurrence" SET "state"='QUEUED' WHERE id='occurrence-a';`,
    'ReminderOccurrence_state_check',
  );
  reject(
    'captured occurrence needs evidence',
    `UPDATE "ReminderOccurrence" SET "state"='DELIVERED_LOCAL' WHERE id='occurrence-a';`,
    'ReminderOccurrence_state_check',
  );
  reject(
    'permanent cancellation state',
    `UPDATE "ReminderOccurrence" SET "userCanceled"=true WHERE id='occurrence-a';`,
    'ReminderOccurrence_state_check',
  );
  reject(
    'occurrence foreign episode',
    `UPDATE "ReminderOccurrence" SET "episodeId"='episode-b',"slot"=2,"rule"='{"slot":2,"enabled":true,"daysAfter":2}' WHERE id='occurrence-a';`,
    'ReminderOccurrence_episode_owner',
  );
  reject(
    'occurrence foreign outbox',
    `UPDATE "ReminderOccurrence" SET "state"='QUEUED',"outboxId"='reminder-event-b' WHERE id='occurrence-a';`,
    'ReminderOccurrence_outbox_owner',
  );
  reject(
    'attempt nonnegative balance',
    `UPDATE "ReminderAttempt" SET "balanceCents"=-1 WHERE id='attempt-a';`,
    'ReminderAttempt_state_check',
  );
  reject(
    'attempt nonempty recipients',
    `UPDATE "ReminderAttempt" SET "recipients"='[]' WHERE id='attempt-a';`,
    'ReminderAttempt_state_check',
  );
  reject(
    'attempt completion timestamp',
    `UPDATE "ReminderAttempt" SET "result"='DELIVERED_LOCAL' WHERE id='attempt-a';`,
    'ReminderAttempt_state_check',
  );
  reject(
    'attempt subject forbids newline',
    `UPDATE "ReminderAttempt" SET "subject"=E'Quote\nInjected' WHERE id='attempt-a';`,
    'ReminderAttempt_state_check',
  );
  reject(
    'attempt foreign occurrence',
    `UPDATE "ReminderAttempt" SET "occurrenceId"='occurrence-b' WHERE id='attempt-a';`,
    'ReminderAttempt_occurrence_owner',
  );
  reject(
    'attempt foreign event',
    `UPDATE "ReminderAttempt" SET "outboxId"='reminder-event-b' WHERE id='attempt-a';`,
    'ReminderAttempt_outbox_owner',
  );
  sql(`UPDATE "ReminderAttempt" SET "result"='DELIVERED_LOCAL',"finishedAt"=CURRENT_TIMESTAMP WHERE id='attempt-a';`);
  evidence.rejectedDatabaseMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid mutations rejected by named database constraints: positive configuration versions, target XOR, current episode uniqueness, accepted-recipient evidence pairing, slot/rule/state consistency, attempt evidence and company ownership`,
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
  const output = resolve(root, 'test-results/evidence/reminder-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Reminder rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log('PASS: reminder rules; disposable database cleanup verified.');
