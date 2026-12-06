import { useEffect, useRef, useState } from 'react';
import {
  calculateFee,
  calculateUnrealizedPnl,
  floorQuantity,
  roundPrice,
  roundQuantity,
  SYMBOL_SPECS,
  type EnrichedPositionDto,
  type OrderSide,
} from '@crypto-futures-sim/shared';
import { X } from 'lucide-react';
import { ApiError } from '../../lib/api-client';
import {
  formatPnl,
  formatPrice,
  formatQuantity,
  formatUsdt,
  getPnlColorClass,
} from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';
import { useTradingStore } from '../../stores/trading-store';

interface ClosePositionModalProps {
  position: EnrichedPositionDto | null;
  onClose: () => void;
}

const PCT_OPTIONS = [25, 50, 75, 100] as const;

export function ClosePositionModal({
  position,
  onClose,
}: ClosePositionModalProps) {
  const closePosition = useTradingStore((s) => s.closePosition);
  const placeOrder = useTradingStore((s) => s.placeOrder);
  const addToast = useTradingStore((s) => s.addToast);
  const liveTickerMark = useMarketStore((s) =>
    position ? s.tickers[position.symbol]?.markPrice : undefined,
  );

  const [mode, setMode] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [priceInput, setPriceInput] = useState<string>('');
  const [qtyInput, setQtyInput] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const posId = position?.id ?? null;
  const posRef = useRef(position);
  posRef.current = position;

  useEffect(() => {
    const pos = posRef.current;
    if (!posId || !pos) return;
    const spec = SYMBOL_SPECS[pos.symbol];
    const initMark =
      useMarketStore.getState().tickers[pos.symbol]?.markPrice ?? pos.markPrice;
    setMode('MARKET');
    setPriceInput(roundPrice(pos.symbol, initMark).toFixed(spec.priceDecimals));
    setQtyInput(pos.quantity.toFixed(spec.qtyDecimals));
    setError(null);
  }, [posId]);

  if (!position) return null;

  const spec = SYMBOL_SPECS[position.symbol];
  const liveMark = liveTickerMark ?? position.markPrice;
  const roundedMark = roundPrice(position.symbol, liveMark);
  const parsedPrice = Number(priceInput);
  const parsedQty = Number(qtyInput);
  const validQty = Number.isFinite(parsedQty) && parsedQty > 0;
  const closeSide: OrderSide = position.side === 'LONG' ? 'SELL' : 'BUY';

  const execPrice =
    mode === 'LIMIT' && Number.isFinite(parsedPrice) && parsedPrice > 0
      ? parsedPrice
      : roundedMark;

  const isMarketableLimit =
    mode === 'LIMIT' &&
    ((closeSide === 'SELL' && execPrice <= liveMark) ||
      (closeSide === 'BUY' && execPrice >= liveMark));
  const feeRole = mode === 'MARKET' || isMarketableLimit ? 'TAKER' : 'MAKER';
  const estNotional = validQty ? execPrice * parsedQty : 0;
  const estFee = validQty ? calculateFee(execPrice, parsedQty, feeRole) : 0;
  const estPnl = validQty
    ? calculateUnrealizedPnl(position.side, position.entryPrice, execPrice, parsedQty)
    : 0;

  const handlePercentClick = (pct: number) => {
    const qty =
      pct === 100
        ? position.quantity
        : floorQuantity(position.symbol, (position.quantity * pct) / 100);
    setQtyInput(qty > 0 ? qty.toFixed(spec.qtyDecimals) : '0');
    setError(null);
  };

  const handleSubmit = async () => {
    setError(null);
    if (!validQty) {
      setError('청산 수량은 0보다 커야 합니다.');
      return;
    }
    if (parsedQty < spec.minQty - 1e-9) {
      setError(`최소 주문 수량은 ${spec.minQty} ${spec.baseAsset}입니다.`);
      return;
    }
    if (Math.abs(parsedQty - roundQuantity(position.symbol, parsedQty)) > 1e-9) {
      setError(`청산 수량은 수량 단위(${spec.stepSize})에 맞아야 합니다.`);
      return;
    }
    if (parsedQty > position.quantity + 1e-9) {
      setError('청산 수량이 보유 포지션 수량을 초과할 수 없습니다.');
      return;
    }

    if (mode === 'LIMIT') {
      if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
        setError('지정가 청산 가격을 올바르게 입력해 주세요.');
        return;
      }
      if (Math.abs(parsedPrice - roundPrice(position.symbol, parsedPrice)) > 1e-9) {
        setError(`주문 가격은 호가 단위(${spec.tickSize})에 맞아야 합니다.`);
        return;
      }
    }

    setIsSubmitting(true);
    try {
      const wsConnected = useMarketStore.getState().wsStatus === 'connected';
      if (mode === 'MARKET') {
        await closePosition(position.symbol, parsedQty);
        if (!wsConnected) {
          addToast({
            severity: 'info',
            title: '포지션 청산 완료',
            message: `${position.symbol} ${formatQuantity(parsedQty, position.symbol)} ${spec.baseAsset} 시장가 청산`,
            symbol: position.symbol,
          });
        }
      } else {
        const res = await placeOrder({
          symbol: position.symbol,
          side: closeSide,
          type: 'LIMIT',
          marginMode: position.marginMode,
          leverage: position.leverage,
          quantity: parsedQty,
          price: parsedPrice,
          reduceOnly: true,
        });
        if (res.order.status !== 'FILLED' || !wsConnected) {
          addToast({
            severity: res.order.status === 'FILLED' ? 'success' : 'info',
            title:
              res.order.status === 'FILLED'
                ? '지정가 청산 체결 완료'
                : '지정가 청산 주문 등록',
            message: `${position.symbol} ${formatQuantity(parsedQty, position.symbol)} ${spec.baseAsset} @ ${formatPrice(parsedPrice, position.symbol)}`,
            symbol: position.symbol,
          });
        }
      }
      onClose();
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : '포지션 청산 처리에 실패했습니다.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div
        data-testid="close-position-modal"
        className="w-full max-w-sm rounded-xl border border-[#2B3139] bg-[#161A1E] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#2B3139] pb-3">
          <div>
            <h3 className="text-sm font-semibold text-[#EAECEF]">
              포지션 부분 / 지정가 청산 (Close)
            </h3>
            <p className="mt-0.5 text-[11px] text-[#848E9C] tabular-nums">
              {position.symbol} · {position.side} · 보유{' '}
              {formatQuantity(position.quantity, position.symbol)} {spec.baseAsset}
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
            data-testid="close-mode-MARKET"
            onClick={() => {
              setMode('MARKET');
              setError(null);
            }}
            className={`rounded-md py-1.5 text-xs font-semibold transition ${
              mode === 'MARKET'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            시장가 (Market)
          </button>
          <button
            type="button"
            data-testid="close-mode-LIMIT"
            onClick={() => {
              setMode('LIMIT');
              if (!priceInput) {
                setPriceInput(roundedMark.toFixed(spec.priceDecimals));
              }
              setError(null);
            }}
            className={`rounded-md py-1.5 text-xs font-semibold transition ${
              mode === 'LIMIT'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            지정가 (Limit)
          </button>
        </div>

        <div className="mt-3 space-y-3">
          <div>
            <label className="mb-1 block text-[11px] text-[#848E9C]">
              청산 가격 ({spec.quoteAsset})
            </label>
            {mode === 'LIMIT' ? (
              <input
                type="number"
                step={spec.tickSize}
                data-testid="close-price-input"
                value={priceInput}
                onChange={(e) => {
                  setPriceInput(e.target.value);
                  setError(null);
                }}
                className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
              />
            ) : (
              <input
                type="text"
                readOnly
                data-testid="close-price-input"
                value={`시장가 (${formatPrice(roundedMark, position.symbol)})`}
                className="w-full cursor-not-allowed rounded-lg border border-[#2B3139] bg-[#0B0E11]/60 px-3 py-2 text-xs text-[#848E9C] tabular-nums"
              />
            )}
          </div>

          <div>
            <div className="mb-1 flex items-center justify-between text-[11px] text-[#848E9C]">
              <span>청산 수량 ({spec.baseAsset})</span>
              <span className="tabular-nums">
                최대 {formatQuantity(position.quantity, position.symbol)}{' '}
                {spec.baseAsset}
              </span>
            </div>
            <input
              type="number"
              step={spec.stepSize}
              min="0"
              data-testid="close-qty-input"
              value={qtyInput}
              onChange={(e) => {
                setQtyInput(e.target.value);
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
                data-testid={`close-pct-${pct}`}
                onClick={() => handlePercentClick(pct)}
                className="rounded border border-[#2B3139] bg-[#0B0E11] py-1 text-[11px] font-medium text-[#848E9C] tabular-nums transition hover:border-[#F0B90B]/60 hover:text-[#EAECEF]"
              >
                {pct}%
              </button>
            ))}
          </div>

          <div
            data-testid="close-preview"
            className="space-y-1.5 rounded-lg border border-[#2B3139] bg-[#0B0E11] p-3 text-xs tabular-nums"
          >
            <div className="flex justify-between">
              <span className="text-[#848E9C]">청산 명목가 (Notional)</span>
              <span className="text-[#EAECEF]">
                {estNotional > 0 ? `${formatUsdt(estNotional)} USDT` : '--'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#848E9C]">예상 수수료 ({feeRole})</span>
              <span className="text-[#EAECEF]">
                {estFee > 0 ? `${formatUsdt(estFee, 4)} USDT` : '--'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-[#848E9C]">예상 실현 손익 (Est. PnL)</span>
              <span className={`font-semibold ${getPnlColorClass(estPnl)}`}>
                {validQty ? `${formatPnl(estPnl)} USDT` : '--'}
              </span>
            </div>
          </div>

          {error && (
            <p
              data-testid="close-modal-error"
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
            data-testid="close-confirm-btn"
            onClick={() => void handleSubmit()}
            disabled={isSubmitting}
            className="rounded-lg bg-[#F6465D] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#F6465D]/90 disabled:opacity-50"
          >
            {isSubmitting
              ? '처리 중...'
              : mode === 'MARKET'
                ? '시장가 청산 실행'
                : '지정가 청산 등록'}
          </button>
        </div>
      </div>
    </div>
  );
}
