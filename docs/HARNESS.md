# CryptoFutures Sim — 하네스 엔지니어링 현황 & 자동화 백로그 (`docs/HARNESS.md`)

> 이 문서는 **CryptoFutures Sim** 프로젝트에 현재 적용된 **하네스 엔지니어링(Harness Engineering)** 구성, 기능 개발 시 **기계 자동화 vs 에이전트 자율 vs 수동 요청**의 경계, 그리고 추후 자동화로 승격할 백로그를 정리한 기준 문서입니다.

---

## 1. 3계층 하네스 아키텍처

![AI 에이전트 개발 하네스 아키텍처](./harness-architecture.svg)

- **① AI 모델 (`LLM · Neon Extra High`)**: 코드 작성, 디버깅, 테스트 분석, 도구 호출을 판단하는 두뇌 계층
- **② 범용 에이전트 하네스 (`Antigravity`)**: 모델에 파일·터미널·브라우저 도구, 샌드박스 격리, 실행·수정 루프, 서브에이전트를 제공해 에이전트로 구동하는 런타임 계층
- **③ 프로젝트 하네스 (`Repository Harness`)**: 이 저장소 전용 **소프트 가드레일(규칙·설계·런북)**과 **하드 가드레일(정적 치팅 감사·커밋 훅·자동 테스트·CI·코드 오너)**로 에이전트의 결과물 품질과 회귀 안정성을 통제하는 계층

---

## 2. 하네스 6대 영역별 현재 구현 현황

| 영역 | 상태 | 현재 구현된 구성 요소 | 아직 미자동화 / 여지 |
|---|---|---|---|
| **1. 컨텍스트 · 절차** | ✅ 탄탄 | [`GEMINI.md`](../GEMINI.md), [`SPEC.md`](../SPEC.md), [`run-regression-e2e/SKILL.md`](../.agents/skills/run-regression-e2e/SKILL.md), [`ship-pr/SKILL.md`](../.agents/skills/ship-pr/SKILL.md), [`REVIEW_GUIDE.md`](../REVIEW_GUIDE.md), `packages/shared` 단일 계약 | UI·다이어그램 변경 시 스크린샷 자가 검수 스킬화 |
| **2. 정적 · 아키텍처 가드레일** | ✅ 강함 | [`audit-guardrails.mjs`](../scripts/audit-guardrails.mjs)(`any`·우회주석·테스트 변조·하네스 보호), [`eslint.config.mjs`](../eslint.config.mjs), [`tsconfig.base.json`](../tsconfig.base.json), [`pre-commit`](../.githooks/pre-commit) | 포매터(Prettier) 강제, 파일 300줄·모듈 의존성 경계 린트 |
| **3. 자동 검증 · 결정적 테스트** | ✅ 최상급 | [`.agents/hooks.json`](../.agents/hooks.json)(`Stop` 훅 1초 영수증 게이트), [`run-regression.mjs`](../scripts/run-regression.mjs) 7단계 Fail-Fast, Vitest 39파일·279케이스(`fast-check` PBT + V8 임계치), Playwright E2E 5파일·27케이스(격리 포트 `4001`/`5174` + `e2e.db` 자동 초기화 + `MARKET_MODE=mock`) | — |
| **4. 보안 · 권한 · 공급망** | 🟡 부분 구현 | [`.github/CODEOWNERS`](../.github/CODEOWNERS), `--protect-harness`, `JWT_SECRET` Fail-Fast, `/api/test/*` 3중 킬스위치 | GitHub 서버 측 Ruleset 강제, Secret Scanning(`gitleaks`), `npm audit` CI 게이트 |
| **5. 시각 · 성능 · 접근성** | 🟡 기초 단계 | E2E 콘솔·네트워크·4xx/5xx 0에러 검사, 수동 `/browser` 실데이터(`MARKET_MODE=auto`) 검수 | Visual Regression 스냅샷 비교, Vite 번들 크기 예산(코드 스플리팅), Lighthouse CI |
| **6. 배포 · 운영 · 관측성** | ⚪ 미도입 | 로컬 개발 + GitHub Actions CI 검증 단계 | PR 프리뷰 배포, 배포 후 스모크 테스트, 운영 에러 수집·자동 회귀 분석 |

---

## 3. 검증 4단계 순서 & 기능 추가 요청 시 자동화 경계표

실제 작업 순서 기준의 검증 4단계는 다음과 같습니다 *(상세 실행 절차: [`TESTING.md`](../TESTING.md))*:
1. **1단계 · 로컬 전체 회귀** (`npm run test:regression`) — 구현 직후 커밋 전 7단계 Fail-Fast 검증
2. **2단계 · 실데이터 브라우저 시각 검수** (`MARKET_MODE=auto`, 포트 `4000`/`5173`) — UI·차트 변경 시 커밋 전 눈검수
3. **3단계 · 커밋 직전 게이트** ([`.githooks/pre-commit`](../.githooks/pre-commit)) — `git commit` 시 staged diff 변조·하네스 보호·린트·타입 자동 차단
4. **4단계 · 원격 클린 서버 검증** ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) — `git push` / PR 시 클린 Linux에서 전체 빌드·Vitest·프로덕션 E2E 자동 재검증

에이전트에게 별도 부가 지시 없이 **"OO 기능 추가해 줘"**라고만 요청했을 때의 현재 자동화 동작 구분입니다.

### ① 기계가 100% 자동 실행하는 것 *(하드 트리거)*
> 현재 저장소는 **대화 시작 · 1단계 에이전트 턴 종료(`Stop` 훅) · 3단계 커밋 · 4단계 푸시/PR** 4개 시점에 기계적 자동화가 걸려 있습니다.

- **대화 시작 시**: [`GEMINI.md`](../GEMINI.md)가 에이전트 규칙으로 자동 주입
- **1단계 에이전트 턴 종료 시** ([`.agents/hooks.json`](../.agents/hooks.json) → [`scripts/stop-regression-gate.mjs`](../scripts/stop-regression-gate.mjs)):
  - 런타임·실행 설정 변경(면제 대상인 `**/*.md` · `docs/**/*.{svg,png,jpg,jpeg,webp,gif,pdf}` · `.gitignore`/`.gitattributes`/`.editorconfig`/`.env.example`/`LICENSE`/`.vscode/**` 제외; `apps/web/public/**` 등 앱 에셋과 빌드/DB/훅 설정은 검증 대상 유지)이 감지되었는데 현재 변경분 지문과 일치하는 `npm run test:regression` 7단계 통과 영수증(`.git/antigravity-regression-receipt.json`)이 없으면 **1초 만에 `{"decision":"continue"}`를 반환해 종료를 차단**하고 전체 회귀 통과를 강제 *(매 새 사용자 턴의 `continuationActive === false`에서 정상 작동하며, 동일 턴 내 1회 재실행 이후 `continuationActive === true` 또는 사용자 취소·에러 종료 시 무한루프 방지 통과 — 미전달 환경은 `executionNum >= 2` 폴백)*
- **3단계 `git commit` 시** ([`.githooks/pre-commit`](../.githooks/pre-commit)):
  1. `node scripts/audit-guardrails.mjs --staged --protect-harness` *(억제 주석·`any`·테스트 삭제/약화·하네스 보호 파일 변경 차단)*
  2. `npm run lint`
  3. `npm run typecheck`
  *(단, `regression-fingerprint.mjs --staged-exempt` 기준의 면제 파일만 staged된 커밋은 자동 스킵)*
- **4단계 `git push` / PR 시** ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):
  1. Job 1: `audit:guardrails` → PR diff 감사(`harness-change` 라벨 없으면 `--protect-harness` 차단) → `db:generate` → `lint` → `typecheck` → `build` → `test:coverage`
  2. Job 2 *(Job 1 통과 시)*: 프로덕션 빌드 대상 `Playwright E2E`
  *(단, Tier 0 면제 파일만 바뀐 푸시/PR은 `paths-ignore`로 자동 스킵)*

### ② 에이전트가 지침을 보고 스스로 실행하는 것 *(소프트 트리거)*
- [`SPEC.md`](../SPEC.md) · [`docs/COPILOT_SPEC.md`](./COPILOT_SPEC.md) 및 `packages/shared` 계약·Zod·`UserLock`+`$transaction` 패턴 준수
- 신규 기능 단위/통합 테스트 작성 *(버그 수정 시 실패 테스트 선행)*
- 작업 중 빠른 검증(`lint`, `typecheck`, `test`) 및 1단계 완료 전 `npm run test:regression` 실행 *(빠뜨려도 ①의 `Stop` 훅이 자동 차단)*
- **문서 동기화**: 기능·API/DB 스키마·환경 변수·테스트 스위트 변경 시 영향받는 문서(`SPEC.md`, `docs/COPILOT_SPEC.md`, `README.md`, `TESTING.md`, `REVIEW_GUIDE.md`, `docs/HARNESS.md`)를 실제 구현 상태에 맞춰 함께 갱신

### ③ 별도 요청 없이는 자동으로 안 하는 것 *(수동 트리거)*
1. **2단계 실데이터 라이브 브라우저 시각 검수 (`MARKET_MODE=auto`)**: 자동 E2E는 `mock` 시세 기준이므로 실제 Binance 실시간 화면 검수는 별도 요청 시 수행
2. **3·4단계 트리거(`git commit` / `git push` / PR 생성)**: 코드·테스트·1단계 회귀 통과까지만 수행하며 커밋·푸시는 명시적 요청 시에만 실행 *(따라서 `pre-commit`과 CI는 커밋·푸시 시점에 발동)*
3. **하네스·CI·훅 설정 파일 수정**: 보호 규칙상 사용자의 명시적 요청 없이는 수정하지 않음

> **실전 프롬프트 팁**: 기능 추가 후 실데이터 화면 검수나 브랜치·PR까지 한 번에 원하면 *"구현 후 외부 크롬 실데이터 검수하고 `ship-pr`로 PR 올려줘"*처럼 ③ 항목만 덧붙이면 됩니다.

---

## 4. 로컬 잠금 vs 원격 잠금의 보안 경계

| 계층 | 역할 | 한계 및 보완 |
|---|---|---|
| **로컬 `pre-commit` (`--protect-harness`)** | AI의 실수·임의 하네스 수정 차단 *(안전핀)* | 로컬 PC에서는 사람과 AI가 같은 OS 계정 권한을 공유하므로 `ALLOW_HARNESS_EDIT=1`이나 `--no-verify`의 기술적 우회 자체는 원천 차단 불가 |
| **GitHub 원격 (`Ruleset` + `CODEOWNERS` + `harness-change` 라벨)** | 권한 분리 기반의 실제 강제 잠금 *(자물쇠)* | `master` 직접 푸시 차단 + Code Owner 승인 필수 + 토큰에서 `workflow` 스코프 제외 시 **사람 승인 없이 메인 반영 물리적 불가** |

---

## 5. 추후 자동화 백로그 (Soft → Hard 승격 로드맵)

반복 작업이나 누락 위험이 커질 때 우선순위 순으로 하나씩 ①(기계적 자동화)로 승격합니다.

### P0 · 즉시 효과
- [x] **에이전트 `Stop` 훅(1초 영수증 검사) 도입 ([`.agents/hooks.json`](../.agents/hooks.json))**: 코드 변경 시 최신 `npm run test:regression` 통과 영수증이 없으면 종료를 차단(`{"decision":"continue"}`)해 1단계 로컬 전체 회귀를 기계 자동화로 승격
- [ ] **GitHub Branch Ruleset (`master`) 활성화**: 직접 `push` 금지, PR 필수, `Require review from Code Owners` 활성화, `Audit, Static Checks, Build & Vitest` · `Playwright E2E Regression` 필수 체크 등록 *(※ 필수 체크 활성화 시에는 `ci.yml`의 `paths-ignore`를 잡 내부 경로 필터 패스스루 방식으로 전환해야 문서·이미지 전용 PR이 대기 상태로 막히지 않음)*
- [ ] **에이전트용 GitHub 토큰 권한 분리**: `workflow` 스코프를 제외해 `.github/workflows/` 원격 푸시를 서버 단에서 차단

### P1 · 코드 품질 · 보안 가드레일 보강
- [ ] **Secret Scanning / `gitleaks` 도입**: 실수로 API 키·토큰·`.env` 비밀값이 커밋/푸시되는 것을 `pre-commit` 및 CI에서 자동 차단
- [ ] **의존성 취약점 감사(`npm audit`) CI 게이트**: High/Critical 보안 취약점 자동 감지
- [ ] **시각 자가 피드백 스킬화 (`.agents/skills/`)**: UI·SVG·다이어그램 변경 시 Playwright 렌더링 → 라이트/다크 스크린샷 캡처 → 멀티모달 눈검수 절차를 재사용 스킬로 고정
- [ ] **문서 동기화 / 파일 길이·의존성 경계 검사 검토**: `GEMINI.md`의 소프트 규칙(파일 300줄 권장, `packages/shared` 단방향 의존성 등) 중 자주 어겨지는 항목을 ESLint/스크립트로 승격
- [ ] **코드 포매터(Prettier) 통일**: `format:check`를 린트/CI 단계에 편입

### P2 · 실서비스 배포 확장 시
- [ ] **Playwright Visual Regression 스냅샷**: 핵심 트레이딩 화면(`/trade`, `/portfolio`, `/leaderboard`) 레이아웃 깨짐 자동 감지
- [ ] **번들 크기 예산 & 코드 스플리팅**: 현재 `apps/web` 단일 청크(`~620 kB`) 분리 및 번들 상한 게이트 추가
- [ ] **PR 프리뷰 배포 + 배포 후 스모크 테스트 + 에러 관측성(Sentry 등)**: 실제 배포 파이프라인 및 운영 장애 → 회귀 테스트 환류 루프 구축
