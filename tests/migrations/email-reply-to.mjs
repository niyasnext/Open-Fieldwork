// node --env-file=.env tests/migrations/email-reply-to.mjs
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
const database = `fieldwork_migration_email_reply_to_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_email_reply_to_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/email-reply-to.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Reply-to fixture A','Asia/Kolkata'),('co-b','Reply-to fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','reply-a@example.invalid','Office A','x','OFFICE'),('u-a2','co-a','reply-a2@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','reply-b@example.invalid','Admin B','x','ADMIN');
    UPDATE "Company" SET "quoteReplyUserId" = 'u-a' WHERE id = 'co-a';
    COMMIT;`);
  const rows = () =>
    data(
      `SELECT COALESCE(jsonb_agg(jsonb_build_object('companyId', "companyId", 'itemType', "itemType", 'target', target, 'userId', "userId", 'updatedById', "updatedById") ORDER BY "companyId", "itemType"), '[]') FROM "EmailReplyTo";`,
    );
  sql(
    `INSERT INTO "EmailReplyTo" ("companyId","itemType",target,"userId") VALUES ('co-a','QUOTES','USER','u-a'),('co-a','REQUESTS','USER','u-a');`,
  );
  assert.deepEqual(rows(), [
    { companyId: 'co-a', itemType: 'QUOTES', target: 'USER', userId: 'u-a', updatedById: null },
    { companyId: 'co-a', itemType: 'REQUESTS', target: 'USER', userId: 'u-a', updatedById: null },
  ]);
  evidence.checks.push(
    'Replies about quotes and requests can go to a team member; a company without a choice has no rows',
  );
  sql(`INSERT INTO "EmailReplyTo" ("companyId","itemType",target,"updatedById") VALUES ('co-a','INVOICES','COMPANY','u-a2');
    INSERT INTO "EmailReplyTo" ("companyId","itemType",target,"userId","updatedById") VALUES ('co-a','JOBS','USER','u-a2','u-a2');
    UPDATE "EmailReplyTo" SET target = 'COMPANY', "userId" = NULL, "updatedById" = 'u-a2' WHERE "companyId" = 'co-a' AND "itemType" = 'REQUESTS';`);
  assert.equal(sql(`SELECT count(*) FROM "EmailReplyTo";`), '4');
  evidence.checks.push('A company email and a team member store for other types, and a choice changes');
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
    'an unknown type',
    `INSERT INTO "EmailReplyTo" ("companyId","itemType",target) VALUES ('co-b','VISITS','COMPANY');`,
    /EmailReplyTo_shape_check/,
  );
  reject(
    'a stored "sender" choice (the default is no row)',
    `INSERT INTO "EmailReplyTo" ("companyId","itemType",target) VALUES ('co-b','QUOTES','SENDER');`,
    /EmailReplyTo_shape_check/,
  );
  reject(
    'a team member choice without the person',
    `INSERT INTO "EmailReplyTo" ("companyId","itemType",target) VALUES ('co-b','QUOTES','USER');`,
    /EmailReplyTo_shape_check/,
  );
  reject(
    'the company email with a person',
    `INSERT INTO "EmailReplyTo" ("companyId","itemType",target,"userId") VALUES ('co-b','QUOTES','COMPANY','u-b');`,
    /EmailReplyTo_shape_check/,
  );
  reject(
    "another company's team member",
    `INSERT INTO "EmailReplyTo" ("companyId","itemType",target,"userId") VALUES ('co-b','QUOTES','USER','u-a');`,
    /EmailReplyTo_user_scope_fkey/,
  );
  reject(
    "a change recorded for another company's user",
    `INSERT INTO "EmailReplyTo" ("companyId","itemType",target,"updatedById") VALUES ('co-b','QUOTES','COMPANY','u-a');`,
    /EmailReplyTo_updater_scope_fkey/,
  );
  reject(
    'a second choice for one type',
    `INSERT INTO "EmailReplyTo" ("companyId","itemType",target) VALUES ('co-a','QUOTES','COMPANY');`,
    /EmailReplyTo_pkey/,
  );
  evidence.rejectedMutations = rejected;
  assert.equal(sql(`SELECT count(*) FROM "EmailReplyTo";`), '4', 'refused writes change nothing');
  evidence.checks.push(
    `${rejected.length} mutations rejected: an unknown type, a stored sender choice, a team member without the person, the company email with one, another company's member or updater, and a second choice for a type`,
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
  const output = resolve(root, 'test-results/evidence/email-reply-to-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Email reply-to rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
