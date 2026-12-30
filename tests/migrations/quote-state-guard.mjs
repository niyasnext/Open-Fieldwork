// node --env-file=.env tests/migrations/quote-state-guard.mjs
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
const database = `fieldwork_migration_quotestate_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_quotestate_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/quote-state-guard.mjs',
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
  const quoteRow = (id, company, number, title) =>
    `('${id}','${company}',${number},'client-${company.slice(-1)}','${title}','DRAFT',1000,0,1000,'2026-10-15T07:00:00.123')`;
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Quote state fixture A','Asia/Kolkata'),('co-b','Quote state fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('staff-a','co-a','staff-a@example.invalid','Staff A','x','OFFICE');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123'),('client-b','co-b','Client B','2026-10-15T06:59:59.123');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ${[quoteRow('q-draft', 'co-a', 1, 'Draft'), quoteRow('q-draft2', 'co-a', 2, 'Draft to archive'), quoteRow('q-awaiting', 'co-a', 3, 'Awaiting'), quoteRow('q-changes', 'co-a', 4, 'Changes requested'), quoteRow('q-approved', 'co-a', 5, 'Approved'), quoteRow('q-converted', 'co-a', 6, 'Converted'), quoteRow('q-archived', 'co-a', 7, 'Archived'), quoteRow('q-approved2', 'co-a', 8, 'Approved, not converted'), quoteRow('q-foreign', 'co-b', 1, 'Other company')].join(',\n      ')};
    INSERT INTO "QuoteLineItem" (id,"quoteId",name,quantity,"unitPriceCents","unitCostCents",optional,selected,"totalCents",position)
      SELECT 'l-' || id, id, 'Item', 1, 1000, 0, false, true, 1000, 0 FROM "Quote";
    UPDATE "Quote" SET status='AWAITING_RESPONSE', "sentAt"='2026-10-15T07:30:00.000' WHERE id IN ('q-awaiting','q-changes','q-approved','q-converted','q-approved2','q-foreign');
    UPDATE "Quote" SET status='CHANGES_REQUESTED', "changeRequest"='Please adjust', "changesRequestedAt"='2026-10-15T07:45:00.000' WHERE id='q-changes';
    UPDATE "Quote" SET status='APPROVED', "approvedAt"='2026-10-15T08:00:00.456' WHERE id IN ('q-approved','q-converted','q-approved2','q-foreign');
    INSERT INTO "QuoteVersion" (id,"companyId","quoteId",version,snapshot,"acceptedAt","acceptanceMethod","acceptedById") VALUES
      ('qv-approved','co-a','q-approved',1,'{"totalCents":1000}','2026-10-15T08:00:00.456','STAFF_RECORDED','staff-a'),
      ('qv-approved2','co-a','q-approved2',1,'{"totalCents":1000}','2026-10-15T08:00:00.456','STAFF_RECORDED','staff-a'),
      ('qv-converted','co-a','q-converted',1,'{"totalCents":1000}','2026-10-15T08:00:00.456','STAFF_RECORDED','staff-a');
    INSERT INTO "Job" (id,"companyId",number,"clientId","quoteId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES
      ('job-converted','co-a',1,'client-a','q-converted','Converted job','ACTIVE',1000,0,1000,'2026-10-15T09:00:00.000'),
      ('job-plain','co-a',2,'client-a',null,'Job without quote','ACTIVE',1000,0,1000,'2026-10-15T09:00:00.000');
    UPDATE "Quote" SET status='CONVERTED' WHERE id='q-converted';
    UPDATE "Quote" SET status='ARCHIVED' WHERE id='q-archived';
    COMMIT;`);
  sql(`BEGIN;
    UPDATE "Quote" SET status='AWAITING_RESPONSE', "sentAt"=now() WHERE id='q-draft';
    UPDATE "Quote" SET status='CHANGES_REQUESTED', "changeRequest"='Smaller scope', "changesRequestedAt"=now() WHERE id='q-draft';
    UPDATE "Quote" SET status='AWAITING_RESPONSE', "sentAt"=now() WHERE id='q-draft';
    UPDATE "Quote" SET status='APPROVED', "approvedAt"=now() WHERE id='q-draft';
    UPDATE "Quote" SET status='AWAITING_RESPONSE', "sentAt"=now() WHERE id='q-draft';
    UPDATE "Quote" SET status='ARCHIVED' WHERE id IN ('q-draft2','q-awaiting','q-changes');
    UPDATE "Quote" SET title='Renamed while approved' WHERE id='q-approved2';
    COMMIT;
    BEGIN;
    INSERT INTO "Job" (id,"companyId",number,"clientId","quoteId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-new','co-a',3,'client-a','q-approved','From approved quote','ACTIVE',1000,0,1000,now());
    UPDATE "Quote" SET status='CONVERTED' WHERE id='q-approved';
    COMMIT;
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-new','co-a',9,'client-a','New draft',0,0,0,now());
    UPDATE "Job" SET title='Converted job renamed' WHERE id='job-converted';`);
  assert.deepEqual(data(`SELECT jsonb_object_agg(id, status) FROM "Quote";`), {
    'q-draft': 'AWAITING_RESPONSE',
    'q-draft2': 'ARCHIVED',
    'q-awaiting': 'ARCHIVED',
    'q-changes': 'ARCHIVED',
    'q-approved': 'CONVERTED',
    'q-approved2': 'APPROVED',
    'q-converted': 'CONVERTED',
    'q-archived': 'ARCHIVED',
    'q-foreign': 'APPROVED',
    'q-new': 'DRAFT',
  });
  evidence.checks.push(
    'Allowed moves succeed: draft to awaiting response, changes requested and back, approval, re-approval once no acceptance stands, archiving from draft/awaiting/changes requested, non-status edits of an approved quote, converting an approved quote together with its new job, a new draft, and editing a converted job',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'a new quote starts as a draft',
    `INSERT INTO "Quote" (id,"companyId",number,"clientId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('x1','co-a',10,'client-a','Born approved','APPROVED',0,0,0,now());`,
    'Quote_status_transition_check',
  );
  reject(
    'sending permanently leaves draft',
    `UPDATE "Quote" SET status='DRAFT' WHERE id='q-approved2';`,
    'Quote_status_transition_check',
  );
  reject(
    'a draft is sent before approval',
    `UPDATE "Quote" SET status='APPROVED' WHERE id='q-new';`,
    'Quote_status_transition_check',
  );
  reject(
    'a draft cannot be converted',
    `UPDATE "Quote" SET status='CONVERTED' WHERE id='q-new';`,
    'Quote_status_transition_check',
  );
  reject(
    'changes requested must be sent again before approval',
    `BEGIN; INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-cr','co-a',11,'client-a','CR',0,0,0,now()); UPDATE "Quote" SET status='AWAITING_RESPONSE' WHERE id='q-cr'; UPDATE "Quote" SET status='CHANGES_REQUESTED' WHERE id='q-cr'; UPDATE "Quote" SET status='APPROVED' WHERE id='q-cr'; COMMIT;`,
    'Quote_status_transition_check',
  );
  reject(
    'an archived quote stays archived',
    `UPDATE "Quote" SET status='AWAITING_RESPONSE' WHERE id='q-archived';`,
    'Quote_status_transition_check',
  );
  reject(
    'a converted quote stays converted',
    `UPDATE "Quote" SET status='ARCHIVED' WHERE id='q-converted';`,
    'Quote_status_transition_check',
  );
  reject(
    'a converted quote cannot be re-approved',
    `UPDATE "Quote" SET status='APPROVED' WHERE id='q-converted';`,
    'Quote_status_transition_check',
  );
  reject(
    'conversion needs its job',
    `UPDATE "Quote" SET status='CONVERTED' WHERE id='q-approved2';`,
    'Quote_conversion_link_check',
  );
  reject(
    'a job linked to a quote commits only with the conversion',
    `BEGIN; INSERT INTO "Job" (id,"companyId",number,"clientId","quoteId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('x2','co-a',4,'client-a','q-approved2','Orphan link','ACTIVE',0,0,0,now()); COMMIT;`,
    'Job_quote_converted_check',
  );
  reject(
    'a converted job keeps its quote',
    `UPDATE "Job" SET "quoteId"='q-approved2' WHERE id='job-converted';`,
    'Job_quote_link_check',
  );
  reject(
    'the conversion link is not cleared',
    `UPDATE "Job" SET "quoteId"=null WHERE id='job-converted';`,
    'Job_quote_link_check',
  );
  reject(
    'an existing job is not linked to a quote later',
    `UPDATE "Job" SET "quoteId"='q-approved2' WHERE id='job-plain';`,
    'Job_quote_link_check',
  );
  reject(
    'the converted job stays in the quote company',
    `BEGIN; INSERT INTO "Job" (id,"companyId",number,"clientId","quoteId",title,status,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('x3','co-a',5,'client-a','q-foreign','Cross-company','ACTIVE',0,0,0,now()); UPDATE "Quote" SET status='CONVERTED' WHERE id='q-foreign'; COMMIT;`,
    'Job_quote_scope_fkey',
  );
  reject(
    're-approval needs the acceptance superseded (existing guard)',
    `UPDATE "Quote" SET status='AWAITING_RESPONSE' WHERE id='q-approved2';`,
    'Quote_acceptance_locked_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('statuses', (SELECT jsonb_object_agg(id, status) FROM "Quote"), 'jobs', (SELECT jsonb_object_agg(id, "quoteId") FROM "Job"));`,
    ),
    {
      statuses: {
        'q-draft': 'AWAITING_RESPONSE',
        'q-draft2': 'ARCHIVED',
        'q-awaiting': 'ARCHIVED',
        'q-changes': 'ARCHIVED',
        'q-approved': 'CONVERTED',
        'q-approved2': 'APPROVED',
        'q-converted': 'CONVERTED',
        'q-archived': 'ARCHIVED',
        'q-foreign': 'APPROVED',
        'q-new': 'DRAFT',
      },
      jobs: { 'job-converted': 'q-converted', 'job-plain': null, 'job-new': 'q-approved' },
    },
    'Rejected statements leave rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid inserts, transitions and conversion links rejected by named triggers and keys; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/quote-state-guard-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Quote state rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
