// node --env-file=.env tests/migrations/payment-terms.mjs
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
const database = `fieldwork_migration_terms_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_terms_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/payment-terms.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Terms fixture','Asia/Kolkata'),('co-b','Other fixture','Asia/Kolkata');
    INSERT INTO "InvoicingSettings" (id,"companyId","updatedAt") VALUES ('settings-a','co-a',CURRENT_TIMESTAMP);
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-18T07:00:00.000');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","updatedAt") VALUES ('inv-a','co-a',1,'client-a','Draft','DRAFT',10000,0,0,0,10000,0,'2026-10-18T07:00:00.000');
    COMMIT;`);
  const snapshot = () => ({
    settings: data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "InvoicingSettings" t;`),
    clients: data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "Client" t;`),
    invoices: data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "Invoice" t;`),
  });
  const after = snapshot();
  assert.deepEqual(
    [
      after.settings[0].residentialTermKey,
      after.settings[0].commercialTermKey,
      after.clients[0].paymentTermKey,
      after.invoices[0].paymentTermName,
    ],
    ['DUE_ON_RECEIPT', 'NET_30', null, null],
  );
  evidence.checks.push(
    'Settings default to Due upon receipt for residential and Net 30 for commercial clients; clients and invoices start without a term',
  );
  sql(`INSERT INTO "PaymentTerm" (id,"companyId",name,days) VALUES ('termcustom01','co-a','Net 10',10),('termcustom02','co-b','Net 10',10);
    UPDATE "InvoicingSettings" SET "residentialTermKey"='NET_7',"commercialTermKey"='custom:termcustom01' WHERE id='settings-a';
    UPDATE "Client" SET "paymentTermKey"='END_OF_NEXT_MONTH' WHERE id='client-a';
    UPDATE "Invoice" SET "paymentTermName"='Net 10' WHERE id='inv-a';`);
  assert.equal(sql(`SELECT count(*) FROM "PaymentTerm";`), '2');
  evidence.checks.push(
    'Custom terms store (the same name in two companies), and defaults, a client term and an invoice term update',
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
    'an unknown default term',
    `UPDATE "InvoicingSettings" SET "residentialTermKey"='NET_90' WHERE id='settings-a';`,
    /InvoicingSettings_term_keys_check/,
  );
  reject(
    'a malformed custom key',
    `UPDATE "InvoicingSettings" SET "commercialTermKey"='custom:' WHERE id='settings-a';`,
    /InvoicingSettings_term_keys_check/,
  );
  reject(
    'an unknown client term',
    `UPDATE "Client" SET "paymentTermKey"='NET_14' WHERE id='client-a';`,
    /Client_payment_term_check/,
  );
  reject(
    'an empty term name',
    `INSERT INTO "PaymentTerm" (id,"companyId",name,days) VALUES ('termbad00001','co-a','',5);`,
    /PaymentTerm_record_check/,
  );
  reject(
    'an untrimmed term name',
    `INSERT INTO "PaymentTerm" (id,"companyId",name,days) VALUES ('termbad00002','co-a','Net 5 ',5);`,
    /PaymentTerm_record_check/,
  );
  reject(
    'negative days',
    `INSERT INTO "PaymentTerm" (id,"companyId",name,days) VALUES ('termbad00003','co-a','Early',-1);`,
    /PaymentTerm_record_check/,
  );
  reject(
    'more than a year',
    `INSERT INTO "PaymentTerm" (id,"companyId",name,days) VALUES ('termbad00004','co-a','Net 400',400);`,
    /PaymentTerm_record_check/,
  );
  reject(
    'a repeated name ignoring case',
    `INSERT INTO "PaymentTerm" (id,"companyId",name,days) VALUES ('termbad00005','co-a','NET 10',12);`,
    /PaymentTerm_companyId_name_key/,
  );
  reject(
    'an untrimmed invoice term',
    `UPDATE "Invoice" SET "paymentTermName"=' Net 10' WHERE id='inv-a';`,
    /Invoice_payment_term_check/,
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: unknown or malformed default and client keys, empty or untrimmed names, days outside 0–365, a repeated name ignoring case and an untrimmed invoice term`,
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
  const output = resolve(root, 'test-results/evidence/payment-terms-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Payment terms rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
