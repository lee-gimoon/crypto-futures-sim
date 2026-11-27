---
name: run-regression-e2e
description: >-
  Run the full CryptoFutures Sim verification and Playwright E2E regression gate
  on Windows without port collisions, stale e2e.db schemas, or mock/auto mode
  mix-ups. Use whenever executing full regression verification, running
  Playwright E2E tests, or switching between live dev server and E2E runs.
---

# CryptoFutures Sim Regression & E2E Runbook

## Isolated Deterministic E2E Setup

1. **Isolated ports (`4001` / `5174`)**: `playwright.config.ts` boots dedicated
   E2E servers on ports `4001` (API/WS) and `5174` (Vite web) with
   `reuseExistingServer: false`, so a live `npm run dev` server on `4000`/`5173`
   never collides with Playwright runs.
2. **Automatic fresh `e2e.db` reset**: `scripts/start-e2e-server.mjs` removes
   stale `apps/server/prisma/e2e.db*` files and runs `prisma db push --skip-generate`
   before booting the server with `MARKET_MODE=mock`, `MOCK_AUTO_TICK=false`, and
   `ENABLE_TEST_CONTROLS=true`.
3. **Ensure Chromium binary is installed**: If Playwright reports missing
   `chrome-headless-shell.exe`, install Chromium once:
   ```powershell
   npx playwright install chromium
   ```
4. **Single cross-platform command**: `npm run test:regression` invokes
   `scripts/run-regression.mjs` directly (no PowerShell `&&` issues) and runs
   every gate sequentially.

## Full Verification Sequence

Run the unified gate:
```powershell
npm run test:regression
```

Or run individual gates as needed:
1. `npm run audit:guardrails` — 0 suppression/test-tampering violations.
2. `npm run db:generate` — Prisma Client matches `schema.prisma`.
3. `npm run lint` — 0 ESLint errors/warnings.
4. `npm run typecheck` — builds `shared` first, then 0 TypeScript errors across `server`, `web`, and `e2e`.
5. `npm run build` — production build passes across all workspaces (`shared`, `server`, `web`).
6. `npm run test:coverage` — all Vitest unit, property-based, component, and integration suites pass 100% and satisfy V8 coverage thresholds.
7. `npm run test:e2e` (with `E2E_USE_BUILD=true` in `test:regression` and CI) — all Playwright Chromium specs (`e2e/auth.spec.ts`,
   `e2e/trading-flow.spec.ts`, `e2e/portfolio-leaderboard.spec.ts`,
   `e2e/deterministic-events.spec.ts`) pass against the built server/web artifacts with 0 console/network errors.

## Resuming Live Preview

Live preview (`npm run dev`, `MARKET_MODE=auto`) runs on `http://localhost:5173`
and API `http://localhost:4000`, completely isolated from E2E runs.
