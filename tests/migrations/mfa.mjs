// node --env-file=.env tests/migrations/mfa.mjs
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
const database = `fieldwork_migration_mfa_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_mfa_\d{13}_[a-f0-9]{8}$/;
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
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/mfa.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','MFA fixture A','Asia/Dubai'),('co-b','MFA fixture B','Asia/Riyadh');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES
      ('admin-a','co-a','admin-a@example.invalid','Admin A','x','ADMIN'),('office-a','co-a','office-a@example.invalid','Office A','x','OFFICE'),
      ('field-a','co-a','field-a@example.invalid','Field A','x','FIELD'),('leaver-a','co-a','leaver-a@example.invalid','Leaver A','x','FIELD'),
      ('admin-b','co-b','admin-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "PasswordReset" (id,"companyId","userId","requestedAt","expiresAt","tokenHash","tokenIssuedAt","usedAt") VALUES ('r-used','co-a','field-a',now(),now() + interval '1 hour','${'a'.repeat(64)}',now(),now());
    COMMIT;`);
  const sealed = 'v1:AAAAAAAAAAAAAAAA:BBBBBBBBBBBBBBBBBBBBBB==:CCCCCCCC';
  sql(`INSERT INTO "UserMfa" ("userId","companyId","pendingSecretSealed","pendingExpiresAt","updatedAt") VALUES ('field-a','co-a','${sealed}',now() + interval '10 minutes',now());
    UPDATE "UserMfa" SET "secretSealed"="pendingSecretSealed","enabledAt"=now(),"pendingSecretSealed"=NULL,"pendingExpiresAt"=NULL,"updatedAt"=now() WHERE "userId"='field-a';
    UPDATE "UserMfa" SET "lastUsedStep"=58000000,"updatedAt"=now() WHERE "userId"='field-a';
    INSERT INTO "UserMfa" ("userId","companyId","pendingSecretSealed","pendingExpiresAt","updatedAt") VALUES ('office-a','co-a','${sealed}',now() + interval '5 minutes',now());
    INSERT INTO "MfaRecoveryCode" (id,"userId","codeHash") VALUES ('rc-1','field-a','${'1'.repeat(64)}'),('rc-2','field-a','${'2'.repeat(64)}'),('rc-l','leaver-a','${'3'.repeat(64)}');
    UPDATE "MfaRecoveryCode" SET "usedAt"=now() WHERE id='rc-1';
    INSERT INTO "MfaChallenge" (id,"userId","tokenHash","expiresAt") VALUES ('ch-1','field-a','${'4'.repeat(64)}',now() + interval '5 minutes');
    UPDATE "MfaChallenge" SET attempts=5 WHERE id='ch-1';
    INSERT INTO "MfaChallenge" (id,"userId","tokenHash","expiresAt","usedAt") VALUES ('ch-2','field-a','${'5'.repeat(64)}',now() + interval '5 minutes',now());`);
  evidence.checks.push(
    'An enrollment is pending, then turned on with its sealed secret and a used time step; a second person may hold a pending enrollment; recovery codes are stored as hashes and one is used; a challenge reaches five attempts and another is used',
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
  const mfa = (user, company, columns) =>
    `INSERT INTO "UserMfa" ("userId","companyId","updatedAt"${Object.keys(columns)
      .map((key) => `,"${key}"`)
      .join('')}) VALUES ('${user}','${company}',now()${Object.values(columns)
      .map((value) => `,${value}`)
      .join('')});`;
  reject("the MFA row names the person's own company", mfa('admin-a', 'co-b', {}), /UserMfa_user_scope_fkey/);
  reject('one MFA row per person', mfa('field-a', 'co-a', {}), /UserMfa_pkey/);
  reject(
    'a secret is stored sealed, never plain',
    mfa('admin-a', 'co-a', { secretSealed: "'JBSWY3DPEHPK3PXP'", enabledAt: 'now()' }),
    /UserMfa_state_check/,
  );
  reject(
    'a pending secret is stored sealed, never plain',
    mfa('admin-a', 'co-a', {
      pendingSecretSealed: "'JBSWY3DPEHPK3PXP'",
      pendingExpiresAt: "now() + interval '5 minutes'",
    }),
    /UserMfa_state_check/,
  );
  reject(
    'on means a secret and its enrollment time together',
    mfa('admin-a', 'co-a', { enabledAt: 'now()' }),
    /UserMfa_state_check/,
  );
  reject('a secret alone is not on', mfa('admin-a', 'co-a', { secretSealed: `'${sealed}'` }), /UserMfa_state_check/);
  reject(
    'a pending enrollment has an expiry',
    mfa('admin-a', 'co-a', { pendingSecretSealed: `'${sealed}'` }),
    /UserMfa_state_check/,
  );
  reject(
    'a pending enrollment lasts at most ten minutes',
    mfa('admin-a', 'co-a', { pendingSecretSealed: `'${sealed}'`, pendingExpiresAt: "now() + interval '11 minutes'" }),
    /UserMfa_state_check/,
  );
  reject(
    'a used time step needs a turned-on secret',
    mfa('admin-a', 'co-a', { lastUsedStep: '1' }),
    /UserMfa_state_check/,
  );
  reject(
    'a used time step is positive',
    `UPDATE "UserMfa" SET "lastUsedStep"=0 WHERE "userId"='field-a';`,
    /UserMfa_state_check/,
  );
  reject(
    'turning on keeps the secret and time together',
    `UPDATE "UserMfa" SET "enabledAt"=NULL WHERE "userId"='field-a';`,
    /UserMfa_state_check/,
  );
  reject(
    'a recovery code is stored as a SHA-256 hash',
    `INSERT INTO "MfaRecoveryCode" (id,"userId","codeHash") VALUES ('x-1','field-a','abcde-fghij');`,
    /MfaRecoveryCode_hash_check/,
  );
  reject(
    "a person's recovery codes differ",
    `INSERT INTO "MfaRecoveryCode" (id,"userId","codeHash") VALUES ('x-2','field-a','${'2'.repeat(64)}');`,
    /MfaRecoveryCode_userId_codeHash_key/,
  );
  reject(
    'a used recovery code stays used',
    `UPDATE "MfaRecoveryCode" SET "usedAt"=NULL WHERE id='rc-1';`,
    /MfaRecoveryCode_single_use: a recovery code is used once and never changes/,
  );
  reject(
    'a used recovery code keeps its time',
    `UPDATE "MfaRecoveryCode" SET "usedAt"=now() - interval '1 day' WHERE id='rc-1';`,
    /MfaRecoveryCode_single_use/,
  );
  reject(
    'a recovery code keeps its hash',
    `UPDATE "MfaRecoveryCode" SET "codeHash"='${'6'.repeat(64)}' WHERE id='rc-2';`,
    /MfaRecoveryCode_single_use/,
  );
  reject(
    'a recovery code keeps its person',
    `UPDATE "MfaRecoveryCode" SET "userId"='admin-a' WHERE id='rc-2';`,
    /MfaRecoveryCode_single_use/,
  );
  reject(
    'a challenge is stored as a SHA-256 hash',
    `INSERT INTO "MfaChallenge" (id,"userId","tokenHash","expiresAt") VALUES ('x-3','field-a','plain-challenge',now() + interval '5 minutes');`,
    /MfaChallenge_state_check/,
  );
  reject(
    'a challenge lasts at most ten minutes',
    `INSERT INTO "MfaChallenge" (id,"userId","tokenHash","expiresAt") VALUES ('x-4','field-a','${'7'.repeat(64)}',now() + interval '11 minutes');`,
    /MfaChallenge_state_check/,
  );
  reject(
    'a challenge expires after it is made',
    `INSERT INTO "MfaChallenge" (id,"userId","tokenHash","expiresAt") VALUES ('x-5','field-a','${'8'.repeat(64)}',now() - interval '1 minute');`,
    /MfaChallenge_state_check/,
  );
  reject(
    'a challenge allows at most five codes',
    `UPDATE "MfaChallenge" SET attempts=6 WHERE id='ch-1';`,
    /MfaChallenge_state_check/,
  );
  reject(
    'a challenge link is unique',
    `INSERT INTO "MfaChallenge" (id,"userId","tokenHash","expiresAt") VALUES ('x-6','admin-a','${'4'.repeat(64)}',now() + interval '5 minutes');`,
    /MfaChallenge_tokenHash_key/,
  );
  evidence.rejectedMutations = rejected;
  sql(`UPDATE "MfaRecoveryCode" SET "usedAt"=now() WHERE id='rc-2';`);
  sql(`DELETE FROM "User" WHERE id='leaver-a';`);
  assert.equal(
    sql(`SELECT count(*) FROM "MfaRecoveryCode" WHERE "userId"='leaver-a';`),
    '0',
    'a removed person takes their recovery codes',
  );
  sql(`DELETE FROM "UserMfa" WHERE "userId"='field-a'; DELETE FROM "MfaRecoveryCode" WHERE "userId"='field-a';`);
  assert.equal(sql(`SELECT count(*) FROM "UserMfa" WHERE "userId"='field-a';`), '0', 'turning it off removes the row');
  assert.equal(
    sql(
      `SELECT string_agg("userId" || ':' || ("pendingSecretSealed" IS NOT NULL) || ':' || ("enabledAt" IS NOT NULL), ',') FROM "UserMfa";`,
    ),
    'office-a:true:false',
    'refused writes change nothing',
  );
  assert.equal(
    sql(
      `SELECT string_agg(id || ':' || attempts || ':' || ("usedAt" IS NOT NULL), ',' ORDER BY id) FROM "MfaChallenge";`,
    ),
    'ch-1:5:false,ch-2:0:true',
    'challenges unchanged by refused writes',
  );
  assert.equal(
    sql(`SELECT count(*) FROM "PasswordReset" WHERE id='r-used' AND "usedAt" IS NOT NULL;`),
    '1',
    'the password reset request is untouched',
  );
  evidence.checks.push(
    'An unused recovery code can be used; removing a person removes their recovery codes; turning two-step sign-in off deletes its row and codes; refused writes change nothing',
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: another company, a second row, plain or pending plain secrets, on without a secret or time, a pending enrollment without expiry or over ten minutes, a used step without a secret or not positive, a plain or repeated recovery code, a used code changed or reused, a code's hash or person changed, a plain, long-lived, already expired or repeated challenge, and a sixth attempt`,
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
  const output = resolve(root, 'test-results/evidence/mfa-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`MFA rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
