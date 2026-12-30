// node --env-file=.env tests/migrations/password-reset.mjs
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
const database = `fieldwork_migration_password_reset_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_password_reset_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/password-reset.mjs',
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
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Reset fixture A','Asia/Kolkata'),('co-b','Reset fixture B','Asia/Dubai');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES
      ('admin-a','co-a','admin-a@example.invalid','Admin A','x','ADMIN'),('field-a','co-a','field-a@example.invalid','Field A','x','FIELD'),
      ('spare-a','co-a','spare-a@example.invalid','Spare admin A','x','ADMIN'),('leaver-a','co-a','leaver-a@example.invalid','Leaver A','x','FIELD'),
      ('admin-b','co-b','admin-b@example.invalid','Admin B','x','ADMIN');
    COMMIT;`);
  const hex = 'a'.repeat(64),
    hex2 = 'b'.repeat(64);
  sql(`INSERT INTO "PasswordReset" (id,"companyId","userId","requestedAt","expiresAt") VALUES ('r-self','co-a','field-a',now(),now() + interval '1 hour');
    UPDATE "PasswordReset" SET "tokenHash"='${hex}',"tokenIssuedAt"=now() WHERE id='r-self';
    UPDATE "PasswordReset" SET "tokenHash"='${hex2}',"tokenIssuedAt"=now() WHERE id='r-self';
    UPDATE "PasswordReset" SET "usedAt"=now() WHERE id='r-self';
    INSERT INTO "PasswordReset" (id,"companyId","userId","requestedById","requestedAt","expiresAt") VALUES ('r-admin','co-a','field-a','spare-a',now(),now() + interval '1 hour');
    INSERT INTO "PasswordReset" (id,"companyId","userId","requestedAt","expiresAt") VALUES ('r-leaver','co-a','leaver-a',now(),now() + interval '1 hour');`);
  evidence.checks.push(
    "A self-service request gets a link, a retried email replaces it, and the link is used; an administrator's request opens the next one",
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
  const insert = (id, columns) =>
    `INSERT INTO "PasswordReset" (id,"companyId","userId","requestedAt","expiresAt"${Object.keys(columns)
      .map((key) => `,"${key}"`)
      .join('')}) VALUES ('${id}','co-a','admin-a',now(),now() + interval '1 hour'${Object.values(columns)
      .map((value) => `,${value}`)
      .join('')});`;
  reject(
    'a link lives at most a day',
    `INSERT INTO "PasswordReset" (id,"companyId","userId","requestedAt","expiresAt") VALUES ('x-1','co-a','admin-a',now(),now() + interval '25 hours');`,
    /PasswordReset_state_check/,
  );
  reject(
    'a link expires after it is requested',
    `INSERT INTO "PasswordReset" (id,"companyId","userId","requestedAt","expiresAt") VALUES ('x-2','co-a','admin-a',now(),now() - interval '1 minute');`,
    /PasswordReset_state_check/,
  );
  reject(
    'a stored token is a SHA-256 hash, never the token',
    insert('x-3', { tokenHash: "'plain-token-value'", tokenIssuedAt: 'now()' }),
    /PasswordReset_state_check/,
  );
  reject(
    'a hash comes with the time its link was made',
    insert('x-4', { tokenHash: `'${'c'.repeat(64)}'` }),
    /PasswordReset_state_check/,
  );
  reject(
    'a request is used only after its link was made',
    insert('x-5', { usedAt: 'now()' }),
    /PasswordReset_state_check/,
  );
  reject(
    'an administrator never sends a link to themselves',
    insert('x-6', { requestedById: "'admin-a'" }),
    /PasswordReset_state_check/,
  );
  reject(
    "the person belongs to the request's company",
    `INSERT INTO "PasswordReset" (id,"companyId","userId","requestedAt","expiresAt") VALUES ('x-7','co-a','admin-b',now(),now() + interval '1 hour');`,
    /PasswordReset_user_scope_fkey/,
  );
  reject(
    "the sender belongs to the request's company",
    insert('x-8', { requestedById: "'admin-b'" }),
    /PasswordReset_requester_scope_fkey/,
  );
  reject(
    'one open request per person',
    `INSERT INTO "PasswordReset" (id,"companyId","userId","requestedAt","expiresAt") VALUES ('x-9','co-a','field-a',now(),now() + interval '1 hour');`,
    /PasswordReset_one_open_key/,
  );
  reject(
    'a request is used or revoked, never both',
    `UPDATE "PasswordReset" SET "tokenHash"='${'d'.repeat(64)}',"tokenIssuedAt"=now(),"usedAt"=now(),"revokedAt"=now() WHERE id='r-admin';`,
    /PasswordReset_state_check/,
  );
  reject(
    'a used request is final',
    `UPDATE "PasswordReset" SET "revokedAt"=now() WHERE id='r-self';`,
    /PasswordReset_append_only: a used or revoked reset request is final/,
  );
  reject(
    'a used link never changes',
    `UPDATE "PasswordReset" SET "tokenHash"='${hex}' WHERE id='r-self';`,
    /PasswordReset_append_only/,
  );
  reject(
    'a request keeps its person',
    `UPDATE "PasswordReset" SET "userId"='admin-a' WHERE id='r-admin';`,
    /PasswordReset_append_only: a reset request keeps its person, sender and times/,
  );
  reject(
    'a request keeps its expiry',
    `UPDATE "PasswordReset" SET "expiresAt"=now() + interval '2 hours' WHERE id='r-admin';`,
    /PasswordReset_append_only/,
  );
  reject(
    'a request keeps its sender',
    `UPDATE "PasswordReset" SET "requestedById"='admin-a' WHERE id='r-admin';`,
    /PasswordReset_append_only/,
  );
  evidence.rejectedMutations = rejected;
  sql(`DELETE FROM "User" WHERE id='spare-a'; DELETE FROM "User" WHERE id='leaver-a';`);
  assert.equal(
    sql(`SELECT coalesce("requestedById",'none') FROM "PasswordReset" WHERE id='r-admin';`),
    'none',
    'a removed sender leaves the request without one',
  );
  assert.equal(
    sql(`SELECT count(*) FROM "PasswordReset" WHERE id='r-leaver';`),
    '0',
    'a removed person takes their requests',
  );
  sql(`UPDATE "PasswordReset" SET "revokedAt"=now() WHERE id='r-admin';`);
  assert.equal(
    sql(
      `SELECT string_agg(id || ':' || ("usedAt" IS NOT NULL) || ':' || ("revokedAt" IS NOT NULL), ',' ORDER BY id) FROM "PasswordReset";`,
    ),
    'r-admin:false:true,r-self:true:false',
    'refused writes change nothing',
  );
  evidence.checks.push(
    'Removing the sender keeps the request without one; removing the person removes their requests; an open request can be revoked',
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: lifetimes over a day or before the request, a plain token, a hash without its time, use before a link, a self-sent link, a person or sender of another company, a second open request, used and revoked together, changes to a used request, its person, expiry or sender`,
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
  const output = resolve(root, 'test-results/evidence/password-reset-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Password reset rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
