// Runs the migration guards (tests/migrations/*.mjs): each one applies every migration to a new, throwaway database, fills
// it with rows and checks what the database refuses. Two of them check the baseline itself: that it builds the same
// database as the migrations of 0.1.0, and that a 0.1.0 database is upgraded safely.
//
//   pnpm test:migrations                  every guard
//   pnpm test:migrations crews deposits   only the guards whose file name contains one of these words
//   MIGRATION_PARTS=1                     how many run side by side (default: up to 4, by CPU count)
import { spawn, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const words = process.argv.slice(2).filter((word) => word !== '--');
const guards = readdirSync('tests/migrations')
  .filter((name) => name.endsWith('.mjs') && (!words.length || words.some((word) => name.includes(word))))
  .sort();
if (!guards.length) throw new Error(`No migration guard matches ${words.join(' ')}`);
const found = spawnSync('docker', ['compose', 'ps', '--quiet', 'postgres'], { encoding: 'utf8' });
const container = process.env.MIGRATION_TEST_CONTAINER || found.stdout?.trim();
if (!container) throw new Error('Start the local services with pnpm infra:up first');
const parts = Number(process.env.MIGRATION_PARTS || Math.min(4, Math.max(1, Math.floor(availableParallelism() / 2))));
if (!Number.isInteger(parts) || parts < 1 || parts > 16) throw new Error('MIGRATION_PARTS must be from 1 to 16');

const started = Date.now();
const failed = [];
let next = 0;
function guard(name) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [`tests/migrations/${name}`], {
      env: { ...process.env, MIGRATION_TEST_CONTAINER: container },
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) => {
      if (code !== 0) {
        failed.push(name);
        console.log(`FAILED ${name}\n${output.slice(-3000)}`);
      }
      resolve();
    });
  });
}
console.log(`Migration guards: ${guards.length}, ${parts} side by side`);
await Promise.all(
  Array.from({ length: parts }, async () => {
    while (next < guards.length) await guard(guards[next++]);
  }),
);
const seconds = Math.round((Date.now() - started) / 1000);
console.log(`Migration guards: ${guards.length - failed.length} passed, ${failed.length} failed, ${seconds} s`);
process.exit(failed.length ? 1 : 0);
