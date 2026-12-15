import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const auditScriptPath = path.join(repoRoot, 'scripts', 'audit-guardrails.mjs');

interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface ExecErrorLike {
  code?: number | string | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
}

function isExecErrorLike(err: unknown): err is ExecErrorLike {
  return typeof err === 'object' && err !== null;
}

function decodeOutput(value: string | Buffer | undefined): string {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return '';
}

async function runExec(
  command: string,
  args: string[],
  cwd: string,
): Promise<CommandResult> {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd,
      encoding: 'utf8',
    });
    return { exitCode: 0, stdout, stderr };
  } catch (err: unknown) {
    if (isExecErrorLike(err)) {
      return {
        exitCode: typeof err.code === 'number' ? err.code : 1,
        stdout: decodeOutput(err.stdout),
        stderr: decodeOutput(err.stderr),
      };
    }
    throw err;
  }
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const res = await runExec('git', args, cwd);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

function writeFixtureFile(root: string, relPath: string, content: string): void {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
}

async function createTempGitRepo(): Promise<string> {
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `cfs-guardrails-test-${process.pid}-`),
  );

  await runGit(tmpDir, ['init', '-b', 'master']);
  await runGit(tmpDir, ['config', 'user.email', 'test@example.com']);
  await runGit(tmpDir, ['config', 'user.name', 'Test Runner']);

  writeFixtureFile(tmpDir, 'eslint.config.mjs', 'export default [];\n');
  writeFixtureFile(tmpDir, 'tsconfig.base.json', '{ "compilerOptions": { "strict": true } }\n');
  writeFixtureFile(tmpDir, 'tsconfig.e2e.json', '{ "extends": "./tsconfig.base.json" }\n');
  writeFixtureFile(tmpDir, 'playwright.config.ts', 'export default {};\n');
  writeFixtureFile(tmpDir, 'packages/shared/vitest.config.ts', 'export default {};\n');
  writeFixtureFile(tmpDir, 'apps/server/vitest.config.ts', 'export default {};\n');
  writeFixtureFile(tmpDir, 'apps/web/vitest.config.ts', 'export default {};\n');
  writeFixtureFile(tmpDir, 'scripts/audit-guardrails.mjs', '// audit\n');
  writeFixtureFile(tmpDir, 'scripts/run-regression.mjs', '// regression\n');
  writeFixtureFile(tmpDir, 'scripts/install-hooks.mjs', '// install\n');
  writeFixtureFile(tmpDir, 'scripts/start-e2e-server.mjs', '// e2e\n');
  writeFixtureFile(tmpDir, 'scripts/stop-regression-gate.mjs', '// stop gate\n');
  writeFixtureFile(tmpDir, 'scripts/regression-fingerprint.mjs', '// fingerprint\n');
  writeFixtureFile(tmpDir, '.agents/hooks.json', '{}\n');
  writeFixtureFile(tmpDir, '.githooks/pre-commit', '#!/usr/bin/env sh\n');
  writeFixtureFile(tmpDir, '.github/workflows/ci.yml', 'name: CI\n');
  writeFixtureFile(tmpDir, '.github/CODEOWNERS', '/.githooks/ @owner\n');
  writeFixtureFile(tmpDir, 'packages/shared/src/math.ts', 'export const add = (a: number, b: number) => a + b;\n');
  writeFixtureFile(
    tmpDir,
    'packages/shared/src/math.test.ts',
    'import { expect, it } from "vitest";\nit("adds", () => { expect(1 + 1).toBe(2); });\n',
  );

  await runGit(tmpDir, ['add', '.']);
  await runGit(tmpDir, ['commit', '-m', 'chore: initial fixture']);

  return tmpDir;
}

describe('scripts/audit-guardrails.mjs harness protection', () => {
  it('blocks staged modifications to hooks, CI workflows, CODEOWNERS, vitest configs, and harness scripts under --protect-harness', async () => {
    const tmpRepo = await createTempGitRepo();
    try {
      const protectedTargets = [
        '.githooks/pre-commit',
        '.github/workflows/ci.yml',
        '.github/CODEOWNERS',
        'packages/shared/vitest.config.ts',
        'apps/server/vitest.config.ts',
        'apps/web/vitest.config.ts',
        'tsconfig.e2e.json',
        'scripts/run-regression.mjs',
        'scripts/install-hooks.mjs',
        'scripts/start-e2e-server.mjs',
        'scripts/stop-regression-gate.mjs',
        'scripts/regression-fingerprint.mjs',
        '.agents/hooks.json',
      ];

      for (const relPath of protectedTargets) {
        writeFixtureFile(tmpRepo, relPath, '// modified\n');
      }
      await runGit(tmpRepo, ['add', ...protectedTargets]);

      const blocked = await runExec(
        process.execPath,
        [auditScriptPath, '--staged', '--protect-harness'],
        tmpRepo,
      );
      expect(blocked.exitCode).toBe(1);
      for (const relPath of protectedTargets) {
        expect(blocked.stderr).toContain(`${relPath} [protected-harness]`);
      }

      // Without --protect-harness (explicit human override), audit passes
      const allowedWithoutLock = await runExec(
        process.execPath,
        [auditScriptPath, '--staged'],
        tmpRepo,
      );
      expect(allowedWithoutLock.exitCode).toBe(0);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('blocks renaming protected harness files or renaming test files to non-test files', async () => {
    const tmpRepo = await createTempGitRepo();
    try {
      // 1. Renaming a protected harness file out of its protected location must still be blocked
      await runGit(tmpRepo, ['mv', 'apps/server/vitest.config.ts', 'apps/server/vitest.backup.ts']);
      const renamedHarness = await runExec(
        process.execPath,
        [auditScriptPath, '--staged', '--protect-harness'],
        tmpRepo,
      );
      expect(renamedHarness.exitCode).toBe(1);
      expect(renamedHarness.stderr).toContain('[protected-harness]');
      expect(renamedHarness.stderr).toContain('apps/server/vitest.config.ts');

      await runGit(tmpRepo, ['reset', '--hard', 'HEAD']);

      // 2. Renaming a test file into a non-test filename must be blocked as test deletion
      await runGit(tmpRepo, [
        'mv',
        'packages/shared/src/math.test.ts',
        'packages/shared/src/math.disabled.ts',
      ]);
      const renamedTest = await runExec(
        process.execPath,
        [auditScriptPath, '--staged'],
        tmpRepo,
      );
      expect(renamedTest.exitCode).toBe(1);
      expect(renamedTest.stderr).toContain('[deleted-test]');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('checks working-tree changes against HEAD when --protect-harness is run standalone and allows normal source edits', async () => {
    const tmpRepo = await createTempGitRepo();
    try {
      // Normal source edit passes under --protect-harness
      writeFixtureFile(
        tmpRepo,
        'packages/shared/src/math.ts',
        'export const add = (a: number, b: number) => a + b + 0;\n',
      );
      await runGit(tmpRepo, ['add', 'packages/shared/src/math.ts']);

      const normalEdit = await runExec(
        process.execPath,
        [auditScriptPath, '--staged', '--protect-harness'],
        tmpRepo,
      );
      expect(normalEdit.exitCode).toBe(0);

      // Standalone --protect-harness (without --staged/--diff) detects unstaged harness edits
      writeFixtureFile(tmpRepo, '.github/workflows/ci.yml', 'name: Weakened CI\n');
      const standaloneStrict = await runExec(
        process.execPath,
        [auditScriptPath, '--protect-harness'],
        tmpRepo,
      );
      expect(standaloneStrict.exitCode).toBe(1);
      expect(standaloneStrict.stderr).toContain('[protected-harness]');
      expect(standaloneStrict.stderr).toContain('.github/workflows/ci.yml');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('still blocks suppressions and test tampering even when --protect-harness is disabled', async () => {
    const tmpRepo = await createTempGitRepo();
    try {
      const suppressionComment = ['//', '@ts-' + 'ignore'].join(' ');
      writeFixtureFile(
        tmpRepo,
        'packages/shared/src/math.ts',
        `${suppressionComment}\nexport const add = (a: number, b: number) => a + b;\n`,
      );
      await runGit(tmpRepo, ['add', 'packages/shared/src/math.ts']);

      const res = await runExec(
        process.execPath,
        [auditScriptPath, '--staged'],
        tmpRepo,
      );
      expect(res.exitCode).toBe(1);
      expect(res.stderr).toContain('[ts-ignore]');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('wires harness protection across .githooks/pre-commit, .github/workflows/ci.yml, and .github/CODEOWNERS', () => {
    const preCommit = fs.readFileSync(
      path.join(repoRoot, '.githooks', 'pre-commit'),
      'utf8',
    );
    expect(preCommit).toContain('--protect-harness');
    expect(preCommit).toContain('ALLOW_HARNESS_EDIT');

    const ciWorkflow = fs.readFileSync(
      path.join(repoRoot, '.github', 'workflows', 'ci.yml'),
      'utf8',
    );
    expect(ciWorkflow).toContain('labeled');
    expect(ciWorkflow).toContain('unlabeled');
    expect(ciWorkflow).toContain('harness-change');
    expect(ciWorkflow).toContain('--protect-harness');

    const codeownersPath = path.join(repoRoot, '.github', 'CODEOWNERS');
    expect(fs.existsSync(codeownersPath)).toBe(true);
    const codeowners = fs.readFileSync(codeownersPath, 'utf8');
    expect(codeowners).toContain('/.githooks/');
    expect(codeowners).toContain('/.github/workflows/');
    expect(codeowners).toContain('/.github/CODEOWNERS');
    expect(codeowners).toContain('vitest.config.ts');
    expect(codeowners).toContain('/scripts/audit-guardrails.mjs');
    expect(codeowners).toContain('/scripts/run-regression.mjs');
    expect(codeowners).toContain('/scripts/stop-regression-gate.mjs');
    expect(codeowners).toContain('/scripts/regression-fingerprint.mjs');
    expect(codeowners).toContain('/.agents/hooks.json');
  });
});
