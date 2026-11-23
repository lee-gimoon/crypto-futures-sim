---
name: run-regression-e2e
description: >-
  Run the full CryptoFutures Sim verification and Playwright E2E regression gate
  on Windows without port collisions, stale e2e.db schemas, or mock/auto mode
  mix-ups. Use whenever executing full regression verification, running
  Playwright E2E tests, or switching between live dev server and E2E runs.
---

# CryptoFutures Sim Regression & E2E Runbook

## Prerequisites & Pitfalls on Windows

1. **Shell syntax**: Windows PowerShell 5.1 does not support `&&`. Run each
   verification script as its own command.
2. **Avoid `MARKET_MODE=auto` collision**: `playwright.config.ts` sets
   `reuseExistingServer: !process.env.CI` on ports `4000` and `5173`. If a live
   `npm run dev` (`MARKET_MODE=auto`) server is already running, stop it before
   running Playwright so Playwright boots fresh `MARKET_MODE=mock` servers.
3. **Ensure `e2e.db` schema exists**: `playwright.config.ts` points the server
   to `DATABASE_URL=file:./e2e.db`. If `apps/server/prisma/e2e.db` does not
   exist or `schema.prisma` changed, push the schema first:
   ```powershell
   $env:DATABASE_URL='file:./e2e.db'; npm run db:push
   ```
4. **Ensure Chromium binary is installed**: If Playwright reports missing
   `chrome-headless-shell.exe`, install Chromium once:
   ```powershell
   npx playwright install chromium
   ```

## Full Verification Sequence

Run the static & Vitest gates first, then Playwright E2E:

1. `npm run lint` — must exit 0 with 0 errors and 0 warnings.
2. `npm run typecheck` — must exit 0 across `shared`, `server`, and `web`.
3. `npm run build` — must exit 0 across `shared`, `server`, and `web`.
4. `npm test` — all Vitest suites (`shared`, `server`, `web`) must pass 100%.
5. Stop any running live `npm run dev` daemon on ports `4000`/`5173`.
6. `npm run test:e2e` — all Playwright Chromium specs (`e2e/auth.spec.ts`,
   `e2e/trading-flow.spec.ts`, `e2e/portfolio-leaderboard.spec.ts`) must pass
   with 0 console/network errors.

## Resuming Live Preview

After `npm run test:e2e` finishes, if the user wants to browse the live app with
real Binance Futures data (`MARKET_MODE=auto`), restart `npm run dev` and open
`http://localhost:5173`.
