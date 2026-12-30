// node --env-file=.env tests/migrations/deposit-refunds.mjs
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
const database = `fieldwork_migration_deposit_refunds_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_deposit_refunds_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/deposit-refunds.mjs',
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
  const deposit = (id, client, amount) =>
    `INSERT INTO "Deposit" ("id","companyId","clientId","amountCents","method","receivedAt","idempotencyKey") VALUES (${quote(id)},${client === 'client-b' ? "'co-b'" : "'co-a'"},${quote(client)},${amount},'CASH','2026-10-01T09:00:00Z',${quote(`key-${id}-0000`)});`;
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone") VALUES ('co-a','Deposit refund fixture','Asia/Kolkata'), ('co-b','Other fixture','Asia/Dubai');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP), ('client-b','co-b','Client B',CURRENT_TIMESTAMP);
    ${deposit('d-open', 'client-a', 5000)}
    ${deposit('d-applied', 'client-a', 4000)}
    ${deposit('d-void', 'client-a', 1200)}
    ${deposit('d-refunded', 'client-a', 800)}
    ${deposit('d-other', 'client-b', 900)}
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","paidCents","depositCents","updatedAt") VALUES ('inv-a','co-a',1,'client-a','Fixture invoice','DRAFT',3000,0,3000,3000,3000,CURRENT_TIMESTAMP);
    INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-a','co-a','client-a','d-applied','inv-a',3000,'app-key-a-0000');
    UPDATE "Deposit" SET "voidedAt"=CURRENT_TIMESTAMP, "voidReason"='DUPLICATE' WHERE id='d-void';
    UPDATE "Deposit" SET "voidedAt"=CURRENT_TIMESTAMP, "voidReason"='REFUNDED' WHERE id='d-refunded';
    COMMIT;`);
  const refund = (id, depositId, amount, extra = {}) => {
    const v = { companyId: 'co-a', method: 'CASH', reference: null, note: null, key: `rk-${id}-0000`, ...extra };
    return `INSERT INTO "DepositRefund" ("id","companyId","depositId","amountCents","method","reference","note","refundedAt","idempotencyKey","createdById") VALUES (${quote(id)},${quote(v.companyId)},${quote(depositId)},${amount},${quote(v.method)},${v.reference === null ? 'NULL' : quote(v.reference)},${v.note === null ? 'NULL' : quote(v.note)},CURRENT_TIMESTAMP,${quote(v.key)},'someone');`;
  };
  sql(
    `BEGIN; ${refund('r-open-1', 'd-open', 2000, { reference: 'Cash returned' })} ${refund('r-open-2', 'd-open', 3000, { method: 'BANK_TRANSFER', note: 'Rest of the credit' })} ${refund('r-applied', 'd-applied', 1000)} COMMIT;`,
  );
  evidence.checks.push(
    'All the credit of an open deposit is refunded in two parts, and the unapplied rest of a partly applied deposit in one',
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
  reject('a refund beyond the credit left', refund('x1', 'd-open', 1), 'Deposit_balance_check');
  reject('a refund of applied credit', refund('x2', 'd-applied', 1), 'Deposit_balance_check');
  reject(
    'an application of refunded credit',
    `UPDATE "Invoice" SET "totalCents"=3001, "subtotalCents"=3001 WHERE id='inv-a'; INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-x','co-a','client-a','d-open','inv-a',1,'app-key-x-0000'); UPDATE "Invoice" SET "paidCents"=3001, "depositCents"=3001 WHERE id='inv-a';`,
    'Deposit_balance_check',
  );
  reject(
    'voiding a deposit with refunds',
    `UPDATE "Deposit" SET "voidedAt"=CURRENT_TIMESTAMP, "voidReason"='REFUNDED' WHERE id='d-open';`,
    'Deposit_balance_check',
  );
  reject('a refund of a voided deposit', refund('x3', 'd-void', 100), 'DepositRefund_deposit_check');
  reject('a refund of a deposit voided as refunded', refund('x4', 'd-refunded', 100), 'DepositRefund_deposit_check');
  reject('a refund under another company', refund('x5', 'd-other', 100), 'DepositRefund_deposit_scope_fkey');
  reject('no amount', refund('x6', 'd-applied', 0), 'DepositRefund_record_check');
  reject('an unknown method', refund('x7', 'd-applied', 1, { method: 'CRYPTO' }), 'DepositRefund_record_check');
  reject('an empty reference', refund('x8', 'd-applied', 1, { reference: '' }), 'DepositRefund_record_check');
  reject(
    'a note over 1000 characters',
    refund('x9', 'd-applied', 1, { note: 'n'.repeat(1001) }),
    'DepositRefund_record_check',
  );
  reject(
    'a repeated key',
    refund('x10', 'd-applied', 1, { key: 'rk-r-open-1-0000' }),
    'DepositRefund_companyId_idempotencyKey_key',
  );
  reject(
    'a changed refund',
    `UPDATE "DepositRefund" SET "amountCents"=1 WHERE id='r-open-1';`,
    'DepositRefund_append_only',
  );
  reject('a deleted refund', `DELETE FROM "DepositRefund" WHERE id='r-open-1';`, 'DepositRefund_append_only');
  reject('a deleted deposit with refunds', `DELETE FROM "Deposit" WHERE id='d-open';`, 'Deposit_append_only');
  // Releasing the application gives the rest of that deposit back, which can then be refunded.
  sql(
    `BEGIN; UPDATE "DepositApplication" SET "releasedAt"=CURRENT_TIMESTAMP, "releaseReason"='REMOVED' WHERE id='app-a'; UPDATE "Invoice" SET "paidCents"=0, "depositCents"=0 WHERE id='inv-a'; ${refund('r-applied-2', 'd-applied', 3000)} COMMIT;`,
  );
  evidence.checks.push('Once its application is released, the rest of a deposit is refunded');
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(d.id, d."amountCents", coalesce((SELECT sum("amountCents") FROM "DepositRefund" r WHERE r."depositId" = d.id), 0)) ORDER BY d.id) FROM "Deposit" d WHERE d."companyId"='co-a';`,
    ),
    [
      ['d-applied', 4000, 4000],
      ['d-open', 5000, 5000],
      ['d-refunded', 800, 0],
      ['d-void', 1200, 0],
    ],
    'refused refunds leave the totals unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: refunds beyond the credit left or of applied credit, applying refunded credit, voiding a refunded deposit, refunds of voided deposits or another company's, bad amounts, methods, references, notes and keys, and changing or deleting refunds or their deposit`,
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
  const output = resolve(root, 'test-results/evidence/deposit-refunds-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Deposit refunds rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
