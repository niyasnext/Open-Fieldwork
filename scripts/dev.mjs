import { spawn } from 'node:child_process';
const children = [];
function stop(code) {
  children.forEach((child) => child.kill());
  process.exit(code);
}
function start(name, args) {
  const child = spawn(process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm', args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
    // Next.js would otherwise send anonymous usage data to its makers.
    env: { NEXT_TELEMETRY_DISABLED: '1', ...process.env },
  });
  children.push(child);
  child.on('exit', (code, signal) => {
    if (code === 0) return;
    console.error(`${name} stopped with ${signal ?? `exit ${code}`}; stopping the rest.`);
    stop(1);
  });
}
start('api', ['--filter', '@open-fieldwork/api', 'dev']);
start('web', ['--filter', '@open-fieldwork/web', 'dev']);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
