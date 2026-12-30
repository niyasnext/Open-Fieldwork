#!/usr/bin/env node
// Checks the versioned Prisma migrations (never edit an applied migration; schema changes only through new
// versioned migrations). Read-only.
//
//   node scripts/check-migrations.mjs [--base <git revision>]
//
// - Every folder in packages/database/prisma/migrations is <12-digit timestamp>_<snake_name> with a non-empty
//   migration.sql, in strictly increasing order, and migration_lock.toml names postgresql.
// - With --base (CI passes the pull request base): no migration that existed at that revision was
//   changed, renamed or deleted since; only new folders may appear.
// - One exception, once: the baseline replaces the 113 migrations of 0.1.0. They may only be deleted all together, in
//   the change that adds the baseline. The baseline and the list of the migrations it replaces never change after that.
// - No migration file runs "prisma db push" style resets (DROP SCHEMA public) or drops the Prisma history table.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = 'packages/database/prisma/migrations';
const BASELINE = '202612310114_baseline';
const REPLACED = 'packages/database/migrations-0.1.0.json';
const FIXED = {
  [`${MIGRATIONS}/${BASELINE}/migration.sql`]: 'aa0ca3f88b864184ee207d1d414ea321c05459c16e8e67a8f5da358200336298',
  [REPLACED]: '022bd57ad1ae8c596677f6a4fa96e6a91f698b5ba6c214057cadcb65bbd04c0b',
};

/** Leaves out the deletions of the one allowed replacement: all migrations of 0.1.0, and the baseline added. */
function withoutReplacement(changed, added) {
  const replaced = new Set(
    JSON.parse(readFileSync(resolve(root, REPLACED), 'utf8')).map((name) => `${MIGRATIONS}/${name}/migration.sql`),
  );
  const allowed = ({ status, path }) => status === 'D' && replaced.has(path);
  if (!added.includes(BASELINE) || changed.filter(allowed).length !== replaced.size) return changed;
  return changed.filter((row) => !allowed(row));
}

export function checkMigrations({ dir = resolve(root, MIGRATIONS), changed = [], added = [] } = {}) {
  const problems = [];
  const names = readdirSync(dir)
    .filter((name) => statSync(resolve(dir, name)).isDirectory())
    .sort();
  let previous = '';
  for (const name of names) {
    if (!/^\d{12}_[a-z0-9_]+$/.test(name)) problems.push(`${name}: folder names are <12-digit timestamp>_<snake_case>`);
    if (name.slice(0, 12) <= previous.slice(0, 12)) problems.push(`${name}: its timestamp does not follow ${previous}`);
    previous = name;
    const file = resolve(dir, name, 'migration.sql');
    if (!existsSync(file) || !readFileSync(file, 'utf8').trim()) {
      problems.push(`${name}: migration.sql is missing or empty`);
      continue;
    }
    const sql = readFileSync(file, 'utf8');
    if (/DROP\s+SCHEMA\s+(IF\s+EXISTS\s+)?"?public"?/i.test(sql)) problems.push(`${name}: drops the public schema`);
    if (/DROP\s+TABLE\s+(IF\s+EXISTS\s+)?"?_prisma_migrations"?/i.test(sql))
      problems.push(`${name}: drops the Prisma migration history`);
  }
  // A migration added since the base must come after every migration that already existed (Prisma applies in name order).
  const existing = names.filter((name) => !added.includes(name));
  for (const name of added) {
    const later = existing.filter((other) => other > name);
    if (later.length)
      problems.push(
        `${name}: added before the existing ${later.at(-1)}; a new migration must sort after every applied one`,
      );
  }
  const lock = resolve(dir, 'migration_lock.toml');
  if (!existsSync(lock) || !/provider\s*=\s*"postgresql"/.test(readFileSync(lock, 'utf8')))
    problems.push('migration_lock.toml must name provider = "postgresql"');
  for (const [path, sha256] of Object.entries(FIXED)) {
    const file = resolve(root, path);
    const text = existsSync(file) ? readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : '';
    if (createHash('sha256').update(text).digest('hex') !== sha256)
      problems.push(`${path}: changed or missing; the baseline and what it replaces never change (add a migration)`);
  }
  for (const { status, path } of withoutReplacement(changed, added))
    problems.push(
      `${path}: ${status === 'D' ? 'deleted' : status.startsWith('R') ? 'renamed' : 'changed'} after it existed; applied migrations are never edited (add a corrective migration)`,
    );
  return { count: names.length, latest: names.at(-1), problems };
}

/** Migration files changed since <base>: changed ones (M, D, R; never allowed) and added folders (A). */
export function changedSince(base) {
  const output = execFileSync('git', ['diff', '--name-status', '-M', base, 'HEAD', '--', MIGRATIONS], {
    cwd: root,
    encoding: 'utf8',
  });
  const rows = output
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'));
  const changed = rows.filter(([status]) => !status.startsWith('A')).map(([status, path]) => ({ status, path }));
  const added = [
    ...new Set(
      rows
        .filter(([status]) => status.startsWith('A'))
        .map(([, path]) => path.split('/').at(-2))
        .filter((name) => /^\d{12}_/.test(name ?? '')),
    ),
  ];
  return { changed, added };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--base');
  let changed = [],
    added = [];
  if (i > 0) {
    const base = process.argv[i + 1];
    try {
      execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`], { cwd: root, stdio: 'ignore' });
      ({ changed, added } = changedSince(base));
    } catch {
      console.log(`base ${base} is not available here; checking the folder only`);
    }
  }
  const result = checkMigrations({ changed, added });
  for (const problem of result.problems) console.log(`FAIL ${problem}`);
  console.log(`${result.problems.length ? 'FAILED' : 'PASSED'}: ${result.count} migrations, latest ${result.latest}`);
  process.exit(result.problems.length ? 1 : 0);
}
