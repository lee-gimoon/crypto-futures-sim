export const DEFAULT_AUTH_REDIRECT = '/trade/BTCUSDT';

const BLOCKED_AUTH_PATHS = new Set(['/login', '/register']);
const DUMMY_ORIGIN = 'https://app.local';

function hasAsciiControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isBlockedAuthPath(pathname: string): boolean {
  const normalized = pathname.toLowerCase();
  return (
    BLOCKED_AUTH_PATHS.has(normalized) ||
    normalized.startsWith('/login/') ||
    normalized.startsWith('/register/')
  );
}

function isSafeInternalPath(candidate: string): boolean {
  if (!candidate.startsWith('/')) return false;
  if (candidate.startsWith('//') || candidate.startsWith('/\\')) return false;
  if (hasAsciiControlChar(candidate)) return false;

  let parsed: URL;
  try {
    parsed = new URL(candidate, DUMMY_ORIGIN);
  } catch {
    return false;
  }

  if (parsed.origin !== DUMMY_ORIGIN) return false;
  if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) {
    return false;
  }

  let decodedPathname: string;
  try {
    decodedPathname = decodeURIComponent(parsed.pathname);
  } catch {
    return false;
  }

  if (hasAsciiControlChar(decodedPathname)) return false;
  if (
    !decodedPathname.startsWith('/') ||
    decodedPathname.startsWith('//') ||
    decodedPathname.startsWith('/\\')
  ) {
    return false;
  }

  let decodedNormalized: URL;
  try {
    decodedNormalized = new URL(decodedPathname, DUMMY_ORIGIN);
  } catch {
    return false;
  }

  if (decodedNormalized.origin !== DUMMY_ORIGIN) return false;
  if (
    !decodedNormalized.pathname.startsWith('/') ||
    decodedNormalized.pathname.startsWith('//')
  ) {
    return false;
  }

  const pathnameOnly = candidate.split(/[?#]/, 1)[0] ?? '';
  if (
    isBlockedAuthPath(pathnameOnly) ||
    isBlockedAuthPath(parsed.pathname) ||
    isBlockedAuthPath(decodedPathname) ||
    isBlockedAuthPath(decodedNormalized.pathname)
  ) {
    return false;
  }

  return true;
}

export function resolveRedirectTarget(
  state: unknown,
  fallback = DEFAULT_AUTH_REDIRECT,
): string {
  if (typeof state !== 'object' || state === null || !('from' in state)) {
    return fallback;
  }

  const from = (state as { from?: unknown }).from;

  if (typeof from === 'string') {
    return isSafeInternalPath(from) ? from : fallback;
  }

  if (
    typeof from === 'object' &&
    from !== null &&
    'pathname' in from &&
    typeof (from as { pathname?: unknown }).pathname === 'string'
  ) {
    const loc = from as { pathname: string; search?: unknown; hash?: unknown };
    const search = typeof loc.search === 'string' ? loc.search : '';
    const hash = typeof loc.hash === 'string' ? loc.hash : '';
    const combined = `${loc.pathname}${search}${hash}`;
    return isSafeInternalPath(combined) ? combined : fallback;
  }

  return fallback;
}
