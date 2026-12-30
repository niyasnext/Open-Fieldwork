// node --env-file=.env tests/migrations/payment-refunds.mjs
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
const database = `fieldwork_migration_refunds_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_refunds_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/payment-refunds.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const invoice = (id, number, total) =>
  `('${id}','co-a',${number},'client-a','Invoice ${number}',${total},0,${total},now())`;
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Refund fixture A','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',now());
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ${invoice('inv-paid', 1, 10000)}, ${invoice('inv-part', 2, 8000)}, ${invoice('inv-bad', 3, 6000)};
    UPDATE "Invoice" SET status='ISSUED', "issuedAt"=now() WHERE id IN ('inv-paid','inv-part','inv-bad');
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey") VALUES
      ('pay-paid','co-a','inv-paid',10000,'CASH','fixture-pay-paid'),
      ('pay-part-1','co-a','inv-part',3000,'CHECK','fixture-pay-part-1'),
      ('pay-part-2','co-a','inv-part',2000,'CASH','fixture-pay-part-2'),
      ('pay-bad','co-a','inv-bad',1000,'CASH','fixture-pay-bad');
    UPDATE "Invoice" SET "paidCents"=10000, status='PAID' WHERE id='inv-paid';
    UPDATE "Invoice" SET "paidCents"=5000, status='PARTIALLY_PAID' WHERE id='inv-part';
    UPDATE "Invoice" SET "paidCents"=1000, status='PARTIALLY_PAID' WHERE id='inv-bad';
    UPDATE "Invoice" SET status='BAD_DEBT', "badDebtAt"=now(), "badDebtCents"=5000 WHERE id='inv-bad';
    INSERT INTO "Deposit" (id,"companyId","clientId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-open','co-a','client-a',1500,'CASH',now(),'fixture-dep-open'), ('dep-void','co-a','client-a',700,'CASH',now(),'fixture-dep-void'), ('dep-keep','co-a','client-a',400,'CHECK',now(),'fixture-dep-keep');
    UPDATE "Deposit" SET "voidedAt"=now(), "voidReason"='DUPLICATE' WHERE id='dep-void';
    COMMIT;`);
  sql(`BEGIN;
    INSERT INTO "PaymentRefund" (id,"companyId","paymentId","invoiceId","amountCents",method,"refundedAt","idempotencyKey","createdById") VALUES ('ref-1','co-a','pay-paid','inv-paid',2500,'CASH',now(),'fixture-ref-1','user-a');
    UPDATE "Invoice" SET "paidCents"=7500, status='PARTIALLY_PAID' WHERE id='inv-paid';
    COMMIT;
    BEGIN;
    INSERT INTO "PaymentRefund" (id,"companyId","paymentId","invoiceId","amountCents",method,reference,note,"refundedAt","idempotencyKey","createdById") VALUES ('ref-2','co-a','pay-paid','inv-paid',7500,'BANK_TRANSFER','TRX-1','Job cancelled',now(),'fixture-ref-2','user-a');
    UPDATE "Invoice" SET "paidCents"=0, status='ISSUED' WHERE id='inv-paid';
    COMMIT;
    UPDATE "Deposit" SET "voidedAt"=now(), "voidReason"='REFUNDED' WHERE id='dep-open';`);
  const state = () =>
    data(
      `SELECT jsonb_build_object('invoices', (SELECT jsonb_object_agg(id, jsonb_build_array(status, "paidCents")) FROM "Invoice"), 'refunds', (SELECT jsonb_agg(jsonb_build_array(id, "amountCents") ORDER BY id) FROM "PaymentRefund"), 'deposits', (SELECT jsonb_object_agg(id, "voidReason") FROM "Deposit"));`,
    );
  const allowed = {
    invoices: { 'inv-paid': ['ISSUED', 0], 'inv-part': ['PARTIALLY_PAID', 5000], 'inv-bad': ['BAD_DEBT', 1000] },
    refunds: [
      ['ref-1', 2500],
      ['ref-2', 7500],
    ],
    deposits: { 'dep-open': 'REFUNDED', 'dep-void': 'DUPLICATE', 'dep-keep': null },
  };
  assert.deepEqual(state(), allowed);
  evidence.checks.push(
    'A partial then a full refund of a payment move its invoice from paid to partly paid to awaiting payment with matching paid amounts; an unapplied deposit is voided as refunded',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  const refundRow = (id, payment, invoiceId, amount, method = 'CASH') =>
    `INSERT INTO "PaymentRefund" (id,"companyId","paymentId","invoiceId","amountCents",method,"refundedAt","idempotencyKey","createdById") VALUES ('${id}','co-a','${payment}','${invoiceId}',${amount},'${method}',now(),'fixture-${id}','user-a');`;
  reject('a refund has a positive amount', refundRow('x1', 'pay-part-1', 'inv-part', 0), 'PaymentRefund_record_check');
  reject(
    'a refund uses a known method',
    refundRow('x2', 'pay-part-1', 'inv-part', 100, 'BITCOIN'),
    'PaymentRefund_record_check',
  );
  reject(
    "a refund belongs to its payment's invoice",
    `BEGIN; ${refundRow('x3', 'pay-part-1', 'inv-paid', 100)} COMMIT;`,
    'PaymentRefund_payment_scope_fkey',
  );
  reject(
    'the paid amount follows refunds',
    `BEGIN; ${refundRow('x4', 'pay-part-1', 'inv-part', 100)} COMMIT;`,
    'Invoice_paid_check',
  );
  reject(
    'refunds never exceed their payment',
    `BEGIN; ${refundRow('x5', 'pay-part-2', 'inv-part', 2500)} UPDATE "Invoice" SET "paidCents"=2500 WHERE id='inv-part'; COMMIT;`,
    'PaymentRefund_total_check',
  );
  reject(
    'a refund is never changed',
    `UPDATE "PaymentRefund" SET "amountCents"=1 WHERE id='ref-1';`,
    'PaymentRefund_append_only',
  );
  reject('a refund is never deleted', `DELETE FROM "PaymentRefund" WHERE id='ref-1';`, 'PaymentRefund_append_only');
  reject(
    'deposit void reasons are known',
    `UPDATE "Deposit" SET "voidedAt"=now(), "voidReason"='LOST' WHERE id='dep-keep';`,
    'Deposit_record_check',
  );
  assert.deepEqual(state(), allowed, 'Rejected statements leave rows unchanged');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid amounts, methods, scopes, unmatched paid amounts, over-refunds, edits, deletions and void reasons rejected by the named checks and triggers; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/payment-refunds-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Payment refund rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
