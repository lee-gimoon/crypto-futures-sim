import { expect, test } from '@playwright/test';
import {
  INITIAL_BALANCE_USDT,
  SYMBOL_E2E_SPECS,
  attachDiagnostics,
  closePositionMarket,
  createUniqueUser,
  expectAvailableBalanceNear,
  formatTickPrice,
  getLiveMarkPrice,
  parseUsdtText,
  readAvailableBalance,
  registerViaUi,
  selectOrderType,
} from './helpers';

test.describe('Portfolio & Leaderboard', () => {
  test('PL-01: round-trip trade populates /portfolio stats, equity curve, trades/ledger & /leaderboard rankings + sort tabs', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    const user = createUniqueUser('port');

    await registerViaUi(page, user);
    diagnostics.markAuthenticated();

    // Execute a round-trip MARKET trade on BTCUSDT so fees & realizedPnL exist
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill('0.05');

    const openResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openResPromise).status()).toBe(201);

    await page.getByTestId('tab-positions').click();
    await closePositionMarket(page, 'BTCUSDT');

    // Navigate to /portfolio via TopNav
    await page.getByRole('link', { name: /포트폴리오|Portfolio/i }).click();
    await expect(page).toHaveURL(/\/portfolio/);

    const statsCard = page.getByTestId('portfolio-stats');
    await expect(statsCard).toBeVisible();
    await expect(statsCard).toContainText(/USDT/);

    // Equity curve heading & real <canvas> chart (scoped to equity section, non-icon size)
    const equitySection = page
      .locator('section')
      .filter({ hasText: /수익\s*곡선|자산\s*추이|Equity/i })
      .first();
    await expect(equitySection).toBeVisible();
    const equityCanvas = equitySection.locator('canvas').first();
    await expect(equityCanvas).toBeVisible();
    await expect
      .poll(async () => {
        const box = await equityCanvas.boundingBox();
        return box !== null && box.width > 100 && box.height > 60;
      })
      .toBe(true);

    // Inspect Trades tab (explicitly required & scoped to table tbody)
    const tradesTab = page.getByRole('button', { name: /체결|Trades/i }).first();
    await expect(tradesTab).toBeVisible();
    await tradesTab.click();
    const portfolioTableBody = page.locator('table tbody');
    await expect(portfolioTableBody).toBeVisible();
    await expect(
      portfolioTableBody
        .locator('tr')
        .filter({ hasText: 'BTCUSDT' })
        .filter({ hasText: /OPEN|CLOSE/ })
        .first(),
    ).toBeVisible();

    // Inspect Ledger tab (INITIAL_SEED, FEE, and REALIZED_PNL when closePnl !== 0)
    const ledgerTab = page.getByRole('button', { name: /원장|Ledger/i }).first();
    await expect(ledgerTab).toBeVisible();
    await ledgerTab.click();
    await expect(portfolioTableBody).toBeVisible();
    await expect(
      portfolioTableBody.locator('tr').filter({ hasText: /INITIAL_SEED/ }).first(),
    ).toBeVisible();
    await expect(
      portfolioTableBody.locator('tr').filter({ hasText: /FEE/ }).first(),
    ).toBeVisible();

    const realizedStatCard = statsCard
      .locator('> div')
      .filter({ hasText: /총\s*실현\s*손익|Realized\s*PnL/i })
      .first();
    const realizedCardLines = (await realizedStatCard.innerText()).split('\n');
    const realizedValueLine =
      realizedCardLines.find((line) => line.includes('USDT') && !line.includes('수수료')) ??
      '0 USDT';
    if (Math.abs(parseUsdtText(realizedValueLine)) > 1e-9) {
      await expect(
        portfolioTableBody.locator('tr').filter({ hasText: /REALIZED_PNL/ }).first(),
      ).toBeVisible();
    }

    // Navigate to /leaderboard via TopNav
    await page.getByRole('link', { name: /리더보드|Leaderboard/i }).click();
    await expect(page).toHaveURL(/\/leaderboard/);

    const rows = page.getByTestId('leaderboard-row');
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThanOrEqual(1);

    const myRankCard = page.getByTestId('my-rank-card');
    await expect(myRankCard).toBeVisible();
    await expect(myRankCard).toContainText(user.nickname);
    await expect(myRankCard).toContainText(/#?\d+/);

    // Switch sort tabs: realizedPnl -> winRate -> roi
    const realizedPnlPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/leaderboard') &&
        res.url().includes('sortBy=realizedPnl') &&
        res.request().method() === 'GET',
    );
    await page.getByRole('button', { name: /실현손익|Realized/i }).click();
    expect((await realizedPnlPromise).status()).toBe(200);
    await expect(rows.first()).toBeVisible();

    const winRatePromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/leaderboard') &&
        res.url().includes('sortBy=winRate') &&
        res.request().method() === 'GET',
    );
    await page.getByRole('button', { name: /승률|Win\s*Rate/i }).click();
    expect((await winRatePromise).status()).toBe(200);
    await expect(rows.first()).toBeVisible();

    const roiPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/leaderboard') &&
        res.url().includes('sortBy=roi') &&
        res.request().method() === 'GET',
    );
    await page.getByRole('button', { name: /ROI/i }).click();
    expect((await roiPromise).status()).toBe(200);
    await expect(rows.first()).toBeVisible();
    await expect(myRankCard).toContainText(user.nickname);

    diagnostics.assertNoUnexpectedErrors();
  });

  test('PL-02: account reset modal clears active position & resting order, restores 10,000.00 USDT & records RESET ledger', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    const user = createUniqueUser('rst');

    await registerViaUi(page, user);
    diagnostics.markAuthenticated();

    // Open active MARKET LONG position
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);
    const marketPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await marketPromise).status()).toBe(201);

    // Place resting BUY LIMIT at -15% below live markPrice
    const markPrice = await getLiveMarkPrice(page, 'BTCUSDT');
    await selectOrderType(page, 'LIMIT');
    await page
      .getByTestId('order-price-input')
      .fill(formatTickPrice('BTCUSDT', markPrice * 0.85));
    await page.getByTestId('order-qty-input').fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);

    const limitPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await limitPromise).status()).toBe(201);

    await expect
      .poll(async () => readAvailableBalance(page))
      .toBeLessThan(INITIAL_BALANCE_USDT - 50);

    // Navigate to /portfolio and trigger Account Reset
    await page.getByRole('link', { name: /포트폴리오|Portfolio/i }).click();
    await expect(page).toHaveURL(/\/portfolio/);

    await page.getByTestId('reset-account-btn').click();
    const confirmResetBtn = page.getByTestId('confirm-reset-btn');
    await expect(confirmResetBtn).toBeVisible();

    const resetPromise = page.waitForResponse(
      (res) => res.url().includes('/api/account/reset') && res.request().method() === 'POST',
    );
    await confirmResetBtn.click();
    expect((await resetPromise).status()).toBe(200);
    await expect(confirmResetBtn).toBeHidden();

    await expect(page.getByTestId('portfolio-stats')).toContainText(/10,000(\.00)?/);

    // Verify RESET ledger entry scoped to table tbody
    const ledgerTab = page.getByRole('button', { name: /원장|Ledger/i }).first();
    await expect(ledgerTab).toBeVisible();
    await ledgerTab.click();
    await expect(
      page.locator('table tbody').getByText(/RESET|리셋|초기화/i).first(),
    ).toBeVisible();

    // Reload /portfolio and verify restored state persists in SQLite DB
    await page.reload();
    await expect(page.getByTestId('portfolio-stats')).toContainText(/10,000(\.00)?/);

    // Navigate back to /trade/BTCUSDT and verify 0 positions & 0 open orders + 10,000.00 USDT
    await page.getByRole('link', { name: /거래|Trade/i }).click();
    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await expectAvailableBalanceNear(page, INITIAL_BALANCE_USDT, 0.01);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

    await page.getByTestId('tab-open-orders').click();
    await expect(page.getByTestId('cancel-order-btn')).toHaveCount(0);

    diagnostics.assertNoUnexpectedErrors();
  });
});
