// node --env-file=.env tests/migrations/expenses.mjs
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
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1',
  username = decodeURIComponent(connection.username);
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
assert.match(username, /^[A-Za-z_][A-Za-z0-9_]*$/);
const database = `fieldwork_migration_expense_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_expense_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/expenses.mjs',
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
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','legacy-a','Client A','2024-01-01'),('client-b','legacy-b','Client B','2024-01-01');
    INSERT INTO "Job" ("id","companyId","number","clientId","title","subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('job-a','legacy-a',1,'client-a','Job A',10000,0,10000,'2024-01-01'),('job-b','legacy-b',1,'client-b','Job B',20000,0,20000,'2024-01-01');
    INSERT INTO "Expense" ("id","companyId","jobId","description","amountCents","incurredAt","createdAt","expenseDate","source","costBasis","updatedAt") VALUES
      ('expense-a','legacy-a','job-a','Worker''s receipt — original description',2450,'2024-03-10T04:59:59.789','2024-04-01T12:34:56.789','2024-03-09','LEGACY','UNKNOWN','2024-04-01T12:34:56.789'),
      ('expense-d','legacy-b','job-b','Historical cost beyond modern API bounds',2147483647,'2024-01-01T00:00:00.001','2024-01-02T03:04:05.678','2024-01-01','LEGACY','UNKNOWN','2024-01-02T03:04:05.678');
  `);
  evidence.checks.push('An expense from before sources and cost bases keeps an amount above the present limit');
  sql(`INSERT INTO "User" ("id","companyId","name","email","passwordHash","role") VALUES ('actor-a','legacy-a','Synthetic administrator','migration-expense@example.invalid','non-authenticating-test-placeholder','ADMIN');
    INSERT INTO "Expense" ("id","companyId","name","description","amountCents","expenseDate","incurredAt","updatedAt") VALUES ('new-credit','legacy-a','Credit fixture','',-123,'2024-03-10','2024-03-10T05:00:00','2024-03-10');`);
  for (const change of [
    '"amountCents"=0',
    '"amountCents"=-100000001',
    '"reimbursableToId"=\'actor-a\'',
    '"paidAt"=now()',
    '"accountingCodeLabel"=\'Missing ID\'',
    '"source"=\'ADJUSTMENT\'',
  ]) {
    assert.match(sql(`UPDATE "Expense" SET ${change} WHERE "id"='new-credit';`, database, true), /23514/);
  }
  assert.match(
    sql(`UPDATE "Expense" SET "expenseDate"='2024-02-30' WHERE "id"='new-credit';`, database, true),
    /22008|23514/,
  );
  // Editing the amount of an old expense follows the same signed API policy and retains provenance.
  sql(`BEGIN; UPDATE "Expense" SET "amountCents"=-1 WHERE "id"='expense-a'; ROLLBACK;`);
  evidence.checks.push(
    'Signed manual credits accepted; zero, overflow, negative claims, incomplete payment/code/adjustment metadata and invalid calendar dates rejected; legacy negative correction remains possible without rewriting migration history',
  );
  sql(
    `INSERT INTO "ExpenseReceipt" ("id","companyId","expenseId","uploadedById","fileName","contentType","size","objectKey") VALUES ('receipt-a','legacy-a','new-credit','actor-a','receipt.png','image/png',10,'pending-test-object');`,
  );
  assert.match(sql(`UPDATE "ExpenseReceipt" SET "status"='READY' WHERE "id"='receipt-a';`, database, true), /23514/);
  assert.match(
    sql(
      `UPDATE "ExpenseReceipt" SET "status"='READY',"sealedKey"="objectKey","sha256"=repeat('a',64),"completedAt"=now(),"width"=1,"height"=1 WHERE "id"='receipt-a';`,
      database,
      true,
    ),
    /23514/,
  );
  sql(
    `UPDATE "ExpenseReceipt" SET "status"='READY',"sealedKey"='sealed-test-object',"sha256"=repeat('a',64),"completedAt"=now(),"width"=1,"height"=1 WHERE "id"='receipt-a';`,
  );
  assert.match(
    sql(`UPDATE "ExpenseReceipt" SET "contentType"='application/pdf' WHERE "id"='receipt-a';`, database, true),
    /23514/,
  );
  evidence.checks.push(
    'Receipt state requires distinct sealed key, SHA256, completion metadata and MIME-appropriate dimensions/page count',
  );
  sql(
    `INSERT INTO "PayrollBatch" ("id","companyId","actorId","actorName","idempotencyKey","throughDate","cutoffAt","includeTime","userIds","timeEntries","expenseItems","timeCostCents","payableSeconds","expenseCents") VALUES ('batch-a','legacy-a','actor-a','Synthetic administrator','migration-payroll-key','2024-03-10','2024-03-11T04:00:00',false,'["actor-a"]','[]','[]',0,0,50000000000);`,
  );
  assert.equal(sql(`SELECT "expenseCents"::bigint FROM "PayrollBatch" WHERE "id"='batch-a';`), '50000000000');
  for (const value of ['0.5', "'NaN'::float8", "'Infinity'::float8", '9007199254740992'])
    assert.match(
      sql(`UPDATE "PayrollBatch" SET "expenseCents"=${value} WHERE "id"='batch-a';`, database, true),
      /23514/,
    );
  assert.match(sql(`UPDATE "PayrollBatch" SET "timeEntries"='[{}]' WHERE "id"='batch-a';`, database, true), /23514/);
  evidence.checks.push(
    'Payroll aggregates preserve exact50-billion-cent values beyond int32, reject fractions/NaN/infinity/unsafe integers, and reject time rows on expenses-only batches',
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
  const output = resolve(root, 'test-results/evidence/expense-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Expense rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log('PASS: expense, receipt and payroll batch rules; disposable database cleanup verified.');
