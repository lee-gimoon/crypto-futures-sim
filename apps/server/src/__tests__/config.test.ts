import { describe, expect, it } from 'vitest';
import { loadConfig } from '../config.js';

function makeCleanEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    PORT: '4000',
    HOST: '0.0.0.0',
    DATABASE_URL: 'file:./dev.db',
    MARKET_MODE: 'mock',
    CLIENT_ORIGIN: 'http://localhost:5173',
    ...overrides,
  };
}

describe('loadConfig JWT_SECRET hardening', () => {
  const validSecret = 'a9f3e7b1c4d8205f6e1a2b3c4d5e6f708192a3b4c5d6e7f8';
  const e2eSecret = 'crypto-futures-sim-e2e-jwt-secret-key-32bytes';

  it('throws when JWT_SECRET is omitted in all NODE_ENV modes and when NODE_ENV is omitted', () => {
    const modes: Array<string | undefined> = [
      undefined,
      'development',
      'test',
      'production',
    ];

    for (const nodeEnv of modes) {
      const env = makeCleanEnv();
      if (nodeEnv !== undefined) {
        env.NODE_ENV = nodeEnv;
      }
      expect(() => loadConfig(env)).toThrow();
    }
  });

  it('throws when JWT_SECRET is empty, whitespace-only, or shorter than 16 chars after trim', () => {
    const invalidSecrets = [
      '',
      '                ',
      'short-secret',
      '   too-short-15   ',
    ];

    for (const secret of invalidSecrets) {
      expect(() =>
        loadConfig(makeCleanEnv({ NODE_ENV: 'development', JWT_SECRET: secret })),
      ).toThrow();
      expect(() =>
        loadConfig(makeCleanEnv({ NODE_ENV: 'test', JWT_SECRET: secret })),
      ).toThrow();
      expect(() =>
        loadConfig(makeCleanEnv({ NODE_ENV: 'production', JWT_SECRET: secret })),
      ).toThrow();
    }
  });

  it('rejects .env.example placeholder, old hardcoded default, and known placeholder variants in all NODE_ENV modes', () => {
    const placeholders = [
      'replace-with-secure-random-secret-at-least-32-chars',
      '  REPLACE-WITH-SECURE-RANDOM-SECRET-AT-LEAST-32-CHARS  ',
      'replace-with-my-own-random-jwt-secret-value',
      'crypto-futures-sim-local-dev-jwt-secret-key-32bytes',
      'CRYPTO-FUTURES-SIM-LOCAL-DEV-JWT-SECRET-KEY-32BYTES',
      'your-secret-key',
      'change-me-in-production',
      'changeme-changeme-changeme',
    ];
    const modes = ['development', 'test', 'production'] as const;

    for (const nodeEnv of modes) {
      for (const secret of placeholders) {
        expect(() =>
          loadConfig(makeCleanEnv({ NODE_ENV: nodeEnv, JWT_SECRET: secret })),
        ).toThrow();
      }
    }
  });

  it('accepts a valid non-placeholder >=32-char secret across all NODE_ENV modes', () => {
    const modes = ['development', 'test', 'production'] as const;

    for (const nodeEnv of modes) {
      const cfg = loadConfig(
        makeCleanEnv({ NODE_ENV: nodeEnv, JWT_SECRET: validSecret }),
      );
      expect(cfg.JWT_SECRET).toBe(validSecret);
      expect(cfg.NODE_ENV).toBe(nodeEnv);
    }
  });

  it('accepts the playwright.config.ts E2E JWT_SECRET', () => {
    const cfg = loadConfig(
      makeCleanEnv({ NODE_ENV: 'test', JWT_SECRET: e2eSecret }),
    );
    expect(cfg.JWT_SECRET).toBe(e2eSecret);
  });
});
