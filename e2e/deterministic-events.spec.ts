import { expect, test } from '@playwright/test';
import {
  INITIAL_BALANCE_USDT,
  attachDiagnostics,
  createUniqueUser,
  expectAvailableBalanceNear,
  formatTickPrice,
  readAvailableBalance,
  registerViaUi,
  resetMockPrices,
  selectOrderType,
  setLeverage,
  setMarginMode,
  setMockFundingRate,
  setMockPrice,
  triggerMockFunding,
} from './helpers';

test.describe('Deterministic Live-Tick Events (LIMIT Fill, TP/SL Trigger, Liquidation)', () => {
  test.beforeEach(async ({ page }) => {
    await resetMockPrices(page);
  });

  test.afterEach(async ({ page }) => {
    await resetMockPrices(page);
  });

  test('DET-01: resting BUY LIMIT auto-fills via injected markPrice tick and updates UI over WebSocket', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('det1'));
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'LIMIT');

    const limitPrice = formatTickPrice('BTCUSDT', 93_000);
    await page.getByTestId('order-price-input').fill(limitPrice);
    await page.getByTestId('order-qty-input').fill('0.05');

    const limitResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await limitResPromise).status()).toBe(201);

    await page.getByTestId('tab-open-orders').click();
    await expect(page.getByTestId('cancel-order-btn')).toHaveCount(1);
    await expect
      .poll(async () => readAvailableBalance(page))
      .toBeLessThan(INITIAL_BALANCE_USDT - 400);

    // Inject markPrice drop to resting LIMIT price -> triggers Maker auto-fill + WS USER_EVENT
    await setMockPrice(page, 'BTCUSDT', 93_000);

    await expect(
      page.getByTestId('toast-info').filter({ hasText: '지정가 주문 체결' }).first(),
    ).toBeVisible();
    await expect(page.getByTestId('cancel-order-btn')).toHaveCount(0);

    await page.getByTestId('tab-positions').click();
    const btcCloseBtn = page.getByTestId('position-close-btn-BTCUSDT');
    await expect(btcCloseBtn).toBeVisible();

    const posRow = page
      .locator('table tbody tr')
      .filter({ has: btcCloseBtn })
      .first();
    await expect(posRow).toContainText('LONG');
    expect((await posRow.innerText()).replace(/,/g, '')).toContain('93000');

    diagnostics.assertNoUnexpectedErrors();
  });

  test('DET-02: TP/SL auto-triggers via injected markPrice tick, closes position & credits realized PnL', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('det2'));
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'MARKET');

    await page.getByTestId('order-qty-input').fill('0.1');
    await page.getByTestId('tpsl-toggle').check();
    await page.getByTestId('order-tp-input').fill(formatTickPrice('BTCUSDT', 97_000));
    await page.getByTestId('order-sl-input').fill(formatTickPrice('BTCUSDT', 93_000));

    const openPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    // Rally markPrice to TP target 97,000 -> triggers TP OCO close (+200 gross minus Taker fees)
    await setMockPrice(page, 'BTCUSDT', 97_000);

    await expect(page.getByTestId('toast-success').first()).toBeVisible();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);
    await expectAvailableBalanceNear(page, 10_190.4, 0.5);

    await page.getByTestId('tab-trade-history').click();
    await expect(
      page
        .locator('table tbody tr')
        .filter({ hasText: 'BTCUSDT' })
        .filter({ hasText: 'CLOSE' })
        .first(),
    ).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('DET-03: ISOLATED liquidation triggers via injected crash tick while preserving other symbol position', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('det3'));
    diagnostics.markAuthenticated();

    // 1. Open safe ISOLATED ETHUSDT position (10x, 0.1 ETH -> IM = 34 USDT)
    await page.getByTestId('symbol-tab-ETHUSDT').click();
    await expect(page).toHaveURL(/\/trade\/ETHUSDT/);
    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill('0.1');

    const ethOpenPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await ethOpenPromise).status()).toBe(201);

    // 2. Open high-leverage 100x ISOLATED BTCUSDT position (0.5 BTC -> IM = 475 USDT)
    await page.getByTestId('symbol-tab-BTCUSDT').click();
    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 100);
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill('0.5');

    const btcOpenPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await btcOpenPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-ETHUSDT')).toBeVisible();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    // 3. Crash BTCUSDT past isolated liquidation price (~94,427)
    await setMockPrice(page, 'BTCUSDT', 85_000);

    await expect(page.getByTestId('toast-error').first()).toBeVisible();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);
    // ETHUSDT isolated position must remain intact
    await expect(page.getByTestId('position-close-btn-ETHUSDT')).toBeVisible();

    await page.getByTestId('tab-trade-history').click();
    await expect(
      page
        .locator('table tbody tr')
        .filter({ hasText: 'BTCUSDT' })
        .filter({ hasText: 'LIQUIDATION' })
        .first(),
    ).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('DET-04: STOP_MARKET SL auto-triggers via injected markPrice gap, emits toast-warning, closes position & records CLOSE trade', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('det4'));
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'MARKET');

    await page.getByTestId('order-qty-input').fill('0.1');
    await page.getByTestId('tpsl-toggle').check();
    await page.getByTestId('order-tp-input').fill(formatTickPrice('BTCUSDT', 97_000));
    await page.getByTestId('order-sl-input').fill(formatTickPrice('BTCUSDT', 93_000));

    const openPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    // Gap markPrice below SL 93,000 -> triggers STOP_MARKET SL @ 92,500 (-250 gross minus Taker fees)
    await setMockPrice(page, 'BTCUSDT', 92_500);

    await expect(
      page.getByTestId('toast-warning').filter({ hasText: '손절(SL) 트리거 체결' }).first(),
    ).toBeVisible();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

    await page.getByTestId('tab-trade-history').click();
    const closeRow = page
      .locator('table tbody tr')
      .filter({ hasText: 'BTCUSDT' })
      .filter({ hasText: 'CLOSE' })
      .first();
    await expect(closeRow).toBeVisible();
    expect((await closeRow.innerText()).replace(/,/g, '')).toContain('92500');

    diagnostics.assertNoUnexpectedErrors();
  });

  test('DET-05: Funding fee settles over WebSocket, updates balance/toast/Funding History tab, and reflects on Portfolio & Ledger', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('det5'));
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 10);
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill('0.1');

    const openPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPromise).status()).toBe(201);

    // Set positive funding rate (+0.1000%) and verify live Est. Funding on PositionsTable (-9.5000 USDT)
    await setMockFundingRate(page, 'BTCUSDT', 0.001);
    await page.getByTestId('tab-positions').click();
    const estCell = page.getByTestId('position-est-funding-BTCUSDT');
    await expect(estCell).toBeVisible();
    await expect(estCell).toContainText('-9.5000 USDT');

    const balBeforeFunding = await readAvailableBalance(page);

    // Trigger deterministic funding settlement -> LONG pays 9.5 USDT from available balance
    const settleResult = await triggerMockFunding(page, {
      symbol: 'BTCUSDT',
      fundingRate: 0.001,
    });
    expect(settleResult.settledCount).toBeGreaterThanOrEqual(1);
    expect(settleResult.liquidatedCount).toBe(0);

    await expect(
      page.getByTestId('toast-info').filter({ hasText: '펀딩비 정산 완료' }).first(),
    ).toBeVisible();
    await expectAvailableBalanceNear(page, balBeforeFunding - 9.5, 0.05);

    // Verify Funding History tab on TradePage
    await page.getByTestId('tab-funding-history').click();
    const tradeFundingRow = page.getByTestId('funding-history-row').first();
    await expect(tradeFundingRow).toBeVisible();
    await expect(tradeFundingRow).toContainText('BTCUSDT');
    await expect(tradeFundingRow).toContainText('-9.5000 USDT');

    // Navigate to PortfolioPage and verify cumulative funding card, Funding tab, and FUNDING_FEE ledger row
    await page.goto('/portfolio');
    await expect(page.getByTestId('portfolio-total-funding')).toContainText('-9.5000 USDT');

    await page.getByTestId('portfolio-tab-funding').click();
    await expect(page.getByTestId('funding-history-row').first()).toContainText('-9.5000 USDT');

    await page.getByTestId('portfolio-tab-ledger').click();
    await expect(
      page.locator('table tbody tr').filter({ hasText: 'FUNDING_FEE' }).first(),
    ).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('DET-06: ISOLATED funding shortfall deducts from isolatedMargin and triggers immediate liquidation over WebSocket', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('det6'));
    diagnostics.markAuthenticated();

    await setMarginMode(page, 'ISOLATED');
    await setLeverage(page, 100);
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-pct-100').click();

    const openPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    // Large positive funding rate (+1.0000%) drains isolatedMargin below MMR -> immediate liquidation!
    const settleResult = await triggerMockFunding(page, {
      symbol: 'BTCUSDT',
      fundingRate: 0.01,
    });
    expect(settleResult.settledCount).toBeGreaterThanOrEqual(1);
    expect(settleResult.liquidatedCount).toBeGreaterThanOrEqual(1);

    await expect(page.getByTestId('toast-error').first()).toBeVisible();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

    await page.getByTestId('tab-funding-history').click();
    const row = page.getByTestId('funding-history-row').first();
    await expect(row).toBeVisible();
    await expect(row).toContainText('격리 증거금');

    diagnostics.assertNoUnexpectedErrors();
  });
});
