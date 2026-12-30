// node --env-file=.env tests/migrations/baseline-matches-0.1.0.mjs
// Builds one throwaway database from the 113 migrations of 0.1.0 and one from the baseline that replaced them, and
// compares everything in them: schema and rows. Needs the git tag v0.1.0. Never touches the main database.
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { baseline, create, dropAll, dump, name, released, replaced, root, sql } from './lib/databases.mjs';

const before = name('released'),
  after = name('baseline');
let folder;
try {
  folder = released();
  create(before);
  for (const migration of replaced)
    sql(readFileSync(join(folder, 'migrations', migration, 'migration.sql'), 'utf8'), before);
  create(after);
  sql(readFileSync(resolve(root, 'packages/database/prisma/migrations', baseline, 'migration.sql'), 'utf8'), after);
  const expected = dump(before).split('\n'),
    actual = dump(after).split('\n');
  const tables = expected.filter((line) => line.startsWith('CREATE TABLE ')).length;
  assert.ok(tables > 100, `only ${tables} tables in the released database`);
  const different = expected.findIndex((line, index) => line !== actual[index]);
  assert.equal(
    different === -1 && expected.length === actual.length,
    true,
    `line ${different + 1} differs\n  0.1.0:    ${expected[different]}\n  baseline: ${actual[different]}`,
  );
  console.log(`PASS: ${expected.length} dump lines with ${tables} tables, none different`);
} catch (error) {
  console.error(`The baseline differs from 0.1.0: ${String(error.message).slice(0, 1500)}`);
  process.exitCode = 1;
} finally {
  if (folder) rmSync(folder, { recursive: true, force: true });
  dropAll();
}
