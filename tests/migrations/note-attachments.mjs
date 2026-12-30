// node --env-file=.env tests/migrations/note-attachments.mjs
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
const database = `fieldwork_migration_natt_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_natt_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/note-attachments.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Note files fixture A','Asia/Kolkata'),('co-b','Note files fixture B','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','note-files-a@example.invalid','Admin A','x','ADMIN'),('u-b','co-b','note-files-b@example.invalid','Admin B','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at}),('client-b','co-b','Client B',${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Hedges',0,0,0,${at});
    INSERT INTO "Note" (id,"companyId","clientId","authorId",body,linked) VALUES ('n-client','co-a','client-a','u-a','Gate photo',false),('n-other','co-b','client-b','u-b','Other company',false);
    INSERT INTO "Note" (id,"companyId","jobId","authorId",body,linked) VALUES ('n-job','co-a','job-a','u-a','Site plan',false);
    INSERT INTO "Note" (id,"companyId","clientId","authorId",body,"deletedAt","deletedById") VALUES ('n-deleted','co-a','client-a','u-a','Removed',${at},'u-a');
    INSERT INTO "Attachment" (id,"companyId","jobId","uploadedById","fileName","contentType",size,"objectKey",status,"completedAt") VALUES ('f-job','co-a','job-a','u-a','plan.pdf','application/pdf',1200,'co-a/job-a/1','READY',${at});
    INSERT INTO "Attachment" (id,"companyId","clientId","uploadedById","fileName","contentType",size,"objectKey",status) VALUES ('f-client','co-a','client-a','u-a','gate.png','image/png',800,'co-a/clients/client-a/1','PENDING');
    COMMIT;`);
  sql(`INSERT INTO "Attachment" (id,"companyId","noteId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('f-note-client','co-a','n-client','u-a','gate.jpg','image/jpeg',900,'co-a/notes/n-client/1'),('f-note-job','co-a','n-job','u-a','site.pdf','application/pdf',1500,'co-a/notes/n-job/1');
    UPDATE "Attachment" SET status='READY', "completedAt"=${at} WHERE id='f-note-client';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "noteId", status) ORDER BY id) FROM "Attachment" WHERE "noteId" IS NOT NULL;`,
    ),
    [
      ['f-note-client', 'n-client', 'READY'],
      ['f-note-job', 'n-job', 'PENDING'],
    ],
  );
  evidence.checks.push(
    'Files can be attached to a client note and a job note, and a note file completes like any upload',
  );
  // Deleting a note later keeps its files (hidden with the note); the note itself can still be deleted.
  sql(`UPDATE "Note" SET "deletedAt"=${at}, "deletedById"='u-a' WHERE id='n-job';`);
  evidence.checks.push('A note with files can still be deleted (hidden); its files stay for the record');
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
    `INSERT INTO "Attachment" (id,"companyId",${Object.keys(owner)
      .map((column) => `${identifier(column)},`)
      .join('')}"uploadedById","fileName","contentType",size,"objectKey") VALUES (${quote(id)},'co-a',${Object.values(
      owner,
    )
      .map((value) => `${quote(value)},`)
      .join('')}'u-a','x.png','image/png',10,${quote(`key-${id}`)});`;
  reject('a file needs an owner', insert('x1', {}), 'Attachment_owner_check');
  reject(
    'a note file has no other owner',
    insert('x2', { noteId: 'n-client', clientId: 'client-a' }),
    'Attachment_owner_check',
  );
  reject('a job and note at once', insert('x3', { noteId: 'n-client', jobId: 'job-a' }), 'Attachment_owner_check');
  reject("the note belongs to the file's company", insert('x4', { noteId: 'n-other' }), 'Attachment_company_check');
  reject('a deleted note takes no files', insert('x5', { noteId: 'n-deleted' }), 'Attachment_note_live');
  reject(
    'a note file stays with its note',
    `UPDATE "Attachment" SET "noteId"='n-deleted' WHERE id='f-note-client';`,
    'Attachment_owner_fixed',
  );
  reject(
    'a note file does not become a client file',
    `UPDATE "Attachment" SET "noteId"=NULL, "clientId"='client-a' WHERE id='f-note-client';`,
    'Attachment_owner_fixed',
  );
  reject(
    'a client file does not move to a note',
    `UPDATE "Attachment" SET "clientId"=NULL, "noteId"='n-client' WHERE id='f-client';`,
    'Attachment_owner_fixed',
  );
  reject('a note with files is not removed', `DELETE FROM "Note" WHERE id='n-client';`, 'Attachment_noteId_fkey');
  assert.deepEqual(
    data(`SELECT jsonb_agg(jsonb_build_array(id, "noteId", "clientId") ORDER BY id) FROM "Attachment";`),
    [
      ['f-client', null, 'client-a'],
      ['f-job', null, null],
      ['f-note-client', 'n-client', null],
      ['f-note-job', 'n-job', null],
    ],
    'rejected statements changed nothing',
  );
  assert.equal(sql(`SELECT count(*) FROM "Note" WHERE id='n-client';`), '1');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: a file with no owner or two (two ways), a note of another company, a deleted note, moving a note file to another note or to its client, moving a client file onto a note, and removing a note that has files`,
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
  const output = resolve(root, 'test-results/evidence/note-attachments-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Note attachments rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
