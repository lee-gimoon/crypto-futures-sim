import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultRepoRoot = path.resolve(__dirname, '..');
const defaultServerDir = path.join(defaultRepoRoot, 'apps', 'server');

function createServerRequire(serverDir) {
  const serverPkgPath = path.join(serverDir, 'package.json');
  const requireBase = fs.existsSync(serverPkgPath)
    ? serverPkgPath
    : path.join(defaultServerDir, 'package.json');
  return createRequire(requireBase);
}

function getDotenv(serverDir) {
  return createServerRequire(serverDir)('dotenv');
}

export function resolveDbPushEnv({
  repoRoot = defaultRepoRoot,
  serverDir = path.join(repoRoot, 'apps', 'server'),
  env = process.env,
} = {}) {
  const dotenv = getDotenv(serverDir);
  const resolvedEnv = { ...env };

  const serverEnvPath = path.join(serverDir, '.env');
  const rootEnvPath = path.join(repoRoot, '.env');

  if (fs.existsSync(serverEnvPath)) {
    dotenv.config({ path: serverEnvPath, processEnv: resolvedEnv });
  }
  if (fs.existsSync(rootEnvPath)) {
    dotenv.config({ path: rootEnvPath, processEnv: resolvedEnv });
  }

  return resolvedEnv;
}

export function runPrismaDbPush(
  args = process.argv.slice(2),
  {
    repoRoot = defaultRepoRoot,
    serverDir = path.join(repoRoot, 'apps', 'server'),
    env = process.env,
  } = {},
) {
  const requireFromServer = createServerRequire(serverDir);
  const prismaBin = requireFromServer.resolve('prisma/build/index.js');
  const resolvedEnv = resolveDbPushEnv({ repoRoot, serverDir, env });

  const result = spawnSync(
    process.execPath,
    [prismaBin, 'db', 'push', ...args],
    {
      cwd: serverDir,
      env: resolvedEnv,
      stdio: 'inherit',
    },
  );

  if (result.error) {
    console.error('[db:push] Failed to spawn Prisma CLI:', result.error);
    return 1;
  }

  return result.status ?? 1;
}

const invokedPath = process.argv[1];
const isMain =
  typeof invokedPath === 'string' &&
  fs.existsSync(invokedPath) &&
  import.meta.url === pathToFileURL(fs.realpathSync(invokedPath)).href;

if (isMain) {
  process.exit(runPrismaDbPush());
}
