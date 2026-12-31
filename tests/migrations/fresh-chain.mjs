// node --env-file=.env tests/migrations/fresh-chain.mjs [test-results/evidence/<name>.json]
// Applies the full migration chain twice to one exactly named disposable database, compares it with the Prisma
// schema, then drops it. Never touches the main or integration databases.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
const output = process.argv[2] ?? 'test-results/evidence/invoice-delivery-fresh-migration.json';
const expected = readdirSync('packages/database/prisma/migrations').filter((name) => /^\d{12}_/.test(name)).length;
const container = process.env.MIGRATION_TEST_CONTAINER ?? 'open-fieldwork-postgres-1';
assert.match(container, /^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
const main = new URL(process.env.DATABASE_URL);
assert.ok(['127.0.0.1', 'localhost'].includes(main.hostname));
const database = `fieldwork_fresh_${Date.now()}_${randomUUID().replaceAll('-', '').slice(0, 8)}`;
assert.match(database, /^fieldwork_fresh_\d{13}_[a-f0-9]{8}$/);
const psql = (sql, db = 'postgres') => {
  const r = spawnSync(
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
      '-U',
      decodeURIComponent(main.username),
      '-d',
      db,
    ],
    { input: sql, encoding: 'utf8' },
  );
  if (r.status) throw new Error(r.stderr);
  return r.stdout.trim();
};
const target = new URL(main);
target.pathname = `/${database}`;
const prisma = (args) =>
  spawnSync('pnpm', ['exec', 'prisma', ...args], {
    cwd: 'packages/database',
    env: { ...process.env, DATABASE_URL: target.toString() },
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
const evidence = {
  checkedAt: new Date().toISOString(),
  command: `node --env-file=.env tests/migrations/fresh-chain.mjs ${output}`,
  database,
  steps: [],
};
let created = false;
try {
  psql(`CREATE DATABASE "${database}";`);
  created = true;
  for (const step of ['first deploy', 'repeat deploy']) {
    const r = prisma(['migrate', 'deploy']),
      out = `${r.stdout}${r.stderr}`;
    evidence.steps.push({
      step,
      status: r.status,
      applied: (out.match(/^\s+└─ \d+_/gm) || []).length,
      tail: out
        .trim()
        .split('\n')
        .filter((line) => /migration/i.test(line) && !/pris\.ly|deprecated/i.test(line))
        .at(-1),
    });
    assert.equal(r.status, 0, out);
  }
  assert.equal(evidence.steps[0].applied, expected);
  assert.equal(evidence.steps[1].applied, 0);
  evidence.migrations = `${psql('SELECT count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL;', database)}/${expected}`;
  evidence.triggers = psql(
    `SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text IN ('"InvoiceDelivery"','"InvoiceDeliveryItem"');`,
    database,
  );
  evidence.constraints = psql(
    `SELECT string_agg(conname, ',' ORDER BY conname) FROM pg_constraint WHERE conrelid::regclass::text IN ('"InvoiceDelivery"','"InvoiceDeliveryItem"') AND contype IN ('c','f');`,
    database,
  );
  const diff = prisma([
    'migrate',
    'diff',
    '--from-url',
    target.toString(),
    '--to-schema-datamodel',
    'prisma/schema.prisma',
    '--script',
  ]);
  const statements = diff.stdout.split('\n').filter((line) => /^(ALTER|DROP|CREATE)/.test(line));
  evidence.schemaDiff = {
    status: diff.status,
    statementCount: statements.length,
    kinds: [...new Set(statements.map((line) => line.split(' ').slice(0, 2).join(' ')))].sort(),
    deliveryStatements: statements.filter((line) => /InvoiceDelivery/.test(line)),
    note: 'Expected: only SQL-only constraints, indexes and triggers that Prisma cannot model would be dropped, and relations backed by a stricter foreign key re-added; no table or column differences.',
  };
  // A relation in schema.prisma may be backed by a stricter foreign key in SQL (usually one that also holds the company
  // id, or a different delete rule), which Prisma reports as a missing one. It is accepted only when the table really has
  // a foreign key on that column.
  const backed = (line) => {
    const relation = line.match(/^ALTER TABLE "(\w+)" ADD CONSTRAINT "\w+" FOREIGN KEY \("(\w+)"\) REFERENCES "(\w+)"/);
    if (!relation) return false;
    const [, table, column, referenced] = relation;
    return (
      psql(
        `SELECT count(*) FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=ANY(c.conkey) WHERE c.contype='f' AND c.conrelid='"${table}"'::regclass AND c.confrelid='"${referenced}"'::regclass AND a.attname='${column}';`,
        database,
      ) !== '0'
    );
  };
  const drift = statements.filter(
    (line) => !/^(ALTER TABLE .* DROP CONSTRAINT|DROP INDEX)/.test(line) && !backed(line),
  );
  assert.deepEqual(drift, [], `Unexpected schema drift: ${drift.join('\n')}`);
  evidence.status = 'PASS';
} catch (error) {
  evidence.status = 'FAIL';
  evidence.error = String(error.message).slice(0, 1500);
  process.exitCode = 1;
} finally {
  if (created) {
    psql(`DROP DATABASE "${database}" WITH (FORCE);`);
    evidence.cleanup =
      psql(`SELECT count(*) FROM pg_database WHERE datname='${database}';`) === '0'
        ? 'EXACT_DATABASE_DROPPED_AND_ABSENCE_VERIFIED'
        : 'FAILED';
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(evidence, null, 2) + '\n');
  console.log(evidence.status, evidence.migrations, evidence.cleanup, evidence.error ?? '');
}
