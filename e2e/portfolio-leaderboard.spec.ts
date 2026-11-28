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
  readAvailableBalance,
  registerViaUi,
  resetMockPrices,
  selectOrderType,
  setMockPrice,
} from './helpers';

test.describe('Portfolio & Leaderboard', () => {
  test.beforeEach(async ({ page }) => {
    await resetMockPrices(page);
  });

  test.afterEach(async ({ page }) => {
    await resetMockPrices(page);
  });

  test('PL-01: round-trip trade populates /portfolio stats, equity curve, trades/ledger & /leaderboard rankings + sort tabs', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    const user = createUniqueUser('port');

    await registerViaUi(page, user);
    diagnostics.markAuthenticated();

    // Execute a deterministic profitable round-trip MARKET trade (95,000 -> 97,000)
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill('0.05');

    const openResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await openResPromise).status()).toBe(201);

    await setMockPrice(page, 'BTCUSDT', 97_000);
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

    // Inspect Ledger tab (INITIAL_SEED, FEE, and deterministic REALIZED_PNL)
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
    await expect(
      portfolioTableBody.locator('tr').filter({ hasText: /REALIZED_PNL/ }).first(),
    ).toBeVisible();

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

    // #11.5 Verify Trades tab is empty immediately after reset while Ledger retains RESET
    const tradesTab = page.getByRole('button', { name: /체결|Trades/i }).first();
    await expect(tradesTab).toBeVisible();
    await tradesTab.click();
    await expect(page.locator('table tbody tr')).toHaveCount(0);
    await expect(page.getByText('체결 내역이 없습니다.')).toBeVisible();

    // Verify RESET ledger entry scoped to table tbody
    const ledgerTab = page.getByRole('button', { name: /원장|Ledger/i }).first();
    await expect(ledgerTab).toBeVisible();
    await ledgerTab.click();
    await expect(
      page.locator('table tbody').getByText(/RESET|리셋|초기화/i).first(),
    ).toBeVisible();

    // Reload /portfolio and verify restored state & empty post-reset Trades persist in SQLite DB
    await page.reload();
    await expect(page.getByTestId('portfolio-stats')).toContainText(/10,000(\.00)?/);
    await page.getByRole('button', { name: /체결|Trades/i }).first().click();
    await expect(page.locator('table tbody tr')).toHaveCount(0);
    await expect(page.getByText('체결 내역이 없습니다.')).toBeVisible();
    await page.getByRole('button', { name: /원장|Ledger/i }).first().click();
    await expect(
      page.locator('table tbody').getByText(/RESET|리셋|초기화/i).first(),
    ).toBeVisible();

    // Navigate back to /trade/BTCUSDT and verify 0 positions & 0 open orders + 10,000.00 USDT
    await page.getByRole('link', { name: /거래|Trade/i }).click();
    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await expectAvailableBalanceNear(page, INITIAL_BALANCE_USDT, 0.01);

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toHaveCount(0);

    await page.getByTestId('tab-open-orders').click();
    await expect(page.getByTestId('cancel-order-btn')).toHaveCount(0);

    // #11.5 Order History & Trade History on /trade/BTCUSDT are empty before & after reload
    await page.getByTestId('tab-order-history').click();
    await expect(page.locator('table tbody tr')).toHaveCount(0);
    await expect(page.getByText('주문 내역이 없습니다.')).toBeVisible();

    await page.getByTestId('tab-trade-history').click();
    await expect(page.locator('table tbody tr')).toHaveCount(0);
    await expect(page.getByText('체결 내역이 없습니다.')).toBeVisible();

    await page.reload();
    await expectAvailableBalanceNear(page, INITIAL_BALANCE_USDT, 0.01);

    await page.getByTestId('tab-order-history').click();
    await expect(page.locator('table tbody tr')).toHaveCount(0);
    await expect(page.getByText('주문 내역이 없습니다.')).toBeVisible();

    await page.getByTestId('tab-trade-history').click();
    await expect(page.locator('table tbody tr')).toHaveCount(0);
    await expect(page.getByText('체결 내역이 없습니다.')).toBeVisible();

    // #11.5 New post-reset trade appears cleanly (createdAt > lastResetAt)
    await selectOrderType(page, 'MARKET');
    await page.getByTestId('order-qty-input').fill(SYMBOL_E2E_SPECS.BTCUSDT.safeQty);
    const postResetOrderPromise = page.waitForResponse(
      (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
    );
    await page.getByTestId('submit-long-btn').click();
    expect((await postResetOrderPromise).status()).toBe(201);

    await page.getByTestId('tab-order-history').click();
    const postResetOrderRows = page.locator('table tbody tr');
    await expect(postResetOrderRows).toHaveCount(1);
    await expect(postResetOrderRows.first()).toContainText('BTCUSDT');
    await expect(postResetOrderRows.first()).toContainText('FILLED');

    await page.getByTestId('tab-trade-history').click();
    const postResetTradeRows = page.locator('table tbody tr');
    await expect(postResetTradeRows).toHaveCount(1);
    await expect(postResetTradeRows.first()).toContainText('BTCUSDT');
    await expect(postResetTradeRows.first()).toContainText('OPEN');

    await page.getByTestId('tab-positions').click();
    await closePositionMarket(page, 'BTCUSDT');

    diagnostics.assertNoUnexpectedErrors();
  });

  test('PL-03: multi-user live uPnL overtake under ROI% sort and post-reset rank drop', async ({
    browser,
  }) => {
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();

    try {
      const pageA = await ctxA.newPage();
      const pageB = await ctxB.newPage();
      const diagA = attachDiagnostics(pageA, { allowUnauthenticatedMeProbe: true });
      const diagB = attachDiagnostics(pageB, { allowUnauthenticatedMeProbe: true });

      const userA = createUniqueUser('lba');
      const userB = createUniqueUser('lbb');

      // 1. User A completes a profitable BTCUSDT round-trip (~+1.9% ROI)
      await registerViaUi(pageA, userA);
      diagA.markAuthenticated();

      await selectOrderType(pageA, 'MARKET');
      await pageA.getByTestId('order-qty-input').fill('0.1');
      const openAPromise = pageA.waitForResponse(
        (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
      );
      await pageA.getByTestId('submit-long-btn').click();
      expect((await openAPromise).status()).toBe(201);

      await setMockPrice(pageA, 'BTCUSDT', 97_000);
      await pageA.getByTestId('tab-positions').click();
      await closePositionMarket(pageA, 'BTCUSDT');
      await setMockPrice(pageA, 'BTCUSDT', 95_000);

      // 2. User B opens ETHUSDT LONG 1.0 @ 3,400 and rallies ETHUSDT to 4,400 (+1,000 uPnL, ~+10% ROI)
      await registerViaUi(pageB, userB);
      diagB.markAuthenticated();

      await pageB.getByTestId('symbol-tab-ETHUSDT').click();
      await expect(pageB).toHaveURL(/\/trade\/ETHUSDT/);
      await selectOrderType(pageB, 'MARKET');
      await pageB.getByTestId('order-qty-input').fill('1');
      const openBPromise = pageB.waitForResponse(
        (res) => res.url().includes('/api/orders') && res.request().method() === 'POST',
      );
      await pageB.getByTestId('submit-long-btn').click();
      expect((await openBPromise).status()).toBe(201);

      await setMockPrice(pageB, 'ETHUSDT', 4_400);

      // 3. User A opens /leaderboard (default ROI% sort): User B overtakes User A
      await pageA.getByRole('link', { name: /리더보드|Leaderboard/i }).click();
      await expect(pageA).toHaveURL(/\/leaderboard/);

      const rowsA = pageA.getByTestId('leaderboard-row');
      await expect(rowsA.filter({ hasText: userA.nickname }).first()).toBeVisible();
      await expect(rowsA.filter({ hasText: userB.nickname }).first()).toBeVisible();

      const rowTextsBefore = await rowsA.allInnerTexts();
      const idxABefore = rowTextsBefore.findIndex((t) => t.includes(userA.nickname));
      const idxBBefore = rowTextsBefore.findIndex((t) => t.includes(userB.nickname));
      expect(idxBBefore).toBeGreaterThanOrEqual(0);
      expect(idxABefore).toBeGreaterThan(idxBBefore);

      // 4. User B resets account -> lastResetAt drops User B back to 0.00% ROI (1회 reset)
      await pageB.getByRole('link', { name: /포트폴리오|Portfolio/i }).click();
      await expect(pageB).toHaveURL(/\/portfolio/);
      await pageB.getByTestId('reset-account-btn').click();
      const confirmResetBtn = pageB.getByTestId('confirm-reset-btn');
      await expect(confirmResetBtn).toBeVisible();
      const resetBPromise = pageB.waitForResponse(
        (res) => res.url().includes('/api/account/reset') && res.request().method() === 'POST',
      );
      await confirmResetBtn.click();
      expect((await resetBPromise).status()).toBe(200);
      await expect(confirmResetBtn).toBeHidden();

      // 5. User A reloads /leaderboard: User A now ranks strictly ahead of reset User B
      await pageA.reload();
      await expect(rowsA.filter({ hasText: userA.nickname }).first()).toBeVisible();
      const rowB = rowsA.filter({ hasText: userB.nickname }).first();
      await expect(rowB).toBeVisible();
      await expect(rowB).toContainText('0.00%');
      await expect(rowB).toContainText('/ 1회');

      const rowTextsAfter = await rowsA.allInnerTexts();
      const idxAAfter = rowTextsAfter.findIndex((t) => t.includes(userA.nickname));
      const idxBAfter = rowTextsAfter.findIndex((t) => t.includes(userB.nickname));
      expect(idxAAfter).toBeGreaterThanOrEqual(0);
      expect(idxBAfter).toBeGreaterThan(idxAAfter);

      diagA.assertNoUnexpectedErrors();
      diagB.assertNoUnexpectedErrors();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
