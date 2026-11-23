import type { CandleDto, SymbolCode } from '@crypto-futures-sim/shared';
import { SYMBOL_SPECS } from '@crypto-futures-sim/shared';
import { formatPrice, formatQuantity } from '../../lib/format';
import { computeCandleMetrics, formatCandleTimestamp } from './candle-legend';

export interface CandleLegendBarProps {
  symbol: SymbolCode;
  candle: CandleDto | null;
}

export function CandleLegendBar({ symbol, candle }: CandleLegendBarProps) {
  if (!candle) return null;

  const spec = SYMBOL_SPECS[symbol];
  const metrics = computeCandleMetrics(candle);
  const toneClass = metrics.isUp ? 'text-[#0ECB81]' : 'text-[#F6465D]';
  const sign = metrics.change > 0 ? '+' : metrics.change < 0 ? '-' : '';
  const absChange = Math.abs(metrics.change);
  const absPct = Math.abs(metrics.changePercent);

  return (
    <div
      data-testid="chart-candle-legend"
      className="pointer-events-none absolute left-2 right-16 top-1.5 z-10 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded bg-[#0B0E11]/80 px-2 py-1 text-[11px] tabular-nums backdrop-blur-[2px]"
    >
      <span className="text-[#848E9C]">{formatCandleTimestamp(candle.time)}</span>
      <span>
        <span className="text-[#848E9C]">시가 </span>
        <span className={toneClass}>{formatPrice(candle.open, symbol)}</span>
      </span>
      <span>
        <span className="text-[#848E9C]">고가 </span>
        <span className={toneClass}>{formatPrice(candle.high, symbol)}</span>
      </span>
      <span>
        <span className="text-[#848E9C]">저가 </span>
        <span className={toneClass}>{formatPrice(candle.low, symbol)}</span>
      </span>
      <span>
        <span className="text-[#848E9C]">종가 </span>
        <span className={toneClass}>{formatPrice(candle.close, symbol)}</span>
      </span>
      <span>
        <span className="text-[#848E9C]">변동 </span>
        <span className={`font-semibold ${toneClass}`}>
          {sign}
          {formatPrice(absChange, symbol)} ({sign}
          {absPct.toFixed(2)}%)
        </span>
      </span>
      <span>
        <span className="text-[#848E9C]">진폭 </span>
        <span className="text-[#EAECEF]">{metrics.amplitudePercent.toFixed(2)}%</span>
      </span>
      <span>
        <span className="text-[#848E9C]">거래량 </span>
        <span className="text-[#EAECEF]">
          {formatQuantity(candle.volume, symbol)} {spec.baseAsset}
        </span>
      </span>
    </div>
  );
}
