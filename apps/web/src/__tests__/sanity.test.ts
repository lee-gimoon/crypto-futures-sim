import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { INITIAL_BALANCE_USDT, SYMBOLS } from '@crypto-futures-sim/shared';

describe('web workspace shared contract import sanity', () => {
  it('reads symbols and initial seed from @crypto-futures-sim/shared', () => {
    expect(SYMBOLS).toEqual(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
    expect(INITIAL_BALANCE_USDT).toBe(10_000);
  });

  it('includes favicon.svg asset and icon link in index.html (#9)', () => {
    const webRoot = path.resolve(__dirname, '../..');
    const indexHtml = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');
    const faviconPath = path.join(webRoot, 'public', 'favicon.svg');

    expect(indexHtml).toMatch(/<link[^>]*rel=["']icon["'][^>]*href=["']\/favicon\.svg["'][^>]*>/i);
    expect(fs.existsSync(faviconPath)).toBe(true);
    const svgContent = fs.readFileSync(faviconPath, 'utf8');
    expect(svgContent).toContain('<svg');
    expect(svgContent).toContain('</svg>');
  });
});
