import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { getPrisma } from '../db/prisma.js';

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PROXY = '10.0.0.5';
const LOGIN_FAILURES_PER_IP = 30;
let emailSeq = 0;

describe('requests behind a reverse proxy', () => {
  const dbPath = path.join(os.tmpdir(), `cfs-proxy-test-${process.pid}-${Date.now()}.db`);
  const dbUrl = `file:${dbPath}`;
  let prisma: PrismaClient;
  let app: FastifyInstance;

  beforeAll(() => {
    execSync('npx prisma db push --skip-generate', {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: dbUrl },
      stdio: 'pipe',
    });
    prisma = getPrisma(dbUrl);
  }, 30_000);

  beforeEach(async () => {
    await prisma.user.deleteMany();
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      fs.rmSync(`${dbPath}${suffix}`, { force: true });
    }
  });

  async function start(env: { TRUST_PROXY?: string; CLIENT_ORIGIN?: string }): Promise<void> {
    app = await buildApp({
      config: loadConfig({
        JWT_SECRET: 'test-jwt-secret-key-at-least-32-chars',
        MARKET_MODE: 'mock',
        MOCK_AUTO_TICK: 'false',
        NODE_ENV: 'test',
        DATABASE_URL: dbUrl,
        ...env,
      }),
      logger: false,
      prisma,
    });
  }

  async function authCookies(headers: Record<string, string>): Promise<string[]> {
    const request = { remoteAddress: PROXY, headers };
    const credentials = { email: 'proxy@test.local', password: 'password123' };
    const registered = await app.inject({
      ...request,
      method: 'POST',
      url: '/api/auth/register',
      payload: { ...credentials, nickname: 'proxy_user' },
    });
    expect(registered.statusCode).toBe(201);
    const loggedIn = await app.inject({
      ...request,
      method: 'POST',
      url: '/api/auth/login',
      payload: credentials,
    });
    expect(loggedIn.statusCode).toBe(200);
    const session = String(loggedIn.headers['set-cookie']).split(';')[0] ?? '';
    const loggedOut = await app.inject({
      ...request,
      headers: { ...headers, cookie: session },
      method: 'POST',
      url: '/api/auth/logout',
    });
    expect(loggedOut.statusCode).toBe(200);
    return [registered, loggedIn, loggedOut].map((r) => String(r.headers['set-cookie']));
  }

  async function failLogins(count: number, forwardedFor: (i: number) => string) {
    const statuses: number[] = [];
    for (let i = 0; i < count; i += 1) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: PROXY,
        headers: { 'x-forwarded-for': forwardedFor(i) },
        payload: { email: `spray-${emailSeq++}@test.local`, password: 'wrong-password' },
      });
      statuses.push(res.statusCode);
    }
    return statuses;
  }

  it('marks the auth cookie Secure when a trusted proxy received HTTPS', async () => {
    await start({ TRUST_PROXY: '10.0.0.0/8' });
    for (const cookie of await authCookies({ 'x-forwarded-proto': 'https' })) {
      expect(cookie).toContain('Secure');
    }
  });

  it('marks the auth cookie Secure for an HTTPS site even without TRUST_PROXY', async () => {
    await start({ CLIENT_ORIGIN: 'https://sim.example' });
    for (const cookie of await authCookies({})) {
      expect(cookie).toContain('Secure');
    }
  });

  it('keeps plain HTTP cookies usable and ignores the header from untrusted peers', async () => {
    await start({});
    for (const cookie of await authCookies({ 'x-forwarded-proto': 'https' })) {
      expect(cookie).not.toContain('Secure');
    }
  });

  it('counts login failures per real client behind a trusted proxy', async () => {
    await start({ TRUST_PROXY: '10.0.0.0/8' });
    const attacker = await failLogins(LOGIN_FAILURES_PER_IP + 1, () => '203.0.113.7');
    expect(attacker.filter((s) => s === 401)).toHaveLength(LOGIN_FAILURES_PER_IP);
    expect(attacker.at(-1)).toBe(429);
    expect(await failLogins(1, () => '198.51.100.9')).toEqual([401]);

    // The client can prepend fake addresses, but only the one the proxy added counts.
    expect(await failLogins(1, () => '192.0.2.1, 203.0.113.7')).toEqual([429]);
  }, 30_000);

  it('does not let a direct client dodge the limit with a fake address', async () => {
    await start({ TRUST_PROXY: 'loopback' });
    const statuses = await failLogins(LOGIN_FAILURES_PER_IP + 1, (i) => `203.0.113.${i}`);
    expect(statuses.at(-1)).toBe(429);
  }, 30_000);
});
