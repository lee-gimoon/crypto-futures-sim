import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const serverDir = path.join(repoRoot, 'apps', 'server');
const prismaDir = path.join(serverDir, 'prisma');
const e2eDbPath = path.join(prismaDir, 'e2e.db');
const isWin = process.platform === 'win32';

for (const suffix of ['', '-wal', '-shm', '-journal']) {
  fs.rmSync(`${e2eDbPath}${suffix}`, { force: true });
}

const env = {
  ...process.env,
  DATABASE_URL: 'file:./e2e.db',
};

const pushResult = spawnSync('npx', ['prisma', 'db', 'push', '--skip-generate'], {
  cwd: serverDir,
  env,
  stdio: 'inherit',
  shell: isWin,
});

if (pushResult.error) {
  console.error('[e2e-server] Failed to run prisma db push:', pushResult.error);
  process.exit(1);
}
if (pushResult.status !== 0) {
  console.error(
    `[e2e-server] prisma db push failed with exit code ${pushResult.status ?? 1}`,
  );
  process.exit(pushResult.status ?? 1);
}

const child = spawn('npx', ['tsx', 'src/index.ts'], {
  cwd: serverDir,
  env,
  stdio: 'inherit',
  shell: isWin,
});

const forwardSignal = (signal) => {
  if (!child.killed) {
    child.kill(signal);
  }
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
