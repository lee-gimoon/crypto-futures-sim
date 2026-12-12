import { spawnSync } from 'node:child_process';
import process from 'node:process';
import { writeRegressionReceipt } from './regression-fingerprint.mjs';

const isWin = process.platform === 'win32';
const skipE2e = process.argv.includes('--skip-e2e');

function ensureNoProxy(existing) {
  const tokens = (existing ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  for (const required of ['localhost', '127.0.0.1']) {
    if (!tokens.includes(required)) {
      tokens.push(required);
    }
  }
  return tokens.join(',');
}

const steps = [
  { label: 'Guardrail Audit', cmd: 'node', args: ['scripts/audit-guardrails.mjs'] },
  { label: 'Prisma Generate', cmd: 'npm', args: ['run', 'db:generate'] },
  { label: 'ESLint', cmd: 'npm', args: ['run', 'lint'] },
  { label: 'Typecheck', cmd: 'npm', args: ['run', 'typecheck'] },
  { label: 'Production Build', cmd: 'npm', args: ['run', 'build'] },
  { label: 'Vitest Unit & Integration (Coverage)', cmd: 'npm', args: ['run', 'test:coverage'] },
  ...(!skipE2e
    ? [
        {
          label: 'Playwright E2E (Production Build)',
          cmd: 'npm',
          args: ['run', 'test:e2e'],
          env: {
            E2E_USE_BUILD: 'true',
            NO_PROXY: ensureNoProxy(process.env.NO_PROXY ?? process.env.no_proxy),
            no_proxy: ensureNoProxy(process.env.no_proxy ?? process.env.NO_PROXY),
          },
        },
      ]
    : []),
];

const totalStart = Date.now();

for (const step of steps) {
  const stepStart = Date.now();
  console.log(`\n=== [regression] ${step.label} ===`);
  const result = spawnSync(step.cmd, step.args, {
    stdio: 'inherit',
    shell: isWin,
    env: step.env ? { ...process.env, ...step.env } : process.env,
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

if (!skipE2e) {
  const stamped = writeRegressionReceipt(process.cwd());
  if (stamped?.written) {
    console.log(
      `[regression] Saved verification receipt (#${stamped.shortFingerprint}, ${stamped.relevantFiles.length} file(s))`,
    );
  }
}
