// node --env-file=.env tests/migrations/online-payments.mjs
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
const database = `fieldwork_migration_online_pay_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_online_pay_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/online-payments.mjs',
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
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone","currency") VALUES ('co-a','Online fixture','Asia/Kolkata','INR'), ('co-b','Other fixture','Asia/Dubai','AED');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP), ('client-a2','co-a','Client A2',CURRENT_TIMESTAMP), ('client-b','co-b','Client B',CURRENT_TIMESTAMP);
    -- New invoices start as drafts and are issued (and paid) by updates, as the application does.
    INSERT INTO "Invoice" ("id","companyId","number","clientId","title","status","subtotalCents","taxCents","totalCents","paidCents","updatedAt") VALUES
      ('inv-a','co-a',1,'client-a','Lawn','DRAFT',10000,0,10000,0,CURRENT_TIMESTAMP),
      ('inv-a2','co-a',2,'client-a','Hedges','DRAFT',8000,0,8000,0,CURRENT_TIMESTAMP),
      ('inv-b','co-b',1,'client-b','Pool','DRAFT',5000,0,5000,0,CURRENT_TIMESTAMP);
    UPDATE "Invoice" SET "status"='ISSUED',"issuedAt"=CURRENT_TIMESTAMP;
    INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey") VALUES ('pay-offline','co-a','inv-a2',3000,'CASH','offline-1');
    UPDATE "Invoice" SET "paidCents"=3000,"status"='PARTIALLY_PAID' WHERE id='inv-a2';
    COMMIT;`);
  assert.equal(
    sql(`SELECT count(*) FROM "Company" WHERE "acceptOnlinePayments";`),
    '0',
    'online payments start off for a company',
  );
  evidence.checks.push('Online payments start off for a company');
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
    ${row('op-pending')}
    INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey","reference") VALUES ('pay-online','co-a','inv-a2',5000,'CARD','online:op-paid','Paid online');
    UPDATE "Invoice" SET "paidCents"=8000,"status"='PAID' WHERE id='inv-a2';
    ${row('op-paid', { invoiceId: 'inv-a2', amountCents: 5000, status: 'SUCCEEDED', paymentId: 'pay-online', method: 'CARD', providerPaymentId: 'simpay_1', completedAt: 'CURRENT_TIMESTAMP' })}
    ${row('op-review', { status: 'REVIEW', reviewReason: 'BALANCE_CHANGED', method: 'CARD', completedAt: 'CURRENT_TIMESTAMP' })}
    ${row('op-failed', { status: 'FAILED', failureCode: 'CARD_DECLINED', completedAt: 'CURRENT_TIMESTAMP' })}
    ${row('op-canceled', { status: 'CANCELED', completedAt: 'CURRENT_TIMESTAMP' })}
    ${row('op-expired', { status: 'EXPIRED', completedAt: 'CURRENT_TIMESTAMP' })}
    INSERT INTO "PaymentProviderEvent" ("id","provider","eventId","type","onlinePaymentId","outcome","payloadSha256") VALUES ('ev-1','simulated','simevt_1','checkout.succeeded','op-paid','APPLIED','${'a'.repeat(64)}'), ('ev-2','simulated','simevt_2','checkout.succeeded',NULL,'UNKNOWN_SESSION','${'b'.repeat(64)}');
    COMMIT;`);
  sql(
    `UPDATE "OnlinePayment" SET "status"='FAILED',"failureCode"='CARD_DECLINED',"completedAt"=CURRENT_TIMESTAMP WHERE id='op-pending';`,
  );
  sql(
    `INSERT INTO "OnlinePayment" ("id","companyId","invoiceId","clientId","provider","sessionId","amountCents","currency","expiresAt","updatedAt") VALUES ('op-pending2','co-a','inv-a','client-a','simulated','sim_pending2_session',10000,'INR',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);`,
  );
  evidence.checks.push(
    'Pending, succeeded (with its card payment on the same invoice and amount), review, failed, canceled and expired online payments and provider events are stored, and a pending one can finish',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    // One transaction, so a helper row (a payment) is judged with the row under test, as the application writes them.
    let output;
    try {
      output = sql(`BEGIN; ${statement} COMMIT;`, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(new RegExp(constraint).test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      constraint: output.match(new RegExp(constraint))?.[0] ?? null,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  };
  const state = 'OnlinePayment_state_check',
    guard = 'OnlinePayment_guard';
  reject('an unknown status', row('x1', { status: 'PAID' }), state);
  reject('no amount', row('x2', { amountCents: 0 }), state);
  reject('a currency that is not three capitals', row('x3', { currency: 'inr' }), state);
  reject('an unknown provider name', row('x4', { provider: 'Stripe!' }), state);
  reject(
    'a succeeded payment without its payment',
    row('x5', { status: 'SUCCEEDED', completedAt: 'CURRENT_TIMESTAMP' }),
    state,
  );
  // A matching card payment, so that only the state rule refuses it.
  reject(
    'a pending payment with a payment',
    `INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey") VALUES ('pay-x6','co-a','inv-a',10000,'CARD','x6'); ${row('x6', { paymentId: 'pay-x6' })}`,
    state,
  );
  reject('a pending payment that is finished', row('x7', { completedAt: 'CURRENT_TIMESTAMP' }), state);
  reject('a finished payment without a time', row('x8', { status: 'CANCELED' }), state);
  reject('a review without a reason', row('x9', { status: 'REVIEW', completedAt: 'CURRENT_TIMESTAMP' }), state);
  reject(
    'a failure code on a canceled payment',
    row('x10', { status: 'CANCELED', failureCode: 'X', completedAt: 'CURRENT_TIMESTAMP' }),
    state,
  );
  reject('a review reason on a pending payment', row('x11', { reviewReason: 'BALANCE_CHANGED' }), state);
  reject("another company's invoice", row('x12', { companyId: 'co-b' }), guard);
  reject("a client who is not the invoice's", row('x13', { clientId: 'client-a2' }), guard);
  reject(
    'a payment on another invoice',
    `INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey") VALUES ('pay-x14','co-a','inv-a2',10000,'CARD','x14'); ${row('x14', { status: 'SUCCEEDED', paymentId: 'pay-x14', completedAt: 'CURRENT_TIMESTAMP' })}`,
    guard,
  );
  reject(
    'a payment of another amount',
    `INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey") VALUES ('pay-x15','co-a','inv-a',9000,'CARD','x15'); ${row('x15', { status: 'SUCCEEDED', paymentId: 'pay-x15', completedAt: 'CURRENT_TIMESTAMP' })}`,
    guard,
  );
  reject(
    'a payment that is not by card',
    `INSERT INTO "Payment" ("id","companyId","invoiceId","amountCents","method","idempotencyKey") VALUES ('pay-x16','co-a','inv-a',10000,'CASH','x16'); ${row('x16', { status: 'SUCCEEDED', paymentId: 'pay-x16', completedAt: 'CURRENT_TIMESTAMP' })}`,
    guard,
  );
  reject('a changed amount', `UPDATE "OnlinePayment" SET "amountCents"=9999 WHERE id='op-pending2';`, guard);
  reject(
    'a changed session',
    `UPDATE "OnlinePayment" SET "sessionId"='sim_other_session' WHERE id='op-pending2';`,
    guard,
  );
  reject(
    'a finished payment reopened',
    `UPDATE "OnlinePayment" SET "status"='PENDING',"completedAt"=NULL,"failureCode"=NULL WHERE id='op-failed';`,
    guard,
  );
  reject(
    'a failure turned into a review',
    `UPDATE "OnlinePayment" SET "status"='REVIEW',"reviewReason"='BALANCE_CHANGED',"failureCode"=NULL WHERE id='op-failed';`,
    guard,
  );
  reject(
    'a succeeded payment unlinked',
    `UPDATE "OnlinePayment" SET "paymentId"=NULL,"status"='CANCELED' WHERE id='op-paid';`,
    guard,
  );
  reject('a deleted online payment', `DELETE FROM "OnlinePayment" WHERE id='op-expired';`, 'OnlinePayment_keep');
  reject(
    'the same provider session twice',
    row('x17', { sessionId: 'sim_op-pending2_session'.replace('op-pending2', 'pending2') }),
    'OnlinePayment_provider_sessionId_key',
  );
  reject(
    'the same provider event twice',
    `INSERT INTO "PaymentProviderEvent" ("id","provider","eventId","type","outcome","payloadSha256") VALUES ('ev-x','simulated','simevt_1','checkout.succeeded','IGNORED','${'c'.repeat(64)}');`,
    'PaymentProviderEvent_provider_eventId_key',
  );
  reject(
    'an event with an unknown outcome',
    `INSERT INTO "PaymentProviderEvent" ("id","provider","eventId","type","outcome","payloadSha256") VALUES ('ev-y','simulated','simevt_9','checkout.succeeded','DONE','${'d'.repeat(64)}');`,
    'PaymentProviderEvent_check',
  );
  reject(
    'an event without a proper digest',
    `INSERT INTO "PaymentProviderEvent" ("id","provider","eventId","type","outcome","payloadSha256") VALUES ('ev-z','simulated','simevt_10','checkout.succeeded','IGNORED','not-a-digest');`,
    'PaymentProviderEvent_check',
  );
  reject(
    'a payment that an online payment records, deleted',
    `DELETE FROM "Payment" WHERE id='pay-online';`,
    'OnlinePayment_paymentId_fkey',
  );
  assert.deepEqual(
    data(`SELECT jsonb_agg(jsonb_build_array(id, status) ORDER BY id) FROM "OnlinePayment";`),
    [
      ['op-canceled', 'CANCELED'],
      ['op-expired', 'EXPIRED'],
      ['op-failed', 'FAILED'],
      ['op-paid', 'SUCCEEDED'],
      ['op-pending', 'FAILED'],
      ['op-pending2', 'PENDING'],
      ['op-review', 'REVIEW'],
    ],
    'refused changes leave the rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: unknown states, amounts, currencies and providers; payment links out of step with the state; finish times and reasons out of step; another company's invoice or a client not the invoice's; a payment on another invoice, of another amount or not by card; changing an online payment's amount or session, or a finished one; deleting one or its payment; and duplicate sessions and events`,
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
  const output = resolve(root, 'test-results/evidence/online-payments-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Online payments rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
