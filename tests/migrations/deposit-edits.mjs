// node --env-file=.env tests/migrations/deposit-edits.mjs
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
const database = `fieldwork_migration_deposit_edits_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_deposit_edits_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/deposit-edits.mjs',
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
  const deposit = (id, client, amount, extra = '') =>
    `INSERT INTO "Deposit" ("id","companyId","clientId","amountCents","method","reference","receivedAt","idempotencyKey") VALUES (${quote(id)},'co-a',${quote(client)},${amount},'CASH',NULL,'2026-10-01T09:00:00Z',${quote(`key-${id}-0000`)});${extra}`;
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone") VALUES ('co-a','Deposit edit fixture','Asia/Kolkata');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP), ('client-b','co-a','Client B',CURRENT_TIMESTAMP);
    ${deposit('d-open', 'client-a', 5000)}
    ${deposit('d-void', 'client-a', 1200)}
    ${deposit('d-refunded', 'client-a', 800)}
    ${deposit('d-merge', 'client-b', 300)}
    UPDATE "Deposit" SET "voidedAt"=CURRENT_TIMESTAMP, "voidReason"='DUPLICATE' WHERE id='d-void';
    UPDATE "Deposit" SET "voidedAt"=CURRENT_TIMESTAMP, "voidReason"='REFUNDED' WHERE id='d-refunded';
    COMMIT;`);
  assert.equal(
    sql(`SELECT string_agg(DISTINCT version::text, ',') FROM "Deposit";`),
    '1',
    'every deposit starts at version 1',
  );
  evidence.checks.push('Every deposit starts at version 1');
  sql(
    `UPDATE "Deposit" SET "method"='CHECK', "reference"='Check 1042', "receivedAt"='2026-09-30T09:00:00Z', "version"=2 WHERE id='d-open';`,
  );
  sql(`UPDATE "Deposit" SET "reference"=NULL, "version"=3 WHERE id='d-open';`);
  sql(
    `BEGIN; SET LOCAL fieldwork.client_merge = 'client-b>client-a'; UPDATE "Deposit" SET "clientId"='client-a' WHERE id='d-merge'; COMMIT;`,
  );
  sql(`UPDATE "Deposit" SET "voidedAt"=CURRENT_TIMESTAMP, "voidReason"='RECORDED_IN_ERROR' WHERE id='d-merge';`);
  sql(`${deposit('d-new', 'client-b', 100)}`);
  evidence.checks.push(
    "A deposit's method, reference and date received are corrected with the version raised by one each time; a sanctioned client merge still moves a deposit; voiding and recording still work",
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    let output;
    try {
      output = sql(`BEGIN; ${statement} COMMIT;`, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(new RegExp(constraint).test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a changed amount',
    `UPDATE "Deposit" SET "amountCents"=4000, "version"=4 WHERE id='d-open';`,
    'Deposit_append_only',
  );
  reject(
    'a changed client',
    `UPDATE "Deposit" SET "clientId"='client-b', "version"=4 WHERE id='d-open';`,
    'Deposit_append_only',
  );
  reject(
    'a correction without a new version',
    `UPDATE "Deposit" SET "method"='CARD' WHERE id='d-open';`,
    'Deposit_append_only',
  );
  reject(
    'a version that skips',
    `UPDATE "Deposit" SET "method"='CARD', "version"=5 WHERE id='d-open';`,
    'Deposit_append_only',
  );
  reject(
    'a void that also corrects',
    `UPDATE "Deposit" SET "voidedAt"=CURRENT_TIMESTAMP, "voidReason"='DUPLICATE', "method"='CARD' WHERE id='d-open';`,
    'Deposit_append_only',
  );
  reject(
    'a corrected voided deposit',
    `UPDATE "Deposit" SET "reference"='late', "version"=2 WHERE id='d-void';`,
    'Deposit_append_only',
  );
  reject(
    'a refunded deposit brought back',
    `UPDATE "Deposit" SET "voidedAt"=NULL, "voidReason"=NULL WHERE id='d-refunded';`,
    'Deposit_append_only',
  );
  reject(
    'an unknown method',
    `UPDATE "Deposit" SET "method"='CRYPTO', "version"=4 WHERE id='d-open';`,
    'Deposit_record_check',
  );
  reject(
    'a reference over 300 characters',
    `UPDATE "Deposit" SET "reference"=repeat('x', 301), "version"=4 WHERE id='d-open';`,
    'Deposit_record_check',
  );
  reject(
    'a new deposit at version 2',
    `INSERT INTO "Deposit" ("id","companyId","clientId","amountCents","method","receivedAt","idempotencyKey","version") VALUES ('d-x','co-a','client-a',100,'CASH',CURRENT_TIMESTAMP,'key-d-x-0000',2);`,
    'Deposit_append_only',
  );
  reject('a deleted deposit', `DELETE FROM "Deposit" WHERE id='d-open';`, 'Deposit_append_only');
  reject(
    'a merge that also changes the amount',
    `SET LOCAL fieldwork.client_merge = 'client-a>client-b'; UPDATE "Deposit" SET "clientId"='client-b', "amountCents"=1 WHERE id='d-open';`,
    'Deposit_append_only',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "clientId", "amountCents", method, reference, version, "voidReason") ORDER BY id) FROM "Deposit";`,
    ),
    [
      ['d-merge', 'client-a', 300, 'CASH', null, 1, 'RECORDED_IN_ERROR'],
      ['d-new', 'client-b', 100, 'CASH', null, 1, null],
      ['d-open', 'client-a', 5000, 'CHECK', null, 3, null],
      ['d-refunded', 'client-a', 800, 'CASH', null, 1, 'REFUNDED'],
      ['d-void', 'client-a', 1200, 'CASH', null, 1, 'DUPLICATE'],
    ],
    'refused changes leave the rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: a changed amount or client, a correction without or skipping a version, a void that also corrects, correcting a voided deposit, bringing back a refunded one, an unknown method, a long reference, a new deposit past version 1, a deletion, and a merge that changes more than the client`,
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
  const output = resolve(root, 'test-results/evidence/deposit-edits-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Deposit edits rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
