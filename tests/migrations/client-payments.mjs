// node --env-file=.env tests/migrations/client-payments.mjs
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
const database = `fieldwork_migration_clientpay_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_clientpay_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-payments.mjs',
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
  // These rows start in a later state, which the triggers refuse; they rest during this one statement.
  sql(`SET session_replication_role = replica;
    BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Client payment fixture A','Asia/Kolkata'),('co-b','Client payment fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role,active,"hourlyCostCents","createdAt") VALUES ('user-a','co-a','user-a@example.invalid','Office A','scrypt:fixture','OFFICE',true,0,'2026-10-01T04:30:00.123'),('user-b','co-b','user-b@example.invalid','Office B','scrypt:fixture','OFFICE',true,0,'2026-10-01T04:30:00.456');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123'),('client-a2','co-a','Client A2','2026-10-15T06:59:59.456'),('client-b','co-b','Client B','2026-10-15T05:59:59.789');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","issuedAt","updatedAt") VALUES
      ('inv-1','co-a',1,'client-a','First','ISSUED',10000,0,0,0,10000,0,'2026-10-02T07:30:00.000','2026-10-02T07:30:00.000'),
      ('inv-2','co-a',2,'client-a','Second','PARTIALLY_PAID',8000,0,0,0,8000,3000,'2026-10-02T07:30:00.000','2026-10-02T07:30:00.000'),
      ('inv-3','co-a',3,'client-a','Paid','PAID',500,0,0,0,500,500,'2026-10-02T07:30:00.000','2026-10-02T07:30:00.000'),
      ('inv-other','co-a',4,'client-a2','Other client','ISSUED',700,0,0,0,700,0,'2026-10-02T07:30:00.000','2026-10-02T07:30:00.000'),
      ('inv-b','co-b',1,'client-b','Foreign','ISSUED',900,0,0,0,900,0,'2026-10-02T07:30:00.000','2026-10-02T07:30:00.000');
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,reference,"idempotencyKey","createdAt") VALUES
      ('pay-2','co-a','inv-2',3000,'CASH',null,'historical-pay-2','2026-10-03T07:30:00.000'),
      ('pay-3','co-a','inv-3',500,'CHECK','1042','historical-pay-3','2026-10-03T07:30:00.789');
    COMMIT;`);
  sql(`BEGIN;
    INSERT INTO "ClientPayment" (id,"companyId","clientId","amountCents",method,reference,"idempotencyKey","recordedById") VALUES ('cp-1','co-a','client-a',12000,'CHECK','2001','bulk-key-0001','user-a');
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,reference,"idempotencyKey","clientPaymentId") VALUES ('alloc-1','co-a','inv-1',7000,'CHECK','2001','client-payment:cp-1:inv-1','cp-1'),('alloc-2','co-a','inv-2',5000,'CHECK','2001','client-payment:cp-1:inv-2','cp-1');
    UPDATE "Invoice" SET "paidCents"=7000, status='PARTIALLY_PAID' WHERE id='inv-1';
    UPDATE "Invoice" SET "paidCents"=8000, status='PAID' WHERE id='inv-2';
    COMMIT;`);
  evidence.checks.push(
    'A 12000-cent cheque split 7000/5000 across two invoices of the same client commits with matching invoice balances',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  const header = (id, extra = {}) => {
    const v = {
      amount: 600,
      method: 'CASH',
      reference: null,
      key: `bulk-${id}-key`,
      client: 'client-a',
      company: 'co-a',
      ...extra,
    };
    return `INSERT INTO "ClientPayment" (id,"companyId","clientId","amountCents",method,reference,"idempotencyKey") VALUES ('${id}','${v.company}','${v.client}',${v.amount},'${v.method}',${v.reference === null ? 'null' : `'${v.reference}'`},'${v.key}');`;
  };
  const allocation = (id, cp, invoice, amount, method = 'CASH', company = 'co-a') =>
    `INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey","clientPaymentId") VALUES ('${id}','${company}','${invoice}',${amount},'${method}','client-payment:${cp}:${id}','${cp}');`;
  reject(
    'allocations sum to the payment',
    `BEGIN; ${header('cp-x1')} ${allocation('a-x1', 'cp-x1', 'inv-1', 500)} UPDATE "Invoice" SET "paidCents"=7500 WHERE id='inv-1'; COMMIT;`,
    'ClientPayment_allocation_check',
  );
  reject(
    'a payment has at least one allocation',
    `BEGIN; ${header('cp-x2')} COMMIT;`,
    'ClientPayment_allocation_check',
  );
  reject(
    "allocations pay the same client's invoices",
    `BEGIN; ${header('cp-x3', { amount: 700 })} ${allocation('a-x3', 'cp-x3', 'inv-other', 700)} UPDATE "Invoice" SET "paidCents"=700, status='PAID' WHERE id='inv-other'; COMMIT;`,
    'ClientPayment_allocation_check',
  );
  reject(
    "allocations use the payment's method",
    `BEGIN; ${header('cp-x4', { amount: 500 })} ${allocation('a-x4', 'cp-x4', 'inv-1', 500, 'CARD')} UPDATE "Invoice" SET "paidCents"=7500 WHERE id='inv-1'; COMMIT;`,
    'ClientPayment_allocation_check',
  );
  reject(
    'one allocation per invoice',
    `BEGIN; ${header('cp-x5', { amount: 600 })} ${allocation('a-x5a', 'cp-x5', 'inv-1', 300)} ${allocation('a-x5b', 'cp-x5', 'inv-1', 300)} COMMIT;`,
    'Payment_client_payment_invoice_key',
  );
  reject('the method vocabulary is fixed', header('cp-x6', { method: 'BITCOIN' }), 'ClientPayment_record_check');
  reject('amounts are positive', header('cp-x7', { amount: 0 }), 'ClientPayment_record_check');
  reject(
    'the client belongs to the company',
    header('cp-x8', { client: 'client-b' }),
    'ClientPayment_client_scope_fkey',
  );
  reject(
    'allocations stay in the company',
    `BEGIN; ${header('cp-x9', { amount: 900 })} ${allocation('a-x9', 'cp-x9', 'inv-b', 900, 'CASH', 'co-b')} COMMIT;`,
    'Payment_client_payment_scope_fkey',
  );
  reject(
    'the payment key is used once',
    header('cp-x10', { key: 'bulk-key-0001' }),
    'ClientPayment_companyId_idempotencyKey_key',
  );
  reject(
    'a recorded payment is not edited',
    `UPDATE "ClientPayment" SET "amountCents"=12001 WHERE id='cp-1';`,
    'ClientPayment_append_only',
  );
  reject(
    'a recorded payment is not deleted',
    `DELETE FROM "ClientPayment" WHERE id='cp-1';`,
    'ClientPayment_append_only',
  );
  reject('an allocation is not deleted', `DELETE FROM "Payment" WHERE id='alloc-1';`, 'ClientPayment_append_only');
  reject(
    'an allocation is not edited',
    `UPDATE "Payment" SET "amountCents"=6999 WHERE id='alloc-1';`,
    'ClientPayment_append_only',
  );
  reject(
    'an allocation is not moved off its payment',
    `UPDATE "Payment" SET "clientPaymentId"=null WHERE id='alloc-2';`,
    'ClientPayment_append_only',
  );
  reject(
    'a standalone payment is not attached later',
    `UPDATE "Payment" SET "clientPaymentId"='cp-1' WHERE id='pay-2';`,
    'ClientPayment_append_only',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('allocated', (SELECT sum("amountCents") FROM "Payment" WHERE "clientPaymentId"='cp-1'), 'inv1', (SELECT "paidCents" FROM "Invoice" WHERE id='inv-1'), 'payments', (SELECT count(*) FROM "Payment"), 'headers', (SELECT count(*) FROM "ClientPayment"));`,
    ),
    { allocated: 12000, inv1: 7000, payments: 4, headers: 1 },
    'Rejected statements leave rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid allocations and mutations rejected by named constraints or triggers; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/client-payments-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client payment rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
