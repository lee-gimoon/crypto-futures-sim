import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  computeWorkspaceFingerprint,
  readRegressionReceipt,
} from './regression-fingerprint.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MAX_FORCED_CONTINUATIONS = 2;

function readStdinText() {
  try {
    if (process.stdin.isTTY) return '';
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function parsePayload(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === 'object' && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function resolveStartDir(payload) {
  if (typeof payload.cwd === 'string' && payload.cwd.trim()) {
    return payload.cwd.trim();
  }
  if (
    Array.isArray(payload.workspacePaths) &&
    typeof payload.workspacePaths[0] === 'string' &&
    payload.workspacePaths[0].trim()
  ) {
    return payload.workspacePaths[0].trim();
  }
  return path.resolve(__dirname, '..');
}

function formatFileSummary(files) {
  const preview = files.slice(0, 5).join(', ');
  return files.length > 5 ? `${preview} 외 ${files.length - 5}개` : preview;
}

export function evaluateStopGate(payload = {}) {
  if (payload.fullyIdle === false) {
    return {};
  }

  const terminationReason =
    typeof payload.terminationReason === 'string' ? payload.terminationReason : '';
  if (terminationReason && terminationReason !== 'NO_TOOL_CALL') {
    return {};
  }

  if (typeof payload.continuationActive === 'boolean') {
    if (payload.continuationActive) {
      return {};
    }
  } else {
    const executionNum =
      typeof payload.executionNum === 'number' && Number.isFinite(payload.executionNum)
        ? payload.executionNum
        : 0;
    if (executionNum >= MAX_FORCED_CONTINUATIONS) {
      return {};
    }
  }

  const startDir = resolveStartDir(payload);
  const state = computeWorkspaceFingerprint(startDir);
  if (!state || !state.fingerprint || state.relevantFiles.length === 0) {
    return {};
  }

  const receipt = readRegressionReceipt(state.receiptPath);
  if (receipt && receipt.fingerprint === state.fingerprint) {
    return {};
  }

  const fileList = formatFileSummary(state.relevantFiles);
  const previousNote = receipt
    ? ` (이전 통과 영수증 #${receipt.fingerprint.slice(0, 10)} 이후 코드가 다시 변경됨)`
    : '';

  return {
    decision: 'continue',
    reason: `코드 변경이 감지되었지만 현재 작업 상태(#${state.shortFingerprint})에 대한 \`npm run test:regression\` 7단계 전체 통과 영수증이 없습니다${previousNote}. 변경 파일: ${fileList}. \`npm run test:regression\`을 실행해 7단계 모두 통과시킨 뒤 완료 보고하세요.`,
  };
}

function main() {
  const payload = parsePayload(readStdinText());
  const result = evaluateStopGate(payload);
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  const entryPath = path.resolve(process.argv[1]);
  const modulePath = fileURLToPath(import.meta.url);
  return process.platform === 'win32'
    ? entryPath.toLowerCase() === modulePath.toLowerCase()
    : entryPath === modulePath;
}

if (isDirectExecution()) {
  main();
}
