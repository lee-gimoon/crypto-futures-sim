// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OrderBook } from '../components/orderbook/OrderBook';
import { useMarketStore } from '../stores/market-store';

describe('OrderBook component', () => {
  beforeEach(() => {
    useMarketStore.getState().resetStore();
    useMarketStore.setState({
      activeSymbol: 'BTCUSDT',
      tickers: {
        ...useMarketStore.getState().tickers,
        BTCUSDT: {
          symbol: 'BTCUSDT',
          lastPrice: 95_000,
          markPrice: 95_000.5,
          indexPrice: 95_000.2,
          priceChange24h: 450,
          priceChangePercent24h: 0.48,
          high24h: 96_000,
          low24h: 94_000,
          volume24h: 12_000,
          quoteVolume24h: 1_140_000_000,
          fundingRate: 0.0001,
          nextFundingTime: Date.now() + 3_600_000,
          ts: Date.now(),
        },
      },
      orderbook: {
        symbol: 'BTCUSDT',
        asks: [
          [95_001.0, 2.0],
          [95_002.0, 1.0],
        ],
        bids: [
          [94_999.0, 6.0],
          [94_998.0, 1.0],
        ],
        ts: Date.now(),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders spread, bid/ask ratio bar, switches view modes, and selects clicked price', async () => {
    const user = userEvent.setup();
    render(<OrderBook />);

    expect(screen.getByTestId('orderbook-spread')).toHaveTextContent('2.0');
    // bids sum = 7, asks sum = 3 -> 70% / 30%
    expect(screen.getByTestId('orderbook-ratio-bar')).toHaveTextContent('매수 70%');
    expect(screen.getByTestId('orderbook-ratio-bar')).toHaveTextContent('30% 매도');

    expect(screen.getByTestId('orderbook-ask-0')).toBeInTheDocument();
    expect(screen.getByTestId('orderbook-bid-0')).toBeInTheDocument();

    // Click best bid -> populates selectedOrderPrice in market store
    await user.click(screen.getByTestId('orderbook-bid-0'));
    expect(useMarketStore.getState().selectedOrderPrice?.price).toBe(94_999.0);

    // Switch to ASKS only -> hides bid rows
    await user.click(screen.getByTestId('orderbook-mode-asks'));
    expect(screen.getByTestId('orderbook-ask-0')).toBeInTheDocument();
    expect(screen.queryByTestId('orderbook-bid-0')).not.toBeInTheDocument();

    // Switch to BIDS only -> hides ask rows
    await user.click(screen.getByTestId('orderbook-mode-bids'));
    expect(screen.getByTestId('orderbook-bid-0')).toBeInTheDocument();
    expect(screen.queryByTestId('orderbook-ask-0')).not.toBeInTheDocument();
  });
});
