// node --env-file=.env tests/migrations/quote-versions.mjs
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
const database = `fieldwork_migration_quote_versions_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_quote_versions_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/quote-versions.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Version fixture A','Asia/Kolkata'),('co-b','Version fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash") VALUES ('user-a','co-a','a@example.invalid','Office A','x'),('user-b','co-b','b@example.invalid','Office B','x');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123');
    INSERT INTO "PortalAccess" (id,"companyId","clientId","tokenHash","expiresAt") VALUES ('portal-a','co-a','client-a','${'a'.repeat(64)}','2026-11-01T00:00:00.000');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","approvedAt","updatedAt") VALUES
      ('q-draft','co-a',1,'client-a','Draft','DRAFT',1000,0,1000,null,'2026-10-15T07:00:00.000'),
      ('q-await','co-a',2,'client-a','Awaiting','DRAFT',2000,0,2000,null,'2026-10-15T07:00:00.000'),
      ('q-approved','co-a',3,'client-a','Approved','DRAFT',12000,0,12000,'2026-10-15T08:00:00.000','2026-10-15T08:00:00.000'),
      ('q-legacy','co-a',4,'client-a','Approved without date','DRAFT',3000,0,3000,null,'2026-10-15T08:30:00.000'),
      ('q-converted','co-a',5,'client-a','Converted','DRAFT',5000,0,5000,'2026-10-15T08:00:00.000','2026-10-15T09:00:00.000'),
      ('q-archived','co-a',6,'client-a','Archived','DRAFT',700,0,700,null,'2026-10-15T09:00:00.000');
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents",optional,selected,"totalCents",position) VALUES
      ('l-draft','q-draft','Draft item',1,1000,0,false,true,1000,0),('l-await','q-await','Awaiting item',2,1000,0,false,true,2000,0),
      ('l-approved-1','q-approved','Patio',1,10000,4000,false,true,10000,0),('l-approved-2','q-approved','Edging',1,2000,0,true,true,2000,1),('l-approved-3','q-approved','Wash',1,900,0,true,false,900,2),
      ('l-legacy','q-legacy','Legacy item',1.5,2000,0,false,true,3000,0),('l-converted','q-converted','Converted item',1,5000,0,false,true,5000,0),('l-archived','q-archived','Archived item',1,700,0,false,true,700,0);
    UPDATE "Quote" SET status='AWAITING_RESPONSE' WHERE id='q-await';
    UPDATE "Quote" SET status='APPROVED' WHERE id IN ('q-approved','q-legacy');
    UPDATE "Quote" SET status='CONVERTED' WHERE id='q-converted';
    UPDATE "Quote" SET status='ARCHIVED' WHERE id='q-archived';
    INSERT INTO "Job" (id,"companyId",number,"clientId","quoteId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-conv','co-a',1,'client-a','q-converted','Converted','ACTIVE',5000,0,5000,'2026-10-15T09:00:00.000');
    INSERT INTO "Deposit" (id,"companyId","clientId","quoteId","amountCents",method,"receivedAt","idempotencyKey") VALUES ('dep-conv','co-a','client-a','q-converted',1000,'CASH','2026-10-15T09:30:00.000','deposit-conv-1');
    COMMIT;`);
  sql(`INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod") VALUES
    ('qv-approved','co-a','q-approved',1,'{}','2026-10-15T08:00:00.000','RECORDED_BEFORE_VERSIONING'),
    ('qv-converted','co-a','q-converted',1,'{}','2026-10-15T08:00:00.000','RECORDED_BEFORE_VERSIONING'),
    ('qv-legacy','co-a','q-legacy',1,'{}','2026-10-15T08:30:00.000','RECORDED_BEFORE_VERSIONING');`);
  // Revision: supersede the acceptance, change items and totals, ask again, and record the client's new acceptance.
  sql(`BEGIN;
    UPDATE "QuoteVersion" SET "supersededAt"='2026-10-16T01:00:00.000',"supersededById"='user-a' WHERE "quoteId"='q-approved' AND "supersededAt" IS NULL;
    UPDATE "QuoteLineItem" SET "unitPriceCents"=11000,"totalCents"=11000 WHERE id='l-approved-1';
    UPDATE "Quote" SET "subtotalCents"=13000,"totalCents"=13000 WHERE id='q-approved';
    COMMIT;`);
  sql(`UPDATE "Quote" SET status='AWAITING_RESPONSE' WHERE id='q-approved';`);
  sql(`BEGIN;
    UPDATE "Quote" SET status='APPROVED',"approvedAt"='2026-10-16T02:00:00.000' WHERE id='q-approved';
    INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","typedName","portalAccessId") VALUES ('qv-2','co-a','q-approved',2,'{"totalCents":13000}','2026-10-16T02:00:00.000','PORTAL_TYPED_NAME','Client A','portal-a');
    COMMIT;`);
  sql(`UPDATE "Quote" SET title='Renamed after approval' WHERE id='q-legacy';`);
  sql(
    `INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") SELECT 'qv-staff','co-a','q-legacy',2,'{}','2026-10-16T03:00:00.000','STAFF_RECORDED','user-a' WHERE false;`,
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(version, "supersededAt" IS NULL) ORDER BY version) FROM "QuoteVersion" WHERE "quoteId"='q-approved';`,
    ),
    [
      [1, false],
      [2, true],
    ],
  );
  evidence.checks.push(
    "Superseding the acceptance unlocks a revision of items and totals; the quote then returns to awaiting a response and the client's new acceptance becomes version 2 while version 1 stays as superseded history; a title change does not touch the acceptance",
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'accepted items are frozen',
    `BEGIN; UPDATE "QuoteLineItem" SET "unitPriceCents"=2500,"totalCents"=3750 WHERE id='l-legacy'; UPDATE "Quote" SET "subtotalCents"=3750,"totalCents"=3750 WHERE id='q-legacy'; COMMIT;`,
    'QuoteLineItem_locked_check',
  );
  reject(
    'accepted amounts are frozen',
    `UPDATE "Quote" SET "discountCents"=100,"totalCents"=2900 WHERE id='q-legacy';`,
    'Quote_acceptance_locked_check',
  );
  reject(
    'the accepted deposit is frozen',
    `UPDATE "Quote" SET "depositKind"='FIXED',"depositValue"=500,"depositCents"=500 WHERE id='q-legacy';`,
    'Quote_acceptance_locked_check',
  );
  reject(
    'the accepted client message is frozen',
    `UPDATE "Quote" SET description='Changed terms' WHERE id='q-legacy';`,
    'Quote_acceptance_locked_check',
  );
  reject(
    'a standing acceptance is not withdrawn by status',
    `UPDATE "Quote" SET status='AWAITING_RESPONSE' WHERE id='q-legacy';`,
    'Quote_acceptance_locked_check',
  );
  reject(
    'accepted versions are never deleted',
    `DELETE FROM "QuoteVersion" WHERE id='qv-2';`,
    'QuoteVersion_append_only',
  );
  reject(
    'an accepted snapshot never changes',
    `UPDATE "QuoteVersion" SET snapshot='{"totalCents":1}' WHERE id='qv-2';`,
    'QuoteVersion_append_only',
  );
  reject(
    'a superseded acceptance stays superseded',
    `UPDATE "QuoteVersion" SET "supersededAt"=null,"supersededById"=null WHERE "quoteId"='q-approved' AND version=1;`,
    'QuoteVersion_append_only',
  );
  reject(
    'one acceptance stands per quote',
    `INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") VALUES ('qv-x1','co-a','q-legacy',2,'{}',now(),'STAFF_RECORDED','user-a');`,
    'QuoteVersion_active_key',
  );
  reject(
    'only approved or converted quotes have accepted versions',
    `INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") VALUES ('qv-x2','co-a','q-draft',1,'{}',now(),'STAFF_RECORDED','user-a');`,
    'QuoteVersion_quote_check',
  );
  reject(
    'a portal acceptance records the typed name',
    `BEGIN; UPDATE "QuoteVersion" SET "supersededAt"=now() WHERE id='qv-2'; INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","portalAccessId") VALUES ('qv-x3','co-a','q-approved',3,'{}',now(),'PORTAL_TYPED_NAME','portal-a'); COMMIT;`,
    'QuoteVersion_record_check',
  );
  reject(
    'acceptance methods use the documented vocabulary',
    `BEGIN; UPDATE "QuoteVersion" SET "supersededAt"=now() WHERE id='qv-2'; INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod") VALUES ('qv-x4','co-a','q-approved',3,'{}',now(),'EMAIL'); COMMIT;`,
    'QuoteVersion_record_check',
  );
  reject(
    'staff acceptance stays inside the company',
    `BEGIN; UPDATE "QuoteVersion" SET "supersededAt"=now() WHERE id='qv-2'; INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") VALUES ('qv-x5','co-a','q-approved',3,'{}',now(),'STAFF_RECORDED','user-b'); COMMIT;`,
    'QuoteVersion_accepted_by_scope_fkey',
  );
  reject(
    'a version belongs to a quote of its company',
    `BEGIN; UPDATE "QuoteVersion" SET "supersededAt"=now() WHERE id='qv-2'; INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod") VALUES ('qv-x6','co-b','q-approved',3,'{}',now(),'RECORDED_BEFORE_VERSIONING'); COMMIT;`,
    'QuoteVersion_quote_scope_fkey',
  );
  assert.equal(
    sql(`SELECT count(*) FROM "QuoteVersion" WHERE "supersededAt" IS NULL AND "quoteId"='q-approved';`),
    '1',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid item, accepted-term, status and version mutations rejected by named constraints or triggers; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/quote-versions-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Quote version rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log('PASS: revision and acceptance invariants enforced; disposable database cleanup verified.');
