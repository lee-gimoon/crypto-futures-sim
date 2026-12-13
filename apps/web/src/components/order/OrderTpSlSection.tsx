import { useState } from 'react';
import {
  roundPrice,
  SYMBOL_SPECS,
  type PositionSide,
  type SymbolCode,
} from '@crypto-futures-sim/shared';

const TP_PRESETS = [2, 5, 10] as const;
const SL_PRESETS = [1, 3, 5] as const;

export interface OrderTpSlSectionProps {
  symbol: SymbolCode;
  referencePrice: number;
  reduceOnly: boolean;
  enabled: boolean;
  tpInput: string;
  slInput: string;
  onToggleReduceOnly: (checked: boolean) => void;
  onToggleTpSl: (checked: boolean) => void;
  onTpChange: (value: string) => void;
  onSlChange: (value: string) => void;
}

function formatDiffPct(targetRaw: string, refPrice: number): string | null {
  const target = Number(targetRaw);
  if (!targetRaw.trim() || !Number.isFinite(target) || target <= 0 || refPrice <= 0) {
    return null;
  }
  const pct = ((target - refPrice) / refPrice) * 100;
  const sign = pct >= 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

export function OrderTpSlSection({
  symbol,
  referencePrice,
  reduceOnly,
  enabled,
  tpInput,
  slInput,
  onToggleReduceOnly,
  onToggleTpSl,
  onTpChange,
  onSlChange,
}: OrderTpSlSectionProps) {
  const [presetSide, setPresetSide] = useState<PositionSide>('LONG');
  const spec = SYMBOL_SPECS[symbol];

  const applyTpPreset = (pct: number) => {
    if (!Number.isFinite(referencePrice) || referencePrice <= 0) return;
    const multiplier = presetSide === 'LONG' ? 1 + pct / 100 : 1 - pct / 100;
    const computed = roundPrice(symbol, referencePrice * multiplier);
    if (computed > 0) {
      onTpChange(computed.toFixed(spec.priceDecimals));
    }
  };

  const applySlPreset = (pct: number) => {
    if (!Number.isFinite(referencePrice) || referencePrice <= 0) return;
    const multiplier = presetSide === 'LONG' ? 1 - pct / 100 : 1 + pct / 100;
    const computed = roundPrice(symbol, referencePrice * multiplier);
    if (computed > 0) {
      onSlChange(computed.toFixed(spec.priceDecimals));
    }
  };

  const tpDiff = formatDiffPct(tpInput, referencePrice);
  const slDiff = formatDiffPct(slInput, referencePrice);

  return (
    <div className="space-y-2 pt-0.5">
      <div className="flex items-center justify-between">
        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#848E9C] hover:text-[#EAECEF]">
          <input
            type="checkbox"
            data-testid="reduce-only-checkbox"
            checked={reduceOnly}
            onChange={(e) => onToggleReduceOnly(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-[#2B3139] accent-[#F0B90B]"
          />
          <span>청산 전용 (Reduce-Only)</span>
        </label>

        <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#848E9C] hover:text-[#EAECEF]">
          <input
            type="checkbox"
            data-testid="tpsl-toggle"
            checked={enabled}
            onChange={(e) => onToggleTpSl(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-[#2B3139] accent-[#F0B90B]"
          />
          <span>TP / SL</span>
        </label>
      </div>

      {enabled && (
        <div className="space-y-2 rounded-lg border border-[#2B3139] bg-[#0B0E11]/80 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-[#848E9C]">빠른 % 기준 방향</span>
            <div className="inline-flex rounded bg-[#161A1E] p-0.5">
              <button
                type="button"
                data-testid="tpsl-preset-side-LONG"
                onClick={() => setPresetSide('LONG')}
                className={`rounded px-2 py-0.5 text-[10px] font-semibold transition ${
                  presetSide === 'LONG'
                    ? 'bg-[#0ECB81]/20 text-[#0ECB81]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                롱 기준
              </button>
              <button
                type="button"
                data-testid="tpsl-preset-side-SHORT"
                onClick={() => setPresetSide('SHORT')}
                className={`rounded px-2 py-0.5 text-[10px] font-semibold transition ${
                  presetSide === 'SHORT'
                    ? 'bg-[#F6465D]/20 text-[#F6465D]'
                    : 'text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                숏 기준
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <div className="mb-1 flex items-center justify-between text-[10px]">
                <label className="font-medium text-[#0ECB81]">익절가 (TP)</label>
                {tpDiff && (
                  <span className="tabular-nums text-[#0ECB81]">{tpDiff}</span>
                )}
              </div>
              <input
                type="number"
                step={spec.tickSize}
                data-testid="order-tp-input"
                placeholder="TP 가격"
                value={tpInput}
                onChange={(e) => onTpChange(e.target.value)}
                className="w-full rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#0ECB81] focus:outline-none"
              />
              <div className="mt-1 grid grid-cols-3 gap-1">
                {TP_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    data-testid={`tp-preset-${pct}`}
                    onClick={() => applyTpPreset(pct)}
                    className="rounded border border-[#2B3139] bg-[#161A1E] py-0.5 text-[10px] text-[#848E9C] tabular-nums transition hover:border-[#0ECB81]/60 hover:text-[#0ECB81]"
                  >
                    +{pct}%
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between text-[10px]">
                <label className="font-medium text-[#F6465D]">손절가 (SL)</label>
                {slDiff && (
                  <span className="tabular-nums text-[#F6465D]">{slDiff}</span>
                )}
              </div>
              <input
                type="number"
                step={spec.tickSize}
                data-testid="order-sl-input"
                placeholder="SL 가격"
                value={slInput}
                onChange={(e) => onSlChange(e.target.value)}
                className="w-full rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#F6465D] focus:outline-none"
              />
              <div className="mt-1 grid grid-cols-3 gap-1">
                {SL_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    data-testid={`sl-preset-${pct}`}
                    onClick={() => applySlPreset(pct)}
                    className="rounded border border-[#2B3139] bg-[#161A1E] py-0.5 text-[10px] text-[#848E9C] tabular-nums transition hover:border-[#F6465D]/60 hover:text-[#F6465D]"
                  >
                    -{pct}%
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
