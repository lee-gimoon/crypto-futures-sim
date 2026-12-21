import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const springDir = path.join(repoRoot, 'services', 'server-spring');
const dataDir = path.join(springDir, 'data');
const libsDir = path.join(springDir, 'dist', 'libs');
const isWin = process.platform === 'win32';
const gradleCmd = isWin ? 'gradlew.bat' : './gradlew';
const defaultWinJdk21 = 'C:\\Program Files\\Java\\jdk-21.0.10';

function resolveJavaHome(env) {
  if (!env.JAVA_HOME && isWin && fs.existsSync(defaultWinJdk21)) {
    env.JAVA_HOME = defaultWinJdk21;
  }
}

function resolveJavaBinary(env) {
  if (env.JAVA_HOME) {
    const candidate = path.join(env.JAVA_HOME, 'bin', isWin ? 'java.exe' : 'java');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return 'java';
}

function wipeE2eDatabase() {
  if (!fs.existsSync(dataDir)) {
    return;
  }
  for (const entry of fs.readdirSync(dataDir)) {
    if (entry.startsWith('e2e')) {
      fs.rmSync(path.join(dataDir, entry), { recursive: true, force: true });
    }
  }
}

function findBootJar() {
  if (!fs.existsSync(libsDir)) {
    return null;
  }
  const candidates = fs
    .readdirSync(libsDir)
    .filter((file) => file.endsWith('.jar') && !file.endsWith('-plain.jar'))
    .sort();
  if (candidates.length === 0) {
    return null;
  }
  return path.join(libsDir, candidates[0]);
}

wipeE2eDatabase();

const serverPort = process.env.SERVER_PORT ?? process.env.E2E_SPRING_PORT ?? '4002';
const env = {
  ...process.env,
  SERVER_PORT: serverPort,
  SPRING_PORT: serverPort,
  SPRING_DATASOURCE_URL:
    'jdbc:h2:file:./data/e2e;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;AUTO_SERVER=FALSE',
  MARKET_MODE: 'mock',
  MOCK_AUTO_TICK: 'false',
  ENABLE_TEST_CONTROLS: 'true',
  APP_ENV: 'test',
  CLIENT_ORIGIN: process.env.CLIENT_ORIGIN ?? 'http://localhost:5175',
  JWT_SECRET: process.env.JWT_SECRET ?? 'crypto-futures-sim-e2e-jwt-secret-key-32bytes',
};
resolveJavaHome(env);

const buildResult = spawnSync(gradleCmd, ['bootJar', '--no-daemon'], {
  cwd: springDir,
  env,
  stdio: 'inherit',
  shell: isWin,
});

if (buildResult.error) {
  console.error('[spring-e2e-server] Failed to run gradlew bootJar:', buildResult.error);
  process.exit(1);
}
if (buildResult.status !== 0) {
  console.error(
    `[spring-e2e-server] gradlew bootJar failed with exit code ${buildResult.status ?? 1}`,
  );
  process.exit(buildResult.status ?? 1);
}

const bootJarPath = findBootJar();
if (!bootJarPath) {
  console.error(
    `[spring-e2e-server] No executable boot JAR found in ${libsDir} (excluding *-plain.jar).`,
  );
  process.exit(1);
}

const javaBin = resolveJavaBinary(env);
const child = spawn(javaBin, ['-jar', bootJarPath], {
  cwd: springDir,
  env,
  stdio: 'inherit',
});

const forwardSignal = (signal) => {
  if (child.exitCode === null && child.signalCode === null && !child.killed) {
    child.kill(signal);
  }
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('error', (error) => {
  console.error('[spring-e2e-server] Failed to start Spring Boot JAR:', error);
  process.exit(1);
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
