import { wsClient } from './ws-client';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

export function startWsBridge(): () => void {
  const unsubStatus = wsClient.onStatusChange((status) => {
    useMarketStore.getState().setWsStatus(status);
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
    unsubStatus();
    unsubMessages();
    wsClient.disconnect();
  };
}
