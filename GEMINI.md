# Project Rules (GEMINI.md)

> 이 파일은 이 프로젝트에서 작업하는 모든 AI 에이전트(메인 에이전트 및 `/teamwork` 병렬 워커)가 자동으로 읽고 따르는 공통 규칙입니다.
> 프로젝트 주제와 기술 스택이 확정되면 아래 `[확정 후 기입]` 항목을 업데이트합니다.

## 1. 프로젝트 개요
- 프로젝트명: `[확정 후 기입]`
- 핵심 목표: `[확정 후 기입]`

## 2. 기술 스택
- Frontend: `[확정 후 기입 - 예: Next.js (App Router) + TypeScript (strict) + Tailwind CSS]`
- Backend / API: `[확정 후 기입 - 예: Next.js Route Handlers 또는 FastAPI]`
- Database: `[확정 후 기입 - 예: Prisma + SQLite / PostgreSQL]`
- Package Manager: `[확정 후 기입 - 예: pnpm / npm]`

## 3. 아키텍처 & 코딩 규칙
- 설계 문서 `SPEC.md`를 단일 진실 공급원(SSOT)으로 따른다.
- 프론트엔드와 백엔드가 공유하는 API 요청/응답 타입은 `src/types/api.ts`에 단일 정의한다.
- 병렬 개발(`/teamwork`) 중 `src/types/api.ts`와 DB 스키마는 사전 합의 없이 임의로 수정하지 않는다.
- TypeScript `any` 사용을 금지하고, 모든 외부 입력은 스키마 검증(Zod 등)을 거친다.
- 컴포넌트와 모듈은 역할 단위로 분리하며, 한 파일이 과도하게 길어지지 않도록 유지한다(권장 300줄 이하).
- 비밀키·API 키는 절대 코드에 하드코딩하지 않고 환경 변수(`.env`)로만 관리한다.

## 4. 완료 전 필수 검증 (Verification Gate)
작업 완료를 보고하기 전에 아래 명령어가 에러 0건으로 통과해야 한다:
1. 린트: `npm run lint`
2. 타입 체크: `npx tsc --noEmit`
3. 프로덕션 빌드: `npm run build`
4. 테스트(존재 시): `npm test`

## 5. Git 운영 규칙
- 마일스톤(초기 세팅, 공통 뼈대, 기능 구현, 검증 완료) 단위로 의미 있는 커밋을 남긴다.
- 동작하지 않거나 빌드가 깨진 상태의 코드는 메인 브랜치에 커밋하지 않는다.
