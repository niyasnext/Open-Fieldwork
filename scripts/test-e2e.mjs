// Runs the browser tests (tests/e2e/*.spec.mjs) with Playwright against the built app.
//
//   pnpm test:e2e                     every test
//   pnpm test:e2e field-schedule      only the files whose name contains the word
//   pnpm test:e2e --headed            watch the browser; all other Playwright options work too
//
// The API and the web app are started from their production builds on ports 4100 and 3100, the ones the web build
// expects. They use the database open_fieldwork_e2e, which is emptied first; the development database is never used.
// A failed test leaves its trace and screenshot in test-results/e2e.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';

const database = 'open_fieldwork_e2e';
const origin = 'http://localhost:3100';
if (!existsSync('apps/api/dist/main.js') || !existsSync('apps/web/.next/BUILD_ID'))
  throw new Error('Build the app first: pnpm build');
const databaseUrl = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost'].includes(databaseUrl.hostname))
  throw new Error('Browser tests require a local database');
databaseUrl.pathname = `/${database}`;

for (const port of [3100, 4100])
  await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () => reject(new Error(`Port ${port} is in use. Stop \`pnpm dev\` first.`)));
    probe.listen(port, '127.0.0.1', () => probe.close(resolve));
  });

const sql = (statement) =>
  spawnSync(
    'docker',
    ['compose', 'exec', '-T', 'postgres', 'psql', '-U', 'open_fieldwork', '-d', 'postgres', '-c', statement],
    { encoding: 'utf8' },
  );
if (sql('SELECT 1').status !== 0) throw new Error('Start the local services with pnpm infra:up first');
for (const statement of [`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`, `CREATE DATABASE ${database}`]) {
  const result = sql(statement);
  if (result.status !== 0) throw new Error(`Could not prepare ${database}: ${result.stderr}`);
}

const env = {
  ...process.env,
  DATABASE_URL: databaseUrl.toString(),
  PORT: '4100',
  HOST: '127.0.0.1',
  WEB_ORIGIN: origin,
  NODE_ENV: 'test',
  MAIL_MODE: 'local', // emails stay in the mail catcher
  SMTP_PORT: process.env.MAILPIT_SMTP_PORT || '51025',
  // The bucket is shared with local development, so nothing in it may be cleaned up from here.
  UPLOAD_CLEANUP: 'off',
  BOOTSTRAP_TIME_ZONE: 'UTC',
  BOOTSTRAP_CURRENCY: 'USD',
  NEXT_TELEMETRY_DISABLED: '1',
};
const windows = process.platform === 'win32';
const pnpm = windows ? 'pnpm.cmd' : 'pnpm';
for (const task of ['migrate', 'seed']) {
  const result = spawnSync(pnpm, ['--filter', '@open-fieldwork/database', task], {
    env,
    shell: windows,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`Database ${task} failed:\n${result.stdout}\n${result.stderr}`);
}

mkdirSync('test-results/e2e-logs', { recursive: true });
const services = [];
function start(name, args, options) {
  const child = spawn(process.execPath, args, options);
  const log = createWriteStream(`test-results/e2e-logs/${name}.log`);
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  services.push(child);
}
const stop = () => services.forEach((child) => child.kill());
for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => {
    stop();
    process.exit(1);
  });

let code;
try {
  start('api', ['apps/api/dist/main.js'], { env });
  start('web', ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', '3100'], {
    env: { ...env, NODE_ENV: 'production' },
    cwd: 'apps/web',
  });
  // Through the web app, so both are known to answer.
  const deadline = Date.now() + 60_000;
  while (!(await fetch(`${origin}/api/v1/health`).catch(() => null))?.ok) {
    if (Date.now() > deadline || services.some((child) => child.exitCode !== null))
      throw new Error('The app did not start; see test-results/e2e-logs');
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  code = await new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ['node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2).filter((word) => word !== '--')],
      { env, stdio: 'inherit' },
    );
    child.on('close', (status) => resolve(status ?? 1));
  });
} finally {
  stop();
}
process.exit(code);
