// node --env-file=.env tests/migrations/record-notes.mjs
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
const database = `fieldwork_migration_rnot_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_rnot_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/record-notes.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Notes fixture A','Asia/Kolkata'),('co-b','Notes fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','notes-a@example.invalid','Admin A','x','ADMIN'),('u-a2','co-a','notes-a2@example.invalid','Office A','x','OFFICE'),('u-b','co-b','notes-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-a','co-a','client-a','Hedge request',${at}),('req-b','co-b','client-b','Other request',${at});
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-a','co-a',1,'client-a','Hedges',0,0,0,${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Hedges',0,0,0,${at}),('job-b','co-b',1,'client-b','Other',0,0,0,${at});
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"taxBps","subtotalCents","discountCents","taxCents","totalCents","updatedAt") VALUES ('i-a','co-a',1,'client-a','Hedges','DRAFT',0,4500,0,0,4500,${at});
    INSERT INTO "Note" (id,"companyId","jobId","authorId",body,linked,"createdAt") VALUES ('note-old','co-a','job-a','u-a','Gate code 2468',false,${at});
    INSERT INTO "Note" (id,"companyId","jobId","authorId",body,linked,"createdAt","idempotencyKey",fingerprint) VALUES ('note-offline','co-a','job-a','u-a2','Written offline',false,${at},'offline-note-0001','fp');
    COMMIT;`);
  sql(`INSERT INTO "Note" (id,"companyId","clientId","authorId",body,"linkedTo","pinnedAt") VALUES ('n-client','co-a','client-a','u-a','Prefers mornings',ARRAY['JOB'],${at});
    INSERT INTO "Note" (id,"companyId","requestId","authorId",body,linked) VALUES ('n-request','co-a','req-a','u-a2','Dog in the yard',false);
    INSERT INTO "Note" (id,"companyId","quoteId","authorId",body,"linkedTo") VALUES ('n-quote','co-a','q-a','u-a','Discount agreed',ARRAY['JOB']);
    INSERT INTO "Note" (id,"companyId","invoiceId","authorId",body) VALUES ('n-invoice','co-a','i-a','u-a','Pays by cheque');
    UPDATE "Note" SET body='Discount agreed: 10%', "editedAt"=${at}, "editedById"='u-a2' WHERE id='n-quote';
    UPDATE "Note" SET "deletedAt"=${at}, "deletedById"='u-a' WHERE id='n-invoice';
    UPDATE "Note" SET "pinnedAt"=NULL WHERE id='n-client';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, linked, "pinnedAt" IS NOT NULL, "editedById", "deletedById") ORDER BY id) FROM "Note" WHERE id LIKE 'n-%';`,
    ),
    [
      ['n-client', true, false, null, null],
      ['n-invoice', true, false, null, 'u-a'],
      ['n-quote', true, false, 'u-a2', null],
      ['n-request', false, false, null, null],
    ],
  );
  evidence.checks.push(
    'Notes can be written on a client (pinned, then unpinned), request (not linked), quote (edited) and invoice (deleted)',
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
  const insert = (id, owner) =>
    `INSERT INTO "Note" (id,"companyId",${Object.keys(owner)
      .map((column) => `${identifier(column)},`)
      .join('')}"authorId",body,linked) VALUES (${quote(id)},'co-a',${Object.values(owner)
      .map((value) => `${quote(value)},`)
      .join('')}'u-a','A note',false);`;
  reject('a note needs a record', insert('x1', {}), 'Note_linked_to_check');
  reject('a note has one record', insert('x2', { jobId: 'job-a', quoteId: 'q-a' }), 'Note_owner_check');
  reject("the record belongs to the note's company", insert('x3', { requestId: 'req-b' }), 'Note_company_check');
  reject('a job of another company', insert('x4', { jobId: 'job-b' }), 'Note_company_check');
  reject('only client notes are pinned', `UPDATE "Note" SET "pinnedAt"=${at} WHERE id='n-quote';`, 'Note_state_check');
  reject('an edit names its editor', `UPDATE "Note" SET "editedAt"=${at} WHERE id='n-client';`, 'Note_state_check');
  reject(
    'a deletion names who deleted it',
    `UPDATE "Note" SET "deletedAt"=${at} WHERE id='n-client';`,
    'Note_state_check',
  );
  reject('a note is not empty', `UPDATE "Note" SET body='   ' WHERE id='n-client';`, 'Note_body_check');
  reject(
    'a note is at most 10,000 characters',
    `UPDATE "Note" SET body=${quote('x'.repeat(10001))} WHERE id='n-client';`,
    'Note_body_check',
  );
  reject(
    'a note stays with its record',
    `UPDATE "Note" SET "clientId"=NULL,"requestId"='req-a' WHERE id='n-client';`,
    'Note_owner_fixed',
  );
  reject('a note keeps its author', `UPDATE "Note" SET "authorId"='u-a2' WHERE id='note-old';`, 'Note_owner_fixed');
  reject(
    'a deleted note no longer changes',
    `UPDATE "Note" SET body='Changed' WHERE id='n-invoice';`,
    'Note_deleted_fixed',
  );
  reject(
    'a deleted note cannot be restored',
    `UPDATE "Note" SET "deletedAt"=NULL,"deletedById"=NULL WHERE id='n-invoice';`,
    'Note_deleted_fixed',
  );
  reject('a quote with notes is not removed', `DELETE FROM "Quote" WHERE id='q-a';`, 'Note_quoteId_fkey');
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, body) ORDER BY id) FROM "Note" WHERE id IN ('n-client','n-invoice','note-old');`,
    ),
    [
      ['n-client', 'Prefers mornings'],
      ['n-invoice', 'Pays by cheque'],
      ['note-old', 'Gate code 2468'],
    ],
    'rejected statements changed nothing',
  );
  sql(`DELETE FROM "Note" WHERE "jobId"='job-a';`);
  evidence.checks.push('Job notes can still be removed with their job (job deletion of a job with nothing recorded)');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: no record or two, a record of another company (two ways), a pin off the client, an edit or deletion without its person, an empty or over-long note, moving a note, changing its author, changing or restoring a deleted note, and removing a quote that has notes`,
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
  const output = resolve(root, 'test-results/evidence/record-notes-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Record notes rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
