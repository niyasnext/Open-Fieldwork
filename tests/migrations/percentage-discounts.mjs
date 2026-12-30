// node --env-file=.env tests/migrations/percentage-discounts.mjs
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
const database = `fieldwork_migration_pctdiscount_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_pctdiscount_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/percentage-discounts.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Quote detail fixture A','Asia/Kolkata'),('co-b','Quote detail fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('seller-a','co-a','seller-a@example.invalid','Seller A','x','OFFICE'),('seller-b','co-b','seller-b@example.invalid','Seller B','x','OFFICE');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","approvedAt","updatedAt") VALUES
      ('q-draft','co-a',1,'client-a','Draft','DRAFT',1000,0,1000,null,'2026-10-15T07:00:00.123'),
      ('q-approved','co-a',2,'client-a','Approved','DRAFT',2000,0,2000,'2026-10-15T08:00:00.456','2026-10-15T08:00:00.456');
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents",optional,selected,"totalCents",position) VALUES
      ('l-draft','q-draft','Draft item',1,1000,0,false,true,1000,0),('l-approved','q-approved','Approved item',2,1000,0,false,true,2000,0);
    UPDATE "Quote" SET status='APPROVED' WHERE id='q-approved';
    INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") VALUES ('qv-1','co-a','q-approved',1,'{"totalCents":2000}','2026-10-15T08:00:00.456','STAFF_RECORDED','seller-a');
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Job A','ACTIVE',1000,0,1000,'2026-10-15T09:00:00.000');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId","jobId",title,status,"subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","updatedAt") VALUES ('inv-a','co-a',1,'client-a','job-a','Invoice A','DRAFT',1000,0,0,0,1000,0,'2026-10-15T09:30:00.000');
    COMMIT;`);
  sql(`UPDATE "Quote" SET "discountCents"=150, "totalCents"=850, "discountBps"=1500 WHERE id='q-draft';
    UPDATE "Job" SET "discountCents"=125, "totalCents"=875, "discountBps"=1250 WHERE id='job-a';
    UPDATE "Invoice" SET "discountCents"=333, "totalCents"=667, "discountBps"=3333 WHERE id='inv-a';`);
  evidence.checks.push(
    'Consistent percentage discounts are stored: 15% of 1000 = 150, 12.5% = 125, 33.33% = 333 (half-up cents)',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:s+(w{5}):/)?.[1] ?? null });
  };
  reject(
    'quote cents follow the percentage',
    `UPDATE "Quote" SET "discountCents"=151, "totalCents"=849 WHERE id='q-draft';`,
    'Quote_discount_percent_check',
  );
  reject(
    'job cents follow the percentage',
    `UPDATE "Job" SET "discountBps"=1300 WHERE id='job-a';`,
    'Job_discount_percent_check',
  );
  reject(
    'invoice cents follow the percentage',
    `UPDATE "Invoice" SET "discountCents"=334, "totalCents"=666 WHERE id='inv-a';`,
    'Invoice_discount_percent_check',
  );
  reject(
    'a percentage is positive',
    `UPDATE "Quote" SET "discountBps"=0, "discountCents"=0, "totalCents"=1000 WHERE id='q-draft';`,
    'Quote_discount_percent_check',
  );
  reject(
    'a percentage is at most 100%',
    `UPDATE "Job" SET "discountBps"=10001 WHERE id='job-a';`,
    'Job_discount_percent_check',
  );
  reject(
    'a subtotal change must move the cents',
    `UPDATE "Invoice" SET "subtotalCents"=2000, "totalCents"=1667 WHERE id='inv-a';`,
    'Invoice_discount_percent_check',
  );
  reject(
    'an accepted discount percentage is frozen',
    `UPDATE "Quote" SET "discountBps"=100, "discountCents"=20, "totalCents"=1980 WHERE id='q-approved';`,
    'Quote_acceptance_locked_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('q', (SELECT jsonb_build_array("discountCents", "discountBps") FROM "Quote" WHERE id='q-draft'), 'j', (SELECT jsonb_build_array("discountCents", "discountBps") FROM "Job" WHERE id='job-a'), 'i', (SELECT jsonb_build_array("discountCents", "discountBps") FROM "Invoice" WHERE id='inv-a'), 'a', (SELECT "discountBps" FROM "Quote" WHERE id='q-approved'));`,
    ),
    { q: [150, 1500], j: [125, 1250], i: [333, 3333], a: null },
    'Rejected statements leave rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} inconsistent cents, out-of-range percentages and an accepted-term change rejected by named constraints or the replaced guard; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/percentage-discounts-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Percentage discount rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
