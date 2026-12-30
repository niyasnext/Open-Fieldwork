// node --env-file=.env tests/migrations/client-name-details.mjs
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
const database = `fieldwork_migration_names_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const exactName = /^fieldwork_migration_names_\d{13}_[a-f0-9]{8}$/;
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
  command: 'node --env-file=.env tests/migrations/client-name-details.mjs',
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
    INSERT INTO "Company" (id,name,"timeZone") VALUES ('co-a','Names fixture','Asia/Kolkata');
    INSERT INTO "Client" (id,"companyId",name,email,"updatedAt") VALUES ('c-person','co-a','Asha Rao','asha@example.invalid','2026-10-18T07:00:00.000'),('c-company','co-a','Alder Works',NULL,'2026-10-18T07:00:00.000');
    COMMIT;`);
  const clients = () => data(`SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "Client" t;`);
  const after = clients();
  assert.deepEqual(
    after.map((row) => [row.title, row.firstName, row.lastName, row.companyName, row.companyNamePrimary]),
    [
      [null, null, null, null, false],
      [null, null, null, null, false],
    ],
  );
  evidence.checks.push('A client starts with no name parts and not commercial');
  const client = (id, values = {}) => {
    const row = {
      id,
      companyId: 'co-a',
      name: 'Asha Rao',
      title: null,
      firstName: 'Asha',
      lastName: 'Rao',
      companyName: null,
      companyNamePrimary: false,
      updatedAt: '2026-10-18T07:00:00.000',
      ...values,
    };
    const columns = Object.keys(row);
    return `INSERT INTO "Client" (${columns.map(identifier).join(',')}) VALUES (${columns.map((key) => (row[key] === null ? 'NULL' : typeof row[key] === 'boolean' ? row[key] : quote(row[key]))).join(',')});`;
  };
  sql(
    client('n-person', { title: 'MS' }) +
      client('n-first-only', { name: 'Asha', lastName: null }) +
      client('n-with-company', { companyName: 'Alder Works' }) +
      client('n-commercial', { name: 'Alder Works', companyName: 'Alder Works', companyNamePrimary: true }) +
      client('n-company-only', { name: 'Alder Works', firstName: null, lastName: null, companyName: 'Alder Works' }),
  );
  assert.equal(sql(`SELECT count(*) FROM "Client" WHERE id LIKE 'n-%';`), '5');
  sql(`UPDATE "Client" SET "companyNamePrimary"=false, name='Asha Rao' WHERE id='n-commercial';`);
  evidence.checks.push(
    'Clients with a title and first and last name, a first name only, a person with a company, a commercial client shown by its company name, and a company name only store; turning the company name off as the primary name with the matching name updates',
  );
  const rejected = [];
  const reject = (label, statement) => {
    let output;
    try {
      output = sql(statement, database, true);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    }
    assert.ok(/Client_name_parts_check/.test(output), `${label}: unexpected rejection ${output.slice(0, 700)}`);
    rejected.push({
      label,
      sqlState: output.match(/ERROR:\s+(\w{5}):/)?.[1] ?? null,
      reason: output.match(/ERROR:\s+\w{5}:\s+([^\n]+)/)?.[1]?.slice(0, 200) ?? null,
    });
  };
  reject('an unknown title', client('bad', { title: 'SIR' }));
  reject(
    'a title without a first or last name',
    client('bad', { name: 'Alder Works', title: 'MR', firstName: null, lastName: null, companyName: 'Alder Works' }),
  );
  reject('an empty first name', client('bad', { name: 'Rao', firstName: '' }));
  reject('an untrimmed last name', client('bad', { name: 'Asha Rao ', lastName: 'Rao ' }));
  reject('a company name over 200 characters', client('bad', { companyName: 'x'.repeat(201) }));
  reject('the company as the primary name without a company name', client('bad', { companyNamePrimary: true }));
  reject('a name that is not the first and last name', client('bad', { name: 'Someone else' }));
  reject(
    'a commercial client named after the person',
    client('bad', { name: 'Asha Rao', companyName: 'Alder Works', companyNamePrimary: true }),
  );
  reject('renaming a client away from its parts', `UPDATE "Client" SET name='Renamed' WHERE id='n-person';`);
  reject(
    'clearing the company of a commercial client',
    `UPDATE "Client" SET "companyNamePrimary"=true, name='Alder Works', "companyName"=NULL WHERE id='n-with-company';`,
  );
  assert.equal(sql(`SELECT count(*) FROM "Client" WHERE id='bad';`), '0');
  assert.equal(sql(`SELECT name FROM "Client" WHERE id='n-person';`), 'Asha Rao');
  evidence.rejectedMutations = rejected;
  evidence.checks.push(
    `${rejected.length} mutations rejected: an unknown title or a title alone, empty, untrimmed or long parts, the company as the primary name without one, and names that are not the name the parts make (on insert and update)`,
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
  const output = resolve(root, 'test-results/evidence/client-name-details-migration.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
}
if (failure) {
  console.error(`Client name details rules failed: ${String(failure.message).slice(0, 500)}`);
  process.exitCode = 1;
} else console.log(`PASS ${evidence.rejectedMutations.length} rejections ${evidence.cleanup}`);
