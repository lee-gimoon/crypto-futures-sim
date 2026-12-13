import { ArrowDown, ArrowUp } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SYMBOL_SPECS } from '@crypto-futures-sim/shared';
import { formatPrice, formatQuantity, getPnlColorClass } from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';

type OrderBookMode = 'BOTH' | 'ASKS' | 'BIDS';

const BOTH_LEVELS = 10;
const SINGLE_LEVELS = 20;

interface BookRow {
  rank: number;
  price: number;
  qty: number;
  total: number;
}

function ModeIcon({ mode }: { mode: OrderBookMode }) {
  return (
    <svg
      viewBox="0 0 14 14"
      className="h-3.5 w-3.5"
      fill="none"
      aria-hidden="true"
    >
      {mode === 'BOTH' && (
        <>
          <rect x="1.5" y="1.5" width="4.5" height="4.5" rx="0.7" fill="#F6465D" />
          <rect x="1.5" y="8" width="4.5" height="4.5" rx="0.7" fill="#0ECB81" />
          <rect x="7.5" y="2" width="5" height="1.6" rx="0.6" fill="#848E9C" />
          <rect x="7.5" y="6.2" width="5" height="1.6" rx="0.6" fill="#848E9C" />
          <rect x="7.5" y="10.4" width="5" height="1.6" rx="0.6" fill="#848E9C" />
        </>
      )}
      {mode === 'ASKS' && (
        <>
          <rect x="1.5" y="1.5" width="4.5" height="11" rx="0.8" fill="#F6465D" />
          <rect x="7.5" y="2" width="5" height="1.6" rx="0.6" fill="#848E9C" />
          <rect x="7.5" y="6.2" width="5" height="1.6" rx="0.6" fill="#848E9C" />
          <rect x="7.5" y="10.4" width="5" height="1.6" rx="0.6" fill="#848E9C" />
        </>
      )}
      {mode === 'BIDS' && (
        <>
          <rect x="1.5" y="1.5" width="4.5" height="11" rx="0.8" fill="#0ECB81" />
          <rect x="7.5" y="2" width="5" height="1.6" rx="0.6" fill="#848E9C" />
          <rect x="7.5" y="6.2" width="5" height="1.6" rx="0.6" fill="#848E9C" />
          <rect x="7.5" y="10.4" width="5" height="1.6" rx="0.6" fill="#848E9C" />
        </>
      )}
    </svg>
  );
}

export function OrderBook() {
  const activeSymbol = useMarketStore((s) => s.activeSymbol);
  const orderbook = useMarketStore((s) => s.orderbook);
  const ticker = useMarketStore((s) => s.tickers[activeSymbol]);
  const selectOrderBookPrice = useMarketStore((s) => s.selectOrderBookPrice);

  const [mode, setMode] = useState<OrderBookMode>('BOTH');
  const [flashedRow, setFlashedRow] = useState<string | null>(null);
  const flashTimerRef = useRef<number | null>(null);

  const spec = SYMBOL_SPECS[activeSymbol];

  useEffect(() => {
    return () => {
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
      }
    };
  }, []);

  const handleRowClick = (rowKey: string, price: number) => {
    selectOrderBookPrice(price);
    setFlashedRow(rowKey);
    if (flashTimerRef.current !== null) {
      window.clearTimeout(flashTimerRef.current);
    }
    flashTimerRef.current = window.setTimeout(() => {
      setFlashedRow(null);
      flashTimerRef.current = null;
    }, 350);
  };

  const { asks, bids, maxTotal, spread, spreadPct, bidRatioPct, askRatioPct } =
    useMemo(() => {
      if (!orderbook) {
        return {
          asks: [] as BookRow[],
          bids: [] as BookRow[],
          maxTotal: 1,
          spread: null as number | null,
          spreadPct: null as number | null,
          bidRatioPct: 50,
          askRatioPct: 50,
        };
      }

      const askLimit = mode === 'ASKS' ? SINGLE_LEVELS : mode === 'BOTH' ? BOTH_LEVELS : 0;
      const bidLimit = mode === 'BIDS' ? SINGLE_LEVELS : mode === 'BOTH' ? BOTH_LEVELS : 0;

      const slicedAsks = orderbook.asks.slice(0, askLimit);
      const slicedBids = orderbook.bids.slice(0, bidLimit);

      let askRunning = 0;
      const askRows: BookRow[] = slicedAsks.map(([price, qty], rank) => {
        askRunning += qty;
        return { rank, price, qty, total: askRunning };
      });

      let bidRunning = 0;
      const bidRows: BookRow[] = slicedBids.map(([price, qty], rank) => {
        bidRunning += qty;
        return { rank, price, qty, total: bidRunning };
      });

      const bestAsk = orderbook.asks[0]?.[0];
      const bestBid = orderbook.bids[0]?.[0];
      const rawSpread =
        bestAsk !== undefined && bestBid !== undefined
          ? Math.max(0, bestAsk - bestBid)
          : null;
      const rawSpreadPct =
        rawSpread !== null && bestAsk && bestAsk > 0
          ? (rawSpread / bestAsk) * 100
          : null;

      const ratioAsks = orderbook.asks
        .slice(0, BOTH_LEVELS)
        .reduce((acc, [, q]) => acc + q, 0);
      const ratioBids = orderbook.bids
        .slice(0, BOTH_LEVELS)
        .reduce((acc, [, q]) => acc + q, 0);
      const ratioSum = ratioAsks + ratioBids;
      const bidPct = ratioSum > 0 ? Math.round((ratioBids / ratioSum) * 100) : 50;

      return {
        asks: askRows.reverse(),
        bids: bidRows,
        maxTotal: Math.max(askRunning, bidRunning, 1e-9),
        spread: rawSpread,
        spreadPct: rawSpreadPct,
        bidRatioPct: bidPct,
        askRatioPct: 100 - bidPct,
      };
    }, [orderbook, mode]);

  const isPositive = (ticker?.priceChangePercent24h ?? 0) >= 0;

  return (
    <div className="flex h-full flex-col">
      {/* Mode Filter & Spread */}
      <div className="flex items-center justify-between gap-2 border-b border-[#2B3139]/70 px-2.5 py-1.5">
        <div className="flex items-center gap-1">
          {(
            [
              { key: 'BOTH', label: '매도·매수 전체 보기', testId: 'orderbook-mode-both' },
              { key: 'ASKS', label: '매도 호가만 보기', testId: 'orderbook-mode-asks' },
              { key: 'BIDS', label: '매수 호가만 보기', testId: 'orderbook-mode-bids' },
            ] as const
          ).map((item) => (
            <button
              key={item.key}
              type="button"
              data-testid={item.testId}
              aria-label={item.label}
              aria-pressed={mode === item.key}
              title={item.label}
              onClick={() => setMode(item.key)}
              className={`rounded p-1 transition ${
                mode === item.key
                  ? 'bg-[#2B3139] ring-1 ring-[#F0B90B]/50'
                  : 'opacity-65 hover:bg-[#1E2329] hover:opacity-100'
              }`}
            >
              <ModeIcon mode={item.key} />
            </button>
          ))}
        </div>

        <span
          data-testid="orderbook-spread"
          className="text-[10px] text-[#848E9C] tabular-nums"
          title="최우선 매도·매수 호가 차이 (Spread)"
        >
          스프레드{' '}
          <span className="text-[#EAECEF]">
            {spread !== null ? formatPrice(spread, activeSymbol) : '--'}
          </span>
          {spreadPct !== null ? ` (${spreadPct.toFixed(2)}%)` : ''}
        </span>
      </div>

      {/* Column Headers */}
      <div className="grid grid-cols-3 px-2.5 py-1 text-[10px] font-medium text-[#848E9C]">
        <span>가격 ({spec.quoteAsset})</span>
        <span className="text-right">수량 ({spec.baseAsset})</span>
        <span className="text-right">누적</span>
      </div>

      <div className="flex flex-1 flex-col overflow-hidden">
        {mode !== 'BIDS' && (
          <div className="space-y-0.5 overflow-y-auto px-1">
            {asks.map((row) => {
              const rowKey = `ask-${row.price}`;
              const depthPct = Math.min(100, (row.total / maxTotal) * 100);
              const isFlashed = flashedRow === rowKey;
              return (
                <button
                  key={rowKey}
                  type="button"
                  data-testid={`orderbook-ask-${row.rank}`}
                  onClick={() => handleRowClick(rowKey, row.price)}
                  className={`relative grid w-full grid-cols-3 items-center rounded px-1.5 py-[3px] text-left text-[11px] tabular-nums transition hover:bg-[#1E2329] ${
                    isFlashed ? 'bg-[#F0B90B]/15 ring-1 ring-[#F0B90B]/70' : ''
                  }`}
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
        )}

        {/* Ticker Mid Bar */}
        <div className="my-1 flex items-center justify-between border-y border-[#2B3139] bg-[#0B0E11]/80 px-2.5 py-1.5">
          <span
            className={`inline-flex items-center gap-1 text-sm font-bold tabular-nums ${getPnlColorClass(ticker?.priceChangePercent24h)}`}
          >
            <span>{formatPrice(ticker?.lastPrice, activeSymbol)}</span>
            {isPositive ? (
              <ArrowUp className="h-3.5 w-3.5" />
            ) : (
              <ArrowDown className="h-3.5 w-3.5" />
            )}
          </span>
          <span className="text-[11px] text-[#848E9C] tabular-nums">
            마크{' '}
            <span className="text-[#EAECEF]">
              {formatPrice(ticker?.markPrice, activeSymbol)}
            </span>
          </span>
        </div>

        {mode !== 'ASKS' && (
          <div className="space-y-0.5 overflow-y-auto px-1">
            {bids.map((row) => {
              const rowKey = `bid-${row.price}`;
              const depthPct = Math.min(100, (row.total / maxTotal) * 100);
              const isFlashed = flashedRow === rowKey;
              return (
                <button
                  key={rowKey}
                  type="button"
                  data-testid={`orderbook-bid-${row.rank}`}
                  onClick={() => handleRowClick(rowKey, row.price)}
                  className={`relative grid w-full grid-cols-3 items-center rounded px-1.5 py-[3px] text-left text-[11px] tabular-nums transition hover:bg-[#1E2329] ${
                    isFlashed ? 'bg-[#F0B90B]/15 ring-1 ring-[#F0B90B]/70' : ''
                  }`}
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
        )}
      </div>

      {/* Bid / Ask Pressure Ratio Bar */}
      <div
        data-testid="orderbook-ratio-bar"
        className="mt-auto border-t border-[#2B3139]/70 px-2.5 py-1.5"
      >
        <div className="mb-1 flex items-center justify-between text-[10px] font-semibold tabular-nums">
          <span className="text-[#0ECB81]">매수 {bidRatioPct}%</span>
          <span className="text-[#F6465D]">{askRatioPct}% 매도</span>
        </div>
        <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[#0B0E11]">
          <div
            className="bg-[#0ECB81] transition-all duration-300"
            style={{ width: `${bidRatioPct}%` }}
          />
          <div
            className="bg-[#F6465D] transition-all duration-300"
            style={{ width: `${askRatioPct}%` }}
          />
        </div>
      </div>
    </div>
  );
}
