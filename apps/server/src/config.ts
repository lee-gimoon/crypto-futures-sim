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

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default('0.0.0.0'),
  DATABASE_URL: z.string().min(1).default('file:./dev.db'),
  JWT_SECRET: z
    .string({
      required_error: 'JWT_SECRET 환경 변수가 필요합니다.',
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
