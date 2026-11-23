import { SYMBOL_SPECS, type SymbolCode } from '@crypto-futures-sim/shared';

function isValidNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeZero(value: number, decimals: number): number {
  const threshold = 0.5 * 10 ** -decimals;
  return Math.abs(value) < threshold ? 0 : value;
}

export function formatNumber(
  value: number | null | undefined,
  decimals: number,
): string {
  if (!isValidNumber(value)) return '--';
  const normalized = normalizeZero(value, decimals);
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(normalized);
}

export function formatPrice(
  price: number | null | undefined,
  symbol: SymbolCode,
): string {
  return formatNumber(price, SYMBOL_SPECS[symbol].priceDecimals);
}

export function formatQuantity(
  qty: number | null | undefined,
  symbol: SymbolCode,
): string {
  return formatNumber(qty, SYMBOL_SPECS[symbol].qtyDecimals);
}

export function formatUsdt(
  value: number | null | undefined,
  decimals = 2,
  showSign = false,
): string {
  if (!isValidNumber(value)) return '--';
  const normalized = normalizeZero(value, decimals);
  const absFormatted = new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(Math.abs(normalized));

  if (normalized < 0) {
    return `-${absFormatted}`;
  }
  if (showSign && normalized > 0) {
    return `+${absFormatted}`;
  }
  return absFormatted;
}

export function formatPnl(pnl: number | null | undefined, decimals = 2): string {
  return formatUsdt(pnl, decimals, true);
}

export function formatPercent(
  pct: number | null | undefined,
  decimals = 2,
  showSign = true,
): string {
  if (!isValidNumber(pct)) return '--';
  return `${formatUsdt(pct, decimals, showSign)}%`;
}

export function formatFundingRate(rate: number | null | undefined): string {
  if (!isValidNumber(rate)) return '--';
  return formatPercent(rate * 100, 4, true);
}

export function formatCountdown(targetTsMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(targetTsMs) || !Number.isFinite(nowMs)) {
    return '00:00:00';
  }
  const diffSec = Math.max(0, Math.floor((targetTsMs - nowMs) / 1000));
  const hours = Math.floor(diffSec / 3600);
  const minutes = Math.floor((diffSec % 3600) / 60);
  const seconds = diffSec % 60;
  return [hours, minutes, seconds]
    .map((unit) => String(unit).padStart(2, '0'))
    .join(':');
}

export function formatCompactNumber(value: number | null | undefined): string {
  if (!isValidNumber(value)) return '--';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) {
    return `${formatUsdt(value / 1_000_000_000, 2)}B`;
  }
  if (abs >= 1_000_000) {
    return `${formatUsdt(value / 1_000_000, 2)}M`;
  }
  if (abs >= 1_000) {
    return `${formatUsdt(value / 1_000, 2)}K`;
  }
  return formatUsdt(value, 2);
}

export function formatDateTime(input: string | number | null | undefined): string {
  if (input === null || input === undefined) return '--';
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return '--';
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
}

export function formatTime(input: string | number | null | undefined): string {
  if (input === null || input === undefined) return '--';
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return '--';
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function getPnlColorClass(
  value: number | null | undefined,
  decimals = 2,
): string {
  if (!isValidNumber(value)) return 'text-[#EAECEF]';
  const normalized = normalizeZero(value, decimals);
  if (normalized === 0) return 'text-[#EAECEF]';
  return normalized > 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]';
}
