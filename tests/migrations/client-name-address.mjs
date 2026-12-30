// node --env-file=.env tests/migrations/client-name-address.mjs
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
const database = `fieldwork_migration_name_address_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_name_address_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-name-address.mjs',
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
  const viewer = {
    clients: 'VIEW',
    requests: 'VIEW',
    quotes: 'VIEW',
    jobs: 'VIEW',
    invoices: 'VIEW',
    schedule: 'VIEW_ALL',
    timesheets: 'OWN',
    expenses: 'ALL',
    showPricing: true,
    payments: false,
    jobCosting: false,
    reports: false,
    clientCommunications: false,
    filesAndMedia: false,
    notes: 'VIEW_ALL',
    menu,
  };
  const areasOff = {
    ...viewer,
    requests: 'NONE',
    quotes: 'NONE',
    jobs: 'NONE',
    invoices: 'NONE',
    notes: 'JOBS',
    menu: { ...menu, clients: false },
  };
  const own = { ...viewer, schedule: 'COMPLETE_OWN', expenses: 'OWN', timesheets: 'TIMERS' };
  // What the "client name and address only" level stores: the level and everything it rules out turned off (as common/permissions.ts closes it).
  const nameAddress = {
    ...areasOff,
    clients: 'NAME_ADDRESS',
    schedule: 'COMPLETE_OWN',
    expenses: 'OWN',
    showPricing: false,
  };
  const settings = (value) => quote(JSON.stringify(value));
  sql(`INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Name and address fixture','Asia/Dubai');
    INSERT INTO "User" (id,"companyId",email,name,"passwordHash",role,permissions) VALUES
      ('u-admin','co-a','admin@example.invalid','Admin','x','ADMIN',NULL),
      ('u-field','co-a','field@example.invalid','Field','x','FIELD',NULL),
      ('u-default','co-a','default@example.invalid','Default office','x','OFFICE',NULL),
      ('u-manager','co-a','manager@example.invalid','Manager','x','OFFICE',${settings(manager)}),
      ('u-viewer','co-a','viewer@example.invalid','Viewer','x','OFFICE',${settings(viewer)}),
      ('u-off','co-a','off@example.invalid','Areas off','x','OFFICE',${settings(areasOff)}),
      ('u-own','co-a','own@example.invalid','Own schedule','x','OFFICE',${settings(own)});`);
  // The level can be stored, from its own schedule up to editing it, timers or their own time, their own expenses or none.
  sql(`UPDATE "User" SET permissions=${settings(nameAddress)} WHERE id='u-off';
    UPDATE "User" SET permissions=${settings({ ...nameAddress, schedule: 'EDIT_OWN', timesheets: 'TIMERS', expenses: 'NONE' })} WHERE id='u-own';`);
  assert.deepEqual(
    data(
      `SELECT jsonb_agg(jsonb_build_array(id, permissions->>'clients', permissions->>'schedule', permissions->>'expenses') ORDER BY id) FROM "User" WHERE id IN ('u-off','u-own');`,
    ),
    [
      ['u-off', 'NAME_ADDRESS', 'COMPLETE_OWN', 'OWN'],
      ['u-own', 'NAME_ADDRESS', 'EDIT_OWN', 'NONE'],
    ],
  );
  evidence.checks.push(
    '"Client name and address only" can be stored with their own schedule (completing or editing), timers or their own time, and their own expenses or none',
  );
  const rejected = [];
  const reject = (label, change) => {
    const statement = `UPDATE "User" SET permissions=${settings({ ...nameAddress, ...change })} WHERE id='u-off';`;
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
  for (const area of ['requests', 'quotes', 'jobs', 'invoices']) reject(`viewing ${area}`, { [area]: 'VIEW' });
  reject("everyone's schedule", { schedule: 'VIEW_ALL' });
  reject("editing everyone's schedule", { schedule: 'EDIT_ALL' });
  reject("everyone's timesheets", { timesheets: 'ALL' });
  reject("everyone's expenses", { expenses: 'ALL' });
  reject('all notes', { notes: 'VIEW_ALL' });
  reject('notes by record permissions', { notes: 'RECORDS' });
  reject('the client list on the menu', { menu });
  reject('show pricing', { showPricing: true });
  reject('client communications', { clientCommunications: true });
  reject('files and media', { filesAndMedia: true });
  reject('reports', { reports: true });
  reject('clients off (never a level)', { clients: 'NONE' });
  reject('a lower-case level', { clients: 'name_address' });
  assert.equal(
    sql(`SELECT permissions->>'clients' || ':' || (permissions->>'showPricing') FROM "User" WHERE id='u-off';`),
    'NAME_ADDRESS:false',
    'rejected settings leave the row unchanged',
  );
  // Full client levels keep every combination they had.
  sql(`UPDATE "User" SET permissions=${settings({ ...viewer, notes: 'RECORDS' })} WHERE id='u-viewer';`);
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: any of requests, quotes, jobs or invoices viewed, everyone's schedule (viewing or editing), timesheets or expenses, notes beyond jobs and visits (two ways), the client list on the menu, pricing, client communications, files, reports, clients off and a lower-case level; full client levels are unaffected`,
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
  const output = resolve(root, 'test-results/evidence/client-name-address-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client name and address rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
