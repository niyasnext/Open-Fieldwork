// node --env-file=.env tests/migrations/invoice-collection-closure.mjs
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
const database = `fieldwork_migration_collection_closure_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_collection_closure_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/invoice-collection-closure.mjs',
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
  const invoice = (id, company, client, number) =>
    `('${id}','${company}',${number},'${client}','Fixture ${id}','DRAFT',10000,0,10000,0,CURRENT_TIMESTAMP)`;
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone","currency") VALUES ('co-a','Closure fixture A','Asia/Kolkata','INR'),('co-b','Closure fixture B','Asia/Kolkata','INR');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Office A','x','OFFICE'),('u-b','co-b','b@example.invalid','Office B','x','OFFICE');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP),('client-b','co-b','Client B',CURRENT_TIMESTAMP);
    INSERT INTO "Invoice" ("id","companyId","number","clientId","title","status","subtotalCents","taxCents","totalCents","paidCents","updatedAt") VALUES
      ${[
        ['inv-draft', 1],
        ['inv-issued', 2],
        ['inv-partly', 3],
        ['inv-paid', 4],
        ['inv-baddebt', 5],
        ['inv-later', 6],
      ]
        .map(([id, n]) => invoice(id, 'co-a', 'client-a', n))
        .join(',')}, ${invoice('inv-b', 'co-b', 'client-b', 1)};
    UPDATE "Invoice" SET "status"='ISSUED',"issuedAt"=CURRENT_TIMESTAMP WHERE id IN ('inv-issued','inv-partly','inv-paid','inv-baddebt','inv-later','inv-b');
    INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey") VALUES ('pay-partly','co-a','inv-partly',4000,'CASH','pay-partly-key'), ('pay-paid','co-a','inv-paid',10000,'CASH','pay-paid-key');
    UPDATE "Invoice" SET "paidCents"=4000,"status"='PARTIALLY_PAID' WHERE id='inv-partly';
    UPDATE "Invoice" SET "paidCents"=10000,"status"='PAID' WHERE id='inv-paid';
    UPDATE "Invoice" SET "status"='BAD_DEBT',"badDebtAt"=CURRENT_TIMESTAMP,"badDebtCents"=10000,"badDebtReason"='Client closed their business' WHERE id='inv-baddebt';
    COMMIT;`);

  const close = (
    id,
    invoiceId,
    company = 'co-a',
    user = 'u-a',
    reason = 'Client disputes the visit; handled by phone',
  ) =>
    `INSERT INTO "InvoiceCollectionClosure" (id,"companyId","invoiceId",reason,"closedById") VALUES ('${id}','${company}','${invoiceId}',${quote(reason)},'${user}');`;
  // Close, reopen and close again: two rows, one open; a partly paid invoice too.
  sql(`BEGIN; ${close('c-1', 'inv-issued')} COMMIT;`);
  sql(
    `BEGIN; UPDATE "InvoiceCollectionClosure" SET "reopenedAt"=CURRENT_TIMESTAMP,"reopenedById"='u-a',"reopenReason"='Client asked for a new copy' WHERE id='c-1'; COMMIT;`,
  );
  sql(`BEGIN; ${close('c-2', 'inv-issued')} ${close('c-3', 'inv-partly')} ${close('c-later', 'inv-later')} COMMIT;`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "invoiceId", "reopenedAt" IS NULL) ORDER BY id) FROM "InvoiceCollectionClosure";`,
    ),
    [
      ['c-1', 'inv-issued', false],
      ['c-2', 'inv-issued', true],
      ['c-3', 'inv-partly', true],
      ['c-later', 'inv-later', true],
    ],
  );
  evidence.checks.push(
    'An issued invoice is closed, reopened with a reason and closed again (its history kept as two rows); a partly paid invoice is closed',
  );
  // A genuine later payment on a closed invoice is recorded as usual; the closure stays as history and the invoice is paid.
  sql(
    `BEGIN; INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey") VALUES ('pay-later','co-a','inv-later',10000,'BANK_TRANSFER','pay-later-key'); UPDATE "Invoice" SET "paidCents"=10000,"status"='PAID' WHERE id='inv-later'; COMMIT;`,
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array(i.status, i."paidCents", c."reopenedAt" IS NULL) FROM "Invoice" i JOIN "InvoiceCollectionClosure" c ON c."invoiceId"=i.id WHERE i.id='inv-later';`,
    ),
    ['PAID', 10000, true],
  );
  evidence.checks.push('A later payment on a closed invoice is recorded and settles it; the closure row is unchanged');

  const rejected = [];
  const reject = (label, statement, constraint) => {
    let output;
    try {
      output = sql(`BEGIN; ${statement} COMMIT;`, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(new RegExp(constraint).test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject('closing a draft', close('x1', 'inv-draft'), 'InvoiceCollectionClosure_invoice');
  reject('closing a paid invoice', close('x2', 'inv-paid'), 'InvoiceCollectionClosure_invoice');
  reject('closing a bad-debt invoice', close('x3', 'inv-baddebt'), 'InvoiceCollectionClosure_invoice');
  reject('a second open closure', close('x4', 'inv-issued'), 'InvoiceCollectionClosure_one_open_key|23505');
  reject("another company's invoice", close('x5', 'inv-b', 'co-a'), 'InvoiceCollectionClosure_scope');
  reject(
    'closed by a person of another company',
    close('x6', 'inv-b', 'co-b', 'u-a'),
    'InvoiceCollectionClosure_scope',
  );
  reject('an empty reason', close('x7', 'inv-b', 'co-b', 'u-b', '   '), 'InvoiceCollectionClosure_record_check');
  reject(
    'a reason with surrounding spaces',
    close('x8', 'inv-b', 'co-b', 'u-b', ' Disputed '),
    'InvoiceCollectionClosure_record_check',
  );
  reject(
    'a reason over 500 characters',
    close('x9', 'inv-b', 'co-b', 'u-b', 'x'.repeat(501)),
    'InvoiceCollectionClosure_record_check',
  );
  reject(
    'a closure inserted already reopened',
    `INSERT INTO "InvoiceCollectionClosure" (id,"companyId","invoiceId",reason,"closedById","reopenedAt","reopenedById") VALUES ('x10','co-b','inv-b','Disputed','u-b',CURRENT_TIMESTAMP,'u-b');`,
    'InvoiceCollectionClosure_append_only',
  );
  reject(
    'reopening twice',
    `UPDATE "InvoiceCollectionClosure" SET "reopenedAt"=CURRENT_TIMESTAMP + interval '1 minute' WHERE id='c-1';`,
    'InvoiceCollectionClosure_append_only',
  );
  reject(
    'changing the reason',
    `UPDATE "InvoiceCollectionClosure" SET reason='Something else' WHERE id='c-2';`,
    'InvoiceCollectionClosure_append_only',
  );
  reject(
    'moving a closure to another invoice',
    `UPDATE "InvoiceCollectionClosure" SET "invoiceId"='inv-partly',"reopenedAt"=CURRENT_TIMESTAMP,"reopenedById"='u-a' WHERE id='c-2';`,
    'InvoiceCollectionClosure_append_only',
  );
  reject(
    'reopened by a person of another company',
    `UPDATE "InvoiceCollectionClosure" SET "reopenedAt"=CURRENT_TIMESTAMP,"reopenedById"='u-b' WHERE id='c-2';`,
    'InvoiceCollectionClosure_scope',
  );
  reject(
    'reopened without who',
    `UPDATE "InvoiceCollectionClosure" SET "reopenedAt"=CURRENT_TIMESTAMP WHERE id='c-2';`,
    'InvoiceCollectionClosure_record_check|InvoiceCollectionClosure_scope',
  );
  reject(
    'reopened before it was closed',
    `UPDATE "InvoiceCollectionClosure" SET "reopenedAt"="closedAt" - interval '1 day',"reopenedById"='u-a' WHERE id='c-2';`,
    'InvoiceCollectionClosure_record_check',
  );
  reject(
    'an empty reopen reason',
    `UPDATE "InvoiceCollectionClosure" SET "reopenedAt"=CURRENT_TIMESTAMP,"reopenedById"='u-a',"reopenReason"='' WHERE id='c-2';`,
    'InvoiceCollectionClosure_record_check',
  );
  reject(
    'deleting a closure',
    `DELETE FROM "InvoiceCollectionClosure" WHERE id='c-1';`,
    'InvoiceCollectionClosure_append_only',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, reason, "reopenedAt" IS NULL) ORDER BY id) FROM "InvoiceCollectionClosure";`,
    ),
    [
      ['c-1', 'Client disputes the visit; handled by phone', false],
      ['c-2', 'Client disputes the visit; handled by phone', true],
      ['c-3', 'Client disputes the visit; handled by phone', true],
      ['c-later', 'Client disputes the visit; handled by phone', true],
    ],
    'refused changes leave the rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(`${rejected.length} mutations rejected: ${rejected.map((row) => row.label).join('; ')}`);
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
  const output = resolve(root, 'test-results/evidence/invoice-collection-closure-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Invoice collection closure rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
