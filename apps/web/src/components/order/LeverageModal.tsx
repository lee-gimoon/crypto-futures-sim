import { useEffect, useMemo, useState } from 'react';
import {
  calculateMaxAddableIsolatedMargin,
  MAX_LEVERAGE,
  MIN_LEVERAGE,
  planLeverageAdjustment,
  type EnrichedPositionDto,
  type OrderDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import { X } from 'lucide-react';
import { formatPrice, formatUsdt } from '../../lib/format';

interface LeverageModalProps {
  isOpen: boolean;
  symbol: SymbolCode;
  currentLeverage: number;
  hasOpenPosition?: boolean;
  openPosition?: EnrichedPositionDto | null;
  openOrders?: OrderDto[];
  availableBalance?: number;
  walletBalance?: number;
  isolatedUsed?: number;
  isSubmitting: boolean;
  errorMessage: string | null;
  onConfirm: (leverage: number) => Promise<void>;
  onClose: () => void;
}

const PRESET_LEVERAGES = [1, 5, 10, 20, 50, 100];

export function LeverageModal({
  isOpen,
  symbol,
  currentLeverage,
  hasOpenPosition = false,
  openPosition = null,
  openOrders = [],
  availableBalance = 0,
  walletBalance = 0,
  isolatedUsed = 0,
  isSubmitting,
  errorMessage,
  onConfirm,
  onClose,
}: LeverageModalProps) {
  const [value, setValue] = useState<number>(currentLeverage);

  useEffect(() => {
    if (isOpen) {
      setValue(currentLeverage);
    }
  }, [isOpen, currentLeverage]);

  const clamped = Math.min(
    MAX_LEVERAGE,
    Math.max(MIN_LEVERAGE, Math.round(Number.isFinite(value) ? value : MIN_LEVERAGE)),
  );

  const adjustmentPlan = useMemo(() => {
    if (!openPosition && openOrders.length === 0) return null;
    const limitOrders = openOrders
      .filter((o) => o.symbol === symbol && o.type === 'LIMIT' && o.price !== null)
      .map((o) => ({
        price: o.price!,
        quantity: o.quantity,
        reduceOnly: o.reduceOnly,
        lockedMargin: o.lockedMargin,
      }));
    return planLeverageAdjustment({
      position: openPosition
        ? {
            symbol: openPosition.symbol,
            side: openPosition.side,
            marginMode: openPosition.marginMode,
            leverage: openPosition.leverage,
            quantity: openPosition.quantity,
            entryPrice: openPosition.entryPrice,
            isolatedMargin: openPosition.isolatedMargin,
          }
        : null,
      openLimitOrders: limitOrders,
      nextLeverage: clamped,
    });
  }, [openPosition, openOrders, symbol, clamped]);

  if (!isOpen) return null;

  const effectiveHasOpen = hasOpenPosition || openPosition !== null;
  const maxAddable = calculateMaxAddableIsolatedMargin({
    availableBalance,
    walletBalance,
    isolatedUsed,
  });
  const hasInsufficientMargin =
    adjustmentPlan !== null &&
    ((adjustmentPlan.isolatedMarginDelta > 0 &&
      adjustmentPlan.isolatedMarginDelta > maxAddable + 1e-9) ||
      (adjustmentPlan.totalMarginDelta > 0 &&
        adjustmentPlan.totalMarginDelta > availableBalance + 1e-9));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        data-testid="leverage-modal"
        className="w-full max-w-sm rounded-xl border border-[#2B3139] bg-[#161A1E] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#2B3139] pb-3">
          <h3 className="text-sm font-semibold text-[#EAECEF]">
            {symbol} 레버리지 설정 (Leverage)
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="rounded p-1 text-[#848E9C] transition hover:bg-[#1E2329] hover:text-[#EAECEF]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="leverage-number-input"
              className="mb-1.5 block text-xs text-[#848E9C]"
            >
              레버리지 배율 ({MIN_LEVERAGE}x ~ {MAX_LEVERAGE}x)
            </label>
            <div className="flex items-center gap-2">
              <input
                id="leverage-number-input"
                type="number"
                data-testid="leverage-input"
                min={MIN_LEVERAGE}
                max={MAX_LEVERAGE}
                value={value}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setValue(Number.isFinite(next) ? next : MIN_LEVERAGE);
                }}
                className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2 text-sm font-semibold text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
              />
              <span className="text-sm font-bold text-[#F0B90B] tabular-nums">x</span>
            </div>
          </div>

          <input
            type="range"
            min={MIN_LEVERAGE}
            max={MAX_LEVERAGE}
            value={clamped}
            onChange={(e) => setValue(Number(e.target.value))}
            className="w-full accent-[#F0B90B]"
          />

          <div className="grid grid-cols-6 gap-1.5">
            {PRESET_LEVERAGES.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => setValue(preset)}
                className={`rounded border py-1 text-xs font-medium tabular-nums transition ${
                  clamped === preset
                    ? 'border-[#F0B90B] bg-[#F0B90B]/15 text-[#F0B90B]'
                    : 'border-[#2B3139] bg-[#0B0E11] text-[#848E9C] hover:text-[#EAECEF]'
                }`}
              >
                {preset}x
              </button>
            ))}
          </div>

          {effectiveHasOpen && (
            <div
              data-testid="leverage-position-notice"
              className="space-y-1 rounded-md border border-[#F0B90B]/40 bg-[#F0B90B]/10 px-3 py-2 text-xs text-[#F0B90B]"
            >
              <p>
                보유 중인 포지션과 같은 심볼 미체결 지정가 주문의 레버리지가 함께 조정됩니다.
              </p>
              {openPosition?.marginMode === 'ISOLATED' &&
                clamped > openPosition.leverage && (
                  <p className="text-[11px] text-[#EAECEF]/80">
                    격리 레버리지 상향 시 기존 증거금은 유지되며, 초과분은 마진 제거로 직접 회수할 수 있습니다.
                  </p>
                )}
            </div>
          )}

          {adjustmentPlan && clamped !== currentLeverage && (
            <div
              data-testid="leverage-preview"
              className="space-y-1 rounded-lg border border-[#2B3139] bg-[#0B0E11] p-2.5 text-[11px] tabular-nums"
            >
              <div className="flex justify-between">
                <span className="text-[#848E9C]">추가 필요 증거금</span>
                <span
                  className={
                    hasInsufficientMargin
                      ? 'font-semibold text-[#F6465D]'
                      : 'text-[#EAECEF]'
                  }
                >
                  {adjustmentPlan.totalMarginDelta > 0
                    ? `+${formatUsdt(adjustmentPlan.totalMarginDelta)} USDT`
                    : `${formatUsdt(Math.max(0, adjustmentPlan.totalMarginDelta))} USDT`}
                </span>
              </div>
              {openPosition?.marginMode === 'ISOLATED' &&
                adjustmentPlan.estimatedLiquidationPrice !== null && (
                  <div className="flex justify-between">
                    <span className="text-[#848E9C]">예상 청산가 (Liq. Price)</span>
                    <span className="text-[#EAECEF]">
                      {formatPrice(openPosition.liquidationPrice, symbol)} →{' '}
                      <strong className="text-[#F6465D]">
                        {adjustmentPlan.estimatedLiquidationPrice > 0
                          ? formatPrice(adjustmentPlan.estimatedLiquidationPrice, symbol)
                          : '-'}
                      </strong>
                    </span>
                  </div>
                )}
            </div>
          )}

          {errorMessage && (
            <p
              data-testid="leverage-error"
              className="rounded-md border border-[#F6465D]/40 bg-[#F6465D]/10 px-3 py-2 text-xs text-[#F6465D]"
            >
              {errorMessage}
            </p>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="rounded-lg border border-[#2B3139] bg-[#1E2329] px-4 py-2 text-xs font-medium text-[#EAECEF] transition hover:bg-[#2B3139]"
          >
            취소
          </button>
          <button
            type="button"
            data-testid="leverage-confirm-btn"
            onClick={() => void onConfirm(clamped)}
            disabled={isSubmitting}
            className="rounded-lg bg-[#F0B90B] px-4 py-2 text-xs font-semibold text-[#0B0E11] transition hover:bg-[#F0B90B]/90 disabled:opacity-50"
          >
            {isSubmitting ? '저장 중...' : '확인'}
          </button>
        </div>
      </div>
    </div>
  );
}
