// node --env-file=.env tests/migrations/property-location.mjs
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
const database = `fieldwork_migration_location_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_location_\d{13}_[a-f0-9]{8}$/;
assert.match(database, exactName);
assert.ok(database.length <= 63);
const dir = resolve(root, 'packages/database/prisma/migrations');
const migrations = readdirSync(dir)
  .filter((name) => /^\d{12}_/.test(name))
  .sort();
// 101 corrects 100's check (a pin needs both coordinates); the two are verified together.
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
  command: 'node --env-file=.env tests/migrations/property-location.mjs',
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
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone","country") VALUES ('co-a','Location fixture','Asia/Dubai','AE');
    INSERT INTO "Client" ("id","companyId","name","updatedAt") VALUES ('client-a','co-a','Client A',CURRENT_TIMESTAMP);
    INSERT INTO "Property" ("id","companyId","clientId","name","address","city","postalCode","accessNotes","updatedAt") VALUES
      ('p-full','co-a','client-a','Home','Villa 4, Street 12','Dubai','00000','Gate 2',CURRENT_TIMESTAMP),
      ('p-bare','co-a','client-a','Shop','Unit 7',NULL,NULL,NULL,CURRENT_TIMESTAMP),
      ('p-geo','co-a','client-a','Office','Tower 3','Dubai',NULL,NULL,CURRENT_TIMESTAMP),
      ('p-none','co-a','client-a','Plot','1 Nowhere Lane','Dubai','00001',NULL,CURRENT_TIMESTAMP);
    COMMIT;`);
  sql(`UPDATE "Property" SET "latitude"=25.204812,"longitude"=55.2708,"locationSource"='MANUAL',"locatedAt"=CURRENT_TIMESTAMP WHERE id='p-full';
    UPDATE "Property" SET "latitude"=-33.86,"longitude"=151.21,"locationSource"='MANUAL',"locatedAt"=CURRENT_TIMESTAMP WHERE id='p-bare';
    UPDATE "Property" SET "latitude"=25.1972,"longitude"=55.2744,"locationSource"='GEOCODED',"locatedAt"=CURRENT_TIMESTAMP,"locationPlaceId"='ChIJ-fixture' WHERE id='p-geo';
    UPDATE "Property" SET "locationSource"='NOT_FOUND',"locatedAt"=CURRENT_TIMESTAMP WHERE id='p-none';`);
  evidence.checks.push(
    'A pin placed by hand (without a place id), a provider pin with a place id and a lookup that found nothing are stored',
  );
  const pin = (id) => sql(`SELECT coalesce("locationSource",'none') FROM "Property" WHERE id=${quote(id)};`);
  sql(
    `UPDATE "Property" SET "name"='Home (main)',"accessNotes"='Gate 3',"updatedAt"=CURRENT_TIMESTAMP WHERE id='p-full';`,
  );
  assert.equal(pin('p-full'), 'MANUAL', 'other edits keep the pin');
  sql(`UPDATE "Property" SET "address"='Villa 4, Street 12' WHERE id='p-full';`);
  assert.equal(pin('p-full'), 'MANUAL', 'writing the same address keeps the pin');
  sql(`UPDATE "Property" SET "address"='Villa 5, Street 12' WHERE id='p-full';`);
  assert.equal(pin('p-full'), 'none', 'a new address clears the pin');
  sql(`UPDATE "Property" SET "city"='Dubai' WHERE id='p-bare';`);
  assert.equal(pin('p-bare'), 'none', 'adding a city clears the pin');
  sql(`UPDATE "Property" SET "postalCode"='11111' WHERE id='p-geo';`);
  assert.equal(pin('p-geo'), 'none', 'a new postal code clears the provider pin and its place id');
  assert.equal(
    sql(
      `SELECT count(*) FROM "Property" WHERE id IN ('p-full','p-bare','p-geo') AND ("latitude" IS NOT NULL OR "longitude" IS NOT NULL OR "locatedAt" IS NOT NULL OR "locationPlaceId" IS NOT NULL);`,
    ),
    '0',
  );
  sql(`UPDATE "Property" SET "address"='2 Nowhere Lane' WHERE id='p-none';`);
  assert.equal(pin('p-none'), 'none', 'a new address clears a lookup that found nothing');
  sql(
    `UPDATE "Property" SET "address"='Villa 6', "latitude"=1, "longitude"=2, "locationSource"='MANUAL', "locatedAt"=CURRENT_TIMESTAMP WHERE id='p-full';`,
  );
  assert.equal(pin('p-full'), 'none', 'a pin written with a new address in the same statement is cleared too');
  evidence.checks.push(
    'Changing the address, city or postal code clears the pin on every path (including a lookup that found nothing, and a pin written in the same statement); other edits and rewriting the same address keep it',
  );
  sql(
    `UPDATE "Property" SET "latitude"=25.2,"longitude"=55.27,"locationSource"='GEOCODED',"locatedAt"=CURRENT_TIMESTAMP,"locationPlaceId"='ChIJ-two' WHERE id='p-geo';`,
  );
  const rejected = [];
  const reject = (label, statement) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(/Property_location_check/.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      constraint: 'Property_location_check',
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  };
  reject('coordinates without a source', `UPDATE "Property" SET "latitude"=1,"longitude"=2 WHERE id='p-bare';`);
  reject(
    'a source without coordinates',
    `UPDATE "Property" SET "locationSource"='MANUAL',"locatedAt"=CURRENT_TIMESTAMP WHERE id='p-bare';`,
  );
  reject('a latitude without a longitude', `UPDATE "Property" SET "longitude"=NULL WHERE id='p-geo';`);
  reject('a latitude beyond the pole', `UPDATE "Property" SET "latitude"=90.5 WHERE id='p-geo';`);
  reject('a longitude beyond the date line', `UPDATE "Property" SET "longitude"=-180.01 WHERE id='p-geo';`);
  reject('a coordinate that is not a number', `UPDATE "Property" SET "latitude"='NaN' WHERE id='p-geo';`);
  reject('an infinite coordinate', `UPDATE "Property" SET "longitude"='Infinity' WHERE id='p-geo';`);
  reject('a pin without a time', `UPDATE "Property" SET "locatedAt"=NULL WHERE id='p-geo';`);
  reject('an unknown source', `UPDATE "Property" SET "locationSource"='GPS' WHERE id='p-geo';`);
  reject('a place id on a pin placed by hand', `UPDATE "Property" SET "locationSource"='MANUAL' WHERE id='p-geo';`);
  reject('an empty place id', `UPDATE "Property" SET "locationPlaceId"='' WHERE id='p-geo';`);
  reject(
    'coordinates on a lookup that found nothing',
    `UPDATE "Property" SET "locationSource"='NOT_FOUND',"locationPlaceId"=NULL WHERE id='p-geo';`,
  );
  reject(
    'a lookup that found nothing without a time',
    `UPDATE "Property" SET "locationSource"='NOT_FOUND',"locatedAt"=NULL WHERE id='p-none';`,
  );
  reject('a time without a source', `UPDATE "Property" SET "locatedAt"=CURRENT_TIMESTAMP WHERE id='p-bare';`);
  reject('a place id without a source', `UPDATE "Property" SET "locationPlaceId"='ChIJ-orphan' WHERE id='p-bare';`);
  reject(
    'a provider pin with a latitude only',
    `UPDATE "Property" SET "latitude"=1,"locationSource"='GEOCODED',"locatedAt"=CURRENT_TIMESTAMP WHERE id='p-bare';`,
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_build_array("latitude","longitude","locationSource","locationPlaceId") FROM "Property" WHERE id='p-geo';`,
    ),
    [25.2, 55.27, 'GEOCODED', 'ChIJ-two'],
    'refused changes leave the row unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: coordinates and source out of step, a half pin, coordinates out of range, NaN or infinite, a pin without a time, an unknown source, a place id on a hand-placed pin or empty, coordinates on a lookup that found nothing, and a time or place id without a source`,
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
  const output = resolve(root, 'test-results/evidence/property-location-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Property location rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
