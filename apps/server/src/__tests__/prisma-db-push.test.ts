import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..', '..', '..');
const scriptPath = path.join(repoRoot, 'scripts', 'prisma-db-push.mjs');

interface ScriptRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface ExecFileErrorLike {
  code?: number | string | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
}

function isExecFileErrorLike(err: unknown): err is ExecFileErrorLike {
  return typeof err === 'object' && err !== null;
}

function decodeOutput(value: string | Buffer | undefined): string {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  return '';
}

async function runScriptAsync(
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<ScriptRunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [scriptPath, ...args],
      {
        cwd: repoRoot,
        env,
        encoding: 'utf8',
      },
    );
    return {
      exitCode: 0,
      stdout,
      stderr,
    };
  } catch (err: unknown) {
    if (isExecFileErrorLike(err)) {
      return {
        exitCode: typeof err.code === 'number' ? err.code : 1,
        stdout: decodeOutput(err.stdout),
        stderr: decodeOutput(err.stderr),
      };
    }
    throw err;
  }
}

async function runResolveDbPushEnv(options: {
  repoRoot: string;
  serverDir: string;
  env: Record<string, string | undefined>;
}): Promise<Record<string, string | undefined>> {
  const scriptUrl = pathToFileURL(scriptPath).href;
  const code = `
    import { resolveDbPushEnv } from ${JSON.stringify(scriptUrl)};
    const input = JSON.parse(process.argv[1]);
    const result = resolveDbPushEnv(input);
    process.stdout.write(JSON.stringify(result));
  `;
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--input-type=module', '-e', code, JSON.stringify(options)],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    },
  );
  return JSON.parse(stdout) as Record<string, string | undefined>;
}

async function runPrismaDbPushInSubprocess(
  args: string[],
  options: {
    repoRoot: string;
    serverDir: string;
    env: Record<string, string | undefined>;
  },
): Promise<{ exitCode: number; stderr: string }> {
  const scriptUrl = pathToFileURL(scriptPath).href;
  const code = `
    import { runPrismaDbPush } from ${JSON.stringify(scriptUrl)};
    const { args, options } = JSON.parse(process.argv[1]);
    const exitCode = runPrismaDbPush(args, options);
    process.stdout.write('\\n__PRISMA_DB_PUSH_CODE__=' + String(exitCode) + '\\n');
  `;
  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    ['--input-type=module', '-e', code, JSON.stringify({ args, options })],
    {
      cwd: repoRoot,
      encoding: 'utf8',
    },
  );
  const match = /__PRISMA_DB_PUSH_CODE__=(\d+)/.exec(stdout);
  if (!match) {
    throw new Error(`Missing exit code marker in stdout: ${stdout}`);
  }
  return { exitCode: Number(match[1]), stderr };
}

describe('scripts/prisma-db-push.mjs', () => {
  it('resolves DATABASE_URL with precedence process.env > apps/server/.env > repoRoot/.env in isolated temp dirs', async () => {
    const tmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), `cfs-db-push-env-${process.pid}-`),
    );
    const tmpServer = path.join(tmpRoot, 'apps', 'server');
    fs.mkdirSync(tmpServer, { recursive: true });

    try {
      fs.writeFileSync(
        path.join(tmpRoot, '.env'),
        'DATABASE_URL="file:./from-root.db"\nROOT_ONLY="yes"\n',
      );

      // 1. Only root .env exists -> resolves root .env DATABASE_URL
      const fromRoot = await runResolveDbPushEnv({
        repoRoot: tmpRoot,
        serverDir: tmpServer,
        env: {},
      });
      expect(fromRoot.DATABASE_URL).toBe('file:./from-root.db');
      expect(fromRoot.ROOT_ONLY).toBe('yes');

      // 2. apps/server/.env also exists -> apps/server/.env overrides root .env
      fs.writeFileSync(
        path.join(tmpServer, '.env'),
        'DATABASE_URL="file:./from-server.db"\nSERVER_ONLY="yes"\n',
      );
      const fromServer = await runResolveDbPushEnv({
        repoRoot: tmpRoot,
        serverDir: tmpServer,
        env: {},
      });
      expect(fromServer.DATABASE_URL).toBe('file:./from-server.db');
      expect(fromServer.SERVER_ONLY).toBe('yes');
      expect(fromServer.ROOT_ONLY).toBe('yes');

      // 3. Explicit process.env.DATABASE_URL overrides both .env files
      const fromProcess = await runResolveDbPushEnv({
        repoRoot: tmpRoot,
        serverDir: tmpServer,
        env: { DATABASE_URL: 'file:./from-process.db' },
      });
      expect(fromProcess.DATABASE_URL).toBe('file:./from-process.db');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 30_000);

  it('pushes schema to an isolated temp sqlite DB without touching real dev.db', async () => {
    const tmpDb = path.join(
      os.tmpdir(),
      `cfs-prisma-push-${process.pid}-${Date.now()}.db`,
    );
    try {
      const res = await runScriptAsync(['--skip-generate'], {
        ...process.env,
        DATABASE_URL: `file:${tmpDb}`,
      });
      expect(res.exitCode).toBe(0);
      expect(fs.existsSync(tmpDb)).toBe(true);
    } finally {
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        fs.rmSync(`${tmpDb}${suffix}`, { force: true });
      }
    }
  }, 30_000);

  it('forwards CLI flags, propagates non-zero exit codes, and falls back when custom serverDir lacks package.json', async () => {
    const helpRes = await runScriptAsync(['--help'], { ...process.env });
    expect(helpRes.exitCode).toBe(0);
    expect(helpRes.stdout).toContain('--skip-generate');

    const failRes = await runScriptAsync(['--skip-generate'], {
      ...process.env,
      DATABASE_URL: '',
    });
    expect(failRes.exitCode).not.toBe(0);
    expect(failRes.stderr).toContain('P1012');

    const emptyTmpRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), `cfs-db-push-nopkg-${process.pid}-`),
    );
    const tmpServerWithoutPkgJson = path.join(emptyTmpRoot, 'apps', 'server');
    fs.mkdirSync(tmpServerWithoutPkgJson, { recursive: true });
    try {
      const fallbackRes = await runPrismaDbPushInSubprocess(
        ['--skip-generate'],
        {
          repoRoot: emptyTmpRoot,
          serverDir: tmpServerWithoutPkgJson,
          env: {},
        },
      );
      expect(fallbackRes.exitCode).toBe(1);
      expect(fallbackRes.stderr).not.toContain('MODULE_NOT_FOUND');
    } finally {
      fs.rmSync(emptyTmpRoot, { recursive: true, force: true });
    }
  }, 30_000);
});
