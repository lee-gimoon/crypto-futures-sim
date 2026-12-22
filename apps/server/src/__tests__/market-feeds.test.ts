import http from 'node:http';
import type { Socket } from 'node:net';
import type { PrismaClient } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';
import {
  KLINE_INTERVALS,
  SYMBOL_SPECS,
  isIsolatedLiquidated,
  type CandleDto,
  type MarketTickerDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import { LiquidationMonitor } from '../engine/liquidation-monitor.js';
import { UserLock } from '../engine/user-lock.js';
import { BinanceFeed } from '../market/binance-feed.js';
import { MarketHub } from '../market/market-hub.js';
import { MockMarketFeed } from '../market/mock-feed.js';
import type {
  FeedStatusChangeEvent,
  IMarketFeed,
  MarketTickEvent,
} from '../market/types.js';

interface BinanceFeedTestHandle {
  handleWsMessage(raw: string): void;
  bootstrapRest(): Promise<void>;
  buildMarketStreamUrl?: () => string;
  buildPublicStreamUrl?: () => string;
  ws?: WebSocket | null;
  depthWs?: WebSocket | null;
  reconnectTimer?: ReturnType<typeof setTimeout> | null;
}

interface MarketHubTestHandle {
  wireFeedEvents(feed: IMarketFeed): void;
  binanceFeed: BinanceFeed | null;
}

function asFeedTestHandle(feed: BinanceFeed): BinanceFeedTestHandle {
  return feed as unknown as BinanceFeedTestHandle;
}

function asHubTestHandle(hub: MarketHub): MarketHubTestHandle {
  return hub as unknown as MarketHubTestHandle;
}

describe('Market feeds validation and hardening', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects null, empty, whitespace, zero, negative, boolean, array, and non-numeric WS payloads', () => {
    const feed = new BinanceFeed();
    const handle = asFeedTestHandle(feed);

    const ticks: MarketTickEvent[] = [];
    feed.on('tick', (t) => ticks.push(t));

    // Seed a valid depth book first so we can verify malformed depth does not clobber it
    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@depth20@100ms',
        data: {
          e: 'depthUpdate',
          s: 'BTCUSDT',
          E: 1700000000000,
          b: [['94990', '1.5']],
          a: [['95010', '2.0']],
        },
      }),
    );
    expect(feed.getOrderBook('BTCUSDT').bids).toEqual([[94990, 1.5]]);

    const invalidInputs: unknown[] = [
      null,
      '',
      '   ',
      '0',
      0,
      '-50',
      -1,
      false,
      true,
      [],
      [95000],
      'abc',
    ];

    for (const bad of invalidInputs) {
      handle.handleWsMessage(
        JSON.stringify({
          stream: 'btcusdt@markPrice@1s',
          data: {
            e: 'markPriceUpdate',
            s: 'BTCUSDT',
            p: bad,
            P: bad,
            r: bad,
            T: bad,
            E: bad,
          },
        }),
      );
      expect(feed.getTicker('BTCUSDT').markPrice).toBe(95000);
      expect(feed.getTicker('BTCUSDT').indexPrice).toBe(95000);

      handle.handleWsMessage(
        JSON.stringify({
          stream: 'btcusdt@miniTicker',
          data: {
            e: '24hrMiniTicker',
            s: 'BTCUSDT',
            c: bad,
            o: bad,
            h: bad,
            l: bad,
            v: bad,
            q: bad,
            E: bad,
          },
        }),
      );
      expect(feed.getTicker('BTCUSDT').lastPrice).toBe(95000);
      expect(feed.getTicker('BTCUSDT').high24h).toBe(95000);
      expect(feed.getTicker('BTCUSDT').low24h).toBe(95000);

      handle.handleWsMessage(
        JSON.stringify({
          stream: 'btcusdt@aggTrade',
          data: {
            e: 'aggTrade',
            s: 'BTCUSDT',
            p: bad,
            q: '1.0',
            T: 1700000000000,
            m: false,
          },
        }),
      );
      handle.handleWsMessage(
        JSON.stringify({
          stream: 'btcusdt@aggTrade',
          data: {
            e: 'aggTrade',
            s: 'BTCUSDT',
            p: '95100',
            q: bad,
            T: 1700000000000,
            m: false,
          },
        }),
      );
      expect(feed.getRecentTrades('BTCUSDT')).toHaveLength(0);

      handle.handleWsMessage(
        JSON.stringify({
          stream: 'btcusdt@kline_1m',
          data: {
            e: 'kline',
            s: 'BTCUSDT',
            k: {
              i: '1m',
              t: bad,
              o: '95000',
              h: '95100',
              l: '94900',
              c: '95050',
              v: '10',
            },
          },
        }),
      );
      handle.handleWsMessage(
        JSON.stringify({
          stream: 'btcusdt@kline_1m',
          data: {
            e: 'kline',
            s: 'BTCUSDT',
            k: {
              i: '1m',
              t: 1700000000000,
              o: bad,
              h: bad,
              l: bad,
              c: bad,
              v: '10',
            },
          },
        }),
      );
      expect(feed.getKlines('BTCUSDT', '1m')).toHaveLength(0);
    }

    // Negative volume in kline must be rejected
    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@kline_1m',
        data: {
          e: 'kline',
          s: 'BTCUSDT',
          k: {
            i: '1m',
            t: 1700000000000,
            o: '95000',
            h: '95100',
            l: '94900',
            c: '95050',
            v: '-1',
          },
        },
      }),
    );
    // OpenTimeMs < 1000 yields time === 0 -> rejected
    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@kline_1m',
        data: {
          e: 'kline',
          s: 'BTCUSDT',
          k: {
            i: '1m',
            t: 500,
            o: '95000',
            h: '95100',
            l: '94900',
            c: '95050',
            v: '1',
          },
        },
      }),
    );
    expect(feed.getKlines('BTCUSDT', '1m')).toHaveLength(0);

    // Zero tick emissions from invalid markPriceUpdate messages
    expect(ticks).toHaveLength(0);

    // Malformed depthUpdate must not clobber valid cached orderbook
    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@depth20@100ms',
        data: {
          e: 'depthUpdate',
          s: 'BTCUSDT',
          E: 1700000001000,
          b: [
            ['0', '1'],
            [null, '2'],
          ],
          a: [['', '1']],
        },
      }),
    );
    expect(feed.getOrderBook('BTCUSDT').bids).toEqual([[94990, 1.5]]);
    expect(feed.getOrderBook('BTCUSDT').asks).toEqual([[95010, 2.0]]);

    // Valid p with invalid secondary fields preserves cached secondary fields & positive ts
    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@markPrice@1s',
        data: {
          e: 'markPriceUpdate',
          s: 'BTCUSDT',
          p: '95100',
          P: '',
          T: '0',
          E: null,
        },
      }),
    );
    const updated = feed.getTicker('BTCUSDT');
    expect(updated.markPrice).toBe(95100);
    expect(updated.indexPrice).toBe(95000);
    expect(updated.nextFundingTime).toBeGreaterThan(0);
    expect(updated.ts).toBeGreaterThan(0);

    // Valid close with invalid open must not fabricate bogus priceChange24h === close
    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@miniTicker',
        data: {
          e: '24hrMiniTicker',
          s: 'BTCUSDT',
          c: '95500',
          o: '',
          E: '',
        },
      }),
    );
    expect(feed.getTicker('BTCUSDT').lastPrice).toBe(95500);
    expect(feed.getTicker('BTCUSDT').priceChange24h).toBe(0);
    expect(feed.getTicker('BTCUSDT').ts).toBeGreaterThan(0);
  });

  it('preserves legitimate zero and negative values for fundingRate, 24h changes, and volumes', () => {
    const feed = new BinanceFeed();
    const handle = asFeedTestHandle(feed);

    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@markPrice@1s',
        data: {
          e: 'markPriceUpdate',
          s: 'BTCUSDT',
          p: '95000',
          P: '95000',
          r: '0',
          T: 1700003600000,
          E: 1700000000000,
        },
      }),
    );
    expect(feed.getTicker('BTCUSDT').fundingRate).toBe(0);

    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@markPrice@1s',
        data: {
          e: 'markPriceUpdate',
          s: 'BTCUSDT',
          p: '95000',
          P: '95000',
          r: '-0.00025',
          T: 1700003600000,
          E: 1700000000000,
        },
      }),
    );
    expect(feed.getTicker('BTCUSDT').fundingRate).toBe(-0.00025);

    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@ticker',
        data: {
          e: '24hrTicker',
          s: 'BTCUSDT',
          c: '94000',
          o: '95000',
          p: '-1000',
          P: '-1.05',
          h: '95500',
          l: '93500',
          v: '0',
          q: '0',
          E: 1700000000000,
        },
      }),
    );
    const negTicker = feed.getTicker('BTCUSDT');
    expect(negTicker.priceChange24h).toBe(-1000);
    expect(negTicker.priceChangePercent24h).toBe(-1.05);
    expect(negTicker.volume24h).toBe(0);
    expect(negTicker.quoteVolume24h).toBe(0);

    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@ticker',
        data: {
          e: '24hrTicker',
          s: 'BTCUSDT',
          c: '95000',
          o: '95000',
          p: '0',
          P: '0',
          E: 1700000000000,
        },
      }),
    );
    expect(feed.getTicker('BTCUSDT').priceChange24h).toBe(0);
    expect(feed.getTicker('BTCUSDT').priceChangePercent24h).toBe(0);

    handle.handleWsMessage(
      JSON.stringify({
        stream: 'btcusdt@kline_1m',
        data: {
          e: 'kline',
          s: 'BTCUSDT',
          k: {
            i: '1m',
            t: 1700000000000,
            o: '95000',
            h: '95100',
            l: '94900',
            c: '95050',
            v: '0',
          },
        },
      }),
    );
    const candles: CandleDto[] = feed.getKlines('BTCUSDT', '1m');
    expect(candles).toHaveLength(1);
    expect(candles[0]).toEqual({
      time: 1700000000,
      open: 95000,
      high: 95100,
      low: 94900,
      close: 95050,
      volume: 0,
    });
  });

  it('validates REST bootstrapRest and preserves cached klines when fetchKlines returns malformed rows', async () => {
    let klinesReturnMalformed = false;

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      let payload: unknown = [];

      if (url.includes('/fapi/v1/ticker/24hr')) {
        payload = [
          {
            symbol: 'BTCUSDT',
            lastPrice: '',
            priceChange: null,
            priceChangePercent: false,
            highPrice: '0',
            lowPrice: '-10',
            volume: '0',
            quoteVolume: '-5',
            closeTime: '',
          },
          {
            symbol: 'ETHUSDT',
            lastPrice: '3450',
            priceChange: '-50',
            priceChangePercent: '-1.43',
            highPrice: '3550',
            lowPrice: '3350',
            volume: '1234.5',
            quoteVolume: '4250000',
            closeTime: 1700000000000,
          },
        ];
      } else if (url.includes('/fapi/v1/premiumIndex')) {
        payload = [
          {
            symbol: 'BTCUSDT',
            markPrice: null,
            indexPrice: '0',
            lastFundingRate: '0',
            nextFundingTime: '',
            time: null,
          },
          {
            symbol: 'ETHUSDT',
            markPrice: '3455',
            indexPrice: '3452',
            lastFundingRate: '-0.00015',
            nextFundingTime: 1700003600000,
            time: 1700000000000,
          },
        ];
      } else if (url.includes('/fapi/v1/depth')) {
        payload = {
          E: '',
          T: 1700000000000,
          bids: [
            ['95000', '1'],
            ['0', '2'],
            [null, '3'],
          ],
          asks: [
            ['95010', '2'],
            ['', '4'],
          ],
        };
      } else if (url.includes('/fapi/v1/trades')) {
        payload = [
          { id: 1, price: '95005', qty: '0.5', isBuyerMaker: false, time: 1700000000000 },
          { id: 2, price: '', qty: '0.5', isBuyerMaker: false, time: 1700000000001 },
          { id: 3, price: '95006', qty: '0', isBuyerMaker: true, time: 1700000000002 },
        ];
      } else if (url.includes('/fapi/v1/klines')) {
        if (klinesReturnMalformed) {
          payload = [
            [null, '95000', '95100', '94900', '95050', '10'],
            [1700000060000, '', '95100', '94900', '95050', '10'],
            [1700000120000, '95000', '95100', '94900', '0', '10'],
            [1700000180000, '95000', '95100', '94900', '95050', '-5'],
          ];
        } else {
          payload = [
            [1700000000000, '95000', '95100', '94900', '95050', '0'],
            [1700000060000, '', '95100', '94900', '95050', '10'],
          ];
        }
      }

      return {
        ok: true,
        status: 200,
        json: async () => payload,
      };
    });

    vi.stubGlobal('fetch', fetchMock);

    const feed = new BinanceFeed();
    await asFeedTestHandle(feed).bootstrapRest();

    const btc = feed.getTicker('BTCUSDT');
    expect(btc.lastPrice).toBe(95000);
    expect(btc.markPrice).toBe(95000);
    expect(btc.indexPrice).toBe(95000);
    expect(btc.high24h).toBe(95000);
    expect(btc.low24h).toBe(95000);
    expect(btc.volume24h).toBe(0);
    expect(btc.quoteVolume24h).toBe(0);
    expect(btc.fundingRate).toBe(0);
    expect(btc.ts).toBeGreaterThan(0);

    const eth = feed.getTicker('ETHUSDT');
    expect(eth.lastPrice).toBe(3450);
    expect(eth.markPrice).toBe(3455);
    expect(eth.fundingRate).toBe(-0.00015);

    expect(feed.getOrderBook('BTCUSDT').bids).toEqual([[95000, 1]]);
    expect(feed.getOrderBook('BTCUSDT').asks).toEqual([[95010, 2]]);
    expect(feed.getOrderBook('BTCUSDT').ts).toBe(1700000000000);

    expect(feed.getRecentTrades('BTCUSDT')).toHaveLength(1);
    expect(feed.getRecentTrades('BTCUSDT')[0]?.price).toBe(95005);

    expect(feed.getKlines('BTCUSDT', '1m')).toHaveLength(1);
    expect(feed.getKlines('BTCUSDT', '1m')[0]?.volume).toBe(0);

    // Now simulate fetchKlines receiving only malformed rows: must return cached valid klines
    klinesReturnMalformed = true;
    const fetched = await feed.fetchKlines('BTCUSDT', '1m', 50);
    expect(fetched).toHaveLength(1);
    expect(fetched[0]?.close).toBe(95050);
  });

  it('prevents false LONG liquidation when markPriceUpdate carries p=null, p="", or p="0"', () => {
    const hub = new MarketHub({ mode: 'live' });
    const hubHandle = asHubTestHandle(hub);
    const binanceFeed = hubHandle.binanceFeed!;
    hubHandle.wireFeedEvents(binanceFeed);

    const feedHandle = asFeedTestHandle(binanceFeed);
    const forwardedTicks: MarketTickEvent[] = [];
    hub.on('tick', (tick) => forwardedTicks.push(tick));

    const openLong = {
      symbol: 'BTCUSDT' as SymbolCode,
      side: 'LONG' as const,
      entryPrice: 95000,
      quantity: 0.1,
      isolatedMargin: 950,
    };

    for (const badPrice of [null, '', '0'] as const) {
      feedHandle.handleWsMessage(
        JSON.stringify({
          stream: 'btcusdt@markPrice@1s',
          data: {
            e: 'markPriceUpdate',
            s: 'BTCUSDT',
            p: badPrice,
            P: badPrice,
            E: 1700000000000,
          },
        }),
      );
    }

    expect(forwardedTicks).toHaveLength(0);
    const currentMark = hub.getMarkPrice('BTCUSDT');
    expect(currentMark).toBe(95000);
    expect(
      isIsolatedLiquidated(
        openLong.symbol,
        openLong.side,
        openLong.entryPrice,
        currentMark,
        openLong.quantity,
        openLong.isolatedMargin,
      ),
    ).toBe(false);

    // MarketHub wireFeedEvents also blocks direct bogus tick emissions with markPrice <= 0
    binanceFeed.emit('tick', {
      symbol: 'BTCUSDT',
      markPrice: 0,
      lastPrice: 95000,
      indexPrice: 95000,
      ts: Date.now(),
    });
    expect(forwardedTicks).toHaveLength(0);
  });

  it('hardens MockMarketFeed initialPrices, seedPrices, and setPrice against invalid/sub-tick prices', () => {
    const mock = new MockMarketFeed({
      autoTick: false,
      initialPrices: {
        BTCUSDT: 0,
        ETHUSDT: -5,
        SOLUSDT: Number.NaN,
      },
    });
    expect(mock.getTicker('BTCUSDT').markPrice).toBe(
      SYMBOL_SPECS.BTCUSDT.defaultReferencePrice,
    );
    expect(mock.getTicker('ETHUSDT').markPrice).toBe(
      SYMBOL_SPECS.ETHUSDT.defaultReferencePrice,
    );
    expect(mock.getTicker('SOLUSDT').markPrice).toBe(
      SYMBOL_SPECS.SOLUSDT.defaultReferencePrice,
    );

    const subTickMock = new MockMarketFeed({
      autoTick: false,
      initialPrices: { BTCUSDT: 0.01 },
    });
    expect(subTickMock.getTicker('BTCUSDT').markPrice).toBeGreaterThanOrEqual(
      SYMBOL_SPECS.BTCUSDT.tickSize,
    );

    mock.seedPrices({ BTCUSDT: 0, ETHUSDT: -10, SOLUSDT: 220 });
    expect(mock.getTicker('BTCUSDT').markPrice).toBe(
      SYMBOL_SPECS.BTCUSDT.defaultReferencePrice,
    );
    expect(mock.getTicker('ETHUSDT').markPrice).toBe(
      SYMBOL_SPECS.ETHUSDT.defaultReferencePrice,
    );
    expect(mock.getTicker('SOLUSDT').markPrice).toBe(220);

    expect(() => mock.setPrice('BTCUSDT', 0)).toThrow(/Invalid price/);
    expect(() => mock.setPrice('BTCUSDT', -1)).toThrow(/Invalid price/);
    expect(() => mock.setPrice('BTCUSDT', Number.NaN)).toThrow(/Invalid price/);
  });

  it('routes Binance Futures market streams (/market/stream) separately from depth streams (/public/stream)', () => {
    const feed = new BinanceFeed();
    const handle = asFeedTestHandle(feed);

    expect(typeof handle.buildMarketStreamUrl).toBe('function');
    expect(typeof handle.buildPublicStreamUrl).toBe('function');

    const marketUrl = handle.buildMarketStreamUrl!();
    const publicUrl = handle.buildPublicStreamUrl!();

    expect(marketUrl).toContain('wss://fstream.binance.com/market/stream?streams=');
    expect(marketUrl).toContain('btcusdt@markPrice@1s');
    expect(marketUrl).toContain('btcusdt@miniTicker');
    expect(marketUrl).toContain('btcusdt@aggTrade');
    expect(marketUrl).toContain('btcusdt@kline_15m');
    expect(marketUrl).not.toContain('@depth20');

    expect(publicUrl).toContain('wss://fstream.binance.com/public/stream?streams=');
    expect(publicUrl).toContain('btcusdt@depth20@100ms');
    expect(publicUrl).toContain('ethusdt@depth20@100ms');
    expect(publicUrl).toContain('solusdt@depth20@100ms');
    expect(publicUrl).not.toContain('@markPrice');
  });
});

function buildBinanceRestPayload(url: string, btcPrice = 62000): unknown {
  const ethPrice = 2400;
  const solPrice = 140;
  const now = Date.now();
  let payload: unknown = [];

  if (url.includes('/fapi/v1/ticker/24hr')) {
    payload = [
      {
        symbol: 'BTCUSDT',
        lastPrice: String(btcPrice),
        priceChange: '120',
        priceChangePercent: '0.19',
        highPrice: String(btcPrice + 300),
        lowPrice: String(btcPrice - 300),
        volume: '1000',
        quoteVolume: String(btcPrice * 1000),
        closeTime: now,
      },
      {
        symbol: 'ETHUSDT',
        lastPrice: String(ethPrice),
        priceChange: '10',
        priceChangePercent: '0.42',
        highPrice: String(ethPrice + 20),
        lowPrice: String(ethPrice - 20),
        volume: '5000',
        quoteVolume: String(ethPrice * 5000),
        closeTime: now,
      },
      {
        symbol: 'SOLUSDT',
        lastPrice: String(solPrice),
        priceChange: '1',
        priceChangePercent: '0.72',
        highPrice: String(solPrice + 3),
        lowPrice: String(solPrice - 3),
        volume: '20000',
        quoteVolume: String(solPrice * 20000),
        closeTime: now,
      },
    ];
  } else if (url.includes('/fapi/v1/premiumIndex')) {
    payload = [
      {
        symbol: 'BTCUSDT',
        markPrice: String(btcPrice),
        indexPrice: String(btcPrice),
        lastFundingRate: '0.0001',
        nextFundingTime: now + 3600_000,
        time: now,
      },
      {
        symbol: 'ETHUSDT',
        markPrice: String(ethPrice),
        indexPrice: String(ethPrice),
        lastFundingRate: '0.0001',
        nextFundingTime: now + 3600_000,
        time: now,
      },
      {
        symbol: 'SOLUSDT',
        markPrice: String(solPrice),
        indexPrice: String(solPrice),
        lastFundingRate: '0.0001',
        nextFundingTime: now + 3600_000,
        time: now,
      },
    ];
  } else if (url.includes('/fapi/v1/depth')) {
    const sym = url.includes('ETHUSDT')
      ? ethPrice
      : url.includes('SOLUSDT')
        ? solPrice
        : btcPrice;
    payload = {
      E: now,
      bids: [[String(sym - 1), '1']],
      asks: [[String(sym + 1), '1']],
    };
  } else if (url.includes('/fapi/v1/trades')) {
    const sym = url.includes('ETHUSDT')
      ? ethPrice
      : url.includes('SOLUSDT')
        ? solPrice
        : btcPrice;
    payload = [
      { id: 1, price: String(sym), qty: '0.5', isBuyerMaker: false, time: now },
    ];
  } else if (url.includes('/fapi/v1/klines')) {
    const sym = url.includes('ETHUSDT')
      ? ethPrice
      : url.includes('SOLUSDT')
        ? solPrice
        : btcPrice;
    payload = [
      [now - 60_000, String(sym), String(sym + 10), String(sym - 10), String(sym), '10'],
    ];
  }

  return payload;
}

function stubBinanceRestFetch(btcPrice = 62000): void {
  const fetchMock = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input.toString();
    const payload = buildBinanceRestPayload(url, btcPrice);

    return {
      ok: true,
      status: 200,
      json: async () => payload,
    };
  });

  vi.stubGlobal('fetch', fetchMock);
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 2000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error('Timed out waiting for condition');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

interface LocalWsHarness {
  port: number;
  heldSockets: Set<Socket>;
  marketClients: Set<WebSocket>;
  publicClients: Set<WebSocket>;
  upgradeEvents: Array<{ url: string }>;
  close: () => Promise<void>;
}

async function createLocalWsHarness(options: {
  upgradeMarket: boolean;
  upgradePublic: boolean;
  rejectPublicUpgrade?: boolean;
}): Promise<LocalWsHarness> {
  const heldSockets = new Set<Socket>();
  const marketClients = new Set<WebSocket>();
  const publicClients = new Set<WebSocket>();
  const upgradeEvents: Array<{ url: string }> = [];

  const marketWss = new WebSocketServer({ noServer: true });
  const publicWss = new WebSocketServer({ noServer: true });

  marketWss.on('connection', (ws) => {
    marketClients.add(ws);
    ws.on('close', () => marketClients.delete(ws));
  });
  publicWss.on('connection', (ws) => {
    publicClients.add(ws);
    ws.on('close', () => publicClients.delete(ws));
  });

  let allowMarket = options.upgradeMarket;
  let allowPublic = options.upgradePublic;
  let rejectPublic = options.rejectPublicUpgrade ?? false;

  const server = http.createServer((_req, res) => {
    res.statusCode = 404;
    res.end();
  });

  server.on('upgrade', (req, socket, head) => {
    const reqUrl = req.url ?? '';
    upgradeEvents.push({ url: reqUrl });
    if (reqUrl.startsWith('/market/stream') && allowMarket) {
      marketWss.handleUpgrade(req, socket, head, (ws) => {
        marketWss.emit('connection', ws, req);
      });
      return;
    }
    if (reqUrl.startsWith('/public/stream')) {
      if (rejectPublic) {
        socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        socket.destroy();
        return;
      }
      if (allowPublic) {
        publicWss.handleUpgrade(req, socket, head, (ws) => {
          publicWss.emit('connection', ws, req);
        });
        return;
      }
    }
    heldSockets.add(socket as Socket);
    socket.on('close', () => heldSockets.delete(socket as Socket));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0;

  return {
    port,
    heldSockets,
    marketClients,
    publicClients,
    upgradeEvents,
    set allowMarketUpgrade(next: boolean) {
      allowMarket = next;
    },
    set allowPublicUpgrade(next: boolean) {
      allowPublic = next;
    },
    set rejectPublicUpgrade(next: boolean) {
      rejectPublic = next;
    },
    close: async () => {
      for (const s of heldSockets) {
        s.destroy();
      }
      for (const ws of marketClients) {
        ws.terminate();
      }
      for (const ws of publicClients) {
        ws.terminate();
      }
      await new Promise<void>((resolve) => marketWss.close(() => resolve()));
      await new Promise<void>((resolve) => publicWss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  } as LocalWsHarness & {
    allowMarketUpgrade: boolean;
    allowPublicUpgrade: boolean;
    rejectPublicUpgrade: boolean;
  };
}

describe('M2 resilience: Binance WS safe termination, auto fallback pricing, live mode, and LiquidationMonitor suspension', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('#1 handles connectTimeout on CONNECTING ws without uncaught error, schedules reconnect, and lets auto MarketHub fall back cleanly', async () => {
    stubBinanceRestFetch(62000);
    const harness = await createLocalWsHarness({
      upgradeMarket: false,
      upgradePublic: false,
    });
    const uncaughtErrors: unknown[] = [];
    const onUncaught = (err: unknown): void => {
      uncaughtErrors.push(err);
    };
    process.on('uncaughtException', onUncaught);

    const feed = new BinanceFeed({
      restBaseUrl: `http://127.0.0.1:${harness.port}`,
      wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
      publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
      wsConnectTimeoutMs: 40,
    });

    const hub = new MarketHub({
      mode: 'auto',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 40,
      },
      mockOptions: { autoTick: false },
    });

    try {
      await expect(feed.start()).rejects.toThrow(/timeout/i);
      await new Promise((r) => setTimeout(r, 30));

      expect(uncaughtErrors).toHaveLength(0);
      expect(feed.isConnected()).toBe(false);
      expect(feed.isBootstrapped()).toBe(true);
      expect(asFeedTestHandle(feed).reconnectTimer).not.toBeNull();

      await hub.start();
      await new Promise((r) => setTimeout(r, 30));
      expect(uncaughtErrors).toHaveLength(0);
      expect(hub.getFeedSource()).toBe('SIMULATED_FALLBACK');
      expect(hub.getMarkPrice('BTCUSDT')).toBe(62000);
    } finally {
      process.off('uncaughtException', onUncaught);
      await feed.stop();
      await hub.stop();
      await harness.close();
    }
  });

  it('#1 handles stop() during ws CONNECTING, stop() during depthWs CONNECTING, and handleDisconnect() during depthWs CONNECTING without uncaught error', async () => {
    stubBinanceRestFetch(62000);
    const uncaughtErrors: unknown[] = [];
    const onUncaught = (err: unknown): void => {
      uncaughtErrors.push(err);
    };
    process.on('uncaughtException', onUncaught);

    try {
      // (a) stop() while primary ws is CONNECTING
      const harnessA = await createLocalWsHarness({
        upgradeMarket: false,
        upgradePublic: false,
      });
      const feedA = new BinanceFeed({
        restBaseUrl: `http://127.0.0.1:${harnessA.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harnessA.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harnessA.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 5000,
      });

      try {
        const startPromise = feedA.start();
        // Attach rejection assertion immediately so Node never sees an unhandled rejection
        const startRejection = expect(startPromise).rejects.toThrow(/stopped/i);
        await waitForCondition(
          () => asFeedTestHandle(feedA).ws?.readyState === WebSocket.CONNECTING,
        );
        await feedA.stop();
        await startRejection;
        await new Promise((r) => setTimeout(r, 30));
        expect(uncaughtErrors).toHaveLength(0);
      } finally {
        await feedA.stop();
        await harnessA.close();
      }

      // (b) stop() while depthWs is CONNECTING
      const harnessB = await createLocalWsHarness({
        upgradeMarket: true,
        upgradePublic: false,
      });
      const feedB = new BinanceFeed({
        restBaseUrl: `http://127.0.0.1:${harnessB.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harnessB.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harnessB.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 2000,
      });

      try {
        await feedB.start();
        await waitForCondition(
          () => asFeedTestHandle(feedB).depthWs?.readyState === WebSocket.CONNECTING,
        );
        await feedB.stop();
        await new Promise((r) => setTimeout(r, 30));
        expect(uncaughtErrors).toHaveLength(0);
      } finally {
        await feedB.stop();
        await harnessB.close();
      }

      // (c) handleDisconnect() while depthWs is CONNECTING
      const harnessC = await createLocalWsHarness({
        upgradeMarket: true,
        upgradePublic: false,
      });
      const feedC = new BinanceFeed({
        restBaseUrl: `http://127.0.0.1:${harnessC.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harnessC.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harnessC.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 2000,
      });
      const statuses: FeedStatusChangeEvent[] = [];
      feedC.on('statusChange', (ev) => statuses.push(ev));

      try {
        await feedC.start();
        await waitForCondition(
          () =>
            asFeedTestHandle(feedC).depthWs?.readyState === WebSocket.CONNECTING &&
            harnessC.marketClients.size === 1,
        );
        for (const client of harnessC.marketClients) {
          client.terminate();
        }
        await waitForCondition(() => !feedC.isConnected());
        await new Promise((r) => setTimeout(r, 30));

        expect(uncaughtErrors).toHaveLength(0);
        expect(statuses.some((s) => !s.connected)).toBe(true);
        expect(asFeedTestHandle(feedC).reconnectTimer).not.toBeNull();
      } finally {
        await feedC.stop();
        await harnessC.close();
      }
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });

  it('#4 re-seeds MockMarketFeed 24h stats, orderbooks, trades, and all 6 kline intervals around seeded fallback price and anchors simulation drift', () => {
    const mock = new MockMarketFeed({ autoTick: false, seed: 42 });
    mock.seedPrices({ BTCUSDT: 62000 });

    const ticker = mock.getTicker('BTCUSDT');
    expect(ticker.markPrice).toBe(62000);
    expect(ticker.lastPrice).toBe(62000);
    expect(ticker.indexPrice).toBe(62000);
    expect(ticker.high24h).toBeLessThan(65000);
    expect(ticker.low24h).toBeGreaterThan(59000);
    expect(Math.abs(ticker.priceChangePercent24h)).toBeLessThan(5);

    const book = mock.getOrderBook('BTCUSDT');
    expect(book.bids[0]?.[0]).toBeGreaterThan(61900);
    expect(book.bids[0]?.[0]).toBeLessThan(62000);
    expect(book.asks[0]?.[0]).toBeGreaterThan(62000);
    expect(book.asks[0]?.[0]).toBeLessThan(62100);

    const trades = mock.getRecentTrades('BTCUSDT', 50);
    expect(trades).toHaveLength(50);
    for (const trade of trades) {
      expect(trade.price).toBeGreaterThan(61000);
      expect(trade.price).toBeLessThan(63000);
    }

    for (const interval of KLINE_INTERVALS) {
      const candles = mock.getKlines('BTCUSDT', interval, 300);
      expect(candles).toHaveLength(300);
      for (const candle of candles) {
        expect(candle.open).toBeGreaterThan(58000);
        expect(candle.open).toBeLessThan(65000);
        expect(candle.high).toBeLessThan(65000);
        expect(candle.low).toBeGreaterThan(58000);
        expect(candle.close).toBeGreaterThan(58000);
        expect(candle.close).toBeLessThan(65000);
      }
    }

    const stepHandle = mock as unknown as { stepSimulation(): void };
    for (let i = 0; i < 50; i += 1) {
      stepHandle.stepSimulation();
    }
    const driftedPrice = mock.getTicker('BTCUSDT').markPrice;
    expect(driftedPrice).toBeGreaterThan(60000);
    expect(driftedPrice).toBeLessThan(64000);

    // setPrice must update current market price without overwriting the 62000 anchor
    mock.setPrice('BTCUSDT', 65000);
    expect(mock.getTicker('BTCUSDT').markPrice).toBe(65000);
    for (let i = 0; i < 40; i += 1) {
      stepHandle.stepSimulation();
    }
    expect(mock.getTicker('BTCUSDT').markPrice).toBeLessThan(64000);

    // initialPrices constructor option must also anchor simulation around 62000
    const initialMock = new MockMarketFeed({
      autoTick: false,
      seed: 99,
      initialPrices: { BTCUSDT: 62000 },
    });
    const initialStepHandle = initialMock as unknown as { stepSimulation(): void };
    for (let i = 0; i < 50; i += 1) {
      initialStepHandle.stepSimulation();
    }
    expect(initialMock.getTicker('BTCUSDT').markPrice).toBeGreaterThan(60000);
    expect(initialMock.getTicker('BTCUSDT').markPrice).toBeLessThan(64000);
  });

  it('#4 transitions auto MarketHub CONNECTING -> BINANCE_LIVE -> SIMULATED_FALLBACK (seeded at live price) -> BINANCE_LIVE on reconnect', async () => {
    stubBinanceRestFetch(62000);
    const harness = (await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: true,
    })) as LocalWsHarness & {
      allowMarketUpgrade: boolean;
      allowPublicUpgrade: boolean;
    };

    const hub = new MarketHub({
      mode: 'auto',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 1000,
      },
      mockOptions: { autoTick: false, seed: 42 },
    });

    try {
      expect(hub.getMode()).toBe('auto');
      expect(hub.getFeedSource()).toBe('CONNECTING');
      expect(hub.isReadyForTrading()).toBe(false);
      expect(hub.isLiquidationMonitoringActive()).toBe(false);

      await hub.start();
      expect(hub.getFeedSource()).toBe('BINANCE_LIVE');
      expect(hub.isReadyForTrading()).toBe(true);
      expect(hub.isLiquidationMonitoringActive()).toBe(true);
      expect(hub.getMarkPrice('BTCUSDT')).toBe(62000);

      // Disconnect live stream -> auto mode falls back to SIMULATED_FALLBACK seeded at 62000
      for (const client of harness.marketClients) {
        client.terminate();
      }
      await waitForCondition(() => hub.getFeedSource() === 'SIMULATED_FALLBACK');
      expect(hub.isReadyForTrading()).toBe(true);
      expect(hub.isLiquidationMonitoringActive()).toBe(false);

      const fallbackTicker: MarketTickerDto = hub.getTicker('BTCUSDT');
      expect(fallbackTicker.markPrice).toBe(62000);
      expect(fallbackTicker.high24h).toBeLessThan(65000);
      const fallbackKlines = await hub.getKlines('BTCUSDT', '1m', 300);
      expect(fallbackKlines).toHaveLength(300);
      expect(fallbackKlines[0]?.close).toBeLessThan(65000);

      // Reconnect restores BINANCE_LIVE and reactivates liquidation monitoring
      await waitForCondition(() => hub.getFeedSource() === 'BINANCE_LIVE', 3000);
      expect(hub.isReadyForTrading()).toBe(true);
      expect(hub.isLiquidationMonitoringActive()).toBe(true);
    } finally {
      await hub.stop();
      await harness.close();
    }
  });

  it('#6 tracks live mode CONNECTING -> BINANCE_LIVE <-> DISCONNECTED and enforces isBootstrapped() + readiness gates', async () => {
    // Part A: startup failure sets DISCONNECTED
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: false,
        status: 500,
        json: async () => ({}),
      })),
    );
    const failedHub = new MarketHub({
      mode: 'live',
      binanceOptions: {
        restBaseUrl: 'http://127.0.0.1:1',
        wsBaseUrl: 'ws://127.0.0.1:1/market/stream?streams=',
        publicWsBaseUrl: 'ws://127.0.0.1:1/public/stream?streams=',
        restTimeoutMs: 100,
        wsConnectTimeoutMs: 100,
      },
    });
    const failedStatuses: string[] = [];
    failedHub.on('statusChange', (ev) => failedStatuses.push(ev.feedSource));

    try {
      expect(failedHub.getMode()).toBe('live');
      expect(failedHub.getFeedSource()).toBe('CONNECTING');
      expect(failedHub.isReadyForTrading()).toBe(false);
      expect(failedHub.isLiquidationMonitoringActive()).toBe(false);

      await failedHub.start();
      expect(failedHub.getFeedSource()).toBe('DISCONNECTED');
      expect(failedHub.isReadyForTrading()).toBe(false);
      expect(failedHub.isLiquidationMonitoringActive()).toBe(false);
      expect(failedStatuses).toContain('DISCONNECTED');

      // statusChange({ connected: true }) without isBootstrapped() must NOT mark ready
      const binance = asHubTestHandle(failedHub).binanceFeed!;
      expect(binance.isBootstrapped()).toBe(false);
      binance.emit('statusChange', { connected: true });
      expect(failedHub.getFeedSource()).toBe('DISCONNECTED');
      expect(failedHub.isReadyForTrading()).toBe(false);
      expect(failedHub.isLiquidationMonitoringActive()).toBe(false);
    } finally {
      await failedHub.stop();
    }

    // Part B: live startup -> BINANCE_LIVE -> WS disconnect -> DISCONNECTED -> reconnect -> BINANCE_LIVE
    stubBinanceRestFetch(62000);
    const harness = await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: true,
    });
    const liveHub = new MarketHub({
      mode: 'live',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 1000,
      },
    });

    try {
      expect(liveHub.getFeedSource()).toBe('CONNECTING');
      await liveHub.start();
      const binance = asHubTestHandle(liveHub).binanceFeed!;
      expect(binance.isBootstrapped()).toBe(true);
      expect(binance.isConnected()).toBe(true);
      expect(liveHub.getFeedSource()).toBe('BINANCE_LIVE');
      expect(liveHub.isReadyForTrading()).toBe(true);
      expect(liveHub.isLiquidationMonitoringActive()).toBe(true);

      // Disconnect -> DISCONNECTED (both flags false)
      for (const client of harness.marketClients) {
        client.terminate();
      }
      await waitForCondition(() => liveHub.getFeedSource() === 'DISCONNECTED');
      expect(liveHub.isReadyForTrading()).toBe(false);
      expect(liveHub.isLiquidationMonitoringActive()).toBe(false);

      // Reconnect -> BINANCE_LIVE (both flags true)
      await waitForCondition(() => liveHub.getFeedSource() === 'BINANCE_LIVE', 3000);
      expect(liveHub.isReadyForTrading()).toBe(true);
      expect(liveHub.isLiquidationMonitoringActive()).toBe(true);
    } finally {
      await liveHub.stop();
      await harness.close();
    }
  });

  it('#4 & #6 suspends LiquidationMonitor evaluation in auto SIMULATED_FALLBACK and live CONNECTING/DISCONNECTED while staying active in mock and BINANCE_LIVE', async () => {
    const createPrismaSpy = () => {
      const orderFindMany = vi.fn(async () => []);
      const positionFindMany = vi.fn(async () => []);
      return {
        orderFindMany,
        positionFindMany,
        prisma: {
          order: { findMany: orderFindMany },
          position: { findMany: positionFindMany },
        } as unknown as PrismaClient,
      };
    };

    // 1. mock mode -> active
    const mockHub = new MarketHub({
      mode: 'mock',
      mockOptions: { autoTick: false },
    });
    const mockSpy = createPrismaSpy();
    const mockMonitor = new LiquidationMonitor({
      prisma: mockSpy.prisma,
      marketHub: mockHub,
      userLock: new UserLock(),
    });
    try {
      await mockHub.start();
      expect(mockHub.getMode()).toBe('mock');
      expect(mockHub.isReadyForTrading()).toBe(true);
      expect(mockHub.isLiquidationMonitoringActive()).toBe(true);

      mockMonitor.start();
      await mockMonitor.processTick('BTCUSDT');
      expect(mockSpy.orderFindMany).toHaveBeenCalledTimes(1);
      expect(mockSpy.positionFindMany).toHaveBeenCalledTimes(1);
    } finally {
      mockMonitor.stop();
      await mockHub.stop();
    }

    // 2. auto mode in SIMULATED_FALLBACK -> suspended
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    );
    const autoFallbackHub = new MarketHub({
      mode: 'auto',
      binanceOptions: {
        restBaseUrl: 'http://127.0.0.1:1',
        wsBaseUrl: 'ws://127.0.0.1:1/market/stream?streams=',
        publicWsBaseUrl: 'ws://127.0.0.1:1/public/stream?streams=',
        restTimeoutMs: 50,
        wsConnectTimeoutMs: 50,
      },
      mockOptions: { autoTick: false },
    });
    const autoSpy = createPrismaSpy();
    const autoMonitor = new LiquidationMonitor({
      prisma: autoSpy.prisma,
      marketHub: autoFallbackHub,
      userLock: new UserLock(),
    });
    try {
      await autoFallbackHub.start();
      expect(autoFallbackHub.getFeedSource()).toBe('SIMULATED_FALLBACK');
      expect(autoFallbackHub.isLiquidationMonitoringActive()).toBe(false);

      autoMonitor.start();
      autoFallbackHub.emit('tick', {
        symbol: 'BTCUSDT',
        markPrice: 62000,
        lastPrice: 62000,
        indexPrice: 62000,
        ts: Date.now(),
      });
      await autoMonitor.processTick('BTCUSDT');
      await autoMonitor.waitForPending();
      expect(autoSpy.orderFindMany).not.toHaveBeenCalled();
      expect(autoSpy.positionFindMany).not.toHaveBeenCalled();
    } finally {
      autoMonitor.stop();
      await autoFallbackHub.stop();
    }

    // 3. live mode CONNECTING, BINANCE_LIVE, and DISCONNECTED
    stubBinanceRestFetch(62000);
    const harness = await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: true,
    });
    const liveHub = new MarketHub({
      mode: 'live',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 1000,
      },
    });
    const liveSpy = createPrismaSpy();
    const liveMonitor = new LiquidationMonitor({
      prisma: liveSpy.prisma,
      marketHub: liveHub,
      userLock: new UserLock(),
    });
    try {
      liveMonitor.start();
      // CONNECTING -> suspended
      expect(liveHub.getFeedSource()).toBe('CONNECTING');
      await liveMonitor.processTick('BTCUSDT');
      expect(liveSpy.orderFindMany).not.toHaveBeenCalled();

      // BINANCE_LIVE -> active
      await liveHub.start();
      expect(liveHub.getFeedSource()).toBe('BINANCE_LIVE');
      expect(liveHub.isLiquidationMonitoringActive()).toBe(true);
      await liveMonitor.processTick('BTCUSDT');
      expect(liveSpy.orderFindMany).toHaveBeenCalledTimes(1);
      expect(liveSpy.positionFindMany).toHaveBeenCalledTimes(1);

      // DISCONNECTED -> suspended again
      for (const client of harness.marketClients) {
        client.terminate();
      }
      await waitForCondition(() => liveHub.getFeedSource() === 'DISCONNECTED');
      await liveMonitor.processTick('BTCUSDT');
      expect(liveSpy.orderFindMany).toHaveBeenCalledTimes(1);
    } finally {
      liveMonitor.stop();
      await liveHub.stop();
      await harness.close();
    }
  });

  it('#1 aborts in-flight bootstrapRest() immediately on stop() and prevents stale start()->stop()->start() from clobbering cache or opening duplicate WS', async () => {
    // Sub-case (a): stop() during slow in-flight fetch settles start() immediately (not waiting restTimeoutMs)
    let inFlightCount = 0;
    const abortableSlowFetch = vi.fn(
      async (_input: string | URL | Request, init?: RequestInit) => {
        inFlightCount += 1;
        return await new Promise<never>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = (): void => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          };
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            reject(new Error('Fallback fetch timeout'));
          }, 3000);
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      },
    );
    vi.stubGlobal('fetch', abortableSlowFetch);

    const feedAbort = new BinanceFeed({
      restBaseUrl: 'http://127.0.0.1:1',
      wsBaseUrl: 'ws://127.0.0.1:1/market/stream?streams=',
      publicWsBaseUrl: 'ws://127.0.0.1:1/public/stream?streams=',
      restTimeoutMs: 2500,
      wsConnectTimeoutMs: 1000,
    });

    try {
      const startPromise = feedAbort.start();
      const startRejection = expect(startPromise).rejects.toThrow();
      await waitForCondition(() => inFlightCount >= 2);

      const stopStartedAt = Date.now();
      await feedAbort.stop();
      await startRejection;
      const startSettledElapsed = Date.now() - stopStartedAt;

      expect(startSettledElapsed).toBeLessThan(500);
      expect(feedAbort.isConnected()).toBe(false);
      expect(feedAbort.isBootstrapped()).toBe(false);
      expect(asFeedTestHandle(feedAbort).reconnectTimer).toBeNull();
    } finally {
      await feedAbort.stop();
    }

    // Sub-case (b): start() (slow Gen 1 = 11111) -> stop() -> start() (fast Gen 2 = 77777)
    // Gen 1 must NOT overwrite Gen 2 cache (77777) or spawn duplicate WS connections.
    const harness = await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: true,
    });
    let activeGen = 1;
    let gen1FetchStarted = 0;

    const raceFetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input.toString();
      const gen = activeGen;
      if (gen === 1) {
        gen1FetchStarted += 1;
      }
      const price = gen === 1 ? 11111 : 77777;
      const delayMs = gen === 1 ? 250 : 5;
      const payload = buildBinanceRestPayload(url, price);

      return {
        ok: true,
        status: 200,
        json: async () =>
          await new Promise<unknown>((resolve) => {
            setTimeout(() => resolve(payload), delayMs);
          }),
      };
    });
    vi.stubGlobal('fetch', raceFetch);

    const feedRace = new BinanceFeed({
      restBaseUrl: `http://127.0.0.1:${harness.port}`,
      wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
      publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
      restTimeoutMs: 2000,
      wsConnectTimeoutMs: 1000,
    });

    try {
      const gen1Promise = feedRace.start();
      const gen1Settled = gen1Promise.catch(() => undefined);
      await waitForCondition(() => gen1FetchStarted >= 2);

      await feedRace.stop();
      activeGen = 2;
      await feedRace.start();
      await gen1Settled;

      await waitForCondition(() => harness.upgradeEvents.length >= 2);
      // Allow stale Gen 1 response timers (250ms) to finish if unguarded
      await new Promise((r) => setTimeout(r, 320));

      expect(feedRace.getTicker('BTCUSDT').markPrice).toBe(77777);
      expect(feedRace.isConnected()).toBe(true);
      expect(feedRace.isBootstrapped()).toBe(true);
      expect(harness.upgradeEvents).toHaveLength(2);
    } finally {
      await feedRace.stop();
      await harness.close();
    }
  });

  it('#4 & #6 MarketHub start()->stop()->start() does not duplicate feed listeners across mock, auto, and live modes', async () => {
    // 1. mock mode
    const mockHub = new MarketHub({
      mode: 'mock',
      mockOptions: { autoTick: false },
    });
    try {
      await mockHub.start();
      await mockHub.stop();
      await mockHub.start();

      let tickCount = 0;
      let tickerCount = 0;
      mockHub.on('tick', () => {
        tickCount += 1;
      });
      mockHub.on('ticker', () => {
        tickerCount += 1;
      });

      mockHub.setPrice('BTCUSDT', 96000);
      expect(tickCount).toBe(1);
      expect(tickerCount).toBe(1);
    } finally {
      await mockHub.stop();
    }

    // 2. auto mode fallback
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    );
    const autoHub = new MarketHub({
      mode: 'auto',
      binanceOptions: {
        restBaseUrl: 'http://127.0.0.1:1',
        wsBaseUrl: 'ws://127.0.0.1:1/market/stream?streams=',
        publicWsBaseUrl: 'ws://127.0.0.1:1/public/stream?streams=',
        restTimeoutMs: 50,
        wsConnectTimeoutMs: 50,
      },
      mockOptions: { autoTick: false },
    });
    try {
      await autoHub.start();
      await autoHub.stop();
      await autoHub.start();

      let autoTickCount = 0;
      autoHub.on('tick', () => {
        autoTickCount += 1;
      });
      autoHub.setPrice('BTCUSDT', 61000);
      expect(autoTickCount).toBe(1);
    } finally {
      await autoHub.stop();
    }

    // 3. live mode
    stubBinanceRestFetch(62000);
    const harness = await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: true,
    });
    const liveHub = new MarketHub({
      mode: 'live',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 1000,
      },
    });
    try {
      await liveHub.start();
      await liveHub.stop();
      await liveHub.start();

      let liveTickCount = 0;
      let liveStatusCount = 0;
      liveHub.on('tick', () => {
        liveTickCount += 1;
      });
      liveHub.on('statusChange', () => {
        liveStatusCount += 1;
      });

      for (const client of harness.marketClients) {
        client.send(
          JSON.stringify({
            stream: 'btcusdt@markPrice@1s',
            data: {
              e: 'markPriceUpdate',
              s: 'BTCUSDT',
              p: '62500',
              P: '62490',
              E: Date.now(),
            },
          }),
        );
      }
      await waitForCondition(() => liveTickCount >= 1);
      await new Promise((r) => setTimeout(r, 30));
      expect(liveTickCount).toBe(1);

      for (const client of harness.marketClients) {
        client.terminate();
      }
      await waitForCondition(() => liveHub.getFeedSource() === 'DISCONNECTED');
      await new Promise((r) => setTimeout(r, 30));
      expect(liveStatusCount).toBe(1);
    } finally {
      await liveHub.stop();
      await harness.close();
    }
  });

  it('#4 bounds MockMarketFeed stepSimulation() drift after extreme setPrice spikes', () => {
    const mock = new MockMarketFeed({ autoTick: false, seed: 42 });
    mock.seedPrices({ BTCUSDT: 12000 });
    mock.setPrice('BTCUSDT', 500000);

    const stepHandle = mock as unknown as { stepSimulation(): void };
    stepHandle.stepSimulation();

    const afterOneTick = mock.getTicker('BTCUSDT').markPrice;
    expect(afterOneTick).toBeGreaterThan(450000);
    expect(afterOneTick).toBeLessThan(500000);
  });

  it('#4 & #6 MarketHub auto fallback stop() resets readiness and restart resumes autoTick emission', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })),
    );
    const autoHub = new MarketHub({
      mode: 'auto',
      binanceOptions: {
        restBaseUrl: 'http://127.0.0.1:1',
        wsBaseUrl: 'ws://127.0.0.1:1/market/stream?streams=',
        publicWsBaseUrl: 'ws://127.0.0.1:1/public/stream?streams=',
        restTimeoutMs: 50,
        wsConnectTimeoutMs: 50,
      },
      mockOptions: { autoTick: true, tickIntervalMs: 30 },
    });

    try {
      await autoHub.start();
      expect(autoHub.getFeedSource()).toBe('SIMULATED_FALLBACK');
      expect(autoHub.getMockFeed()?.isConnected()).toBe(true);
      expect(autoHub.isReadyForTrading()).toBe(true);
      expect(autoHub.isLiquidationMonitoringActive()).toBe(false);

      await autoHub.stop();
      expect(autoHub.isReadyForTrading()).toBe(false);
      expect(autoHub.isLiquidationMonitoringActive()).toBe(false);
      expect(autoHub.getMockFeed()?.isConnected()).toBe(false);
      expect(autoHub.getFeedSource()).not.toBe('SIMULATED_FALLBACK');
      expect(autoHub.getFeedSource()).not.toBe('BINANCE_LIVE');

      let autoTicks = 0;
      autoHub.on('tick', () => {
        autoTicks += 1;
      });

      await autoHub.start();
      expect(autoHub.getFeedSource()).toBe('SIMULATED_FALLBACK');
      expect(autoHub.getMockFeed()?.isConnected()).toBe(true);
      expect(autoHub.isReadyForTrading()).toBe(true);
      expect(autoHub.isLiquidationMonitoringActive()).toBe(false);

      await waitForCondition(() => autoTicks >= 1, 500);
      expect(autoTicks).toBeGreaterThanOrEqual(1);
    } finally {
      await autoHub.stop();
    }
  });

  it('#4 & #6 MarketHub activateLive() returns to SIMULATED_FALLBACK if Binance disconnects during mockFeed.stop()', async () => {
    stubBinanceRestFetch(62000);
    const harness = (await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: true,
    })) as LocalWsHarness & {
      allowMarketUpgrade: boolean;
      allowPublicUpgrade: boolean;
    };

    const autoHub = new MarketHub({
      mode: 'auto',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 1000,
      },
      mockOptions: { autoTick: false },
    });

    try {
      await autoHub.start();
      expect(autoHub.getFeedSource()).toBe('BINANCE_LIVE');

      // Drop initial Binance connection -> enter SIMULATED_FALLBACK
      for (const client of harness.marketClients) {
        client.terminate();
      }
      await waitForCondition(() => autoHub.getFeedSource() === 'SIMULATED_FALLBACK');
      const mockFeed = autoHub.getMockFeed()!;
      expect(mockFeed.isConnected()).toBe(true);

      // Intercept mockFeed.stop() during activateLive() to simulate Binance disconnecting mid-teardown
      const origStop = mockFeed.stop.bind(mockFeed);
      let stopIntercepted = false;
      vi.spyOn(mockFeed, 'stop').mockImplementationOnce(async () => {
        stopIntercepted = true;
        await origStop();
        harness.allowMarketUpgrade = false;
        for (const client of harness.marketClients) {
          client.terminate();
        }
        await waitForCondition(
          () => !asHubTestHandle(autoHub).binanceFeed!.isConnected(),
          1000,
        );
      });

      // Wait for BinanceFeed reconnect to trigger activateLive() -> mockFeed.stop()
      await waitForCondition(() => stopIntercepted, 3000);
      await waitForCondition(
        () =>
          autoHub.getFeedSource() === 'SIMULATED_FALLBACK' &&
          mockFeed.isConnected(),
        1000,
      );

      expect(autoHub.getFeedSource()).toBe('SIMULATED_FALLBACK');
      expect(mockFeed.isConnected()).toBe(true);
      expect(autoHub.isReadyForTrading()).toBe(true);
      expect(autoHub.isLiquidationMonitoringActive()).toBe(false);
    } finally {
      await autoHub.stop();
      await harness.close();
    }
  });

  it('#1 & #6 BinanceFeed.start() called twice directly without stop() replaces depthWs and keeps emitting orderbook updates', async () => {
    stubBinanceRestFetch(62000);
    const harness = await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: true,
    });

    const feed = new BinanceFeed({
      restBaseUrl: `http://127.0.0.1:${harness.port}`,
      wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
      publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
      wsConnectTimeoutMs: 1000,
    });

    try {
      await feed.start();
      await waitForCondition(() => harness.publicClients.size >= 1);

      // Call start() a second time directly without stop()
      await feed.start();
      await waitForCondition(() => harness.upgradeEvents.length >= 4, 2000);
      await waitForCondition(() => harness.publicClients.size >= 1);

      let orderbookCount = 0;
      feed.on('orderbook', (book) => {
        if (book.symbol === 'BTCUSDT') {
          orderbookCount += 1;
        }
      });

      for (const client of harness.publicClients) {
        client.send(
          JSON.stringify({
            stream: 'btcusdt@depth20@100ms',
            data: {
              e: 'depthUpdate',
              s: 'BTCUSDT',
              E: Date.now(),
              b: [['62123', '1.5']],
              a: [['62125', '2.0']],
            },
          }),
        );
      }

      await waitForCondition(() => orderbookCount >= 1, 1000);
      expect(orderbookCount).toBeGreaterThanOrEqual(1);
      expect(feed.getOrderBook('BTCUSDT').bids[0]?.[0]).toBe(62123);
    } finally {
      await feed.stop();
      await harness.close();
    }
  });

  it('T5-07a: recovers depthWs via scheduleDepthReconnect after /public/stream handshake failure and close while primary /market/stream stays connected', async () => {
    stubBinanceRestFetch(62000);
    const harness = (await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: false,
      rejectPublicUpgrade: true,
    })) as LocalWsHarness & {
      allowMarketUpgrade: boolean;
      allowPublicUpgrade: boolean;
      rejectPublicUpgrade: boolean;
    };

    const feed = new BinanceFeed({
      restBaseUrl: `http://127.0.0.1:${harness.port}`,
      wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
      publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
      wsConnectTimeoutMs: 1000,
    });
    const statusChanges: FeedStatusChangeEvent[] = [];
    feed.on('statusChange', (ev) => statusChanges.push(ev));

    try {
      await feed.start();
      await waitForCondition(
        () => harness.upgradeEvents.some((ev) => ev.url.startsWith('/public/stream')),
        1000,
      );
      expect(feed.isConnected()).toBe(true);
      expect(harness.publicClients.size).toBe(0);

      // Allow /public/stream upgrades -> scheduleDepthReconnect (~1s) recovers depthWs
      harness.rejectPublicUpgrade = false;
      harness.allowPublicUpgrade = true;
      await waitForCondition(() => harness.publicClients.size === 1, 3000);
      expect(feed.isConnected()).toBe(true);
      expect(statusChanges.some((s) => !s.connected)).toBe(false);

      for (const client of harness.publicClients) {
        client.send(
          JSON.stringify({
            stream: 'btcusdt@depth20@100ms',
            data: {
              e: 'depthUpdate',
              s: 'BTCUSDT',
              E: Date.now(),
              b: [['62222', '3.5']],
              a: [['62224', '1.2']],
            },
          }),
        );
      }
      await waitForCondition(
        () => feed.getOrderBook('BTCUSDT').bids[0]?.[0] === 62222,
        1000,
      );

      // Terminate depthWs while primary /market/stream remains connected -> recovers again
      for (const client of harness.publicClients) {
        client.terminate();
      }
      await waitForCondition(() => harness.publicClients.size === 0, 1000);
      await waitForCondition(() => harness.publicClients.size === 1, 3000);
      expect(feed.isConnected()).toBe(true);
      expect(statusChanges.some((s) => !s.connected)).toBe(false);

      for (const client of harness.publicClients) {
        client.send(
          JSON.stringify({
            stream: 'btcusdt@depth20@100ms',
            data: {
              e: 'depthUpdate',
              s: 'BTCUSDT',
              E: Date.now(),
              b: [['62333', '4.0']],
              a: [['62335', '1.0']],
            },
          }),
        );
      }
      await waitForCondition(
        () => feed.getOrderBook('BTCUSDT').bids[0]?.[0] === 62333,
        1000,
      );
    } finally {
      await feed.stop();
      await harness.close();
    }
  }, 15_000);

  it('T5-07b: recovers from initial bootstrapRest 500 startup failure back to BINANCE_LIVE in both auto and live modes (#4, #6)', async () => {
    let failRest = true;
    let restBtcPrice = 63000;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        if (failRest) {
          return {
            ok: false,
            status: 500,
            json: async () => ({}),
          };
        }
        const url = typeof input === 'string' ? input : input.toString();
        const payload = buildBinanceRestPayload(url, restBtcPrice);
        return {
          ok: true,
          status: 200,
          json: async () => payload,
        };
      }),
    );

    const harness = await createLocalWsHarness({
      upgradeMarket: true,
      upgradePublic: true,
    });

    const autoHub = new MarketHub({
      mode: 'auto',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        restTimeoutMs: 500,
        wsConnectTimeoutMs: 1000,
      },
      mockOptions: { autoTick: false },
    });

    try {
      await autoHub.start();
      expect(autoHub.getFeedSource()).toBe('SIMULATED_FALLBACK');
      expect(autoHub.isReadyForTrading()).toBe(true);
      expect(autoHub.isLiquidationMonitoringActive()).toBe(false);

      // Restore REST + allow scheduled reconnect -> autoHub upgrades to BINANCE_LIVE
      failRest = false;
      await waitForCondition(() => autoHub.getFeedSource() === 'BINANCE_LIVE', 3500);
      expect(autoHub.isReadyForTrading()).toBe(true);
      expect(autoHub.isLiquidationMonitoringActive()).toBe(true);
      expect(autoHub.getMarkPrice('BTCUSDT')).toBe(63000);
    } finally {
      await autoHub.stop();
    }

    // Live mode: initial bootstrapRest 500 -> DISCONNECTED -> later recovery -> BINANCE_LIVE
    failRest = true;
    restBtcPrice = 64000;
    const liveHub = new MarketHub({
      mode: 'live',
      binanceOptions: {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        restTimeoutMs: 500,
        wsConnectTimeoutMs: 1000,
      },
    });

    try {
      await liveHub.start();
      expect(liveHub.getFeedSource()).toBe('DISCONNECTED');
      expect(liveHub.isReadyForTrading()).toBe(false);
      expect(liveHub.isLiquidationMonitoringActive()).toBe(false);

      failRest = false;
      await waitForCondition(() => liveHub.getFeedSource() === 'BINANCE_LIVE', 3500);
      expect(liveHub.isReadyForTrading()).toBe(true);
      expect(liveHub.isLiquidationMonitoringActive()).toBe(true);
      expect(liveHub.getMarkPrice('BTCUSDT')).toBe(64000);
    } finally {
      await liveHub.stop();
      await harness.close();
    }
  }, 15_000);

  describe('stale stream detection & resync after a gap', () => {
    const symbols: SymbolCode[] = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];

    function sendMark(
      harness: LocalWsHarness,
      symbol: SymbolCode,
      price: number,
      extra: Record<string, unknown> = {},
    ): void {
      for (const client of harness.marketClients) {
        client.send(
          JSON.stringify({
            stream: `${symbol.toLowerCase()}@markPrice@1s`,
            data: { e: 'markPriceUpdate', s: symbol, p: String(price), E: Date.now(), ...extra },
          }),
        );
      }
    }

    function sendDepth(harness: LocalWsHarness): void {
      for (const client of harness.publicClients) {
        client.send(
          JSON.stringify({
            stream: 'btcusdt@depth20@100ms',
            data: { e: 'depthUpdate', s: 'BTCUSDT', E: Date.now(), b: [['1', '1']], a: [['2', '1']] },
          }),
        );
      }
    }

    function feedOptions(harness: LocalWsHarness, staleTimeoutMs?: number) {
      return {
        restBaseUrl: `http://127.0.0.1:${harness.port}`,
        wsBaseUrl: `ws://127.0.0.1:${harness.port}/market/stream?streams=`,
        publicWsBaseUrl: `ws://127.0.0.1:${harness.port}/public/stream?streams=`,
        wsConnectTimeoutMs: 1000,
        ...(staleTimeoutMs !== undefined ? { staleTimeoutMs } : {}),
      };
    }

    it('drops an open but silent stream (even for a single symbol), stops trading, and resyncs prices on reconnect', async () => {
      stubBinanceRestFetch(62000);
      const harness = await createLocalWsHarness({ upgradeMarket: true, upgradePublic: true });
      const hub = new MarketHub({ mode: 'live', binanceOptions: feedOptions(harness, 400) });
      const reasons: Array<string | undefined> = [];
      hub.on('statusChange', (ev) => {
        if (ev.feedSource === 'DISCONNECTED') reasons.push(ev.reason);
      });
      let live = symbols;
      const pump = setInterval(() => {
        for (const symbol of live) sendMark(harness, symbol, 62000);
        sendDepth(harness);
      }, 50);

      try {
        await hub.start();
        await new Promise((r) => setTimeout(r, 900));
        expect(reasons).toEqual([]);
        expect(hub.isReadyForTrading()).toBe(true);

        // BTC goes silent while the socket stays open and other symbols keep updating
        stubBinanceRestFetch(58000);
        live = ['ETHUSDT', 'SOLUSDT'];
        await waitForCondition(() => hub.getFeedSource() === 'DISCONNECTED');
        expect(reasons[0]).toContain('BTCUSDT');
        expect(hub.isReadyForTrading()).toBe(false);
        expect(hub.isLiquidationMonitoringActive()).toBe(false);

        live = [];
        await waitForCondition(() => hub.getFeedSource() === 'BINANCE_LIVE', 3000);
        expect(hub.getMarkPrice('BTCUSDT')).toBe(58000);
      } finally {
        clearInterval(pump);
        await hub.stop();
        await harness.close();
      }
    });

    it('reconnects only the depth socket when the order book goes silent', async () => {
      stubBinanceRestFetch(62000);
      const harness = await createLocalWsHarness({ upgradeMarket: true, upgradePublic: true });
      const feed = new BinanceFeed(feedOptions(harness, 300));
      const statuses: FeedStatusChangeEvent[] = [];
      feed.on('statusChange', (ev) => statuses.push(ev));
      const pump = setInterval(() => {
        for (const symbol of symbols) sendMark(harness, symbol, 62000);
      }, 50);
      const depthConnects = () =>
        harness.upgradeEvents.filter((ev) => ev.url.startsWith('/public/stream')).length;

      try {
        await feed.start();
        await waitForCondition(() => depthConnects() >= 2, 3000);
        expect(statuses.filter((s) => !s.connected)).toEqual([]);
        expect(
          harness.upgradeEvents.filter((ev) => ev.url.startsWith('/market/stream')),
        ).toHaveLength(1);
      } finally {
        clearInterval(pump);
        await feed.stop();
        await harness.close();
      }
    });

    it('replaces candles after a reconnect and drops intervals that could not be refetched', async () => {
      let candleTime = 1_700_000_000;
      let fail5m = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          if (fail5m && url.includes('interval=5m')) {
            return { ok: false, status: 500, json: async () => ({}) };
          }
          const payload = url.includes('/fapi/v1/klines')
            ? [[candleTime * 1000, '1', '2', '1', '2', '10']]
            : buildBinanceRestPayload(url);
          return { ok: true, status: 200, json: async () => payload };
        }),
      );
      const harness = await createLocalWsHarness({ upgradeMarket: true, upgradePublic: true });
      const feed = new BinanceFeed(feedOptions(harness));

      try {
        await feed.start();
        expect(feed.getKlines('BTCUSDT', '1m').map((k) => k.time)).toEqual([1_700_000_000]);
        expect(feed.getKlines('BTCUSDT', '5m')).toHaveLength(1);

        candleTime = 1_700_003_600;
        fail5m = true;
        for (const client of harness.marketClients) client.terminate();
        await waitForCondition(() => !feed.isConnected());
        await waitForCondition(() => feed.isConnected(), 3000);

        expect(feed.getKlines('BTCUSDT', '1m').map((k) => k.time)).toEqual([1_700_003_600]);
        expect(feed.getKlines('BTCUSDT', '5m')).toEqual([]);
      } finally {
        await feed.stop();
        await harness.close();
      }
    });

    it('still emits the funding event when the slot rolls over during a short disconnect', async () => {
      const fundingTime = Date.now() + 500;
      const nextSlot = fundingTime + 8 * 3600_000;
      let rolledOver = false;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: string | URL | Request) => {
          const url = String(input);
          const payload = url.includes('/fapi/v1/premiumIndex')
            ? symbols.map((symbol) => ({
                symbol,
                markPrice: '62000',
                indexPrice: '62000',
                lastFundingRate: rolledOver ? '0.0001' : '0.002',
                nextFundingTime: rolledOver ? nextSlot : fundingTime,
                time: Date.now(),
              }))
            : buildBinanceRestPayload(url);
          return { ok: true, status: 200, json: async () => payload };
        }),
      );
      const harness = await createLocalWsHarness({ upgradeMarket: true, upgradePublic: true });
      const feed = new BinanceFeed(feedOptions(harness));
      const events: Array<{ fundingTime: number; fundingRate: number }> = [];
      feed.on('funding', (ev) => events.push(ev));

      try {
        await feed.start();
        rolledOver = true;
        for (const client of harness.marketClients) client.terminate();
        await waitForCondition(() => !feed.isConnected());
        await waitForCondition(() => feed.isConnected() && harness.marketClients.size === 1, 3000);

        sendMark(harness, 'BTCUSDT', 62100, { r: '0.0001', T: nextSlot });
        sendMark(harness, 'BTCUSDT', 62100, { r: '0.0001', T: nextSlot });
        await waitForCondition(() => feed.getTicker('BTCUSDT').nextFundingTime === nextSlot);
        await new Promise((r) => setTimeout(r, 50));
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ fundingTime, fundingRate: 0.002 });
      } finally {
        await feed.stop();
        await harness.close();
      }
    });
  });
});
