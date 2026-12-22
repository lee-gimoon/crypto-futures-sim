import {
  expect,
  type ConsoleMessage,
  type Locator,
  type Page,
  type Request,
  type Response,
} from '@playwright/test';

export type E2ESymbol = 'BTCUSDT' | 'ETHUSDT' | 'SOLUSDT';
export type MarginMode = 'ISOLATED' | 'CROSS';

export const INITIAL_BALANCE_USDT = 10_000;
export const MAKER_FEE_RATE = 0.0002;
export const TAKER_FEE_RATE = 0.0005;

export interface SymbolE2ESpec {
  tickSize: number;
  priceDecimals: number;
  stepSize: number;
  qtyDecimals: number;
  minQty: number;
  minNotional: number;
  mmr: number;
  safeQty: string;
}

export const SYMBOL_E2E_SPECS: Record<E2ESymbol, SymbolE2ESpec> = {
  BTCUSDT: {
    tickSize: 0.1,
    priceDecimals: 1,
    stepSize: 0.001,
    qtyDecimals: 3,
    minQty: 0.001,
    minNotional: 5,
    mmr: 0.004,
    safeQty: '0.01',
  },
  ETHUSDT: {
    tickSize: 0.01,
    priceDecimals: 2,
    stepSize: 0.01,
    qtyDecimals: 2,
    minQty: 0.01,
    minNotional: 5,
    mmr: 0.005,
    safeQty: '0.1',
  },
  SOLUSDT: {
    tickSize: 0.01,
    priceDecimals: 2,
    stepSize: 0.1,
    qtyDecimals: 1,
    minQty: 0.1,
    minNotional: 5,
    mmr: 0.005,
    safeQty: '1',
  },
};

export interface TestUser {
  email: string;
  password: string;
  nickname: string;
}

let userSeq = 0;

function randomBase36(length: number): string {
  let out = '';
  while (out.length < length) {
    out += Math.random().toString(36).slice(2);
  }
  return out.slice(0, length);
}

/**
 * Generates an idempotent test user compatible with registerSchema:
 * - email: trimmed lowercase valid email
 * - password: >= 6 chars
 * - nickname: 2..20 chars matching /^[a-zA-Z0-9가-힣_-]+$/
 */
export function createUniqueUser(prefix = 'u'): TestUser {
  userSeq += 1;
  const stamp = Date.now().toString(36).slice(-7);
  const seq = userSeq.toString(36);
  const rand = randomBase36(3);
  const safePrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 4) || 'u';
  const nickname = `${safePrefix}_${stamp}_${seq}${rand}`.slice(0, 20);
  const email = `e2e_${safePrefix}_${stamp}_${seq}_${rand}@test.local`.toLowerCase();
  return {
    email,
    password: 'Password123!',
    nickname,
  };
}

/**
 * Generates a unique 2-character Hangul nickname matching /^[a-zA-Z0-9가-힣_-]+$/
 * with 11,172^2 (~124M) combinations so boundary tests stay idempotent on e2e.db.
 */
export function createUniqueTwoCharHangulNickname(): string {
  const codeA = 0xac00 + Math.floor(Math.random() * 11172);
  const codeB = 0xac00 + Math.floor(Math.random() * 11172);
  return String.fromCharCode(codeA, codeB);
}

export function parseUsdtText(raw: string): number {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  const usdtMatch = normalized.match(/(-?\d[\d,]*(?:\.\d+)?)\s*USDT\b/i);
  const fallbackMatch = normalized.match(/-?\d[\d,]*(?:\.\d+)?/);
  const matched = usdtMatch?.[1] ?? fallbackMatch?.[0];
  if (matched === undefined) {
    throw new Error(`Cannot parse numeric USDT value from "${raw}"`);
  }
  const value = Number(matched.replace(/,/g, ''));
  if (!Number.isFinite(value)) {
    throw new Error(`Non-finite numeric value parsed from "${raw}"`);
  }
  return value;
}

export async function readAvailableBalance(page: Page): Promise<number> {
  const locator = page.getByTestId('available-balance');
  // Shows "-- USDT" until the session is restored after a page load
  await expect(locator).toContainText(/\d/);
  const text = await locator.innerText();
  return parseUsdtText(text);
}

export async function expectAvailableBalanceNear(
  page: Page,
  expected: number,
  tolerance = 0.05,
): Promise<void> {
  await expect
    .poll(
      async () => {
        const bal = await readAvailableBalance(page);
        return bal >= expected - tolerance && bal <= expected + tolerance;
      },
      {
        message: `Expected available-balance within [${expected - tolerance}, ${expected + tolerance}]`,
      },
    )
    .toBe(true);
}

export function formatTickPrice(symbol: E2ESymbol, rawPrice: number): string {
  const { tickSize, priceDecimals } = SYMBOL_E2E_SPECS[symbol];
  const rounded = Math.round(rawPrice / tickSize) * tickSize;
  const fixed = Number(rounded.toFixed(priceDecimals));
  return fixed.toFixed(priceDecimals);
}

interface SymbolsApiPayload {
  symbols: Array<{
    symbol: string;
    markPrice: number;
    lastPrice: number;
  }>;
}

export async function getLiveMarkPrice(page: Page, symbol: E2ESymbol): Promise<number> {
  const res = await page.request.get('/api/market/symbols');
  expect(res.ok(), `GET /api/market/symbols failed with ${res.status()}`).toBeTruthy();
  const data = (await res.json()) as SymbolsApiPayload;
  const ticker = data.symbols.find((s) => s.symbol === symbol);
  if (!ticker || !Number.isFinite(ticker.markPrice) || ticker.markPrice <= 0) {
    throw new Error(`Missing valid markPrice for ${symbol}`);
  }
  return ticker.markPrice;
}

export async function setMockPrice(
  page: Page,
  symbol: E2ESymbol,
  price: number,
): Promise<void> {
  const res = await page.request.post('/api/test/price', {
    data: { symbol, price },
  });
  expect(
    res.ok(),
    `POST /api/test/price (${symbol}=${price}) failed with ${res.status()}`,
  ).toBeTruthy();
}

export async function resetMockPrices(page: Page): Promise<void> {
  const res = await page.request.post('/api/test/reset-prices');
  expect(res.ok(), `POST /api/test/reset-prices failed with ${res.status()}`).toBeTruthy();
}

export async function setMockFundingRate(
  page: Page,
  symbol: E2ESymbol,
  fundingRate: number,
): Promise<void> {
  const res = await page.request.post('/api/test/funding-rate', {
    data: { symbol, fundingRate },
  });
  expect(
    res.ok(),
    `POST /api/test/funding-rate (${symbol}=${fundingRate}) failed with ${res.status()}`,
  ).toBeTruthy();
}

export async function triggerMockFunding(
  page: Page,
  options: {
    symbol?: E2ESymbol;
    fundingRate?: number;
    markPrice?: number;
    fundingTime?: number;
  } = {},
): Promise<{ settledCount: number; liquidatedCount: number }> {
  const res = await page.request.post('/api/test/funding', {
    data: options,
  });
  expect(res.ok(), `POST /api/test/funding failed with ${res.status()}`).toBeTruthy();
  return (await res.json()) as { settledCount: number; liquidatedCount: number };
}

export interface AllowedHttpError {
  method?: string;
  urlIncludes: string;
  status?: number | number[];
}

export interface DiagnosticsEntry {
  kind: 'pageerror' | 'console' | 'http' | 'requestfailed';
  detail: string;
}

export interface DiagnosticsController {
  markAuthenticated: () => void;
  markUnauthenticated: () => void;
  withExpectedHttpError: <T>(
    rules: AllowedHttpError | AllowedHttpError[],
    fn: () => Promise<T>,
  ) => Promise<T>;
  assertNoUnexpectedErrors: () => void;
  clear: () => void;
  getErrors: () => ReadonlyArray<DiagnosticsEntry>;
}

function getUrlPathname(rawUrl: string | undefined): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    return new URL(rawUrl).pathname;
  } catch {
    return null;
  }
}

/**
 * Monitors pageerror, console.error, requestfailed, and /api/* 4xx/5xx responses.
 * Scoped negative expectations must complete their HTTP responses inside withExpectedHttpError().
 */
export function attachDiagnostics(
  page: Page,
  options: { allowUnauthenticatedMeProbe?: boolean } = {},
): DiagnosticsController {
  const errors: DiagnosticsEntry[] = [];
  const allowlist: AllowedHttpError[] = [];

  const unauthMeRule: AllowedHttpError = {
    method: 'GET',
    urlIncludes: '/api/auth/me',
    status: 401,
  };

  if (options.allowUnauthenticatedMeProbe ?? true) {
    allowlist.push(unauthMeRule);
  }

  const isAllowedHttp = (method: string, url: string, status: number): boolean =>
    allowlist.some((rule) => {
      if (rule.method && rule.method.toUpperCase() !== method.toUpperCase()) {
        return false;
      }
      if (!url.includes(rule.urlIncludes)) {
        return false;
      }
      if (rule.status === undefined) {
        return true;
      }
      return Array.isArray(rule.status) ? rule.status.includes(status) : rule.status === status;
    });

  const onPageError = (err: Error) => {
    errors.push({ kind: 'pageerror', detail: err.message });
  };

  const onConsole = (msg: ConsoleMessage) => {
    if (msg.type() !== 'error') {
      return;
    }
    const text = msg.text();
    // Chromium emits this console error automatically whenever fetch() receives a 4xx/5xx.
    const statusMatch = /Failed to load resource: the server responded with a status of (\d{3})/.exec(
      text,
    );
    const rawStatus = statusMatch?.[1];
    if (rawStatus !== undefined) {
      const parsedStatus = Number(rawStatus);
      if (parsedStatus === 404 && getUrlPathname(msg.location()?.url) === '/favicon.ico') {
        return;
      }
      const statusAllowed = allowlist.some((rule) => {
        if (rule.status === undefined) {
          return true;
        }
        return Array.isArray(rule.status)
          ? rule.status.includes(parsedStatus)
          : rule.status === parsedStatus;
      });
      if (statusAllowed) {
        return;
      }
    }
    errors.push({ kind: 'console', detail: text });
  };

  const onResponse = (res: Response) => {
    const url = res.url();
    const status = res.status();
    if (status < 400) {
      return;
    }
    const method = res.request().method();
    if (url.includes('/api/')) {
      if (!isAllowedHttp(method, url, status)) {
        errors.push({ kind: 'http', detail: `${method} ${url} -> ${status}` });
      }
      return;
    }
    if (status === 404 && getUrlPathname(url) === '/favicon.ico') {
      return;
    }
    if (!isAllowedHttp(method, url, status)) {
      errors.push({ kind: 'http', detail: `${method} ${url} -> ${status}` });
    }
  };

  const onRequestFailed = (req: Request) => {
    const url = req.url();
    const failure = req.failure()?.errorText ?? 'unknown';
    if (failure === 'net::ERR_ABORTED') {
      return;
    }
    if (
      url.includes('/api/') ||
      url.includes('localhost:5174') ||
      url.includes('localhost:5173')
    ) {
      errors.push({ kind: 'requestfailed', detail: `${req.method()} ${url} (${failure})` });
    }
  };

  page.on('pageerror', onPageError);
  page.on('console', onConsole);
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);

  return {
    markAuthenticated() {
      const idx = allowlist.indexOf(unauthMeRule);
      if (idx !== -1) {
        allowlist.splice(idx, 1);
      }
    },
    markUnauthenticated() {
      if (!allowlist.includes(unauthMeRule)) {
        allowlist.push(unauthMeRule);
      }
    },
    async withExpectedHttpError<T>(
      rules: AllowedHttpError | AllowedHttpError[],
      fn: () => Promise<T>,
    ): Promise<T> {
      const list = Array.isArray(rules) ? rules : [rules];
      allowlist.push(...list);
      try {
        return await fn();
      } finally {
        for (const rule of list) {
          const idx = allowlist.indexOf(rule);
          if (idx !== -1) {
            allowlist.splice(idx, 1);
          }
        }
      }
    },
    assertNoUnexpectedErrors() {
      expect(
        errors,
        `Unexpected browser/network errors:\n${JSON.stringify(errors, null, 2)}`,
      ).toEqual([]);
    },
    clear() {
      errors.length = 0;
    },
    getErrors() {
      return [...errors];
    },
  };
}

export async function registerViaUi(page: Page, user: TestUser = createUniqueUser('trd')): Promise<TestUser> {
  await page.goto('/register');
  await page.getByTestId('auth-email-input').fill(user.email);
  await page.getByTestId('auth-nickname-input').fill(user.nickname);
  await page.getByTestId('auth-password-input').fill(user.password);
  await page.getByTestId('auth-submit-btn').click();
  await expect(page).toHaveURL(/\/trade\/BTCUSDT/);
  await expect(page.getByTestId('logout-btn')).toBeVisible();
  await expect(page.getByTestId('available-balance')).toBeVisible();
  return user;
}

export async function loginViaUi(page: Page, email: string, password: string): Promise<void> {
  const currentPathname = getUrlPathname(page.url());
  if (currentPathname === '/login' || currentPathname === '/login/') {
    // Chromium preserves window.history.state across same-URL page.goto('/login');
    // leave /login first so direct login starts with a clean null history state.
    await page.goto('about:blank');
  }
  await page.goto('/login');
  await page.getByTestId('auth-email-input').fill(email);
  await page.getByTestId('auth-password-input').fill(password);
  await page.getByTestId('auth-submit-btn').click();
  await expect(page).toHaveURL(/\/trade\//);
  await expect(page.getByTestId('logout-btn')).toBeVisible();
  await expect(page.getByTestId('available-balance')).toBeVisible();
}

export async function logoutViaUi(page: Page): Promise<void> {
  await page.getByTestId('logout-btn').click();
  await expect(page.getByTestId('logout-btn')).toBeHidden();
}

export async function setMarginMode(page: Page, target: MarginMode): Promise<void> {
  const btn = page.getByTestId('margin-mode-btn');
  const targetPattern = target === 'CROSS' ? /교차|Cross/i : /격리|Isolated/i;
  const currentText = await btn.innerText();
  if (targetPattern.test(currentText)) {
    return;
  }

  await btn.click();
  const explicitOption = page.getByTestId(`margin-mode-${target}`);
  const fallbackOption = page
    .getByRole('button', { name: targetPattern })
    .filter({ hasNot: btn })
    .first();
  const optionToClick = (await explicitOption.isVisible({ timeout: 1500 }).catch(() => false))
    ? explicitOption
    : fallbackOption;
  await expect(optionToClick).toBeVisible({ timeout: 1500 });

  const prefPromise = page.waitForResponse(
    (res) =>
      res.url().includes('/api/account/preferences') && res.request().method() === 'PATCH',
  );
  await optionToClick.click();
  const prefRes = await prefPromise;
  expect(
    prefRes.ok(),
    `PATCH /api/account/preferences failed with ${prefRes.status()}`,
  ).toBeTruthy();
  await expect(btn).toContainText(targetPattern);
}

export async function setLeverage(page: Page, leverage: number): Promise<void> {
  await page.getByTestId('leverage-btn').click();
  const modal = page.getByTestId('leverage-modal');
  await expect(modal).toBeVisible();
  const input = page.getByTestId('leverage-input');
  await input.fill(String(leverage));
  const prefPromise = page.waitForResponse(
    (res) =>
      res.url().includes('/api/account/preferences') && res.request().method() === 'PATCH',
  );
  await page.getByTestId('leverage-confirm-btn').click();
  const prefRes = await prefPromise;
  expect(
    prefRes.ok(),
    `PATCH /api/account/preferences failed with ${prefRes.status()}`,
  ).toBeTruthy();
  await expect(modal).toBeHidden();
  await expect(page.getByTestId('leverage-btn')).toContainText(`${leverage}x`);
}

export async function selectOrderType(page: Page, orderType: 'LIMIT' | 'MARKET'): Promise<void> {
  await page.getByTestId(`order-type-${orderType}`).click();
  if (orderType === 'LIMIT') {
    await expect(page.getByTestId('order-price-input')).toBeVisible();
  }
}

export async function clickOrderbookPrice(page: Page): Promise<number> {
  await selectOrderType(page, 'LIMIT');
  const priceInput = page.getByTestId('order-price-input');
  const initialRaw = (await priceInput.inputValue()).trim();
  const initialPrice = initialRaw.length > 0 ? parseUsdtText(initialRaw) : null;

  const explicitRows = page.locator(
    '[data-testid="orderbook-bid-0"], [data-testid="orderbook-ask-0"], [data-testid^="orderbook-row"]',
  );

  let candidateRows: Locator;
  if (await explicitRows.first().isVisible({ timeout: 500 }).catch(() => false)) {
    candidateRows = explicitRows;
  } else {
    const orderbookHeader = page.getByRole('button', { name: /호가|Order\s*Book/i }).first();
    await expect(orderbookHeader).toBeVisible();
    const orderbookSection = orderbookHeader.locator('xpath=ancestor::section[1]');
    candidateRows = orderbookSection
      .locator('button, [role="button"], tr')
      .filter({ hasNotText: /호가|최근\s*체결|Order\s*Book|Trades/i })
      .filter({ hasText: /\d{1,3}(?:,\d{3})*(?:\.\d+)?/ });
    await expect(candidateRows.first()).toBeVisible();
  }

  const readVisibleRowPrices = async (): Promise<number[]> => {
    const texts = await candidateRows.allInnerTexts();
    const prices: number[] = [];
    for (const text of texts) {
      try {
        const parsed = parseUsdtText(text);
        if (parsed > 0) {
          prices.push(parsed);
        }
      } catch {
        // Ignore transient row text during live re-render
      }
    }
    return prices;
  };

  const count = Math.min(await candidateRows.count(), 12);
  let targetRow = candidateRows.first();
  let clickedPrice = parseUsdtText(await targetRow.innerText());

  for (let i = 0; i < count; i += 1) {
    const row = candidateRows.nth(i);
    const rowPrice = parseUsdtText(await row.innerText());
    if (initialPrice === null || Math.abs(rowPrice - initialPrice) > 1e-6) {
      targetRow = row;
      clickedPrice = rowPrice;
      break;
    }
  }

  await targetRow.click();

  let finalPrice = 0;
  await expect
    .poll(async () => {
      const val = (await priceInput.inputValue()).trim();
      if (val.length === 0) {
        return false;
      }
      const parsed = parseUsdtText(val);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return false;
      }
      if (initialPrice !== null && Math.abs(parsed - initialPrice) <= 1e-6) {
        return false;
      }
      if (Math.abs(parsed - clickedPrice) <= 1e-4) {
        finalPrice = parsed;
        return true;
      }
      const visibleRowPrices = await readVisibleRowPrices();
      if (visibleRowPrices.some((rowPrice) => Math.abs(parsed - rowPrice) <= 1e-4)) {
        finalPrice = parsed;
        return true;
      }
      return false;
    })
    .toBe(true);

  expect(finalPrice).toBeGreaterThan(0);
  if (initialPrice !== null) {
    expect(Math.abs(finalPrice - initialPrice)).toBeGreaterThan(1e-6);
  }

  return finalPrice;
}

export function getErrorFeedbackLocator(page: Page, container?: Locator): Locator {
  const scope = container ?? page;
  return scope
    .locator(
      '[role="alert"], [data-testid="order-form-error"], [data-testid="order-error"], [data-testid="auth-error"], [data-testid="toast-error"], [data-testid="toast"]',
    )
    .or(
      scope.getByText(
        /실패|오류|부족|존재|유효하지|보유\s*포지션이\s*있을\s*때만|변경할\s*수\s*없|포지션이\s*있|TP\/SL을\s*설정할\s*수\s*없|Cannot set TP\/SL|높아야|낮아야|기준\s*가격|초과할\s*수\s*없|POSITION_EXISTS|INVALID_TPSL|INVALID_ORDER|INSUFFICIENT_MARGIN/i,
      ),
    )
    .first();
}

export async function closePositionMarket(page: Page, symbol: E2ESymbol): Promise<void> {
  const closeBtn = page.getByTestId(`position-close-btn-${symbol}`);
  await expect(closeBtn).toBeVisible();
  await closeBtn.click();

  const confirmBtn = page
    .locator('[data-testid="confirm-close-btn"], [role="dialog"] button')
    .filter({ hasText: /확인|청산|Confirm/i })
    .first();
  if (await confirmBtn.isVisible({ timeout: 300 }).catch(() => false)) {
    await confirmBtn.click();
  }

  await expect(closeBtn).toBeHidden();
}

export async function expectChartRendered(page: Page): Promise<void> {
  const canvas = page.locator('canvas').first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(async () => {
      const box = await canvas.boundingBox();
      return box ? Math.min(box.width, box.height) : 0;
    })
    .toBeGreaterThan(100);
}
