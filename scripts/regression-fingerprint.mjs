import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

export const RECEIPT_FILENAME = 'antigravity-regression-receipt.json';
export const RECEIPT_VERSION = 1;

function normalizeRelPath(filePath) {
  return filePath.split(path.sep).join('/');
}

export function isGateRelevantPath(relPath) {
  const normalized = normalizeRelPath(relPath).trim();
  if (!normalized) return false;
  return !normalized.toLowerCase().endsWith('.md');
}

function runGit(cwd, args, options = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: options.encoding ?? 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
  });
}

export function resolveRepoContext(startDir = process.cwd()) {
  try {
    const repoRoot = runGit(startDir, ['rev-parse', '--show-toplevel']).trim();
    const rawGitDir = runGit(repoRoot, ['rev-parse', '--git-dir']).trim();
    const gitDir = path.isAbsolute(rawGitDir)
      ? rawGitDir
      : path.resolve(repoRoot, rawGitDir);
    let headSha = 'NO_HEAD';
    try {
      headSha = runGit(repoRoot, ['rev-parse', 'HEAD']).trim();
    } catch {
      headSha = 'NO_HEAD';
    }
    return {
      repoRoot,
      gitDir,
      headSha,
      receiptPath: path.join(gitDir, RECEIPT_FILENAME),
    };
  } catch {
    return null;
  }
}

export function parsePorcelainStatusZ(rawOutput) {
  const entries = [];
  const tokens = rawOutput.split('\0');

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;

    const status = token.slice(0, 2);
    const filePath = normalizeRelPath(token.slice(3));
    const isRenameOrCopy =
      status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C';

    let origPath = null;
    if (isRenameOrCopy && i + 1 < tokens.length) {
      origPath = normalizeRelPath(tokens[i + 1]);
      i += 1;
    }

    entries.push({ status, path: filePath, origPath });
  }

  return entries;
}

function collectRelevantEntries(repoRoot) {
  const raw = runGit(repoRoot, ['status', '--porcelain=v1', '-z', '-uall']);
  const entries = parsePorcelainStatusZ(raw);

  return entries
    .filter(
      (entry) =>
        isGateRelevantPath(entry.path) ||
        (entry.origPath ? isGateRelevantPath(entry.origPath) : false),
    )
    .sort((a, b) => a.path.localeCompare(b.path));
}

function hashFileAndIndexState(hash, repoRoot, entry) {
  hash.update(`ENTRY\0${entry.status}\0${entry.path}\0${entry.origPath ?? ''}\0`);

  const absPath = path.resolve(repoRoot, entry.path);
  if (fs.existsSync(absPath)) {
    const stat = fs.lstatSync(absPath);
    if (stat.isFile()) {
      hash.update('WT_FILE\0');
      hash.update(fs.readFileSync(absPath));
      hash.update('\0');
    } else if (stat.isSymbolicLink()) {
      hash.update(`WT_LINK\0${fs.readlinkSync(absPath)}\0`);
    } else {
      hash.update('WT_OTHER\0');
    }
  } else {
    hash.update('WT_MISSING\0');
  }

  try {
    const indexBlob = runGit(repoRoot, ['rev-parse', `:${entry.path}`]).trim();
    hash.update(`IDX_BLOB\0${indexBlob}\0`);
  } catch {
    hash.update('IDX_NONE\0');
  }
}

export function computeWorkspaceFingerprint(startDir = process.cwd()) {
  const ctx = resolveRepoContext(startDir);
  if (!ctx) return null;

  const entries = collectRelevantEntries(ctx.repoRoot);
  const relevantFiles = entries.map((entry) => entry.path);

  if (relevantFiles.length === 0) {
    return {
      ...ctx,
      relevantFiles: [],
      fingerprint: null,
      shortFingerprint: null,
    };
  }

  const hash = crypto.createHash('sha256');
  hash.update(`V${RECEIPT_VERSION}\0HEAD\0${ctx.headSha}\0`);
  for (const entry of entries) {
    hashFileAndIndexState(hash, ctx.repoRoot, entry);
  }

  const fingerprint = hash.digest('hex');
  return {
    ...ctx,
    relevantFiles,
    fingerprint,
    shortFingerprint: fingerprint.slice(0, 10),
  };
}

export function readRegressionReceipt(receiptPath) {
  try {
    if (!fs.existsSync(receiptPath)) return null;
    const raw = fs.readFileSync(receiptPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      parsed.version !== RECEIPT_VERSION ||
      typeof parsed.fingerprint !== 'string' ||
      parsed.fingerprint.length === 0
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeRegressionReceipt(startDir = process.cwd()) {
  const state = computeWorkspaceFingerprint(startDir);
  if (!state) return null;

  if (!state.fingerprint) {
    try {
      fs.rmSync(state.receiptPath, { force: true });
    } catch {
      // Ignore cleanup errors for absent receipt
    }
    return {
      ...state,
      written: false,
    };
  }

  const receipt = {
    version: RECEIPT_VERSION,
    fingerprint: state.fingerprint,
    headSha: state.headSha,
    files: state.relevantFiles,
    passedAt: new Date().toISOString(),
  };

  fs.writeFileSync(state.receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');
  return {
    ...state,
    written: true,
    receipt,
  };
}
