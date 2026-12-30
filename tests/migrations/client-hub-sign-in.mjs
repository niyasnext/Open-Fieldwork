// node --env-file=.env tests/migrations/client-hub-sign-in.mjs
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
const database = `fieldwork_migration_hub_sign_in_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_hub_sign_in_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-hub-sign-in.mjs',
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
  sql(
    `INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Hub fixture A','Asia/Kolkata'),('co-b','Hub fixture B','Asia/Kolkata'),('co-c','Hub fixture C','Asia/Kolkata');`,
  );
  const keys = data(`SELECT jsonb_agg("clientHubKey" ORDER BY id) FROM "Company";`);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 3, 'each company gets its own key');
  for (const key of keys) assert.match(key, /^[0-9a-f]{32}$/);
  evidence.checks.push('Three companies each get a distinct 32-character hex sign-in key');
  sql(`INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-d','Hub fixture D','Asia/Kolkata');`);
  assert.match(sql(`SELECT "clientHubKey" FROM "Company" WHERE id = 'co-d';`), /^[0-9a-f]{32}$/);
  sql(`UPDATE "Company" SET "clientHubKey" = '0123456789abcdef0123456789abcdef' WHERE id = 'co-d';`);
  evidence.checks.push('A new company gets a key by default, and a key can be replaced with another valid one');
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
    "another company's key",
    `UPDATE "Company" SET "clientHubKey" = '0123456789abcdef0123456789abcdef' WHERE id = 'co-a';`,
    /Company_clientHubKey_key/,
  );
  reject(
    'capital letters',
    `UPDATE "Company" SET "clientHubKey" = '0123456789ABCDEF0123456789ABCDEF' WHERE id = 'co-a';`,
    /Company_clientHubKey_format_check/,
  );
  reject(
    'a short key',
    `UPDATE "Company" SET "clientHubKey" = 'abc' WHERE id = 'co-a';`,
    /Company_clientHubKey_format_check/,
  );
  reject(
    'a path in the key',
    `UPDATE "Company" SET "clientHubKey" = '../settings/0123456789abcdef0123' WHERE id = 'co-a';`,
    /Company_clientHubKey_format_check/,
  );
  reject('no key', `UPDATE "Company" SET "clientHubKey" = NULL WHERE id = 'co-a';`, /clientHubKey/);
  evidence.rejectedMutations = rejected;
  assert.deepEqual(
    data(`SELECT jsonb_agg("clientHubKey" ORDER BY id) FROM "Company" WHERE id IN ('co-a','co-b','co-c');`),
    keys,
    'refused writes change nothing',
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: a key another company has, capital letters, a short key, a path and no key`,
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
  const output = resolve(root, 'test-results/evidence/client-hub-sign-in-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client hub sign-in rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
