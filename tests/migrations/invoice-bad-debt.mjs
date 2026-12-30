// node --env-file=.env tests/migrations/invoice-bad-debt.mjs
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
const database = `fieldwork_migration_baddebt_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_baddebt_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/invoice-bad-debt.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Bad debt fixture A','Asia/Kolkata'),('co-b','Bad debt fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,role,"passwordHash") VALUES ('actor-a','co-a','baddebt-migration-a@example.invalid','Actor A','OFFICE','not-an-authentication-fixture');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123'),('client-b','co-b','Client B','2026-10-15T05:59:59.789');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","dueAt","issuedAt","updatedAt") VALUES
      ('inv-draft','co-a',1,'client-a','Draft','DRAFT',1000,0,0,0,1000,0,null,null,'2026-10-15T07:30:00.456'),
      ('inv-issued','co-a',2,'client-a','Issued','ISSUED',20000,500,1000,1950,21450,0,'2026-09-01T00:00:00.000','2026-08-01T07:30:00.789','2026-10-15T07:30:00.456'),
      ('inv-partial','co-a',3,'client-a','Partial','PARTIALLY_PAID',5000,0,0,0,5000,1250,null,'2026-08-02T07:30:00.789','2026-10-15T07:30:00.456'),
      ('inv-paid','co-a',4,'client-a','Paid','PAID',3000,0,0,0,3000,3000,null,'2026-08-03T07:30:00.789','2026-10-15T07:30:00.456'),
      ('inv-void','co-a',5,'client-a','Void','VOID',100,0,0,0,100,0,null,null,'2026-10-15T07:30:00.456'),
      ('inv-b','co-b',1,'client-b','Foreign','ISSUED',700,0,0,0,700,0,null,'2026-08-01T07:30:00.789','2026-10-15T07:30:00.456');
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey","createdAt") VALUES ('pay-partial','co-a','inv-partial',1250,'CASH','historical-payment','2026-08-05T07:30:00.456'),('pay-paid','co-a','inv-paid',3000,'CASH','historical-paid','2026-08-06T07:30:00.456');
    INSERT INTO "OutboxEvent" (id,"companyId",type,payload,status,attempts,"createdAt") VALUES ('evt-a','co-a','invoice.send_requested','{"invoiceId":"inv-issued"}','DELIVERED_LOCAL',1,'2026-10-15T08:00:00.000');
    INSERT INTO "InvoiceDelivery" (id,"companyId","actorId",method,"attachPdf","labelFormat","idempotencyKey",fingerprint,result) VALUES ('del-a','co-a','actor-a','EMAIL',false,null,'migration-baddebt-key','${'a'.repeat(64)}','{"items":[]}');
    INSERT INTO "InvoiceDeliveryItem" (id,"companyId","deliveryId",method,"invoiceId","clientId",position,"statusBefore",outcome,reason,"outboxEventId") VALUES
      ('item-1','co-a','del-a','EMAIL','inv-issued','client-a',0,'ISSUED','QUEUED',null,'evt-a'),('item-2','co-a','del-a','EMAIL','inv-paid','client-a',1,'PAID','SKIPPED','NOT_DELIVERABLE_STATUS',null);
  `);
  assert.equal(sql(`SELECT 'BAD_DEBT' = ANY(enum_range(NULL::"InvoiceStatus")::text[]);`), 't');
  evidence.checks.push('BAD_DEBT is an invoice status');
  sql(`UPDATE "Invoice" SET status='BAD_DEBT', "badDebtAt"='2026-10-16T00:00:00.000', "badDebtCents"=21450, "badDebtReason"='Client unreachable' WHERE id='inv-issued';
    UPDATE "Invoice" SET status='BAD_DEBT', "badDebtAt"='2026-10-16T00:00:00.000', "badDebtCents"=3750 WHERE id='inv-partial';
    INSERT INTO "InvoiceDeliveryItem" (id,"companyId","deliveryId",method,"invoiceId","clientId",position,"statusBefore",outcome,reason,"outboxEventId") VALUES ('item-3','co-a','del-a','EMAIL','inv-partial','client-a',2,'BAD_DEBT','SKIPPED','NOT_DELIVERABLE_STATUS',null);`);
  sql(
    `UPDATE "Invoice" SET status='PARTIALLY_PAID', "badDebtAt"=null, "badDebtCents"=null, "badDebtReason"=null WHERE id='inv-partial'; UPDATE "Invoice" SET status='BAD_DEBT', "badDebtAt"='2026-10-16T01:00:00.000', "badDebtCents"=3750 WHERE id='inv-partial';`,
  );
  evidence.checks.push(
    'Valid full and partial write-offs, a reopen and a second write-off commit; a skipped delivery item may now record a BAD_DEBT invoice',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'bad debt status requires its date and amount',
    `UPDATE "Invoice" SET status='BAD_DEBT' WHERE id='inv-b';`,
    'Invoice_bad_debt_check',
  );
  reject(
    'other statuses carry no write-off',
    `UPDATE "Invoice" SET "badDebtAt"=now(), "badDebtCents"=1000 WHERE id='inv-draft';`,
    'Invoice_bad_debt_check',
  );
  reject(
    'write-off equals the remaining balance',
    `UPDATE "Invoice" SET "badDebtCents"=5000 WHERE id='inv-partial';`,
    'Invoice_bad_debt_check',
  );
  reject(
    'a settled invoice has no balance to write off',
    `UPDATE "Invoice" SET status='BAD_DEBT', "badDebtAt"=now(), "badDebtCents"=0 WHERE id='inv-paid';`,
    'Invoice_status_transition_check',
  );
  reject(
    'date and amount are recorded together',
    `UPDATE "Invoice" SET "badDebtCents"=null WHERE id='inv-issued';`,
    'Invoice_bad_debt_check',
  );
  reject(
    'a reason belongs to a write-off',
    `UPDATE "Invoice" SET "badDebtReason"='Not bad debt' WHERE id='inv-draft';`,
    'Invoice_bad_debt_check',
  );
  reject(
    'reason length is bounded',
    `UPDATE "Invoice" SET "badDebtReason"=repeat('x',501) WHERE id='inv-issued';`,
    'Invoice_bad_debt_check',
  );
  reject(
    'reopening clears the write-off with the status',
    `UPDATE "Invoice" SET status='ISSUED' WHERE id='inv-issued';`,
    'Invoice_bad_debt_check',
  );
  reject(
    'a payment cannot change a written-off balance silently',
    `UPDATE "Invoice" SET "paidCents"=2000 WHERE id='inv-partial';`,
    'Invoice_bad_debt_check',
  );
  reject(
    'bad-debt invoices are never re-sent in the ledger',
    `INSERT INTO "InvoiceDeliveryItem" (id,"companyId","deliveryId",method,"invoiceId","clientId",position,"statusBefore",outcome,reason,"outboxEventId") VALUES ('item-x1','co-a','del-a','EMAIL','inv-issued','client-a',3,'BAD_DEBT','QUEUED',null,'evt-a');`,
    'InvoiceDeliveryItem_outcome_check',
  );
  reject(
    'ledger status vocabulary is still enforced',
    `INSERT INTO "InvoiceDeliveryItem" (id,"companyId","deliveryId",method,"invoiceId","clientId",position,"statusBefore",outcome,reason,"outboxEventId") VALUES ('item-x2','co-a','del-a','EMAIL','inv-void','client-a',3,'ARCHIVED','SKIPPED','NOT_DELIVERABLE_STATUS',null);`,
    'InvoiceDeliveryItem_outcome_check',
  );
  reject(
    'delivery items stay append-only',
    `UPDATE "InvoiceDeliveryItem" SET reason='CHANGED' WHERE id='item-2';`,
    'InvoiceDeliveryItem_append_only',
  );
  assert.equal(sql(`SELECT status||':'||"badDebtCents" FROM "Invoice" WHERE id='inv-partial';`), 'BAD_DEBT:3750');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid bad-debt and ledger mutations rejected by named constraints or the append-only trigger; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/invoice-bad-debt-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Bad debt rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log('PASS: bad-debt invariants enforced; disposable database cleanup verified.');
