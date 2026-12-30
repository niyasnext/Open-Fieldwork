// node --env-file=.env tests/migrations/office-permissions.mjs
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
const database = `fieldwork_migration_permissions_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_permissions_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/office-permissions.mjs',
  migrationSha256: {},
  checks: [],
};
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
const json = (value) => quote(JSON.stringify(value));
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
  sql(`
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Permission fixture A','Asia/Kolkata'),('co-b','Permission fixture B','America/New_York');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role,active,"hourlyCostCents","createdAt") VALUES
      ('admin-a','co-a','admin-a@example.invalid','Admin A','scrypt:fixture','ADMIN',true,0,'2026-10-01T04:30:00.123'),
      ('office-a','co-a','office-a@example.invalid','Office A','scrypt:fixture','OFFICE',true,2500,'2026-10-01T04:31:00.456'),
      ('office-b','co-a','office-b@example.invalid','Office B','scrypt:fixture','OFFICE',true,2600,'2026-10-01T04:32:00.789'),
      ('field-a','co-a','field-a@example.invalid','Field A','scrypt:fixture','FIELD',true,1800,'2026-10-01T04:33:00.000'),
      ('office-old','co-a','office-old@example.invalid','Office inactive','scrypt:fixture','OFFICE',false,0,'2026-09-01T04:33:00.000'),
      ('office-other','co-b','office-other@example.invalid','Office other company','scrypt:fixture','OFFICE',true,0,'2026-10-01T04:34:00.000');
    INSERT INTO "Session" (id,"tokenHash","userId","expiresAt","createdAt") VALUES ('session-office','hash-office','office-a','2026-11-01T00:00:00.000','2026-10-01T05:00:00.000');
  `);
  assert.equal(
    sql(`SELECT count(*) FROM "User" WHERE permissions IS NOT NULL;`),
    '0',
    'a user starts without settings; office users then read as the manager preset',
  );
  evidence.checks.push('Every user starts without settings');
  sql(`UPDATE "User" SET permissions=${json(manager)} WHERE id='office-a';
    UPDATE "User" SET permissions=${json(crewLead)} WHERE id='office-b';
    UPDATE "User" SET permissions=${json(viewer)} WHERE id='office-other';
    UPDATE "User" SET permissions=${json({ ...viewer, showPricing: false })} WHERE id='office-old';
    UPDATE "User" SET permissions=${json({ ...manager, quotes: 'VIEW' })} WHERE id='office-a';`);
  evidence.checks.push(
    'Manager, crew lead and viewer presets, a viewer without pricing and a manager whose payments rely on invoice editing alone are accepted',
  );
  const rejected = [];
  const reject = (label, statement) => {
    const output = sql(statement, database, true);
    assert.ok(output.includes('User_permissions_check'), `${label}: unexpected rejection ${output.slice(0, 800)}`);
    rejected.push({
      label,
      constraint: 'User_permissions_check',
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
    });
  };
  const set = (id, value) =>
    `UPDATE "User" SET permissions=${typeof value === 'string' ? value : json(value)} WHERE id='${id}';`;
  reject('administrators store no settings', set('admin-a', manager));
  reject('field users store no settings', set('field-a', viewer));
  reject('a role change must clear settings first', `UPDATE "User" SET role='ADMIN' WHERE id='office-b';`);
  reject('settings are an object', set('office-b', `'[]'::jsonb`));
  const { reports: _reports, ...missing } = crewLead;
  reject('every key is present', set('office-b', missing));
  reject('unknown keys are refused', set('office-b', { ...crewLead, sms: true }));
  reject('record levels use the vocabulary', set('office-b', { ...crewLead, quotes: 'OWN' }));
  reject('schedule scope uses the vocabulary', set('office-b', { ...crewLead, schedule: 'OWN' }));
  reject('switches are booleans', set('office-b', { ...crewLead, reports: 'false' }));
  reject('editing quotes needs pricing', set('office-b', { ...viewer, quotes: 'EDIT', showPricing: false }));
  reject('editing invoices needs pricing', set('office-b', { ...viewer, invoices: 'DELETE', showPricing: false }));
  reject('editing jobs needs schedule editing', set('office-b', { ...viewer, jobs: 'EDIT' }));
  reject(
    'payments need pricing',
    set('office-b', { ...crewLead, showPricing: false, quotes: 'VIEW', invoices: 'VIEW' }),
  );
  reject('payments need client editing', set('office-b', { ...crewLead, clients: 'VIEW' }));
  reject('payments need quote or invoice editing', set('office-b', { ...crewLead, quotes: 'VIEW', invoices: 'VIEW' }));
  reject("job costing needs everyone's timesheets", set('office-b', { ...manager, timesheets: 'OWN' }));
  reject('reports need pricing', set('office-b', { ...viewer, showPricing: false, reports: true }));
  assert.deepEqual(
    data(`SELECT jsonb_object_agg(id, permissions) FROM "User" WHERE id IN ('office-b','admin-a','field-a');`),
    { 'office-b': crewLead, 'admin-a': null, 'field-a': null },
    'Rejected statements leave rows unchanged',
  );
  sql(`UPDATE "User" SET permissions=NULL WHERE id='office-b'; UPDATE "User" SET role='ADMIN' WHERE id='office-b';`);
  evidence.checks.push('Clearing settings first allows a promotion to administrator');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(`${rejected.length} invalid settings rejected by User_permissions_check; valid rows unchanged`);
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
  const output = resolve(root, 'test-results/evidence/office-permissions-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Permission rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
