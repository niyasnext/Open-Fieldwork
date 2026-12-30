// node --env-file=.env tests/migrations/batch-invoicing.mjs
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
const database = `fieldwork_migration_batch_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_batch_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactName);
assert.ok(database.length <= 63);
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
const sha = (value) => createHash('sha256').update(value).digest('hex');
const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
const identifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
function sql(text, target = database, failure = false) {
  assert.ok(target === 'postgres' || target === database);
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
      target,
    ],
    { input: text, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 3 * 1024 * 1024 },
  );
  if (failure) {
    assert.notEqual(result.status, 0, 'Expected database invariant rejection');
    return result.stderr;
  }
  if (result.error || result.status !== 0) throw new Error((result.error?.message ?? result.stderr).slice(0, 1800));
  return result.stdout.trim();
}
const data = (text) => JSON.parse(sql(text));
const rows = (table) =>
  data(`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]') FROM ${identifier(table)} t;`);
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/batch-invoicing.mjs',
  database,
  status: 'RUNNING',
  cleanup: 'PENDING',
  checks: [],
  migrationSha256: {},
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
  sql(`
    -- These rows start in a later state, which the triggers refuse; they rest during this one statement.
    SET session_replication_role = replica;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('legacy-a','Batch fixture A','America/New_York'),('legacy-b','Batch fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,role,"passwordHash") VALUES
      ('actor-a','legacy-a','batch-migration-a@example.invalid','Actor A','ADMIN','not-an-authentication-fixture'),
      ('actor-b','legacy-b','batch-migration-b@example.invalid','Actor B','ADMIN','not-an-authentication-fixture');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','legacy-a','Client A','2024-03-10T06:59:59.123'),('client-b','legacy-b','Client B','2024-11-03T05:59:59.789');
    INSERT INTO "Property" (id,"companyId","clientId",name,address,"updatedAt") VALUES ('property-a','legacy-a','client-a','Current A','Current address is not historical evidence','2024-03-10T06:59:59.123'),('property-b','legacy-b','client-b','Current B','Another current address','2024-11-03T05:59:59.789');
    INSERT INTO "Job" (id,"companyId",number,"clientId","propertyId",title,status,"recurringRule","billingBasis","subtotalCents","taxCents","totalCents","completedAt","updatedAt") VALUES
      ('job-one','legacy-a',701,'client-a','property-a','Current one-off title','COMPLETED',null,'MANUAL',15000,0,15000,'2024-03-10T07:01:00.123','2024-03-10T07:01:00.123'),
      ('job-per','legacy-a',702,'client-a','property-a','Current recurring title','ACTIVE','{"frequency":"WEEKLY"}','PER_VISIT',20000,0,20000,null,'2024-11-03T05:59:59.789'),
      ('job-fixed','legacy-a',703,'client-a','property-a','Current fixed title','ACTIVE','{"frequency":"MONTHLY"}','FIXED_PERIOD',30000,0,30000,null,'2024-11-03T05:59:59.789'),
      ('job-unknown','legacy-a',704,'client-a',null,'Unknown historic coverage','ACTIVE','{"frequency":"MONTHLY"}','MANUAL',9000,0,9000,null,'2024-11-03T05:59:59.789'),
      ('job-b','legacy-b',1,'client-b','property-b','Foreign job','COMPLETED',null,'MANUAL',1000,0,1000,'2024-03-10T07:01:00.123','2024-03-10T07:01:00.123');
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt",status,"completedAt","pricingCapturedAt","pricingCustomized","updatedAt") VALUES
      ('visit-per','legacy-a','job-per','2024-03-10T06:30:00.123','2024-03-10T07:30:00.123','COMPLETED','2024-03-10T07:30:00.789','2024-03-10T06:29:59.456',true,'2024-03-10T07:30:00.789'),
      ('visit-fixed','legacy-a','job-fixed','2024-11-03T05:30:00.123','2024-11-03T06:30:00.123','COMPLETED','2024-11-03T06:30:00.789','2024-11-03T05:29:59.456',false,'2024-11-03T06:30:00.789');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId","propertyId","jobId",title,status,"billingBasis","billingKey","billingFingerprint","periodStart","periodEnd","subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","dueAt","issuedAt","updatedAt") VALUES
      ('invoice-one','legacy-a',1,'client-a','property-a','job-one','Historical editable draft','DRAFT',null,'single:job-one',null,null,null,12345,345,700,840,12840,0,null,null,'2024-03-11T07:30:00.456'),
      ('invoice-per','legacy-a',2,'client-a','property-a','job-per','Historical partial invoice','PARTIALLY_PAID','PER_VISIT','cycle:per','historical-per',null,null,10000,0,0,0,10000,2500,'2024-03-31T04:00:00.123','2024-03-10T07:30:00.789','2024-03-11T07:30:00.456'),
      ('invoice-fixed','legacy-a',3,'client-a','property-a','job-fixed','Historical fixed draft','DRAFT','FIXED_PERIOD','cycle:fixed','historical-fixed','2024-10-31T18:30:00.000','2024-11-30T18:30:00.000',20000,1000,1000,1900,20900,0,null,null,'2024-11-03T07:30:00.456'),
      ('invoice-unknown','legacy-a',4,'client-a',null,'job-unknown','Legacy coverage not recorded','ISSUED',null,'single:job-unknown',null,null,null,90000001,0,0,0,90000001,0,null,'2024-03-10T07:30:00.789','2024-03-11T07:30:00.456'),
      ('invoice-standalone','legacy-a',5,'client-a','property-a',null,'Standalone history','DRAFT',null,null,null,null,null,5000,0,0,0,5000,0,null,null,'2024-03-11T07:30:00.456'),
      ('invoice-b','legacy-b',1,'client-b','property-b','job-b','Foreign history','PAID',null,'single:job-b',null,null,null,1000,0,0,0,1000,1000,null,'2024-03-10T07:30:00.789','2024-03-11T07:30:00.456');
    INSERT INTO "InvoiceLineItem" (id,"invoiceId",name,quantity,"unitPriceCents","unitCostCents",taxable,"totalCents",position,"sourceVisitId","serviceDate") VALUES
      ('line-one','invoice-one','Historical fractional item',1.235,9996,100,false,12345,0,null,null),
      ('line-per','invoice-per','Historical completed visit',1.250,8000,200,true,10000,0,'visit-per','2024-03-10T06:30:00.123'),
      ('line-fixed','invoice-fixed','Historical fixed period',1,20000,300,true,20000,0,null,null),
      ('line-unknown','invoice-unknown','Coverage unspecified',1,90000001,400,true,90000001,0,null,null),
      ('line-standalone','invoice-standalone','Standalone line',1,5000,500,true,5000,0,null,null),
      ('line-b','invoice-b','Foreign line',1,1000,50,true,1000,0,null,null);
    INSERT INTO "InvoiceVisit" ("companyId","visitId","invoiceId","serviceDate","createdAt") VALUES
      ('legacy-a','visit-per','invoice-per','2024-03-10T06:30:00.123','2024-03-10T07:30:00.789'),
      ('legacy-a','visit-fixed','invoice-fixed','2024-11-03T05:30:00.123','2024-11-03T07:30:00.789');
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey","createdAt") VALUES ('payment-per','legacy-a','invoice-per',2500,'CASH','historical-payment','2024-03-11T07:30:00.456');
    INSERT INTO "InvoicingReminder" (id,"companyId","jobId",source,"sourceKey",state,"dueDate",coverage,"createdById","resolvedAt","resolvedById","resolutionReason","invoiceId","updatedAt") VALUES
      ('reminder-one','legacy-a','job-one','MANUAL','manual-one','INVOICED','2024-03-10','JOB','actor-a','2024-03-10T07:30:00.789','actor-a','DRAFT_CREATED','invoice-one','2024-03-11T07:30:00.456');
    INSERT INTO "InvoicingReminder" (id,"companyId","jobId",source,"sourceKey",state,"dueDate",coverage,"visitId","createdById","resolvedAt","resolvedById","resolutionReason","invoiceId","updatedAt") VALUES
      ('reminder-per','legacy-a','job-per','AFTER_VISIT','visit:visit-per','INVOICED','2024-03-10','VISIT','visit-per','actor-a','2024-03-10T07:30:00.789','actor-a','DRAFT_CREATED','invoice-per','2024-03-11T07:30:00.456');
    -- An invoice from before batches keeps one allocation and one charge for its job, with an unknown job snapshot.
    INSERT INTO "InvoiceJob" (id,"companyId","clientId","invoiceId","jobId","propertyId","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents")
      SELECT 'legacy_job_'||md5(id),"companyId","clientId",id,"jobId","propertyId",'LEGACY_UNKNOWN',"subtotalCents","discountCents","taxCents","totalCents" FROM "Invoice" WHERE "jobId" IS NOT NULL;
    INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"taxBps","periodStart","periodEnd","subtotalCents","discountCents","taxCents","totalCents")
      SELECT 'legacy_charge_'||md5(i.id),i."companyId",i.id,m."jobId",m.id,coalesce(i."billingBasis"::text,'LEGACY'),i."taxBps",i."periodStart",i."periodEnd",i."subtotalCents",i."discountCents",i."taxCents",i."totalCents" FROM "Invoice" i JOIN "InvoiceJob" m ON m."invoiceId"=i.id;
    UPDATE "InvoiceLineItem" l SET "chargeId"=c.id FROM "InvoiceCharge" c WHERE c."invoiceId"=l."invoiceId";
    UPDATE "InvoiceVisit" r SET "chargeId"=c.id,"jobId"=c."jobId" FROM "InvoiceCharge" c WHERE c."invoiceId"=r."invoiceId";
    INSERT INTO "InvoicingReminderInvoice" ("companyId","reminderId","jobId","invoiceId") SELECT "companyId",id,"jobId","invoiceId" FROM "InvoicingReminder";
  `);
  assert.deepEqual(
    data(`SELECT jsonb_object_agg("invoiceId", kind) FROM "InvoiceCharge";`),
    {
      'invoice-one': 'LEGACY',
      'invoice-per': 'PER_VISIT',
      'invoice-fixed': 'FIXED_PERIOD',
      'invoice-unknown': 'LEGACY',
      'invoice-b': 'LEGACY',
    },
    'invoices from before batches are stored with their own kind of charge',
  );
  assert.equal(sql(`SELECT count(*) FROM "Invoice" WHERE "pricingMode"<>'DOCUMENT' OR "batchId" IS NOT NULL;`), '0');
  evidence.checks.push('An invoice is priced as a document and outside a batch unless it says otherwise');
  // A valid multi-row source-sum assembly commits because conservation is checked at COMMIT.
  sql(`BEGIN;
    INSERT INTO "InvoiceBatch" (id,"companyId","actorId","idempotencyKey",fingerprint,result) VALUES ('batch-a','legacy-a','actor-a','migration-batch-key','${'a'.repeat(64)}','{}');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"taxBps","subtotalCents","discountCents","taxCents","totalCents","pricingMode","batchId","billingKey","updatedAt") VALUES ('invoice-source','legacy-a',8,'client-a','Source sum fixture','DRAFT',1000,3000,100,290,3190,'SOURCE_SUM','batch-a','batch:batch-a:group','2026-10-15T00:00:00.000');
    INSERT INTO "InvoiceJob" (id,"companyId","clientId","invoiceId","jobId","propertyId","jobNumber","serviceAddress","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents") VALUES
      ('member-one','legacy-a','client-a','invoice-source','job-per','property-a',702,'{"name":"Snapshot","address":"1 Snapshot Road","city":null,"postalCode":null}','CREATION',1000,100,90,990),
      ('member-two','legacy-a','client-a','invoice-source','job-unknown',null,704,null,'CREATION',2000,0,200,2200);
    INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","taxBps","subtotalCents","discountCents","taxCents","totalCents") VALUES
      ('charge-one','legacy-a','invoice-source','job-per','member-one','PER_VISIT',null,1000,1000,100,90,990),
      ('charge-two','legacy-a','invoice-source','job-unknown','member-two','PER_VISIT',null,1000,2000,0,200,2200);
    INSERT INTO "InvoiceLineItem" (id,"invoiceId","chargeId",name,quantity,"unitPriceCents","totalCents",position) VALUES
      ('line-source-one','invoice-source','charge-one','Source line one',1,1000,1000,0),('line-source-two','invoice-source','charge-two','Source line two',1,2000,2000,1);
    COMMIT;`);
  assert.equal(sql(`SELECT count(*) FROM "InvoiceJob" WHERE "invoiceId"='invoice-source';`), '2');
  sql(`UPDATE "InvoiceLineItem" SET name='Renamed standalone line' WHERE id='line-standalone';`);
  evidence.checks.push(
    'A valid two-source SOURCE_SUM assembly commits under deferred conservation triggers; DOCUMENT invoice line edits are unaffected',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\d{5}):/)?.[1] ?? null });
  };
  reject(
    'header equals summed allocations at commit',
    `BEGIN; UPDATE "Invoice" SET "subtotalCents"=3001,"totalCents"=3191 WHERE id='invoice-source'; COMMIT;`,
    'Invoice_source_totals_check',
  );
  reject(
    'each allocation equals its charges even when header sums still match',
    `BEGIN; UPDATE "InvoiceJob" SET "subtotalCents"=1001,"totalCents"=991 WHERE id='member-one'; UPDATE "InvoiceJob" SET "subtotalCents"=1999,"totalCents"=2199 WHERE id='member-two'; COMMIT;`,
    'InvoiceJob_source_charges_check',
  );
  reject(
    'each charge subtotal equals its lines',
    `BEGIN; UPDATE "InvoiceLineItem" SET "totalCents"=999 WHERE id='line-source-one'; COMMIT;`,
    'InvoiceCharge_source_lines_check',
  );
  reject(
    'source-sum lines must be attributed to a charge',
    `BEGIN; INSERT INTO "InvoiceLineItem" (id,"invoiceId",name,quantity,"unitPriceCents","totalCents",position) VALUES ('line-unattributed','invoice-source','Unattributed',1,0,0,2); COMMIT;`,
    'InvoiceCharge_source_lines_check',
  );
  reject(
    'source-sum invoice requires at least one allocation',
    `BEGIN; INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","pricingMode","batchId","billingKey","updatedAt") VALUES ('invoice-empty-source','legacy-a',9,'client-a','Empty',0,0,0,'SOURCE_SUM','batch-a','batch:batch-a:empty','2026-10-15T00:00:00.000'); COMMIT;`,
    'Invoice_source_totals_check',
  );
  reject(
    'source-sum mode requires a batch',
    `UPDATE "Invoice" SET "pricingMode"='SOURCE_SUM' WHERE id='invoice-standalone';`,
    'Invoice_pricing_mode_check',
  );
  reject(
    'one whole-job claim per job',
    `INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","taxBps","subtotalCents","discountCents","taxCents","totalCents") SELECT 'claim-'||n,'legacy-a','invoice-one','job-one','legacy_job_'||md5('invoice-one'),'WHOLE_JOB','single:job-one',0,0,0,0,0 FROM generate_series(1,2) n;`,
    'InvoiceCharge_active_claim_key',
  );
  reject(
    'whole-job claim key names its own job',
    `INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","taxBps","subtotalCents","discountCents","taxCents","totalCents") VALUES ('claim-wrong','legacy-a','invoice-one','job-one','legacy_job_'||md5('invoice-one'),'WHOLE_JOB','single:job-per',0,0,0,0,0);`,
    'InvoiceCharge_kind_check',
  );
  reject(
    'allocation job shares invoice company and client',
    `INSERT INTO "InvoiceJob" (id,"companyId","clientId","invoiceId","jobId","jobNumber","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents") VALUES ('member-foreign','legacy-a','client-a','invoice-source','job-b',1,'CREATION',0,0,0,0);`,
    'InvoiceJob_job_scope_fkey',
  );
  reject(
    'creation snapshot requires its job number',
    `UPDATE "InvoiceJob" SET "jobNumber"=NULL WHERE id='member-one';`,
    'InvoiceJob_snapshot_check',
  );
  reject(
    'legacy snapshot cannot claim an address',
    `UPDATE "InvoiceJob" SET "serviceAddress"='{"address":"Current address"}' WHERE "invoiceId"='invoice-one';`,
    'InvoiceJob_snapshot_check',
  );
  reject(
    'allocation amounts reconcile',
    `UPDATE "InvoiceJob" SET "totalCents"=1 WHERE id='member-one';`,
    'InvoiceJob_money_check',
  );
  reject(
    'fixed charge requires an exact period',
    `UPDATE "InvoiceCharge" SET kind='FIXED_PERIOD' WHERE id='charge-two';`,
    'InvoiceCharge_period_check',
  );
  reject(
    'charge kind vocabulary',
    `UPDATE "InvoiceCharge" SET kind='LEGACY_UNKNOWN' WHERE id='charge-two';`,
    'InvoiceCharge_kind_check',
  );
  reject(
    'visit reservation stores charge and job together',
    `UPDATE "InvoiceVisit" SET "chargeId"=NULL WHERE "visitId"='visit-per';`,
    'InvoiceVisit_source_pair_check',
  );
  reject(
    'reminder links require that job on that invoice',
    `INSERT INTO "InvoicingReminderInvoice" ("companyId","reminderId","jobId","invoiceId") VALUES ('legacy-a','reminder-one','job-one','invoice-per');`,
    'InvoicingReminderInvoice_membership_fkey',
  );
  reject(
    'new reminder invoice links require membership',
    `UPDATE "InvoicingReminder" SET "invoiceId"='invoice-fixed' WHERE id='reminder-one';`,
    'InvoicingReminder_membership_fkey',
  );
  reject(
    'batch actor belongs to the batch company',
    `INSERT INTO "InvoiceBatch" (id,"companyId","actorId","idempotencyKey",fingerprint,result) VALUES ('batch-foreign-actor','legacy-a','actor-b','foreign-actor-key','${'b'.repeat(64)}','{}');`,
    'InvoiceBatch_actor_scope_fkey',
  );
  reject(
    'batch request shape',
    `INSERT INTO "InvoiceBatch" (id,"companyId","actorId","idempotencyKey",fingerprint,result) VALUES ('batch-short','legacy-a','actor-a','short','not-a-fingerprint','{}');`,
    'InvoiceBatch_request_check',
  );
  assert.equal(sql(`SELECT count(*) FROM "InvoiceJob" WHERE "invoiceId"='invoice-source';`), '2');
  assert.equal(sql(`SELECT "totalCents" FROM "Invoice" WHERE id='invoice-source';`), '3190');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid source, claim, snapshot, reservation, reminder-link and batch mutations rejected by named constraints or deferred conservation triggers; the valid fixture remained unchanged`,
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
  const output = resolve(root, 'test-results/evidence/batch-invoicing-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Batch rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log('PASS: invoice allocations, charges and batches; disposable database cleanup verified.');
