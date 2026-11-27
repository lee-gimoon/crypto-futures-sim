import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

if (process.env.CI === 'true') {
  process.exit(0);
}

const repoRoot = process.cwd();
if (!fs.existsSync(path.join(repoRoot, '.git'))) {
  process.exit(0);
}

const result = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], {
  cwd: repoRoot,
  stdio: 'ignore',
});

if (result.error || result.status !== 0) {
  console.warn('[hooks] Skipped automatic core.hooksPath setup.');
}
