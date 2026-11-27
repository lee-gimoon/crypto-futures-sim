import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';

describe('server health smoke test', () => {
  it('GET /api/health returns 200 with supported symbols', async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `cfs-health-${process.pid}-${Date.now()}.db`,
    );
    const app = await buildApp({
      config: loadConfig({
        ...process.env,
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
  });
});
