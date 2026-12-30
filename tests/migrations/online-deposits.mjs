// node --env-file=.env tests/migrations/online-deposits.mjs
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
const database = `fieldwork_migration_online_deposits_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_online_deposits_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/online-deposits.mjs',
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
  const row = (id, extra = {}) => {
    const values = {
      id,
      companyId: 'co-a',
      invoiceId: 'inv-a',
      clientId: 'client-a',
      provider: 'simulated',
      sessionId: `sim_${id}_session`,
      amountCents: 10000,
      currency: 'INR',
      status: 'PENDING',
      expiresAt: 'CURRENT_TIMESTAMP',
      updatedAt: 'CURRENT_TIMESTAMP',
      ...extra,
    };
    const columns = Object.keys(values),
      literal = (value) =>
        value === null
          ? 'NULL'
          : value === 'CURRENT_TIMESTAMP'
            ? value
            : typeof value === 'number'
              ? String(value)
              : quote(value);
    return `INSERT INTO "OnlinePayment" (${columns.map((column) => `"${column}"`).join(',')}) VALUES (${columns.map((column) => literal(values[column])).join(',')});`;
  };
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone","currency") VALUES ('co-a','Online deposit fixture','Asia/Kolkata','INR'), ('co-b','Other fixture','Asia/Dubai','AED');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP), ('client-a2','co-a','Client A2',CURRENT_TIMESTAMP), ('client-b','co-b','Client B',CURRENT_TIMESTAMP);
    INSERT INTO "Invoice" ("id","companyId","number","clientId","title","status","subtotalCents","taxCents","totalCents","paidCents","updatedAt") VALUES
      ('inv-a','co-a',1,'client-a','Lawn','DRAFT',10000,0,10000,0,CURRENT_TIMESTAMP), ('inv-a2','co-a',2,'client-a','Hedges','DRAFT',8000,0,8000,0,CURRENT_TIMESTAMP);
    UPDATE "Invoice" SET "status"='ISSUED',"issuedAt"=CURRENT_TIMESTAMP;
    INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey","reference") VALUES ('pay-online','co-a','inv-a2',8000,'CARD','online:op-paid','Paid online');
    UPDATE "Invoice" SET "paidCents"=8000,"status"='PAID' WHERE id='inv-a2';
    ${row('op-pending')}
    ${row('op-paid', { invoiceId: 'inv-a2', amountCents: 8000, status: 'SUCCEEDED', paymentId: 'pay-online', method: 'CARD', completedAt: 'CURRENT_TIMESTAMP' })}
    ${row('op-review', { status: 'REVIEW', reviewReason: 'BALANCE_CHANGED', completedAt: 'CURRENT_TIMESTAMP' })}
    ${row('op-failed', { status: 'FAILED', failureCode: 'CARD_DECLINED', completedAt: 'CURRENT_TIMESTAMP' })}
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","depositKind","depositValue","depositCents","sentAt","approvedAt","updatedAt") VALUES
      ('q-a','co-a',1,'client-a','Approved','DRAFT',20000,0,20000,'FIXED',5000,5000,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
      ('q-a2','co-a',2,'client-a2','Other client','DRAFT',9000,0,9000,'NONE',0,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","totalCents",position) VALUES ('l-a','q-a','Item',1,20000,20000,0), ('l-a2','q-a2','Item',1,9000,9000,0);
    UPDATE "Quote" SET status='AWAITING_RESPONSE';
    UPDATE "Quote" SET status='APPROVED';
    COMMIT;`);
  const quoteRow = (id, extra = {}) => row(id, { invoiceId: null, quoteId: 'q-a', amountCents: 5000, ...extra });
  sql(`BEGIN;
    ${quoteRow('qp-pending')}
    INSERT INTO "Deposit" ("id","companyId","clientId","quoteId","amountCents","method","reference","receivedAt","idempotencyKey") VALUES ('dep-online','co-a','client-a','q-a',5000,'CARD','Paid online','2026-10-20T00:00:00Z','online:qp-paid');
    ${quoteRow('qp-paid', { status: 'SUCCEEDED', depositId: 'dep-online', method: 'CARD', completedAt: 'CURRENT_TIMESTAMP' })}
    ${quoteRow('qp-review', { status: 'REVIEW', reviewReason: 'DEPOSIT_CHANGED', completedAt: 'CURRENT_TIMESTAMP' })}
    COMMIT;`);
  sql(`UPDATE "OnlinePayment" SET status='CANCELED', "completedAt"=CURRENT_TIMESTAMP WHERE id='qp-pending';`);
  evidence.checks.push(
    'Quote deposit online payments are stored pending, paid with their card deposit, in review and cancelled',
  );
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
  // The guard (a BEFORE trigger) finds no invoice or quote before the check runs; either refusal is right.
  reject(
    'neither an invoice nor a quote',
    row('x1', { invoiceId: null }),
    'OnlinePayment_guard|OnlinePayment_target_check',
  );
  reject('both an invoice and a quote', row('x2', { quoteId: 'q-a' }), 'OnlinePayment_target_check');
  reject(
    'a deposit on an invoice payment',
    `INSERT INTO "Deposit" ("id","companyId","clientId","quoteId","amountCents","method","receivedAt","idempotencyKey") VALUES ('dep-x3','co-a','client-a','q-a',100,'CARD',CURRENT_TIMESTAMP,'dep-x3-key'); ${row('x3', { status: 'SUCCEEDED', depositId: 'dep-x3', amountCents: 100, completedAt: 'CURRENT_TIMESTAMP' })}`,
    'OnlinePayment_guard|OnlinePayment_target_check',
  );
  reject(
    'a payment on a quote deposit',
    quoteRow('x4', {
      status: 'SUCCEEDED',
      paymentId: 'pay-online',
      amountCents: 8000,
      completedAt: 'CURRENT_TIMESTAMP',
    }),
    'OnlinePayment_guard|OnlinePayment_target_check',
  );
  reject(
    'paid without its deposit',
    quoteRow('x5', { status: 'SUCCEEDED', completedAt: 'CURRENT_TIMESTAMP' }),
    'OnlinePayment_state_check',
  );
  reject(
    'a deposit for another amount',
    `INSERT INTO "Deposit" ("id","companyId","clientId","quoteId","amountCents","method","receivedAt","idempotencyKey") VALUES ('dep-x6','co-a','client-a','q-a',4000,'CARD',CURRENT_TIMESTAMP,'dep-x6-key'); ${quoteRow('x6', { status: 'SUCCEEDED', depositId: 'dep-x6', completedAt: 'CURRENT_TIMESTAMP' })}`,
    'OnlinePayment_guard',
  );
  reject(
    'a cash deposit',
    `INSERT INTO "Deposit" ("id","companyId","clientId","quoteId","amountCents","method","receivedAt","idempotencyKey") VALUES ('dep-x7','co-a','client-a','q-a',5000,'CASH',CURRENT_TIMESTAMP,'dep-x7-key'); ${quoteRow('x7', { status: 'SUCCEEDED', depositId: 'dep-x7', completedAt: 'CURRENT_TIMESTAMP' })}`,
    'OnlinePayment_guard|Deposit_balance_check',
  );
  reject(
    'a deposit as client credit (no quote)',
    `INSERT INTO "Deposit" ("id","companyId","clientId","amountCents","method","receivedAt","idempotencyKey") VALUES ('dep-x8','co-a','client-a',5000,'CARD',CURRENT_TIMESTAMP,'dep-x8-key'); ${quoteRow('x8', { status: 'SUCCEEDED', depositId: 'dep-x8', completedAt: 'CURRENT_TIMESTAMP' })}`,
    'OnlinePayment_guard',
  );
  reject(
    'the same deposit twice',
    quoteRow('x9', { status: 'SUCCEEDED', depositId: 'dep-online', completedAt: 'CURRENT_TIMESTAMP' }),
    'OnlinePayment_depositId_key',
  );
  reject("another client's quote", quoteRow('x10', { quoteId: 'q-a2', amountCents: 100 }), 'OnlinePayment_guard');
  reject(
    'a quote changed to another',
    `UPDATE "OnlinePayment" SET "quoteId"='q-a2', "clientId"='client-a2' WHERE id='qp-review';`,
    'OnlinePayment_guard',
  );
  reject(
    'an invoice payment turned into a quote one',
    `UPDATE "OnlinePayment" SET "invoiceId"=NULL, "quoteId"='q-a' WHERE id='op-pending';`,
    'OnlinePayment_guard',
  );
  reject(
    'a finished deposit payment changed',
    `UPDATE "OnlinePayment" SET "depositId"=NULL, status='REVIEW', "reviewReason"='X' WHERE id='qp-paid';`,
    'OnlinePayment_guard',
  );
  reject('a deleted quote deposit payment', `DELETE FROM "OnlinePayment" WHERE id='qp-review';`, 'OnlinePayment_keep');
  // An invoice online payment still pays an invoice, as before.
  sql(
    `BEGIN; INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey","reference") VALUES ('pay-online-2','co-a','inv-a',10000,'CARD','online:op-pending','Paid online'); UPDATE "Invoice" SET "paidCents"=10000,"status"='PAID' WHERE id='inv-a'; UPDATE "OnlinePayment" SET status='SUCCEEDED', "paymentId"='pay-online-2', method='CARD', "completedAt"=CURRENT_TIMESTAMP WHERE id='op-pending'; COMMIT;`,
  );
  evidence.checks.push('A pending invoice online payment still completes with its card payment');
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, status, "invoiceId", "quoteId", "paymentId", "depositId") ORDER BY id) FROM "OnlinePayment";`,
    ),
    [
      ['op-failed', 'FAILED', 'inv-a', null, null, null],
      ['op-paid', 'SUCCEEDED', 'inv-a2', null, 'pay-online', null],
      ['op-pending', 'SUCCEEDED', 'inv-a', null, 'pay-online-2', null],
      ['op-review', 'REVIEW', 'inv-a', null, null, null],
      ['qp-paid', 'SUCCEEDED', null, 'q-a', null, 'dep-online'],
      ['qp-pending', 'CANCELED', null, 'q-a', null, null],
      ['qp-review', 'REVIEW', null, 'q-a', null, null],
    ],
    'refused changes leave the rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: no target or two, a deposit on an invoice payment or a payment on a quote one, paid without its deposit, a deposit of another amount, method or with no quote, one deposit twice, another client's quote, changed targets, a changed finished row and a deletion`,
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
  const output = resolve(root, 'test-results/evidence/online-deposits-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Online deposits rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
