import { useEffect, useState } from 'react';
import { SYMBOL_SPECS, SYMBOLS, type SymbolCode } from '@crypto-futures-sim/shared';
import { useNavigate } from 'react-router-dom';
import {
  formatCompactNumber,
  formatCountdown,
  formatFundingRate,
  formatPercent,
  formatPrice,
  getPnlColorClass,
} from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';
import { FeedStatusBadge } from './FeedStatusBadge';

export function MarketTickerBar() {
  const navigate = useNavigate();
  const activeSymbol = useMarketStore((s) => s.activeSymbol);
  const tickers = useMarketStore((s) => s.tickers);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const activeTicker = tickers[activeSymbol];
  const changePct = activeTicker?.priceChangePercent24h ?? 0;

  const handleSelectSymbol = (sym: SymbolCode) => {
    navigate(`/trade/${sym}`);
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#2B3139] bg-[#161A1E] px-4 py-2">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-1.5 rounded-lg bg-[#0B0E11] p-1">
          {SYMBOLS.map((sym) => {
            const isActive = sym === activeSymbol;
            const symTicker = tickers[sym];
            const symPct = symTicker?.priceChangePercent24h;
            return (
              <button
                key={sym}
                type="button"
                data-testid={`symbol-tab-${sym}`}
                aria-pressed={isActive}
                onClick={() => handleSelectSymbol(sym)}
                className={`inline-flex cursor-pointer select-none items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
                  isActive
                    ? 'border-[#F0B90B]/50 bg-[#1E2329] text-[#F0B90B] shadow-sm'
                    : 'border-[#2B3139]/70 bg-[#161A1E] text-[#848E9C] hover:border-[#474D57] hover:bg-[#1E2329] hover:text-[#EAECEF]'
                }`}
              >
                <span>{sym}</span>
                {symPct !== undefined && (
                  <span
                    data-testid={`symbol-tab-pct-${sym}`}
                    className={`text-[11px] tabular-nums ${getPnlColorClass(symPct)}`}
                  >
                    {formatPercent(symPct, 2, true)}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-baseline gap-2">
          <span
            data-testid="ticker-last-price"
            className={`text-lg font-bold tabular-nums ${getPnlColorClass(changePct)}`}
          >
            {formatPrice(activeTicker?.lastPrice, activeSymbol)}
          </span>
          <span className="text-[11px] text-[#848E9C]">
            {SYMBOL_SPECS[activeSymbol].displayName} 무기한 (Perp)
          </span>
        </div>

        <div className="hidden flex-wrap items-center gap-5 text-xs lg:flex">
          <div>
            <div className="text-[11px] text-[#848E9C]">마크가 (Mark)</div>
            <div data-testid="ticker-mark-price" className="font-medium text-[#EAECEF] tabular-nums">
              {formatPrice(activeTicker?.markPrice, activeSymbol)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#848E9C]">지수가 (Index)</div>
            <div className="font-medium text-[#EAECEF] tabular-nums">
              {formatPrice(activeTicker?.indexPrice, activeSymbol)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#848E9C]">24h 변동</div>
            <div className={`font-medium tabular-nums ${getPnlColorClass(changePct)}`}>
              {formatPrice(activeTicker?.priceChange24h, activeSymbol)} (
              {formatPercent(activeTicker?.priceChangePercent24h)})
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#848E9C]">24h 고가 / 저가</div>
            <div className="font-medium text-[#EAECEF] tabular-nums">
              {formatPrice(activeTicker?.high24h, activeSymbol)} /{' '}
              {formatPrice(activeTicker?.low24h, activeSymbol)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#848E9C]">24h 거래대금</div>
            <div className="font-medium text-[#EAECEF] tabular-nums">
              {formatCompactNumber(activeTicker?.quoteVolume24h)} USDT
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#848E9C]">펀딩비 / 카운트다운</div>
            <div className="font-medium text-[#F0B90B] tabular-nums">
              {formatFundingRate(activeTicker?.fundingRate)} ·{' '}
              <span className="text-[#EAECEF]">
                {activeTicker ? formatCountdown(activeTicker.nextFundingTime, nowMs) : '00:00:00'}
              </span>
            </div>
          </div>
        </div>
      </div>

      <FeedStatusBadge />
    </div>
  );
}
