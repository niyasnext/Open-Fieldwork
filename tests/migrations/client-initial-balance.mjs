// node --env-file=.env tests/migrations/client-initial-balance.mjs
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
const database = `fieldwork_migration_opening_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_opening_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-initial-balance.mjs',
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
  const at = "'2026-10-18T07:00:00.000'";
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Opening fixture','Asia/Kolkata'),('co-b','Other fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('user-a','co-a','opening-a@example.invalid','Admin','x','ADMIN'),('user-b','co-b','opening-b@example.invalid','Other','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-s','co-a','Client S',${at}),('client-x','co-b','Client X',${at});
    COMMIT;`);
  const insert = (id, values = {}) => {
    const row = {
      id,
      companyId: 'co-a',
      clientId: 'client-a',
      amountCents: 125000,
      details: null,
      idempotencyKey: `opening-${id}`,
      createdById: 'user-a',
      ...values,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "ClientInitialBalance" (${columns.map(identifier).join(',')}) VALUES (${columns.map((key) => (row[key] === null ? 'NULL' : typeof row[key] === 'number' ? row[key] : quote(row[key]))).join(',')});`;
  };
  sql(
    insert('ib-1', { details: 'Carried over from the previous system' }) +
      insert('ib-2', { clientId: 'client-s', amountCents: 1 }) +
      insert('ib-3', { amountCents: 100000000 }),
  );
  sql(`UPDATE "ClientInitialBalance" SET "removedAt"=${at}, "removedById"='user-a' WHERE id='ib-3';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "amountCents", details, "removedAt" IS NOT NULL) ORDER BY id) FROM "ClientInitialBalance";`,
    ),
    [
      ['ib-1', 125000, 'Carried over from the previous system', false],
      ['ib-2', 1, null, false],
      ['ib-3', 100000000, null, true],
    ],
  );
  evidence.checks.push(
    'Initial balances of 1 and 100000000 cents store, with and without details, and one is removed once',
  );
  // A sanctioned client merge moves a balance with nothing else changed.
  sql(
    `BEGIN; SELECT set_config('fieldwork.client_merge', 'client-s>client-a', true); UPDATE "ClientInitialBalance" SET "clientId"='client-a' WHERE id='ib-2'; COMMIT;`,
  );
  assert.equal(sql(`SELECT "clientId" FROM "ClientInitialBalance" WHERE id='ib-2';`), 'client-a');
  evidence.checks.push('A client merge moves a balance to the primary client');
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
  const record = /ClientInitialBalance_record_check/,
    appendOnly = /ClientInitialBalance_append_only/;
  reject('a zero amount', insert('bad', { amountCents: 0 }), record);
  reject('a negative amount', insert('bad', { amountCents: -500 }), record);
  reject('more than 1,000,000.00', insert('bad', { amountCents: 100000001 }), record);
  reject('empty details', insert('bad', { details: '   ' }), record);
  reject('untrimmed details', insert('bad', { details: ' Carried over' }), record);
  reject('details over 500 characters', insert('bad', { details: 'x'.repeat(501) }), record);
  reject('a short idempotency key', insert('bad', { idempotencyKey: 'short' }), record);
  reject(
    'a reused idempotency key',
    insert('bad', { idempotencyKey: 'opening-ib-1' }),
    /ClientInitialBalance_companyId_idempotencyKey_key/,
  );
  reject("another company's client", insert('bad', { clientId: 'client-x' }), /ClientInitialBalance_client_scope_fkey/);
  reject(
    "another company's person",
    insert('bad', { createdById: 'user-b' }),
    /ClientInitialBalance_creator_scope_fkey/,
  );
  reject(
    'a new balance that is already removed',
    insert('bad', { removedAt: '2026-10-18T07:00:00.000', removedById: 'user-a' }),
    appendOnly,
  );
  reject(
    'a removal without who removed it',
    `UPDATE "ClientInitialBalance" SET "removedAt"=${at} WHERE id='ib-1';`,
    record,
  );
  reject(
    "a removal by another company's person",
    `UPDATE "ClientInitialBalance" SET "removedAt"=${at}, "removedById"='user-b' WHERE id='ib-1';`,
    /ClientInitialBalance_remover_scope_fkey/,
  );
  reject('changing the amount', `UPDATE "ClientInitialBalance" SET "amountCents"=99 WHERE id='ib-1';`, appendOnly);
  reject('changing the details', `UPDATE "ClientInitialBalance" SET details='Changed' WHERE id='ib-1';`, appendOnly);
  reject(
    'removing and changing the amount',
    `UPDATE "ClientInitialBalance" SET "removedAt"=${at}, "removedById"='user-a', "amountCents"=99 WHERE id='ib-1';`,
    appendOnly,
  );
  reject(
    'restoring a removed balance',
    `UPDATE "ClientInitialBalance" SET "removedAt"=NULL, "removedById"=NULL WHERE id='ib-3';`,
    appendOnly,
  );
  reject(
    'removing a balance twice',
    `UPDATE "ClientInitialBalance" SET "removedAt"='2026-10-19T07:00:00.000' WHERE id='ib-3';`,
    appendOnly,
  );
  reject('deleting a balance', `DELETE FROM "ClientInitialBalance" WHERE id='ib-3';`, appendOnly);
  reject(
    'moving a balance to another client without a merge',
    `UPDATE "ClientInitialBalance" SET "clientId"='client-s' WHERE id='ib-1';`,
    appendOnly,
  );
  reject(
    'a merge move that also changes the amount',
    `BEGIN; SELECT set_config('fieldwork.client_merge', 'client-a>client-s', true); UPDATE "ClientInitialBalance" SET "clientId"='client-s', "amountCents"=99 WHERE id='ib-1'; COMMIT;`,
    appendOnly,
  );
  reject(
    'deleting a client with a balance',
    `DELETE FROM "Client" WHERE id='client-a';`,
    /ClientInitialBalance_client(Id|_scope)_fkey/,
  );
  assert.equal(sql(`SELECT count(*) FROM "ClientInitialBalance" WHERE id='bad';`), '0');
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "clientId", "amountCents", details, "removedAt" IS NOT NULL) ORDER BY id) FROM "ClientInitialBalance";`,
    ),
    [
      ['ib-1', 'client-a', 125000, 'Carried over from the previous system', false],
      ['ib-2', 'client-a', 1, null, false],
      ['ib-3', 'client-a', 100000000, null, true],
    ],
    'the rejected changes left every balance as it was',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: amounts out of range, empty, untrimmed or long details, a short or reused key, another company's client or people, a new removed balance, a removal without its person, changing the amount or details, restoring, removing twice, deleting, moving without a merge or with another change, and deleting the client`,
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
  const output = resolve(root, 'test-results/evidence/client-initial-balance-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client initial balance rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
