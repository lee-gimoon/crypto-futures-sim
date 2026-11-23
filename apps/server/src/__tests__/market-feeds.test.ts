import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SYMBOL_SPECS,
  isIsolatedLiquidated,
  type CandleDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import { BinanceFeed } from '../market/binance-feed.js';
import { MarketHub } from '../market/market-hub.js';
import { MockMarketFeed } from '../market/mock-feed.js';
import type { IMarketFeed, MarketTickEvent } from '../market/types.js';

interface BinanceFeedTestHandle {
  handleWsMessage(raw: string): void;
  bootstrapRest(): Promise<void>;
  buildMarketStreamUrl?: () => string;
  buildPublicStreamUrl?: () => string;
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
