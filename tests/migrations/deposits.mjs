// node --env-file=.env tests/migrations/deposits.mjs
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
const database = `fieldwork_migration_deposits_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_deposits_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/deposits.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Deposit fixture A','Asia/Kolkata'),('co-b','Deposit fixture B','America/New_York');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123'),('client-a2','co-a','Client A2','2026-10-15T06:59:59.123'),('client-b','co-b','Client B','2026-10-15T05:59:59.789');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","sentAt","approvedAt","updatedAt") VALUES
      ('q-draft','co-a',1,'client-a','Draft','DRAFT',8000,0,8000,null,null,'2026-10-15T07:00:00.000'),
      ('q-approved','co-a',2,'client-a','Approved','DRAFT',20000,0,20000,'2026-10-15T07:00:00.000','2026-10-15T08:00:00.000','2026-10-15T08:00:00.000'),
      ('q-other','co-a',3,'client-a2','Other client','DRAFT',5000,0,5000,'2026-10-15T07:00:00.000','2026-10-15T08:00:00.000','2026-10-15T08:00:00.000');
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","totalCents",position) VALUES
      ('l-draft','q-draft','Draft item',1,8000,8000,0),('l-approved','q-approved','Approved item',1,20000,20000,0),('l-other','q-other','Other item',1,5000,5000,0);
    UPDATE "Quote" SET status='APPROVED' WHERE id IN ('q-approved','q-other');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","issuedAt","voidedAt","voidReason","updatedAt") VALUES
      ('inv-draft','co-a',1,'client-a','Draft','DRAFT',15000,0,0,0,15000,0,null,null,null,'2026-10-15T07:30:00.000'),
      ('inv-partial','co-a',2,'client-a','Partly paid','PARTIALLY_PAID',10000,0,0,0,10000,2500,'2026-10-14T07:30:00.000',null,null,'2026-10-15T07:30:00.000'),
      ('inv-paid','co-a',3,'client-a','Paid','PAID',3000,0,0,0,3000,3000,'2026-10-14T07:30:00.000',null,null,'2026-10-15T07:30:00.000'),
      ('inv-void','co-a',4,'client-a','Voided','VOID',4000,0,0,0,4000,0,'2026-10-14T07:30:00.000','2026-10-15T07:30:00.000','DUPLICATE','2026-10-15T07:30:00.000'),
      ('inv-a2','co-a',5,'client-a2','Other client','DRAFT',6000,0,0,0,6000,0,null,null,null,'2026-10-15T07:30:00.000'),
      ('inv-b','co-b',1,'client-b','Foreign','ISSUED',700,0,0,0,700,0,'2026-10-14T07:30:00.000',null,null,'2026-10-15T07:30:00.000');
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey","createdAt") VALUES
      ('pay-partial','co-a','inv-partial',2500,'CASH','historical-partial','2026-10-14T08:00:00.000'),
      ('pay-paid','co-a','inv-paid',3000,'CHECK','historical-paid','2026-10-14T08:00:00.000');
    COMMIT;
  `);
  const rows = (table) => data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM ${identifier(table)} t;`);
  assert.ok(
    rows('Quote').every((row) => row.depositKind === 'NONE' && row.depositValue === 0 && row.depositCents === 0),
    'A quote requires no deposit by default',
  );
  assert.ok(
    rows('Invoice').every((row) => row.depositCents === 0),
    'An invoice starts without applied deposits',
  );
  evidence.checks.push('A quote starts without a required deposit and an invoice without applied deposits');
  // A 25% requirement on the approved 200.00 quote, a quote deposit and a client deposit, then application and void.
  sql(`UPDATE "Quote" SET "depositKind"='PERCENT',"depositValue"=2500,"depositCents"=5000 WHERE id='q-approved';`);
  sql(`INSERT INTO "Deposit" (id,"companyId","clientId","quoteId","amountCents",method,reference,"receivedAt","idempotencyKey") VALUES
    ('dep-quote','co-a','client-a','q-approved',5000,'BANK_TRANSFER','Transfer 41','2026-10-16T04:00:00.000','deposit-quote-1'),
    ('dep-client','co-a','client-a',null,3000,'CASH',null,'2026-10-16T04:10:00.000','deposit-client-1'),
    ('dep-spare','co-a','client-a',null,1000,'OTHER',null,'2026-10-16T04:20:00.000','deposit-spare-1');`);
  sql(`BEGIN;
    INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-1','co-a','client-a','dep-quote','inv-draft',5000,'auto:inv-draft:dep-quote');
    UPDATE "Invoice" SET "paidCents"=5000,"depositCents"=5000 WHERE id='inv-draft';
    COMMIT;`);
  sql(`BEGIN;
    INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-2','co-a','client-a','dep-client','inv-partial',2000,'apply-partial-1');
    UPDATE "Invoice" SET "paidCents"=4500,"depositCents"=2000 WHERE id='inv-partial';
    COMMIT;`);
  sql(`BEGIN;
    UPDATE "DepositApplication" SET "releasedAt"='2026-10-16T05:00:00.000',"releaseReason"='INVOICE_VOIDED' WHERE id='app-1';
    UPDATE "Invoice" SET "paidCents"=0,"depositCents"=0 WHERE id='inv-draft';
    UPDATE "Invoice" SET status='VOID',"voidedAt"='2026-10-16T05:00:00.000',"voidReason"='CREATED_IN_ERROR' WHERE id='inv-draft';
    COMMIT;`);
  sql(`BEGIN;
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('inv-redo','co-a',6,'client-a','Re-invoiced','DRAFT',15000,0,15000,now());
    INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-3','co-a','client-a','dep-quote','inv-redo',5000,'auto:inv-redo:dep-quote');
    UPDATE "Invoice" SET "paidCents"=5000,"depositCents"=5000 WHERE id='inv-redo';
    COMMIT;`);
  sql(
    `UPDATE "Deposit" SET "voidedAt"='2026-10-16T06:00:00.000',"voidReason"='RECORDED_IN_ERROR' WHERE id='dep-spare';`,
  );
  sql(
    `BEGIN; INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey") VALUES ('pay-new','co-a','inv-partial',500,'CASH','new-partial-1'); UPDATE "Invoice" SET "paidCents"=5000 WHERE id='inv-partial'; COMMIT;`,
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('redo',(SELECT "paidCents" FROM "Invoice" WHERE id='inv-redo'),'partial',(SELECT "paidCents" FROM "Invoice" WHERE id='inv-partial'),'released',(SELECT count(*) FROM "DepositApplication" WHERE "releasedAt" IS NOT NULL));`,
    ),
    { redo: 5000, partial: 5000, released: 1 },
  );
  evidence.checks.push(
    'A 25% requirement, a quote deposit and client deposits are recorded; a quote deposit applied to a draft is released when that draft is voided and re-applied to the replacement invoice; a client deposit and a later payment share one invoice; an unapplied deposit is voided',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a fixed deposit is capped at the quote total',
    `UPDATE "Quote" SET "depositKind"='FIXED',"depositValue"=30000,"depositCents"=30000 WHERE id='q-approved';`,
    'Quote_deposit_check',
  );
  reject(
    'a percentage deposit is at most 100%',
    `UPDATE "Quote" SET "depositKind"='PERCENT',"depositValue"=10001,"depositCents"=20002 WHERE id='q-approved';`,
    'Quote_deposit_check',
  );
  reject(
    'quote deposits need an approved or converted quote',
    `INSERT INTO "Deposit" (id,"companyId","clientId","quoteId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-x1','co-a','client-a','q-draft',100,'CASH',now(),'deposit-x1-key');`,
    'Deposit_quote_check',
  );
  reject(
    'quote deposits never exceed the quote total',
    `INSERT INTO "Deposit" (id,"companyId","clientId","quoteId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-x2','co-a','client-a','q-approved',15001,'CASH',now(),'deposit-x2-key');`,
    'Deposit_balance_check',
  );
  reject(
    'deposit methods use the payment vocabulary',
    `INSERT INTO "Deposit" (id,"companyId","clientId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-x3','co-a','client-a',100,'CRYPTO',now(),'deposit-x3-key');`,
    'Deposit_record_check',
  );
  reject(
    'deposits stay inside their company',
    `INSERT INTO "Deposit" (id,"companyId","clientId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-x4','co-a','client-b',100,'CASH',now(),'deposit-x4-key');`,
    'Deposit_client_scope_fkey',
  );
  reject(
    'a quote deposit belongs to the quote client',
    `INSERT INTO "Deposit" (id,"companyId","clientId","quoteId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-x5','co-a','client-a','q-other',100,'CASH',now(),'deposit-x5-key');`,
    'Deposit_quote_scope_fkey',
  );
  reject('deposits are never deleted', `DELETE FROM "Deposit" WHERE id='dep-client';`, 'Deposit_append_only');
  reject(
    'a recorded deposit is not edited',
    `UPDATE "Deposit" SET "amountCents"=9999 WHERE id='dep-client';`,
    'Deposit_append_only',
  );
  reject(
    'an applied deposit cannot be voided',
    `UPDATE "Deposit" SET "voidedAt"=now(),"voidReason"='DUPLICATE' WHERE id='dep-client';`,
    'Deposit_balance_check',
  );
  reject(
    'a deposit applies only to its own client',
    `BEGIN; INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-x1','co-a','client-a','dep-client','inv-a2',100,'apply-x1-key'); UPDATE "Invoice" SET "paidCents"=100,"depositCents"=100 WHERE id='inv-a2'; COMMIT;`,
    'DepositApplication_invoice_scope_fkey',
  );
  reject(
    'a deposit is never over-applied',
    `BEGIN; INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-x2','co-a','client-a','dep-client','inv-redo',1001,'apply-x2-key'); UPDATE "Invoice" SET "paidCents"=6001,"depositCents"=6001 WHERE id='inv-redo'; COMMIT;`,
    'Deposit_balance_check',
  );
  reject(
    'an application updates the invoice paid amount',
    `INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-x3','co-a','client-a','dep-client','inv-redo',500,'apply-x3-key');`,
    'Invoice_paid_check',
  );
  reject(
    'a payment updates the invoice paid amount',
    `INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey") VALUES ('pay-x1','co-a','inv-partial',100,'CASH','pay-x1-key');`,
    'Invoice_paid_check',
  );
  reject(
    'deposits apply only to open invoices',
    `BEGIN; INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-x4','co-a','client-a','dep-client','inv-paid',100,'apply-x4-key'); COMMIT;`,
    'DepositApplication_invoice_check',
  );
  reject(
    'a voided deposit cannot be applied',
    `INSERT INTO "DepositApplication" (id,"companyId","clientId","depositId","invoiceId","amountCents","idempotencyKey") VALUES ('app-x5','co-a','client-a','dep-spare','inv-redo',100,'apply-x5-key');`,
    'DepositApplication_invoice_check',
  );
  reject(
    'applications are never deleted',
    `DELETE FROM "DepositApplication" WHERE id='app-2';`,
    'DepositApplication_append_only',
  );
  reject(
    'a released application stays released',
    `UPDATE "DepositApplication" SET "releasedAt"=null,"releaseReason"=null WHERE id='app-1';`,
    'DepositApplication_append_only',
  );
  reject(
    'applied deposits are part of the paid amount',
    `UPDATE "Invoice" SET "depositCents"=6000 WHERE id='inv-redo';`,
    'Invoice_deposit_check',
  );
  assert.equal(sql(`SELECT "paidCents" FROM "Invoice" WHERE id='inv-redo';`), '5000');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid requirement, deposit, application and paid-amount mutations rejected by named constraints or triggers; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/deposits-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Deposit rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else
  console.log('PASS: deposit, application and paid-amount invariants enforced; disposable database cleanup verified.');
