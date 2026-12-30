// node --env-file=.env tests/migrations/area-off-level.mjs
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
const database = `fieldwork_migration_off_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_off_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/area-off-level.mjs',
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
  const menu = { clients: true, requests: true, quotes: true, jobs: true, invoices: true };
  const manager = {
    clients: 'DELETE',
    requests: 'DELETE',
    quotes: 'DELETE',
    jobs: 'DELETE',
    invoices: 'DELETE',
    schedule: 'DELETE_ALL',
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
  };
  const crewLead = {
    ...manager,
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
    expenses: 'OWN',
    showPricing: true,
    payments: false,
    jobCosting: false,
    reports: false,
    clientCommunications: false,
    filesAndMedia: false,
    notes: 'VIEW_ALL',
    menu,
  };
  const mixed = { ...viewer, clients: 'EDIT', notes: 'RECORDS' };
  const settings = (value) => quote(JSON.stringify(value));
  sql(`INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Area off fixture','Asia/Kolkata');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role,permissions) VALUES
      ('u-admin','co-a','admin@example.invalid','Admin','x','ADMIN',NULL),
      ('u-field','co-a','field@example.invalid','Field','x','FIELD',NULL),
      ('u-default','co-a','default@example.invalid','Default office','x','OFFICE',NULL),
      ('u-manager','co-a','manager@example.invalid','Manager','x','OFFICE',${settings(manager)}),
      ('u-lead','co-a','lead@example.invalid','Crew lead','x','OFFICE',${settings(crewLead)}),
      ('u-viewer','co-a','viewer@example.invalid','Viewer','x','OFFICE',${settings(viewer)}),
      ('u-mixed','co-a','mixed@example.invalid','Clients only','x','OFFICE',${settings(mixed)});`);
  // Areas that are off can be stored, alone or together, with view-only or editing elsewhere.
  const allOff = { ...viewer, requests: 'NONE', quotes: 'NONE', jobs: 'NONE', invoices: 'NONE' };
  const salesOnly = {
    ...crewLead,
    jobs: 'NONE',
    invoices: 'NONE',
    schedule: 'VIEW_ALL',
    payments: true,
    notes: 'RECORDS',
  };
  sql(`UPDATE "User" SET permissions=${settings(allOff)} WHERE id='u-viewer';
    UPDATE "User" SET permissions=${settings(salesOnly)} WHERE id='u-lead';
    UPDATE "User" SET permissions=${settings({ ...mixed, quotes: 'NONE', showPricing: false })} WHERE id='u-mixed';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, permissions->>'requests', permissions->>'quotes', permissions->>'jobs', permissions->>'invoices') ORDER BY id) FROM "User" WHERE permissions IS NOT NULL;`,
    ),
    [
      ['u-lead', 'EDIT', 'EDIT', 'NONE', 'NONE'],
      ['u-manager', 'DELETE', 'DELETE', 'DELETE', 'DELETE'],
      ['u-mixed', 'VIEW', 'NONE', 'VIEW', 'VIEW'],
      ['u-viewer', 'NONE', 'NONE', 'NONE', 'NONE'],
    ],
  );
  evidence.checks.push(
    'Off can be stored: every area off on a view-only seat; jobs and invoices off for a seller who still takes payments on quotes; quotes off without pricing',
  );
  const rejected = [];
  const reject = (label, statement) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(output.includes('User_permissions_check'), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      constraint: 'User_permissions_check',
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  };
  reject(
    'clients off',
    `UPDATE "User" SET permissions=${settings({ ...viewer, clients: 'NONE' })} WHERE id='u-viewer';`,
  );
  reject(
    'a lower-case off level',
    `UPDATE "User" SET permissions=${settings({ ...viewer, quotes: 'none' })} WHERE id='u-viewer';`,
  );
  reject(
    'job costing with jobs off',
    `UPDATE "User" SET permissions=${settings({ ...manager, jobs: 'NONE', schedule: 'EDIT_ALL' })} WHERE id='u-manager';`,
  );
  reject(
    'payments with quotes and invoices off',
    `UPDATE "User" SET permissions=${settings({ ...manager, quotes: 'NONE', invoices: 'NONE', jobCosting: true })} WHERE id='u-manager';`,
  );
  reject(
    'payments with quotes off and invoices view only',
    `UPDATE "User" SET permissions=${settings({ ...manager, quotes: 'NONE', invoices: 'VIEW' })} WHERE id='u-manager';`,
  );
  reject(
    'editing jobs without editing a schedule still refused',
    `UPDATE "User" SET permissions=${settings({ ...viewer, jobs: 'EDIT', schedule: 'VIEW_ALL' })} WHERE id='u-viewer';`,
  );
  reject(
    'editing quotes without pricing still refused',
    `UPDATE "User" SET permissions=${settings({ ...viewer, quotes: 'EDIT', showPricing: false })} WHERE id='u-viewer';`,
  );
  assert.equal(
    sql(`SELECT permissions->>'quotes' FROM "User" WHERE id='u-viewer';`),
    'NONE',
    'rejected settings leave the row unchanged',
  );
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: clients off, a lower-case level, job costing without viewing jobs, payments without editing quotes or invoices (two ways), and the earlier job-editing and pricing rules`,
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
  const output = resolve(root, 'test-results/evidence/area-off-level-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Area off level rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
