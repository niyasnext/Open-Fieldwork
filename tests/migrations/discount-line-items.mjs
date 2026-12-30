// node --env-file=.env tests/migrations/discount-line-items.mjs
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
const database = `fieldwork_migration_discountlines_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_discountlines_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/discount-line-items.mjs',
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
  // Quote: ₹100 taxable + ₹20 exempt + an unselected ₹50 optional item at 10% tax → subtotal 12000, tax 1000, total 13000.
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Discount line fixture A','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxBps","taxCents","totalCents","updatedAt") VALUES ('q-a','co-a',1,'client-a','Quote',12000,1000,1000,13000,'2026-10-15T07:30:00.000');
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position,taxable,optional,selected) VALUES
      ('ql-1','q-a','Taxable work',1,10000,4000,10000,0,true,false,true),
      ('ql-2','q-a','Exempt fee',2,1000,0,2000,1,false,false,true),
      ('ql-3','q-a','Optional extra',1,5000,0,5000,2,true,true,false);
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxBps","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Job',10000,0,0,10000,'2026-10-15T07:30:00.000');
    INSERT INTO "JobLineItem" (id,"jobId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position) VALUES ('jl-1','job-a','Work',1,10000,0,10000,0);
    INSERT INTO "Visit" (id,"companyId","jobId","startAt","endAt","updatedAt") VALUES ('visit-a','co-a','job-a','2026-10-20T04:30:00.000','2026-10-20T05:30:00.000','2026-10-15T07:30:00.000');
    INSERT INTO "VisitLineItem" (id,"visitId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position) VALUES ('vl-1','visit-a','Visit work',1,3000,0,3000,0);
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('inv-a','co-a',1,'client-a','Invoice',10000,0,10000,'2026-10-15T07:30:00.000');
    INSERT INTO "InvoiceLineItem" (id,"invoiceId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position) VALUES ('il-1','inv-a','Work',1,10000,0,10000,0);
    COMMIT;`);
  // A ₹30 discount line: it consumes the ₹20 exempt value, then ₹10 of taxable value → subtotal 9000, tax (10000−1000)×10% = 900.
  sql(`BEGIN;
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position,taxable,optional,selected) VALUES ('ql-4','q-a','Loyalty discount',1,-3000,0,-3000,3,true,false,true);
    UPDATE "Quote" SET "subtotalCents"=9000, "taxCents"=900, "totalCents"=9900 WHERE id='q-a';
    COMMIT;
    BEGIN;
    INSERT INTO "JobLineItem" (id,"jobId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position) VALUES ('jl-2','job-a','Seasonal discount',2,-1500,0,-3000,1);
    UPDATE "Job" SET "subtotalCents"=7000, "totalCents"=7000 WHERE id='job-a';
    INSERT INTO "VisitLineItem" (id,"visitId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position) VALUES ('vl-2','visit-a','Visit discount',1,-500,0,-500,1);
    INSERT INTO "InvoiceLineItem" (id,"invoiceId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position) VALUES ('il-2','inv-a','Discount',0.001,-1,0,0,1);
    UPDATE "Invoice" SET title='Invoice with a tiny discount line' WHERE id='inv-a';
    COMMIT;`);
  const amounts = () =>
    data(
      `SELECT jsonb_build_object('quote', (SELECT jsonb_build_array("subtotalCents","taxCents","totalCents") FROM "Quote" WHERE id='q-a'), 'job', (SELECT jsonb_build_array("subtotalCents","totalCents") FROM "Job" WHERE id='job-a'), 'lines', (SELECT jsonb_object_agg(id, "totalCents") FROM (SELECT id,"totalCents" FROM "QuoteLineItem" UNION ALL SELECT id,"totalCents" FROM "JobLineItem" UNION ALL SELECT id,"totalCents" FROM "VisitLineItem" UNION ALL SELECT id,"totalCents" FROM "InvoiceLineItem") l));`,
    );
  const allowed = {
    quote: [9000, 900, 9900],
    job: [7000, 7000],
    lines: {
      'ql-1': 10000,
      'ql-2': 2000,
      'ql-3': 5000,
      'ql-4': -3000,
      'jl-1': 10000,
      'jl-2': -3000,
      'vl-1': 3000,
      'vl-2': -500,
      'il-1': 10000,
      'il-2': 0,
    },
  };
  assert.deepEqual(amounts(), allowed);
  evidence.checks.push(
    'Discount lines are accepted on a quote (its tax base after the line consumes exempt value first), a job, a visit and an invoice, including a tiny negative line that rounds to zero',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a negative price has a negative total',
    `UPDATE "JobLineItem" SET "totalCents"=3000 WHERE id='jl-2';`,
    'JobLineItem_amounts_check',
  );
  reject(
    'a positive price has a positive total',
    `UPDATE "InvoiceLineItem" SET "totalCents"=-10000 WHERE id='il-1';`,
    'InvoiceLineItem_amounts_check',
  );
  reject(
    'costs stay non-negative',
    `UPDATE "VisitLineItem" SET "unitCostCents"=-1 WHERE id='vl-2';`,
    'VisitLineItem_amounts_check',
  );
  reject(
    'a discount line is bounded',
    `UPDATE "VisitLineItem" SET "unitPriceCents"=-100000001, "totalCents"=-100000001 WHERE id='vl-2';`,
    'VisitLineItem_amounts_check',
  );
  reject(
    'quantities stay positive',
    `UPDATE "JobLineItem" SET quantity=0 WHERE id='jl-2';`,
    'JobLineItem_amounts_check',
  );
  reject(
    'a discount line cannot be optional',
    `UPDATE "QuoteLineItem" SET optional=true WHERE id='ql-4';`,
    'QuoteLineItem_discount_line_check',
  );
  reject(
    'a discount line cannot be left out',
    `UPDATE "QuoteLineItem" SET selected=false WHERE id='ql-4';`,
    'QuoteLineItem_discount_line_check',
  );
  reject(
    'quote tax counts the discount line as a discount',
    `BEGIN; UPDATE "QuoteLineItem" SET "unitPriceCents"=-4000, "totalCents"=-4000 WHERE id='ql-4'; UPDATE "Quote" SET "subtotalCents"=8000, "taxCents"=600, "totalCents"=8600 WHERE id='q-a'; COMMIT;`,
    'Quote_selected_totals_check',
  );
  reject(
    'discount lines cannot take the subtotal below zero',
    `BEGIN; INSERT INTO "JobLineItem" (id,"jobId",name,quantity,"unitPriceCents","unitCostCents","totalCents",position) VALUES ('jl-3','job-a','Too much',1,-8000,0,-8000,2); UPDATE "Job" SET "subtotalCents"=-1000, "totalCents"=-1000 WHERE id='job-a'; COMMIT;`,
    'Job_money_check',
  );
  assert.deepEqual(amounts(), allowed, 'Rejected statements leave rows unchanged');
  // The correct quote for a ₹40 discount line passes: exempt 2000 first, then 2000 taxable → tax (10000−2000)×10% = 800.
  sql(
    `BEGIN; UPDATE "QuoteLineItem" SET "unitPriceCents"=-4000, "totalCents"=-4000 WHERE id='ql-4'; UPDATE "Quote" SET "subtotalCents"=8000, "taxCents"=800, "totalCents"=8800 WHERE id='q-a'; COMMIT;`,
  );
  assert.deepEqual(amounts().quote, [8000, 800, 8800]);
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid signs, costs, bounds, optional discount lines, a quote tax ignoring the discount line and a negative subtotal rejected by the named checks; valid rows unchanged, and the corrected quote amounts then commit`,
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
  const output = resolve(root, 'test-results/evidence/discount-line-items-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Discount line rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
