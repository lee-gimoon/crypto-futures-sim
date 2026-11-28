// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IPriceLine, PriceLineOptions } from 'lightweight-charts';
import type { EnrichedPositionDto } from '@crypto-futures-sim/shared';
import { FuturesChart } from '../components/chart/FuturesChart';
import { formatCandleTickMark, formatCandleTimestamp } from '../components/chart/candle-legend';
import {
  reconcilePositionPriceLines,
  type ManagedPriceLineMap,
  type PositionPriceLineSource,
  type PriceLineSeriesTarget,
} from '../components/chart/price-lines';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

interface MockLineHandle {
  line: IPriceLine;
  applyOptions: ReturnType<typeof vi.fn>;
}

function createMockSeries() {
  const createdHandles: MockLineHandle[] = [];
  const createPriceLine = vi.fn((initial: Partial<PriceLineOptions> & { price: number }) => {
    let currentOptions: PriceLineOptions = {
      price: initial.price,
      color: initial.color ?? '#000000',
      lineWidth: initial.lineWidth ?? 1,
      lineStyle: initial.lineStyle ?? 0,
      lineVisible: initial.lineVisible ?? true,
      axisLabelVisible: initial.axisLabelVisible ?? true,
      title: initial.title ?? '',
      axisLabelColor: initial.axisLabelColor ?? '',
      axisLabelTextColor: initial.axisLabelTextColor ?? '',
    };
    const applyOptions = vi.fn((next: Partial<PriceLineOptions>) => {
      currentOptions = { ...currentOptions, ...next };
    });
    const line: IPriceLine = {
      applyOptions,
      options: () => currentOptions,
    };
    createdHandles.push({ line, applyOptions });
    return line;
  });
  const removePriceLine = vi.fn((_line: IPriceLine) => {});

  const series: PriceLineSeriesTarget = {
    createPriceLine,
    removePriceLine,
  };

  return { series, createPriceLine, removePriceLine, createdHandles };
}

const chartMockState = vi.hoisted(() => ({
  createChart: vi.fn(),
}));

vi.mock('lightweight-charts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('lightweight-charts')>();
  return {
    ...actual,
    createChart: chartMockState.createChart,
  };
});

function makeEnrichedPos(
  overrides: Partial<EnrichedPositionDto> = {},
): EnrichedPositionDto {
  return {
    id: 'pos-btc',
    symbol: 'BTCUSDT',
    side: 'LONG',
    marginMode: 'ISOLATED',
    leverage: 10,
    quantity: 0.1,
    entryPrice: 95_000,
    markPrice: 95_000,
    notional: 9_500,
    initialMargin: 950,
    isolatedMargin: 950,
    maintenanceMargin: 38,
    unrealizedPnl: 0,
    roePercent: 0,
    liquidationPrice: 86_000,
    marginRatio: 4,
    takeProfitPrice: 99_000,
    stopLossPrice: 92_000,
    openedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makePos(
  overrides: Partial<PositionPriceLineSource> = {},
): PositionPriceLineSource {
  return {
    side: 'LONG',
    entryPrice: 95_000,
    liquidationPrice: 86_000,
    takeProfitPrice: 99_000,
    stopLossPrice: 92_000,
    ...overrides,
  };
}

describe('reconcilePositionPriceLines (#11.7)', () => {
  it('creates, skips unchanged ticks, updates via applyOptions, removes/re-adds, and clears on null', () => {
    const { series, createPriceLine, removePriceLine, createdHandles } = createMockSeries();
    const managed: ManagedPriceLineMap = new Map();

    // 1. Initial create of all 4 lines (entry, liq, tp, sl)
    reconcilePositionPriceLines(series, managed, makePos());
    expect(createPriceLine).toHaveBeenCalledTimes(4);
    expect(removePriceLine).not.toHaveBeenCalled();
    expect(managed.size).toBe(4);
    expect(managed.get('entry')?.spec.title).toBe('진입가 (LONG)');

    createPriceLine.mockClear();
    removePriceLine.mockClear();

    // 2. Unchanged price-line fields on new position object reference -> 0 API calls
    reconcilePositionPriceLines(series, managed, makePos());
    expect(createPriceLine).not.toHaveBeenCalled();
    expect(removePriceLine).not.toHaveBeenCalled();
    for (const handle of createdHandles) {
      expect(handle.applyOptions).not.toHaveBeenCalled();
    }

    // 3. Only TP price updated -> only 'tp' applyOptions called
    reconcilePositionPriceLines(series, managed, makePos({ takeProfitPrice: 101_000 }));
    expect(createPriceLine).not.toHaveBeenCalled();
    expect(removePriceLine).not.toHaveBeenCalled();
    expect(createdHandles[0]?.applyOptions).not.toHaveBeenCalled(); // entry
    expect(createdHandles[1]?.applyOptions).not.toHaveBeenCalled(); // liq
    expect(createdHandles[2]?.applyOptions).toHaveBeenCalledTimes(1); // tp
    expect(createdHandles[2]?.applyOptions).toHaveBeenCalledWith(
      expect.objectContaining({ price: 101_000, title: '익절 (TP)' }),
    );
    expect(createdHandles[3]?.applyOptions).not.toHaveBeenCalled(); // sl

    createdHandles[2]?.applyOptions.mockClear();

    // 4. SL cleared (null) -> only 'sl' removePriceLine called
    const slLine = managed.get('sl')?.line;
    reconcilePositionPriceLines(
      series,
      managed,
      makePos({ takeProfitPrice: 101_000, stopLossPrice: null }),
    );
    expect(createPriceLine).not.toHaveBeenCalled();
    expect(removePriceLine).toHaveBeenCalledTimes(1);
    expect(removePriceLine).toHaveBeenCalledWith(slLine);
    expect(managed.has('sl')).toBe(false);

    removePriceLine.mockClear();

    // 5. SL re-added -> only 'sl' createPriceLine called
    reconcilePositionPriceLines(
      series,
      managed,
      makePos({ takeProfitPrice: 101_000, stopLossPrice: 91_500 }),
    );
    expect(createPriceLine).toHaveBeenCalledTimes(1);
    expect(createPriceLine).toHaveBeenCalledWith(
      expect.objectContaining({ price: 91_500, title: '손절 (SL)' }),
    );
    expect(removePriceLine).not.toHaveBeenCalled();
    expect(managed.has('sl')).toBe(true);

    createPriceLine.mockClear();

    // 6. Side flip LONG -> SHORT -> 'entry' applyOptions updates price & title
    reconcilePositionPriceLines(
      series,
      managed,
      makePos({
        side: 'SHORT',
        entryPrice: 95_500,
        takeProfitPrice: 101_000,
        stopLossPrice: 91_500,
      }),
    );
    expect(createPriceLine).not.toHaveBeenCalled();
    expect(removePriceLine).not.toHaveBeenCalled();
    expect(createdHandles[0]?.applyOptions).toHaveBeenCalledTimes(1);
    expect(createdHandles[0]?.applyOptions).toHaveBeenCalledWith(
      expect.objectContaining({ price: 95_500, title: '진입가 (SHORT)' }),
    );

    // 7. Null position -> removes all 4 lines and clears map
    reconcilePositionPriceLines(series, managed, null);
    expect(removePriceLine).toHaveBeenCalledTimes(4);
    expect(managed.size).toBe(0);
  });
});

describe('FuturesChart jsdom wiring (#8, #11.7)', () => {
  beforeEach(() => {
    useMarketStore.getState().resetStore();
    useTradingStore.getState().resetUserState();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn();
        disconnect = vi.fn();
        unobserve = vi.fn();
      },
    );
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    chartMockState.createChart.mockReset();
  });

  it('wires formatCandleTickMark and localization.timeFormatter and reconciles price lines without recreating on unchanged ticks', () => {
    const mockSeries = createMockSeries();
    const candleSeriesMock = {
      applyOptions: vi.fn(),
      setData: vi.fn(),
      update: vi.fn(),
      createPriceLine: mockSeries.createPriceLine,
      removePriceLine: mockSeries.removePriceLine,
    };
    const volumeSeriesMock = {
      priceScale: () => ({ applyOptions: vi.fn() }),
      setData: vi.fn(),
      update: vi.fn(),
    };
    const chartMock = {
      addCandlestickSeries: vi.fn(() => candleSeriesMock),
      addHistogramSeries: vi.fn(() => volumeSeriesMock),
      subscribeCrosshairMove: vi.fn(),
      unsubscribeCrosshairMove: vi.fn(),
      timeScale: vi.fn(() => ({ fitContent: vi.fn() })),
      resize: vi.fn(),
      remove: vi.fn(),
    };
    chartMockState.createChart.mockReturnValue(chartMock);

    useTradingStore.setState({ positions: [makeEnrichedPos()] });

    render(createElement(FuturesChart));

    expect(chartMockState.createChart).toHaveBeenCalledTimes(1);
    const chartOptions = chartMockState.createChart.mock.calls[0]?.[1] as {
      localization?: { timeFormatter?: (time: number) => string };
      timeScale?: { tickMarkFormatter?: typeof formatCandleTickMark };
    };
    expect(chartOptions?.timeScale?.tickMarkFormatter).toBe(formatCandleTickMark);
    expect(chartOptions?.localization?.timeFormatter?.(1_700_000_000)).toBe(
      formatCandleTimestamp(1_700_000_000),
    );

    // Initial position created 4 price lines
    expect(mockSeries.createPriceLine).toHaveBeenCalledTimes(4);
    expect(mockSeries.removePriceLine).not.toHaveBeenCalled();

    mockSeries.createPriceLine.mockClear();
    mockSeries.removePriceLine.mockClear();

    // New position object on tick (markPrice & unrealizedPnl changed, price-line fields unchanged) -> 0 recreations/updates
    act(() => {
      useTradingStore.setState({
        positions: [makeEnrichedPos({ markPrice: 95_400, unrealizedPnl: 40 })],
      });
    });
    expect(mockSeries.createPriceLine).not.toHaveBeenCalled();
    expect(mockSeries.removePriceLine).not.toHaveBeenCalled();
    for (const handle of mockSeries.createdHandles) {
      expect(handle.applyOptions).not.toHaveBeenCalled();
    }

    // Only TP price changes -> updates via applyOptions on TP line without recreate/remove
    act(() => {
      useTradingStore.setState({
        positions: [makeEnrichedPos({ takeProfitPrice: 101_000 })],
      });
    });
    expect(mockSeries.createPriceLine).not.toHaveBeenCalled();
    expect(mockSeries.removePriceLine).not.toHaveBeenCalled();
    expect(mockSeries.createdHandles[2]?.applyOptions).toHaveBeenCalledWith(
      expect.objectContaining({ price: 101_000, title: '익절 (TP)' }),
    );
  });
});
