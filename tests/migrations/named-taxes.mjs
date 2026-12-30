// node --env-file=.env tests/migrations/named-taxes.mjs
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
const database = `fieldwork_migration_namedtax_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_namedtax_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/named-taxes.mjs',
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
    INSERT INTO "Property" (id,"companyId","clientId",name,address,"updatedAt") VALUES ('prop-a','co-a','client-a','Home','1 Synthetic Lane','2026-10-15T07:00:00.000');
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
  sql(`BEGIN;
    INSERT INTO "Tax" (id,"companyId",name,kind,"rateBps","updatedAt") VALUES ('gst','co-a','GST','RATE',500,now()),('pst','co-a','PST','RATE',700,now()),('both','co-a','GST + PST','GROUP',null,now()),('vat-b','co-b','VAT','RATE',2000,now()),('old','co-a','Old rate','RATE',300,now());
    INSERT INTO "TaxGroupMember" ("companyId","groupId","rateId",position) VALUES ('co-a','both','gst',0),('co-a','both','pst',1);
    UPDATE "Company" SET "defaultTaxId"='both', "taxBps"=1200 WHERE id='co-a';
    UPDATE "Property" SET "taxId"='gst' WHERE id='prop-a';
    UPDATE "Quote" SET "taxBps"=1200, "taxName"='GST + PST', "taxComponents"='[{"name":"GST","rateBps":500},{"name":"PST","rateBps":700}]', "taxCents"=120, "totalCents"=1120 WHERE id='q-draft';
    UPDATE "Tax" SET archived=true WHERE id='old';
    COMMIT;`);
  evidence.checks.push(
    'Rates, a group of two rates, a company default group, a property custom rate, a named quote snapshot whose components add up to its rate, and archiving an unused rate are stored',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a rate has a percentage',
    `INSERT INTO "Tax" (id,"companyId",name,kind,"updatedAt") VALUES ('x1','co-a','Empty','RATE',now());`,
    'Tax_kind_check',
  );
  reject(
    'a group has no own percentage',
    `INSERT INTO "Tax" (id,"companyId",name,kind,"rateBps","updatedAt") VALUES ('x2','co-a','Group','GROUP',100,now());`,
    'Tax_kind_check',
  );
  reject(
    'active names are unique regardless of case',
    `INSERT INTO "Tax" (id,"companyId",name,kind,"rateBps","updatedAt") VALUES ('x3','co-a','gst','RATE',500,now());`,
    'Tax_active_name_key',
  );
  reject(
    'names are trimmed',
    `INSERT INTO "Tax" (id,"companyId",name,kind,"rateBps","updatedAt") VALUES ('x4','co-a',' HST','RATE',1300,now());`,
    'Tax_name_check',
  );
  reject(
    'only groups have members',
    `INSERT INTO "TaxGroupMember" ("companyId","groupId","rateId",position) VALUES ('co-a','gst','pst',0);`,
    'Tax_group_member_check',
  );
  reject(
    'groups hold rates, not groups',
    `INSERT INTO "Tax" (id,"companyId",name,kind,"updatedAt") VALUES ('g2','co-a','Nested','GROUP',now()); INSERT INTO "TaxGroupMember" ("companyId","groupId","rateId",position) VALUES ('co-a','g2','both',0);`,
    'Tax_group_member_check',
  );
  reject(
    'archived rates cannot join a group',
    `INSERT INTO "TaxGroupMember" ("companyId","groupId","rateId",position) VALUES ('co-a','both','old',2);`,
    'Tax_group_member_check',
  );
  reject(
    'members stay in the company',
    `INSERT INTO "TaxGroupMember" ("companyId","groupId","rateId",position) VALUES ('co-a','both','vat-b',2);`,
    'TaxGroupMember_rate_scope_fkey',
  );
  reject(
    'the default tax belongs to the company',
    `UPDATE "Company" SET "defaultTaxId"='vat-b' WHERE id='co-a';`,
    'Company_default_tax_scope_fkey',
  );
  reject(
    'archived taxes cannot be chosen for a property',
    `UPDATE "Property" SET "taxId"='old' WHERE id='prop-a';`,
    'Tax_archived_use_check',
  );
  reject('the default tax cannot be archived', `UPDATE "Tax" SET archived=true WHERE id='both';`, 'Tax_in_use_check');
  reject(
    'a rate in an active group cannot be archived',
    `UPDATE "Tax" SET archived=true WHERE id='pst';`,
    'Tax_in_use_check',
  );
  reject(
    'a tax keeps its kind',
    `UPDATE "Tax" SET kind='GROUP', "rateBps"=null WHERE id='vat-b';`,
    'Tax_kind_change_check',
  );
  reject(
    'components add up to the document rate',
    `UPDATE "Job" SET "taxName"='GST', "taxComponents"='[{"name":"GST","rateBps":500}]' WHERE id='job-a';`,
    'Job_tax_snapshot_check',
  );
  reject(
    'a name needs components',
    `UPDATE "Invoice" SET "taxName"='GST' WHERE id='inv-a';`,
    'Invoice_tax_snapshot_check',
  );
  reject(
    'components are {name, rateBps}',
    `UPDATE "Quote" SET "taxComponents"='[{"name":"GST","rateBps":500,"x":1},{"name":"PST","rateBps":700}]' WHERE id='q-draft';`,
    'Quote_tax_snapshot_check',
  );
  reject(
    'an accepted named tax is frozen',
    `UPDATE "Quote" SET "taxName"='Zero', "taxComponents"='[{"name":"Zero","rateBps":0}]' WHERE id='q-approved';`,
    'Quote_acceptance_locked_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('default', (SELECT "defaultTaxId" FROM "Company" WHERE id='co-a'), 'property', (SELECT "taxId" FROM "Property" WHERE id='prop-a'), 'quote', (SELECT jsonb_build_array("taxName", "taxComponents") FROM "Quote" WHERE id='q-draft'), 'members', (SELECT count(*) FROM "TaxGroupMember"), 'archived', (SELECT jsonb_agg(id ORDER BY id) FROM "Tax" WHERE archived));`,
    ),
    {
      default: 'both',
      property: 'gst',
      quote: [
        'GST + PST',
        [
          { name: 'GST', rateBps: 500 },
          { name: 'PST', rateBps: 700 },
        ],
      ],
      members: 2,
      archived: ['old'],
    },
    'Rejected statements leave rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid taxes, group members, uses, archives, kind changes and document snapshots rejected by named constraints, keys and triggers; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/named-taxes-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Named tax rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
