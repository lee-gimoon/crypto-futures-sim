import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';

const SALT_BYTES = 16;
const KEY_LEN = 64;

function scryptAsync(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LEN, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

function parseStoredHash(storedHash: string): { salt: string; hashHex: string } | null {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return null;
  const salt = parts[0];
  const hashHex = parts[1];
  if (!salt || !hashHex) return null;
  return { salt, hashHex };
}

function equalsStored(derived: Buffer, hashHex: string): boolean {
  const storedBuf = Buffer.from(hashHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return timingSafeEqual(derived, storedBuf);
}

/**
 * Synchronous variant, kept for seeding and tests. Request handlers must use
 * hashPasswordAsync so scrypt does not block the event loop.
 */
export function hashPassword(password: string): string {
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const derived = scryptSync(password, salt, KEY_LEN).toString('hex');
  return `${salt}:${derived}`;
}

/** Synchronous variant, kept for tests. Request handlers use verifyPasswordAsync. */
export function verifyPassword(password: string, storedHash: string): boolean {
  const parsed = parseStoredHash(storedHash);
  if (!parsed) return false;
  return equalsStored(scryptSync(password, parsed.salt, KEY_LEN), parsed.hashHex);
}

export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES).toString('hex');
  const derived = await scryptAsync(password, salt);
  return `${salt}:${derived.toString('hex')}`;
}

export async function verifyPasswordAsync(
  password: string,
  storedHash: string,
): Promise<boolean> {
  const parsed = parseStoredHash(storedHash);
  if (!parsed) return false;
  return equalsStored(await scryptAsync(password, parsed.salt), parsed.hashHex);
}

let dummyHashPromise: Promise<string> | null = null;

/**
 * Runs the same scrypt work as a real verification so a login for an unknown
 * email takes as long as a wrong password (no account enumeration by timing).
 */
export async function verifyAgainstDummyHash(password: string): Promise<void> {
  dummyHashPromise ??= hashPasswordAsync(randomBytes(16).toString('hex'));
  await verifyPasswordAsync(password, await dummyHashPromise);
}
