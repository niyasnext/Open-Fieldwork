// node --env-file=.env tests/migrations/quote-optional-items.mjs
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
const database = `fieldwork_migration_quote_options_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_quote_options_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/quote-optional-items.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Quote fixture A','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"taxBps","discountCents","subtotalCents","taxCents","totalCents","sentAt","approvedAt","updatedAt") VALUES
      ('q-draft','co-a',1,'client-a','Draft','DRAFT',1000,0,10000,1000,11000,null,null,'2026-10-15T07:00:00.000'),
      ('q-await','co-a',2,'client-a','Awaiting','AWAITING_RESPONSE',0,0,5000,0,5000,'2026-10-15T07:00:00.000',null,'2026-10-15T07:00:00.000'),
      ('q-approved','co-a',3,'client-a','Approved','APPROVED',0,0,7000,0,7000,'2026-10-15T07:00:00.000','2026-10-15T08:00:00.000','2026-10-15T08:00:00.000'),
      ('q-converted','co-a',4,'client-a','Converted','CONVERTED',1800,1500,12000,1800,12300,'2026-10-15T07:00:00.000','2026-10-15T08:00:00.000','2026-10-15T08:00:00.000'),
      ('q-archived','co-a',5,'client-a','Archived','ARCHIVED',0,0,300,0,300,null,null,'2026-10-15T08:00:00.000'),
      ('q-legacy','co-a',6,'client-a','Legacy mismatch','CHANGES_REQUESTED',0,0,999,0,999,'2026-10-15T07:00:00.000',null,'2026-10-15T08:00:00.000');
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents",taxable,"totalCents",position) VALUES
      ('l-draft','q-draft','Hedge trim',2,5000,1000,true,10000,0),
      ('l-await','q-await','Lawn care',1,5000,0,true,5000,0),
      ('l-approved','q-approved','Mulch',1,7000,0,true,7000,0),
      ('l-conv-taxed','q-converted','Install',1,10000,0,true,10000,0),
      ('l-conv-exempt','q-converted','Permit',1,2000,0,false,2000,1),
      ('l-archived','q-archived','Survey',1,300,0,true,300,0),
      ('l-legacy','q-legacy','Old item',1,500,0,true,500,0);
    INSERT INTO "Job" (id,"companyId",number,"clientId","quoteId",title,status,"subtotalCents","discountCents","taxBps","taxCents","totalCents","updatedAt") VALUES
      ('job-conv','co-a',1,'client-a','q-converted','Converted','ACTIVE',12000,1500,1800,1800,12300,'2026-10-15T08:00:00.000');
  `);
  assert.equal(
    sql(`SELECT count(*) FROM "QuoteLineItem" WHERE optional OR NOT selected;`),
    '0',
    'an item is required and included unless it says otherwise',
  );
  evidence.checks.push('Items default to required and included');
  // Draft edit: add a preselected optional item and an excluded one; totals cover only included items (10% tax).
  sql(`BEGIN;
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents",taxable,optional,selected,"totalCents",position) VALUES
      ('l-draft-opt-in','q-draft','Edging',1,2000,true,true,true,2000,1),
      ('l-draft-opt-out','q-draft','Pressure wash',1,4000,true,true,false,4000,2);
    UPDATE "Quote" SET "subtotalCents"=12000,"taxCents"=1200,"totalCents"=13200 WHERE id='q-draft';
    COMMIT;`);
  // Sent: the client includes the excluded item, then the quote is approved and its items freeze.
  sql(`UPDATE "Quote" SET status='AWAITING_RESPONSE',"sentAt"='2026-10-16T00:00:00.000' WHERE id='q-draft';`);
  sql(`BEGIN;
    UPDATE "QuoteLineItem" SET selected=true WHERE id='l-draft-opt-out';
    UPDATE "Quote" SET "subtotalCents"=16000,"taxCents"=1600,"totalCents"=17600 WHERE id='q-draft';
    COMMIT;`);
  sql(`UPDATE "Quote" SET status='APPROVED',"approvedAt"='2026-10-16T00:10:00.000' WHERE id='q-draft';`);
  sql(
    `INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod") VALUES ('qv-draft','co-a','q-draft',1,'{}','2026-10-16T00:10:00.000','RECORDED_BEFORE_VERSIONING');`,
  );
  assert.equal(sql(`SELECT "totalCents" FROM "Quote" WHERE id='q-draft';`), '17600');
  sql(`UPDATE "Quote" SET status='ARCHIVED' WHERE id='q-legacy';`);
  sql(`BEGIN; INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-temp','co-a',7,'client-a','Temporary',100,0,100,now());
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","totalCents",position) VALUES ('l-temp','q-temp','Temp',1,100,100,0); COMMIT;`);
  sql(`DELETE FROM "Quote" WHERE id='q-temp';`);
  assert.equal(sql(`SELECT count(*) FROM "QuoteLineItem" WHERE "quoteId"='q-temp';`), '0');
  evidence.checks.push(
    'A draft gains a preselected and an excluded optional item with totals over included items only; after sending, the client includes the excluded item in one transaction; approval freezes the items; a legacy mismatched quote still changes status; a draft quote and its items can be deleted together',
  );
  sql(`BEGIN;
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"taxBps","subtotalCents","taxCents","totalCents","sentAt","updatedAt") VALUES ('q-await-opt','co-a',8,'client-a','Awaiting options','DRAFT',0,1000,0,1000,null,now());
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents",optional,selected,"totalCents",position) VALUES
      ('l-await-req','q-await-opt','Base',1,1000,false,true,1000,0),('l-await-opt','q-await-opt','Add-on',1,600,true,false,600,1);
    UPDATE "Quote" SET status='AWAITING_RESPONSE',"sentAt"=now() WHERE id='q-await-opt';
    COMMIT;`);
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a required item is always included',
    `BEGIN; INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-x','co-a',9,'client-a','Draft',0,0,0,now()); INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents",optional,selected,"totalCents",position) VALUES ('l-x0','q-x','Base',1,100,false,false,100,0); COMMIT;`,
    'QuoteLineItem_optional_selection_check',
  );
  reject(
    'no new items while awaiting a response',
    `INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","totalCents",position) VALUES ('l-x1','q-await','Extra',1,100,100,1);`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'no price change while awaiting a response',
    `UPDATE "QuoteLineItem" SET "unitPriceCents"=1,"totalCents"=1 WHERE id='l-await-opt';`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'an item cannot become optional while awaiting a response',
    `UPDATE "QuoteLineItem" SET optional=true WHERE id='l-await-req';`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'no removal while awaiting a response',
    `DELETE FROM "QuoteLineItem" WHERE id='l-await-opt';`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'approved selection is final',
    `BEGIN; UPDATE "QuoteLineItem" SET selected=false WHERE id='l-draft-opt-in'; UPDATE "Quote" SET "subtotalCents"=14000,"taxCents"=1400,"totalCents"=15400 WHERE id='q-draft'; COMMIT;`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'converted items are final',
    `DELETE FROM "QuoteLineItem" WHERE id='l-conv-exempt';`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'archived items are final',
    `UPDATE "QuoteLineItem" SET name='Changed' WHERE id='l-archived';`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'items cannot move between quotes',
    `UPDATE "QuoteLineItem" SET "quoteId"='q-draft' WHERE id='l-legacy';`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'a selection change must update the totals',
    `UPDATE "QuoteLineItem" SET selected=true WHERE id='l-await-opt';`,
    'Quote_selected_totals_check',
  );
  reject(
    'tax must match the included taxable value',
    `BEGIN; UPDATE "QuoteLineItem" SET selected=true WHERE id='l-await-opt'; UPDATE "Quote" SET "subtotalCents"=1600,"taxBps"=1000,"taxCents"=0,"totalCents"=1600 WHERE id='q-await-opt'; COMMIT;`,
    'Quote_selected_totals_check',
  );
  reject(
    'an excluded item does not count in the subtotal',
    `UPDATE "Quote" SET "subtotalCents"=1600,"totalCents"=1600 WHERE id='q-await-opt';`,
    'Quote_selected_totals_check',
  );
  reject(
    'the discount consumes tax-exempt value before the taxable base',
    `UPDATE "Quote" SET "taxCents"=1530,"totalCents"=12030 WHERE id='q-converted';`,
    'Quote_selected_totals_check',
  );
  reject(
    'a legacy mismatched quote cannot be re-priced without matching items',
    `UPDATE "Quote" SET "totalCents"=999 WHERE id='q-legacy';`,
    'Quote_selected_totals_check',
  );
  sql(
    `BEGIN; UPDATE "QuoteLineItem" SET selected=true WHERE id='l-await-opt'; UPDATE "Quote" SET "subtotalCents"=1600,"totalCents"=1600 WHERE id='q-await-opt'; COMMIT;`,
  );
  assert.equal(sql(`SELECT "totalCents" FROM "Quote" WHERE id='q-await-opt';`), '1600');
  assert.equal(
    sql(`SELECT "totalCents" FROM "Quote" WHERE id='q-converted';`),
    '12300',
    'The tax-exempt-first discount example keeps its stored total',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid selection, locked-item and total mutations rejected by named constraints or triggers; a valid client selection then commits`,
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
  const output = resolve(root, 'test-results/evidence/quote-optional-items-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Quote optional-item rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else
  console.log(
    'PASS: optional-item, locked-item and selected-total invariants enforced; disposable database cleanup verified.',
  );
