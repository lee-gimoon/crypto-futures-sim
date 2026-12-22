import { wsClient } from './ws-client';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

const CANDLE_RELOAD_RETRY_MS = 3_000;

export function startWsBridge(): () => void {
  // The server resends tickers, order book, trades and account data on connect,
  // but not candles, so bars missed while offline have to be fetched again.
  let missedCandles = false;
  let connected = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const clearRetry = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const reloadMissedCandles = async () => {
    clearRetry();
    missedCandles = false;
    if (await useMarketStore.getState().refreshCandles()) return;
    missedCandles = true;
    if (connected && retryTimer === null) {
      retryTimer = setTimeout(() => void reloadMissedCandles(), CANDLE_RELOAD_RETRY_MS);
    }
  };

  const unsubStatus = wsClient.onStatusChange((status) => {
    useMarketStore.getState().setWsStatus(status);
    connected = status === 'connected';
    if (status === 'reconnecting') {
      missedCandles = true;
    }
    if (connected && missedCandles) {
      void reloadMissedCandles();
      if (useTradingStore.getState().account !== null) {
        // Order, trade and funding history may also have changed while offline.
        void useTradingStore.getState().fetchTradingData();
      }
    } else if (!connected) {
      clearRetry();
    }
  });

  const unsubMessages = wsClient.onMessage((msg) => {
    switch (msg.type) {
      case 'MARKET_SNAPSHOT':
      case 'ORDERBOOK_UPDATE':
      case 'AGG_TRADE':
      case 'KLINE_UPDATE':
        useMarketStore.getState().handleWsMessage(msg);
        break;
      case 'TICKERS_UPDATE':
        useMarketStore.getState().handleWsMessage(msg);
        useTradingStore.getState().applyTickersUpdate(msg.tickers);
        break;
      case 'ACCOUNT_UPDATE':
        useTradingStore.getState().applyAccountUpdate(msg);
        break;
      case 'USER_EVENT':
        void useTradingStore.getState().handleUserEvent(msg);
        break;
      case 'PONG':
        break;
    }
  });

  wsClient.connect();

  return () => {
    connected = false;
    clearRetry();
    unsubStatus();
    unsubMessages();
    wsClient.disconnect();
  };
}
