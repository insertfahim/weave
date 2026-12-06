// Starts the full dev environment: incremental TypeScript builds of the
// packages, the sync server (restarted when its build output changes) and
// the Vite dev server for the web client. Ctrl+C stops everything.
import { spawn, spawnSync } from 'node:child_process';

const run = (name, command, args, env = {}) => {
  const child = spawn(command, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  });
  const prefix = (stream, target) =>
    stream.on('data', (chunk) => {
      for (const line of String(chunk).split('\n'))
        if (line.trim()) target.write(`[${name}] ${line}\n`);
    });
  prefix(child.stdout, process.stdout);
  prefix(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (code !== null && code !== 0) console.error(`[${name}] exited with code ${code}`);
  });
  return child;
};

const initial = spawnSync('npx', ['tsc', '-b'], { stdio: 'inherit' });
if (initial.status !== 0) process.exit(initial.status ?? 1);

const children = [
  run('tsc', 'npx', ['tsc', '-b', '--watch', '--preserveWatchOutput']),
  run('server', 'node', ['--watch', 'packages/server/dist/main.js'], { LOG_LEVEL: 'info' }),
  run('web', 'npm', ['run', 'dev', '-w', '@weave/web']),
];

const stop = () => {
  for (const child of children) child.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
