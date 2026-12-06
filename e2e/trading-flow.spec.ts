import { expect, test } from '@playwright/test';
import {
  INITIAL_BALANCE_USDT,
  SYMBOL_E2E_SPECS,
  TAKER_FEE_RATE,
  attachDiagnostics,
  clickOrderbookPrice,
  closePositionMarket,
  expectAvailableBalanceNear,
  expectChartRendered,
  formatTickPrice,
  getErrorFeedbackLocator,
  getLiveMarkPrice,
  readAvailableBalance,
  registerViaUi,
  resetMockPrices,
  selectOrderType,
  setLeverage,
  setMarginMode,
  setMockPrice,
} from './helpers';

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

interface KlineApiPayload {
  candles: Array<{
    time: number;
  }>;
}

function formatTimestampInOffset(unixSec: number, offsetMinutes: number): string {
  const shifted = new Date((unixSec + offsetMinutes * 60) * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

test.describe('Futures Trading Terminal Flow', () => {
  test.beforeEach(async ({ page }) => {
    await resetMockPrices(page);
  });

  test.afterEach(async ({ page }) => {
    await resetMockPrices(page);
  });
  test('TRD-01: symbol switch, leverage/margin mode, % slider, MARKET, LIMIT lock/cancel, TP/SL, reload DB persistence, close & history', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, undefined);
    diagnostics.markAuthenticated();

    // Feed status badge & chart canvas rendered
    await expect(page.getByTestId('feed-status-badge')).toContainText(/시뮬레이션|Simulated/i);
    await expectChartRendered(page);

    // Switch symbols: BTCUSDT -> ETHUSDT -> SOLUSDT -> BTCUSDT
    await page.getByTestId('symbol-tab-ETHUSDT').click();
    await expect(page).toHaveURL(/\/trade\/ETHUSDT/);
    await page.getByTestId('symbol-tab-SOLUSDT').click();
    await expect(page).toHaveURL(/\/trade\/SOLUSDT/);
    await page.getByTestId('symbol-tab-BTCUSDT').click();
    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await expectChartRendered(page);

    // Change margin mode (CROSS -> ISOLATED) and leverage bounds (1x -> 100x -> 5x)
    await setMarginMode(page, 'CROSS');
    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 1);
    await setLeverage(page, 100);
    await setLeverage(page, 5);

    // 25 / 50 / 75 / 100% slider monotonic quantity check
    await selectOrderType(page, 'MARKET');
    const qtyInput = page.getByTestId('order-qty-input');
    const pctQuantities: number[] = [];
    for (const pct of [25, 50, 75, 100] as const) {
      await page.getByTestId(`order-pct-${pct}`).click();
      await expect
        .poll(async () => Number(await qtyInput.inputValue()))
        .toBeGreaterThan(0);
      pctQuantities.push(Number(await qtyInput.inputValue()));
    }
    const [q25, q50, q75, q100] = pctQuantities;
    expect(q25).toBeDefined();
    expect(q50).toBeDefined();
    expect(q75).toBeDefined();
    expect(q100).toBeDefined();
    if (q25 !== undefined && q50 !== undefined && q75 !== undefined && q100 !== undefined) {
      expect(q25).toBeGreaterThan(0);
      expect(q25).toBeLessThan(q50);
      expect(q50).toBeLessThan(q75);
      expect(q75).toBeLessThan(q100);
    }

    // MARKET Long entry
    await qtyInput.fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);
    const marketOrderPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    const marketOrderRes = await marketOrderPromise;
    expect(marketOrderRes.status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();
    await expect
      .poll(async () => readAvailableBalance(page))
      .toBeLessThan(INITIAL_BALANCE_USDT - 10);

    // Orderbook click populates limit price
    await clickOrderbookPrice(page);

    // Resting BUY LIMIT at -15% below live markPrice
    const balBeforeLimit = await readAvailableBalance(page);
    const markForLimit = await getLiveMarkPrice(page, 'BTCUSDT');
    const limitPrice = formatTickPrice('BTCUSDT', markForLimit * 0.85);

    await page.getByTestId('order-price-input').fill(limitPrice);
    await qtyInput.fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);

    const limitOrderPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    const limitOrderRes = await limitOrderPromise;
    expect(limitOrderRes.status()).toBe(201);

    await page.getByTestId('tab-open-orders').click();
    const cancelBtn = page.getByTestId('cancel-order-btn').first();
    await expect(cancelBtn).toBeVisible();
    await expect
      .poll(async () => readAvailableBalance(page))
      .toBeLessThan(balBeforeLimit - 10);

    // Cancel LIMIT order and confirm available-balance restores cleanly
    const cancelResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'DELETE',
    );
    await cancelBtn.click();
    const cancelRes = await cancelResPromise;
    expect(cancelRes.status()).toBe(200);

    await expect(page.getByTestId('cancel-order-btn')).toHaveCount(0);
    await expectAvailableBalanceNear(page, balBeforeLimit, 0.05);

    // Set valid TP/SL (+8% / -5% at 5x leverage) via TpSlModal
    await page.getByTestId('tab-positions').click();
    await page.getByTestId('position-tpsl-btn-BTCUSDT').click();
    await expect(page.getByTestId('tpsl-modal-tp-input')).toBeVisible();

    const markForTpSl = await getLiveMarkPrice(page, 'BTCUSDT');
    const tpPrice = formatTickPrice('BTCUSDT', markForTpSl * 1.08);
    const slPrice = formatTickPrice('BTCUSDT', markForTpSl * 0.95);

    await page.getByTestId('tpsl-modal-tp-input').fill(tpPrice);
    await page.getByTestId('tpsl-modal-sl-input').fill(slPrice);

    const tpslResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/positions/BTCUSDT/tpsl') && res.request().method() === 'PATCH',
    );
    await page.getByTestId('tpsl-modal-confirm-btn').click();
    const tpslRes = await tpslResPromise;
    expect(tpslRes.status()).toBe(200);
    await expect(page.getByTestId('tpsl-modal-confirm-btn')).toBeHidden();

    // Reload page and confirm position, 5x leverage, and TP/SL persist from SQLite DB
    await page.reload();
    await expect(page.getByTestId('available-balance')).toBeVisible();
    await expect(page.getByTestId('leverage-btn')).toContainText('5x');
    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    const positionRow = page
      .locator('tr, [data-testid^="position-row"]')
      .filter({ has: page.getByTestId('position-close-btn-BTCUSDT') })
      .first();
    await expect(positionRow).toBeVisible();
    const normalizedRowText = (await positionRow.innerText()).replace(/,/g, '');
    expect(normalizedRowText).toContain(String(Number(tpPrice)));
    expect(normalizedRowText).toContain(String(Number(slPrice)));

    // Market close LONG position
    await closePositionMarket(page, 'BTCUSDT');
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

    // SHORT order via submit-short-btn with inline OrderForm TP/SL (tpsl-toggle, TP < mark, SL > mark at 5x)
    await selectOrderType(page, 'MARKET');
    const tpslToggle = page.getByTestId('tpsl-toggle');
    await tpslToggle.check();

    const shortMark = await getLiveMarkPrice(page, 'BTCUSDT');
    const shortTp = formatTickPrice('BTCUSDT', shortMark * 0.92);
    const shortSl = formatTickPrice('BTCUSDT', shortMark * 1.05);

    await qtyInput.fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);
    await page.getByTestId('order-tp-input').fill(shortTp);
    await page.getByTestId('order-sl-input').fill(shortSl);

    const shortOrderPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-short-btn').click();
    expect((await shortOrderPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();
    const shortRow = page
      .locator('table tbody tr')
      .filter({ has: page.getByTestId('position-close-btn-BTCUSDT') })
      .first();
    await expect(shortRow).toContainText('SHORT');
    const normalizedShortRow = (await shortRow.innerText()).replace(/,/g, '');
    expect(normalizedShortRow).toContain(String(Number(shortTp)));
    expect(normalizedShortRow).toContain(String(Number(shortSl)));

    if (await tpslToggle.isChecked()) {
      await tpslToggle.uncheck();
    }
    await closePositionMarket(page, 'BTCUSDT');
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

    // Order history & Trade history reflect executed/canceled activity (scoped to table tbody)
    await page.getByTestId('tab-order-history').click();
    const orderHistoryBody = page.locator('table tbody');
    await expect(orderHistoryBody).toBeVisible();
    await expect(
      orderHistoryBody
        .locator('tr')
        .filter({ hasText: 'BTCUSDT' })
        .filter({ hasText: 'FILLED' })
        .first(),
    ).toBeVisible();
    await expect(
      orderHistoryBody
        .locator('tr')
        .filter({ hasText: 'BTCUSDT' })
        .filter({ hasText: 'CANCELED' })
        .first(),
    ).toBeVisible();

    await page.getByTestId('tab-trade-history').click();
    const tradeHistoryBody = page.locator('table tbody');
    await expect(tradeHistoryBody).toBeVisible();
    await expect(
      tradeHistoryBody
        .locator('tr')
        .filter({ hasText: 'BTCUSDT' })
        .filter({ hasText: 'OPEN' })
        .first(),
    ).toBeVisible();
    await expect(
      tradeHistoryBody
        .locator('tr')
        .filter({ hasText: 'BTCUSDT' })
        .filter({ hasText: 'CLOSE' })
        .first(),
    ).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('TRD-02: negative & boundary trading pairs (reduceOnly 400, insufficient margin 400, marginMode 409, invalid TP/SL 400)', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, undefined);
    diagnostics.markAuthenticated();

    // 1. reduceOnly checked with no open position -> UI validation + backend 400 INVALID_ORDER
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);
    const reduceOnlyCheckbox = page.getByTestId('reduce-only-checkbox');
    await reduceOnlyCheckbox.check();

    await diagnostics.withExpectedHttpError(
      { method: 'POST', urlIncludes: '/api/orders', status: 400 },
      async () => {
        const maybeResPromise = page
          .waitForResponse(
            (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
            { timeout: 1200 },
          )
          .catch(() => null);
        await page.getByTestId('submit-long-btn').click();
        const res = await maybeResPromise;
        if (res !== null) {
          expect(res.status()).toBe(400);
          const body = (await res.json()) as ApiErrorPayload;
          expect(body.error?.code).toBe('INVALID_ORDER');
        }
        await expect(getErrorFeedbackLocator(page)).toBeVisible();
        await expect(page.getByTestId('order-form-error')).toContainText(/청산|Reduce-Only/i);
        await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

        // Verify backend 400 INVALID_ORDER contract directly
        const apiRes = await page.request.post('/api/orders', {
          data: {
            symbol: 'BTCUSDT',
            side: 'BUY',
            type: 'MARKET',
            marginMode: 'ISOLATED',
            leverage: 10,
            quantity: Number(SYMBOL_E2E_SPECS.BTCUSDT.safeQty),
            reduceOnly: true,
          },
        });
        expect(apiRes.status()).toBe(400);
        const apiBody = (await apiRes.json()) as ApiErrorPayload;
        expect(apiBody.error?.code).toBe('INVALID_ORDER');
      },
    );
    await reduceOnlyCheckbox.uncheck();

    // 2. Oversized quantity / insufficient margin -> UI validation + backend 400 INSUFFICIENT_MARGIN
    await page.getByTestId('order-qty-input').fill('10');
    const longSubmitBtn = page.getByTestId('submit-long-btn');
    await diagnostics.withExpectedHttpError(
      { method: 'POST', urlIncludes: '/api/orders', status: 400 },
      async () => {
        if (await longSubmitBtn.isEnabled()) {
          const maybeResPromise = page
            .waitForResponse(
              (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
              { timeout: 1200 },
            )
            .catch(() => null);
          await longSubmitBtn.click();
          const res = await maybeResPromise;
          if (res !== null) {
            expect(res.status()).toBe(400);
            const body = (await res.json()) as ApiErrorPayload;
            expect(body.error?.code).toBe('INSUFFICIENT_MARGIN');
          }
        }
        await expect(getErrorFeedbackLocator(page)).toBeVisible();
        await expect(page.getByTestId('order-form-error')).toContainText(/부족|Insufficient/i);
        await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

        // Verify backend 400 INSUFFICIENT_MARGIN contract directly
        const apiRes = await page.request.post('/api/orders', {
          data: {
            symbol: 'BTCUSDT',
            side: 'BUY',
            type: 'MARKET',
            marginMode: 'ISOLATED',
            leverage: 10,
            quantity: 10,
            reduceOnly: false,
          },
        });
        expect(apiRes.status()).toBe(400);
        const apiBody = (await apiRes.json()) as ApiErrorPayload;
        expect(apiBody.error?.code).toBe('INSUFFICIENT_MARGIN');
      },
    );

    // 3. Open ISOLATED position, then attempt marginMode -> CROSS (409 POSITION_EXISTS)
    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 5);
    await page.getByTestId('order-qty-input').fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);
    const openPosResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPosResPromise).status()).toBe(201);
    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    await diagnostics.withExpectedHttpError(
      { method: 'PATCH', urlIncludes: '/api/account/preferences', status: 409 },
      async () => {
        const marginBtn = page.getByTestId('margin-mode-btn');
        await marginBtn.click();
        const explicitCross = page.getByTestId('margin-mode-CROSS');
        const fallbackCross = page
          .getByRole('button', { name: /교차|Cross/i })
          .filter({ hasNot: marginBtn })
          .first();
        const crossOption = (await explicitCross.isVisible({ timeout: 1500 }).catch(() => false))
          ? explicitCross
          : fallbackCross;
        await expect(crossOption).toBeVisible({ timeout: 1500 });

        const prefResPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/account/preferences') && res.request().method() === 'PATCH',
        );
        await crossOption.click();
        const prefRes = await prefResPromise;
        expect(prefRes.status()).toBe(409);
        const body = (await prefRes.json()) as ApiErrorPayload;
        expect(body.error?.code).toBe('POSITION_EXISTS');
        await expect(
          page.getByTestId('toast-error').or(page.getByTestId('order-form-error')).first(),
        ).toBeVisible();
        await expect(getErrorFeedbackLocator(page)).toBeVisible();
        await expect(marginBtn).toContainText(/격리|Isolated/i);
      },
    );

    // 4. Invalid TP/SL on open LONG position (TP <= markPrice & SL >= markPrice) -> UI validation + backend 400 INVALID_TPSL
    const markNow = await getLiveMarkPrice(page, 'BTCUSDT');
    await page.getByTestId('position-tpsl-btn-BTCUSDT').click();
    const tpslModal = page.getByTestId('tpsl-modal');
    await expect(tpslModal).toBeVisible();
    await expect(page.getByTestId('tpsl-modal-tp-input')).toBeVisible();

    const badTpPrice = formatTickPrice('BTCUSDT', markNow * 0.9);
    const badSlPrice = formatTickPrice('BTCUSDT', markNow * 1.05);
    await page.getByTestId('tpsl-modal-tp-input').fill(badTpPrice);
    await page.getByTestId('tpsl-modal-sl-input').fill(badSlPrice);

    await diagnostics.withExpectedHttpError(
      { method: 'PATCH', urlIncludes: '/api/positions/BTCUSDT/tpsl', status: 400 },
      async () => {
        const maybeTpslFailPromise = page
          .waitForResponse(
            (res) =>
              res.url().includes('/api/positions/BTCUSDT/tpsl') &&
              res.request().method() === 'PATCH',
            { timeout: 1200 },
          )
          .catch(() => null);
        await page.getByTestId('tpsl-modal-confirm-btn').click();
        const tpslFailRes = await maybeTpslFailPromise;
        if (tpslFailRes !== null) {
          expect(tpslFailRes.status()).toBe(400);
          const body = (await tpslFailRes.json()) as ApiErrorPayload;
          expect(body.error?.code).toBe('INVALID_TPSL');
        }
        await expect(tpslModal).toBeVisible();
        await expect(getErrorFeedbackLocator(page, tpslModal)).toBeVisible();

        // Verify backend 400 INVALID_TPSL contract directly
        const apiRes = await page.request.patch('/api/positions/BTCUSDT/tpsl', {
          data: {
            takeProfitPrice: Number(badTpPrice),
            stopLossPrice: Number(badSlPrice),
          },
        });
        expect(apiRes.status()).toBe(400);
        const apiBody = (await apiRes.json()) as ApiErrorPayload;
        expect(apiBody.error?.code).toBe('INVALID_TPSL');
      },
    );

    // Dismiss TP/SL modal, verify TP/SL remained unset, then close position cleanly
    if (await page.getByTestId('tpsl-modal-confirm-btn').isVisible().catch(() => false)) {
      const cancelModalBtn = tpslModal
        .locator('button')
        .filter({ hasText: /취소|닫기|Cancel|Close/i })
        .first();
      if (await cancelModalBtn.isVisible().catch(() => false)) {
        await cancelModalBtn.click();
      } else {
        await page.keyboard.press('Escape');
      }
      await expect(page.getByTestId('tpsl-modal-confirm-btn')).toBeHidden();
    }

    const posRowAfterFail = page
      .locator('table tbody tr')
      .filter({ has: page.getByTestId('position-close-btn-BTCUSDT') })
      .first();
    await expect(posRowAfterFail).toContainText(/TP:\s*-/);
    await expect(posRowAfterFail).toContainText(/SL:\s*-/);

    await closePositionMarket(page, 'BTCUSDT');
    diagnostics.assertNoUnexpectedErrors();
  });

  test('TRD-03: multi-symbol isolation (BTCUSDT ISOLATED + ETHUSDT CROSS 20x) & cancel-all preserves position', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, undefined);
    diagnostics.markAuthenticated();

    // Open ISOLATED position on BTCUSDT
    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);
    const btcOrderPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await btcOrderPromise).status()).toBe(201);
    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    // Switch to ETHUSDT, configure CROSS 20x, and place resting BUY LIMIT at -15%
    await page.getByTestId('symbol-tab-ETHUSDT').click();
    await expect(page).toHaveURL(/\/trade\/ETHUSDT/);
    await setMarginMode(page, 'CROSS');
    await setLeverage(page, 20);

    const ethMark = await getLiveMarkPrice(page, 'ETHUSDT');
    await selectOrderType(page, 'LIMIT');
    await page
      .getByTestId('order-price-input')
      .fill(formatTickPrice('ETHUSDT', ethMark * 0.85));
    await page.getByTestId('order-qty-input').fill(SYMBOL_E2E_SPECS.ETHUSDT.safeQty);

    const ethLimitPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await ethLimitPromise).status()).toBe(201);

    await page.getByTestId('tab-open-orders').click();
    await expect(page.getByTestId('cancel-order-btn').first()).toBeVisible();

    // Cancel-all orders clears open orders
    const cancelAllBtn = page.getByTestId('cancel-all-orders-btn');
    await expect(cancelAllBtn).toBeVisible();
    const cancelAllPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'DELETE',
    );
    await cancelAllBtn.click();
    const confirmCancelAll = page
      .locator('[role="dialog"] button')
      .filter({ hasText: /확인|전체\s*취소|Confirm/i })
      .first();
    if (await confirmCancelAll.isVisible({ timeout: 300 }).catch(() => false)) {
      await confirmCancelAll.click();
    }
    expect((await cancelAllPromise).status()).toBe(200);
    await expect(page.getByTestId('cancel-order-btn')).toHaveCount(0);

    // BTCUSDT ISOLATED position remains untouched
    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    // Switch back to BTCUSDT and verify per-symbol ISOLATED preference preserved
    await page.getByTestId('symbol-tab-BTCUSDT').click();
    await expect(page.getByTestId('margin-mode-btn')).toContainText(/격리|Isolated/i);
    await expect(page.getByTestId('leverage-btn')).toContainText('10x');

    await closePositionMarket(page, 'BTCUSDT');
    diagnostics.assertNoUnexpectedErrors();
  });

  test('TRD-04: #5 open-position effective leverage, % slider, 409 POSITION_EXISTS & #11.1 API 404 format', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, undefined);
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 5);
    await selectOrderType(page, 'MARKET');

    const qtyInput = page.getByTestId('order-qty-input');
    await qtyInput.fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);
    const openPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();
    await expect(page.getByTestId('leverage-btn')).toContainText('5x');

    // % slider calculates quantity using 5x effective leverage (distinct from default 10x)
    const avail = await readAvailableBalance(page);
    const mark = await getLiveMarkPrice(page, 'BTCUSDT');
    await page.getByTestId('order-pct-25').click();
    await expect
      .poll(async () => Number(await qtyInput.inputValue()))
      .toBeGreaterThan(0);
    const qty25 = Number(await qtyInput.inputValue());

    const { stepSize, qtyDecimals } = SYMBOL_E2E_SPECS.BTCUSDT;
    const usable = avail * 0.25;
    const expected5x = Number(
      (
        Math.floor(usable / (mark * (1 / 5 + TAKER_FEE_RATE)) / stepSize + 1e-9) *
        stepSize
      ).toFixed(qtyDecimals),
    );
    const expected10x = Number(
      (
        Math.floor(usable / (mark * (1 / 10 + TAKER_FEE_RATE)) / stepSize + 1e-9) *
        stepSize
      ).toFixed(qtyDecimals),
    );
    expect(Math.abs(qty25 - expected5x)).toBeLessThanOrEqual(stepSize + 1e-9);
    expect(qty25).toBeLessThan(expected10x * 0.75);

    // Live leverage change (5x -> 20x) while position is open -> 200 OK, updates slider & badge, preserves isolatedMargin
    await page.getByTestId('leverage-btn').click();
    const leverageModal = page.getByTestId('leverage-modal');
    await expect(leverageModal).toBeVisible();
    await page.getByTestId('leverage-input').fill('20');
    await expect(page.getByTestId('leverage-preview')).toBeVisible();

    const levPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/account/preferences') &&
        res.request().method() === 'PATCH',
    );
    await page.getByTestId('leverage-confirm-btn').click();
    const levRes = await levPromise;
    expect(levRes.status()).toBe(200);
    await expect(leverageModal).toBeHidden();
    await expect(page.getByTestId('leverage-btn')).toContainText('20x');
    await expect(page.getByTestId('position-leverage-btn-BTCUSDT')).toContainText('20x');

    // % slider now calculates using updated 20x effective leverage (larger than 10x)
    await qtyInput.fill('');
    await page.getByTestId('order-pct-25').click();
    await expect
      .poll(async () => Number(await qtyInput.inputValue()))
      .toBeGreaterThan(expected10x * 1.5);

    // Changing marginMode (ISOLATED -> CROSS) while position is open still returns 409 POSITION_EXISTS
    await diagnostics.withExpectedHttpError(
      { method: 'PATCH', urlIncludes: '/api/account/preferences', status: 409 },
      async () => {
        await page.getByTestId('margin-mode-btn').click();
        const prefPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/api/account/preferences') &&
            res.request().method() === 'PATCH',
        );
        await page.getByTestId('margin-mode-CROSS').click();
        const prefRes = await prefPromise;
        expect(prefRes.status()).toBe(409);
        const prefBody = (await prefRes.json()) as ApiErrorPayload;
        expect(prefBody.error?.code).toBe('POSITION_EXISTS');
        await expect(page.getByTestId('toast-error').first()).toBeVisible();
      },
    );

    // #11.1 Unknown /api/* returns unified 404 NOT_FOUND envelope; non-API SPA route redirects
    const notFoundRes = await page.request.get('/api/e2e-nonexistent-route');
    expect(notFoundRes.status()).toBe(404);
    const notFoundBody = (await notFoundRes.json()) as ApiErrorPayload;
    expect(notFoundBody.error?.code).toBe('NOT_FOUND');
    expect(typeof notFoundBody.error?.message).toBe('string');
    expect((notFoundBody.error?.message ?? '').trim().length).toBeGreaterThan(0);

    await closePositionMarket(page, 'BTCUSDT');

    await page.goto('/e2e-nonexistent-spa-page');
    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await expect(page.getByTestId('available-balance')).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('TRD-05: #11.4 TpSlModal live mark price + #11.2 closing non-reduceOnly w/ TP/SL rejected vs flip allowed', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, undefined);
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'MARKET');

    await page.getByTestId('order-qty-input').fill('0.02');
    const openPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    // #11.4 TpSlModal updates markPrice live without clearing typed TP/SL inputs
    await page.getByTestId('position-tpsl-btn-BTCUSDT').click();
    const tpslModal = page.getByTestId('tpsl-modal');
    await expect(tpslModal).toBeVisible();
    await expect(tpslModal).toContainText('95,000.0');

    const modalTpInput = page.getByTestId('tpsl-modal-tp-input');
    const modalSlInput = page.getByTestId('tpsl-modal-sl-input');
    await modalTpInput.fill('99000.0');
    await modalSlInput.fill('92000.0');

    await setMockPrice(page, 'BTCUSDT', 96_250);
    await expect(tpslModal).toContainText('96,250.0');
    await expect(modalTpInput).toHaveValue('99000.0');
    await expect(modalSlInput).toHaveValue('92000.0');

    // Validation runs against live mark price (95500.0 > old 95000, <= live 96250)
    await modalTpInput.fill('95500.0');
    await diagnostics.withExpectedHttpError(
      { method: 'PATCH', urlIncludes: '/api/positions/BTCUSDT/tpsl', status: 400 },
      async () => {
        const maybePatchPromise = page
          .waitForResponse(
            (res) =>
              res.url().includes('/api/positions/BTCUSDT/tpsl') &&
              res.request().method() === 'PATCH',
            { timeout: 1000 },
          )
          .catch(() => null);
        await page.getByTestId('tpsl-modal-confirm-btn').click();
        const patchRes = await maybePatchPromise;
        if (patchRes !== null) {
          expect(patchRes.status()).toBe(400);
        }
        await expect(tpslModal).toBeVisible();
        await expect(getErrorFeedbackLocator(page, tpslModal)).toBeVisible();
      },
    );

    await tpslModal.getByRole('button', { name: /취소|닫기/ }).first().click();
    await expect(tpslModal).toBeHidden();
    await resetMockPrices(page);
    await expect.poll(() => getLiveMarkPrice(page, 'BTCUSDT')).toBe(95_000);

    // #11.2 Non-reduceOnly reducing/closing order (0.01 <= 0.02) with TP/SL is rejected
    const reduceOnlyCheckbox = page.getByTestId('reduce-only-checkbox');
    if (await reduceOnlyCheckbox.isChecked()) {
      await reduceOnlyCheckbox.uncheck();
    }
    const tpslToggle = page.getByTestId('tpsl-toggle');
    await tpslToggle.check();

    const shortTp = formatTickPrice('BTCUSDT', 95_000 * 0.92);
    const shortSl = formatTickPrice('BTCUSDT', 95_000 * 1.05);
    await page.getByTestId('order-qty-input').fill('0.01');
    await page.getByTestId('order-tp-input').fill(shortTp);
    await page.getByTestId('order-sl-input').fill(shortSl);

    await diagnostics.withExpectedHttpError(
      { method: 'POST', urlIncludes: '/api/orders', status: 400 },
      async () => {
        const maybeOrderPromise = page
          .waitForResponse(
            (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
            { timeout: 1200 },
          )
          .catch(() => null);
        await page.getByTestId('submit-short-btn').click();
        const orderRes = await maybeOrderPromise;
        if (orderRes !== null) {
          expect(orderRes.status()).toBe(400);
          const body = (await orderRes.json()) as ApiErrorPayload;
          expect(body.error?.code).toBe('INVALID_ORDER');
        }
        await expect(page.getByTestId('order-form-error')).toBeVisible();
        await expect(getErrorFeedbackLocator(page)).toBeVisible();

        const apiRes = await page.request.post('/api/orders', {
          data: {
            symbol: 'BTCUSDT',
            side: 'SELL',
            type: 'MARKET',
            marginMode: 'ISOLATED',
            leverage: 10,
            quantity: 0.01,
            reduceOnly: false,
            takeProfitPrice: Number(shortTp),
            stopLossPrice: Number(shortSl),
          },
        });
        expect(apiRes.status()).toBe(400);
        const apiBody = (await apiRes.json()) as ApiErrorPayload;
        expect(apiBody.error?.code).toBe('INVALID_ORDER');
      },
    );

    const longRow = page
      .locator('table tbody tr')
      .filter({ has: page.getByTestId('position-close-btn-BTCUSDT') })
      .first();
    await expect(longRow).toBeVisible();
    await expect(longRow).toContainText('LONG');
    await expect(longRow).toContainText('0.020');

    // #11.2 Flipping order (0.03 > 0.02) with SHORT TP/SL succeeds
    await page.getByTestId('order-qty-input').fill('0.03');
    await page.getByTestId('order-tp-input').fill(shortTp);
    await page.getByTestId('order-sl-input').fill(shortSl);
    const flipPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-short-btn').click();
    expect((await flipPromise).status()).toBe(201);

    const flippedRow = page
      .locator('table tbody tr')
      .filter({ has: page.getByTestId('position-close-btn-BTCUSDT') })
      .first();
    await expect(flippedRow).toContainText('SHORT');
    await expect(flippedRow).toContainText('0.010');
    const normalizedFlipped = (await flippedRow.innerText()).replace(/,/g, '');
    expect(normalizedFlipped).toContain(String(Number(shortTp)));
    expect(normalizedFlipped).toContain(String(Number(shortSl)));

    if (await tpslToggle.isChecked()) {
      await tpslToggle.uncheck();
    }
    await closePositionMarket(page, 'BTCUSDT');
    diagnostics.assertNoUnexpectedErrors();
  });

  test('TRD-07: same-side ADD updates weighted entryPrice & quantity and reduceOnly PARTIAL_CLOSE records realized PnL + TradeHistory actions', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, undefined);
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'MARKET');

    // 1. OPEN 0.1 BTC LONG @ 95,000
    const qtyInput = page.getByTestId('order-qty-input');
    await qtyInput.fill('0.1');
    const openPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    const posRow = page
      .locator('table tbody tr')
      .filter({ has: page.getByTestId('position-close-btn-BTCUSDT') })
      .first();
    await expect(posRow).toBeVisible();
    await expect(posRow).toContainText('0.100 BTC');

    // 2. Move markPrice to 97,000 and ADD 0.1 BTC LONG -> qty 0.200, weighted entry 96,000.0
    await setMockPrice(page, 'BTCUSDT', 97_000);
    await expect(posRow).toContainText('97,000.0');

    await qtyInput.fill('0.1');
    const addPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await addPromise).status()).toBe(201);

    await expect(posRow).toContainText('0.200 BTC');
    await expect(posRow).toContainText('96,000.0');

    // 3. Move markPrice to 98,000 and reduceOnly PARTIAL_CLOSE 50% (0.100 BTC) -> realized PnL +200.00
    await setMockPrice(page, 'BTCUSDT', 98_000);
    await expect(posRow).toContainText('98,000.0');

    const reduceOnlyCheckbox = page.getByTestId('reduce-only-checkbox');
    await reduceOnlyCheckbox.check();
    await page.getByTestId('order-pct-50').click();
    await expect(qtyInput).toHaveValue('0.100');

    const partialPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-short-btn').click();
    expect((await partialPromise).status()).toBe(201);

    await expect(posRow).toContainText('0.100 BTC');

    // 4. Verify OPEN, ADD, and PARTIAL_CLOSE rows in TradeHistoryTable
    await page.getByTestId('tab-trade-history').click();
    const tradeBody = page.locator('table tbody');
    await expect(
      tradeBody.locator('tr').filter({ hasText: 'BTCUSDT' }).filter({ hasText: '(OPEN)' }).first(),
    ).toBeVisible();
    await expect(
      tradeBody.locator('tr').filter({ hasText: 'BTCUSDT' }).filter({ hasText: '(ADD)' }).first(),
    ).toBeVisible();
    const partialRow = tradeBody
      .locator('tr')
      .filter({ hasText: 'BTCUSDT' })
      .filter({ hasText: '(PARTIAL_CLOSE)' })
      .first();
    await expect(partialRow).toBeVisible();
    await expect(partialRow).toContainText('+200.00');

    await reduceOnlyCheckbox.uncheck();
    await page.getByTestId('tab-positions').click();
    await closePositionMarket(page, 'BTCUSDT');

    diagnostics.assertNoUnexpectedErrors();
  });

  test('TRD-08: Adjust Isolated Margin (±), live leverage badge adjustment, partial Market close (50%), and resting Limit close auto-fill', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, undefined);
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'MARKET');

    // Open ISOLATED 10x LONG 0.2 BTC @ 95,000 (IM = 1,900)
    await page.getByTestId('order-qty-input').fill('0.2');
    const openPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-margin-btn-BTCUSDT')).toBeVisible();
    const availAfterOpen = await readAvailableBalance(page);

    // 1. Add +500 USDT to ISOLATED margin -> availableBalance drops by 500
    await page.getByTestId('position-margin-btn-BTCUSDT').click();
    await expect(page.getByTestId('adjust-margin-modal')).toBeVisible();
    await page.getByTestId('margin-amount-input').fill('500');
    const addMarginPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/positions/BTCUSDT/margin') &&
        res.request().method() === 'PATCH',
    );
    await page.getByTestId('margin-confirm-btn').click();
    expect((await addMarginPromise).status()).toBe(200);
    await expect(page.getByTestId('adjust-margin-modal')).toBeHidden();
    await expectAvailableBalanceNear(page, availAfterOpen - 500, 0.1);

    // 2. Raise leverage 10x -> 20x from PositionsTable leverage badge (preserves 2,400 margin)
    await page.getByTestId('position-leverage-btn-BTCUSDT').click();
    await expect(page.getByTestId('leverage-modal')).toBeVisible();
    await page.getByTestId('leverage-input').fill('20');
    const levPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/account/preferences') &&
        res.request().method() === 'PATCH',
    );
    await page.getByTestId('leverage-confirm-btn').click();
    expect((await levPromise).status()).toBe(200);
    await expect(page.getByTestId('leverage-modal')).toBeHidden();
    await expect(page.getByTestId('position-leverage-btn-BTCUSDT')).toContainText('20x');

    // 3. Remove 1,000 USDT margin (excess unlocked by +500 add and 10x->20x raise) -> avail rises +1,000
    await page.getByTestId('position-margin-btn-BTCUSDT').click();
    await page.getByTestId('margin-action-REMOVE').click();
    await page.getByTestId('margin-amount-input').fill('1000');
    const remMarginPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/positions/BTCUSDT/margin') &&
        res.request().method() === 'PATCH',
    );
    await page.getByTestId('margin-confirm-btn').click();
    expect((await remMarginPromise).status()).toBe(200);
    await expect(page.getByTestId('adjust-margin-modal')).toBeHidden();
    await expectAvailableBalanceNear(page, availAfterOpen + 500, 0.1);

    // 4. Partial Market close 50% (0.1 BTC) via ClosePositionModal
    await page.getByTestId('position-partial-close-btn-BTCUSDT').click();
    await expect(page.getByTestId('close-position-modal')).toBeVisible();
    await page.getByTestId('close-pct-50').click();
    await expect(page.getByTestId('close-qty-input')).toHaveValue('0.100');
    const partClosePromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/positions/BTCUSDT/close') &&
        res.request().method() === 'POST',
    );
    await page.getByTestId('close-confirm-btn').click();
    expect((await partClosePromise).status()).toBe(200);
    await expect(page.getByTestId('close-position-modal')).toBeHidden();

    const posRow = page
      .locator('table tbody tr')
      .filter({ has: page.getByTestId('position-close-btn-BTCUSDT') })
      .first();
    await expect(posRow).toContainText('0.100 BTC');

    // 5. Resting Limit close for remaining 100% (0.1 BTC) @ 96,500 via ClosePositionModal
    await page.getByTestId('position-partial-close-btn-BTCUSDT').click();
    await page.getByTestId('close-mode-LIMIT').click();
    await page.getByTestId('close-price-input').fill(formatTickPrice('BTCUSDT', 96_500));
    await page.getByTestId('close-pct-100').click();
    const limitClosePromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('close-confirm-btn').click();
    expect((await limitClosePromise).status()).toBe(201);
    await expect(page.getByTestId('close-position-modal')).toBeHidden();

    await page.getByTestId('tab-open-orders').click();
    await expect(page.getByTestId('cancel-order-btn')).toHaveCount(1);

    // Inject markPrice rally to 96,500 -> resting reduceOnly Limit auto-fills and closes position
    await setMockPrice(page, 'BTCUSDT', 96_500);
    await expect(page.getByTestId('cancel-order-btn')).toHaveCount(0);
    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

    diagnostics.assertNoUnexpectedErrors();
  });
});

test.describe('Chart Local Time Axis (Asia/Seoul)', () => {
  test.use({ timezoneId: 'Asia/Seoul' });

  test('TRD-06: #8 candle chart & legend render Asia/Seoul local time across crosshair hover and interval switch', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    const klines15mResPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/market/klines') &&
        res.url().includes('interval=15m') &&
        res.request().method() === 'GET',
    );
    await page.goto('/trade/BTCUSDT');
    await expectChartRendered(page);

    const klines15mRes = await klines15mResPromise;
    expect(klines15mRes.status()).toBe(200);
    const klines15m = (await klines15mRes.json()) as KlineApiPayload;
    expect(klines15m.candles.length).toBeGreaterThan(10);
    const latest15m = klines15m.candles[klines15m.candles.length - 1];
    if (!latest15m) {
      throw new Error('Missing latest 15m candle');
    }

    const legend = page.getByTestId('chart-candle-legend');
    await expect(legend).toBeVisible();
    const latest15mKst = formatTimestampInOffset(latest15m.time, 9 * 60);
    const latest15mUtc = formatTimestampInOffset(latest15m.time, 0);
    await expect(legend).toContainText(latest15mKst);
    await expect(legend).not.toContainText(latest15mUtc);

    const chartCanvases = page.locator('[data-testid="futures-chart-container"] canvas');
    await expect
      .poll(async () => chartCanvases.count())
      .toBeGreaterThanOrEqual(2);

    const count = await chartCanvases.count();
    let plotBox: { x: number; y: number; width: number; height: number } | null = null;
    let maxArea = 0;
    for (let i = 0; i < count; i += 1) {
      const box = await chartCanvases.nth(i).boundingBox();
      expect(box).not.toBeNull();
      if (box) {
        expect(box.width).toBeGreaterThan(0);
        expect(box.height).toBeGreaterThan(0);
        const area = box.width * box.height;
        if (area > maxArea) {
          maxArea = area;
          plotBox = box;
        }
      }
    }
    expect(plotBox).not.toBeNull();

    const klines1mResPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/market/klines') &&
        res.url().includes('interval=1m') &&
        res.request().method() === 'GET',
    );
    await page.getByTestId('interval-btn-1m').click();
    const klines1mRes = await klines1mResPromise;
    expect(klines1mRes.status()).toBe(200);
    const klines1m = (await klines1mRes.json()) as KlineApiPayload;
    expect(klines1m.candles.length).toBeGreaterThan(10);
    const latest1m = klines1m.candles[klines1m.candles.length - 1];
    if (!latest1m) {
      throw new Error('Missing latest 1m candle');
    }

    const latest1mKst = formatTimestampInOffset(latest1m.time, 9 * 60);
    const latest1mUtc = formatTimestampInOffset(latest1m.time, 0);
    await expect(legend).toBeVisible();
    await expect(legend).toContainText(latest1mKst);
    await expect(legend).not.toContainText(latest1mUtc);

    const earlierKstSet = new Set(
      klines1m.candles
        .slice(0, -1)
        .map((c) => formatTimestampInOffset(c.time, 9 * 60)),
    );
    if (plotBox) {
      await page.mouse.move(
        plotBox.x + plotBox.width * 0.35,
        plotBox.y + plotBox.height * 0.45,
        { steps: 5 },
      );
      await expect
        .poll(async () => {
          const text = await legend.innerText();
          const match = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.exec(text);
          return match !== null && earlierKstSet.has(match[0]);
        })
        .toBe(true);
    }

    const klines1hResPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/market/klines') &&
        res.url().includes('interval=1h') &&
        res.request().method() === 'GET',
    );
    await page.getByTestId('interval-btn-1h').click();
    const klines1hRes = await klines1hResPromise;
    expect(klines1hRes.status()).toBe(200);
    const klines1h = (await klines1hRes.json()) as KlineApiPayload;
    const latest1h = klines1h.candles[klines1h.candles.length - 1];
    if (!latest1h) {
      throw new Error('Missing latest 1h candle');
    }

    const latest1hKst = formatTimestampInOffset(latest1h.time, 9 * 60);
    const latest1hUtc = formatTimestampInOffset(latest1h.time, 0);
    await expect(legend).toContainText(latest1hKst);
    await expect(legend).not.toContainText(latest1hUtc);

    diagnostics.assertNoUnexpectedErrors();
  });
});
