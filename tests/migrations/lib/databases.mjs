// Shared by the two guards of the baseline: throwaway local databases, their dumps, and the migrations of 0.1.0.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
export const baseline = '202612310114_baseline';
export const replaced = JSON.parse(readFileSync(resolve(root, 'packages/database/migrations-0.1.0.json'), 'utf8'));
const migrations = 'packages/database/prisma/migrations';
const connection = new URL(process.env.DATABASE_URL ?? '');
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname));
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1';
const username = decodeURIComponent(connection.username);
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
assert.match(username, /^[A-Za-z_][A-Za-z0-9_]*$/);
const run = `${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
const names = new Set();

/** The name of a throwaway database of this run. Only these are ever written to or dropped. */
export function name(suffix) {
  assert.match(suffix, /^[a-z]{1,12}$/);
  const database = `fieldwork_baseline_${run}_${suffix}`;
  names.add(database);
  return database;
}

function docker(command, input) {
  const result = spawnSync('docker', ['exec', '-i', container, ...command], {
    input,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error((result.error?.message ?? result.stderr).slice(0, 1800));
  return result.stdout;
}

export function sql(text, database) {
  assert.ok(database === 'postgres' || names.has(database));
  return docker(['psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', username, '-d', database], text).trim();
}

export const create = (database, template = 'template0') =>
  sql(`CREATE DATABASE "${database}" TEMPLATE "${template}";`, 'postgres');

export function dropAll() {
  for (const database of names) sql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE);`, 'postgres');
  assert.equal(
    sql(`SELECT count(*) FROM pg_database WHERE datname LIKE 'fieldwork_baseline_${run}_%';`, 'postgres'),
    '0',
  );
}

/** Everything pg_dump knows about a database: schema and rows. The token it draws for each dump is left out. */
export function dump(database, { history = true } = {}) {
  assert.ok(names.has(database));
  const text = docker([
    'pg_dump',
    '--no-owner',
    '--column-inserts',
    ...(history ? [] : ['--exclude-table=public._prisma_migrations']),
    '-U',
    username,
    '-d',
    database,
  ]);
  return text.replace(/^\\(un)?restrict .*$/gm, '');
}

export function url(database) {
  assert.ok(names.has(database));
  const target = new URL(connection);
  target.pathname = `/${database}`;
  return target.toString();
}

/** Writes the migrations of 0.1.0, as released, to a temporary folder and returns that folder. */
export function released() {
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (git('rev-parse', '--verify', 'v0.1.0^{commit}').status !== 0)
    throw new Error(
      'The tag v0.1.0 is missing here. Fetch it once: git fetch https://github.com/niyasnext/Open-Fieldwork.git refs/tags/v0.1.0:refs/tags/v0.1.0',
    );
  const listed = git('ls-tree', '--name-only', 'v0.1.0', `${migrations}/`)
    .stdout.split('\n')
    .map((path) => path.split('/').at(-1))
    .filter((folder) => /^\d{12}_/.test(folder));
  assert.deepEqual(listed, replaced, 'migrations-0.1.0.json lists the migrations of the release');
  const folder = mkdtempSync(join(tmpdir(), 'open-fieldwork-0.1.0-'));
  const copy = (path, to) => {
    const file = git('show', `v0.1.0:${path}`);
    assert.equal(file.status, 0, file.stderr);
    mkdirSync(dirname(join(folder, to)), { recursive: true });
    writeFileSync(join(folder, to), file.stdout);
  };
  copy('packages/database/prisma/schema.prisma', 'schema.prisma');
  copy(`${migrations}/migration_lock.toml`, 'migrations/migration_lock.toml');
  for (const migration of replaced)
    copy(`${migrations}/${migration}/migration.sql`, `migrations/${migration}/migration.sql`);
  return folder;
}
