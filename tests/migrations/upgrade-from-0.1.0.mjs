// node --env-file=.env tests/migrations/upgrade-from-0.1.0.mjs
// Runs the upgrade command (pnpm db:migrate, the `migrate` container) against throwaway databases in every state a
// 0.1.0 installation can be in, and checks what it changed. Needs the git tag v0.1.0. Never touches the main database.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { baseline, create, dropAll, dump, name, released, replaced, root, sql, url } from './lib/databases.mjs';

const packageFolder = resolve(root, 'packages/database');
const cli = createRequire(join(packageFolder, 'package.json')).resolve('prisma/build/index.js');
const node = (database, ...args) => {
  const result = spawnSync(process.execPath, args, {
    cwd: packageFolder,
    env: { ...process.env, DATABASE_URL: url(database) },
    encoding: 'utf8',
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};
const upgrade = (database) => node(database, 'migrate.mjs');
const prisma = (database, ...args) => node(database, cli, 'migrate', ...args);
const history = (database) =>
  sql(
    `SELECT count(*) || ' rows, baseline ' || coalesce(string_agg(CASE WHEN rolled_back_at IS NOT NULL THEN 'rolled back' WHEN finished_at IS NULL THEN 'failed' ELSE 'applied' END || ' after ' || applied_steps_count || ' steps', ', ' ORDER BY started_at) FILTER (WHERE migration_name='${baseline}'), 'absent') FROM _prisma_migrations;`,
    database,
  );
// The migrations after the baseline, which the upgrade runs as well.
const migrations = join(packageFolder, 'prisma/migrations');
const newer = readdirSync(migrations)
  .filter((entry) => /^\d/.test(entry) && entry > baseline)
  .sort();
const checks = [];
let folder;
try {
  folder = released();
  const schema = join(folder, 'schema.prisma');

  // A 0.1.0 installation that stopped after 60 migrations, and then the complete one with rows in it.
  const complete = name('complete'),
    partly = name('partly');
  const later = replaced.slice(60);
  const aside = join(folder, 'later');
  mkdirSync(aside);
  for (const migration of later) renameSync(join(folder, 'migrations', migration), join(aside, migration));
  create(partly);
  let result = prisma(partly, 'deploy', '--schema', schema);
  assert.equal(result.status, 0, result.output);
  for (const migration of later) renameSync(join(aside, migration), join(folder, 'migrations', migration));
  create(complete, partly);
  result = prisma(complete, 'deploy', '--schema', schema);
  assert.equal(result.status, 0, result.output);
  sql(
    `INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Upgrade fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role) VALUES ('u-a','co-a','a@example.invalid','Admin','x','ADMIN');
    INSERT INTO "Client" (id,"companyId",name,"updatedAt") VALUES ('client-a','co-a','Client A','2026-10-15T06:59:59.123');
    INSERT INTO "Quote" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('q-a','co-a',1,'client-a','Garden – spring',0,0,0,'2026-10-15T07:00:00.000');
    INSERT INTO "Job" (id,"companyId",number,"clientId",title,"subtotalCents","taxCents","totalCents","updatedAt") VALUES ('job-a','co-a',1,'client-a','Garden care',0,0,0,'2026-10-15T07:00:00.000');`,
    complete,
  );
  assert.equal(history(complete), '113 rows, baseline absent');

  const refused = (database, label, ...messages) => {
    const before = dump(database);
    const { status, output } = upgrade(database);
    assert.equal(status, 1, `${label}: ${output}`);
    for (const message of ['Nothing was changed.', 'Upgrade to v0.1.0 first', ...messages])
      assert.ok(output.includes(message), `${label}: "${message}" is missing in\n${output}`);
    assert.equal(dump(database), before, `${label}: the refusal changed the database`);
    checks.push(`${label} is refused and unchanged`);
  };
  refused(partly, 'a partly migrated database', 'It has 60 of the 113 migrations', `First one missing: ${later[0]}`);

  const failed = name('failed');
  create(failed, complete);
  sql(`UPDATE _prisma_migrations SET finished_at=NULL, logs='test' WHERE migration_name='${replaced.at(-1)}';`, failed);
  refused(failed, 'a database with a failed migration', `Failed: ${replaced.at(-1)}`);

  const undone = name('undone');
  create(undone, complete);
  sql(
    `UPDATE _prisma_migrations SET finished_at=NULL, rolled_back_at=now() WHERE migration_name='${replaced[70]}';`,
    undone,
  );
  refused(undone, 'a database with a migration marked as rolled back', `First one missing: ${replaced[70]}`);

  // Somebody ran `prisma migrate deploy` directly: the baseline fails on the tables that exist and changes nothing.
  const direct = name('direct');
  create(direct, complete);
  result = prisma(direct, 'deploy');
  assert.notEqual(result.status, 0, 'the baseline cannot run on a 0.1.0 database');
  assert.equal(history(direct), '114 rows, baseline failed after 0 steps');

  // What the upgrade may change besides the history: only what the newer migrations do.
  const wanted = name('wanted');
  create(wanted, complete);
  for (const migration of newer) sql(readFileSync(join(migrations, migration, 'migration.sql'), 'utf8'), wanted);
  const rows = dump(wanted, { history: false });
  for (const [database, label, expected] of [
    [complete, 'a complete 0.1.0 database', `${114 + newer.length} rows, baseline applied after 0 steps`],
    [
      direct,
      'the same after a direct prisma migrate deploy',
      `${115 + newer.length} rows, baseline rolled back after 0 steps, applied after 0 steps`,
    ],
  ]) {
    result = upgrade(database);
    assert.equal(result.status, 0, `${label}: ${result.output}`);
    assert.equal(history(database), expected, label);
    assert.equal(dump(database, { history: false }), rows, `${label}: the upgrade changed more than it should`);
    const upgraded = dump(database);
    result = upgrade(database);
    assert.equal(result.status, 0, `${label}, again: ${result.output}`);
    assert.equal(dump(database), upgraded, `${label}: a second run changed something`);
    result = prisma(database, 'status');
    assert.equal(result.status, 0, result.output);
    checks.push(`${label} is upgraded with every row kept; a second run changes nothing`);
  }

  // A new installation, with an empty database and with none.
  const empty = name('empty'),
    none = name('none');
  create(empty);
  for (const [database, label] of [
    [empty, 'an empty database'],
    [none, 'a database that does not exist yet'],
  ]) {
    result = upgrade(database);
    assert.equal(result.status, 0, `${label}: ${result.output}`);
    assert.equal(history(database), `${1 + newer.length} rows, baseline applied after 1 steps`, label);
    const installed = dump(database);
    result = upgrade(database);
    assert.equal(result.status, 0, result.output);
    assert.equal(dump(database), installed, `${label}: a second run changed something`);
    checks.push(`${label} runs the baseline once`);
  }
  console.log(`PASS: ${checks.join('; ')}`);
} catch (error) {
  console.error(`Upgrade from 0.1.0 failed: ${String(error.message).slice(0, 2500)}`);
  process.exitCode = 1;
} finally {
  if (folder) rmSync(folder, { recursive: true, force: true });
  dropAll();
}
