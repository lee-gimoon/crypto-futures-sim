import type { CandleDto } from '@crypto-futures-sim/shared';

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
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
