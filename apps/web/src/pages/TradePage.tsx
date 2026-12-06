import { useEffect, useState } from 'react';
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
  const [bottomTab, setBottomTab] = useState<BottomTab>('POSITIONS');

  useEffect(() => {
    if (!validSymbol) return;
    if (activeSymbol !== validSymbol) {
      void setSymbol(validSymbol);
    }
  }, [validSymbol, activeSymbol, setSymbol]);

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

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] flex-col bg-[#0B0E11]">
      <MarketTickerBar />

      <div className="grid flex-1 grid-cols-1 gap-2 p-2 lg:grid-cols-[minmax(0,1fr)_280px_320px]">
        <div className="min-h-[420px]">
          <FuturesChart />
        </div>

        <section className="flex min-h-[420px] flex-col rounded-lg border border-[#2B3139] bg-[#161A1E]">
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

        <div>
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
