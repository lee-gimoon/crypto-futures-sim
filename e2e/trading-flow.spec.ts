import { expect, test } from '@playwright/test';
import {
  INITIAL_BALANCE_USDT,
  SYMBOL_E2E_SPECS,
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
} from './helpers';

interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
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
});
