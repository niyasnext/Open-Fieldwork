// pnpm db:migrate and the `migrate` container: applies the migrations that this database does not have yet.
//
// The 113 migrations of Open Fieldwork 0.1.0 (migrations-0.1.0.json) were replaced by one baseline. An empty database
// runs the baseline. A database that has all 113 already has everything in it, so the baseline is only recorded there.
// A database that has some of them, or one that failed, is refused before anything is changed.
import { PrismaClient } from '@prisma/client';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const BASELINE = '202612310114_baseline';
const replaced = JSON.parse(readFileSync(new URL('./migrations-0.1.0.json', import.meta.url), 'utf8'));

/** The migrations recorded in the database, by name: 'applied', 'failed' or 'rolled back'. */
async function recorded() {
  const db = new PrismaClient({ log: [] });
  const states = new Map();
  try {
    await db.$connect();
    const [{ history }] = await db.$queryRaw`SELECT to_regclass('_prisma_migrations')::text AS history`;
    if (!history) return states;
    const rows = await db.$queryRaw`
      SELECT migration_name AS name, finished_at IS NOT NULL AS finished, rolled_back_at IS NOT NULL AS undone
      FROM _prisma_migrations ORDER BY started_at`;
    // A migration that failed, was marked as rolled back and then ran again has more than one row; the last one counts.
    for (const { name, finished, undone } of rows)
      states.set(name, undone ? 'rolled back' : finished ? 'applied' : 'failed');
    return states;
  } catch (error) {
    // The database itself does not exist yet: Prisma creates it.
    if (error.errorCode === 'P1003') return states;
    throw error;
  } finally {
    await db.$disconnect();
  }
}

function prisma(...args) {
  const cli = createRequire(import.meta.url).resolve('prisma/build/index.js');
  const cwd = fileURLToPath(new URL('.', import.meta.url));
  return spawnSync(process.execPath, [cli, 'migrate', ...args], { cwd, stdio: 'inherit' }).status ?? 1;
}

function refuse(states) {
  const failed = [...states].filter(([name, state]) => name !== BASELINE && state === 'failed').map(([name]) => name);
  const missing = replaced.filter((name) => states.get(name) !== 'applied');
  if (!failed.length && !missing.length) return;
  console.error(`
This database cannot be upgraded yet. Nothing was changed.

It has ${replaced.length - missing.length} of the ${replaced.length} migrations of Open Fieldwork 0.1.0.${
    failed.length ? `\nFailed: ${failed.join(', ')}` : ''
  }${missing.length ? `\nFirst one missing: ${missing[0]}` : ''}

This version replaces those migrations with a single one and upgrades only a complete 0.1.0 database.
Upgrade to v0.1.0 first, then to this version. The steps are in docs/operations/upgrades.md.
`);
  process.exit(1);
}

const states = await recorded().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
if (states.get(BASELINE) !== 'applied' && [...states.keys()].some((name) => name !== BASELINE)) {
  refuse(states);
  console.log(
    `All ${replaced.length} migrations of Open Fieldwork 0.1.0 are applied; recording ${BASELINE} without running it.`,
  );
  // Another run may have recorded it in the meantime.
  if (prisma('resolve', '--applied', BASELINE) !== 0 && (await recorded()).get(BASELINE) !== 'applied') process.exit(1);
}
process.exit(prisma('deploy'));
