import { describe, expect, it } from 'vitest';
import { INITIAL_BALANCE_USDT, SYMBOLS } from '@crypto-futures-sim/shared';

describe('web workspace shared contract import sanity', () => {
  it('reads symbols and initial seed from @crypto-futures-sim/shared', () => {
    expect(SYMBOLS).toEqual(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
    expect(INITIAL_BALANCE_USDT).toBe(10_000);
  });
});
