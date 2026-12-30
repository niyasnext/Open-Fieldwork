// node --env-file=.env tests/migrations/sent-email-copies.mjs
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
const database = `fieldwork_migration_sent_email_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_sent_email_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/sent-email-copies.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Copies fixture A','Asia/Kolkata'),('co-b','Copies fixture B','Asia/Kolkata');
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload,status) VALUES ('e-a','co-a','client.general_email','{"clientId":"c-a"}','DELIVERED_LOCAL'),('e-a2','co-a','quote.send_requested','{"quoteId":"q-a"}','DELIVERED_LOCAL'),('e-b','co-b','client.general_email','{"clientId":"c-b"}','DELIVERED_LOCAL');
    COMMIT;`);
  sql(`INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients,copies,attachments) VALUES ('e-a','co-a','Gate code','The gate code changed.','["mira@example.invalid"]','["office@example.invalid"]','[{"fileName":"gate.png","contentType":"image/png","size":68}]');
    INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients) VALUES ('e-b','co-b','Hello','','["kiran@example.invalid"]');`);
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('copies', copies, 'attachments', attachments, 'sentAt', "sentAt" IS NOT NULL) FROM "SentEmail" WHERE "outboxId" = 'e-b';`,
    ),
    { copies: [], attachments: [], sentAt: true },
  );
  evidence.checks.push(
    'A copy stores with its recipients, blind copy and file names; an empty message, no copy and no files are allowed',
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
  reject(
    "a copy filed under another company's email",
    `INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients) VALUES ('e-a2','co-b','Quote','x','["a@example.invalid"]');`,
    /SentEmail_outbox_owner_fkey/,
  );
  reject(
    'a copy of an email that does not exist',
    `INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients) VALUES ('missing','co-a','Quote','x','["a@example.invalid"]');`,
    /SentEmail_outbox_owner_fkey/,
  );
  reject(
    'an empty subject',
    `INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients) VALUES ('e-a2','co-a','','x','["a@example.invalid"]');`,
    /SentEmail_shape_check/,
  );
  reject(
    'nobody it went to',
    `INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients) VALUES ('e-a2','co-a','Quote','x','[]');`,
    /SentEmail_shape_check/,
  );
  reject(
    'recipients that are not a list',
    `INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients) VALUES ('e-a2','co-a','Quote','x','{"to":"a@example.invalid"}');`,
    /SentEmail_shape_check/,
  );
  reject(
    'a message over 20,000 characters',
    `INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients) VALUES ('e-a2','co-a','Quote',repeat('x', 20001),'["a@example.invalid"]');`,
    /SentEmail_shape_check/,
  );
  reject(
    'a second copy of one email',
    `INSERT INTO "SentEmail" ("outboxId","companyId",subject,body,recipients) VALUES ('e-a','co-a','Again','x','["a@example.invalid"]');`,
    /SentEmail_pkey/,
  );
  reject(
    'changing a copy',
    `UPDATE "SentEmail" SET body = 'Edited' WHERE "outboxId" = 'e-a';`,
    /A sent email copy is kept as it was sent/,
  );
  reject(
    'deleting a copy',
    `DELETE FROM "SentEmail" WHERE "outboxId" = 'e-a';`,
    /A sent email copy is kept as it was sent/,
  );
  reject(
    'deleting an email that has a copy',
    `DELETE FROM "OutboxEvent" WHERE id = 'e-a';`,
    /SentEmail_outbox_owner_fkey/,
  );
  evidence.rejectedMutations = rejected;
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('copies', (SELECT count(*) FROM "SentEmail"), 'body', (SELECT body FROM "SentEmail" WHERE "outboxId" = 'e-a'));`,
    ),
    { copies: 2, body: 'The gate code changed.' },
    'refused writes change nothing',
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: another company's or a missing email, an empty subject, no recipients, recipients not a list, an over-long message, a second copy, a change, a deletion and deleting the email it copies`,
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
  const output = resolve(root, 'test-results/evidence/sent-email-copies-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Sent email copies rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
