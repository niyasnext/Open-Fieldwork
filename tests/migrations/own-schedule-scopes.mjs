// node --env-file=.env tests/migrations/own-schedule-scopes.mjs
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
const database = `fieldwork_migration_osch_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_osch_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/own-schedule-scopes.mjs',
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
  const menu = { clients: true, requests: true, quotes: true, jobs: true, invoices: true };
  const settings = (overrides = {}) =>
    quote(
      JSON.stringify({
        clients: 'DELETE',
        requests: 'DELETE',
        quotes: 'DELETE',
        jobs: 'DELETE',
        invoices: 'DELETE',
        schedule: 'EDIT_ALL',
        timesheets: 'ALL',
        expenses: 'ALL',
        showPricing: true,
        payments: true,
        jobCosting: true,
        reports: true,
        clientCommunications: true,
        filesAndMedia: true,
        notes: 'DELETE_ALL',
        menu,
        ...overrides,
      }),
    );
  const crewLead = {
    clients: 'EDIT',
    requests: 'EDIT',
    quotes: 'EDIT',
    jobs: 'EDIT',
    invoices: 'EDIT',
    jobCosting: false,
    reports: false,
  };
  const viewer = {
    clients: 'VIEW',
    requests: 'VIEW',
    quotes: 'VIEW',
    jobs: 'VIEW',
    invoices: 'VIEW',
    schedule: 'VIEW_ALL',
    timesheets: 'OWN',
    payments: false,
    jobCosting: false,
    reports: false,
    clientCommunications: false,
    filesAndMedia: false,
    notes: 'VIEW_ALL',
  };
  sql(`INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Own schedule fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role,permissions) VALUES
      ('u-admin','co-a','admin@example.invalid','Admin','x','ADMIN',NULL),
      ('u-field','co-a','field@example.invalid','Field','x','FIELD',NULL),
      ('u-default','co-a','default@example.invalid','Default office','x','OFFICE',NULL),
      ('u-manager','co-a','manager@example.invalid','Manager','x','OFFICE',${settings()}),
      ('u-lead','co-a','lead@example.invalid','Crew lead','x','OFFICE',${settings(crewLead)}),
      ('u-viewer','co-a','viewer@example.invalid','Viewer','x','OFFICE',${settings(viewer)});`);
  const senior = { ...crewLead, schedule: 'EDIT_OWN', timesheets: 'OWN', clientCommunications: false };
  sql(`UPDATE "User" SET permissions=${settings(senior)} WHERE id='u-lead';
    UPDATE "User" SET permissions=${settings({ ...viewer, schedule: 'VIEW_OWN' })} WHERE id='u-viewer';
    UPDATE "User" SET permissions=${settings({ ...viewer, schedule: 'COMPLETE_OWN' })} WHERE id='u-default';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, permissions->>'schedule', permissions->>'jobs') ORDER BY id) FROM "User" WHERE role='OFFICE';`,
    ),
    [
      ['u-default', 'COMPLETE_OWN', 'VIEW'],
      ['u-lead', 'EDIT_OWN', 'EDIT'],
      ['u-manager', 'EDIT_ALL', 'DELETE'],
      ['u-viewer', 'VIEW_OWN', 'VIEW'],
    ],
  );
  evidence.checks.push(
    'Own-schedule settings can be stored: a senior field crew member edits jobs with their own schedule; viewing and completing their own schedule go with viewing jobs',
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
    'an unknown schedule level',
    `UPDATE "User" SET permissions=${settings({ schedule: 'OWN' })} WHERE id='u-manager';`,
    'User_permissions_check',
  );
  reject(
    "editing jobs with only completing one's own schedule",
    `UPDATE "User" SET permissions=${settings({ ...senior, schedule: 'COMPLETE_OWN' })} WHERE id='u-lead';`,
    'User_permissions_check',
  );
  reject(
    "editing jobs with only viewing one's own schedule",
    `UPDATE "User" SET permissions=${settings({ ...senior, schedule: 'VIEW_OWN' })} WHERE id='u-lead';`,
    'User_permissions_check',
  );
  reject(
    "editing jobs with only viewing everyone's schedule",
    `UPDATE "User" SET permissions=${settings({ ...senior, schedule: 'VIEW_ALL' })} WHERE id='u-lead';`,
    'User_permissions_check',
  );
  reject(
    'settings on a field user',
    `UPDATE "User" SET permissions=${settings(senior)} WHERE id='u-field';`,
    'User_permissions_check',
  );
  reject(
    'a lower-case level',
    `UPDATE "User" SET permissions=${settings({ ...viewer, schedule: 'view_own' })} WHERE id='u-viewer';`,
    'User_permissions_check',
  );
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, permissions->>'schedule') ORDER BY id) FROM "User" WHERE role='OFFICE';`,
    ),
    [
      ['u-default', 'COMPLETE_OWN'],
      ['u-lead', 'EDIT_OWN'],
      ['u-manager', 'EDIT_ALL'],
      ['u-viewer', 'VIEW_OWN'],
    ],
    'rejected statements changed nothing',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: an unknown or lower-case level, editing jobs without editing at least one's own schedule (three ways) and settings on a field user`,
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
  const output = resolve(root, 'test-results/evidence/own-schedule-scopes-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Own schedule scopes rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
