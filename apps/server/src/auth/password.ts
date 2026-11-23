import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const SALT_BYTES = 16;
const KEY_LEN = 64;

export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const derived = scryptSync(password, salt, KEY_LEN).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const salt = parts[0];
  const hashHex = parts[1];
  if (!salt || !hashHex) return false;

  const derivedBuf = scryptSync(password, salt, KEY_LEN);
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derivedBuf.length !== storedBuf.length) return false;

  return timingSafeEqual(derivedBuf, storedBuf);
}
