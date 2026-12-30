// node --env-file=.env tests/migrations/pending-upload-expiry.mjs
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
const database = `fieldwork_migration_upload_expiry_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_upload_expiry_\d{13}_[a-f0-9]{8}$/;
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
const evidence = {
  checkedAt: new Date().toISOString(),
  command: 'node --env-file=.env tests/migrations/pending-upload-expiry.mjs',
  migrationSha256: {},
  checks: [],
};
const image = (id, status) =>
  `INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,status,"objectKey","sealedKey",sha256,width,height,"completedAt") VALUES (${quote(id)},'co-a','user-x','item.png','image/png',2048,${quote(status)},${quote(`co-a/item-images/pending/${id}`)},${status === 'READY' ? `${quote(`co-a/item-images/sealed/${id}`)},${quote('a'.repeat(64))},800,600,now()` : 'NULL,NULL,NULL,NULL,NULL'});`;
const logo = (id, status) =>
  `INSERT INTO "CompanyLogo" (id,"companyId","uploadedById","fileName","contentType",size,status,"objectKey","sealedKey",sha256,width,height,"completedAt") VALUES (${quote(id)},'co-a','user-x','logo.png','image/png',2048,${quote(status)},${quote(`co-a/branding/pending/${id}`)},${status === 'READY' ? `${quote(`co-a/branding/sealed/${id}`)},${quote('b'.repeat(64))},320,120,now()` : 'NULL,NULL,NULL,NULL,NULL'});`;
let created = false,
  failure;
try {
  assert.equal(sql(`SELECT count(*) FROM pg_database WHERE datname=${quote(database)};`, 'postgres'), '0');
  sql(`CREATE DATABASE ${identifier(database)};`, 'postgres');
  created = true;
  evidence.postgresqlVersion = sql('SHOW server_version;');
  const apply = (name) => {
    const text = readFileSync(resolve(dir, name, 'migration.sql'), 'utf8');
    sql(text);
    evidence.migrationSha256[name] = sha(text);
  };
  migrations.forEach(apply);
  sql(`INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Upload expiry fixture','Asia/Kolkata');
    ${image('img-sealed', 'READY')} ${image('img-pending', 'PENDING')} ${image('img-pending-2', 'PENDING')}
    ${logo('logo-sealed', 'READY')} ${logo('logo-old', 'READY')} ${logo('logo-pending', 'PENDING')}
    UPDATE "Company" SET "logoId" = 'logo-sealed' WHERE id = 'co-a';`);
  const rejected = [];
  const reject = (label, statement, expected) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(expected.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
      reason: output.match(/ERROR:\s+\w{5}:\s+([^\n]+)/)?.[1]?.slice(0, 200) ?? null,
    });
  };
  const counts = () => sql(`SELECT (SELECT count(*) FROM "ItemImage") || '/' || (SELECT count(*) FROM "CompanyLogo");`);
  assert.equal(counts(), '3/3');
  sql(`DELETE FROM "ItemImage" WHERE id = 'img-pending'; DELETE FROM "CompanyLogo" WHERE id = 'logo-pending';`);
  assert.equal(counts(), '2/2');
  evidence.checks.push('A pending (never completed) item image and logo can be deleted');
  reject(
    'a sealed item image is never deleted',
    `DELETE FROM "ItemImage" WHERE id = 'img-sealed';`,
    /ItemImage_append_only: item images are never deleted/,
  );
  reject(
    'an old sealed logo is never deleted',
    `DELETE FROM "CompanyLogo" WHERE id = 'logo-old';`,
    /CompanyLogo_append_only: logo history is never deleted/,
  );
  reject(
    'the logo in use is never deleted',
    `DELETE FROM "CompanyLogo" WHERE id = 'logo-sealed';`,
    /CompanyLogo_append_only/,
  );
  reject(
    'a sealed item image never changes',
    `UPDATE "ItemImage" SET sha256 = ${quote('c'.repeat(64))} WHERE id = 'img-sealed';`,
    /ItemImage_append_only: an image changes only by completing its upload/,
  );
  reject(
    'a pending item image keeps its upload key',
    `UPDATE "ItemImage" SET "objectKey" = 'co-a/item-images/pending/other' WHERE id = 'img-pending-2';`,
    /ItemImage_append_only/,
  );
  reject(
    'a sealed logo never changes',
    `UPDATE "CompanyLogo" SET "sealedKey" = 'co-a/branding/sealed/other' WHERE id = 'logo-old';`,
    /CompanyLogo_append_only: a logo changes only by completing its upload/,
  );
  evidence.rejectedMutations = rejected;
  assert.equal(
    sql(
      `SELECT string_agg(id || ':' || status, ',' ORDER BY id) FROM (SELECT id, status FROM "ItemImage" UNION ALL SELECT id, status FROM "CompanyLogo") rows;`,
    ),
    'img-pending-2:PENDING,img-sealed:READY,logo-old:READY,logo-sealed:READY',
    'refused writes change nothing',
  );
  sql(
    `UPDATE "ItemImage" SET status = 'READY', "sealedKey" = 'co-a/item-images/sealed/img-pending-2', sha256 = ${quote('d'.repeat(64))}, width = 10, height = 10, "completedAt" = now() WHERE id = 'img-pending-2';`,
  );
  evidence.checks.push('A pending upload still becomes ready once');
  evidence.checks.push(
    `${rejected.length} mutations rejected: deleting a sealed image, an old logo or the logo in use, changing sealed rows and a pending upload key after it`,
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
  const output = resolve(root, 'test-results/evidence/pending-upload-expiry-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Pending upload expiry rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
