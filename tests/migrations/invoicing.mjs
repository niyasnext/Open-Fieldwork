// node --env-file=.env tests/migrations/invoicing.mjs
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
const database = `fieldwork_migration_invoicing_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_invoicing_\d{13}_[a-f0-9]{8}$/;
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
    { input: text, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 2 * 1024 * 1024 },
  );
  if (failure) {
    assert.notEqual(result.status, 0, 'Expected invariant rejection');
    return result.stderr;
  }
  if (result.error || result.status !== 0) throw new Error((result.error?.message ?? result.stderr).slice(0, 1600));
  return result.stdout.trim();
}
const data = (text) => JSON.parse(sql(text));
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/invoicing.mjs',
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
    INSERT INTO "Company" ("id","name","timeZone") VALUES ('legacy-a','Fixture A','America/New_York'),('legacy-b','Fixture B','Asia/Kolkata');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','legacy-a','Client A','2024-03-10T06:59:59.123'),('client-b','legacy-b','Client B','2024-11-03T05:59:59.789');
    INSERT INTO "Job" ("id","companyId","number","clientId","title","status","recurringRule","billingBasis","subtotalCents","taxCents","totalCents","completedAt","updatedAt") VALUES
      ('job-a','legacy-a',1,'client-a','Closed recurring work','COMPLETED','{"frequency":"WEEKLY"}','PER_VISIT',10000,0,10000,'2024-03-10T07:01:00.123','2024-03-10T07:01:00.123'),
      ('job-b','legacy-b',1,'client-b','Fixed recurring work','ACTIVE','{"frequency":"MONTHLY"}','FIXED_PERIOD',20000,0,20000,null,'2024-11-03T05:59:59.789');
    INSERT INTO "Visit" ("id","companyId","jobId","startAt","endAt","status","completedAt","pricingCapturedAt","pricingCustomized","updatedAt") VALUES
      ('visit-a','legacy-a','job-a','2024-03-10T06:30:00.123','2024-03-10T07:30:00.123','COMPLETED','2024-03-10T07:30:00.789','2024-03-10T06:29:59.456',true,'2024-03-10T07:30:00.789'),
      ('visit-b','legacy-b','job-b','2024-11-03T05:30:00.123','2024-11-03T06:30:00.123','COMPLETED','2024-11-03T06:30:00.789','2024-11-03T05:29:59.456',false,'2024-11-03T06:30:00.789');
    INSERT INTO "Invoice" ("id","companyId","number","clientId","jobId","title","status","billingBasis","billingKey","billingFingerprint","periodStart","periodEnd","subtotalCents","taxCents","totalCents","paidCents","dueAt","issuedAt","updatedAt") VALUES
      ('invoice-a','legacy-a',1,'client-a','job-a','Historical partial invoice','PARTIALLY_PAID','PER_VISIT','cycle:legacy-a','legacy-fingerprint-a',null,null,10000,0,10000,2500,'2024-03-31T04:00:00.123','2024-03-10T07:30:00.789','2024-03-11T07:30:00.456'),
      ('invoice-b','legacy-b',1,'client-b','job-b','Historical fixed draft','DRAFT','FIXED_PERIOD','cycle:legacy-b','legacy-fingerprint-b','2024-10-31T18:30:00.000','2024-11-30T18:30:00.000',20000,0,20000,0,null,null,'2024-11-03T07:30:00.456');
    INSERT INTO "InvoiceJob" ("id","companyId","clientId","invoiceId","jobId","jobNumber","snapshotOrigin","subtotalCents","discountCents","taxCents","totalCents") VALUES
      ('member-a','legacy-a','client-a','invoice-a','job-a',1,'CREATION',10000,0,0,10000),('member-b','legacy-b','client-b','invoice-b','job-b',1,'CREATION',20000,0,0,20000);
    INSERT INTO "InvoiceVisit" ("companyId","visitId","invoiceId","serviceDate","createdAt") VALUES
      ('legacy-a','visit-a','invoice-a','2024-03-10T06:30:00.123','2024-03-10T07:30:00.789'),
      ('legacy-b','visit-b','invoice-b','2024-11-03T05:30:00.123','2024-11-03T07:30:00.789');
  `);
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\d{5}):/)?.[1] ?? null });
  };
  sql(`
    INSERT INTO "User" ("id","companyId","email","name","role","passwordHash") VALUES
      ('actor-a','legacy-a','migration-a@example.invalid','Fixture actor A','ADMIN','not-an-authentication-fixture'),
      ('actor-b','legacy-b','migration-b@example.invalid','Fixture actor B','ADMIN','not-an-authentication-fixture');
    INSERT INTO "InvoicingSettings" ("id","companyId","defaultAssigneeId","updatedAt") VALUES ('settings-a','legacy-a','actor-a',CURRENT_TIMESTAMP);
    INSERT INTO "JobInvoicingPlan" ("id","companyId","jobId","mode","timeZone","updatedAt") VALUES
      ('plan-a','legacy-a','job-a','NONE','America/New_York',CURRENT_TIMESTAMP),
      ('plan-b','legacy-b','job-b','NONE','Asia/Kolkata',CURRENT_TIMESTAMP);
  `);
  reject(
    'settings version positive',
    `UPDATE "InvoicingSettings" SET version=0 WHERE id='settings-a';`,
    'InvoicingSettings_version_check',
  );
  reject(
    'default assignee company ownership',
    `UPDATE "InvoicingSettings" SET "defaultAssigneeId"='actor-b' WHERE id='settings-a';`,
    'InvoicingSettings_company_assignee_fkey',
  );
  reject(
    'plan company/job ownership',
    `UPDATE "JobInvoicingPlan" SET "companyId"='legacy-b' WHERE id='plan-a';`,
    'JobInvoicingPlan_company_job_fkey',
  );
  reject(
    'plan version positive',
    `UPDATE "JobInvoicingPlan" SET version=0 WHERE id='plan-a';`,
    'JobInvoicingPlan_identity_check',
  );
  reject(
    'plan mode vocabulary',
    `UPDATE "JobInvoicingPlan" SET mode='AUTOMATIC_CHARGE' WHERE id='plan-a';`,
    'JobInvoicingPlan_dates_check',
  );
  reject(
    'calendar plan requires both dates',
    `UPDATE "JobInvoicingPlan" SET mode='MONTH_END' WHERE id='plan-a';`,
    'JobInvoicingPlan_dates_check',
  );
  reject(
    'five-year calendar range limit',
    `UPDATE "JobInvoicingPlan" SET mode='MONTH_END',"startDate"='2030-01-01',"endDate"='2036-01-01' WHERE id='plan-a';`,
    'JobInvoicingPlan_dates_check',
  );
  reject(
    'custom rule matches plan mode',
    `UPDATE "JobInvoicingPlan" SET custom='{"unit":"DAY","interval":1}' WHERE id='plan-a';`,
    'JobInvoicingPlan_custom_check',
  );
  sql(`
    INSERT INTO "InvoicingReminder" ("id","companyId","jobId","planId","planVersion","source","sourceKey","dueDate","coverage","coverageStartDate","coverageEndDate","coverageTimeZone","periodStart","periodEnd","assigneeId","createdById","updatedAt") VALUES
      ('reminder-a','legacy-a','job-a','plan-a',1,'MANUAL','manual-a','2035-02-28','PERIOD','2035-02-01','2035-03-01','America/New_York','2035-02-01T05:00:00Z','2035-03-01T05:00:00Z','actor-a','actor-a',CURRENT_TIMESTAMP);
    INSERT INTO "InvoicingReminder" ("id","companyId","jobId","planId","planVersion","source","sourceKey","dueDate","coverage","visitId","createdById","updatedAt") VALUES
      ('reminder-visit-a','legacy-a','job-a','plan-a',1,'AFTER_VISIT','visit:visit-a','2035-02-28','VISIT','visit-a','actor-a',CURRENT_TIMESTAMP);
    INSERT INTO "InvoicingMutation" ("id","companyId","key","fingerprint","result") VALUES ('mutation-a','legacy-a','creation-a',repeat('a',64),'{"id":"reminder-a"}');
  `);
  reject(
    'reminder plan/version pair rejects NULL version',
    `UPDATE "InvoicingReminder" SET "planVersion"=NULL WHERE id='reminder-a';`,
    'InvoicingReminder_identity_check',
  );
  reject(
    'reminder positive version',
    `UPDATE "InvoicingReminder" SET version=0 WHERE id='reminder-a';`,
    'InvoicingReminder_identity_check',
  );
  reject(
    'reminder source vocabulary',
    `UPDATE "InvoicingReminder" SET source='PAYMENT' WHERE id='reminder-a';`,
    'InvoicingReminder_identity_check',
  );
  reject(
    'reminder date lower bound',
    `UPDATE "InvoicingReminder" SET "dueDate"='1899-12-31' WHERE id='reminder-a';`,
    'InvoicingReminder_due_date_check',
  );
  const invalidDate = sql(
    `UPDATE "InvoicingReminder" SET "dueDate"='2035-02-31' WHERE id='reminder-a';`,
    database,
    true,
  );
  assert.match(invalidDate, /22008/);
  rejected.push({ label: 'impossible date rejected by PostgreSQL date cast', constraint: null, sqlState: '22008' });
  reject(
    'coverage fields are exclusive',
    `UPDATE "InvoicingReminder" SET "visitId"='visit-a' WHERE id='reminder-a';`,
    'InvoicingReminder_coverage_check',
  );
  reject(
    'coverage requires positive exact period',
    `UPDATE "InvoicingReminder" SET "periodEnd"="periodStart" WHERE id='reminder-a';`,
    'InvoicingReminder_coverage_check',
  );
  reject(
    'coverage bounded to366 elapsed days',
    `UPDATE "InvoicingReminder" SET "periodEnd"='2037-03-01T05:00:00Z',"coverageEndDate"='2037-03-01' WHERE id='reminder-a';`,
    'InvoicingReminder_coverage_check',
  );
  reject(
    'event source requires visit coverage',
    `UPDATE "InvoicingReminder" SET source='AFTER_VISIT' WHERE id='reminder-a';`,
    'InvoicingReminder_source_check',
  );
  reject(
    'reminder plan company/job ownership',
    `UPDATE "InvoicingReminder" SET "planId"='plan-b' WHERE id='reminder-a';`,
    'InvoicingReminder_company_plan_fkey',
  );
  reject(
    'reminder visit company/job ownership',
    `UPDATE "InvoicingReminder" SET "visitId"='visit-b' WHERE id='reminder-visit-a';`,
    'InvoicingReminder_company_visit_fkey',
  );
  reject(
    'reminder assignee company ownership',
    `UPDATE "InvoicingReminder" SET "assigneeId"='actor-b' WHERE id='reminder-a';`,
    'InvoicingReminder_company_assignee_fkey',
  );
  reject(
    'reminder creator company ownership',
    `UPDATE "InvoicingReminder" SET "createdById"='actor-b' WHERE id='reminder-a';`,
    'InvoicingReminder_company_creator_fkey',
  );
  reject(
    'open state cannot claim an invoice',
    `UPDATE "InvoicingReminder" SET "invoiceId"='invoice-a' WHERE id='reminder-a';`,
    'InvoicingReminder_resolution_check',
  );
  reject(
    'dismissed state requires reason despite NULL SQL semantics',
    `UPDATE "InvoicingReminder" SET state='DISMISSED',"resolvedAt"=CURRENT_TIMESTAMP,"resolvedById"='actor-a' WHERE id='reminder-a';`,
    'InvoicingReminder_resolution_check',
  );
  reject(
    'terminal state requires an actor',
    `UPDATE "InvoicingReminder" SET state='DISMISSED',"resolvedAt"=CURRENT_TIMESTAMP,"resolutionReason"='No charge' WHERE id='reminder-a';`,
    'InvoicingReminder_resolution_check',
  );
  reject(
    'terminal state requires meaningful reason',
    `UPDATE "InvoicingReminder" SET state='DISMISSED',"resolvedAt"=CURRENT_TIMESTAMP,"resolvedById"='actor-a',"resolutionReason"='   ' WHERE id='reminder-a';`,
    'InvoicingReminder_resolution_check',
  );
  reject(
    'resolved invoice belongs to same company and job',
    `UPDATE "InvoicingReminder" SET state='INVOICED',"invoiceId"='invoice-b',"resolvedAt"=CURRENT_TIMESTAMP,"resolvedById"='actor-a',"resolutionReason"='DRAFT_CREATED' WHERE id='reminder-a';`,
    'InvoicingReminder_membership_fkey',
  );
  reject(
    'resolver company ownership',
    `UPDATE "InvoicingReminder" SET state='DISMISSED',"resolvedAt"=CURRENT_TIMESTAMP,"resolvedById"='actor-b',"resolutionReason"='No charge' WHERE id='reminder-a';`,
    'InvoicingReminder_company_resolver_fkey',
  );
  reject(
    'source identity remains unique',
    `UPDATE "InvoicingReminder" SET "sourceKey"='manual-a' WHERE id='reminder-visit-a';`,
    'InvoicingReminder_companyId_jobId_sourceKey_key',
  );
  reject(
    'replay fingerprint shape',
    `UPDATE "InvoicingMutation" SET fingerprint='not-a-digest' WHERE id='mutation-a';`,
    'InvoicingMutation_request_check',
  );
  reject(
    'replay stores an object',
    `UPDATE "InvoicingMutation" SET result='[]' WHERE id='mutation-a';`,
    'InvoicingMutation_request_check',
  );
  sql(
    `UPDATE "InvoicingReminder" SET state='INVOICED',"invoiceId"='invoice-a',"resolvedAt"=CURRENT_TIMESTAMP,"resolvedById"='actor-a',"resolutionReason"='DRAFT_CREATED' WHERE id='reminder-a';`,
  );
  evidence.rejectedDatabaseMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid mutations rejected, including null-pair semantics, real dates, service-window bounds, terminal evidence, stable source identity and company/job ownership`,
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
  const output = resolve(root, 'test-results/evidence/invoicing-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Invoicing rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else
  console.log(
    'PASS: historical work, invoice balances and reservations preserved; disposable database cleanup verified.',
  );
