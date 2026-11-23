import { useMemo } from 'react';
import { SYMBOL_SPECS } from '@crypto-futures-sim/shared';
import { formatPrice, formatQuantity, getPnlColorClass } from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';

const DISPLAY_LEVELS = 12;

export function OrderBook() {
  const activeSymbol = useMarketStore((s) => s.activeSymbol);
  const orderbook = useMarketStore((s) => s.orderbook);
  const ticker = useMarketStore((s) => s.tickers[activeSymbol]);
  const selectOrderBookPrice = useMarketStore((s) => s.selectOrderBookPrice);

  const spec = SYMBOL_SPECS[activeSymbol];

  const { asks, bids, maxTotal } = useMemo(() => {
    if (!orderbook) {
      return {
        asks: [] as Array<{ price: number; qty: number; total: number }>,
        bids: [] as Array<{ price: number; qty: number; total: number }>,
        maxTotal: 1,
      };
    }

    const slicedAsks = orderbook.asks.slice(0, DISPLAY_LEVELS);
    const slicedBids = orderbook.bids.slice(0, DISPLAY_LEVELS);

    let askRunning = 0;
    const askRows = slicedAsks.map(([price, qty]) => {
      askRunning += qty;
      return { price, qty, total: askRunning };
    });

    let bidRunning = 0;
    const bidRows = slicedBids.map(([price, qty]) => {
      bidRunning += qty;
      return { price, qty, total: bidRunning };
    });

    const peak = Math.max(askRunning, bidRunning, 1e-9);
    return {
      asks: askRows.reverse(),
      bids: bidRows,
      maxTotal: peak,
    };
  }, [orderbook]);

  return (
    <div className="flex h-full flex-col">
      <div className="grid grid-cols-3 px-3 py-1.5 text-[11px] text-[#848E9C]">
        <span>가격 ({spec.quoteAsset})</span>
        <span className="text-right">수량 ({spec.baseAsset})</span>
        <span className="text-right">누적</span>
      </div>

      <div className="flex-1 overflow-hidden">
        <div className="space-y-0.5 px-1">
          {asks.map((row) => {
            const depthPct = Math.min(100, (row.total / maxTotal) * 100);
            return (
              <button
                key={`ask-${row.price}`}
                type="button"
                onClick={() => selectOrderBookPrice(row.price)}
                className="relative grid w-full grid-cols-3 items-center rounded px-2 py-0.5 text-left text-xs tabular-nums transition hover:bg-[#1E2329]"
              >
                <span
                  className="pointer-events-none absolute inset-y-0 right-0 rounded bg-[#F6465D]/15"
                  style={{ width: `${depthPct}%` }}
                />
                <span className="relative z-10 font-medium text-[#F6465D]">
                  {formatPrice(row.price, activeSymbol)}
                </span>
                <span className="relative z-10 text-right text-[#EAECEF]">
                  {formatQuantity(row.qty, activeSymbol)}
                </span>
                <span className="relative z-10 text-right text-[#848E9C]">
                  {formatQuantity(row.total, activeSymbol)}
                </span>
              </button>
            );
          })}
        </div>

        <div className="my-1.5 flex items-center justify-between border-y border-[#2B3139] bg-[#0B0E11]/70 px-3 py-1.5">
          <span
            className={`text-sm font-bold tabular-nums ${getPnlColorClass(ticker?.priceChangePercent24h)}`}
          >
            {formatPrice(ticker?.lastPrice, activeSymbol)}
          </span>
          <span className="text-[11px] text-[#848E9C] tabular-nums">
            마크 {formatPrice(ticker?.markPrice, activeSymbol)}
          </span>
        </div>

        <div className="space-y-0.5 px-1">
          {bids.map((row) => {
            const depthPct = Math.min(100, (row.total / maxTotal) * 100);
            return (
              <button
                key={`bid-${row.price}`}
                type="button"
                onClick={() => selectOrderBookPrice(row.price)}
                className="relative grid w-full grid-cols-3 items-center rounded px-2 py-0.5 text-left text-xs tabular-nums transition hover:bg-[#1E2329]"
              >
                <span
                  className="pointer-events-none absolute inset-y-0 right-0 rounded bg-[#0ECB81]/15"
                  style={{ width: `${depthPct}%` }}
                />
                <span className="relative z-10 font-medium text-[#0ECB81]">
                  {formatPrice(row.price, activeSymbol)}
                </span>
                <span className="relative z-10 text-right text-[#EAECEF]">
                  {formatQuantity(row.qty, activeSymbol)}
                </span>
                <span className="relative z-10 text-right text-[#848E9C]">
                  {formatQuantity(row.total, activeSymbol)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
