import { describe, expect, it } from 'vitest';
import {
  computeCandleMetrics,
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
});
