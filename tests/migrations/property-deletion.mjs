// node --env-file=.env tests/migrations/property-deletion.mjs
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
const database = `fieldwork_migration_propertydelete_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_propertydelete_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/property-deletion.mjs',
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
  const at = "'2026-10-16T07:00:00.000'";
  sql(`BEGIN;
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Property deletion fixture','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A',now());
    INSERT INTO "Property" (id,"companyId","clientId",name,address,"updatedAt") VALUES
      ('p-request','co-a','client-a','Request','1 Request Road',now()), ('p-quote','co-a','client-a','Quote','2 Quote Road',now()),
      ('p-job','co-a','client-a','Job','3 Job Road',now()), ('p-invoice','co-a','client-a','Invoice','4 Invoice Road',now()),
      ('p-free','co-a','client-a','Free','5 Free Road',now()), ('p-moved','co-a','client-a','Moved','6 Moved Road',now());
    INSERT INTO "ServiceRequest" (id,"companyId","clientId","propertyId",title,"updatedAt") VALUES ('req-a','co-a','client-a','p-request','Request',${at});
    INSERT INTO "Quote" (id,"companyId",number,"clientId","propertyId",title,"subtotalCents","taxBps","taxCents","totalCents","updatedAt") VALUES ('q-a','co-a',1,'client-a','p-quote','Quote',0,0,0,0,${at});
    INSERT INTO "Job" (id,"companyId",number,"clientId","propertyId",title,"subtotalCents","taxBps","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','p-job','Job',0,0,0,0,${at}), ('job-b','co-a',2,'client-a','p-moved','Job',0,0,0,0,${at});
    INSERT INTO "Invoice" (id,"companyId",number,"clientId","propertyId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('inv-a','co-a',1,'client-a','p-invoice','Invoice',0,0,0,${at});
    COMMIT;`);
  const rejected = [];
  for (const id of ['p-request', 'p-quote', 'p-job', 'p-invoice']) {
    const output = sql(`DELETE FROM "Property" WHERE id=${quote(id)};`, database, true);
    assert.ok(output.includes('Property_delete_check'), `${id}: unexpected rejection ${output.slice(0, 600)}`);
    rejected.push({
      label: `a property used by its ${id.slice(2)} is kept`,
      constraint: 'Property_delete_check',
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  }
  const links = () =>
    data(
      `SELECT jsonb_build_object('request', (SELECT "propertyId" FROM "ServiceRequest" WHERE id='req-a'), 'quote', (SELECT "propertyId" FROM "Quote" WHERE id='q-a'), 'job', (SELECT "propertyId" FROM "Job" WHERE id='job-a'), 'invoice', (SELECT "propertyId" FROM "Invoice" WHERE id='inv-a'));`,
    );
  assert.deepEqual(
    links(),
    { request: 'p-request', quote: 'p-quote', job: 'p-job', invoice: 'p-invoice' },
    'no work was unlinked',
  );
  sql(`DELETE FROM "Property" WHERE id='p-free';`);
  sql(`UPDATE "Job" SET "propertyId"=NULL WHERE id='job-b'; DELETE FROM "Property" WHERE id='p-moved';`);
  assert.equal(sql(`SELECT count(*) FROM "Property";`), '4');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    'Deleting a property used by a request, quote, job or invoice is rejected by Property_delete_check and leaves the work linked; an unused property, and one whose job moved elsewhere, are deleted. InvoiceJob memberships are covered by the same trigger but not populated here (they need a full batch invoice)',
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
  const output = resolve(root, 'test-results/evidence/property-deletion-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Property deletion rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
