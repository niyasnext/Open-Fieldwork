// node --env-file=.env tests/migrations/branding.mjs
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
const database = `fieldwork_migration_branding_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_branding_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/branding.mjs',
  migrationSha256: {},
  checks: [],
};
let created = false,
  failure;
const sealed = (id, company, extra = '') =>
  `('${id}','${company}','user-${company}','logo.png','image/png',2048,'READY','${company}/pending/${id}','${company}/sealed/${id}','${'a'.repeat(64)}',320,120,now()${extra})`;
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
    INSERT INTO "Company" (id,name,"timeZone",website,"keepAddressPrivate") VALUES ('co-a','Branding fixture A','Asia/Kolkata','https://example.invalid',true), ('co-b','Branding fixture B','Europe/London',null,false);
    COMMIT;`);
  const after = data(`SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM "Company" c;`);
  assert.deepEqual(
    after.map((row) => [
      row.brandColor,
      row.accentColor,
      row.documentHeaderColor,
      row.logoSize,
      row.pdfShowCompanyPhone,
      row.pdfShowCompanyEmail,
      row.pdfShowWebsite,
      row.pdfShowClientPhone,
      row.logoId,
    ]),
    [
      [null, null, null, 'MEDIUM', true, true, true, true, null],
      [null, null, null, 'MEDIUM', true, true, true, true, null],
    ],
  );
  evidence.checks.push('A company starts with no colors, a medium logo, every contact detail shown and no logo');
  sql(`BEGIN;
    INSERT INTO "CompanyLogo" (id,"companyId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('logo-a1','co-a','user-a','logo.png','image/png',2048,'co-a/pending/logo-a1'), ('logo-a2','co-a','user-a','logo.jpg','image/jpeg',5242880,'co-a/pending/logo-a2'), ('logo-a3','co-a','user-a','pending.png','image/png',10,'co-a/pending/logo-a3');
    UPDATE "CompanyLogo" SET status='READY', "sealedKey"='co-a/sealed/logo-a1', sha256='${'b'.repeat(64)}', width=640, height=200, "completedAt"=now() WHERE id='logo-a1';
    UPDATE "CompanyLogo" SET status='READY', "sealedKey"='co-a/sealed/logo-a2', sha256='${'c'.repeat(64)}', width=300, height=300, "completedAt"=now() WHERE id='logo-a2';
    INSERT INTO "CompanyLogo" (id,"companyId","uploadedById","fileName","contentType",size,status,"objectKey","sealedKey",sha256,width,height,"completedAt") VALUES ${sealed('logo-b1', 'co-b')};
    UPDATE "Company" SET "logoId"='logo-a1', "brandColor"='#2F6B4F', "accentColor"='#F2B705', "documentHeaderColor"='#123456', "logoSize"='LARGE', "pdfShowCompanyPhone"=false, "pdfShowClientPhone"=false WHERE id='co-a';
    UPDATE "Company" SET "logoId"='logo-a2' WHERE id='co-a';
    UPDATE "Company" SET "logoId"='logo-b1', "logoSize"='SMALL' WHERE id='co-b';
    UPDATE "Company" SET "logoId"=null WHERE id='co-b';
    COMMIT;`);
  const state = () =>
    data(
      `SELECT jsonb_build_object('companies', (SELECT jsonb_agg(jsonb_build_array(id, "logoId", "brandColor", "logoSize") ORDER BY id) FROM "Company"), 'logos', (SELECT jsonb_object_agg(id, status) FROM "CompanyLogo"));`,
    );
  const allowed = {
    companies: [
      ['co-a', 'logo-a2', '#2F6B4F', 'LARGE'],
      ['co-b', null, null, 'SMALL'],
    ],
    logos: { 'logo-a1': 'READY', 'logo-a2': 'READY', 'logo-a3': 'PENDING', 'logo-b1': 'READY' },
  };
  assert.deepEqual(state(), allowed);
  evidence.checks.push(
    'Allowed: pending uploads (up to exactly 5 MB), sealing once, choosing, replacing and clearing the current logo, colors, sizes and header choices',
  );
  const rejected = [];
  const reject = (label, statement, constraint) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes(constraint), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({ label, constraint, sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null });
  };
  reject(
    'colors are upper-case #RRGGBB',
    `UPDATE "Company" SET "brandColor"='#2f6b4f' WHERE id='co-b';`,
    'Company_branding_check',
  );
  reject(
    'a header color is a color',
    `UPDATE "Company" SET "documentHeaderColor"='green' WHERE id='co-b';`,
    'Company_branding_check',
  );
  reject(
    'logo sizes are small, medium or large',
    `UPDATE "Company" SET "logoSize"='HUGE' WHERE id='co-b';`,
    'Company_branding_check',
  );
  reject(
    'a logo is PNG or JPEG',
    `INSERT INTO "CompanyLogo" (id,"companyId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('x1','co-b','user-b','logo.gif','image/gif',100,'co-b/pending/x1');`,
    'CompanyLogo_file_check',
  );
  reject(
    'a logo is at most 5 MB',
    `INSERT INTO "CompanyLogo" (id,"companyId","uploadedById","fileName","contentType",size,"objectKey") VALUES ('x2','co-b','user-b','logo.png','image/png',5242881,'co-b/pending/x2');`,
    'CompanyLogo_file_check',
  );
  reject(
    'a ready logo is sealed with its digest and size',
    `UPDATE "CompanyLogo" SET status='READY', "completedAt"=now() WHERE id='logo-a3';`,
    'CompanyLogo_sealed_check',
  );
  reject(
    'a sealed logo never changes',
    `UPDATE "CompanyLogo" SET "sealedKey"='co-a/sealed/other' WHERE id='logo-a1';`,
    'CompanyLogo_append_only',
  );
  reject(
    'a pending upload keeps its file',
    `UPDATE "CompanyLogo" SET "objectKey"='co-a/pending/other' WHERE id='logo-a3';`,
    'CompanyLogo_append_only',
  );
  reject('logo history is never deleted', `DELETE FROM "CompanyLogo" WHERE id='logo-a1';`, 'CompanyLogo_append_only');
  reject(
    'the current logo is sealed',
    `UPDATE "Company" SET "logoId"='logo-a3' WHERE id='co-a';`,
    'Company_logo_check',
  );
  reject(
    'the current logo belongs to the company',
    `UPDATE "Company" SET "logoId"='logo-a1' WHERE id='co-b';`,
    'Company_logo_check',
  );
  assert.deepEqual(state(), allowed, 'Rejected statements leave rows unchanged');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} invalid colors, sizes, logo files, unsealed or changed logos, a deletion and unsealed or cross-company current logos rejected by the named checks and triggers; valid rows unchanged`,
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
  const output = resolve(root, 'test-results/evidence/branding-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Branding rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
