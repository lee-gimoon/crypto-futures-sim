// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnrichedPositionDto, MarketTickerDto } from '@crypto-futures-sim/shared';
import { TpSlModal } from '../components/positions/TpSlModal';
import { ApiError } from '../lib/api-client';
import { useMarketStore } from '../stores/market-store';

function makeTicker(
  symbol: MarketTickerDto['symbol'],
  markPrice: number,
): MarketTickerDto {
  return {
    symbol,
    lastPrice: markPrice,
    markPrice,
    indexPrice: markPrice,
    priceChange24h: 0,
    priceChangePercent24h: 0,
    high24h: markPrice,
    low24h: markPrice,
    volume24h: 1_000,
    quoteVolume24h: 100_000_000,
    fundingRate: 0.0001,
    nextFundingTime: Date.now() + 3_600_000,
    ts: Date.now(),
  };
}

function makePosition(
  overrides: Partial<EnrichedPositionDto> = {},
): EnrichedPositionDto {
  return {
    id: 'pos-1',
    symbol: 'BTCUSDT',
    side: 'LONG',
    marginMode: 'ISOLATED',
    leverage: 10,
    quantity: 0.1,
    entryPrice: 68_000,
    markPrice: 68_500,
    isolatedMargin: 680,
    initialMargin: 680,
    maintenanceMargin: 27.4,
    notional: 6_850,
    unrealizedPnl: 50,
    roePercent: 7.35,
    liquidationPrice: 61_445.8,
    marginRatio: 3.75,
    takeProfitPrice: 72_000,
    stopLossPrice: 65_000,
    openedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

describe('TpSlModal component', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useMarketStore.getState().resetStore();
  });

  afterEach(() => {
    cleanup();
    useMarketStore.getState().resetStore();
  });

  it('renders nothing when position is null', () => {
    const { container } = render(
      <TpSlModal position={null} onSave={vi.fn()} onClose={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('validates invalid LONG TP/SL against markPrice and blocks onSave', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <TpSlModal position={makePosition()} onSave={onSave} onClose={vi.fn()} />,
    );

    const tpInput = screen.getByTestId('tpsl-modal-tp-input');
    expect(tpInput).toHaveValue(72_000);

    await user.clear(tpInput);
    await user.type(tpInput, '67000');
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));

    expect(onSave).not.toHaveBeenCalled();
    expect(
      screen.getByText(/익절가\(TP\)는 기준 가격보다 높아야 합니다/),
    ).toBeInTheDocument();
  });

  it('saves valid TP/SL values and closes modal, or surfaces ApiError on failure', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    const { rerender } = render(
      <TpSlModal position={makePosition()} onSave={onSave} onClose={onClose} />,
    );

    const tpInput = screen.getByTestId('tpsl-modal-tp-input');
    const slInput = screen.getByTestId('tpsl-modal-sl-input');
    await user.clear(tpInput);
    await user.type(tpInput, '75000');
    await user.clear(slInput);
    await user.type(slInput, '66000');
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));

    expect(onSave).toHaveBeenCalledWith('BTCUSDT', 75_000, 66_000);
    expect(onClose).toHaveBeenCalledTimes(1);

    const failingSave = vi
      .fn()
      .mockRejectedValue(new ApiError(400, 'INVALID_TPSL', '서버 TP/SL 오류'));
    rerender(
      <TpSlModal
        position={makePosition({ id: 'pos-2' })}
        onSave={failingSave}
        onClose={onClose}
      />,
    );

    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));
    expect(await screen.findByText('서버 TP/SL 오류')).toBeInTheDocument();
  });

  it('rounds markPrice with roundPrice(symbol, markPrice) before TP/SL validation (#11.3)', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);

    // roundPrice('BTCUSDT', 68_500.04) === 68_500.0 -> SL 68_500.0 is NOT < 68_500.0
    const { rerender } = render(
      <TpSlModal
        position={makePosition({
          markPrice: 68_500.04,
          takeProfitPrice: null,
          stopLossPrice: null,
        })}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId('tpsl-modal-sl-input'), '68500');
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));
    expect(onSave).not.toHaveBeenCalled();
    expect(
      screen.getByText(/손절가\(SL\)는 기준 가격보다 낮아야 합니다/),
    ).toBeInTheDocument();

    // roundPrice('BTCUSDT', 68_500.06) === 68_500.1 -> TP 68_500.1 is NOT > 68_500.1
    useMarketStore.setState({
      tickers: { BTCUSDT: makeTicker('BTCUSDT', 68_500.06) },
    });
    rerender(
      <TpSlModal
        position={makePosition({
          id: 'pos-round-tp',
          markPrice: 68_500.06,
          takeProfitPrice: null,
          stopLossPrice: null,
        })}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );

    await user.type(screen.getByTestId('tpsl-modal-tp-input'), '68500.1');
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));
    expect(onSave).not.toHaveBeenCalled();
    expect(
      screen.getByText(/익절가\(TP\)는 기준 가격보다 높아야 합니다/),
    ).toBeInTheDocument();
  });

  it('subscribes to live markPrice without resetting inputs on position reference ticks (#11.4)', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    useMarketStore.setState({
      tickers: { BTCUSDT: makeTicker('BTCUSDT', 68_500) },
    });

    const { rerender } = render(
      <TpSlModal
        position={makePosition({
          id: 'pos-live',
          markPrice: 68_500,
          takeProfitPrice: 72_000,
          stopLossPrice: 65_000,
        })}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('tpsl-modal-mark-price')).toHaveTextContent('68,500.0');

    const tpInput = screen.getByTestId('tpsl-modal-tp-input');
    await user.clear(tpInput);
    await user.type(tpInput, '74000');
    expect(tpInput).toHaveValue(74_000);

    // Live ticker rises to 75_000 and parent rerenders with a new position reference
    useMarketStore.setState({
      tickers: { BTCUSDT: makeTicker('BTCUSDT', 75_000) },
    });
    rerender(
      <TpSlModal
        position={makePosition({
          id: 'pos-live',
          markPrice: 75_000,
          takeProfitPrice: 72_000,
          stopLossPrice: 65_000,
        })}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('tpsl-modal-mark-price')).toHaveTextContent('75,000.0');
    // User-typed TP input is preserved
    expect(screen.getByTestId('tpsl-modal-tp-input')).toHaveValue(74_000);

    // Submitting 74_000 now fails validation against live markPrice 75_000
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));
    expect(onSave).not.toHaveBeenCalled();
    expect(
      screen.getByText(/익절가\(TP\)는 기준 가격보다 높아야 합니다/),
    ).toBeInTheDocument();

    // Updating TP above live 75_000 succeeds
    await user.clear(tpInput);
    await user.type(tpInput, '76000');
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));
    expect(onSave).toHaveBeenCalledWith('BTCUSDT', 76_000, 65_000);
  });

  it('rejects non-tick-aligned TP and SL inputs client-side before calling onSave (#11.3)', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <TpSlModal
        position={makePosition({
          markPrice: 95_000,
          takeProfitPrice: null,
          stopLossPrice: null,
        })}
        onSave={onSave}
        onClose={vi.fn()}
      />,
    );

    const tpInput = screen.getByTestId('tpsl-modal-tp-input');
    const slInput = screen.getByTestId('tpsl-modal-sl-input');

    // BTCUSDT tickSize is 0.1 -> 96000.05 is off-tick
    await user.type(tpInput, '96000.05');
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(/호가 단위\(0\.1\)에 맞아야 합니다/)).toBeInTheDocument();

    // Clear TP and enter off-tick SL 94000.05
    await user.clear(tpInput);
    await user.type(slInput, '94000.05');
    await user.click(screen.getByTestId('tpsl-modal-confirm-btn'));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(/호가 단위\(0\.1\)에 맞아야 합니다/)).toBeInTheDocument();
  });
});
