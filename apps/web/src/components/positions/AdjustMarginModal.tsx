import { useEffect, useMemo, useState } from 'react';
import {
  calculateIsolatedLiquidationPrice,
  calculateMaxAddableIsolatedMargin,
  calculateMaxRemovableIsolatedMargin,
  roundUsdt,
  type EnrichedPositionDto,
  type MarginAdjustmentAction,
} from '@crypto-futures-sim/shared';
import { X } from 'lucide-react';
import { ApiError } from '../../lib/api-client';
import { formatPrice, formatUsdt } from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';
import { useTradingStore } from '../../stores/trading-store';

interface AdjustMarginModalProps {
  position: EnrichedPositionDto | null;
  onClose: () => void;
}

const PCT_OPTIONS = [25, 50, 75, 100] as const;

export function AdjustMarginModal({ position, onClose }: AdjustMarginModalProps) {
  const account = useTradingStore((s) => s.account);
  const adjustPositionMargin = useTradingStore((s) => s.adjustPositionMargin);
  const addToast = useTradingStore((s) => s.addToast);
  const liveTickerMark = useMarketStore((s) =>
    position ? s.tickers[position.symbol]?.markPrice : undefined,
  );

  const [action, setAction] = useState<MarginAdjustmentAction>('ADD');
  const [amountInput, setAmountInput] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const posId = position?.id ?? null;

  useEffect(() => {
    if (!posId) return;
    setAction('ADD');
    setAmountInput('');
    setError(null);
  }, [posId]);

  const effectiveMarkPrice = position
    ? (liveTickerMark ?? position.markPrice)
    : 0;

  const maxAddable = useMemo(() => {
    if (!account) return 0;
    return calculateMaxAddableIsolatedMargin({
      availableBalance: account.availableBalance,
      walletBalance: account.walletBalance,
      isolatedUsed: account.isolatedUsed,
    });
  }, [account]);

  const maxRemovable = useMemo(() => {
    if (!position || position.marginMode !== 'ISOLATED') return 0;
    return calculateMaxRemovableIsolatedMargin({
      symbol: position.symbol,
      side: position.side,
      entryPrice: position.entryPrice,
      markPrice: effectiveMarkPrice,
      quantity: position.quantity,
      leverage: position.leverage,
      isolatedMargin: position.isolatedMargin,
    });
  }, [position, effectiveMarkPrice]);

  if (!position || position.marginMode !== 'ISOLATED') return null;

  const activeMax = action === 'ADD' ? maxAddable : maxRemovable;
  const parsedAmount = Number(amountInput);
  const validPositive = Number.isFinite(parsedAmount) && parsedAmount > 0;
  const previewMarginAfter = validPositive
    ? action === 'ADD'
      ? roundUsdt(position.isolatedMargin + parsedAmount)
      : roundUsdt(Math.max(0, position.isolatedMargin - parsedAmount))
    : position.isolatedMargin;

  const previewLiqPrice = calculateIsolatedLiquidationPrice(
    position.symbol,
    position.side,
    position.entryPrice,
    position.quantity,
    previewMarginAfter,
  );

  const handlePercentClick = (pct: number) => {
    const val =
      pct === 100
        ? Math.floor(activeMax * 100) / 100
        : Math.floor(activeMax * (pct / 100) * 100) / 100;
    setAmountInput(val > 0 ? val.toFixed(2) : '0');
    setError(null);
  };

  const handleSubmit = async () => {
    setError(null);
    if (!validPositive) {
      setError('조정 금액은 0보다 큰 숫자로 입력해 주세요.');
      return;
    }
    const normalized = roundUsdt(parsedAmount);
    if (normalized > activeMax + 1e-9) {
      setError(
        action === 'ADD'
          ? '추가 가능한 가용 증거금을 초과했습니다.'
          : '제거 가능한 격리 증거금 한도를 초과했습니다.',
      );
      return;
    }

    setIsSubmitting(true);
    try {
      await adjustPositionMargin(position.symbol, {
        action,
        amount: normalized,
      });
      addToast({
        severity: 'success',
        title: action === 'ADD' ? '격리 증거금 추가 완료' : '격리 증거금 제거 완료',
        message: `${position.symbol} 격리 증거금 ${action === 'ADD' ? '+' : '-'}${formatUsdt(normalized)} USDT`,
        symbol: position.symbol,
      });
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : '격리 증거금 조정에 실패했습니다.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        data-testid="adjust-margin-modal"
        className="w-full max-w-sm rounded-xl border border-[#2B3139] bg-[#161A1E] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#2B3139] pb-3">
          <div>
            <h3 className="text-sm font-semibold text-[#EAECEF]">
              격리 증거금 조정 (Adjust Margin)
            </h3>
            <p className="mt-0.5 text-[11px] text-[#848E9C]">
              {position.symbol} · {position.side} {position.leverage}x
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="rounded p-1 text-[#848E9C] transition hover:bg-[#1E2329] hover:text-[#EAECEF]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 rounded-lg bg-[#0B0E11] p-1">
          <button
            type="button"
            data-testid="margin-action-ADD"
            onClick={() => {
              setAction('ADD');
              setAmountInput('');
              setError(null);
            }}
            className={`rounded-md py-1.5 text-xs font-semibold transition ${
              action === 'ADD'
                ? 'bg-[#1E2329] text-[#0ECB81]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            마진 추가 (Add)
          </button>
          <button
            type="button"
            data-testid="margin-action-REMOVE"
            onClick={() => {
              setAction('REMOVE');
              setAmountInput('');
              setError(null);
            }}
            className={`rounded-md py-1.5 text-xs font-semibold transition ${
              action === 'REMOVE'
                ? 'bg-[#1E2329] text-[#F6465D]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            마진 제거 (Remove)
          </button>
        </div>

        <div className="mt-3 space-y-3">
          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[#848E9C]">
              <span>금액 (USDT)</span>
              <span data-testid="margin-max-amount" className="tabular-nums">
                {action === 'ADD' ? '최대 추가' : '최대 제거'}:{' '}
                <strong className="text-[#EAECEF]">{formatUsdt(activeMax)} USDT</strong>
              </span>
            </div>
            <input
              type="number"
              step="0.01"
              min="0"
              data-testid="margin-amount-input"
              placeholder="금액 입력 (USDT)"
              value={amountInput}
              onChange={(e) => {
                setAmountInput(e.target.value);
                setError(null);
              }}
              className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-4 gap-1.5">
            {PCT_OPTIONS.map((pct) => (
              <button
                key={pct}
                type="button"
                data-testid={`margin-pct-${pct}`}
                onClick={() => handlePercentClick(pct)}
                className="rounded border border-[#2B3139] bg-[#0B0E11] py-1 text-[11px] font-medium text-[#848E9C] tabular-nums transition hover:border-[#F0B90B]/60 hover:text-[#EAECEF]"
              >
                {pct}%
              </button>
            ))}
          </div>

          <div
            data-testid="margin-preview"
            className="space-y-1.5 rounded-lg border border-[#2B3139] bg-[#0B0E11] p-3 text-xs tabular-nums"
          >
            <div className="flex justify-between">
              <span className="text-[#848E9C]">격리 증거금 (Margin)</span>
              <span className="text-[#EAECEF]">
                {formatUsdt(position.isolatedMargin)} →{' '}
                <strong className="text-[#F0B90B]">
                  {formatUsdt(previewMarginAfter)} USDT
                </strong>
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#848E9C]">예상 청산가 (Liq. Price)</span>
              <span className="text-[#EAECEF]">
                {formatPrice(position.liquidationPrice, position.symbol)} →{' '}
                <strong className="text-[#F6465D]">
                  {previewLiqPrice > 0
                    ? formatPrice(previewLiqPrice, position.symbol)
                    : '-'}
                </strong>
              </span>
            </div>
          </div>

          {error && (
            <p
              data-testid="margin-modal-error"
              className="rounded-md border border-[#F6465D]/40 bg-[#F6465D]/10 px-3 py-2 text-xs text-[#F6465D]"
            >
              {error}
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
            data-testid="margin-confirm-btn"
            onClick={() => void handleSubmit()}
            disabled={isSubmitting}
            className="rounded-lg bg-[#F0B90B] px-4 py-2 text-xs font-semibold text-[#0B0E11] transition hover:bg-[#F0B90B]/90 disabled:opacity-50"
          >
            {isSubmitting ? '처리 중...' : '확인'}
          </button>
        </div>
      </div>
    </div>
  );
}
