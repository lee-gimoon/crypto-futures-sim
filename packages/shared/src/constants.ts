export const SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'] as const;
export type SymbolCode = (typeof SYMBOLS)[number];

export const KLINE_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const;
export type KlineInterval = (typeof KLINE_INTERVALS)[number];

export interface SymbolSpec {
  symbol: SymbolCode;
  baseAsset: string;
  quoteAsset: string;
  displayName: string;
  tickSize: number;
  priceDecimals: number;
  stepSize: number;
  qtyDecimals: number;
  minQty: number;
  minNotional: number;
  maxLeverage: number;
  mmr: number;
  defaultReferencePrice: number;
}

export const SYMBOL_SPECS: Record<SymbolCode, SymbolSpec> = {
  BTCUSDT: {
    symbol: 'BTCUSDT',
    baseAsset: 'BTC',
    quoteAsset: 'USDT',
    displayName: 'Bitcoin',
    tickSize: 0.1,
    priceDecimals: 1,
    stepSize: 0.001,
    qtyDecimals: 3,
    minQty: 0.001,
    minNotional: 5,
    maxLeverage: 100,
    mmr: 0.004,
    defaultReferencePrice: 95000,
  },
  ETHUSDT: {
    symbol: 'ETHUSDT',
    baseAsset: 'ETH',
    quoteAsset: 'USDT',
    displayName: 'Ethereum',
    tickSize: 0.01,
    priceDecimals: 2,
    stepSize: 0.01,
    qtyDecimals: 2,
    minQty: 0.01,
    minNotional: 5,
    maxLeverage: 100,
    mmr: 0.005,
    defaultReferencePrice: 3400,
  },
  SOLUSDT: {
    symbol: 'SOLUSDT',
    baseAsset: 'SOL',
    quoteAsset: 'USDT',
    displayName: 'Solana',
    tickSize: 0.01,
    priceDecimals: 2,
    stepSize: 0.1,
    qtyDecimals: 1,
    minQty: 0.1,
    minNotional: 5,
    maxLeverage: 100,
    mmr: 0.005,
    defaultReferencePrice: 210,
  },
};

export const INITIAL_BALANCE_USDT = 10_000;
export const MAKER_FEE_RATE = 0.0002;
export const TAKER_FEE_RATE = 0.0005;
/**
 * Sanity ceilings for order input. They sit far above anything a real account can
 * afford and keep price * quantity finite: roundUsdt() maps non-finite values to 0,
 * so an overflowing order would otherwise be accepted with zero margin and fee.
 */
export const MAX_ORDER_QUANTITY = 1_000_000_000;
export const MAX_ORDER_PRICE = 1_000_000_000;
export const MIN_LEVERAGE = 1;
export const MAX_LEVERAGE = 100;
export const DEFAULT_LEVERAGE = 10;
export const DEFAULT_MARGIN_MODE = 'ISOLATED' as const;

export const KLINE_INTERVAL_SECONDS: Record<KlineInterval, number> = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

export function isSymbolCode(value: string): value is SymbolCode {
  return (SYMBOLS as readonly string[]).includes(value);
}

export function isKlineInterval(value: string): value is KlineInterval {
  return (KLINE_INTERVALS as readonly string[]).includes(value);
}
