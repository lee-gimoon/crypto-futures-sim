import { useEffect, useRef, useState } from 'react';
import {
  roundPrice,
  SYMBOL_SPECS,
  validateTpSlPrices,
  type EnrichedPositionDto,
} from '@crypto-futures-sim/shared';
import { X } from 'lucide-react';
import { ApiError } from '../../lib/api-client';
import { formatPrice } from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';

interface TpSlModalProps {
  position: EnrichedPositionDto | null;
  onSave: (
    symbol: EnrichedPositionDto['symbol'],
    takeProfitPrice: number | null,
    stopLossPrice: number | null,
  ) => Promise<void>;
  onClose: () => void;
}

export function TpSlModal({ position, onSave, onClose }: TpSlModalProps) {
  const tickerMarkPrice = useMarketStore((s) =>
    position ? s.tickers[position.symbol]?.markPrice : undefined,
  );
  const [tpInput, setTpInput] = useState('');
  const [slInput, setSlInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const latestPositionRef = useRef<EnrichedPositionDto | null>(position);
  latestPositionRef.current = position;
  const positionId = position?.id ?? null;
  const positionSymbol = position?.symbol ?? null;

  useEffect(() => {
    const current = latestPositionRef.current;
    if (current) {
      setTpInput(
        current.takeProfitPrice !== null ? String(current.takeProfitPrice) : '',
      );
      setSlInput(
        current.stopLossPrice !== null ? String(current.stopLossPrice) : '',
      );
      setError(null);
    }
  }, [positionId, positionSymbol]);

  if (!position) return null;

  const spec = SYMBOL_SPECS[position.symbol];
  const liveMarkPrice = roundPrice(
    position.symbol,
    tickerMarkPrice ?? position.markPrice,
  );

  const handleSubmit = async () => {
    setError(null);
    const tp = tpInput.trim() === '' ? null : Number(tpInput);
    const sl = slInput.trim() === '' ? null : Number(slInput);

    if (tp !== null && (!Number.isFinite(tp) || tp <= 0)) {
      setError('익절가(TP)는 0보다 큰 숫자여야 합니다.');
      return;
    }
    if (sl !== null && (!Number.isFinite(sl) || sl <= 0)) {
      setError('손절가(SL)는 0보다 큰 숫자여야 합니다.');
      return;
    }
    if (
      (tp !== null && Math.abs(tp - roundPrice(position.symbol, tp)) > 1e-9) ||
      (sl !== null && Math.abs(sl - roundPrice(position.symbol, sl)) > 1e-9)
    ) {
      setError(`TP/SL 가격은 호가 단위(${spec.tickSize})에 맞아야 합니다.`);
      return;
    }

    const validation = validateTpSlPrices(
      position.side,
      liveMarkPrice,
      tp,
      sl,
    );
    if (!validation.valid) {
      setError(validation.reason);
      return;
    }

    setIsSaving(true);
    try {
      await onSave(position.symbol, tp, sl);
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'TP/SL 저장에 실패했습니다.',
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        data-testid="tpsl-modal"
        className="w-full max-w-sm rounded-xl border border-[#2B3139] bg-[#161A1E] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#2B3139] pb-3">
          <h3 className="text-sm font-semibold text-[#EAECEF]">
            {position.symbol} TP / SL 설정 ({position.side})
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

        <div className="mt-3 space-y-3 text-xs">
          <div className="flex justify-between rounded bg-[#0B0E11] px-3 py-2 tabular-nums">
            <span className="text-[#848E9C]">현재 마크가 (Mark)</span>
            <span
              data-testid="tpsl-modal-mark-price"
              className="font-semibold text-[#EAECEF]"
            >
              {formatPrice(liveMarkPrice, position.symbol)}
            </span>
          </div>

          <div>
            <label className="mb-1 block text-[#0ECB81]">익절가 (Take Profit)</label>
            <input
              type="number"
              step={spec.tickSize}
              data-testid="tpsl-modal-tp-input"
              placeholder="미설정"
              value={tpInput}
              onChange={(e) => setTpInput(e.target.value)}
              className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2 text-xs text-[#EAECEF] tabular-nums focus:border-[#0ECB81] focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-[#F6465D]">손절가 (Stop Loss)</label>
            <input
              type="number"
              step={spec.tickSize}
              data-testid="tpsl-modal-sl-input"
              placeholder="미설정"
              value={slInput}
              onChange={(e) => setSlInput(e.target.value)}
              className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2 text-xs text-[#EAECEF] tabular-nums focus:border-[#F6465D] focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-md border border-[#F6465D]/40 bg-[#F6465D]/10 px-3 py-2 text-xs text-[#F6465D]">
              {error}
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={isSaving}
            className="rounded-lg border border-[#2B3139] bg-[#1E2329] px-4 py-2 text-xs font-medium text-[#EAECEF] hover:bg-[#2B3139]"
          >
            취소
          </button>
          <button
            type="button"
            data-testid="tpsl-modal-confirm-btn"
            disabled={isSaving}
            onClick={() => void handleSubmit()}
            className="rounded-lg bg-[#F0B90B] px-4 py-2 text-xs font-semibold text-[#0B0E11] hover:bg-[#F0B90B]/90 disabled:opacity-50"
          >
            {isSaving ? '저장 중...' : '확인'}
          </button>
        </div>
      </div>
    </div>
  );
}
