// node --env-file=.env tests/migrations/document-layout.mjs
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
const database = `fieldwork_migration_dlay_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_dlay_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/document-layout.mjs',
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
  sql(`INSERT INTO "Company" (id,name,"timeZone","logoSize","documentHeaderColor","pdfShowClientPhone","invoiceShowPaidDate") VALUES
    ('co-a','Document layout fixture A','Asia/Kolkata','LARGE','#2F6B4F',false,true),('co-b','Document layout fixture B','Asia/Kolkata','MEDIUM',NULL,true,false);`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "documentHeaderLayout", "documentHeaderStyle", "documentFooterSize", "pdfShowClientCustomFields", "invoicePaymentStub") ORDER BY id) FROM "Company";`,
    ),
    [
      ['co-a', 'BASIC', 'CLEAN', 'SMALL', false, false],
      ['co-b', 'BASIC', 'CLEAN', 'SMALL', false, false],
    ],
  );
  evidence.checks.push(
    'A company starts with the Basic layout, Clean style, small footer, no client custom fields and no payment stub',
  );
  for (const layout of ['COMPACT', 'ENVELOPE_SINGLE', 'ENVELOPE_DUAL', 'BASIC'])
    sql(`UPDATE "Company" SET "documentHeaderLayout"=${quote(layout)} WHERE id='co-a';`);
  sql(`UPDATE "Company" SET "documentHeaderLayout"='ENVELOPE_DUAL',"documentHeaderStyle"='MODERN',"documentFooterSize"='LARGE',"pdfShowClientCustomFields"=true,"invoicePaymentStub"=true WHERE id='co-a';
    UPDATE "Company" SET "documentFooterSize"='MEDIUM' WHERE id='co-b';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, "documentHeaderLayout", "documentHeaderStyle", "documentFooterSize", "pdfShowClientCustomFields", "invoicePaymentStub") ORDER BY id) FROM "Company";`,
    ),
    [
      ['co-a', 'ENVELOPE_DUAL', 'MODERN', 'LARGE', true, true],
      ['co-b', 'BASIC', 'CLEAN', 'MEDIUM', false, false],
    ],
  );
  evidence.checks.push(
    'Every header layout, both styles, each footer size, client custom fields and the payment stub can be chosen',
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
    'an unknown header layout',
    `UPDATE "Company" SET "documentHeaderLayout"='ENVELOPE_TRIPLE' WHERE id='co-b';`,
    'Company_document_layout_check',
  );
  reject(
    'an unknown header style',
    `UPDATE "Company" SET "documentHeaderStyle"='BOLD' WHERE id='co-b';`,
    'Company_document_layout_check',
  );
  reject(
    'an unknown footer size',
    `UPDATE "Company" SET "documentFooterSize"='HUGE' WHERE id='co-b';`,
    'Company_document_layout_check',
  );
  reject(
    'a lower-case layout',
    `UPDATE "Company" SET "documentHeaderLayout"='basic' WHERE id='co-b';`,
    'Company_document_layout_check',
  );
  reject(
    'the payment stub is a required choice',
    `UPDATE "Company" SET "invoicePaymentStub"=NULL WHERE id='co-b';`,
    'invoicePaymentStub',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array("documentHeaderLayout", "documentHeaderStyle", "documentFooterSize", "invoicePaymentStub") FROM "Company" WHERE id='co-b';`,
    ),
    ['BASIC', 'CLEAN', 'MEDIUM', false],
    'rejected statements changed nothing',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: an unknown or lower-case layout, an unknown style or footer size, and a missing payment stub choice`,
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
  const output = resolve(root, 'test-results/evidence/document-layout-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Document layout rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
