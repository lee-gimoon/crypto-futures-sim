import { defineConfig, devices } from '@playwright/test';

const E2E_SPRING_PORT = process.env.E2E_SPRING_PORT ?? '4002';
const E2E_SPRING_WEB_PORT = process.env.E2E_SPRING_WEB_PORT ?? '5175';
const E2E_SPRING_URL = `http://localhost:${E2E_SPRING_PORT}`;
const E2E_SPRING_WEB_URL = `http://localhost:${E2E_SPRING_WEB_PORT}`;
const E2E_USE_BUILD = process.env.E2E_USE_BUILD !== 'false';

function appendNoProxy(existing: string | undefined): string {
  const entries = new Set(
    (existing ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );
  entries.add('localhost');
  entries.add('127.0.0.1');
  return Array.from(entries).join(',');
}

const noProxyValue = appendNoProxy(process.env.NO_PROXY ?? process.env.no_proxy);
process.env.NO_PROXY = noProxyValue;
process.env.no_proxy = noProxyValue;

export default defineConfig({
  testDir: './e2e',
  testIgnore: ['**/copilot.spec.ts'],
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  outputDir: 'test-results/spring',
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report/spring' }]],
  use: {
    baseURL: E2E_SPRING_WEB_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'node scripts/start-spring-e2e-server.mjs',
      url: `${E2E_SPRING_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        E2E_SPRING_PORT,
        SERVER_PORT: E2E_SPRING_PORT,
        SPRING_PORT: E2E_SPRING_PORT,
        MARKET_MODE: 'mock',
        MOCK_AUTO_TICK: 'false',
        ENABLE_TEST_CONTROLS: 'true',
        APP_ENV: 'test',
        JWT_SECRET: 'crypto-futures-sim-e2e-jwt-secret-key-32bytes',
        CLIENT_ORIGIN: E2E_SPRING_WEB_URL,
        NO_PROXY: noProxyValue,
        no_proxy: noProxyValue,
      },
    },
    {
      command: E2E_USE_BUILD
        ? `npm run preview -w @crypto-futures-sim/web -- --port ${E2E_SPRING_WEB_PORT} --strictPort`
        : `npm run dev -w @crypto-futures-sim/web -- --port ${E2E_SPRING_WEB_PORT} --strictPort`,
      url: E2E_SPRING_WEB_URL,
      reuseExistingServer: false,
      timeout: 45_000,
      env: {
        VITE_API_TARGET: E2E_SPRING_URL,
        VITE_WS_TARGET: `ws://localhost:${E2E_SPRING_PORT}`,
        NO_PROXY: noProxyValue,
        no_proxy: noProxyValue,
      },
    },
  ],
});
