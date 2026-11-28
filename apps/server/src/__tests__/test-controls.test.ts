import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { getPrisma } from '../db/prisma.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..', '..');

describe('E2E deterministic test control routes (/api/test/*)', () => {
  const dbPath = path.join(
    os.tmpdir(),
    `cfs-test-controls-${process.pid}-${Date.now()}.db`,
  );
  const dbUrl = `file:${dbPath}`;
  let prisma: PrismaClient;

  beforeAll(() => {
    execSync('npx prisma db push --skip-generate', {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });
    prisma = getPrisma(dbUrl);
  }, 30_000);

  afterAll(async () => {
    await prisma.$disconnect();
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
  });

  it('returns 404 by default when ENABLE_TEST_CONTROLS is not enabled', async () => {
    const app = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        MOCK_AUTO_TICK: 'false',
        ENABLE_TEST_CONTROLS: 'false',
        DATABASE_URL: dbUrl,
        NODE_ENV: 'test',
      }),
      logger: false,
      prisma,
    });

    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/test/price',
        payload: { symbol: 'BTCUSDT', price: 96000 },
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('never registers /api/test/* in production even when ENABLE_TEST_CONTROLS=true', async () => {
    const app = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        MOCK_AUTO_TICK: 'false',
        ENABLE_TEST_CONTROLS: 'true',
        DATABASE_URL: dbUrl,
        NODE_ENV: 'production',
      }),
      logger: false,
      prisma,
    });

    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/test/price',
        payload: { symbol: 'BTCUSDT', price: 96000 },
      });
      expect(res.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it('injects and resets deterministic mock prices when enabled in mock + test mode', async () => {
    const app = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        MOCK_AUTO_TICK: 'false',
        ENABLE_TEST_CONTROLS: 'true',
        DATABASE_URL: dbUrl,
        NODE_ENV: 'test',
      }),
      logger: false,
      prisma,
    });

    try {
      const badRes = await app.inject({
        method: 'POST',
        url: '/api/test/price',
        payload: { symbol: 'BTCUSDT', price: -100 },
      });
      expect(badRes.statusCode).toBe(400);

      const setRes = await app.inject({
        method: 'POST',
        url: '/api/test/price',
        payload: { symbol: 'BTCUSDT', price: 91234.5 },
      });
      expect(setRes.statusCode).toBe(200);
      expect(setRes.json()).toEqual({
        ok: true,
        symbol: 'BTCUSDT',
        markPrice: 91234.5,
      });
      expect(app.services.marketHub.getMarkPrice('BTCUSDT')).toBe(91234.5);

      const resetRes = await app.inject({
        method: 'POST',
        url: '/api/test/reset-prices',
      });
      expect(resetRes.statusCode).toBe(200);
      expect(app.services.marketHub.getMarkPrice('BTCUSDT')).toBe(95000);
      expect(app.services.marketHub.getMarkPrice('ETHUSDT')).toBe(3400);
      expect(app.services.marketHub.getMarkPrice('SOLUSDT')).toBe(210);
    } finally {
      await app.close();
    }
  });
});
