// node --env-file=.env tests/migrations/client-document-settings.mjs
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
const database = `fieldwork_migration_cdoc_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_cdoc_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-document-settings.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const at = "'2026-10-17T07:00:00.000'";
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
    INSERT INTO "Company" (id,name,"timeZone","quoteDisclaimer") VALUES ('co-a','Document settings fixture A','Asia/Kolkata','Standard terms'),('co-b','Document settings fixture B','Asia/Kolkata',NULL);
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","showUnitPrices","updatedAt") VALUES ('q-a','co-a',1,'client-a','Planters',4500,0,4500,false,${at});
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","totalCents",position) VALUES ('l-a','q-a','Planter',1,4500,4500,0);
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"taxBps","subtotalCents","discountCents","taxCents","totalCents","updatedAt") VALUES ('i-a','co-a',1,'client-a','Planters','DRAFT',0,4500,0,0,4500,${at}),('i-b','co-b',1,'client-b','Other','DRAFT',0,3000,0,0,3000,${at});
    INSERT INTO "InvoiceLineItem" (id,"invoiceId",name,quantity,"unitPriceCents","totalCents",position) VALUES ('il-a','i-a','Planter',1,4500,4500,0),('il-b','i-b','Other',1,3000,3000,0);
    COMMIT;`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "quoteAsEstimate", "quoteShowQuantities", "quoteShowUnitPrices", "quoteShowLineTotals", "quoteShowTotals", "quoteShowSignatureLine", "quoteDepositText", "jobShowSignatureLine", "invoiceShowQuantities", "invoiceShowUnitPrices", "invoiceShowLineTotals", "invoiceShowLateStamp", "invoiceShowAccountBalance", "invoiceShowPaidDate") ORDER BY id) FROM "Company";`,
    ),
    [
      ['co-a', false, true, true, true, true, false, null, false, true, true, true, false, false, false],
      ['co-b', false, true, true, true, true, false, null, false, true, true, true, false, false, false],
    ],
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array((SELECT "showSignatureLine" FROM "Quote" WHERE id='q-a'), (SELECT "showUnitPrices" FROM "Quote" WHERE id='q-a'));`,
    ),
    [false, false],
    'a quote keeps its own client view and gets no signature line',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "showQuantities", "showUnitPrices", "showLineTotals", "showLateStamp", "showAccountBalance") ORDER BY id) FROM "Invoice";`,
    ),
    [
      ['i-a', true, true, true, false, false],
      ['i-b', true, true, true, false, false],
    ],
  );
  evidence.checks.push(
    'Companies, quotes and invoices start with everything shown, no Estimate wording, signature lines, late stamps, account balances or paid dates',
  );
  sql(`UPDATE "Company" SET "quoteAsEstimate"=true,"quoteShowUnitPrices"=false,"quoteShowSignatureLine"=true,"quoteDepositText"='A 25% deposit secures your booking.',"jobShowSignatureLine"=true,"invoiceShowLateStamp"=true,"invoiceShowAccountBalance"=true,"invoiceShowPaidDate"=true,"invoiceShowLineTotals"=false WHERE id='co-a';
    UPDATE "Quote" SET "showSignatureLine"=true WHERE id='q-a';
    UPDATE "Invoice" SET "showQuantities"=false,"showLateStamp"=true,"showAccountBalance"=true WHERE id='i-a';
    UPDATE "Company" SET "quoteDepositText"=NULL WHERE id='co-b';`);
  assert.equal(sql(`SELECT "quoteDepositText" FROM "Company" WHERE id='co-a';`), 'A 25% deposit secures your booking.');
  sql(`UPDATE "Company" SET "quoteDepositText"=${quote('x'.repeat(1000))} WHERE id='co-b';`);
  evidence.checks.push(
    'Document settings, a quote signature line and an invoice client view can be set; deposit language of up to 1,000 characters is kept',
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
  reject(
    'deposit language is not empty',
    `UPDATE "Company" SET "quoteDepositText"='' WHERE id='co-a';`,
    'Company_quote_deposit_text_check',
  );
  reject(
    'deposit language is trimmed',
    `UPDATE "Company" SET "quoteDepositText"=' padded ' WHERE id='co-a';`,
    'Company_quote_deposit_text_check',
  );
  reject(
    'deposit language is at most 1,000 characters',
    `UPDATE "Company" SET "quoteDepositText"=${quote('x'.repeat(1001))} WHERE id='co-a';`,
    'Company_quote_deposit_text_check',
  );
  reject(
    'client view flags are required',
    `UPDATE "Invoice" SET "showLateStamp"=NULL WHERE id='i-a';`,
    'showLateStamp',
  );
  assert.equal(
    sql(`SELECT "quoteDepositText" FROM "Company" WHERE id='co-a';`),
    'A 25% deposit secures your booking.',
    'rejected statements changed nothing',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: empty, untrimmed or over-long deposit language, and a missing client view flag`,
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
  const output = resolve(root, 'test-results/evidence/client-document-settings-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client document settings rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
