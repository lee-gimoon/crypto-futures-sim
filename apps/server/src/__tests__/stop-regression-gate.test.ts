import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const stopGateScriptPath = path.join(repoRoot, 'scripts', 'stop-regression-gate.mjs');
const fingerprintModuleUrl = pathToFileURL(
  path.join(repoRoot, 'scripts', 'regression-fingerprint.mjs'),
).href;

interface FingerprintModule {
  computeWorkspaceFingerprint: (startDir?: string) => {
    repoRoot: string;
    gitDir: string;
    headSha: string;
    receiptPath: string;
    relevantFiles: string[];
    fingerprint: string | null;
    shortFingerprint: string | null;
  } | null;
  writeRegressionReceipt: (startDir?: string) => {
    written: boolean;
    receiptPath: string;
    fingerprint: string | null;
    shortFingerprint: string | null;
    relevantFiles: string[];
  } | null;
}

interface StopHookOutput {
  decision?: string;
  reason?: string;
}

async function loadFingerprintModule(): Promise<FingerprintModule> {
  return (await import(fingerprintModuleUrl)) as FingerprintModule;
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    encoding: 'utf8',
  });
  return stdout.trim();
}

function writeFixtureFile(root: string, relPath: string, content: string): void {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf8');
}

async function createTempGitRepo(): Promise<string> {
  const tmpDir = fs.mkdtempSync(
    path.join(os.tmpdir(), `cfs-stop-gate-test-${process.pid}-`),
  );

  await runGit(tmpDir, ['init', '-b', 'master']);
  await runGit(tmpDir, ['config', 'user.email', 'test@example.com']);
  await runGit(tmpDir, ['config', 'user.name', 'Test Runner']);

  writeFixtureFile(tmpDir, 'README.md', '# Sample\n');
  writeFixtureFile(
    tmpDir,
    'packages/shared/src/math.ts',
    'export const add = (a: number, b: number): number => a + b;\n',
  );

  await runGit(tmpDir, ['add', '.']);
  await runGit(tmpDir, ['commit', '-m', 'chore: initial fixture']);

  return tmpDir;
}

function runStopGateCli(
  payload: Record<string, unknown>,
  cwd: string = repoRoot,
): { exitCode: number; stdout: string; stderr: string; json: StopHookOutput } {
  const result = spawnSync(process.execPath, [stopGateScriptPath], {
    cwd,
    input: JSON.stringify(payload),
    encoding: 'utf8',
  });

  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  const json = JSON.parse(stdout.trim()) as StopHookOutput;

  return {
    exitCode: result.status ?? 1,
    stdout,
    stderr,
    json,
  };
}

describe('scripts/stop-regression-gate.mjs & regression-fingerprint.mjs', () => {
  it('allows stop immediately when working tree is clean or only Markdown (.md) files changed', async () => {
    const tmpRepo = await createTempGitRepo();
    try {
      // 1. Clean repo -> allow stop
      const clean = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        executionNum: 0,
      });
      expect(clean.exitCode).toBe(0);
      expect(clean.stderr).toBe('');
      expect(clean.json).toEqual({});

      // 2. Modified + untracked .md docs, docs/ diagrams, and non-runtime metadata only -> allow stop
      writeFixtureFile(tmpRepo, 'README.md', '# Updated docs\n');
      writeFixtureFile(tmpRepo, 'docs/NOTES.md', 'notes\n');
      writeFixtureFile(tmpRepo, 'docs/harness-architecture.svg', '<svg></svg>\n');
      writeFixtureFile(tmpRepo, 'docs/diagrams/preview.png', 'png-bytes\n');
      writeFixtureFile(tmpRepo, '.gitignore', 'node_modules/\n');
      writeFixtureFile(tmpRepo, '.gitattributes', '* text=auto\n');
      writeFixtureFile(tmpRepo, '.editorconfig', 'root = true\n');
      writeFixtureFile(tmpRepo, '.env.example', 'PORT=4000\n');
      writeFixtureFile(tmpRepo, 'LICENSE', 'MIT\n');
      writeFixtureFile(tmpRepo, '.vscode/settings.json', '{}\n');

      const docsOnly = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        continuationActive: false,
        executionNum: 0,
      });
      expect(docsOnly.exitCode).toBe(0);
      expect(docsOnly.stderr).toBe('');
      expect(docsOnly.json).toEqual({});

      // 3. App static assets (apps/web/public/**) and runtime/hook configs must NOT be exempt
      for (const nonExemptPath of [
        'apps/web/public/favicon.svg',
        'package.json',
        'vite.config.ts',
        '.agents/hooks.json',
      ]) {
        writeFixtureFile(tmpRepo, nonExemptPath, '// changed\n');
        const blocked = runStopGateCli({
          cwd: tmpRepo,
          terminationReason: 'NO_TOOL_CALL',
          continuationActive: false,
          executionNum: 0,
        });
        expect(blocked.exitCode).toBe(0);
        expect(blocked.json.decision).toBe('continue');
        expect(blocked.json.reason).toContain(nonExemptPath);
        fs.rmSync(path.join(tmpRepo, nonExemptPath), { force: true });
      }
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('blocks stop on unverified code edits, passes after receipt stamping, and re-blocks after any further edit', async () => {
    const tmpRepo = await createTempGitRepo();
    const fp = await loadFingerprintModule();

    try {
      // 1. Modify a source file without stamping a receipt -> must force continue
      writeFixtureFile(
        tmpRepo,
        'packages/shared/src/math.ts',
        'export const add = (a: number, b: number): number => a + b + 0;\n',
      );

      const blocked = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        executionNum: 0,
      });
      expect(blocked.exitCode).toBe(0);
      expect(blocked.stderr).toBe('');
      expect(blocked.json.decision).toBe('continue');
      expect(blocked.json.reason).toContain('npm run test:regression');
      expect(blocked.json.reason).toContain('packages/shared/src/math.ts');

      // 2. Stamp verification receipt -> stored inside .git/ so git status stays clean of receipt file
      const stamped = fp.writeRegressionReceipt(tmpRepo);
      expect(stamped?.written).toBe(true);
      expect(stamped?.fingerprint).toBeTruthy();

      const statusAfterStamp = await runGit(tmpRepo, ['status', '--porcelain']);
      expect(statusAfterStamp).not.toContain('antigravity-regression-receipt');

      // 3. Re-evaluate Stop hook -> receipt matches, allow stop
      const passed = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        executionNum: 1,
      });
      expect(passed.exitCode).toBe(0);
      expect(passed.json).toEqual({});

      // 4. Subsequent 1-line edit invalidates previous receipt -> blocks again
      writeFixtureFile(
        tmpRepo,
        'packages/shared/src/math.ts',
        'export const add = (a: number, b: number): number => (a + b);\n',
      );

      const reBlocked = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        executionNum: 0,
      });
      expect(reBlocked.exitCode).toBe(0);
      expect(reBlocked.json.decision).toBe('continue');
      expect(reBlocked.json.reason).toContain('이전 통과 영수증');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('detects untracked source files and deleted tracked source files', async () => {
    const tmpRepo = await createTempGitRepo();
    const fp = await loadFingerprintModule();

    try {
      // Untracked nested TS file -> blocked
      writeFixtureFile(
        tmpRepo,
        'apps/server/src/new-feature/helper.ts',
        'export const ok = true;\n',
      );
      const blockedUntracked = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        executionNum: 0,
      });
      expect(blockedUntracked.json.decision).toBe('continue');
      expect(blockedUntracked.json.reason).toContain('apps/server/src/new-feature/helper.ts');

      // Stamp receipt -> passes
      expect(fp.writeRegressionReceipt(tmpRepo)?.written).toBe(true);
      expect(
        runStopGateCli({ cwd: tmpRepo, terminationReason: 'NO_TOOL_CALL', executionNum: 0 }).json,
      ).toEqual({});

      // Deleting tracked file invalidates receipt -> blocked again
      fs.rmSync(path.join(tmpRepo, 'packages/shared/src/math.ts'));
      const blockedDelete = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        executionNum: 0,
      });
      expect(blockedDelete.json.decision).toBe('continue');
      expect(blockedDelete.json.reason).toContain('packages/shared/src/math.ts');
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('respects user cancellation, error stops, and max forced-continuation cap to prevent infinite loops', async () => {
    const tmpRepo = await createTempGitRepo();
    try {
      writeFixtureFile(
        tmpRepo,
        'packages/shared/src/math.ts',
        'export const add = (a: number, b: number): number => a + b + 1;\n',
      );

      for (const reason of ['USER_CANCELED', 'ERROR', 'MAX_INVOCATIONS']) {
        const res = runStopGateCli({
          cwd: tmpRepo,
          terminationReason: reason,
          executionNum: 0,
        });
        expect(res.exitCode).toBe(0);
        expect(res.json).toEqual({});
      }

      // Background task still running (e.g. waiting for npm run test:regression) -> allow yield
      const waitingBg = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: false,
        executionNum: 0,
      });
      expect(waitingBg.exitCode).toBe(0);
      expect(waitingBg.json).toEqual({});

      // Legacy fallback when continuationActive is absent: executionNum >= 2 -> allow stop
      const capped = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        executionNum: 2,
      });
      expect(capped.exitCode).toBe(0);
      expect(capped.json).toEqual({});

      // New user turn in a long conversation (high cumulative executionNum, continuationActive === false)
      // must STILL block unverified code edits instead of permanently disarming the Stop hook
      const newTurnAfterCumulativeExecutions = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        executionNum: 5,
        continuationActive: false,
      });
      expect(newTurnAfterCumulativeExecutions.exitCode).toBe(0);
      expect(newTurnAfterCumulativeExecutions.json.decision).toBe('continue');
      expect(newTurnAfterCumulativeExecutions.json.reason).toContain('packages/shared/src/math.ts');

      // Within the same turn after a Stop hook continuation (continuationActive === true) -> allow stop to avoid infinite loop
      const alreadyContinuedThisTurn = runStopGateCli({
        cwd: tmpRepo,
        terminationReason: 'NO_TOOL_CALL',
        fullyIdle: true,
        executionNum: 1,
        continuationActive: true,
      });
      expect(alreadyContinuedThisTurn.exitCode).toBe(0);
      expect(alreadyContinuedThisTurn.json).toEqual({});
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);

  it('wires receipt stamping in scripts/run-regression.mjs and Stop hook in .agents/hooks.json', () => {
    const runRegressionSrc = fs.readFileSync(
      path.join(repoRoot, 'scripts', 'run-regression.mjs'),
      'utf8',
    );
    expect(runRegressionSrc).toContain('writeRegressionReceipt');
    expect(runRegressionSrc).toContain('if (!skipE2e)');

    const hooksJsonPath = path.join(repoRoot, '.agents', 'hooks.json');
    expect(fs.existsSync(hooksJsonPath)).toBe(true);
    const parsedHooks = JSON.parse(fs.readFileSync(hooksJsonPath, 'utf8')) as {
      'regression-receipt-gate'?: {
        Stop?: Array<{ type?: string; command?: string; timeout?: number }>;
      };
    };
    const stopEntries = parsedHooks['regression-receipt-gate']?.Stop ?? [];
    expect(stopEntries.length).toBeGreaterThan(0);
    expect(stopEntries[0]?.command).toContain('stop-regression-gate.mjs');
    expect(stopEntries[0]?.timeout).toBeLessThanOrEqual(30);

    const preCommit = fs.readFileSync(path.join(repoRoot, '.githooks', 'pre-commit'), 'utf8');
    expect(preCommit).toContain('regression-fingerprint.mjs');
    expect(preCommit).toContain('--staged-exempt');
  });

  it('evaluates --staged-exempt CLI accurately for pre-commit skipping (including renames)', async () => {
    const tmpRepo = await createTempGitRepo();
    const fingerprintScriptPath = path.join(repoRoot, 'scripts', 'regression-fingerprint.mjs');

    const runStagedExempt = () =>
      spawnSync(process.execPath, [fingerprintScriptPath, '--staged-exempt'], {
        cwd: tmpRepo,
        encoding: 'utf8',
      });

    try {
      // 1. Nothing staged -> exit 1 (do not skip blindly)
      expect(runStagedExempt().status).toBe(1);

      // 2. Only exempt docs/image/metadata staged -> exit 0 (safe to skip)
      writeFixtureFile(tmpRepo, 'README.md', '# Docs\n');
      writeFixtureFile(tmpRepo, 'docs/harness-architecture.svg', '<svg></svg>\n');
      writeFixtureFile(tmpRepo, '.gitignore', 'dist/\n');
      await runGit(tmpRepo, ['add', 'README.md', 'docs/harness-architecture.svg', '.gitignore']);
      expect(runStagedExempt().status).toBe(0);

      // 3. Adding a non-exempt app static asset -> exit 1 (must run checks)
      writeFixtureFile(tmpRepo, 'apps/web/public/favicon.svg', '<svg></svg>\n');
      await runGit(tmpRepo, ['add', 'apps/web/public/favicon.svg']);
      expect(runStagedExempt().status).toBe(1);

      await runGit(tmpRepo, ['reset', '--hard', 'HEAD']);

      // 4. Renaming a code file into an exempt docs/ path -> exit 1 (origPath is non-exempt)
      fs.mkdirSync(path.join(tmpRepo, 'docs'), { recursive: true });
      await runGit(tmpRepo, ['mv', 'packages/shared/src/math.ts', 'docs/math.svg']);
      expect(runStagedExempt().status).toBe(1);
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true });
    }
  }, 30_000);
});
