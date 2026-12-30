// node --env-file=.env tests/migrations/partial-online-payments.mjs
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
const database = `fieldwork_migration_partial_online_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_partial_online_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/partial-online-payments.mjs',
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
  const invoice = (id, number) =>
    `('${id}','co-a',${number},'client-a','Fixture ${id}','DRAFT',10000,0,10000,0,CURRENT_TIMESTAMP)`;
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone","currency") VALUES ('co-a','Partial online fixture','Asia/Kolkata','INR');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP);
    INSERT INTO "Invoice" ("id","companyId","number","clientId","title","status","subtotalCents","taxCents","totalCents","paidCents","updatedAt") VALUES ${['inv-draft', 'inv-issued', 'inv-partly', 'inv-paid'].map((id, index) => invoice(id, index + 1)).join(',')};
    UPDATE "Invoice" SET "status"='ISSUED',"issuedAt"=CURRENT_TIMESTAMP WHERE id IN ('inv-issued','inv-partly','inv-paid');
    INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey") VALUES ('pay-partly','co-a','inv-partly',4000,'CASH','pay-partly-key'), ('pay-paid','co-a','inv-paid',10000,'CASH','pay-paid-key');
    UPDATE "Invoice" SET "paidCents"=4000,"status"='PARTIALLY_PAID' WHERE id='inv-partly';
    UPDATE "Invoice" SET "paidCents"=10000,"status"='PAID' WHERE id='inv-paid';
    COMMIT;`);
  assert.equal(
    sql(`SELECT count(*) FROM "Invoice" WHERE "allowPartialOnline";`),
    '0',
    'partial online payments start off on every invoice',
  );
  evidence.checks.push('Partial online payments start off on every invoice');
  sql(`UPDATE "Invoice" SET "allowPartialOnline"=true WHERE id IN ('inv-draft','inv-issued','inv-partly');`);
  sql(`UPDATE "Invoice" SET "allowPartialOnline"=false WHERE id='inv-draft';`);
  evidence.checks.push(
    'Partial online payments are turned on for draft, issued and partly paid invoices, and off again',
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
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:s+(w{5}):/)?.[1] ?? null });
  };
  reject(
    'a progress invoice that allows partial online payments',
    `INSERT INTO "Invoice" ("id","companyId","number","clientId","title","status","pricingMode","allowPartialOnline","subtotalCents","taxCents","totalCents","paidCents","updatedAt") VALUES ('inv-progress','co-a',9,'client-a','Payment 1 of 3','DRAFT','PROGRESS',true,10000,0,10000,0,CURRENT_TIMESTAMP);`,
    'Invoice_partial_online_check',
  );
  reject(
    'an unknown value',
    `UPDATE "Invoice" SET "allowPartialOnline"=NULL WHERE id='inv-issued';`,
    'allowPartialOnline|not-null|23502',
  );
  assert.deepEqual(
    data(`SELECT jsonb_agg(jsonb_build_array(id, "allowPartialOnline") ORDER BY id) FROM "Invoice";`),
    [
      ['inv-draft', false],
      ['inv-issued', true],
      ['inv-paid', false],
      ['inv-partly', true],
    ],
    'refused changes leave the rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: a progress invoice that allows partial online payments, and an unknown value`,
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
  const output = resolve(root, 'test-results/evidence/partial-online-payments-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Partial online payments rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
