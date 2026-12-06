import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountSummaryDto,
  EnrichedPositionDto,
  FundingPaymentDto,
  MarketTickerDto,
  OrderDto,
  TradeDto,
} from '@crypto-futures-sim/shared';
import { apiClient } from '../lib/api-client';
import { useMarketStore } from '../stores/market-store';
import { useTradingStore } from '../stores/trading-store';

function makeAccount(
  overrides: Partial<AccountSummaryDto> = {},
): AccountSummaryDto {
  return {
    walletBalance: 10_000,
    initialBalance: 10_000,
    availableBalance: 10_000,
    totalEquity: 10_000,
    unrealizedPnl: 0,
    realizedPnl: 0,
    roiPercent: 0,
    isolatedUsed: 0,
    crossInitialMargin: 0,
    orderLockedMargin: 0,
    crossEquity: 10_000,
    totalCrossMM: 0,
    marginRatio: 0,
    resetCount: 0,
    ...overrides,
  };
}

function makePosition(
  overrides: Partial<EnrichedPositionDto> = {},
): EnrichedPositionDto {
  return {
    id: 'pos-btc',
    symbol: 'BTCUSDT',
    side: 'LONG',
    marginMode: 'ISOLATED',
    leverage: 10,
    quantity: 0.1,
    entryPrice: 95_000,
    markPrice: 95_000,
    notional: 9_500,
    initialMargin: 950,
    isolatedMargin: 950,
    maintenanceMargin: 38,
    unrealizedPnl: 0,
    roePercent: 0,
    liquidationPrice: 85_843.4,
    marginRatio: 4,
    takeProfitPrice: null,
    stopLossPrice: null,
    openedAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeOrder(overrides: Partial<OrderDto> = {}): OrderDto {
  return {
    id: 'ord-1',
    symbol: 'BTCUSDT',
    side: 'BUY',
    type: 'LIMIT',
    marginMode: 'ISOLATED',
    leverage: 10,
    price: 94_000,
    triggerPrice: null,
    quantity: 0.1,
    filledQuantity: 0,
    avgFillPrice: null,
    reduceOnly: false,
    lockedMargin: 944.7,
    takeProfitPrice: null,
    stopLossPrice: null,
    status: 'OPEN',
    rejectReason: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    filledAt: null,
    ...overrides,
  };
}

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

function makeTrade(overrides: Partial<TradeDto> = {}): TradeDto {
  return {
    id: 'trd-1',
    orderId: 'ord-1',
    symbol: 'BTCUSDT',
    side: 'BUY',
    positionSide: 'LONG',
    action: 'OPEN',
    price: 95_000,
    quantity: 0.1,
    notional: 9_500,
    fee: 4.75,
    feeRole: 'TAKER',
    realizedPnl: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeFundingPayment(
  overrides: Partial<FundingPaymentDto> = {},
): FundingPaymentDto {
  return {
    id: 'fnd-1',
    symbol: 'BTCUSDT',
    positionSide: 'LONG',
    marginMode: 'ISOLATED',
    quantity: 0.1,
    markPrice: 95_000,
    fundingRate: 0.0001,
    amount: -0.95,
    isolatedMarginDelta: 0,
    fundingTime: '2026-01-01T08:00:00.000Z',
    createdAt: '2026-01-01T08:00:00.000Z',
    ...overrides,
  };
}

describe('trading-store (Node environment)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useTradingStore.getState().resetUserState();
    useTradingStore.setState({ toasts: [] });
  });

  it('runs cleanly without DOM globals (window / document)', () => {
    expect(typeof window).toBe('undefined');
    expect(typeof document).toBe('undefined');
  });

  it('synchronizes account, positions, and openOrders on ACCOUNT_UPDATE', () => {
    const account1 = makeAccount({ walletBalance: 9_800, availableBalance: 7_905.3 });
    const pos1 = makePosition();
    const ord1 = makeOrder();

    useTradingStore.getState().applyAccountUpdate({
      account: account1,
      positions: [pos1],
      openOrders: [ord1],
    });

    const state1 = useTradingStore.getState();
    expect(state1.account).toEqual(account1);
    expect(state1.positions).toEqual([pos1]);
    expect(state1.openOrders).toEqual([ord1]);

    const account2 = makeAccount({ walletBalance: 10_150, availableBalance: 10_150 });
    useTradingStore.getState().applyAccountUpdate({
      account: account2,
      positions: [],
      openOrders: [],
    });

    const state2 = useTradingStore.getState();
    expect(state2.account).toEqual(account2);
    expect(state2.positions).toEqual([]);
    expect(state2.openOrders).toEqual([]);
  });

  describe('TICKERS_UPDATE real-time recalculation', () => {
    it('recalculates ISOLATED LONG uPnL/ROE/totalEquity and preserves realizedPnl/resetCount', () => {
      useTradingStore.setState({
        account: makeAccount({
          walletBalance: 10_000,
          initialBalance: 10_000,
          realizedPnl: 250,
          resetCount: 1,
          isolatedUsed: 950,
          availableBalance: 9_050,
        }),
        positions: [
          makePosition({
            symbol: 'BTCUSDT',
            side: 'LONG',
            marginMode: 'ISOLATED',
            leverage: 10,
            quantity: 0.1,
            entryPrice: 95_000,
            markPrice: 95_000,
            isolatedMargin: 950,
          }),
        ],
        openOrders: [],
      });

      useTradingStore.getState().applyTickersUpdate([makeTicker('BTCUSDT', 96_000)]);

      const { account, positions } = useTradingStore.getState();
      expect(positions[0]?.markPrice).toBe(96_000);
      expect(positions[0]?.unrealizedPnl).toBe(100);
      expect(positions[0]?.roePercent).toBe(10.53);

      expect(account?.unrealizedPnl).toBe(100);
      expect(account?.totalEquity).toBe(10_100);
      expect(account?.roiPercent).toBe(1);
      expect(account?.realizedPnl).toBe(250);
      expect(account?.resetCount).toBe(1);
    });

    it('recalculates CROSS SHORT position with open order locked margin', () => {
      useTradingStore.setState({
        account: makeAccount({
          walletBalance: 10_000,
          crossInitialMargin: 340,
          orderLockedMargin: 500,
          availableBalance: 9_160,
        }),
        positions: [
          makePosition({
            id: 'pos-eth',
            symbol: 'ETHUSDT',
            side: 'SHORT',
            marginMode: 'CROSS',
            leverage: 10,
            quantity: 1,
            entryPrice: 3_400,
            markPrice: 3_400,
            isolatedMargin: 0,
            initialMargin: 340,
          }),
        ],
        openOrders: [makeOrder({ symbol: 'BTCUSDT', lockedMargin: 500 })],
      });

      useTradingStore.getState().applyTickersUpdate([makeTicker('ETHUSDT', 3_300)]);

      const { account, positions } = useTradingStore.getState();
      expect(positions[0]?.unrealizedPnl).toBe(100);
      expect(account?.availableBalance).toBe(9_260);
      expect(account?.totalEquity).toBe(10_100);
    });

    it('preserves existing markPrices for symbols omitted from partial TICKERS_UPDATE', () => {
      useTradingStore.setState({
        account: makeAccount({ walletBalance: 10_000 }),
        positions: [
          makePosition({
            id: 'pos-btc',
            symbol: 'BTCUSDT',
            side: 'LONG',
            quantity: 0.1,
            entryPrice: 95_000,
            markPrice: 96_000,
            isolatedMargin: 950,
          }),
          makePosition({
            id: 'pos-eth',
            symbol: 'ETHUSDT',
            side: 'LONG',
            quantity: 1,
            entryPrice: 3_400,
            markPrice: 3_400,
            isolatedMargin: 340,
          }),
        ],
      });

      useTradingStore.getState().applyTickersUpdate([makeTicker('ETHUSDT', 3_500)]);

      const { positions, account } = useTradingStore.getState();
      const btc = positions.find((p) => p.symbol === 'BTCUSDT');
      const eth = positions.find((p) => p.symbol === 'ETHUSDT');
      expect(btc?.markPrice).toBe(96_000);
      expect(btc?.unrealizedPnl).toBe(100);
      expect(eth?.markPrice).toBe(3_500);
      expect(eth?.unrealizedPnl).toBe(100);
      expect(account?.unrealizedPnl).toBe(200);
    });

    it('is a safe no-op when unauthenticated', () => {
      useTradingStore.getState().applyTickersUpdate([makeTicker('BTCUSDT', 97_000)]);
      expect(useTradingStore.getState().account).toBeNull();
    });
  });

  describe('USER_EVENT toast queue & history sync', () => {
    it('adds toast with mapped severity and syncs orderHistory & trades', async () => {
      const histOrder = makeOrder({ id: 'ord-hist', status: 'FILLED' });
      const trade = makeTrade({ id: 'trd-hist' });

      const listOrdersSpy = vi
        .spyOn(apiClient, 'listOrders')
        .mockResolvedValue({ orders: [histOrder] });
      const listTradesSpy = vi
        .spyOn(apiClient, 'listTrades')
        .mockResolvedValue({ trades: [trade] });
      const listFundingSpy = vi
        .spyOn(apiClient, 'listFundingPayments')
        .mockResolvedValue({ payments: [] });

      await useTradingStore.getState().handleUserEvent({
        type: 'USER_EVENT',
        eventType: 'ORDER_FILLED',
        title: '지정가 체결',
        message: 'BTCUSDT 지정가 주문이 체결되었습니다.',
        symbol: 'BTCUSDT',
        ts: 1_700_000_000_000,
      });

      expect(listOrdersSpy).toHaveBeenCalledWith({ status: 'HISTORY', limit: 50 });
      expect(listTradesSpy).toHaveBeenCalledWith({ limit: 100 });
      expect(listFundingSpy).toHaveBeenCalledWith({ limit: 100 });

      const state = useTradingStore.getState();
      expect(state.toasts).toHaveLength(1);
      expect(state.toasts[0]?.severity).toBe('info');
      expect(state.orderHistory).toEqual([histOrder]);
      expect(state.trades).toEqual([trade]);
    });

    it('maps TPSL_TRIGGERED / LIQUIDATION severity, caps at 5 toasts, and survives API failure', async () => {
      vi.spyOn(apiClient, 'listOrders').mockRejectedValue(new Error('network down'));
      vi.spyOn(apiClient, 'listTrades').mockResolvedValue({ trades: [] });
      vi.spyOn(apiClient, 'listFundingPayments').mockResolvedValue({ payments: [] });

      await useTradingStore.getState().handleUserEvent({
        type: 'USER_EVENT',
        eventType: 'TPSL_TRIGGERED',
        title: '익절 체결',
        message: 'TP triggered',
        symbol: 'BTCUSDT',
        pnl: 120,
        ts: 1,
      });
      await useTradingStore.getState().handleUserEvent({
        type: 'USER_EVENT',
        eventType: 'LIQUIDATION',
        title: '강제 청산',
        message: 'Liquidated',
        symbol: 'ETHUSDT',
        pnl: -500,
        ts: 2,
      });

      let state = useTradingStore.getState();
      expect(state.toasts[0]?.severity).toBe('success');
      expect(state.toasts[1]?.severity).toBe('error');

      for (let i = 3; i <= 7; i += 1) {
        await useTradingStore.getState().handleUserEvent({
          type: 'USER_EVENT',
          eventType: 'ORDER_FILLED',
          title: `Event ${i}`,
          message: 'msg',
          symbol: 'SOLUSDT',
          ts: i,
        });
      }

      state = useTradingStore.getState();
      expect(state.toasts).toHaveLength(5);
      expect(state.toasts[0]?.title).toBe('Event 3');

      const firstId = state.toasts[0]!.id;
      useTradingStore.getState().dismissToast(firstId);
      expect(useTradingStore.getState().toasts).toHaveLength(4);
    });

    it('maps FUNDING_SETTLED severity & pnlLabel and syncs fundingPayments', async () => {
      const payment = makeFundingPayment({ amount: 1.5 });
      vi.spyOn(apiClient, 'listOrders').mockResolvedValue({ orders: [] });
      vi.spyOn(apiClient, 'listTrades').mockResolvedValue({ trades: [] });
      vi.spyOn(apiClient, 'listFundingPayments').mockResolvedValue({
        payments: [payment],
      });

      await useTradingStore.getState().handleUserEvent({
        type: 'USER_EVENT',
        eventType: 'FUNDING_SETTLED',
        title: '펀딩비 수취 완료',
        message: 'BTCUSDT SHORT +1.5000 USDT',
        symbol: 'BTCUSDT',
        pnl: 1.5,
        ts: 10,
      });
      await useTradingStore.getState().handleUserEvent({
        type: 'USER_EVENT',
        eventType: 'FUNDING_SETTLED',
        title: '펀딩비 정산 완료',
        message: 'BTCUSDT LONG -0.9500 USDT',
        symbol: 'BTCUSDT',
        pnl: -0.95,
        ts: 11,
      });

      const state = useTradingStore.getState();
      expect(state.toasts[0]?.severity).toBe('success');
      expect(state.toasts[0]?.pnlLabel).toBe('펀딩비 (Funding)');
      expect(state.toasts[1]?.severity).toBe('info');
      expect(state.toasts[1]?.pnlLabel).toBe('펀딩비 (Funding)');
      expect(state.fundingPayments).toEqual([payment]);

      await useTradingStore.getState().fetchFundingPayments('BTCUSDT');
      expect(useTradingStore.getState().fundingPayments).toEqual([payment]);
    });
  });

  describe('REST mutation synchronization', () => {
    it('keeps existing position when resting LIMIT order returns position: null', async () => {
      const existingPos = makePosition({ symbol: 'BTCUSDT' });
      const limitOrder = makeOrder({ id: 'ord-lim', status: 'OPEN' });
      const nextAccount = makeAccount({ availableBalance: 8_000, orderLockedMargin: 944.7 });

      useTradingStore.setState({
        account: makeAccount(),
        positions: [existingPos],
      });

      vi.spyOn(apiClient, 'createOrder').mockResolvedValue({
        order: limitOrder,
        position: null,
        trade: null,
        account: nextAccount,
      });

      await useTradingStore.getState().placeOrder({
        symbol: 'BTCUSDT',
        side: 'BUY',
        type: 'LIMIT',
        marginMode: 'ISOLATED',
        leverage: 10,
        quantity: 0.1,
        price: 94_000,
      });

      const state = useTradingStore.getState();
      expect(state.positions).toEqual([existingPos]);
      expect(state.openOrders).toEqual([limitOrder]);
      expect(state.account).toEqual(nextAccount);
    });

    it('moves canceled order to orderHistory and resets account cleanly', async () => {
      const openOrd = makeOrder({ id: 'ord-open', status: 'OPEN' });
      const canceledOrd = makeOrder({ id: 'ord-open', status: 'CANCELED' });
      const afterCancelAccount = makeAccount({ availableBalance: 10_000 });

      useTradingStore.setState({
        account: makeAccount({ availableBalance: 9_055.3, orderLockedMargin: 944.7 }),
        openOrders: [openOrd],
      });

      vi.spyOn(apiClient, 'cancelOrder').mockResolvedValue({
        order: canceledOrd,
        account: afterCancelAccount,
      });

      await useTradingStore.getState().cancelOrder('ord-open');

      expect(useTradingStore.getState().openOrders).toEqual([]);
      expect(useTradingStore.getState().orderHistory).toEqual([canceledOrd]);
      expect(useTradingStore.getState().account).toEqual(afterCancelAccount);

      const resetAcc = makeAccount({ resetCount: 1 });
      vi.spyOn(apiClient, 'resetAccount').mockResolvedValue({
        account: resetAcc,
        resetCount: 1,
      });

      await useTradingStore.getState().resetAccount();
      expect(useTradingStore.getState().positions).toEqual([]);
      expect(useTradingStore.getState().openOrders).toEqual([]);
      expect(useTradingStore.getState().orderHistory).toEqual([]);
      expect(useTradingStore.getState().trades).toEqual([]);
      expect(useTradingStore.getState().account).toEqual(resetAcc);
    });

    it('synchronizes account, position, and openOrders on updatePreference and adjustPositionMargin', async () => {
      const basePos = makePosition({ leverage: 10, isolatedMargin: 950 });
      const raisedPos = makePosition({ leverage: 20, isolatedMargin: 950 });
      const adjustedPos = makePosition({ leverage: 20, isolatedMargin: 1_450 });
      const limOrder = makeOrder({ id: 'ord-recalc', leverage: 20, lockedMargin: 515 });
      const accAfterPref = makeAccount({ availableBalance: 8_535 });
      const accAfterMargin = makeAccount({ availableBalance: 8_035, isolatedUsed: 1_450 });

      useTradingStore.setState({
        account: makeAccount({ availableBalance: 8_050 }),
        positions: [basePos],
        openOrders: [makeOrder({ id: 'ord-recalc', leverage: 10, lockedMargin: 985 })],
      });

      vi.spyOn(apiClient, 'updatePreference').mockResolvedValue({
        preference: { symbol: 'BTCUSDT', leverage: 20, marginMode: 'ISOLATED' },
        account: accAfterPref,
        position: raisedPos,
        openOrders: [limOrder],
      });

      await useTradingStore.getState().updatePreference({
        symbol: 'BTCUSDT',
        leverage: 20,
      });
      expect(useTradingStore.getState().preferences.BTCUSDT.leverage).toBe(20);
      expect(useTradingStore.getState().positions[0]?.leverage).toBe(20);
      expect(useTradingStore.getState().openOrders[0]?.lockedMargin).toBe(515);
      expect(useTradingStore.getState().account).toEqual(accAfterPref);

      vi.spyOn(apiClient, 'adjustPositionMargin').mockResolvedValue({
        position: adjustedPos,
        account: accAfterMargin,
      });

      await useTradingStore.getState().adjustPositionMargin('BTCUSDT', {
        action: 'ADD',
        amount: 500,
      });
      expect(useTradingStore.getState().positions[0]?.isolatedMargin).toBe(1_450);
      expect(useTradingStore.getState().account).toEqual(accAfterMargin);
    });
  });

  describe('market-store selectedOrderPrice isolation', () => {
    it('scopes selectedOrderPrice by activeSymbol and clears it on setSymbol', async () => {
      useMarketStore.getState().resetStore();
      vi.spyOn(apiClient, 'getKlines').mockResolvedValue({
        symbol: 'ETHUSDT',
        interval: '15m',
        candles: [],
      });
      vi.spyOn(apiClient, 'getOrderBook').mockResolvedValue({
        symbol: 'ETHUSDT',
        bids: [],
        asks: [],
        ts: Date.now(),
      });
      vi.spyOn(apiClient, 'getMarketTrades').mockResolvedValue({
        symbol: 'ETHUSDT',
        trades: [],
      });

      useMarketStore.getState().selectOrderBookPrice(95_123.4);
      const selected = useMarketStore.getState().selectedOrderPrice;
      expect(selected).not.toBeNull();
      expect(selected?.symbol).toBe('BTCUSDT');
      expect(selected?.price).toBe(95_123.4);

      await useMarketStore.getState().setSymbol('ETHUSDT');
      const afterSwitch = useMarketStore.getState();
      expect(afterSwitch.activeSymbol).toBe('ETHUSDT');
      expect(afterSwitch.selectedOrderPrice).toBeNull();
    });

    it('defaults activeInterval to 15m (initial and after resetStore) and updates candles on setInterval(1m/1h)', async () => {
      expect(useMarketStore.getState().activeInterval).toBe('15m');

      const candles1m = [
        { time: 1_700_000_040, open: 95_000, high: 95_100, low: 94_950, close: 95_050, volume: 12 },
        { time: 1_700_000_100, open: 95_050, high: 95_120, low: 95_010, close: 95_100, volume: 18 },
      ];
      const candles1h = [
        { time: 1_700_000_400, open: 94_800, high: 95_300, low: 94_700, close: 95_100, volume: 240 },
      ];

      const getKlinesSpy = vi
        .spyOn(apiClient, 'getKlines')
        .mockImplementation(async ({ symbol, interval }) => ({
          symbol,
          interval: interval ?? '15m',
          candles: interval === '1m' ? candles1m : candles1h,
        }));

      useMarketStore.getState().resetStore();
      expect(useMarketStore.getState().activeSymbol).toBe('BTCUSDT');
      expect(useMarketStore.getState().activeInterval).toBe('15m');

      await useMarketStore.getState().setInterval('1m');
      expect(getKlinesSpy).toHaveBeenCalledWith({
        symbol: 'BTCUSDT',
        interval: '1m',
        limit: 300,
      });
      expect(useMarketStore.getState().activeInterval).toBe('1m');
      expect(useMarketStore.getState().candles).toEqual(candles1m);
      expect(useMarketStore.getState().isLoadingMarket).toBe(false);

      await useMarketStore.getState().setInterval('1h');
      expect(getKlinesSpy).toHaveBeenCalledWith({
        symbol: 'BTCUSDT',
        interval: '1h',
        limit: 300,
      });
      expect(useMarketStore.getState().activeInterval).toBe('1h');
      expect(useMarketStore.getState().candles).toEqual(candles1h);
      expect(useMarketStore.getState().isLoadingMarket).toBe(false);

      useMarketStore.getState().resetStore();
      expect(useMarketStore.getState().activeInterval).toBe('15m');
      expect(useMarketStore.getState().candles).toEqual([]);
    });
  });

  describe('post-reset order and trade history synchronization (#11.5)', () => {
    it('does not retain pre-reset orderHistory or trades after resetAccount and subsequent server refetches', async () => {
      const preResetOrder = makeOrder({
        id: 'ord-pre-reset',
        status: 'FILLED',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      const preResetTrade = makeTrade({
        id: 'trd-pre-reset',
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      const postResetOrder = makeOrder({
        id: 'ord-post-reset',
        status: 'FILLED',
        createdAt: '2026-01-02T00:00:00.000Z',
      });
      const postResetTrade = makeTrade({
        id: 'trd-post-reset',
        createdAt: '2026-01-02T00:00:00.000Z',
      });

      useTradingStore.setState({
        account: makeAccount({ resetCount: 0 }),
        orderHistory: [preResetOrder],
        trades: [preResetTrade],
      });

      const resetAcc = makeAccount({ resetCount: 1 });
      vi.spyOn(apiClient, 'resetAccount').mockResolvedValue({
        account: resetAcc,
        resetCount: 1,
      });

      await useTradingStore.getState().resetAccount();
      expect(useTradingStore.getState().orderHistory).toEqual([]);
      expect(useTradingStore.getState().trades).toEqual([]);

      // Subsequent fetchTradingData with server-filtered empty lists stays empty
      vi.spyOn(apiClient, 'getAccountSummary').mockResolvedValue({ account: resetAcc });
      vi.spyOn(apiClient, 'getPreferences').mockResolvedValue({ preferences: [] });
      vi.spyOn(apiClient, 'listPositions').mockResolvedValue({ positions: [] });
      vi.spyOn(apiClient, 'listOrders').mockResolvedValue({ orders: [] });
      vi.spyOn(apiClient, 'listTrades').mockResolvedValue({ trades: [] });
      vi.spyOn(apiClient, 'listFundingPayments').mockResolvedValue({ payments: [] });

      await useTradingStore.getState().fetchTradingData();
      expect(useTradingStore.getState().orderHistory).toEqual([]);
      expect(useTradingStore.getState().trades).toEqual([]);
      expect(useTradingStore.getState().fundingPayments).toEqual([]);

      // Subsequent post-reset fetches and USER_EVENT replace lists strictly from server payloads
      vi.spyOn(apiClient, 'listOrders').mockResolvedValue({ orders: [postResetOrder] });
      vi.spyOn(apiClient, 'listTrades').mockResolvedValue({ trades: [postResetTrade] });

      await useTradingStore.getState().fetchOrderHistory();
      await useTradingStore.getState().fetchTrades();
      expect(useTradingStore.getState().orderHistory).toEqual([postResetOrder]);
      expect(useTradingStore.getState().trades).toEqual([postResetTrade]);

      await useTradingStore.getState().handleUserEvent({
        type: 'USER_EVENT',
        eventType: 'ORDER_FILLED',
        title: '체결',
        message: 'Post-reset fill',
        symbol: 'BTCUSDT',
        ts: 1_700_000_000_000,
      });
      expect(useTradingStore.getState().orderHistory).toEqual([postResetOrder]);
      expect(useTradingStore.getState().trades).toEqual([postResetTrade]);
    });
  });
});
