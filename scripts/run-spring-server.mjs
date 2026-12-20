import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const springDir = path.join(repoRoot, 'services', 'server-spring');
const isWin = process.platform === 'win32';
const gradleCmd = isWin ? 'gradlew.bat' : './gradlew';
const defaultWinJdk21 = 'C:\\Program Files\\Java\\jdk-21.0.10';

function resolveEnv(overrides = {}) {
  const env = { ...process.env, ...overrides };
  if (!env.JAVA_HOME && isWin && fs.existsSync(defaultWinJdk21)) {
    env.JAVA_HOME = defaultWinJdk21;
  }
  return env;
}

function terminateChild(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (isWin && typeof child.pid === 'number') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
    });
    return;
  }
  if (!child.killed) {
    child.kill(signal);
  }
}

function runAndAttach(command, args, cwd, env) {
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: 'inherit',
    shell: isWin,
  });

  const handleSignal = (signal) => {
    terminateChild(child, signal);
  };

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));

  child.on('error', (error) => {
    console.error(`[spring-runner] Failed to start ${command}:`, error);
    process.exit(1);
  });

  child.on('exit', (code) => {
    process.exit(code ?? 0);
  });
}

const mode = process.argv[2] ?? '--server';

if (mode === '--web') {
  const springPort = process.env.SPRING_PORT ?? process.env.SERVER_PORT ?? '8080';
  const env = resolveEnv({
    VITE_API_TARGET: process.env.VITE_API_TARGET ?? `http://localhost:${springPort}`,
    VITE_WS_TARGET: process.env.VITE_WS_TARGET ?? `ws://localhost:${springPort}`,
  });
  runAndAttach('npm', ['run', 'dev', '-w', '@crypto-futures-sim/web'], repoRoot, env);
} else if (mode === '--build') {
  const env = resolveEnv();
  runAndAttach(gradleCmd, ['bootJar', '--no-daemon'], springDir, env);
} else if (mode === '--test') {
  const env = resolveEnv();
  runAndAttach(gradleCmd, ['test', '--no-daemon'], springDir, env);
} else if (mode === '--server') {
  const springPort = process.env.SPRING_PORT ?? process.env.SERVER_PORT ?? '8080';
  const env = resolveEnv({
    SPRING_PORT: springPort,
    MARKET_MODE: process.env.MARKET_MODE ?? 'auto',
  });
  runAndAttach(gradleCmd, ['bootRun', '--no-daemon'], springDir, env);
} else {
  console.error(
    `[spring-runner] Unknown mode "${mode}". Use --server, --web, --build, or --test.`,
  );
  process.exit(1);
}
