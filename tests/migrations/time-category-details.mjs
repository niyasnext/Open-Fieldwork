// node --env-file=.env tests/migrations/time-category-details.mjs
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
const database = `fieldwork_migration_time_details_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_time_details_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/time-category-details.mjs',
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
    const text = readFileSync(resolve(dir, name, 'migration.sql'), 'utf8');
    sql(text);
    evidence.migrationSha256[name] = sha(text);
  };
  migrations.forEach(apply);
  sql(`INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Time fixture A','Asia/Kolkata');
    INSERT INTO "TimeCategory" (id,"companyId",code,name,payable,"builtIn",active,version,"updatedAt") VALUES
      ('c-office','co-a','OFFICE','Office',true,true,true,1,now()), ('c-custom','co-a','CUSTOM_1','Workshop',true,false,true,1,now());`);
  sql(`UPDATE "TimeCategory" SET description = 'Servicing mowers', icon = 'wrench' WHERE id = 'c-custom';`);
  sql(`UPDATE "TimeCategory" SET description = repeat('x', 200), icon = 'sprout' WHERE id = 'c-custom';`);
  evidence.checks.push('A custom activity takes a description of up to 200 characters and an icon from the set');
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
  reject(
    'an icon on a built-in activity',
    `UPDATE "TimeCategory" SET icon = 'phone' WHERE id = 'c-office';`,
    /TimeCategory_details_check/,
  );
  reject(
    'a description on a built-in activity',
    `UPDATE "TimeCategory" SET description = 'Desk work' WHERE id = 'c-office';`,
    /TimeCategory_details_check/,
  );
  reject(
    'an icon outside the set',
    `UPDATE "TimeCategory" SET icon = 'rocket' WHERE id = 'c-custom';`,
    /TimeCategory_details_check/,
  );
  reject(
    'a blank description',
    `UPDATE "TimeCategory" SET description = '   ' WHERE id = 'c-custom';`,
    /TimeCategory_details_check/,
  );
  reject(
    'a description over 200 characters',
    `UPDATE "TimeCategory" SET description = repeat('x', 201) WHERE id = 'c-custom';`,
    /TimeCategory_details_check/,
  );
  evidence.rejectedMutations = rejected;
  assert.deepEqual(
    data(
      `SELECT jsonb_build_object('icon', icon, 'length', char_length(description)) FROM "TimeCategory" WHERE id = 'c-custom';`,
    ),
    { icon: 'sprout', length: 200 },
    'refused writes change nothing',
  );
  evidence.checks.push(
    `${rejected.length} mutations rejected: an icon or a description on a built-in activity, an icon outside the set, a blank description and one over 200 characters`,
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
  const output = resolve(root, 'test-results/evidence/time-category-details-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Time category details rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
