import { describe, expect, it } from 'vitest';
import {
  formatCompactNumber,
  formatFundingRate,
  formatNumber,
  formatPercent,
  formatPnl,
  formatUsdt,
  getPnlColorClass,
} from '../lib/format';

describe('format (negative-zero normalization & color classes)', () => {
  it('never renders -0.00 or +0.00 for sub-half-step values', () => {
    expect(formatNumber(-0.0001, 2)).toBe('0.00');
    expect(formatNumber(-0.001, 2)).toBe('0.00');
    expect(formatNumber(-0.0049, 2)).toBe('0.00');
    expect(formatNumber(-0.005, 2)).toBe('-0.01');

    expect(formatUsdt(-0.001, 2)).toBe('0.00');
    expect(formatUsdt(-0.0049, 2, true)).toBe('0.00');
    expect(formatUsdt(0.001, 2, true)).toBe('0.00');
    expect(formatUsdt(0.005, 2, true)).toBe('+0.01');

    expect(formatPnl(-0.001, 2)).toBe('0.00');
    expect(formatPnl(0.001, 2)).toBe('0.00');
    expect(formatPercent(-0.001, 2)).toBe('0.00%');
    expect(formatPercent(0.001, 2)).toBe('0.00%');

    expect(formatFundingRate(-0.0000001)).toBe('0.0000%');
    expect(formatFundingRate(-0.0000004)).toBe('0.0000%');
    expect(formatFundingRate(0.0000004)).toBe('0.0000%');
    expect(formatFundingRate(-0.00000051)).toBe('-0.0001%');

    expect(formatCompactNumber(-0.001)).toBe('0.00');
  });

  it('maps normalized-zero PnL values to neutral text color class', () => {
    expect(getPnlColorClass(-0.001)).toBe('text-[#EAECEF]');
    expect(getPnlColorClass(-0.0049)).toBe('text-[#EAECEF]');
    expect(getPnlColorClass(0.001)).toBe('text-[#EAECEF]');
    expect(getPnlColorClass(0)).toBe('text-[#EAECEF]');
    expect(getPnlColorClass(null)).toBe('text-[#EAECEF]');
    expect(getPnlColorClass(-0.005)).toBe('text-[#F6465D]');
    expect(getPnlColorClass(0.005)).toBe('text-[#0ECB81]');
    expect(getPnlColorClass(-0.001, 3)).toBe('text-[#F6465D]');
  });
});
