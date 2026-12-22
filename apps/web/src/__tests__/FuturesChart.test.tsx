// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CandleDto } from '@crypto-futures-sim/shared';
import { FuturesChart } from '../components/chart/FuturesChart';
import { apiClient } from '../lib/api-client';
import { useMarketStore } from '../stores/market-store';

const chart = vi.hoisted(() => ({
  setData: vi.fn(),
  update: vi.fn(),
  scrollPosition: vi.fn(() => 0),
  scrollToPosition: vi.fn(),
  setVisibleLogicalRange: vi.fn(),
}));

vi.mock('lightweight-charts', () => {
  const makeSeries = (tracked: boolean) => ({
    setData: tracked ? chart.setData : vi.fn(),
    update: tracked ? chart.update : vi.fn(),
    applyOptions: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    createPriceLine: vi.fn(),
    removePriceLine: vi.fn(),
  });
  return {
    ColorType: { Solid: 'solid' },
    CrosshairMode: { Normal: 0 },
    createChart: () => ({
      addCandlestickSeries: () => makeSeries(true),
      addHistogramSeries: () => makeSeries(false),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      resize: vi.fn(),
      remove: vi.fn(),
      timeScale: () => ({
        scrollPosition: chart.scrollPosition,
        scrollToPosition: chart.scrollToPosition,
        setVisibleLogicalRange: chart.setVisibleLogicalRange,
        fitContent: vi.fn(),
      }),
    }),
  };
});

const STEP = 900;

function bar(index: number, close = 100): CandleDto {
  return { time: index * STEP, open: 100, high: 110, low: 90, close, volume: 1 };
}

describe('FuturesChart reload after a reconnect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    useMarketStore.getState().resetStore();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('redraws the missed bars and keeps the part the user was looking at', async () => {
    const getKlines = vi.spyOn(apiClient, 'getKlines');
    useMarketStore.setState({ candles: [bar(1), bar(2), bar(3)], candlesRevision: 1 });
    render(<FuturesChart />);
    expect(chart.setData).toHaveBeenCalledTimes(1);
    expect(chart.setVisibleLogicalRange).toHaveBeenCalledTimes(1);

    // Same first bar, but a corrected close and two bars missed while offline.
    getKlines.mockResolvedValue({
      symbol: 'BTCUSDT',
      interval: '15m',
      candles: [bar(1), bar(2), bar(3, 107), bar(4), bar(5)],
    });
    chart.scrollPosition.mockReturnValue(-20);
    await act(async () => {
      await useMarketStore.getState().refreshCandles();
    });

    expect(chart.setData).toHaveBeenCalledTimes(2);
    const redrawn = chart.setData.mock.lastCall?.[0] as Array<{ time: number; close: number }>;
    expect(redrawn.map((b) => b.time / STEP)).toEqual([1, 2, 3, 4, 5]);
    expect(redrawn[2]?.close).toBe(107);
    expect(chart.scrollToPosition).toHaveBeenCalledWith(-22, false);
    expect(chart.setVisibleLogicalRange).toHaveBeenCalledTimes(1);
  });
});
