// node --env-file=.env tests/migrations/catalog-booking.mjs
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
const database = `fieldwork_migration_cbkg_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_cbkg_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/catalog-booking.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Catalog booking fixture A','Asia/Kolkata'),('co-b','Catalog booking fixture B','Asia/Kolkata');
    INSERT INTO "ItemImage" (id,"companyId","uploadedById","fileName","contentType",size,status,"objectKey","sealedKey",sha256,width,height,"completedAt") VALUES ('img-a','co-a','user-x','gutter.png','image/png',2048,'READY','co-a/items/pending/img-a','co-a/items/sealed/img-a',${quote('a'.repeat(64))},640,480,${at});
    INSERT INTO "Product" (id,"companyId",name,type,"unitPriceCents","unitCostCents",taxable,active) VALUES ('p-plain','co-a','Gutter clean','SERVICE',6000,1500,true,true),('p-retired','co-a','Old service','SERVICE',2000,0,false,false),('p-b','co-b','Other service','SERVICE',3000,0,true,true);
    INSERT INTO "Product" (id,"companyId",name,type,"unitPriceCents","imageId") VALUES ('p-image','co-a','Planter','PRODUCT',4500,'img-a');
    COMMIT;`);
  assert.equal(
    sql(
      `SELECT count(*) FROM "Product" WHERE bookable OR "bookingMinutes" IS NOT NULL OR "allowQuantity" OR "minQuantity" <> 1 OR "maxQuantity" <> 1;`,
    ),
    '0',
    'items start without booking defaults',
  );
  evidence.checks.push('A catalog item starts not bookable, without a duration and with a quantity of 1');
  sql(
    `UPDATE "Product" SET bookable=true,"bookingMinutes"=90 WHERE id='p-plain'; UPDATE "Product" SET "allowQuantity"=true,"minQuantity"=2,"maxQuantity"=6 WHERE id='p-plain'; UPDATE "Product" SET "bookingMinutes"=720 WHERE id='p-image'; UPDATE "Product" SET "bookingMinutes"=15,bookable=true WHERE id='p-b';`,
  );
  sql(
    `UPDATE "Product" SET "allowQuantity"=false,"minQuantity"=1,"maxQuantity"=1 WHERE id='p-plain'; UPDATE "Product" SET "allowQuantity"=true,"minQuantity"=99,"maxQuantity"=99 WHERE id='p-image';`,
  );
  sql(
    `INSERT INTO "Product" (id,"companyId",name,"unitPriceCents",bookable,"bookingMinutes","allowQuantity","minQuantity","maxQuantity") VALUES ('p-new','co-a','Window wash',2500,true,45,true,1,10);`,
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, bookable, "bookingMinutes", "allowQuantity", "minQuantity", "maxQuantity") ORDER BY id) FROM "Product";`,
    ),
    [
      ['p-b', true, 15, false, 1, 1],
      ['p-image', false, 720, true, 99, 99],
      ['p-new', true, 45, true, 1, 10],
      ['p-plain', true, 90, false, 1, 1],
      ['p-retired', false, null, false, 1, 1],
    ],
  );
  evidence.checks.push(
    'Items become bookable with a quarter-hour duration of 15 minutes to 12 hours; a duration may be kept on an item that is not bookable; quantity ranges of 1–99 are allowed and can be turned off',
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
    'a bookable item needs a duration',
    `UPDATE "Product" SET bookable=true WHERE id='p-retired';`,
    'Product_booking_check',
  );
  reject(
    'a new bookable item needs a duration',
    `INSERT INTO "Product" (id,"companyId",name,"unitPriceCents",bookable) VALUES ('p-x','co-a','No length',100,true);`,
    'Product_booking_check',
  );
  reject(
    'a duration is not removed from a bookable item',
    `UPDATE "Product" SET "bookingMinutes"=NULL WHERE id='p-plain';`,
    'Product_booking_check',
  );
  reject(
    'durations start at 15 minutes',
    `UPDATE "Product" SET "bookingMinutes"=0 WHERE id='p-image';`,
    'Product_booking_check',
  );
  reject(
    'durations stop at 12 hours',
    `UPDATE "Product" SET "bookingMinutes"=735 WHERE id='p-image';`,
    'Product_booking_check',
  );
  reject(
    'durations are in quarter hours',
    `UPDATE "Product" SET "bookingMinutes"=50 WHERE id='p-image';`,
    'Product_booking_check',
  );
  reject(
    'the fewest is at least 1',
    `UPDATE "Product" SET "minQuantity"=0 WHERE id='p-image';`,
    'Product_booking_check',
  );
  reject(
    'the most is at least the fewest',
    `UPDATE "Product" SET "minQuantity"=5,"maxQuantity"=4 WHERE id='p-new';`,
    'Product_booking_check',
  );
  reject('the most is at most 99', `UPDATE "Product" SET "maxQuantity"=100 WHERE id='p-new';`, 'Product_booking_check');
  reject(
    'without quantities the range is exactly 1',
    `UPDATE "Product" SET "maxQuantity"=3 WHERE id='p-plain';`,
    'Product_booking_check',
  );
  reject(
    'turning quantities off resets the range',
    `UPDATE "Product" SET "allowQuantity"=false WHERE id='p-new';`,
    'Product_booking_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, bookable, "bookingMinutes", "allowQuantity", "minQuantity", "maxQuantity") ORDER BY id) FROM "Product";`,
    ),
    [
      ['p-b', true, 15, false, 1, 1],
      ['p-image', false, 720, true, 99, 99],
      ['p-new', true, 45, true, 1, 10],
      ['p-plain', true, 90, false, 1, 1],
      ['p-retired', false, null, false, 1, 1],
    ],
    'rejected statements changed nothing',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: bookable items without a duration (existing or new) or losing it, durations outside 15–720 minutes or off quarter hours, and quantity ranges below 1, above 99, inverted, or set while quantities are off`,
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
  const output = resolve(root, 'test-results/evidence/catalog-booking-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Catalog booking rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
