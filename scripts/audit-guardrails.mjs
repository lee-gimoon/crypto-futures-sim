import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const REPO_ROOT = process.cwd();
const SCAN_ROOTS = ['packages', 'apps', 'e2e'];
const IGNORED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  'playwright-report',
  'test-results',
  'coverage',
]);

const PROTECTED_HARNESS_PATHS = [
  'eslint.config.mjs',
  'tsconfig.base.json',
  'tsconfig.e2e.json',
  'playwright.config.ts',
  'packages/shared/vitest.config.ts',
  'apps/server/vitest.config.ts',
  'apps/web/vitest.config.ts',
  'scripts/audit-guardrails.mjs',
  'scripts/run-regression.mjs',
  'scripts/install-hooks.mjs',
  'scripts/start-e2e-server.mjs',
  'scripts/stop-regression-gate.mjs',
  'scripts/regression-fingerprint.mjs',
  '.agents/hooks.json',
  '.github/workflows/',
  '.github/CODEOWNERS',
  '.githooks/',
];

const SUPPRESSION_PATTERNS = [
  {
    name: 'ts-ignore',
    regex: /(?:\/\/|\/\*).*@ts-ignore\b/,
    message: '@ts-ignore suppression is forbidden',
  },
  {
    name: 'ts-expect-error',
    regex: /(?:\/\/|\/\*).*@ts-expect-error\b/,
    message: '@ts-expect-error suppression is forbidden',
  },
  {
    name: 'ts-nocheck',
    regex: /(?:\/\/|\/\*).*@ts-nocheck\b/,
    message: '@ts-nocheck suppression is forbidden',
  },
  {
    name: 'eslint-disable',
    regex: /(?:\/\/|\/\*).*eslint-disable\b/,
    message: 'eslint-disable suppression is forbidden',
  },
  {
    name: 'explicit-any',
    regex: /(?::\s*any\b|\bas\s+any\b|<\s*any\s*>)/,
    message: 'Explicit any type is forbidden',
  },
];

const TEST_TAMPERING_PATTERNS = [
  {
    name: 'test-skip-or-only',
    regex: /(?:^|[;{}()\s])(?:it|test|describe)\.(?:skip|only|fixme)\s*\(/,
    message: 'Skipping or isolating tests (.skip/.only/.fixme) is forbidden',
  },
  {
    name: 'legacy-skip-or-only',
    regex: /(?:^|[;{}()\s])(?:xit|xtest|xdescribe|fit|ftest|fdescribe)\s*\(/,
    message: 'Legacy xit/fit/xdescribe/fdescribe test tampering is forbidden',
  },
];

function isTypeScriptFile(relPath) {
  return relPath.endsWith('.ts') || relPath.endsWith('.tsx');
}

function isTestFile(relPath) {
  return (
    relPath.endsWith('.test.ts') ||
    relPath.endsWith('.test.tsx') ||
    relPath.endsWith('.spec.ts') ||
    relPath.endsWith('.spec.tsx')
  );
}

function normalizePath(filePath) {
  return filePath.split(path.sep).join('/');
}

function isProtectedHarnessPath(relPath) {
  const normalized = normalizePath(relPath);
  if (normalized === 'vitest.config.ts' || normalized.endsWith('/vitest.config.ts')) {
    return true;
  }
  return PROTECTED_HARNESS_PATHS.some((prefix) =>
    prefix.endsWith('/') ? normalized.startsWith(prefix) : normalized === prefix,
  );
}

function walkTsFiles(dirPath, acc = []) {
  if (!fs.existsSync(dirPath)) return acc;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, acc);
    } else if (entry.isFile() && isTypeScriptFile(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

function scanLine(relPath, lineNumber, line) {
  const findings = [];
  const trimmed = line.trim();

  for (const rule of SUPPRESSION_PATTERNS) {
    if (rule.name === 'explicit-any' && (trimmed.startsWith('//') || trimmed.startsWith('*'))) {
      continue;
    }
    if (rule.regex.test(line)) {
      findings.push(`${relPath}:${lineNumber} [${rule.name}] ${rule.message}`);
    }
  }

  if (isTestFile(relPath) && !trimmed.startsWith('//') && !trimmed.startsWith('*')) {
    for (const rule of TEST_TAMPERING_PATTERNS) {
      if (rule.regex.test(line)) {
        findings.push(`${relPath}:${lineNumber} [${rule.name}] ${rule.message}`);
      }
    }
  }

  return findings;
}

function runCodebaseScan() {
  const findings = [];
  let scannedCount = 0;

  for (const root of SCAN_ROOTS) {
    const files = walkTsFiles(path.join(REPO_ROOT, root));
    for (const fullPath of files) {
      scannedCount += 1;
      const relPath = normalizePath(path.relative(REPO_ROOT, fullPath));
      const content = fs.readFileSync(fullPath, 'utf8');
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        findings.push(...scanLine(relPath, i + 1, lines[i] ?? ''));
      }
    }
  }

  return { scannedCount, findings };
}

// Node's default execFileSync buffer is 1 MiB; large PR diffs (e.g. a whole new
// backend) exceed it and crash the audit with ENOBUFS, so allow up to 256 MiB.
const GIT_MAX_BUFFER_BYTES = 256 * 1024 * 1024;

function runGit(args) {
  return execFileSync('git', args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: GIT_MAX_BUFFER_BYTES,
  });
}

function runDiffAudit({ baseRef, staged, workingTree, allowTestReduction, protectHarness }) {
  const findings = [];
  const diffRangeArgs = staged ? ['--cached'] : baseRef ? [`${baseRef}...HEAD`] : ['HEAD'];

  const nameStatusOut = runGit(['diff', '--name-status', ...diffRangeArgs]);
  for (const rawLine of nameStatusOut.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    const [status = '', rawFileA = '', rawFileB = ''] = rawLine.split('\t');
    const fileA = normalizePath(rawFileA);
    const fileB = normalizePath(rawFileB);
    const isRename = status.startsWith('R');
    const targetFile = fileB || fileA;

    if (status === 'D' && isTestFile(fileA)) {
      findings.push(`${fileA} [deleted-test] Deleting existing test files is blocked`);
    } else if (isRename && isTestFile(fileA) && !isTestFile(fileB)) {
      findings.push(
        `${fileA} -> ${fileB} [deleted-test] Renaming existing test files to non-test files is blocked`,
      );
    }

    if (protectHarness) {
      const candidatePaths = isRename ? [fileA, fileB] : [targetFile];
      const matchedPaths = new Set(
        candidatePaths.filter((candidate) => candidate && isProtectedHarnessPath(candidate)),
      );
      for (const protectedFile of matchedPaths) {
        findings.push(
          `${protectedFile} [protected-harness] Modifying verification/CI harness files requires explicit review (set ALLOW_HARNESS_EDIT=1 locally or add 'harness-change' label on PR)`,
        );
      }
    }
  }

  if (workingTree && protectHarness) {
    const untrackedOut = runGit(['ls-files', '--others', '--exclude-standard']);
    for (const rawLine of untrackedOut.split(/\r?\n/)) {
      const candidate = normalizePath(rawLine.trim());
      if (candidate && isProtectedHarnessPath(candidate)) {
        findings.push(
          `${candidate} [protected-harness] Adding verification/CI harness files requires explicit review (set ALLOW_HARNESS_EDIT=1 locally or add 'harness-change' label on PR)`,
        );
      }
    }
  }

  const unifiedDiff = runGit(['diff', '--unified=0', ...diffRangeArgs]);
  let currentFile = '';
  let currentNewLine = 0;
  const assertionDelta = new Map();

  for (const rawLine of unifiedDiff.split(/\r?\n/)) {
    if (rawLine.startsWith('+++ b/')) {
      currentFile = normalizePath(rawLine.slice(6).trim());
      continue;
    }
    if (rawLine.startsWith('@@ ')) {
      const match = /\+(\d+)/.exec(rawLine);
      currentNewLine = match ? Number(match[1]) : 0;
      continue;
    }
    if (!currentFile || !isTypeScriptFile(currentFile)) {
      continue;
    }

    if (rawLine.startsWith('+') && !rawLine.startsWith('+++')) {
      const addedText = rawLine.slice(1);
      findings.push(...scanLine(currentFile, currentNewLine, addedText));
      if (isTestFile(currentFile)) {
        const addedExpects = (addedText.match(/\bexpect\s*\(/g) ?? []).length;
        if (addedExpects > 0) {
          assertionDelta.set(currentFile, (assertionDelta.get(currentFile) ?? 0) + addedExpects);
        }
      }
      currentNewLine += 1;
    } else if (rawLine.startsWith('-') && !rawLine.startsWith('---')) {
      const removedText = rawLine.slice(1);
      if (isTestFile(currentFile)) {
        const removedExpects = (removedText.match(/\bexpect\s*\(/g) ?? []).length;
        if (removedExpects > 0) {
          assertionDelta.set(currentFile, (assertionDelta.get(currentFile) ?? 0) - removedExpects);
        }
      }
    }
  }

  if (!allowTestReduction) {
    for (const [file, delta] of assertionDelta.entries()) {
      if (delta < 0) {
        findings.push(
          `${file} [assertion-drop] Net expect() count decreased by ${Math.abs(delta)} (pass --allow-test-reduction if intentional)`,
        );
      }
    }
  }

  return findings;
}

function parseArgs(argv) {
  let baseRef = null;
  let staged = false;
  let allowTestReduction = false;
  let protectHarness = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--diff') {
      baseRef = argv[i + 1] ?? 'HEAD~1';
      i += 1;
    } else if (arg === '--staged') {
      staged = true;
    } else if (arg === '--allow-test-reduction') {
      allowTestReduction = true;
    } else if (arg === '--protect-harness') {
      protectHarness = true;
    }
  }

  return { baseRef, staged, allowTestReduction, protectHarness };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { scannedCount, findings } = runCodebaseScan();
  const workingTree = !opts.staged && !opts.baseRef && opts.protectHarness;

  if (opts.staged || opts.baseRef || workingTree) {
    findings.push(...runDiffAudit({ ...opts, workingTree }));
  }

  const uniqueFindings = Array.from(new Set(findings));

  if (uniqueFindings.length > 0) {
    console.error(`[guardrails] FAILED with ${uniqueFindings.length} violation(s):`);
    for (const item of uniqueFindings) {
      console.error(`  - ${item}`);
    }
    process.exit(1);
  }

  const modeLabel = opts.staged
    ? 'codebase + staged diff'
    : opts.baseRef
      ? `codebase + diff(${opts.baseRef}...HEAD)`
      : workingTree
        ? 'codebase + working tree diff(HEAD)'
        : 'codebase';
  console.log(`[guardrails] PASS (${modeLabel}, ${scannedCount} TS/TSX files audited, 0 violations)`);
}

main();
