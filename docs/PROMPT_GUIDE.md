# CryptoFutures Sim — 실전 프롬프트 가이드 (`docs/PROMPT_GUIDE.md`)

> 이 문서는 **CryptoFutures Sim** 저장소에서 AI 코딩 에이전트(Antigravity)에게 **기능 추가 · AI 코파일럿 확장 · 버그 수정 · 실데이터 검수 · 커밋/PR**을 요청할 때 바로 복사해 쓸 수 있는 실전 프롬프트 치트시트입니다.

---

## 1. 먼저 알아둘 것: 이 프로젝트의 설계서(SSOT) 2개 구분

이 프로젝트는 기능 영역에 따라 단일 진실 공급원(SSOT) 설계서가 **2개로 분리**되어 있습니다. 프롬프트 맨 앞에 **어느 설계서를 기준으로 볼지** 짚어 주면 에이전트가 훨씬 정확하게 움직입니다.

| 작업 영역 | 참조할 설계서 | 대상 범위 |
|---|---|---|
| **거래소 코어** | [`SPEC.md`](../SPEC.md) | 인증 · 가상계좌 · Binance 시세 · 선물 체결/청산/펀딩 엔진 · 차트/호가/주문폼 · 포트폴리오 · 리더보드 |
| **AI 트레이딩 코파일럿** | [`docs/COPILOT_SPEC.md`](./COPILOT_SPEC.md) | Gemini API(`@google/genai`) · Google Search Grounding · 기술지표/파생지표 · 코파일럿 가드레일/Rate Limit · 우측 드로어 UI · 세션/프리셋 DB |
| **코어 + 코파일럿 공통** | [`SPEC.md`](../SPEC.md) + [`docs/COPILOT_SPEC.md`](./COPILOT_SPEC.md) | 신규 심볼 추가, 신규 주문 유형을 코파일럿 액션에도 연동, 계좌 리셋/공유 DTO(`packages/shared`) 변경 |

---

## 2. 말 안 해도 자동으로 하는 것 vs 프롬프트에 꼭 써야 하는 것

> 상세 경계는 [`docs/HARNESS.md`](./HARNESS.md) 섹션 3에 정리되어 있습니다.

- **말 안 해도 자동 실행 (하드/소프트 가드레일):**
  - [`GEMINI.md`](../GEMINI.md) 코딩 규칙 준수 (`any` 금지, Zod 검증, `UserLock` + `$transaction`)
  - 코드 수정 시 `Stop` 훅이 **`npm run test:regression` 7단계(가드레일·린트·타입·빌드·Vitest 커버리지·Playwright E2E)** 통과 영수증 자동 강제
  - 영향받는 문서(`SPEC.md`, `README.md`, `TESTING.md` 등) 동기화
- **프롬프트에 명시해야 실행하는 것:**
  1. **실데이터 라이브 브라우저 검수** (`MARKET_MODE=auto` 실제 Binance 시세 / `GEMINI_API_KEY` 기반 `Gemini Live` 실호출 검수)
  2. **브랜치 생성 · 커밋 · 푸시 · GitHub PR 생성** (`ship-pr`)
  3. **하네스 보호 파일 수정** (`.github/workflows/`, `vitest.config.ts`, `playwright.config.ts` 등 — 반드시 명시적 승인 필요)

---

## 3. 상황별 복붙 프롬프트 모음

### 3.1 거래소 코어 기능 추가 (`SPEC.md` 기준)

#### A. 작은~중간 기능 바로 구현
```text
SPEC.md 읽고 거래소 코어에 [원하는 기능: 예) 심볼 즐겨찾기 / 트레일링 스탑 주문] 추가해 줘.
packages/shared 계약, 백엔드 엔진, 프론트 UI, 단위/통합/E2E 테스트까지 같이 구현하고 test:regression 통과시켜 줘.
```

#### B. 설계부터 같이 합의한 뒤 구현 (추천: 복잡한 기능)
```text
/plan SPEC.md 기준으로 [원하는 기능] 설계하고 구현 계획 먼저 세워 줘.
기존 선물 수식·DB 스키마·API에 미치는 영향부터 정리해 줘.
```
*(요구사항이 아직 모호하면 `/plan` 대신 `/grill-me`로 먼저 질문·합의 가능)*

#### C. 큰 기능 끝까지 자율 완주 (장시간 작업)
```text
/goal SPEC.md 기준으로 [원하는 기능] 설계서 업데이트부터 백엔드·프론트·테스트·문서 동기화까지 순서대로 끝까지 구현해 줘.
```

---

### 3.2 AI 트레이딩 코파일럿 기능 추가/개선 (`docs/COPILOT_SPEC.md` 기준)

#### A. 코파일럿 기능 확장 (가드레일 · 지표 · 프롬프트 · 드로어 UX)
```text
docs/COPILOT_SPEC.md 읽고 AI 트레이딩 코파일럿에 [원하는 기능: 예) 손익비(R:R) 표시 / 매매 복기 모드 / 멀티 타임프레임 요약 카드] 추가해 줘.
MockCopilotProvider와 GeminiCopilotProvider 양쪽 다 반영하고 단위·API·E2E 테스트까지 통과시켜 줘.
```

#### B. 코파일럿에 새 매매 액션 추가 (코어 + 코파일럿 양쪽 연동)
```text
SPEC.md와 docs/COPILOT_SPEC.md 둘 다 읽고,
[원하는 기능: 예) 격리 증거금 추가/제거(ADJUST_MARGIN)를 AI 코파일럿 액션에도 연동] 구현해 줘.
packages/shared DTO·Zod, guardrails, action-executor, Mock/Gemini 프로바이더, CopilotActionCard, 테스트와 두 스펙 문서까지 함께 동기화해 줘.
```

#### C. 코파일럿 대규모 기능 설계 → 단계별 완주
```text
/plan docs/COPILOT_SPEC.md 기준으로 [원하는 코파일럿 기능]을 Phase별 구현 계획으로 정리하고 docs/COPILOT_SPEC.md에 반영해 줘.
```
*(계획 확정 후:)*
```text
/goal docs/COPILOT_SPEC.md 읽고 새로 추가된 Phase를 순서대로 끝까지 구현하고 검증해 줘.
```

---

### 3.3 버그 수정 (회귀 방지 테스트 선행)

```text
[증상 설명: 예) 교차 마진 포지션 보유 중 코파일럿으로 청산할 때 잔고 표기가 즉시 갱신되지 않아]
원인 먼저 파악하고, GEMINI.md 규칙대로 이 버그를 재현하는 실패 테스트(Vitest 또는 Playwright)를 먼저 추가한 뒤 수정하고 test:regression 통과시켜 줘.
```

---

### 3.4 실데이터 브라우저 검수 (`MARKET_MODE=auto` / `Gemini Live`)

#### A. 실제 Binance 실시간 시세 화면 검수
```text
MARKET_MODE=auto로 로컬 서버 띄워서 외부 크롬(Chrome DevTools MCP)으로 [확인할 화면/기능] 실데이터 시각 검수하고 Console/Network 0에러 확인해 줘.
```

#### B. `.env`에 `GEMINI_API_KEY` 입력 후 실제 Gemini Live 실호출 검수
```text
apps/server/.env에 GEMINI_API_KEY 넣어 뒀어.
MARKET_MODE=auto로 서버 띄워서 외부 크롬으로 AI 코파일럿이 Gemini Live 배지로 연결되는지,
실제 Google Search Grounding 출처 링크와 구조화 주문 제안 카드가 정상 동작하고 체결까지 되는지 실호출 검수해 줘.
```

---

### 3.5 브랜치 생성 · 커밋 · 푸시 · PR 올리기 (`ship-pr`)

#### A. 기본 (현재 작업 그대로 안전하게 브랜치·커밋·PR)
```text
ship-pr
```
또는 한국어로:
```text
브랜치 따서 커밋하고 PR 올려줘
```

#### B. 새 브랜치 이름을 직접 지정해서 깔끔하게 분리하고 싶을 때
```text
master 기준으로 새 브랜치 feat/ai-trading-copilot 따서 지금 작업분 커밋하고 PR 올려줘 (ship-pr)
```

#### C. 하네스 보호 파일(`ci.yml`, `vitest.config.ts` 등)까지 의도적으로 수정해서 올릴 때
```text
하네스 보호 파일 변경 승인할게. ALLOW_HARNESS_EDIT=1과 harness-change 라벨 포함해서 ship-pr 해 줘.
```

---

### 3.6 기능 구현 + 실데이터 검수 + PR까지 한 번에 시키기

```text
/goal docs/COPILOT_SPEC.md 읽고 [원하는 기능] 구현해 줘.
완료 후 MARKET_MODE=auto 외부 크롬 실데이터 검수까지 마치고,
마지막에 feat/[브랜치명] 브랜치로 ship-pr 해서 PR 올려줘.
```

---

### 3.7 코드 품질 감사 & 교차 리뷰 (새 대화 세션 추천)

```text
/boost REVIEW_GUIDE.md 기준으로 최근 변경된 [apps/server/src/copilot/ 또는 apps/server/src/engine/]만 감사해 줘.
칭찬 없이 동시성 레이스, 인증/IDOR, 비밀키/외부 입력, 리소스 누수 결함만 근거 라인과 함께 보고해 줘.
```

---

## 4. 슬래시 명령어 & 프로젝트 스킬 빠른 치트시트

| 명령어 / 키워드 | 언제 쓰나? |
|---|---|
| `/plan` | 코딩 전에 아키텍처·변경 파일·테스트 계획을 먼저 검토하고 싶을 때 |
| `/grill-me` | 아이디어만 있고 세부 정책(예외 처리, UX, 가드레일)을 질문받으며 확정하고 싶을 때 |
| `/goal` | 여러 Phase에 걸친 긴 작업을 중간에 멈추지 않고 끝까지 완주시키고 싶을 때 |
| `/teamwork` | 백엔드·프론트·E2E처럼 덩치가 큰 작업을 병렬 워커로 나눠 처리할 때 |
| `/boost` | 고난도 버그 추적, 정밀 리팩터링, 보안/동시성 심층 감사가 필요할 때 |
| `/compact` | 대화가 길어져서 컨텍스트를 요약·정리하고 이어가고 싶을 때 |
| `/learn` | 에이전트에게 교정한 규칙이나 환경 노하우를 영구 지침으로 저장하고 싶을 때 |
| `ship-pr` | 회귀 영수증·가드레일 확인 → 안전 브랜치 커밋(`pre-commit`) → 푸시 → GitHub PR 생성 |
| `run-regression-e2e` | Windows 포트 충돌/`e2e.db` 꼬임 없이 7단계 회귀 + Playwright E2E 실행 |
