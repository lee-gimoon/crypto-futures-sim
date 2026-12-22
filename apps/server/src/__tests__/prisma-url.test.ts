import { describe, expect, it } from 'vitest';
import { withSingleSqliteConnection } from '../db/prisma.js';

describe('withSingleSqliteConnection', () => {
  it('queues SQLite on one connection and keeps explicit parameters', () => {
    expect(withSingleSqliteConnection('file:./dev.db')).toBe(
      'file:./dev.db?connection_limit=1&pool_timeout=30',
    );
    expect(withSingleSqliteConnection('file:./dev.db?connection_limit=4&socket_timeout=9')).toBe(
      'file:./dev.db?connection_limit=4&socket_timeout=9&pool_timeout=30',
    );
    expect(withSingleSqliteConnection('postgresql://host/db')).toBe('postgresql://host/db');
  });
});
