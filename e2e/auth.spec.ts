import { expect, test, type ConsoleMessage, type Response } from '@playwright/test';
import {
  INITIAL_BALANCE_USDT,
  attachDiagnostics,
  createUniqueTwoCharHangulNickname,
  createUniqueUser,
  expectAvailableBalanceNear,
  loginViaUi,
  logoutViaUi,
  registerViaUi,
} from './helpers';

test.describe('Authentication & Session Lifecycle', () => {
  test('AUTH-01: register -> 10,000 USDT -> logout -> invalid/valid login -> reload persistence & guest guard', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    const user = createUniqueUser('auth');

    // Guest route guard: unauthenticated visit to /portfolio must redirect to /login
    await page.goto('/portfolio');
    await expect(page).toHaveURL(/\/login/);

    // Register via UI (expect 201 + 10,000 USDT seed + redirect to /trade/BTCUSDT)
    await page.goto('/register');
    await page.getByTestId('auth-email-input').fill(user.email);
    await page.getByTestId('auth-nickname-input').fill(user.nickname);
    await page.getByTestId('auth-password-input').fill(user.password);

    const registerResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/auth/register') && res.request().method() === 'POST',
    );
    await page.getByTestId('auth-submit-btn').click();
    const registerRes = await registerResPromise;
    expect(registerRes.status()).toBe(201);

    diagnostics.markAuthenticated();
    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await expect(page.getByTestId('logout-btn')).toBeVisible();
    await expectAvailableBalanceNear(page, INITIAL_BALANCE_USDT, 0.01);
    await expect(page.getByTestId('feed-status-badge')).toContainText(/시뮬레이션|Simulated/i);

    // Logout clears session
    const logoutResPromise = page.waitForResponse(
      (res) => res.url().includes('/api/auth/logout') && res.request().method() === 'POST',
    );
    await logoutViaUi(page);
    const logoutRes = await logoutResPromise;
    expect(logoutRes.status()).toBe(200);
    diagnostics.markUnauthenticated();

    // Verify guest guard again after logout
    await page.goto('/portfolio');
    await expect(page).toHaveURL(/\/login/);

    // Invalid login attempt -> 401 UNAUTHORIZED + auth-error visible
    await diagnostics.withExpectedHttpError(
      { method: 'POST', urlIncludes: '/api/auth/login', status: 401 },
      async () => {
        await page.getByTestId('auth-email-input').fill(user.email);
        await page.getByTestId('auth-password-input').fill('WrongPassword999!');
        const loginFailPromise = page.waitForResponse(
          (res) => res.url().includes('/api/auth/login') && res.request().method() === 'POST',
        );
        await page.getByTestId('auth-submit-btn').click();
        const loginFailRes = await loginFailPromise;
        expect(loginFailRes.status()).toBe(401);
        await expect(page.getByTestId('auth-error')).toBeVisible();
        await expect(page).toHaveURL(/\/login/);
      },
    );

    // Valid login succeeds and restores session
    await loginViaUi(page, user.email, user.password);
    diagnostics.markAuthenticated();
    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await expectAvailableBalanceNear(page, INITIAL_BALANCE_USDT, 0.01);

    // Reload preserves HttpOnly cookie session
    await page.reload();
    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await expect(page.getByTestId('logout-btn')).toBeVisible();
    await expectAvailableBalanceNear(page, INITIAL_BALANCE_USDT, 0.01);

    // Authenticated access to protected /portfolio succeeds without redirect
    await page.goto('/portfolio');
    await expect(page).toHaveURL(/\/portfolio/);
    await expect(page.getByTestId('portfolio-stats')).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });

  test('AUTH-02: registration validation boundaries (password min 6, nickname 2..20 regex, email format)', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });

    const invalidCases: Array<{
      label: string;
      email: string;
      nickname: string;
      password: string;
    }> = [
      {
        label: 'password below min (5 chars)',
        email: createUniqueUser('pw5').email,
        nickname: createUniqueUser('pw5').nickname,
        password: '12345',
      },
      {
        label: 'nickname below min (1 char)',
        email: createUniqueUser('nk1').email,
        nickname: 'a',
        password: 'Password123!',
      },
      {
        label: 'nickname above max (21 chars)',
        email: createUniqueUser('nk21').email,
        nickname: 'a'.repeat(21),
        password: 'Password123!',
      },
      {
        label: 'nickname with invalid special chars (@!)',
        email: createUniqueUser('nkch').email,
        nickname: 'bad@nick!',
        password: 'Password123!',
      },
      {
        label: 'invalid email format',
        email: 'not-an-email',
        nickname: createUniqueUser('em').nickname,
        password: 'Password123!',
      },
    ];

    for (const tc of invalidCases) {
      await page.goto('/register');
      await page.getByTestId('auth-email-input').fill(tc.email);
      await page.getByTestId('auth-nickname-input').fill(tc.nickname);
      await page.getByTestId('auth-password-input').fill(tc.password);

      await diagnostics.withExpectedHttpError(
        { method: 'POST', urlIncludes: '/api/auth/register', status: 400 },
        async () => {
          const maybeResponse = page
            .waitForResponse(
              (res) => res.url().includes('/api/auth/register') && res.request().method() === 'POST',
              { timeout: 1500 },
            )
            .catch(() => null);

          await page.getByTestId('auth-submit-btn').click();
          const res = await maybeResponse;
          if (res !== null) {
            expect(res.status(), `Case "${tc.label}" expected 400`).toBe(400);
          }

          await expect(page, `Case "${tc.label}" should stay on /register`).toHaveURL(/\/register/);
          await expect(page.getByTestId('logout-btn')).toBeHidden();
          await expect(
            page.getByTestId('auth-error').or(page.locator('input:invalid')).first(),
            `Case "${tc.label}" should show validation error`,
          ).toBeVisible();
        },
      );
    }

    // Exact minimum valid boundary: 6-char password + 2-char Hangul nickname
    const boundaryUser = createUniqueUser('bva');
    const twoCharNickname = createUniqueTwoCharHangulNickname();
    await registerViaUi(page, {
      email: boundaryUser.email,
      nickname: twoCharNickname,
      password: 'Pass12',
    });
    diagnostics.markAuthenticated();
    await expectAvailableBalanceNear(page, INITIAL_BALANCE_USDT, 0.01);

    diagnostics.assertNoUnexpectedErrors();
  });

  test('AUTH-03: duplicate email and duplicate nickname registration return 409 CONFLICT', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });
    const userA = createUniqueUser('dupA');

    await registerViaUi(page, userA);
    diagnostics.markAuthenticated();
    await logoutViaUi(page);
    diagnostics.markUnauthenticated();

    // Duplicate email with fresh nickname
    const otherForEmail = createUniqueUser('dupB');
    await page.goto('/register');
    await page.getByTestId('auth-email-input').fill(userA.email);
    await page.getByTestId('auth-nickname-input').fill(otherForEmail.nickname);
    await page.getByTestId('auth-password-input').fill(otherForEmail.password);

    await diagnostics.withExpectedHttpError(
      { method: 'POST', urlIncludes: '/api/auth/register', status: 409 },
      async () => {
        const resPromise = page.waitForResponse(
          (res) => res.url().includes('/api/auth/register') && res.request().method() === 'POST',
        );
        await page.getByTestId('auth-submit-btn').click();
        const res = await resPromise;
        expect(res.status()).toBe(409);
        await expect(page.getByTestId('auth-error')).toBeVisible();
        await expect(page).toHaveURL(/\/register/);
      },
    );

    // Duplicate nickname with fresh email
    const otherForNick = createUniqueUser('dupC');
    await page.getByTestId('auth-email-input').fill(otherForNick.email);
    await page.getByTestId('auth-nickname-input').fill(userA.nickname);
    await page.getByTestId('auth-password-input').fill(otherForNick.password);

    await diagnostics.withExpectedHttpError(
      { method: 'POST', urlIncludes: '/api/auth/register', status: 409 },
      async () => {
        const resPromise = page.waitForResponse(
          (res) => res.url().includes('/api/auth/register') && res.request().method() === 'POST',
        );
        await page.getByTestId('auth-submit-btn').click();
        const res = await resPromise;
        expect(res.status()).toBe(409);
        await expect(page.getByTestId('auth-error')).toBeVisible();
        await expect(page).toHaveURL(/\/register/);
      },
    );

    diagnostics.assertNoUnexpectedErrors();
  });

  test('AUTH-04: #9 favicon asset & 0 console errors + #11.8 state.from protected redirect on login', async ({
    page,
  }) => {
    const diagnostics = attachDiagnostics(page, { allowUnauthenticatedMeProbe: true });

    const faviconErrors: string[] = [];
    const consoleErrors: string[] = [];
    const onInitialResponse = (res: Response) => {
      try {
        if (new URL(res.url()).pathname === '/favicon.ico' && res.status() >= 400) {
          faviconErrors.push(`${res.status()} ${res.url()}`);
        }
      } catch {
        // Ignore non-standard URLs
      }
    };
    const onInitialConsole = (msg: ConsoleMessage) => {
      if (msg.type() !== 'error') {
        return;
      }
      let locPathname = '';
      try {
        locPathname = new URL(msg.location()?.url ?? '').pathname;
      } catch {
        // Keep empty
      }
      if (locPathname === '/api/auth/me' && /status of 401\b/.test(msg.text())) {
        return;
      }
      consoleErrors.push(msg.text());
    };

    page.on('response', onInitialResponse);
    page.on('console', onInitialConsole);

    await page.goto('/login');
    await expect(page.getByTestId('auth-submit-btn')).toBeVisible();

    const iconLink = page.locator('head link[rel*="icon"]').first();
    await expect(iconLink).toBeAttached();
    const iconHref = await iconLink.getAttribute('href');
    expect(iconHref?.trim().length ?? 0).toBeGreaterThan(0);

    const resolvedIconUrl = new URL(iconHref ?? '', page.url()).toString();
    const iconRes = await page.request.get(resolvedIconUrl);
    expect(iconRes.status()).toBe(200);
    const iconBody = await iconRes.body();
    expect(iconBody.byteLength).toBeGreaterThan(0);

    expect(faviconErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
    page.off('response', onInitialResponse);
    page.off('console', onInitialConsole);

    // Register user, then logout so we can verify #11.8 state.from redirect
    const user = createUniqueUser('from');
    await registerViaUi(page, user);
    diagnostics.markAuthenticated();
    await logoutViaUi(page);
    diagnostics.markUnauthenticated();

    // Direct unauthenticated visit to /portfolio redirects to /login with state.from
    await page.goto('/portfolio');
    await expect(page).toHaveURL(/\/login/);

    // Log in WITHOUT calling page.goto('/login') so router state.from is preserved
    await page.getByTestId('auth-email-input').fill(user.email);
    await page.getByTestId('auth-password-input').fill(user.password);
    const loginFromPromise = page.waitForResponse(
      (res) => res.url().includes('/api/auth/login') && res.request().method() === 'POST',
    );
    await page.getByTestId('auth-submit-btn').click();
    expect((await loginFromPromise).status()).toBe(200);
    diagnostics.markAuthenticated();

    await expect(page).toHaveURL(/\/portfolio/);
    expect(page.url()).not.toMatch(/\/trade\/BTCUSDT/);
    await expect(page.getByTestId('portfolio-stats')).toBeVisible();

    // Direct /login visit without state.from still defaults to /trade/BTCUSDT
    await logoutViaUi(page);
    diagnostics.markUnauthenticated();
    await page.goto('/login');
    await page.getByTestId('auth-email-input').fill(user.email);
    await page.getByTestId('auth-password-input').fill(user.password);
    const directLoginPromise = page.waitForResponse(
      (res) => res.url().includes('/api/auth/login') && res.request().method() === 'POST',
    );
    await page.getByTestId('auth-submit-btn').click();
    expect((await directLoginPromise).status()).toBe(200);
    diagnostics.markAuthenticated();

    await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
    await expect(page.getByTestId('available-balance')).toBeVisible();

    diagnostics.assertNoUnexpectedErrors();
  });
});
