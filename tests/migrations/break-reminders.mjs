// node --env-file=.env tests/migrations/break-reminders.mjs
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
const database = `fieldwork_migration_breaks_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_breaks_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/break-reminders.mjs',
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
  const entry = (
    id,
    code,
    name,
    start,
    end,
    extra = '',
  ) => `INSERT INTO "TimeEntry" ("id","companyId","userId","categoryId","categoryCode","categoryName","payable","source","startedAt","endedAt","durationSeconds","durationMinutes","hourlyCostCents","updatedAt"${extra ? ',"breakMinutes"' : ''})
    VALUES (${quote(id)},'co-a','worker-a',${quote(code === 'BREAK' ? 'c-break' : 'c-general')},${quote(code)},${quote(name)},${code === 'BREAK' ? 'false' : 'true'},'TIMER',${quote(start)},${end ? quote(end) : 'NULL'},${end ? 600 : 0},${end ? 10 : 0},1000,CURRENT_TIMESTAMP${extra ? `,${extra}` : ''});`;
  sql(`BEGIN;
    INSERT INTO "Company" ("id","name","timeZone") VALUES ('co-a','Break fixture','Asia/Kolkata');
    INSERT INTO "User" ("id","companyId","name","email","passwordHash","role") VALUES ('worker-a','co-a','Worker','worker@example.invalid','x','FIELD');
    INSERT INTO "TimeCategory" (id,"companyId",code,name,payable,"builtIn",active,version,"updatedAt") VALUES
      ('c-general','co-a','GENERAL','General',true,true,true,1,now()), ('c-break','co-a','BREAK','Break',false,true,true,1,now());
    ${entry('e-break-old', 'BREAK', 'Break', '2026-01-01T09:00:00', '2026-01-01T09:10:00')}
    ${entry('e-general', 'GENERAL', 'General', '2026-01-01T10:00:00', '2026-01-01T10:10:00')}
    COMMIT;`);
  sql(`${entry('e-break-15', 'BREAK', 'Break', '2026-01-02T09:00:00', null, '15')}
    ${entry('e-break-none', 'BREAK', 'Break', '2026-01-03T09:00:00', '2026-01-03T09:10:00')}
    ${entry('e-break-240', 'BREAK', 'Lunch', '2026-01-04T09:00:00', '2026-01-04T09:10:00', '240')}
    UPDATE "TimeEntry" SET "breakMinutes"=30 WHERE id='e-break-old';`);
  evidence.checks.push(
    'A running break with 15 minutes, a break without a length, a break with the longest length (240) and adding a length to a stopped break are stored',
  );
  const rejected = [];
  const reject = (label, statement) => {
    let output;
    try {
      output = sql(`BEGIN; ${statement} COMMIT;`, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(/TimeEntry_break_minutes_check/.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      constraint: 'TimeEntry_break_minutes_check',
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  };
  reject('a length on another activity', `UPDATE "TimeEntry" SET "breakMinutes"=15 WHERE id='e-general';`);
  reject('no minutes', `UPDATE "TimeEntry" SET "breakMinutes"=0 WHERE id='e-break-15';`);
  reject('a negative length', `UPDATE "TimeEntry" SET "breakMinutes"=-5 WHERE id='e-break-15';`);
  reject('more than four hours', `UPDATE "TimeEntry" SET "breakMinutes"=241 WHERE id='e-break-15';`);
  reject(
    'a break with a length turned into another activity',
    `UPDATE "TimeEntry" SET "categoryCode"='GENERAL',"categoryId"='c-general',"categoryName"='General' WHERE id='e-break-15';`,
  );
  reject(
    'a new general entry with a length',
    entry('e-x', 'GENERAL', 'General', '2026-01-05T09:00:00', '2026-01-05T09:10:00', '10'),
  );
  assert.deepEqual(
    data(`SELECT jsonb_agg(jsonb_build_array(id, "categoryCode", "breakMinutes") ORDER BY id) FROM "TimeEntry";`),
    [
      ['e-break-15', 'BREAK', 15],
      ['e-break-240', 'BREAK', 240],
      ['e-break-none', 'BREAK', null],
      ['e-break-old', 'BREAK', 30],
      ['e-general', 'GENERAL', null],
    ],
    'refused changes leave the rows unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: a length on another activity (new or changed), zero, negative or over four hours, and a break with a length turned into another activity`,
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
  const output = resolve(root, 'test-results/evidence/break-reminders-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Break reminders rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
