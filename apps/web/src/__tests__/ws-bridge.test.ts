import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CandleDto, MarketKlinesResponse } from '@crypto-futures-sim/shared';
import { ApiError, apiClient } from '../lib/api-client';
import { startWsBridge } from '../lib/ws-bridge';
import { wsClient, type WsConnectionStatus } from '../lib/ws-client';
import { useMarketStore } from '../stores/market-store';

const STEP = 900;

function bar(index: number, close = 100): CandleDto {
  return { time: index * STEP, open: 100, high: 110, low: 90, close, volume: 1 };
}

function klines(candles: CandleDto[]): MarketKlinesResponse {
  return { symbol: 'BTCUSDT', interval: '15m', candles };
}

describe('startWsBridge reconnect recovery', () => {
  let emitStatus: (status: WsConnectionStatus) => void;
  let stop: () => void;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
    useMarketStore.getState().resetStore();
    vi.spyOn(wsClient, 'connect').mockImplementation(() => undefined);
    vi.spyOn(wsClient, 'disconnect').mockImplementation(() => undefined);
    vi.spyOn(wsClient, 'onStatusChange').mockImplementation((listener) => {
      emitStatus = listener;
      return () => undefined;
    });
    stop = startWsBridge();
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('reloads the candles missed while the connection was down', async () => {
    const getKlines = vi
      .spyOn(apiClient, 'getKlines')
      .mockResolvedValue(klines([bar(1), bar(2, 105), bar(3), bar(4), bar(5)]));

    emitStatus('connecting');
    emitStatus('connected');
    await vi.advanceTimersByTimeAsync(0);
    expect(getKlines).not.toHaveBeenCalled();

    useMarketStore.setState({ candles: [bar(1), bar(2)] });
    emitStatus('reconnecting');
    emitStatus('connected');
    await vi.advanceTimersByTimeAsync(0);

    expect(getKlines).toHaveBeenCalledTimes(1);
    expect(useMarketStore.getState().candles.map((c) => c.time / STEP)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(useMarketStore.getState().candles[1]?.close).toBe(105);
  });

  it('keeps a newer live candle and drops a stale one when the reload arrives', async () => {
    let resolve: (value: MarketKlinesResponse) => void = () => undefined;
    vi.spyOn(apiClient, 'getKlines').mockImplementation(
      () =>
        new Promise((res) => {
          resolve = res;
        }),
    );
    const staleUpdate = {
      type: 'KLINE_UPDATE',
      symbol: 'BTCUSDT',
      interval: '15m',
      candle: bar(1, 91),
      ts: 1,
    } as const;
    useMarketStore.getState().handleWsMessage(staleUpdate);

    emitStatus('reconnecting');
    emitStatus('connected');
    await vi.advanceTimersByTimeAsync(0);
    resolve(klines([bar(1, 99), bar(2, 101)]));
    await vi.advanceTimersByTimeAsync(0);
    expect(useMarketStore.getState().lastKlineUpdate).toBeNull();
    expect(useMarketStore.getState().candles.map((c) => c.close)).toEqual([99, 101]);

    emitStatus('reconnecting');
    emitStatus('connected');
    await vi.advanceTimersByTimeAsync(0);
    useMarketStore.getState().handleWsMessage({ ...staleUpdate, candle: bar(3, 107) });
    resolve(klines([bar(1, 99), bar(2, 102)]));
    await vi.advanceTimersByTimeAsync(0);
    expect(useMarketStore.getState().candles.map((c) => c.close)).toEqual([99, 102, 107]);
  });

  it('retries until the reload succeeds, and stops when the connection drops', async () => {
    const getKlines = vi
      .spyOn(apiClient, 'getKlines')
      .mockRejectedValue(new ApiError(502, 'INTERNAL_ERROR', 'Bad Gateway'));
    useMarketStore.setState({ candles: [bar(1)] });

    emitStatus('reconnecting');
    emitStatus('connected');
    await vi.advanceTimersByTimeAsync(0);
    expect(useMarketStore.getState().candles).toHaveLength(1);

    emitStatus('reconnecting');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getKlines).toHaveBeenCalledTimes(1);

    emitStatus('connected');
    await vi.advanceTimersByTimeAsync(0);
    getKlines.mockResolvedValue(klines([bar(1), bar(2)]));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(getKlines).toHaveBeenCalledTimes(3);
    expect(useMarketStore.getState().candles).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(getKlines).toHaveBeenCalledTimes(3);
  });
});
