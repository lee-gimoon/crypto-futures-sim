---
name: ship-pr
description: >-
  Safely create a dedicated feature/fix branch, verify the regression receipt and
  guardrails, commit changes (triggering pre-commit), push the branch to origin,
  and open a GitHub Pull Request so CI runs automatically without ever pushing
  directly to master/main. Use when the user asks to "ship-pr", "PR 올려줘",
  "브랜치 따서 커밋·PR 해줘", or package finished work into a PR.
---

# CryptoFutures Sim — Safe Branch, Commit & PR Runbook (`ship-pr`)

## Non-Negotiable Safety Rules

1. **Never push directly to `master` or `main`**. Always create or use a dedicated branch (`feat/<slug>`, `fix/<slug>`, `chore/<slug>`, `docs/<slug>`).
2. **Never bypass gates silently**: Never use `git commit --no-verify`, and never set `ALLOW_HARNESS_EDIT=1` or add the `harness-change` PR label without explicit user confirmation in this conversation.
3. **Never commit secrets or local DB files**: Verify `.env`, `apps/server/.env`, and `apps/server/prisma/*.db*` are not staged.
4. **Windows PowerShell 5.1 compatibility**: Run commands separately (do not chain with `&&`).

---

## Step-by-Step Procedure

### 1. Inspect Workspace & Branch
1. Check current branch and changed files:
   ```powershell
   git branch --show-current
   git status --short
   ```
2. If there are no changes to commit, stop and inform the user.
3. If the current branch is `master` or `main`, create and switch to a descriptive branch (keeping uncommitted changes intact):
   ```powershell
   git checkout -b feat/<short-kebab-summary>
   ```
   *(Use `fix/` for bug fixes, `docs/` for documentation-only changes, `chore/` for harness/tooling updates. If already on a non-main branch, keep using it.)*

### 2. Verify Regression Receipt (Non-`.md` Changes)
1. Determine whether any changed or untracked file is non-`.md`.
2. If non-`.md` files changed:
   - Check whether the current workspace already matches the stamped receipt in `.git/antigravity-regression-receipt.json` by running the gate check:
     ```powershell
     '{}' | node scripts/stop-regression-gate.mjs
     ```
   - If the output contains `"decision":"continue"` (missing or outdated receipt), run the full 7-gate regression suite first and confirm 0 errors:
     ```powershell
     npm run test:regression
     ```
3. If only `.md` files changed, skip `npm run test:regression` (matching `pre-commit` and CI `paths-ignore`).

### 3. Check Protected Harness Files
1. Run strict guardrail check on the working tree:
   ```powershell
   npm run audit:guardrails:strict
   ```
2. If violations are `[protected-harness]` **only**:
   - List the exact protected harness files modified.
   - Ask the user for explicit confirmation to commit them using `ALLOW_HARNESS_EDIT=1` and to add the `harness-change` label on the PR (required by `.github/workflows/ci.yml`).
   - Do **not** proceed with `ALLOW_HARNESS_EDIT=1` until the user confirms.
3. If any non-harness violation exists (`ts-ignore`, `eslint-disable`, `any`, `deleted-test`, `assertion-drop`, `.skip`/`.only`), fix it before committing.

### 4. Stage & Commit (Triggers Stage 3 `.githooks/pre-commit`)
1. Stage intended files explicitly (avoid blindly staging stray temporary files) and verify staged list:
   ```powershell
   git status --short
   git diff --cached --stat
   ```
2. Commit using a concise Conventional Commit message (`feat:`, `fix:`, `chore:`, `docs:`):
   ```powershell
   git commit -m "<type>: <concise summary>"
   ```
   *(If the user explicitly approved protected harness edits in Step 3, run in PowerShell:)*
   ```powershell
   $env:ALLOW_HARNESS_EDIT="1"; git commit -m "<type>: <concise summary>"; Remove-Item Env:ALLOW_HARNESS_EDIT
   ```
3. Confirm `.githooks/pre-commit` passed with exit code `0`.

### 5. Push Branch to `origin`
1. Push the feature branch (never `master`/`main`):
   ```powershell
   git push -u origin <branch-name>
   ```

### 6. Create GitHub Pull Request (Triggers Stage 4 CI)
1. Check whether GitHub CLI (`gh`) is available and authenticated:
   ```powershell
   gh auth status
   ```
2. If `gh` is authenticated, create the PR targeting `master` with a structured Korean summary:
   - Include: **변경 요약**, **주요 수정 파일**, **검증 결과** (`npm run test:regression` / Vitest / Playwright E2E 여부, 또는 `.md` 전용 스킵 사유), **체크리스트**.
   - If the user explicitly approved protected harness edits, add `--label harness-change`.
   ```powershell
   gh pr create --base master --title "<type>: <concise summary>" --body "<structured markdown body>"
   ```
3. If `gh` is not installed or not authenticated:
   - Read `git remote get-url origin`, construct the GitHub compare URL (`https://github.com/<owner>/<repo>/compare/master...<branch-name>?expand=1`), and provide the clickable URL plus ready-to-paste PR title/body to the user.

### 7. Report Back
Return:
- Created branch name & commit SHA
- PR URL (or 1-click compare URL if `gh` unavailable)
- Summary of verification gates passed (local `test:regression` receipt / `pre-commit` / GitHub Actions CI triggered)
