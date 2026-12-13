// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MarketTickerDto, SymbolCode } from '@crypto-futures-sim/shared';
import { MarketTickerBar } from '../components/layout/MarketTickerBar';
import { useMarketStore } from '../stores/market-store';

function makeTicker(symbol: SymbolCode, pct: number): MarketTickerDto {
  return {
    symbol,
    lastPrice: 100,
    markPrice: 100,
    indexPrice: 100,
    priceChange24h: pct,
    priceChangePercent24h: pct,
    high24h: 110,
    low24h: 90,
    volume24h: 1000,
    quoteVolume24h: 100_000,
    fundingRate: 0.0001,
    nextFundingTime: Date.now() + 3_600_000,
    ts: Date.now(),
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="current-path">{loc.pathname}</div>;
}

describe('MarketTickerBar symbol tabs', () => {
  beforeEach(() => {
    useMarketStore.getState().resetStore();
    useMarketStore.setState({
      activeSymbol: 'BTCUSDT',
      tickers: {
        BTCUSDT: makeTicker('BTCUSDT', -0.08),
        ETHUSDT: makeTicker('ETHUSDT', 0.45),
        SOLUSDT: makeTicker('SOLUSDT', -0.93),
      },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('switches symbol when clicking either the tab box or the percentage number inside it', async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={['/trade/BTCUSDT']}>
        <MarketTickerBar />
        <Routes>
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByTestId('current-path')).toHaveTextContent('/trade/BTCUSDT');
    expect(screen.getByTestId('symbol-tab-BTCUSDT')).toHaveAttribute('aria-pressed', 'true');

    // Click the percentage span directly inside ETHUSDT box
    await user.click(screen.getByTestId('symbol-tab-pct-ETHUSDT'));
    expect(screen.getByTestId('current-path')).toHaveTextContent('/trade/ETHUSDT');

    // Click the percentage span directly inside SOLUSDT box
    await user.click(screen.getByTestId('symbol-tab-pct-SOLUSDT'));
    expect(screen.getByTestId('current-path')).toHaveTextContent('/trade/SOLUSDT');
  });
});
