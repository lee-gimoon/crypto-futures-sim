import { spawnSync } from 'node:child_process';
import process from 'node:process';

const isWin = process.platform === 'win32';
const skipE2e = process.argv.includes('--skip-e2e');

const steps = [
  { label: 'Guardrail Audit', cmd: 'node', args: ['scripts/audit-guardrails.mjs'] },
  { label: 'ESLint', cmd: 'npm', args: ['run', 'lint'] },
  { label: 'Typecheck', cmd: 'npm', args: ['run', 'typecheck'] },
  { label: 'Build', cmd: 'npm', args: ['run', 'build'] },
  { label: 'Vitest Unit & Integration', cmd: 'npm', args: ['test'] },
  ...(!skipE2e
    ? [{ label: 'Playwright E2E', cmd: 'npm', args: ['run', 'test:e2e'] }]
    : []),
];

const totalStart = Date.now();

for (const step of steps) {
  const stepStart = Date.now();
  console.log(`\n=== [regression] ${step.label} ===`);
  const result = spawnSync(step.cmd, step.args, {
    stdio: 'inherit',
    shell: isWin,
  });

  if (result.error) {
    console.error(`[regression] Failed to spawn ${step.label}:`, result.error);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(
      `\n[regression] FAILED at "${step.label}" (exit code ${result.status ?? 1})`,
    );
    process.exit(result.status ?? 1);
  }

  const elapsedSec = ((Date.now() - stepStart) / 1000).toFixed(1);
  console.log(`[regression] PASS ${step.label} (${elapsedSec}s)`);
}

const totalSec = ((Date.now() - totalStart) / 1000).toFixed(1);
console.log(`\n[regression] ALL ${steps.length} GATES PASSED in ${totalSec}s`);
