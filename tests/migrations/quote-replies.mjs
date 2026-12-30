// node --env-file=.env tests/migrations/quote-replies.mjs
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
const database = `fieldwork_migration_quotereply_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_quotereply_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/quote-replies.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Quote reply fixture A','Asia/Kolkata'),('co-b','Quote reply fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('admin-a','co-a','admin-a@example.invalid','Admin A','x','ADMIN'),('office-a','co-a','office-a@example.invalid','Office A','x','OFFICE'),('office-b','co-b','office-b@example.invalid','Office B','x','OFFICE');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('q-draft','co-a',1,'client-a','Draft','DRAFT',1000,0,1000,'2026-10-15T07:00:00.000'),
      ('q-await','co-a',2,'client-a','Awaiting','DRAFT',2000,0,2000,'2026-10-15T07:00:00.123'),
      ('q-changes','co-a',3,'client-a','Changes requested','DRAFT',3000,0,3000,'2026-10-15T07:00:00.456');
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents",optional,selected,"totalCents",position) VALUES
      ('l-draft','q-draft','Draft item',1,1000,0,false,true,1000,0),('l-await','q-await','Awaiting item',2,1000,0,false,true,2000,0),('l-changes','q-changes','Changes item',3,1000,0,false,true,3000,0);
    UPDATE "Quote" SET status='AWAITING_RESPONSE', "sentAt"='2026-10-15T07:30:00.000' WHERE id IN ('q-await','q-changes');
    UPDATE "Quote" SET status='CHANGES_REQUESTED' WHERE id='q-changes';
    COMMIT;`);
  sql(`UPDATE "Company" SET "quoteReplyUserId"='office-a' WHERE id='co-a';
    UPDATE "Quote" SET status='CHANGES_REQUESTED', "changeRequest"='Please add hedge trimming', "changesRequestedAt"='2026-10-16T05:00:00.000' WHERE id='q-await';
    UPDATE "Company" SET "quoteReplyUserId"=null WHERE id='co-a'; UPDATE "Company" SET "quoteReplyUserId"='admin-a' WHERE id='co-a';`);
  evidence.checks.push(
    'A same-company reply recipient can be set, cleared and changed; a change request with its time is stored',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'the reply recipient belongs to the company',
    `UPDATE "Company" SET "quoteReplyUserId"='office-b' WHERE id='co-a';`,
    'Company_quote_reply_user_fkey',
  );
  reject(
    'the reply recipient exists',
    `UPDATE "Company" SET "quoteReplyUserId"='nobody' WHERE id='co-a';`,
    'Company_quote_reply_user_fkey',
  );
  reject(
    'a recipient in use cannot be deleted',
    `DELETE FROM "User" WHERE id='admin-a';`,
    'Company_quote_reply_user_fkey',
  );
  reject(
    'a change request has its time',
    `UPDATE "Quote" SET "changeRequest"='No time' WHERE id='q-changes';`,
    'Quote_change_request_check',
  );
  reject(
    'a time has its change request',
    `UPDATE "Quote" SET "changesRequestedAt"=now() WHERE id='q-changes';`,
    'Quote_change_request_check',
  );
  reject(
    'a change request is not empty',
    `UPDATE "Quote" SET "changeRequest"='', "changesRequestedAt"=now() WHERE id='q-changes';`,
    'Quote_change_request_check',
  );
  reject(
    'a change request is bounded',
    `UPDATE "Quote" SET "changeRequest"=repeat('x', 2001), "changesRequestedAt"=now() WHERE id='q-changes';`,
    'Quote_change_request_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('reply', (SELECT "quoteReplyUserId" FROM "Company" WHERE id='co-a'), 'request', (SELECT "changeRequest" FROM "Quote" WHERE id='q-await'), 'other', (SELECT "changeRequest" FROM "Quote" WHERE id='q-changes'));`,
    ),
    { reply: 'admin-a', request: 'Please add hedge trimming', other: null },
    'Rejected statements leave rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid recipients and change requests rejected by named constraints; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/quote-replies-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Quote reply rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
