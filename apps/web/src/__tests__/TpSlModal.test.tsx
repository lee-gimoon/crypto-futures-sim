// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnrichedPositionDto } from '@crypto-futures-sim/shared';
import { TpSlModal } from '../components/positions/TpSlModal';
import { ApiError } from '../lib/api-client';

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
  afterEach(() => {
    cleanup();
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
});
