import { PrismaClient } from '@prisma/client';

/** Longest a query or transaction waits for its turn on the shared SQLite connection. */
const DB_QUEUE_TIMEOUT_MS = 30_000;

/**
 * SQLite allows one writer at a time. With a connection pool, concurrent transactions
 * fight over the file lock until they time out (P1008/P2028), so everything is queued on
 * a single connection instead. Explicit URL parameters take precedence.
 *
 * Consequence: inside `$transaction(async (tx) => ...)` use only `tx`. Awaiting the root
 * client there would wait for the connection the transaction itself holds.
 */
export function withSingleSqliteConnection(databaseUrl: string): string {
  if (!databaseUrl.startsWith('file:')) return databaseUrl;
  const queryStart = databaseUrl.indexOf('?');
  const path = queryStart === -1 ? databaseUrl : databaseUrl.slice(0, queryStart);
  const params = new URLSearchParams(
    queryStart === -1 ? '' : databaseUrl.slice(queryStart + 1),
  );
  if (!params.has('connection_limit')) params.set('connection_limit', '1');
  if (!params.has('pool_timeout')) {
    params.set('pool_timeout', String(DB_QUEUE_TIMEOUT_MS / 1000));
  }
  return `${path}?${params.toString()}`;
}

function createPrisma(databaseUrl: string | undefined): PrismaClient {
  return new PrismaClient({
    ...(databaseUrl
      ? { datasources: { db: { url: withSingleSqliteConnection(databaseUrl) } } }
      : {}),
    transactionOptions: { maxWait: DB_QUEUE_TIMEOUT_MS },
  });
}

let prismaInstance: PrismaClient | null = null;

export function getPrisma(databaseUrl?: string): PrismaClient {
  if (databaseUrl) {
    return createPrisma(databaseUrl);
  }
  if (!prismaInstance) {
    prismaInstance = createPrisma(process.env.DATABASE_URL);
  }
  return prismaInstance;
}

export async function disconnectPrisma(): Promise<void> {
  if (prismaInstance) {
    await prismaInstance.$disconnect();
    prismaInstance = null;
  }
}
