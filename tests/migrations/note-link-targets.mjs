// node --env-file=.env tests/migrations/note-link-targets.mjs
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
const database = `fieldwork_migration_links_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_links_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/note-link-targets.mjs',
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
  const at = "'2026-10-18T07:00:00.000'";
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Note links fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','links@example.invalid','Admin','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',${at});
    INSERT INTO "ServiceRequest" (id,"companyId","clientId",title,"updatedAt") VALUES ('req-a','co-a','client-a','Hedge request',${at});
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-a','co-a',1,'client-a','Hedges',0,0,0,${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Hedges',0,0,0,${at});
    INSERT INTO "Invoice" (id,"companyId",number,"clientId",title,status,"taxBps","subtotalCents","discountCents","taxCents","totalCents","updatedAt") VALUES ('i-a','co-a',1,'client-a','Hedges','DRAFT',0,4500,0,0,4500,${at});
    INSERT INTO "Note" (id,"companyId","clientId","requestId","quoteId","jobId","invoiceId","authorId",body,linked,"linkedTo","createdAt") VALUES
      ('n-client','co-a','client-a',NULL,NULL,NULL,NULL,'u-a','Prefers mornings',true,ARRAY['REQUEST','QUOTE','JOB','INVOICE'],${at}),
      ('n-client-off','co-a','client-a',NULL,NULL,NULL,NULL,'u-a','Office only',false,'{}',${at}),
      ('n-request','co-a',NULL,'req-a',NULL,NULL,NULL,'u-a','Side gate',true,ARRAY['QUOTE','JOB','INVOICE'],${at}),
      ('n-quote','co-a',NULL,NULL,'q-a',NULL,NULL,'u-a','Price held',true,ARRAY['JOB','INVOICE'],${at}),
      ('n-quote-off','co-a',NULL,NULL,'q-a',NULL,NULL,'u-a','Margin note',false,'{}',${at}),
      ('n-job','co-a',NULL,NULL,NULL,'job-a',NULL,'u-a','Gate code 2468',true,ARRAY['INVOICE'],${at}),
      ('n-invoice','co-a',NULL,NULL,NULL,NULL,'i-a','u-a','Paid by cheque',true,'{}',${at}),
      ('n-invoice-off','co-a',NULL,NULL,NULL,NULL,'i-a','u-a','Internal',false,'{}',${at}),
      ('n-deleted','co-a','client-a',NULL,NULL,NULL,NULL,'u-a','Old gate code',true,ARRAY['JOB'],${at});
    UPDATE "Note" SET "deletedAt"=${at}, "deletedById"='u-a' WHERE id='n-deleted';
    COMMIT;`);
  sql(`UPDATE "Note" SET "linkedTo"=ARRAY['QUOTE','JOB'] WHERE id='n-client';
    UPDATE "Note" SET "linkedTo"=ARRAY['INVOICE'] WHERE id='n-quote';
    UPDATE "Note" SET "linkedTo"='{}', linked=false WHERE id='n-request';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, linked, "linkedTo") ORDER BY id) FROM "Note" WHERE id IN ('n-client','n-quote','n-request');`,
    ),
    [
      ['n-client', true, ['QUOTE', 'JOB']],
      ['n-quote', true, ['INVOICE']],
      ['n-request', false, []],
    ],
  );
  evidence.checks.push(
    'Chosen places store: a client note on quotes and jobs only, a quote note on invoices only, and a request note unlinked',
  );
  const rejected = [];
  const reject = (label, statement) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(output.includes('Note_linked_to_check'), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      constraint: 'Note_linked_to_check',
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  };
  reject('a client note linked to clients', `UPDATE "Note" SET "linkedTo"=ARRAY['CLIENT'] WHERE id='n-client';`);
  reject('a quote note linked to requests', `UPDATE "Note" SET "linkedTo"=ARRAY['REQUEST','JOB'] WHERE id='n-quote';`);
  reject('a job note linked to quotes', `UPDATE "Note" SET "linkedTo"=ARRAY['QUOTE'] WHERE id='n-job';`);
  reject('an invoice note linked anywhere', `UPDATE "Note" SET "linkedTo"=ARRAY['INVOICE'] WHERE id='n-invoice';`);
  reject('an unknown place', `UPDATE "Note" SET "linkedTo"=ARRAY['VISIT'] WHERE id='n-client';`);
  reject('a lower-case place', `UPDATE "Note" SET "linkedTo"=ARRAY['quote'] WHERE id='n-client';`);
  reject('an empty place', `UPDATE "Note" SET "linkedTo"=ARRAY[NULL]::TEXT[] WHERE id='n-client';`);
  reject('linked with no place', `UPDATE "Note" SET "linkedTo"='{}', linked=true WHERE id='n-job';`);
  reject('unlinked with a place', `UPDATE "Note" SET linked=false WHERE id='n-quote';`);
  reject(
    'more than four places',
    `UPDATE "Note" SET "linkedTo"=ARRAY['REQUEST','QUOTE','JOB','INVOICE','JOB'] WHERE id='n-client';`,
  );
  assert.deepEqual(
    data(`SELECT to_jsonb("linkedTo") FROM "Note" WHERE id='n-client';`),
    ['QUOTE', 'JOB'],
    'rejected changes leave the row unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: places a record has no later step for (client, request, quote), an invoice note linked, an unknown, lower-case or empty place, linked with no place, unlinked with a place, and more than four places`,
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
  const output = resolve(root, 'test-results/evidence/note-link-targets-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Note link targets rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
