import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(serverRoot, '..', '..');

dotenv.config({ path: path.join(serverRoot, '.env') });
dotenv.config({ path: path.join(repoRoot, '.env') });

const KNOWN_PLACEHOLDER_JWT_SECRETS = new Set([
  'replace-with-secure-random-secret-at-least-32-chars',
  'crypto-futures-sim-local-dev-jwt-secret-key-32bytes',
  'your-secret-key',
  'change-me-in-production',
  'changeme-changeme-changeme',
]);

const booleanEnv = (defaultValue: boolean) =>
  z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((val) => {
      if (val === undefined) return defaultValue;
      return val === 'true' || val === '1';
    });

const TRUST_PROXY_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isProxyAddress(entry: string): boolean {
  if (TRUST_PROXY_PRESETS.has(entry)) return true;
  const [address = '', prefix, ...rest] = entry.split('/');
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  // "/0" would trust every client, which lets anyone fake their IP.
  return /^\d{1,3}$/.test(prefix) && Number(prefix) >= 1 && Number(prefix) <= (family === 4 ? 32 : 128);
}

/** Addresses of the proxies whose X-Forwarded-* headers are believed; empty trusts none. */
const trustProxyEnv = z
  .string()
  .default('')
  .transform((val) =>
    val
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  )
  .refine(
    (entries) => entries.every(isProxyAddress),
    'TRUST_PROXY에는 프록시의 IP·CIDR 또는 loopback, linklocal, uniquelocal을 쉼표로 구분해 입력하세요. (모두 신뢰하는 true·0.0.0.0/0은 IP 위조를 허용하므로 사용할 수 없습니다.)',
  );

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1).default('file:./dev.db'),
  JWT_SECRET: z
    .string({
      error: (issue) =>
        issue.input === undefined ? 'JWT_SECRET 환경 변수가 필요합니다.' : undefined,
    })
    .trim()
    .min(16, 'JWT_SECRET은 최소 16자 이상이어야 합니다.')
    .refine(
      (val) =>
        !KNOWN_PLACEHOLDER_JWT_SECRETS.has(val.toLowerCase()) &&
        !/^replace-with-/i.test(val),
      'JWT_SECRET에 기본값이나 예시 플레이스홀더를 사용할 수 없습니다.',
    ),
  MARKET_MODE: z.enum(['auto', 'live', 'mock']).default('auto'),
  MOCK_AUTO_TICK: booleanEnv(true),
  ENABLE_TEST_CONTROLS: booleanEnv(false),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
  TRUST_PROXY: trustProxyEnv,
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  COPILOT_MODE: z.enum(['auto', 'live', 'mock']).default('auto'),
  GEMINI_API_KEY: z.string().trim().default(''),
  GEMINI_MODEL: z.string().trim().min(1).default('gemini-2.5-flash'),
  COPILOT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(60).default(6),
  COPILOT_DAILY_LIMIT: z.coerce.number().int().min(1).max(1000).default(60),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return envSchema.parse(env);
}

/** The site itself is served over HTTPS, even if a proxy talks to this server over HTTP. */
export function isHttpsSite(config: Pick<AppConfig, 'CLIENT_ORIGIN'>): boolean {
  return /^https:\/\//i.test(config.CLIENT_ORIGIN.trim());
}

/** Startup warning for a deployment where every visitor would share one IP rate limit. */
export function describeProxyMisconfiguration(
  config: Pick<AppConfig, 'CLIENT_ORIGIN' | 'TRUST_PROXY'>,
): string | null {
  if (!isHttpsSite(config) || config.TRUST_PROXY.length > 0) return null;
  return 'CLIENT_ORIGIN이 HTTPS인데 TRUST_PROXY가 비어 있습니다. 프록시 뒤에서는 모든 사용자가 같은 IP로 집계되어 로그인·회원가입 제한을 공유하므로, 프록시 주소를 TRUST_PROXY에 설정하세요.';
}
