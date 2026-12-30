// node --env-file=.env tests/migrations/progress-invoicing.mjs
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
const database = `fieldwork_migration_progress_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_progress_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/progress-invoicing.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-16T07:00:00.000'";
const progressInvoice = (id, number, key, sub, disc, tax, dues) => `
  INSERT INTO "Invoice" (id,"companyId",number,"clientId","jobId",title,status,"billingKey","pricingMode","subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","updatedAt") VALUES (${quote(id)},'co-a',${number},'client-a','job-one','Payment 1 of 3','DRAFT',${quote(key)},'PROGRESS',${sub},${disc},1000,${tax},${sub - disc + tax},0,${at});
  INSERT INTO "InvoiceJob" (id,"companyId","clientId","invoiceId","jobId","jobNumber","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents") VALUES (${quote(`m-${id}`)},'co-a','client-a',${quote(id)},'job-one',1,'CREATION',${sub},${disc},${tax},${sub - disc + tax});
  INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","installmentId","taxBps","subtotalCents","discountCents","taxCents","totalCents") VALUES (${quote(`c-${id}`)},'co-a',${quote(id)},'job-one',${quote(`m-${id}`)},'INSTALLMENT','installment:inst-1','inst-1',1000,${sub},${disc},${tax},${sub - disc + tax});
  INSERT INTO "InvoiceLineItem" (id,"invoiceId",name,quantity,"unitPriceCents",taxable,"totalCents",position,"chargeId","dueCents") VALUES (${quote(`l1-${id}`)},${quote(id)},'Lawn',2,6000,true,12000,0,${quote(`c-${id}`)},${dues[0]}), (${quote(`l2-${id}`)},${quote(id)},'Permit',1,3000,false,3000,1,${quote(`c-${id}`)},${dues[1]});`;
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Progress fixture A','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"recurringRule","billingBasis","subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('job-one','co-a',1,'client-a','One-off','ACTIVE',NULL,'MANUAL',15000,1200,16200,${at}),
      ('job-repeat','co-a',2,'client-a','Recurring','ACTIVE','FREQ=WEEKLY','PER_VISIT',0,0,0,${at}),
      ('job-whole','co-a',3,'client-a','Whole job','ACTIVE',NULL,'MANUAL',10000,0,10000,${at});
    INSERT INTO "Invoice" (id,"companyId",number,"clientId","jobId",title,status,"billingKey","subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","updatedAt") VALUES ('inv-whole','co-a',1,'client-a','job-whole','Whole','DRAFT','single:job-whole',10000,0,0,0,10000,0,${at});
    INSERT INTO "InvoiceJob" (id,"companyId","clientId","invoiceId","jobId","jobNumber","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents") VALUES ('m-whole','co-a','client-a','inv-whole','job-whole',3,'CREATION',10000,0,0,10000);
    INSERT INTO "InvoiceCharge" (id,"companyId","invoiceId","jobId","invoiceJobId",kind,"claimKey","taxBps","subtotalCents","discountCents","taxCents","totalCents") VALUES ('c-whole','co-a','inv-whole','job-whole','m-whole','WHOLE_JOB','single:job-whole',0,10000,0,0,10000);
    INSERT INTO "InvoiceLineItem" (id,"invoiceId",name,quantity,"unitPriceCents",taxable,"totalCents",position,"chargeId") VALUES ('l-whole','inv-whole','Service',1,10000,true,10000,0,'c-whole');
    COMMIT;`);
  // 30% / 30% / 40% of a 16,200 total: installment 1 bills subtotal 4,500, tax 360, total 4,860, split 3,600 + 900.
  sql(`BEGIN;
    INSERT INTO "JobInstallment" (id,"companyId","jobId",position,description,kind,value,"updatedAt") VALUES ('inst-1','co-a','job-one',1,'Deposit','PERCENT',3000,now()), ('inst-2','co-a','job-one',2,'Payment 2','PERCENT',3000,now()), ('inst-3','co-a','job-one',3,'Final payment','PERCENT',4000,now());
    ${progressInvoice('inv-p1', 2, 'installment:inst-1', 4500, 0, 360, [3600, 900])}
    UPDATE "JobInstallment" SET description='Payment 2 of 3' WHERE id='inst-2';
    COMMIT;`);
  evidence.checks.push(
    'A three-installment percentage schedule on a one-off job and a progress invoice for installment 1 (one allocation, one INSTALLMENT charge claiming installment:inst-1, two lines whose due shares add up to the subtotal) commit; an uninvoiced installment can be edited',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  const installment = (id, job, position, kind, value, description = 'Payment') =>
    `INSERT INTO "JobInstallment" (id,"companyId","jobId",position,description,kind,value,"updatedAt") VALUES (${quote(id)},'co-a',${quote(job)},${position},${quote(description)},${quote(kind)},${value},now());`;
  reject('percent below 100%', installment('x1', 'job-whole', 1, 'PERCENT', 10000), 'JobInstallment_definition_check');
  reject('known kinds only', installment('x2', 'job-whole', 1, 'SHARE', 5), 'JobInstallment_definition_check');
  reject('a description', installment('x3', 'job-whole', 1, 'FIXED', 100, '  '), 'JobInstallment_definition_check');
  reject(
    'at most 20 installments',
    installment('x4', 'job-whole', 21, 'FIXED', 100),
    'JobInstallment_definition_check',
  );
  reject('one-off jobs only', installment('x5', 'job-repeat', 1, 'FIXED', 100), 'JobInstallment_job_check');
  reject(
    'a scheduled job stays one-off',
    `UPDATE "Job" SET "recurringRule"='FREQ=WEEKLY' WHERE id='job-one';`,
    'Job_schedule_recurrence_check',
  );
  reject(
    'an invoiced installment is locked',
    `UPDATE "JobInstallment" SET value=2500 WHERE id='inst-1';`,
    'JobInstallment_invoiced_check',
  );
  reject(
    'an invoiced installment stays',
    `DELETE FROM "JobInstallment" WHERE id='inst-1';`,
    'JobInstallment_invoiced_check',
  );
  reject(
    'one active invoice per installment',
    `BEGIN; ${progressInvoice('inv-dup', 3, 'installment:inst-1:again', 4500, 0, 360, [3600, 900])} COMMIT;`,
    'InvoiceCharge_active_claim_key',
  );
  reject(
    'an installment charge claims its installment',
    `UPDATE "InvoiceCharge" SET "claimKey"='installment:inst-2' WHERE id='c-inv-p1';`,
    'InvoiceCharge_kind_check',
  );
  reject(
    'only installment charges name an installment',
    `UPDATE "InvoiceCharge" SET "installmentId"='inst-2' WHERE id='c-whole';`,
    'InvoiceCharge_kind_check',
  );
  reject(
    'progress invoices are not batches',
    `UPDATE "Invoice" SET "batchId"='batch-x' WHERE id='inv-p1';`,
    'Invoice_pricing_mode_check',
  );
  reject(
    'progress invoices keep a fixed discount',
    `UPDATE "Invoice" SET "discountBps"=1000, "discountCents"=450, "totalCents"=4410 WHERE id='inv-p1';`,
    'Invoice_pricing_mode_check',
  );
  reject(
    'due share within the item total',
    `UPDATE "InvoiceLineItem" SET "dueCents"=13000 WHERE id='l1-inv-p1';`,
    'InvoiceLineItem_due_check',
  );
  reject(
    'due shares add up to the subtotal',
    `UPDATE "InvoiceLineItem" SET "dueCents"=3500 WHERE id='l1-inv-p1';`,
    'Invoice_progress_lines_check',
  );
  reject(
    'the header equals its allocation',
    `UPDATE "Invoice" SET "taxCents"=361, "totalCents"=4861 WHERE id='inv-p1';`,
    'Invoice_progress_totals_check',
  );
  reject(
    'ordinary invoices carry no due share',
    `UPDATE "InvoiceLineItem" SET "dueCents"=10000 WHERE id='l-whole';`,
    'InvoiceLineItem_due_mode_check',
  );
  assert.equal(sql(`SELECT count(*) FROM "Invoice";`), '2', 'rejected statements left rows unchanged');
  // Voiding releases the claim: the installment can be edited and billed again.
  sql(
    `BEGIN; UPDATE "Invoice" SET status='VOID', "voidedAt"=now(), "voidReason"='CREATED_IN_ERROR', "billingKey"='void:inv-p1' WHERE id='inv-p1'; UPDATE "InvoiceCharge" SET "releasedAt"=now() WHERE "invoiceId"='inv-p1'; COMMIT;`,
  );
  sql(
    `BEGIN; UPDATE "JobInstallment" SET description='Deposit (re-billed)' WHERE id='inst-1'; ${progressInvoice('inv-p1b', 4, 'installment:inst-1', 4500, 0, 360, [3600, 900])} COMMIT;`,
  );
  assert.equal(
    sql(`SELECT count(*) FROM "InvoiceCharge" WHERE "claimKey"='installment:inst-1' AND "releasedAt" IS NULL;`),
    '1',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid installments, recurrence, locked installments, duplicate claims, claim keys, pricing modes, due shares and header mismatches rejected; voiding releases the claim so the installment can change and be billed again`,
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
  const output = resolve(root, 'test-results/evidence/progress-invoicing-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Progress invoicing rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
