// node --env-file=.env tests/migrations/invoice-void.mjs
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
const database = `fieldwork_migration_void_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_void_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/invoice-void.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Void fixture A','Asia/Kolkata'),('co-b','Void fixture B','America/New_York');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123'),('client-b','co-b','Client B','2026-10-15T05:59:59.789');
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"recurringRule","billingBasis","subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('job-one','co-a',1,'client-a','One-off','ACTIVE',null,'MANUAL',10000,0,10000,'2026-10-15T07:00:00.000'),
      ('job-per','co-a',2,'client-a','Per visit','ACTIVE','{"frequency":"WEEKLY"}','PER_VISIT',5000,0,5000,'2026-10-15T07:00:00.000'),
      ('job-b','co-b',1,'client-b','Foreign','ACTIVE',null,'MANUAL',700,0,700,'2026-10-15T07:00:00.000');
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",status,"completedAt","pricingCapturedAt","updatedAt") VALUES
      ('visit-per','co-a','job-per','2026-10-01T04:30:00.000','2026-10-01T05:30:00.000','COMPLETED','2026-10-01T05:30:00.000','2026-10-01T04:00:00.000','2026-10-01T05:30:00.000');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId","jobId",title,status,"billingBasis","billingKey","billingFingerprint","subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","issuedAt","updatedAt") VALUES
      ('inv-one','co-a',1,'client-a','job-one','One-off invoice','ISSUED',null,'single:job-one',null,10000,0,0,0,10000,0,'2026-10-02T07:30:00.000','2026-10-02T07:30:00.000'),
      ('inv-per','co-a',2,'client-a','job-per','Per-visit invoice','DRAFT','PER_VISIT','cycle:per-1','fingerprint-per',5000,0,0,0,5000,0,null,'2026-10-02T07:30:00.000'),
      ('inv-legacy-void','co-a',3,'client-a',null,'Legacy void','VOID',null,null,null,100,0,0,0,100,0,null,'2026-10-02T07:30:00.000'),
      ('inv-paid','co-a',4,'client-a',null,'Paid','PAID',null,null,null,300,0,0,0,300,300,'2026-10-02T07:30:00.000','2026-10-02T07:30:00.000'),
      ('inv-b','co-b',1,'client-b','job-b','Foreign','ISSUED',null,'single:job-b',null,700,0,0,0,700,0,'2026-10-02T07:30:00.000','2026-10-02T07:30:00.000');
    INSERT INTO "InvoiceJob" (id,"companyId","clientId","invoiceId","jobId","jobNumber","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents") VALUES
      ('member-one','co-a','client-a','inv-one','job-one',1,'CREATION',10000,0,0,10000),
      ('member-per','co-a','client-a','inv-per','job-per',2,'CREATION',5000,0,0,5000),
      ('member-b','co-b','client-b','inv-b','job-b',1,'CREATION',700,0,0,700);
    INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","taxBps","subtotalCents","discountCents","taxCents","totalCents") VALUES
      ('charge-one','co-a','inv-one','job-one','member-one','WHOLE_JOB','single:job-one',0,10000,0,0,10000),
      ('charge-per','co-a','inv-per','job-per','member-per','PER_VISIT',null,0,5000,0,0,5000),
      ('charge-b','co-b','inv-b','job-b','member-b','WHOLE_JOB','single:job-b',0,700,0,0,700);
    INSERT INTO "InvoiceVisit" ("companyId","visitId","invoiceId","serviceDate","jobId","chargeId","createdAt") VALUES ('co-a','visit-per','inv-per','2026-10-01T04:30:00.000','job-per','charge-per','2026-10-02T07:30:00.000');
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey","createdAt") VALUES ('pay-paid','co-a','inv-paid',300,'CASH','historical-paid','2026-10-03T07:30:00.000');
  `);
  sql(`BEGIN;
    UPDATE "Invoice" SET status='VOID', "voidedAt"='2026-10-16T00:00:00.000', "voidReason"='DUPLICATE', "billingKey"='void:inv-one' WHERE id='inv-one';
    UPDATE "InvoiceCharge" SET "releasedAt"='2026-10-16T00:00:00.000' WHERE "invoiceId"='inv-one';
    UPDATE "Invoice" SET status='VOID', "voidedAt"='2026-10-16T00:00:00.000', "voidReason"='CREATED_IN_ERROR' WHERE id='inv-per';
    UPDATE "InvoiceCharge" SET "releasedAt"='2026-10-16T00:00:00.000' WHERE "invoiceId"='inv-per';
    INSERT INTO "InvoiceVisitRelease" (id,"companyId","invoiceId","visitId","jobId","chargeId","serviceDate","reservedAt") SELECT 'release-per',"companyId","invoiceId","visitId","jobId","chargeId","serviceDate","createdAt" FROM "InvoiceVisit" WHERE "invoiceId"='inv-per';
    DELETE FROM "InvoiceVisit" WHERE "invoiceId"='inv-per';
    COMMIT;`);
  sql(`BEGIN;
    INSERT INTO "Invoice" (id,"companyId",number,"clientId","jobId",title,status,"billingKey","subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","updatedAt") VALUES ('inv-rebill','co-a',5,'client-a','job-one','Re-billed one-off','DRAFT','single:job-one',10000,0,0,0,10000,0,'2026-10-16T01:00:00.000');
    INSERT INTO "InvoiceJob" (id,"companyId","clientId","invoiceId","jobId","jobNumber","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents") VALUES ('member-rebill','co-a','client-a','inv-rebill','job-one',1,'CREATION',10000,0,0,10000);
    INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","taxBps","subtotalCents","discountCents","taxCents","totalCents") VALUES ('charge-rebill','co-a','inv-rebill','job-one','member-rebill','WHOLE_JOB','single:job-one',0,10000,0,0,10000);
    INSERT INTO "InvoiceVisit" ("companyId","visitId","invoiceId","serviceDate","jobId","chargeId") VALUES ('co-a','visit-per','inv-rebill','2026-10-01T04:30:00.000',null,null);
    COMMIT;`);
  evidence.checks.push(
    'A void records its reason, renames the one-off billing key, releases claims and moves the visit reservation into history; the same job and visit are then re-billed under the original claim key',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'one active whole-job claim per job',
    `INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","taxBps","subtotalCents","discountCents","taxCents","totalCents") VALUES ('charge-dup','co-a','inv-rebill','job-one','member-rebill','WHOLE_JOB','single:job-one',0,0,0,0,0);`,
    'InvoiceCharge_active_claim_key',
  );
  reject(
    'only voided invoices release claims',
    `UPDATE "InvoiceCharge" SET "releasedAt"=now() WHERE id='charge-rebill';`,
    'InvoiceCharge_release_check',
  );
  reject(
    'a released claim stays released',
    `UPDATE "InvoiceCharge" SET "releasedAt"=null WHERE id='charge-one';`,
    'InvoiceCharge_release_check',
  );
  reject(
    'paid invoices cannot be voided',
    `UPDATE "Invoice" SET status='VOID', "voidedAt"=now(), "voidReason"='DUPLICATE' WHERE id='inv-paid';`,
    'Invoice_status_amount_check',
  );
  reject(
    'void reasons use the documented vocabulary',
    `UPDATE "Invoice" SET status='VOID', "voidedAt"=now(), "voidReason"='OTHER' WHERE id='inv-b';`,
    'Invoice_void_check',
  );
  reject(
    'a void record requires VOID status',
    `UPDATE "Invoice" SET "voidedAt"=now(), "voidReason"='DUPLICATE' WHERE id='inv-rebill';`,
    'Invoice_void_check',
  );
  reject(
    'a voided invoice is final',
    `UPDATE "Invoice" SET status='ISSUED', "voidedAt"=null, "voidReason"=null WHERE id='inv-one';`,
    'Invoice_status_transition_check',
  );
  reject(
    'a legacy voided invoice is final too',
    `UPDATE "Invoice" SET status='DRAFT' WHERE id='inv-legacy-void';`,
    'Invoice_status_transition_check',
  );
  reject(
    'released history belongs to a voided invoice',
    `INSERT INTO "InvoiceVisitRelease" (id,"companyId","invoiceId","visitId","serviceDate","reservedAt") VALUES ('release-x1','co-a','inv-rebill','visit-per',now(),now());`,
    'InvoiceVisitRelease_invoice_check',
  );
  reject(
    'released history stays in its company',
    `INSERT INTO "InvoiceVisitRelease" (id,"companyId","invoiceId","visitId","serviceDate","reservedAt") VALUES ('release-x2','co-b','inv-per','visit-per',now(),now());`,
    'InvoiceVisitRelease_invoice_check',
  );
  reject(
    'released history is append-only (update)',
    `UPDATE "InvoiceVisitRelease" SET "serviceDate"=now() WHERE id='release-per';`,
    'InvoiceVisitRelease_append_only',
  );
  reject(
    'released history is append-only (delete)',
    `DELETE FROM "InvoiceVisitRelease" WHERE id='release-per';`,
    'InvoiceVisitRelease_append_only',
  );
  assert.equal(
    sql(`SELECT count(*) FROM "InvoiceCharge" WHERE "claimKey"='single:job-one' AND "releasedAt" IS NULL;`),
    '1',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid claim, release, void and history mutations rejected by named constraints or triggers; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/invoice-void-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Void rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log('PASS: void and claim-release invariants enforced; disposable database cleanup verified.');
