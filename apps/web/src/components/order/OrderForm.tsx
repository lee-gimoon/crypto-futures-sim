import { useEffect, useMemo, useRef, useState } from 'react';
import {
  roundPrice,
  SYMBOL_SPECS,
  type MarginMode,
  type OrderSide,
} from '@crypto-futures-sim/shared';
import { ChevronDown } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError } from '../../lib/api-client';
import { formatPrice, formatUsdt } from '../../lib/format';
import {
  calculateOrderPreview,
  calculateSliderOrderQuantity,
  notionalToQuantity,
  quantityToNotional,
  validateOrderSubmission,
} from '../../lib/order-form-math';
import { useAuthStore } from '../../stores/auth-store';
import { useMarketStore } from '../../stores/market-store';
import { useTradingStore } from '../../stores/trading-store';
import { LeverageModal } from './LeverageModal';

const PCT_OPTIONS = [25, 50, 75, 100] as const;

function formatUsdtInputValue(notional: number): string {
  if (!Number.isFinite(notional) || notional <= 0) return '0';
  return notional.toFixed(8).replace(/\.?0+$/, '');
}

export function OrderForm() {
  const navigate = useNavigate();
  const activeSymbol = useMarketStore((s) => s.activeSymbol);
  const ticker = useMarketStore((s) => s.tickers[activeSymbol]);
  const selectedOrderPrice = useMarketStore((s) => s.selectedOrderPrice);

  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const account = useTradingStore((s) => s.account);
  const preference = useTradingStore((s) => s.preferences[activeSymbol]);
  const positions = useTradingStore((s) => s.positions);
  const openOrders = useTradingStore((s) => s.openOrders);
  const isSubmitting = useTradingStore((s) => s.isSubmitting);
  const placeOrder = useTradingStore((s) => s.placeOrder);
  const updatePreference = useTradingStore((s) => s.updatePreference);
  const addToast = useTradingStore((s) => s.addToast);

  const spec = SYMBOL_SPECS[activeSymbol];
  const currentPosition = useMemo(
    () => positions.find((p) => p.symbol === activeSymbol) ?? null,
    [positions, activeSymbol],
  );
  const effectiveLeverage = currentPosition?.leverage ?? preference.leverage;

  const [orderType, setOrderType] = useState<'LIMIT' | 'MARKET'>('MARKET');
  const [limitPriceInput, setLimitPriceInput] = useState<string>('');
  const [qtyInput, setQtyInput] = useState<string>('');
  const [qtyUnit, setQtyUnit] = useState<'BASE' | 'USDT'>('BASE');
  const [reduceOnly, setReduceOnly] = useState<boolean>(false);
  const [enableTpSl, setEnableTpSl] = useState<boolean>(false);
  const [tpInput, setTpInput] = useState<string>('');
  const [slInput, setSlInput] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [marginMenuOpen, setMarginMenuOpen] = useState<boolean>(false);
  const [leverageModalOpen, setLeverageModalOpen] = useState<boolean>(false);
  const [prefError, setPrefError] = useState<string | null>(null);
  const [updatingPref, setUpdatingPref] = useState<boolean>(false);

  const marginMenuRef = useRef<HTMLDivElement | null>(null);
  const lastAppliedSeqRef = useRef<number>(selectedOrderPrice?.seq ?? 0);

  const referencePrice =
    ticker?.markPrice ?? ticker?.lastPrice ?? spec.defaultReferencePrice;
  const roundedReferencePrice = roundPrice(activeSymbol, referencePrice);
  const parsedLimitPrice = Number(limitPriceInput);
  const effectivePrice =
    orderType === 'LIMIT' && Number.isFinite(parsedLimitPrice) && parsedLimitPrice > 0
      ? parsedLimitPrice
      : roundedReferencePrice;

  const parsedQtyRaw = Number(qtyInput);
  const effectiveQty = useMemo(() => {
    if (!Number.isFinite(parsedQtyRaw) || parsedQtyRaw <= 0) return 0;
    return qtyUnit === 'BASE'
      ? parsedQtyRaw
      : notionalToQuantity(activeSymbol, parsedQtyRaw, effectivePrice);
  }, [parsedQtyRaw, qtyUnit, activeSymbol, effectivePrice]);

  useEffect(() => {
    setFormError(null);
    setPrefError(null);
    setLeverageModalOpen(false);
    setQtyInput('');
    setTpInput('');
    setSlInput('');
    setLimitPriceInput('');
    setMarginMenuOpen(false);
  }, [activeSymbol]);

  useEffect(() => {
    if (!marginMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (
        marginMenuRef.current &&
        event.target instanceof Node &&
        !marginMenuRef.current.contains(event.target)
      ) {
        setMarginMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [marginMenuOpen]);

  useEffect(() => {
    if (
      !selectedOrderPrice ||
      selectedOrderPrice.symbol !== activeSymbol ||
      selectedOrderPrice.seq === lastAppliedSeqRef.current
    ) {
      return;
    }
    lastAppliedSeqRef.current = selectedOrderPrice.seq;
    setOrderType('LIMIT');
    setLimitPriceInput(
      roundPrice(activeSymbol, selectedOrderPrice.price).toFixed(spec.priceDecimals),
    );
    setFormError(null);
  }, [selectedOrderPrice, activeSymbol, spec.priceDecimals]);

  const availableBalance = account?.availableBalance ?? 0;

  const longPreview = useMemo(
    () =>
      calculateOrderPreview({
        symbol: activeSymbol,
        side: 'BUY',
        type: orderType,
        marginMode: preference.marginMode,
        leverage: effectiveLeverage,
        price: effectivePrice,
        referencePrice,
        quantity: effectiveQty,
        reduceOnly,
        availableBalance,
        account,
        currentPosition,
      }),
    [
      activeSymbol,
      orderType,
      preference.marginMode,
      effectiveLeverage,
      effectivePrice,
      referencePrice,
      effectiveQty,
      reduceOnly,
      availableBalance,
      account,
      currentPosition,
    ],
  );

  const shortPreview = useMemo(
    () =>
      calculateOrderPreview({
        symbol: activeSymbol,
        side: 'SELL',
        type: orderType,
        marginMode: preference.marginMode,
        leverage: effectiveLeverage,
        price: effectivePrice,
        referencePrice,
        quantity: effectiveQty,
        reduceOnly,
        availableBalance,
        account,
        currentPosition,
      }),
    [
      activeSymbol,
      orderType,
      preference.marginMode,
      effectiveLeverage,
      effectivePrice,
      referencePrice,
      effectiveQty,
      reduceOnly,
      availableBalance,
      account,
      currentPosition,
    ],
  );

  const handleMarginModeSelect = async (mode: MarginMode) => {
    setMarginMenuOpen(false);
    if (!isAuthenticated) {
      navigate('/login');
      return;
    }
    if (mode === preference.marginMode) return;
    setUpdatingPref(true);
    try {
      await updatePreference({ symbol: activeSymbol, marginMode: mode });
      setFormError(null);
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : '마진 모드 변경에 실패했습니다.';
      addToast({ severity: 'error', title: '마진 모드 변경 실패', message: msg });
      setFormError(msg);
    } finally {
      setUpdatingPref(false);
    }
  };

  const handleLeverageConfirm = async (leverage: number) => {
    if (!isAuthenticated) {
      setLeverageModalOpen(false);
      navigate('/login');
      return;
    }
    setUpdatingPref(true);
    setPrefError(null);
    try {
      await updatePreference({ symbol: activeSymbol, leverage });
      setLeverageModalOpen(false);
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : '레버리지 변경에 실패했습니다.';
      setPrefError(msg);
      addToast({ severity: 'error', title: '레버리지 변경 실패', message: msg });
    } finally {
      setUpdatingPref(false);
    }
  };

  const handlePercentClick = (percent: number) => {
    const sliderPrice =
      orderType === 'MARKET' ? roundedReferencePrice : effectivePrice;
    const qty = calculateSliderOrderQuantity({
      symbol: activeSymbol,
      availableBalance,
      price: sliderPrice,
      leverage: effectiveLeverage,
      percent,
      reduceOnly,
      currentPosition,
    });
    if (qtyUnit === 'BASE') {
      setQtyInput(qty > 0 ? qty.toFixed(spec.qtyDecimals) : '0');
    } else {
      const notional = quantityToNotional(qty, sliderPrice);
      setQtyInput(notional > 0 ? formatUsdtInputValue(notional) : '0');
    }
    setFormError(null);
  };

  const handleUnitToggle = (nextUnit: 'BASE' | 'USDT') => {
    if (nextUnit === qtyUnit) return;
    if (effectiveQty > 0) {
      if (nextUnit === 'USDT') {
        setQtyInput(
          formatUsdtInputValue(quantityToNotional(effectiveQty, effectivePrice)),
        );
      } else {
        setQtyInput(effectiveQty.toFixed(spec.qtyDecimals));
      }
    }
    setQtyUnit(nextUnit);
  };

  const handleSubmit = async (side: OrderSide) => {
    setFormError(null);
    if (!isAuthenticated) {
      navigate('/login');
      return;
    }

    const tpVal =
      enableTpSl && tpInput.trim() !== '' ? Number(tpInput) : null;
    const slVal =
      enableTpSl && slInput.trim() !== '' ? Number(slInput) : null;

    if (enableTpSl && tpInput.trim() !== '' && !Number.isFinite(tpVal)) {
      setFormError('익절가(TP) 숫자를 올바르게 입력해 주세요.');
      return;
    }
    if (enableTpSl && slInput.trim() !== '' && !Number.isFinite(slVal)) {
      setFormError('손절가(SL) 숫자를 올바르게 입력해 주세요.');
      return;
    }

    const validation = validateOrderSubmission({
      symbol: activeSymbol,
      side,
      type: orderType,
      marginMode: preference.marginMode,
      leverage: effectiveLeverage,
      quantity: effectiveQty,
      limitPrice: orderType === 'LIMIT' ? parsedLimitPrice : undefined,
      referencePrice,
      reduceOnly,
      takeProfitPrice: tpVal,
      stopLossPrice: slVal,
      availableBalance,
      currentPosition,
    });

    if (!validation.valid) {
      setFormError(validation.reason);
      return;
    }

    try {
      const res = await placeOrder({
        symbol: activeSymbol,
        side,
        type: orderType,
        marginMode: preference.marginMode,
        leverage: effectiveLeverage,
        quantity: effectiveQty,
        price: orderType === 'LIMIT' ? parsedLimitPrice : undefined,
        reduceOnly,
        takeProfitPrice: tpVal,
        stopLossPrice: slVal,
      });

      const wsConnected = useMarketStore.getState().wsStatus === 'connected';
      if (res.order.status !== 'FILLED' || !wsConnected) {
        addToast({
          severity: res.order.status === 'FILLED' ? 'success' : 'info',
          title:
            res.order.status === 'FILLED' ? '주문 체결 완료' : '지정가 주문 등록',
          message: `${activeSymbol} ${side === 'BUY' ? '롱 매수' : '숏 매도'} ${effectiveQty} ${spec.baseAsset}`,
          symbol: activeSymbol,
        });
      }
      setQtyInput('');
      setTpInput('');
      setSlInput('');
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : '주문 처리 중 오류가 발생했습니다.';
      setFormError(msg);
      addToast({ severity: 'error', title: '주문 실패', message: msg });
    }
  };

  return (
    <aside className="flex h-full flex-col rounded-lg border border-[#2B3139] bg-[#161A1E] p-3.5">
      <div className="relative flex items-center gap-2">
        <div ref={marginMenuRef} className="relative flex-1">
          <button
            type="button"
            data-testid="margin-mode-btn"
            disabled={updatingPref}
            onClick={() => setMarginMenuOpen((prev) => !prev)}
            className="flex w-full items-center justify-between rounded-md border border-[#2B3139] bg-[#0B0E11] px-2.5 py-1.5 text-xs font-medium text-[#EAECEF] transition hover:border-[#F0B90B]/60"
          >
            <span>
              {preference.marginMode === 'ISOLATED'
                ? '격리 (Isolated)'
                : '교차 (Cross)'}
            </span>
            <ChevronDown className="h-3.5 w-3.5 text-[#848E9C]" />
          </button>

          {marginMenuOpen && (
            <div className="absolute left-0 top-full z-30 mt-1 w-full rounded-lg border border-[#2B3139] bg-[#1E2329] p-1 shadow-xl">
              <button
                type="button"
                data-testid="margin-mode-ISOLATED"
                onClick={() => void handleMarginModeSelect('ISOLATED')}
                className={`block w-full rounded px-2.5 py-1.5 text-left text-xs transition ${
                  preference.marginMode === 'ISOLATED'
                    ? 'bg-[#2B3139] font-semibold text-[#F0B90B]'
                    : 'text-[#EAECEF] hover:bg-[#2B3139]'
                }`}
              >
                격리 (Isolated)
              </button>
              <button
                type="button"
                data-testid="margin-mode-CROSS"
                onClick={() => void handleMarginModeSelect('CROSS')}
                className={`block w-full rounded px-2.5 py-1.5 text-left text-xs transition ${
                  preference.marginMode === 'CROSS'
                    ? 'bg-[#2B3139] font-semibold text-[#F0B90B]'
                    : 'text-[#EAECEF] hover:bg-[#2B3139]'
                }`}
              >
                교차 (Cross)
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          data-testid="leverage-btn"
          disabled={updatingPref}
          onClick={() => {
            setPrefError(null);
            setLeverageModalOpen(true);
          }}
          className="rounded-md border border-[#2B3139] bg-[#0B0E11] px-3 py-1.5 text-xs font-bold text-[#F0B90B] tabular-nums transition hover:border-[#F0B90B]/60"
        >
          {effectiveLeverage}x
        </button>
      </div>

      <div className="mt-3 grid grid-cols-2 rounded-lg bg-[#0B0E11] p-1">
        <button
          type="button"
          data-testid="order-type-LIMIT"
          onClick={() => {
            setOrderType('LIMIT');
            if (!limitPriceInput) {
              setLimitPriceInput(
                roundPrice(activeSymbol, referencePrice).toFixed(spec.priceDecimals),
              );
            }
          }}
          className={`rounded-md py-1.5 text-xs font-semibold transition ${
            orderType === 'LIMIT'
              ? 'bg-[#1E2329] text-[#F0B90B]'
              : 'text-[#848E9C] hover:text-[#EAECEF]'
          }`}
        >
          지정가 (Limit)
        </button>
        <button
          type="button"
          data-testid="order-type-MARKET"
          onClick={() => setOrderType('MARKET')}
          className={`rounded-md py-1.5 text-xs font-semibold transition ${
            orderType === 'MARKET'
              ? 'bg-[#1E2329] text-[#F0B90B]'
              : 'text-[#848E9C] hover:text-[#EAECEF]'
          }`}
        >
          시장가 (Market)
        </button>
      </div>

      <div className="mt-3 flex items-center justify-between text-xs">
        <span className="text-[#848E9C]">가용 잔고 (Available)</span>
        <span
          data-testid="available-balance"
          className="font-semibold text-[#EAECEF] tabular-nums"
        >
          {isAuthenticated ? `${formatUsdt(availableBalance)} USDT` : '-- USDT'}
        </span>
      </div>

      <div className="mt-3 space-y-2.5">
        <div>
          <label className="mb-1 block text-[11px] text-[#848E9C]">
            가격 ({spec.quoteAsset})
          </label>
          {orderType === 'LIMIT' ? (
            <input
              type="number"
              step={spec.tickSize}
              data-testid="order-price-input"
              placeholder={formatPrice(referencePrice, activeSymbol)}
              value={limitPriceInput}
              onChange={(e) => setLimitPriceInput(e.target.value)}
              className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
            />
          ) : (
            <input
              type="text"
              readOnly
              data-testid="order-price-input"
              value={`시장가 (${formatPrice(referencePrice, activeSymbol)})`}
              className="w-full cursor-not-allowed rounded-lg border border-[#2B3139] bg-[#0B0E11]/60 px-3 py-2 text-xs text-[#848E9C] tabular-nums"
            />
          )}
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between text-[11px] text-[#848E9C]">
            <span>주문 수량</span>
            <div className="flex items-center gap-1 rounded bg-[#0B0E11] p-0.5">
              <button
                type="button"
                onClick={() => handleUnitToggle('BASE')}
                className={`rounded px-1.5 py-0.5 text-[10px] ${
                  qtyUnit === 'BASE'
                    ? 'bg-[#2B3139] text-[#F0B90B]'
                    : 'text-[#848E9C]'
                }`}
              >
                {spec.baseAsset}
              </button>
              <button
                type="button"
                onClick={() => handleUnitToggle('USDT')}
                className={`rounded px-1.5 py-0.5 text-[10px] ${
                  qtyUnit === 'USDT'
                    ? 'bg-[#2B3139] text-[#F0B90B]'
                    : 'text-[#848E9C]'
                }`}
              >
                USDT
              </button>
            </div>
          </div>
          <input
            type="number"
            step={qtyUnit === 'BASE' ? spec.stepSize : 'any'}
            min={0}
            data-testid="order-qty-input"
            placeholder={qtyUnit === 'BASE' ? `최소 ${spec.minQty}` : '최소 5 USDT'}
            value={qtyInput}
            onChange={(e) => setQtyInput(e.target.value)}
            className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-4 gap-1.5">
          {PCT_OPTIONS.map((pct) => (
            <button
              key={pct}
              type="button"
              data-testid={`order-pct-${pct}`}
              onClick={() => handlePercentClick(pct)}
              className="rounded border border-[#2B3139] bg-[#0B0E11] py-1 text-[11px] font-medium text-[#848E9C] tabular-nums transition hover:border-[#F0B90B]/60 hover:text-[#EAECEF]"
            >
              {pct}%
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between pt-1">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#848E9C]">
            <input
              type="checkbox"
              data-testid="reduce-only-checkbox"
              checked={reduceOnly}
              onChange={(e) => setReduceOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#2B3139] accent-[#F0B90B]"
            />
            <span>청산 전용 (Reduce-Only)</span>
          </label>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-[#848E9C]">
            <input
              type="checkbox"
              data-testid="tpsl-toggle"
              checked={enableTpSl}
              onChange={(e) => setEnableTpSl(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-[#2B3139] accent-[#F0B90B]"
            />
            <span>TP / SL</span>
          </label>
        </div>

        {enableTpSl && (
          <div className="grid grid-cols-2 gap-2 rounded-lg border border-[#2B3139] bg-[#0B0E11]/70 p-2">
            <div>
              <label className="mb-1 block text-[10px] text-[#0ECB81]">
                익절가 (TP)
              </label>
              <input
                type="number"
                step={spec.tickSize}
                data-testid="order-tp-input"
                placeholder="TP 가격"
                value={tpInput}
                onChange={(e) => setTpInput(e.target.value)}
                className="w-full rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#0ECB81] focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-[10px] text-[#F6465D]">
                손절가 (SL)
              </label>
              <input
                type="number"
                step={spec.tickSize}
                data-testid="order-sl-input"
                placeholder="SL 가격"
                value={slInput}
                onChange={(e) => setSlInput(e.target.value)}
                className="w-full rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#F6465D] focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      <div className="mt-3 space-y-1 rounded-lg border border-[#2B3139] bg-[#0B0E11] p-2.5 text-[11px] tabular-nums">
        <div className="flex justify-between">
          <span className="text-[#848E9C]">예상 명목가 (Notional)</span>
          <span className="text-[#EAECEF]">
            {longPreview.notional > 0 ? `${formatUsdt(longPreview.notional)} USDT` : '--'}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-[#848E9C]">예상 필요증거금 (Margin)</span>
          <span
            className={
              longPreview.hasInsufficientMargin
                ? 'font-semibold text-[#F6465D]'
                : 'text-[#EAECEF]'
            }
          >
            {longPreview.requiredMargin > 0
              ? `${formatUsdt(longPreview.requiredMargin)} USDT`
              : '--'}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-[#848E9C]">예상 청산가 (롱 / 숏)</span>
          <span className="text-[#EAECEF]">
            <span className="text-[#0ECB81]">
              {longPreview.estimatedLiquidationPrice !== null
                ? formatPrice(longPreview.estimatedLiquidationPrice, activeSymbol)
                : '-'}
            </span>
            {' / '}
            <span className="text-[#F6465D]">
              {shortPreview.estimatedLiquidationPrice !== null
                ? formatPrice(shortPreview.estimatedLiquidationPrice, activeSymbol)
                : '-'}
            </span>
          </span>
        </div>
      </div>

      {formError && (
        <div
          data-testid="order-form-error"
          className="mt-2.5 rounded-md border border-[#F6465D]/40 bg-[#F6465D]/10 px-2.5 py-1.5 text-xs text-[#F6465D]"
        >
          {formError}
        </div>
      )}

      <div className="mt-auto grid grid-cols-2 gap-2 pt-3">
        <button
          type="button"
          data-testid="submit-long-btn"
          disabled={isSubmitting}
          onClick={() => void handleSubmit('BUY')}
          className="rounded-lg bg-[#0ECB81] py-2.5 text-xs font-bold text-[#0B0E11] transition hover:bg-[#0ECB81]/90 disabled:opacity-50"
        >
          롱 매수 (Long)
        </button>
        <button
          type="button"
          data-testid="submit-short-btn"
          disabled={isSubmitting}
          onClick={() => void handleSubmit('SELL')}
          className="rounded-lg bg-[#F6465D] py-2.5 text-xs font-bold text-white transition hover:bg-[#F6465D]/90 disabled:opacity-50"
        >
          숏 매도 (Short)
        </button>
      </div>

      {!isAuthenticated && (
        <p className="mt-2 text-center text-[11px] text-[#848E9C]">
          실제 모의 주문을 실행하려면{' '}
          <Link to="/login" className="text-[#F0B90B] hover:underline">
            로그인 (Login)
          </Link>
          이 필요합니다.
        </p>
      )}

      <LeverageModal
        isOpen={leverageModalOpen}
        symbol={activeSymbol}
        currentLeverage={effectiveLeverage}
        hasOpenPosition={currentPosition !== null}
        openPosition={currentPosition}
        openOrders={openOrders}
        availableBalance={availableBalance}
        walletBalance={account?.walletBalance ?? 0}
        isolatedUsed={account?.isolatedUsed ?? 0}
        isSubmitting={updatingPref}
        errorMessage={prefError}
        onConfirm={handleLeverageConfirm}
        onClose={() => setLeverageModalOpen(false)}
      />
    </aside>
  );
}
