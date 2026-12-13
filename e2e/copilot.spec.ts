import { expect, test } from '@playwright/test';
import {
  attachDiagnostics,
  createUniqueUser,
  registerViaUi,
  resetMockPrices,
  setMockPrice,
} from './helpers';

test.describe('AI Trading Copilot E2E Flows', () => {
  test.beforeEach(async ({ page }) => {
    await resetMockPrices(page);
  });

  test.afterEach(async ({ page }) => {
    await resetMockPrices(page);
  });

  test('COP-01: unspecified symbol prompts BTC/ETH/SOL chips, streams sources & proposal card, and 1-click execute opens position', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('cop1'));
    diagnostics.markAuthenticated();

    await page.getByTestId('copilot-nav-toggle').click();
    const drawer = page.getByTestId('copilot-drawer');
    await expect(drawer).toBeVisible();
    await expect(page.getByTestId('copilot-runtime-badge')).toContainText('모의 AI (Mock)');

    // 1. Send prompt without symbol -> 0ms BTC/ETH/SOL choice chips
    await page.getByTestId('copilot-input').fill('지금 시황 분석하고 롱 진입 제안해 줘');
    await page.getByTestId('copilot-send-btn').click();

    const btcChip = page.getByTestId('copilot-choice-SELECT_SYMBOL-BTCUSDT');
    await expect(btcChip).toBeVisible();
    await expect(page.getByTestId('copilot-choice-SELECT_SYMBOL-ETHUSDT')).toBeVisible();
    await expect(page.getByTestId('copilot-choice-SELECT_SYMBOL-SOLUSDT')).toBeVisible();

    // 2. Click BTCUSDT chip -> SSE streams analysis, sources, and PENDING approval card
    await btcChip.click();

    await expect(drawer.getByTestId('copilot-source-link').first()).toBeVisible();
    const executeBtn = drawer.locator('[data-testid^="copilot-execute-btn-"]').first();
    await expect(executeBtn).toBeVisible();

    // 3. Click 1-click execute -> card turns EXECUTED and BTCUSDT LONG appears in PositionsTable
    await executeBtn.click();
    await expect(drawer.locator('[data-testid^="copilot-action-status-"]').first()).toContainText(
      '실행 완료',
    );

    await page.getByTestId('copilot-close-btn').click();
    await expect(drawer).toBeHidden();

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('COP-02: Auto-Execute ON immediately enters position and syncs trading store', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('cop2'));
    diagnostics.markAuthenticated();

    await page.getByTestId('copilot-nav-toggle').click();
    const drawer = page.getByTestId('copilot-drawer');
    await expect(drawer).toBeVisible();

    const autoBtn = page.getByTestId('copilot-auto-execute-toggle');
    await expect(autoBtn).toContainText('OFF');
    const patchPrefPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/copilot/preferences') &&
        res.request().method() === 'PATCH',
    );
    await autoBtn.click();
    expect((await patchPrefPromise).status()).toBe(200);
    await expect(autoBtn).toContainText('ON');

    await page.getByTestId('copilot-input').fill('ETH 롱 시장가 진입해 줘');
    await page.getByTestId('copilot-send-btn').click();

    await expect(
      drawer.locator('[data-testid^="copilot-action-status-"]').first(),
    ).toContainText('실행 완료');

    await page.getByTestId('copilot-close-btn').click();
    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-ETHUSDT')).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('COP-03: LOW confidence holds auto-execute and supports hold, conditional limit, and small market choices', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('cop3'));
    diagnostics.markAuthenticated();

    await page.getByTestId('copilot-nav-toggle').click();
    const drawer = page.getByTestId('copilot-drawer');
    await expect(drawer).toBeVisible();

    // Enable Auto-Execute first to prove LOW confidence still holds execution
    await page.getByTestId('copilot-auto-execute-toggle').click();
    await expect(page.getByTestId('copilot-auto-execute-toggle')).toContainText('ON');

    await page
      .getByTestId('copilot-input')
      .fill('BTC 지표랑 뉴스가 충돌해서 애매한데 롱 진입할까?');
    await page.getByTestId('copilot-send-btn').click();

    const holdBtn = page.getByTestId('copilot-choice-LOW_CONFIDENCE_HOLD-BTCUSDT');
    const limitBtn = page.getByTestId('copilot-choice-LOW_CONFIDENCE_LIMIT-BTCUSDT');
    const smallBtn = page.getByTestId(
      'copilot-choice-LOW_CONFIDENCE_SMALL_MARKET-BTCUSDT',
    );

    await expect(holdBtn).toBeVisible();
    await expect(limitBtn).toBeVisible();
    await expect(smallBtn).toBeVisible();
    await expect(
      drawer.locator('[data-testid^="copilot-action-status-"]').first(),
    ).toContainText('승인 대기');

    // 1. Click Hold -> marks pending card REJECTED and responds with hold confirmation
    await holdBtn.click();
    await expect(drawer.getByText(/관망 유지를 선택하셨습니다/).first()).toBeVisible();
    await expect(
      drawer.locator('[data-testid^="copilot-action-status-"]').first(),
    ).toContainText('거절됨');

    // 2. Click Conditional Limit -> places resting LIMIT order in auto-execute mode
    await limitBtn.click();
    await expect(
      drawer.locator('[data-testid^="copilot-action-status-"]').last(),
    ).toContainText('실행 완료');

    // 3. Click Small Market -> opens BTCUSDT LONG position with reduced size
    await smallBtn.click();
    await expect(
      drawer.locator('[data-testid^="copilot-action-card-"]').last(),
    ).toContainText('소액');
    await expect(
      drawer.locator('[data-testid^="copilot-action-status-"]').last(),
    ).toContainText('실행 완료');

    await page.getByTestId('copilot-close-btn').click();
    await page.getByTestId('tab-open-orders').click();
    await expect(page.getByTestId('cancel-order-btn').first()).toBeVisible();

    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('COP-04: 2% price spike triggers 409 PRICE_DRIFT guard and re-confirm force execute opens position', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('cop4'));
    diagnostics.markAuthenticated();

    await page.getByTestId('copilot-nav-toggle').click();
    const drawer = page.getByTestId('copilot-drawer');
    await expect(drawer).toBeVisible();

    await page.getByTestId('copilot-input').fill('BTC 롱 시장가 진입 제안해 줘');
    await page.getByTestId('copilot-send-btn').click();

    const executeBtn = drawer.locator('[data-testid^="copilot-execute-btn-"]').first();
    await expect(executeBtn).toBeVisible();

    // Inject +2% markPrice spike (95,000 -> 96,900)
    await setMockPrice(page, 'BTCUSDT', 96_900);

    await diagnostics.withExpectedHttpError(
      { method: 'POST', urlIncludes: '/api/copilot/messages/', status: 409 },
      async () => {
        await executeBtn.click();
        await expect(
          drawer.locator('[data-testid^="copilot-price-drift-"]').first(),
        ).toBeVisible();
      },
    );

    const forceBtn = drawer
      .locator('[data-testid^="copilot-force-execute-btn-"]')
      .first();
    await expect(forceBtn).toBeVisible();
    await forceBtn.click();

    await expect(
      drawer.locator('[data-testid^="copilot-action-status-"]').first(),
    ).toContainText('실행 완료');

    await page.getByTestId('copilot-close-btn').click();
    await page.getByTestId('tab-positions').click();
    await expect(page.getByTestId('position-close-btn-BTCUSDT')).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('COP-05: account reset preserves copilot conversation history and expires PENDING proposal cards', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    await registerViaUi(page, createUniqueUser('cop5'));
    diagnostics.markAuthenticated();

    await page.getByTestId('copilot-nav-toggle').click();
    const drawer = page.getByTestId('copilot-drawer');
    await expect(drawer).toBeVisible();

    // Create a PENDING proposal without executing it
    await page.getByTestId('copilot-input').fill('SOL 롱 진입 제안해 줘');
    await page.getByTestId('copilot-send-btn').click();

    const statusBadge = drawer
      .locator('[data-testid^="copilot-action-status-"]')
      .first();
    await expect(statusBadge).toContainText('승인 대기');

    // Close drawer, navigate to /portfolio, and reset account
    await page.getByTestId('copilot-close-btn').click();
    await page.getByRole('link', { name: /포트폴리오|Portfolio/i }).click();
    await expect(page).toHaveURL(/\/portfolio/);

    await page.getByTestId('reset-account-btn').click();
    const confirmResetBtn = page.getByTestId('confirm-reset-btn');
    await expect(confirmResetBtn).toBeVisible();
    const resetPromise = page.waitForResponse(
      (res) =>
        res.url().includes('/api/account/reset') &&
        res.request().method() === 'POST',
    );
    await confirmResetBtn.click();
    expect((await resetPromise).status()).toBe(200);
    await expect(confirmResetBtn).toBeHidden();

    // Reopen drawer on /portfolio -> conversation is preserved and PENDING card is now EXPIRED
    await page.getByTestId('copilot-nav-toggle').click();
    await expect(drawer).toBeVisible();
    await expect(
      drawer.getByText('SOL 롱 진입 제안해 줘', { exact: true }),
    ).toBeVisible();
    await expect(
      drawer.locator('[data-testid^="copilot-action-status-"]').first(),
    ).toContainText('만료됨');
    await expect(
      drawer.locator('[data-testid^="copilot-execute-btn-"]'),
    ).toHaveCount(0);

    diagnostics.assertNoUnexpectedErrors();
  });
});
