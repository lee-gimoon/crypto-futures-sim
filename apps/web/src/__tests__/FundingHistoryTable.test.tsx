// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FundingPaymentDto } from '@crypto-futures-sim/shared';
import { FundingHistoryTable } from '../components/positions/FundingHistoryTable';
import { useTradingStore } from '../stores/trading-store';

function makePayment(
  overrides: Partial<FundingPaymentDto> = {},
): FundingPaymentDto {
  return {
    id: 'fnd-1',
    symbol: 'BTCUSDT',
    positionSide: 'LONG',
    marginMode: 'ISOLATED',
    quantity: 0.1,
    markPrice: 95_000,
    fundingRate: 0.001,
    amount: -9.5,
    isolatedMarginDelta: 0,
    fundingTime: '2026-01-01T08:00:00.000Z',
    createdAt: '2026-01-01T08:00:00.000Z',
    ...overrides,
  };
}

describe('FundingHistoryTable component', () => {
  beforeEach(() => {
    useTradingStore.getState().resetUserState();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders empty state when no funding payments exist', () => {
    render(<FundingHistoryTable />);
    expect(screen.getByTestId('funding-history-empty')).toHaveTextContent(
      '펀딩비 정산 내역이 없습니다.',
    );
  });

  it('renders funding payment rows from props including isolated shortfall note', () => {
    const payments: FundingPaymentDto[] = [
      makePayment({
        id: 'fnd-pay',
        symbol: 'BTCUSDT',
        positionSide: 'LONG',
        marginMode: 'ISOLATED',
        amount: -9.5,
        isolatedMarginDelta: -4.25,
      }),
      makePayment({
        id: 'fnd-recv',
        symbol: 'ETHUSDT',
        positionSide: 'SHORT',
        marginMode: 'CROSS',
        quantity: 2,
        markPrice: 3_400,
        fundingRate: 0.0005,
        amount: 3.4,
        isolatedMarginDelta: 0,
      }),
    ];

    render(<FundingHistoryTable payments={payments} />);
    const rows = screen.getAllByTestId('funding-history-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('BTCUSDT');
    expect(rows[0]).toHaveTextContent('LONG');
    expect(rows[0]).toHaveTextContent('-9.5000 USDT');
    expect(rows[0]).toHaveTextContent('격리 증거금 -4.2500 USDT');

    expect(rows[1]).toHaveTextContent('ETHUSDT');
    expect(rows[1]).toHaveTextContent('SHORT');
    expect(rows[1]).toHaveTextContent('교차');
    expect(rows[1]).toHaveTextContent('+3.4000 USDT');
  });

  it('falls back to tradingStore fundingPayments when payments prop is omitted', () => {
    useTradingStore.setState({
      fundingPayments: [makePayment({ id: 'fnd-store', symbol: 'SOLUSDT', amount: 1.25 })],
    });
    render(<FundingHistoryTable />);
    expect(screen.getByTestId('funding-history-table')).toHaveTextContent('SOLUSDT');
    expect(screen.getByTestId('funding-history-table')).toHaveTextContent('+1.2500 USDT');
  });
});
