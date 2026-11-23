import { useEffect, useMemo, useRef, useState } from 'react';
import {
  KLINE_INTERVALS,
  SYMBOL_SPECS,
  type CandleDto,
  type KlineInterval,
} from '@crypto-futures-sim/shared';
import {
  ColorType,
  CrosshairMode,
  LineStyle,
  createChart,
  type CandlestickData,
  type HistogramData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { formatPrice } from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';
import { useTradingStore } from '../../stores/trading-store';
import { CandleLegendBar } from './CandleLegendBar';
import { formatCandleTimestamp } from './candle-legend';

function isCandlestickData(value: unknown): value is CandlestickData<Time> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'open' in value &&
    'high' in value &&
    'low' in value &&
    'close' in value
  );
}

function isHistogramData(value: unknown): value is HistogramData<Time> {
  return typeof value === 'object' && value !== null && 'value' in value;
}

function deduplicateAndSortCandles(candles: CandleDto[]): CandleDto[] {
  const byTime = new Map<number, CandleDto>();
  for (const c of candles) {
    byTime.set(c.time, c);
  }
  return Array.from(byTime.values()).sort((a, b) => a.time - b.time);
}

function toCandlestickBar(c: CandleDto): CandlestickData<Time> {
  return {
    time: c.time as UTCTimestamp,
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
  };
}

function toVolumeBar(c: CandleDto): HistogramData<Time> {
  return {
    time: c.time as UTCTimestamp,
    value: c.volume,
    color:
      c.close >= c.open
        ? 'rgba(14, 203, 129, 0.35)'
        : 'rgba(246, 70, 93, 0.35)',
  };
}

export function FuturesChart() {
  const activeSymbol = useMarketStore((s) => s.activeSymbol);
  const activeInterval = useMarketStore((s) => s.activeInterval);
  const candles = useMarketStore((s) => s.candles);
  const lastKlineUpdate = useMarketStore((s) => s.lastKlineUpdate);
  const isLoadingMarket = useMarketStore((s) => s.isLoadingMarket);
  const setIntervalAction = useMarketStore((s) => s.setInterval);
  const positions = useTradingStore((s) => s.positions);

  const activePosition = useMemo(
    () => positions.find((p) => p.symbol === activeSymbol) ?? null,
    [positions, activeSymbol],
  );

  const [hoveredCandle, setHoveredCandle] = useState<CandleDto | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick', Time> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<'Histogram', Time> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const lastBarTimeRef = useRef<number>(0);
  const loadedSignatureRef = useRef<string>('');

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E11' },
        textColor: '#848E9C',
      },
      grid: {
        vertLines: { color: '#1E2329' },
        horzLines: { color: '#1E2329' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
      },
      localization: {
        timeFormatter: (time: Time) =>
          typeof time === 'number' ? formatCandleTimestamp(time) : String(time),
      },
      rightPriceScale: {
        borderColor: '#2B3139',
      },
      timeScale: {
        borderColor: '#2B3139',
        timeVisible: true,
        secondsVisible: false,
      },
      width: Math.max(container.clientWidth, 300),
      height: Math.max(container.clientHeight, 360),
    });

    const spec = SYMBOL_SPECS[useMarketStore.getState().activeSymbol];
    const candleSeries = chart.addCandlestickSeries({
      upColor: '#0ECB81',
      downColor: '#F6465D',
      borderUpColor: '#0ECB81',
      borderDownColor: '#F6465D',
      wickUpColor: '#0ECB81',
      wickDownColor: '#F6465D',
      priceFormat: {
        type: 'price',
        precision: spec.priceDecimals,
        minMove: spec.tickSize,
      },
    });

    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: '',
    });
    volumeSeries.priceScale().applyOptions({
      scaleMargins: { top: 0.8, bottom: 0 },
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;

    const handleCrosshairMove = (param: MouseEventParams<Time>) => {
      if (!param.point || param.time === undefined || typeof param.time !== 'number') {
        setHoveredCandle(null);
        return;
      }
      const candlePoint = param.seriesData.get(candleSeries);
      if (!isCandlestickData(candlePoint)) {
        setHoveredCandle(null);
        return;
      }
      const volPoint = param.seriesData.get(volumeSeries);
      const volume = isHistogramData(volPoint) ? volPoint.value : 0;
      setHoveredCandle({
        time: param.time,
        open: candlePoint.open,
        high: candlePoint.high,
        low: candlePoint.low,
        close: candlePoint.close,
        volume,
      });
    };

    chart.subscribeCrosshairMove(handleCrosshairMove);

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const width = Math.floor(entry.contentRect.width);
      const height = Math.floor(entry.contentRect.height);
      if (width > 0 && height > 0) {
        chart.resize(width, height);
      }
    });
    observer.observe(container);

    return () => {
      chart.unsubscribeCrosshairMove(handleCrosshairMove);
      observer.disconnect();
      priceLinesRef.current = [];
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
      chartRef.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;
    const spec = SYMBOL_SPECS[activeSymbol];
    candleSeries.applyOptions({
      priceFormat: {
        type: 'price',
        precision: spec.priceDecimals,
        minMove: spec.tickSize,
      },
    });
    loadedSignatureRef.current = '';
    lastBarTimeRef.current = 0;
    setHoveredCandle(null);
  }, [activeSymbol, activeInterval]);

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    const chart = chartRef.current;
    if (!candleSeries || !volumeSeries || !chart) return;

    const sorted = deduplicateAndSortCandles(candles);
    if (sorted.length === 0) {
      candleSeries.setData([]);
      volumeSeries.setData([]);
      lastBarTimeRef.current = 0;
      loadedSignatureRef.current = '';
      return;
    }

    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    if (!first || !last) return;

    const nextSignature = `${activeSymbol}:${activeInterval}:${first.time}:${sorted.length > 1 ? 'batch' : 'single'}`;
    if (loadedSignatureRef.current !== nextSignature) {
      candleSeries.setData(sorted.map(toCandlestickBar));
      volumeSeries.setData(sorted.map(toVolumeBar));
      lastBarTimeRef.current = last.time;
      loadedSignatureRef.current = nextSignature;
      chart.timeScale().fitContent();
    }
  }, [candles, activeSymbol, activeInterval]);

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!candleSeries || !volumeSeries || !lastKlineUpdate) return;
    if (
      lastKlineUpdate.symbol !== activeSymbol ||
      lastKlineUpdate.interval !== activeInterval
    ) {
      return;
    }

    const bar = lastKlineUpdate.candle;
    if (bar.time < lastBarTimeRef.current) return;

    candleSeries.update(toCandlestickBar(bar));
    volumeSeries.update(toVolumeBar(bar));
    lastBarTimeRef.current = bar.time;
  }, [lastKlineUpdate, activeSymbol, activeInterval]);

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;

    for (const line of priceLinesRef.current) {
      candleSeries.removePriceLine(line);
    }
    priceLinesRef.current = [];

    if (!activePosition) return;

    const created: IPriceLine[] = [];

    created.push(
      candleSeries.createPriceLine({
        price: activePosition.entryPrice,
        color: '#F0B90B',
        lineWidth: 1,
        lineStyle: LineStyle.Solid,
        axisLabelVisible: true,
        title: `진입가 (${activePosition.side})`,
      }),
    );

    if (activePosition.liquidationPrice > 0) {
      created.push(
        candleSeries.createPriceLine({
          price: activePosition.liquidationPrice,
          color: '#F6465D',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: '청산가 (Liq)',
        }),
      );
    }

    if (activePosition.takeProfitPrice !== null) {
      created.push(
        candleSeries.createPriceLine({
          price: activePosition.takeProfitPrice,
          color: '#0ECB81',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: '익절 (TP)',
        }),
      );
    }

    if (activePosition.stopLossPrice !== null) {
      created.push(
        candleSeries.createPriceLine({
          price: activePosition.stopLossPrice,
          color: '#F97316',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: '손절 (SL)',
        }),
      );
    }

    priceLinesRef.current = created;
  }, [activePosition]);

  const latestCandle = useMemo(() => {
    if (
      lastKlineUpdate &&
      lastKlineUpdate.symbol === activeSymbol &&
      lastKlineUpdate.interval === activeInterval
    ) {
      return lastKlineUpdate.candle;
    }
    return candles.length > 0 ? (candles[candles.length - 1] ?? null) : null;
  }, [candles, lastKlineUpdate, activeSymbol, activeInterval]);

  const displayedCandle = hoveredCandle ?? latestCandle;

  const handleIntervalClick = (interval: KlineInterval) => {
    void setIntervalAction(interval);
  };

  return (
    <section className="flex h-full flex-col rounded-lg border border-[#2B3139] bg-[#161A1E]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2B3139] px-3 py-2">
        <div className="flex items-center gap-1">
          {KLINE_INTERVALS.map((interval) => {
            const isActive = interval === activeInterval;
            return (
              <button
                key={interval}
                type="button"
                data-testid={`interval-btn-${interval}`}
                onClick={() => handleIntervalClick(interval)}
                className={`rounded px-2 py-1 text-xs font-medium transition ${
                  isActive
                    ? 'bg-[#2B3139] text-[#F0B90B]'
                    : 'text-[#848E9C] hover:bg-[#1E2329] hover:text-[#EAECEF]'
                }`}
              >
                {interval}
              </button>
            );
          })}
        </div>

        {activePosition && (
          <div className="flex flex-wrap items-center gap-3 text-[11px] tabular-nums">
            <span className="text-[#F0B90B]">
              진입가: {formatPrice(activePosition.entryPrice, activeSymbol)}
            </span>
            {activePosition.liquidationPrice > 0 && (
              <span className="text-[#F6465D]">
                청산가: {formatPrice(activePosition.liquidationPrice, activeSymbol)}
              </span>
            )}
            {activePosition.takeProfitPrice !== null && (
              <span className="text-[#0ECB81]">
                TP: {formatPrice(activePosition.takeProfitPrice, activeSymbol)}
              </span>
            )}
            {activePosition.stopLossPrice !== null && (
              <span className="text-[#F97316]">
                SL: {formatPrice(activePosition.stopLossPrice, activeSymbol)}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="relative min-h-[380px] flex-1">
        <CandleLegendBar symbol={activeSymbol} candle={displayedCandle} />
        <div ref={containerRef} data-testid="futures-chart-container" className="h-full w-full" />
        {isLoadingMarket && candles.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#0B0E11]/60 text-xs text-[#848E9C]">
            차트 데이터 불러오는 중...
          </div>
        )}
      </div>
    </section>
  );
}
