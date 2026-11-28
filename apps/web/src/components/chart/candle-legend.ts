import type { CandleDto } from '@crypto-futures-sim/shared';
import { TickMarkType, type BusinessDay, type Time } from 'lightweight-charts';

export interface CandleMetrics {
  change: number;
  changePercent: number;
  amplitudePercent: number;
  isUp: boolean;
}

export function computeCandleMetrics(
  candle: Pick<CandleDto, 'open' | 'high' | 'low' | 'close'>,
): CandleMetrics {
  const change = candle.close - candle.open;
  const changePercent = candle.open > 0 ? (change / candle.open) * 100 : 0;
  const amplitudePercent =
    candle.low > 0 ? ((candle.high - candle.low) / candle.low) * 100 : 0;

  return {
    change,
    changePercent,
    amplitudePercent,
    isUp: change >= 0,
  };
}

export function formatCandleTimestamp(unixSec: number): string {
  if (!Number.isFinite(unixSec) || unixSec <= 0) return '-';
  const d = new Date(unixSec * 1000);
  if (Number.isNaN(d.getTime())) return '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function isBusinessDay(time: Time | number): time is BusinessDay {
  return (
    typeof time === 'object' &&
    time !== null &&
    'year' in time &&
    'month' in time &&
    'day' in time
  );
}

export function formatCandleTickMark(
  time: Time | number,
  tickMarkType: TickMarkType,
  _locale?: string,
): string | null {
  const pad = (n: number) => String(n).padStart(2, '0');

  if (typeof time === 'number') {
    if (!Number.isFinite(time) || time <= 0) return null;
    const d = new Date(time * 1000);
    if (Number.isNaN(d.getTime())) return null;
    switch (tickMarkType) {
      case TickMarkType.Year:
        return String(d.getFullYear());
      case TickMarkType.Month:
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
      case TickMarkType.DayOfMonth:
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      case TickMarkType.Time:
        return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      case TickMarkType.TimeWithSeconds:
        return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      default:
        return null;
    }
  }

  if (isBusinessDay(time)) {
    switch (tickMarkType) {
      case TickMarkType.Year:
        return String(time.year);
      case TickMarkType.Month:
        return `${time.year}-${pad(time.month)}`;
      case TickMarkType.DayOfMonth:
        return `${pad(time.month)}-${pad(time.day)}`;
      default:
        return `${pad(time.month)}-${pad(time.day)}`;
    }
  }

  return null;
}
