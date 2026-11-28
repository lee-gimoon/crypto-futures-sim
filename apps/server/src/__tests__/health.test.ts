import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { HealthResponse } from '@crypto-futures-sim/shared';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { MarketHub } from '../market/market-hub.js';

describe('server health smoke test', () => {
  it('GET /api/health returns 200 with supported symbols', async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `cfs-health-${process.pid}-${Date.now()}.db`,
    );
    const app = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        MOCK_AUTO_TICK: 'false',
        DATABASE_URL: `file:${dbPath}`,
        NODE_ENV: 'test',
      }),
      logger: false,
    });

    try {
      const res = await app.inject({ method: 'GET', url: '/api/health' });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.ok).toBe(true);
      expect(body.symbols).toEqual(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
    } finally {
      await app.close();
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
      }
    }
  }, 15_000);

  it('GET /api/health reports ok=false when live mode is CONNECTING/DISCONNECTED and ok=true when live is BINANCE_LIVE or mode is auto', async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `cfs-health-modes-${process.pid}-${Date.now()}.db`,
    );
    const liveHub = new MarketHub({ mode: 'live' });
    const liveApp = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'live',
        DATABASE_URL: `file:${dbPath}`,
        NODE_ENV: 'test',
      }),
      logger: false,
      marketHub: liveHub,
      startFeed: false,
    });

    try {
      // Initial live state: CONNECTING & not ready
      const connectingRes = await liveApp.inject({
        method: 'GET',
        url: '/api/health',
      });
      expect(connectingRes.statusCode).toBe(200);
      expect(connectingRes.json<HealthResponse>()).toMatchObject({
        ok: false,
        feedSource: 'CONNECTING',
      });

      // Disconnected live state
      const feedSpy = vi
        .spyOn(liveHub, 'getFeedSource')
        .mockReturnValue('DISCONNECTED');
      const readySpy = vi
        .spyOn(liveHub, 'isReadyForTrading')
        .mockReturnValue(false);
      const discRes = await liveApp.inject({
        method: 'GET',
        url: '/api/health',
      });
      expect(discRes.statusCode).toBe(200);
      expect(discRes.json<HealthResponse>()).toMatchObject({
        ok: false,
        feedSource: 'DISCONNECTED',
      });

      // Connected & bootstrapped live state
      feedSpy.mockReturnValue('BINANCE_LIVE');
      readySpy.mockReturnValue(true);
      const liveOkRes = await liveApp.inject({
        method: 'GET',
        url: '/api/health',
      });
      expect(liveOkRes.statusCode).toBe(200);
      expect(liveOkRes.json<HealthResponse>()).toMatchObject({
        ok: true,
        feedSource: 'BINANCE_LIVE',
      });
    } finally {
      vi.restoreAllMocks();
      await liveApp.close();
      await liveHub.stop();
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        fs.rmSync(`${dbPath}${suffix}`, { force: true });
      }
    }

    const autoDbPath = path.join(
      os.tmpdir(),
      `cfs-health-auto-${process.pid}-${Date.now()}.db`,
    );
    const autoHub = new MarketHub({ mode: 'auto' });
    const autoApp = await buildApp({
      config: loadConfig({
        ...process.env,
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'auto',
        DATABASE_URL: `file:${autoDbPath}`,
        NODE_ENV: 'test',
      }),
      logger: false,
      marketHub: autoHub,
      startFeed: false,
    });

    try {
      // Auto mode CONNECTING still reports ok: true
      const autoConnRes = await autoApp.inject({
        method: 'GET',
        url: '/api/health',
      });
      expect(autoConnRes.statusCode).toBe(200);
      expect(autoConnRes.json<HealthResponse>()).toMatchObject({
        ok: true,
        feedSource: 'CONNECTING',
      });

      // Auto mode SIMULATED_FALLBACK reports ok: true
      const autoFeedSpy = vi
        .spyOn(autoHub, 'getFeedSource')
        .mockReturnValue('SIMULATED_FALLBACK');
      vi.spyOn(autoHub, 'isReadyForTrading').mockReturnValue(true);
      const autoFallbackRes = await autoApp.inject({
        method: 'GET',
        url: '/api/health',
      });
      expect(autoFallbackRes.statusCode).toBe(200);
      expect(autoFallbackRes.json<HealthResponse>()).toMatchObject({
        ok: true,
        feedSource: 'SIMULATED_FALLBACK',
      });

      // Auto mode BINANCE_LIVE reports ok: true
      autoFeedSpy.mockReturnValue('BINANCE_LIVE');
      const autoLiveRes = await autoApp.inject({
        method: 'GET',
        url: '/api/health',
      });
      expect(autoLiveRes.statusCode).toBe(200);
      expect(autoLiveRes.json<HealthResponse>()).toMatchObject({
        ok: true,
        feedSource: 'BINANCE_LIVE',
      });
    } finally {
      vi.restoreAllMocks();
      await autoApp.close();
      await autoHub.stop();
      for (const suffix of ['', '-wal', '-shm', '-journal']) {
        fs.rmSync(`${autoDbPath}${suffix}`, { force: true });
      }
    }
  }, 15_000);
});
