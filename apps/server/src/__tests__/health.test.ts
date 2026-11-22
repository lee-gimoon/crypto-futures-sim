import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';

describe('server health smoke test', () => {
  it('GET /api/health returns 200 with supported symbols', async () => {
    const app = await buildApp({
      config: loadConfig({ ...process.env, MARKET_MODE: 'mock', NODE_ENV: 'test' }),
      logger: false,
    });

    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.symbols).toEqual(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);

    await app.close();
  });
});
