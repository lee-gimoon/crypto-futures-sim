import { defineConfig, devices } from '@playwright/test';

const E2E_SERVER_PORT = process.env.E2E_SERVER_PORT ?? '4001';
const E2E_WEB_PORT = process.env.E2E_WEB_PORT ?? '5174';
const E2E_SERVER_URL = `http://localhost:${E2E_SERVER_PORT}`;
const E2E_WEB_URL = `http://localhost:${E2E_WEB_PORT}`;
const E2E_USE_BUILD = process.env.E2E_USE_BUILD === 'true';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: E2E_WEB_URL,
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
      command: 'node scripts/start-e2e-server.mjs',
      url: `${E2E_SERVER_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 45_000,
      env: {
        PORT: E2E_SERVER_PORT,
        MARKET_MODE: 'mock',
        MOCK_AUTO_TICK: 'false',
        ENABLE_TEST_CONTROLS: 'true',
        E2E_USE_BUILD: E2E_USE_BUILD ? 'true' : 'false',
        DATABASE_URL: 'file:./e2e.db',
        JWT_SECRET: 'crypto-futures-sim-e2e-jwt-secret-key-32bytes',
        CLIENT_ORIGIN: E2E_WEB_URL,
      },
    },
    {
      command: E2E_USE_BUILD
        ? `npm run preview -w @crypto-futures-sim/web -- --port ${E2E_WEB_PORT} --strictPort`
        : `npm run dev -w @crypto-futures-sim/web -- --port ${E2E_WEB_PORT} --strictPort`,
      url: E2E_WEB_URL,
      reuseExistingServer: false,
      timeout: 45_000,
      env: {
        VITE_API_TARGET: E2E_SERVER_URL,
        VITE_WS_TARGET: `ws://localhost:${E2E_SERVER_PORT}`,
      },
    },
  ],
});
