// node --env-file=.env tests/migrations/invoice-state-guard.mjs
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
const database = `fieldwork_migration_invoicestate_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_invoicestate_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/invoice-state-guard.mjs',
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
  const invoice = (id, number, title, status, total, paid, issued, extra = 'null,null,null,null,null') =>
    `('${id}','co-a',${number},'client-a','${title}','${status}',${total},0,0,0,${total},${paid},${issued ? "'2026-10-14T07:30:00.000'" : 'null'},${extra},'2026-10-15T07:30:00.000')`;
  // These rows start in a later state, which the triggers refuse; they rest during this one statement.
  sql(`SET session_replication_role = replica;
    BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Invoice state fixture A','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123');
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","discountCents","taxBps","taxCents","totalCents","paidCents","issuedAt","voidedAt","voidReason","badDebtAt","badDebtCents","badDebtReason","updatedAt") VALUES
      ${[
        invoice('inv-draft', 1, 'Draft', 'DRAFT', 10000, 0, false),
        invoice('inv-draft2', 2, 'Draft to void', 'DRAFT', 10000, 0, false),
        invoice('inv-zero', 3, 'Zero draft', 'DRAFT', 0, 0, false),
        invoice('inv-issued', 4, 'Issued', 'ISSUED', 10000, 0, true),
        invoice('inv-issued2', 5, 'Issued for bad debt', 'ISSUED', 10000, 0, true),
        invoice('inv-partial', 6, 'Partly paid', 'PARTIALLY_PAID', 10000, 2500, true),
        invoice('inv-paid', 7, 'Paid', 'PAID', 3000, 3000, true),
        invoice('inv-paid0', 8, 'Zero total', 'PAID', 0, 0, true),
        invoice('inv-bad', 9, 'Bad debt', 'BAD_DEBT', 10000, 0, true, "null,null,'2026-10-15T07:00:00.000',10000,null"),
        invoice(
          'inv-bad-partial',
          10,
          'Bad debt after a payment',
          'BAD_DEBT',
          10000,
          4000,
          true,
          "null,null,'2026-10-15T07:00:00.000',6000,'Client closed'",
        ),
        invoice('inv-void', 11, 'Voided draft', 'VOID', 4000, 0, false),
      ].join(',\n      ')};
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey","createdAt") VALUES
      ('pay-partial','co-a','inv-partial',2500,'CASH','historical-partial','2026-10-14T08:00:00.000'),
      ('pay-paid','co-a','inv-paid',3000,'CHECK','historical-paid','2026-10-14T08:00:00.000'),
      ('pay-bad','co-a','inv-bad-partial',4000,'CASH','historical-bad','2026-10-14T08:00:00.000');
    COMMIT;`);
  const statuses = () => data(`SELECT jsonb_object_agg(id, status) FROM "Invoice";`);
  sql(`BEGIN;
    UPDATE "Invoice" SET status='ISSUED', "issuedAt"=now() WHERE id='inv-draft';
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey") VALUES ('pay-1','co-a','inv-draft',4000,'CASH','new-1');
    UPDATE "Invoice" SET status='PARTIALLY_PAID', "paidCents"=4000 WHERE id='inv-draft';
    INSERT INTO "Payment" (id,"companyId","invoiceId","amountCents",method,"idempotencyKey") VALUES ('pay-2','co-a','inv-draft',6000,'CASH','new-2');
    UPDATE "Invoice" SET status='PAID', "paidCents"=10000 WHERE id='inv-draft';
    UPDATE "Invoice" SET status='VOID', "voidedAt"=now(), "voidReason"='DUPLICATE' WHERE id IN ('inv-draft2','inv-issued');
    UPDATE "Invoice" SET status='PAID', "issuedAt"=now() WHERE id='inv-zero';
    UPDATE "Invoice" SET status='BAD_DEBT', "badDebtAt"=now(), "badDebtCents"=10000 WHERE id='inv-issued2';
    UPDATE "Invoice" SET status='ISSUED', "badDebtAt"=null, "badDebtCents"=null WHERE id='inv-bad';
    UPDATE "Invoice" SET status='PARTIALLY_PAID', "badDebtAt"=null, "badDebtCents"=null, "badDebtReason"=null WHERE id='inv-bad-partial';
    UPDATE "Invoice" SET title='Renamed while paid' WHERE id='inv-paid';
    COMMIT;
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('inv-new','co-a',12,'client-a','New draft',500,0,500,now());`);
  const allowed = {
    'inv-draft': 'PAID',
    'inv-draft2': 'VOID',
    'inv-zero': 'PAID',
    'inv-issued': 'VOID',
    'inv-issued2': 'BAD_DEBT',
    'inv-partial': 'PARTIALLY_PAID',
    'inv-paid': 'PAID',
    'inv-paid0': 'PAID',
    'inv-bad': 'ISSUED',
    'inv-bad-partial': 'PARTIALLY_PAID',
    'inv-void': 'VOID',
    'inv-new': 'DRAFT',
  };
  assert.deepEqual(statuses(), allowed);
  evidence.checks.push(
    'Allowed moves succeed: send, part and full payment, voiding a draft and an issued invoice, sending a zero-total draft as paid, bad debt and reopening to awaiting payment or partially paid, a non-status edit of a paid invoice, and a new draft',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a new invoice starts as a draft',
    `INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","issuedAt","updatedAt") VALUES ('x1','co-a',13,'client-a','Born issued','ISSUED',500,0,500,now(),now());`,
    'Invoice_status_transition_check',
  );
  reject(
    'nothing returns to draft',
    `UPDATE "Invoice" SET status='DRAFT', "issuedAt"=null WHERE id='inv-bad';`,
    'Invoice_status_transition_check',
  );
  reject(
    'a voided invoice stays void',
    `UPDATE "Invoice" SET status='ISSUED', "issuedAt"=now(), "voidedAt"=null, "voidReason"=null WHERE id='inv-void';`,
    'Invoice_status_transition_check',
  );
  reject(
    'bad debt is reopened before payment',
    `UPDATE "Invoice" SET status='PAID', "paidCents"=10000, "badDebtAt"=null, "badDebtCents"=null WHERE id='inv-issued2';`,
    'Invoice_status_transition_check',
  );
  reject(
    'a paid invoice has no balance to write off',
    `UPDATE "Invoice" SET status='BAD_DEBT', "badDebtAt"=now(), "badDebtCents"=1 WHERE id='inv-paid';`,
    'Invoice_status_transition_check',
  );
  reject(
    'a draft is not written off',
    `UPDATE "Invoice" SET status='BAD_DEBT', "issuedAt"=now(), "badDebtAt"=now(), "badDebtCents"=500 WHERE id='inv-new';`,
    'Invoice_status_transition_check',
  );
  reject(
    'a draft is unsent',
    `UPDATE "Invoice" SET "issuedAt"=now() WHERE id='inv-new';`,
    'Invoice_status_amount_check',
  );
  reject(
    'an issued invoice needs a sent date',
    `UPDATE "Invoice" SET status='ISSUED' WHERE id='inv-new';`,
    'Invoice_status_amount_check',
  );
  reject(
    'a zero total is paid when sent',
    `BEGIN; INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('x2','co-a',14,'client-a','Zero',0,0,0,now()); UPDATE "Invoice" SET status='ISSUED', "issuedAt"=now() WHERE id='x2'; COMMIT;`,
    'Invoice_status_amount_check',
  );
  reject(
    'paid means settled in full',
    `UPDATE "Invoice" SET status='PAID' WHERE id='inv-bad';`,
    'Invoice_status_amount_check',
  );
  reject(
    'partially paid needs a payment',
    `UPDATE "Invoice" SET status='PARTIALLY_PAID' WHERE id='inv-bad';`,
    'Invoice_status_amount_check',
  );
  reject(
    'awaiting payment means nothing paid',
    `UPDATE "Invoice" SET status='ISSUED' WHERE id='inv-partial';`,
    'Invoice_status_amount_check',
  );
  reject(
    'a paid invoice keeps its total',
    `UPDATE "Invoice" SET "subtotalCents"=4000, "totalCents"=4000 WHERE id='inv-paid';`,
    'Invoice_status_amount_check',
  );
  reject(
    'a voided invoice holds no payments',
    `UPDATE "Invoice" SET status='VOID', "voidedAt"=now(), "voidReason"='DUPLICATE' WHERE id='inv-partial';`,
    'Invoice_status_amount_check',
  );
  assert.deepEqual(statuses(), allowed, 'Rejected statements leave rows unchanged');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid inserts, transitions and status/amount combinations rejected by the named check and trigger; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/invoice-state-guard-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Invoice state rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
