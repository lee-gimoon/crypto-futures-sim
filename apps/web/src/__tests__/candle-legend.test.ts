import { TickMarkType } from 'lightweight-charts';
import { describe, expect, it } from 'vitest';
import {
  calculateInitialVisibleRange,
  computeCandleMetrics,
  DEFAULT_CHART_RIGHT_OFFSET,
  DEFAULT_VISIBLE_CANDLES,
  formatCandleTickMark,
  formatCandleTimestamp,
} from '../components/chart/candle-legend';

describe('chart candle hover metrics (candle-legend)', () => {
  it('computes positive change, percent, and amplitude for bullish candle', () => {
    const res = computeCandleMetrics({
      open: 60_000,
      high: 60_600,
      low: 59_700,
      close: 60_300,
    });
    expect(res.isUp).toBe(true);
    expect(res.change).toBe(300);
    expect(res.changePercent).toBeCloseTo(0.5, 6);
    expect(res.amplitudePercent).toBeCloseTo((900 / 59_700) * 100, 6);
  });

  it('computes negative change and percent for bearish candle', () => {
    const res = computeCandleMetrics({
      open: 60_000,
      high: 60_100,
      low: 59_400,
      close: 59_700,
    });
    expect(res.isUp).toBe(false);
    expect(res.change).toBe(-300);
    expect(res.changePercent).toBeCloseTo(-0.5, 6);
    expect(res.amplitudePercent).toBeCloseTo((700 / 59_400) * 100, 6);
  });

  it('handles flat candle and zero guards safely', () => {
    const flat = computeCandleMetrics({ open: 100, high: 100, low: 100, close: 100 });
    expect(flat.isUp).toBe(true);
    expect(flat.change).toBe(0);
    expect(flat.changePercent).toBe(0);
    expect(flat.amplitudePercent).toBe(0);

    const zero = computeCandleMetrics({ open: 0, high: 0, low: 0, close: 0 });
    expect(zero.changePercent).toBe(0);
    expect(zero.amplitudePercent).toBe(0);
    expect(formatCandleTimestamp(0)).toBe('-');
    expect(formatCandleTimestamp(1_700_000_000)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  it('formats local-time axis tick marks <= 8 chars across all TickMarkType variants (#8)', () => {
    const ts = 1_700_000_045;
    const d = new Date(ts * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    const legendStamp = formatCandleTimestamp(ts);

    const yearTick = formatCandleTickMark(ts, TickMarkType.Year, 'ko-KR');
    const monthTick = formatCandleTickMark(ts, TickMarkType.Month, 'ko-KR');
    const dayTick = formatCandleTickMark(ts, TickMarkType.DayOfMonth, 'ko-KR');
    const timeTick = formatCandleTickMark(ts, TickMarkType.Time, 'ko-KR');
    const secTick = formatCandleTickMark(ts, TickMarkType.TimeWithSeconds, 'ko-KR');

    expect(yearTick).toBe(String(d.getFullYear()));
    expect(monthTick).toBe(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
    expect(dayTick).toBe(legendStamp.slice(5, 10));
    expect(timeTick).toBe(legendStamp.slice(11, 16));
    expect(secTick).toBe(
      `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    );

    for (const label of [yearTick, monthTick, dayTick, timeTick, secTick]) {
      expect(label).not.toBeNull();
      expect(label!.length).toBeLessThanOrEqual(8);
    }

    const bizDay = { year: 2026, month: 11, day: 28 };
    expect(formatCandleTickMark(bizDay, TickMarkType.Year)).toBe('2026');
    expect(formatCandleTickMark(bizDay, TickMarkType.Month)).toBe('2026-11');
    expect(formatCandleTickMark(bizDay, TickMarkType.DayOfMonth)).toBe('11-28');

    expect(formatCandleTickMark(0, TickMarkType.Time)).toBeNull();
    expect(formatCandleTickMark(-10, TickMarkType.Time)).toBeNull();
    expect(formatCandleTickMark(Number.NaN, TickMarkType.Time)).toBeNull();
    expect(formatCandleTickMark(1e16, TickMarkType.TimeWithSeconds)).toBeNull();
    expect(formatCandleTimestamp(1e16)).toBe('-');
    expect(formatCandleTickMark('2026-11-28', TickMarkType.DayOfMonth)).toBeNull();
  });

  it('calculates initial visible logical range with right-side breathing space', () => {
    expect(calculateInitialVisibleRange(0)).toBeNull();
    expect(calculateInitialVisibleRange(-5)).toBeNull();
    expect(calculateInitialVisibleRange(Number.NaN)).toBeNull();

    const full = calculateInitialVisibleRange(300);
    expect(full).toEqual({
      from: 300 - DEFAULT_VISIBLE_CANDLES,
      to: 299 + DEFAULT_CHART_RIGHT_OFFSET,
    });
    expect(full!.to).toBeGreaterThan(299);

    const shortSeries = calculateInitialVisibleRange(20);
    expect(shortSeries).not.toBeNull();
    expect(shortSeries!.from).toBe(0);
    expect(shortSeries!.to).toBeGreaterThan(19);
  });
});
