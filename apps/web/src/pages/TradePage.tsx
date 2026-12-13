import { useEffect, useRef, useState } from 'react';
import { isSymbolCode } from '@crypto-futures-sim/shared';
import { Navigate, useParams } from 'react-router-dom';
import { FuturesChart } from '../components/chart/FuturesChart';
import { MarketTickerBar } from '../components/layout/MarketTickerBar';
import { OrderForm } from '../components/order/OrderForm';
import { OrderBook } from '../components/orderbook/OrderBook';
import { RecentTrades } from '../components/orderbook/RecentTrades';
import { FundingHistoryTable } from '../components/positions/FundingHistoryTable';
import { OpenOrdersTable } from '../components/positions/OpenOrdersTable';
import { OrderHistoryTable } from '../components/positions/OrderHistoryTable';
import { PositionsTable } from '../components/positions/PositionsTable';
import { TradeHistoryTable } from '../components/positions/TradeHistoryTable';
import { useAuthStore } from '../stores/auth-store';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

type BottomTab =
  | 'POSITIONS'
  | 'OPEN_ORDERS'
  | 'ORDER_HISTORY'
  | 'TRADE_HISTORY'
  | 'FUNDING_HISTORY';
type BookTab = 'ORDERBOOK' | 'RECENT_TRADES';
type CompactLeftTab = 'CHART' | 'ORDERBOOK' | 'RECENT_TRADES';
type WorkspaceLayoutMode = 'wide' | 'compact' | 'stacked';

const WIDE_MIN_WIDTH = 1140;
const COMPACT_MIN_WIDTH = 760;

function resolveLayoutMode(width: number): WorkspaceLayoutMode {
  if (width >= WIDE_MIN_WIDTH) return 'wide';
  if (width >= COMPACT_MIN_WIDTH) return 'compact';
  return 'stacked';
}

export function TradePage() {
  const { symbol } = useParams<{ symbol: string }>();
  const validSymbol = symbol && isSymbolCode(symbol) ? symbol : null;

  const activeSymbol = useMarketStore((s) => s.activeSymbol);
  const setSymbol = useMarketStore((s) => s.setSymbol);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const positionsCount = useTradingStore((s) => s.positions.length);
  const openOrdersCount = useTradingStore((s) => s.openOrders.length);
  const fetchOrderHistory = useTradingStore((s) => s.fetchOrderHistory);
  const fetchTrades = useTradingStore((s) => s.fetchTrades);
  const fetchFundingPayments = useTradingStore((s) => s.fetchFundingPayments);

  const [bookTab, setBookTab] = useState<BookTab>('ORDERBOOK');
  const [compactTab, setCompactTab] = useState<CompactLeftTab>('CHART');
  const [bottomTab, setBottomTab] = useState<BottomTab>('POSITIONS');
  const [layoutMode, setLayoutMode] = useState<WorkspaceLayoutMode>(() =>
    resolveLayoutMode(typeof window !== 'undefined' ? window.innerWidth : 1280),
  );

  const workspaceRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!validSymbol) return;
    if (activeSymbol !== validSymbol) {
      void setSymbol(validSymbol);
    }
  }, [validSymbol, activeSymbol, setSymbol]);

  useEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;

    const updateMode = (width: number) => {
      if (width <= 0) return;
      const next = resolveLayoutMode(width);
      setLayoutMode((prev) => (prev === next ? prev : next));
    };

    updateMode(el.clientWidth);

    if (typeof ResizeObserver === 'undefined') {
      const onResize = () => updateMode(el.clientWidth);
      window.addEventListener('resize', onResize);
      return () => window.removeEventListener('resize', onResize);
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateMode(entry.contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const handleBottomTabChange = (tab: BottomTab) => {
    setBottomTab(tab);
    if (!isAuthenticated) return;
    if (tab === 'ORDER_HISTORY') {
      void fetchOrderHistory().catch(() => {});
    } else if (tab === 'TRADE_HISTORY') {
      void fetchTrades().catch(() => {});
    } else if (tab === 'FUNDING_HISTORY') {
      void fetchFundingPayments().catch(() => {});
    }
  };

  if (!validSymbol) {
    return <Navigate to="/trade/BTCUSDT" replace />;
  }

  const gridClassName =
    layoutMode === 'wide'
      ? 'grid-cols-[minmax(0,1fr)_260px_300px]'
      : layoutMode === 'compact'
        ? 'grid-cols-[minmax(0,1fr)_300px]'
        : 'grid-cols-1';

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] flex-col bg-[#0B0E11]">
      <MarketTickerBar />

      <div
        ref={workspaceRef}
        data-testid="trade-workspace"
        data-layout-mode={layoutMode}
        className={`grid flex-1 gap-2 p-2 ${gridClassName}`}
      >
        <div className="flex min-h-[460px] min-w-0 flex-col">
          {layoutMode !== 'wide' && (
            <div
              data-testid="compact-workspace-tabs"
              className="mb-2 grid grid-cols-3 gap-1 rounded-lg border border-[#2B3139] bg-[#161A1E] p-1"
            >
              <button
                type="button"
                data-testid="compact-tab-chart"
                onClick={() => setCompactTab('CHART')}
                className={`rounded-md py-1.5 text-xs font-semibold transition ${
                  compactTab === 'CHART'
                    ? 'bg-[#1E2329] text-[#F0B90B]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                차트 (Chart)
              </button>
              <button
                type="button"
                data-testid="compact-tab-orderbook"
                onClick={() => setCompactTab('ORDERBOOK')}
                className={`rounded-md py-1.5 text-xs font-semibold transition ${
                  compactTab === 'ORDERBOOK'
                    ? 'bg-[#1E2329] text-[#F0B90B]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                호가 (Order Book)
              </button>
              <button
                type="button"
                data-testid="compact-tab-trades"
                onClick={() => setCompactTab('RECENT_TRADES')}
                className={`rounded-md py-1.5 text-xs font-semibold transition ${
                  compactTab === 'RECENT_TRADES'
                    ? 'bg-[#1E2329] text-[#F0B90B]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                최근 체결 (Trades)
              </button>
            </div>
          )}

          <div
            className={
              layoutMode !== 'wide' && compactTab !== 'CHART'
                ? 'hidden'
                : 'flex min-h-[440px] flex-1 flex-col'
            }
          >
            <FuturesChart />
          </div>

          {layoutMode !== 'wide' && compactTab !== 'CHART' && (
            <section
              data-testid="orderbook-panel"
              className="flex min-h-[440px] flex-1 flex-col rounded-lg border border-[#2B3139] bg-[#161A1E]"
            >
              <div className="flex-1 overflow-hidden">
                {compactTab === 'ORDERBOOK' ? <OrderBook /> : <RecentTrades />}
              </div>
            </section>
          )}
        </div>

        {layoutMode === 'wide' && (
          <section
            data-testid="orderbook-panel"
            className="flex min-h-[460px] flex-col rounded-lg border border-[#2B3139] bg-[#161A1E]"
          >
            <div className="grid grid-cols-2 border-b border-[#2B3139] p-1">
              <button
                type="button"
                onClick={() => setBookTab('ORDERBOOK')}
                className={`rounded py-1.5 text-xs font-semibold transition ${
                  bookTab === 'ORDERBOOK'
                    ? 'bg-[#1E2329] text-[#F0B90B]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                호가 (Order Book)
              </button>
              <button
                type="button"
                onClick={() => setBookTab('RECENT_TRADES')}
                className={`rounded py-1.5 text-xs font-semibold transition ${
                  bookTab === 'RECENT_TRADES'
                    ? 'bg-[#1E2329] text-[#F0B90B]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                최근 체결 (Trades)
              </button>
            </div>
            <div className="flex-1 overflow-hidden">
              {bookTab === 'ORDERBOOK' ? <OrderBook /> : <RecentTrades />}
            </div>
          </section>
        )}

        <div data-testid="orderform-panel" className="min-w-0">
          <OrderForm />
        </div>
      </div>

      <section className="mx-2 mb-2 rounded-lg border border-[#2B3139] bg-[#161A1E]">
        <div className="flex flex-wrap items-center gap-1 border-b border-[#2B3139] px-3 py-1.5">
          <button
            type="button"
            data-testid="tab-positions"
            onClick={() => handleBottomTabChange('POSITIONS')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              bottomTab === 'POSITIONS'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            포지션 (Positions) ({positionsCount})
          </button>
          <button
            type="button"
            data-testid="tab-open-orders"
            onClick={() => handleBottomTabChange('OPEN_ORDERS')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              bottomTab === 'OPEN_ORDERS'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            미체결 주문 (Open Orders) ({openOrdersCount})
          </button>
          <button
            type="button"
            data-testid="tab-order-history"
            onClick={() => handleBottomTabChange('ORDER_HISTORY')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              bottomTab === 'ORDER_HISTORY'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            주문 내역 (Order History)
          </button>
          <button
            type="button"
            data-testid="tab-trade-history"
            onClick={() => handleBottomTabChange('TRADE_HISTORY')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              bottomTab === 'TRADE_HISTORY'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            체결 내역 (Trade History)
          </button>
          <button
            type="button"
            data-testid="tab-funding-history"
            onClick={() => handleBottomTabChange('FUNDING_HISTORY')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              bottomTab === 'FUNDING_HISTORY'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            펀딩 내역 (Funding History)
          </button>
        </div>

        <div className="min-h-[180px]">
          {bottomTab === 'POSITIONS' && <PositionsTable />}
          {bottomTab === 'OPEN_ORDERS' && <OpenOrdersTable />}
          {bottomTab === 'ORDER_HISTORY' && <OrderHistoryTable />}
          {bottomTab === 'TRADE_HISTORY' && <TradeHistoryTable />}
          {bottomTab === 'FUNDING_HISTORY' && <FundingHistoryTable />}
        </div>
      </section>
    </div>
  );
}
