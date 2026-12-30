// node --env-file=.env tests/migrations/quote-payment-schedules.mjs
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
const database = `fieldwork_migration_qschedule_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_qschedule_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/quote-payment-schedules.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-16T07:00:00.000'";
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
  // Quotes walk DRAFT → AWAITING_RESPONSE → APPROVED (migration026); items are added while they are drafts.
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Quote schedule fixture A','Asia/Kolkata'),('co-b','Quote schedule fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('seller-a','co-a','seller-a@example.invalid','Seller A','x','OFFICE');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","depositKind","depositValue","depositCents","updatedAt") VALUES
      ('q-draft','co-a',1,'client-a','Draft',10000,0,10000,'NONE',0,0,${at}),
      ('q-single','co-a',4,'client-a','Single',10000,0,10000,'NONE',0,0,${at}),
      ('q-awaiting','co-a',2,'client-a','Awaiting',10000,0,10000,'NONE',0,0,${at}),
      ('q-approved','co-a',3,'client-a','Approved',10000,0,10000,'PERCENT',2500,2500,${at}),
      ('q-other','co-b',1,'client-b','Other company',10000,0,10000,'NONE',0,0,${at});
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents",optional,selected,"totalCents",position) VALUES
      ('l-draft','q-draft','Item',1,10000,0,false,true,10000,0),('l-single','q-single','Item',1,10000,0,false,true,10000,0),('l-awaiting','q-awaiting','Item',1,10000,0,false,true,10000,0),
      ('l-approved','q-approved','Item',1,10000,0,false,true,10000,0),('l-other','q-other','Item',1,10000,0,false,true,10000,0);
    UPDATE "Quote" SET status='AWAITING_RESPONSE', "sentAt"=${at} WHERE id IN ('q-awaiting','q-approved');
    UPDATE "Quote" SET status='APPROVED', "approvedAt"=${at} WHERE id='q-approved';
    INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") VALUES ('qv-1','co-a','q-approved',1,'{"totalCents":10000}',${at},'STAFF_RECORDED','seller-a');
    COMMIT;`);
  const installment = (id, quoteId, position, kind, value, description = 'Payment', company = 'co-a') =>
    `INSERT INTO "QuoteInstallment" (id,"companyId","quoteId",position,description,kind,value) VALUES (${quote(id)},${quote(company)},${quote(quoteId)},${position},${quote(description)},${quote(kind)},${value});`;
  // 25% deposit (the required deposit), 25% progress, 50% final.
  sql(`BEGIN;
    ${installment('qi-1', 'q-draft', 1, 'PERCENT', 2500, 'Deposit')}
    ${installment('qi-2', 'q-draft', 2, 'PERCENT', 2500, 'Progress payment')}
    ${installment('qi-3', 'q-draft', 3, 'PERCENT', 5000, 'Final payment')}
    UPDATE "Quote" SET "scheduleDeposit"=true, "depositKind"='PERCENT', "depositValue"=2500, "depositCents"=2500 WHERE id='q-draft';
    COMMIT;`);
  sql(`BEGIN; UPDATE "QuoteInstallment" SET description='Second payment' WHERE id='qi-2'; COMMIT;`);
  evidence.checks.push(
    'A draft quote takes a three-installment percentage schedule whose first installment is the required deposit, and its rows can be edited',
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
  reject('percent below 100%', installment('x1', 'q-draft', 4, 'PERCENT', 10000), 'QuoteInstallment_definition_check');
  reject('known kinds only', installment('x2', 'q-draft', 4, 'SHARE', 5), 'QuoteInstallment_definition_check');
  reject('a description', installment('x3', 'q-draft', 4, 'FIXED', 100, '  '), 'QuoteInstallment_definition_check');
  reject(
    'at most 20 installments',
    installment('x4', 'q-draft', 21, 'FIXED', 100),
    'QuoteInstallment_definition_check',
  );
  reject(
    'a quote of the same company',
    installment('x5', 'q-other', 1, 'FIXED', 100, 'Payment', 'co-a'),
    'QuoteInstallment_quote_scope_fkey',
  );
  reject(
    'percentages add up to 100%',
    `BEGIN; UPDATE "QuoteInstallment" SET value=4000 WHERE id='qi-3'; COMMIT;`,
    'Quote_schedule_check',
  );
  reject(
    'one kind per schedule',
    `BEGIN; UPDATE "QuoteInstallment" SET kind='FIXED', value=5000 WHERE id='qi-3'; UPDATE "QuoteInstallment" SET value=5000 WHERE id='qi-2'; COMMIT;`,
    'Quote_schedule_check',
  );
  reject(
    'at least two installments',
    `BEGIN; ${installment('x6', 'q-single', 1, 'FIXED', 10000)} COMMIT;`,
    'Quote_schedule_check',
  );
  reject(
    'installments numbered in order',
    `BEGIN; UPDATE "QuoteInstallment" SET position=4 WHERE id='qi-3'; COMMIT;`,
    'Quote_schedule_check',
  );
  reject(
    'the deposit is the first installment',
    `BEGIN; UPDATE "Quote" SET "depositValue"=3000, "depositCents"=3000 WHERE id='q-draft'; COMMIT;`,
    'Quote_schedule_deposit_check',
  );
  reject(
    'a schedule deposit needs a schedule',
    `BEGIN; UPDATE "Quote" SET "scheduleDeposit"=true WHERE id='q-single'; COMMIT;`,
    'Quote_schedule_deposit_check',
  );
  reject(
    'a sent quote keeps its schedule',
    `BEGIN; ${installment('x7', 'q-awaiting', 1, 'FIXED', 5000)} ${installment('x8', 'q-awaiting', 2, 'FIXED', 5000)} COMMIT;`,
    'QuoteInstallment_locked_check',
  );
  reject(
    'an accepted schedule is frozen',
    `BEGIN; ${installment('x9', 'q-approved', 1, 'FIXED', 5000)} ${installment('x10', 'q-approved', 2, 'FIXED', 5000)} COMMIT;`,
    'QuoteInstallment_locked_check',
  );
  reject(
    'the schedule deposit is an accepted term',
    `UPDATE "Quote" SET "scheduleDeposit"=true WHERE id='q-approved';`,
    'Quote_acceptance_locked_check',
  );
  assert.equal(sql(`SELECT count(*) FROM "QuoteInstallment";`), '3', 'rejected statements left rows unchanged');
  // Superseding the acceptance lets staff revise an approved quote's schedule, with its deposit as the first installment.
  sql(`BEGIN; UPDATE "QuoteVersion" SET "supersededAt"=now(), "supersededById"='seller-a' WHERE id='qv-1';
    ${installment('qa-1', 'q-approved', 1, 'PERCENT', 2500, 'Deposit')} ${installment('qa-2', 'q-approved', 2, 'PERCENT', 7500, 'Final payment')}
    UPDATE "Quote" SET "scheduleDeposit"=true WHERE id='q-approved'; COMMIT;`);
  assert.equal(sql(`SELECT count(*) FROM "QuoteInstallment" WHERE "quoteId"='q-approved';`), '2');
  // Deleting a draft quote removes its schedule.
  sql(`BEGIN; DELETE FROM "QuoteLineItem" WHERE "quoteId"='q-draft'; DELETE FROM "Quote" WHERE id='q-draft'; COMMIT;`);
  assert.equal(sql(`SELECT count(*) FROM "QuoteInstallment" WHERE "quoteId"='q-draft';`), '0');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid installments, cross-company rows, malformed schedules, deposit mismatches, frozen schedules and accepted-term changes rejected; after superseding its acceptance an approved quote's schedule and schedule deposit can be revised; deleting a draft quote removes its schedule`,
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
  const output = resolve(root, 'test-results/evidence/quote-payment-schedules-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Quote payment schedule rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
