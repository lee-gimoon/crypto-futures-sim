import { useEffect, useMemo, useState } from 'react';
import {
  calculateFundingFee,
  SYMBOL_SPECS,
  type EnrichedPositionDto,
  type SymbolCode,
} from '@crypto-futures-sim/shared';
import { ApiError } from '../../lib/api-client';
import {
  formatFundingRate,
  formatPercent,
  formatPnl,
  formatPrice,
  formatQuantity,
  formatUsdt,
  getPnlColorClass,
} from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';
import { useTradingStore } from '../../stores/trading-store';
import { LeverageModal } from '../order/LeverageModal';
import { AdjustMarginModal } from './AdjustMarginModal';
import { ClosePositionModal } from './ClosePositionModal';
import { TpSlModal } from './TpSlModal';

export function PositionsTable() {
  const tickers = useMarketStore((s) => s.tickers);
  const account = useTradingStore((s) => s.account);
  const positions = useTradingStore((s) => s.positions);
  const openOrders = useTradingStore((s) => s.openOrders);
  const closePosition = useTradingStore((s) => s.closePosition);
  const updatePositionTpSl = useTradingStore((s) => s.updatePositionTpSl);
  const updatePreference = useTradingStore((s) => s.updatePreference);
  const addToast = useTradingStore((s) => s.addToast);

  const [editingSymbol, setEditingSymbol] = useState<SymbolCode | null>(null);
  const [marginSymbol, setMarginSymbol] = useState<SymbolCode | null>(null);
  const [closeModalSymbol, setCloseModalSymbol] = useState<SymbolCode | null>(null);
  const [leverageSymbol, setLeverageSymbol] = useState<SymbolCode | null>(null);
  const [leverageError, setLeverageError] = useState<string | null>(null);
  const [updatingLeverage, setUpdatingLeverage] = useState<boolean>(false);
  const [closingSymbol, setClosingSymbol] = useState<string | null>(null);

  const editingPosition = useMemo(
    () =>
      editingSymbol
        ? positions.find((p) => p.symbol === editingSymbol) ?? null
        : null,
    [positions, editingSymbol],
  );

  const marginPosition = useMemo(
    () =>
      marginSymbol
        ? positions.find((p) => p.symbol === marginSymbol) ?? null
        : null,
    [positions, marginSymbol],
  );

  const closeModalPosition = useMemo(
    () =>
      closeModalSymbol
        ? positions.find((p) => p.symbol === closeModalSymbol) ?? null
        : null,
    [positions, closeModalSymbol],
  );

  const leveragePosition = useMemo(
    () =>
      leverageSymbol
        ? positions.find((p) => p.symbol === leverageSymbol) ?? null
        : null,
    [positions, leverageSymbol],
  );

  useEffect(() => {
    if (editingSymbol && !editingPosition) {
      setEditingSymbol(null);
    }
  }, [editingSymbol, editingPosition]);

  useEffect(() => {
    if (marginSymbol && !marginPosition) {
      setMarginSymbol(null);
    }
  }, [marginSymbol, marginPosition]);

  useEffect(() => {
    if (closeModalSymbol && !closeModalPosition) {
      setCloseModalSymbol(null);
    }
  }, [closeModalSymbol, closeModalPosition]);

  useEffect(() => {
    if (leverageSymbol && !leveragePosition) {
      setLeverageSymbol(null);
      setLeverageError(null);
    }
  }, [leverageSymbol, leveragePosition]);

  const handleClosePosition = async (pos: EnrichedPositionDto) => {
    setClosingSymbol(pos.symbol);
    try {
      await closePosition(pos.symbol);
      if (useMarketStore.getState().wsStatus !== 'connected') {
        addToast({
          severity: 'info',
          title: '포지션 청산 완료',
          message: `${pos.symbol} 포지션을 시장가로 청산했습니다.`,
          symbol: pos.symbol,
        });
      }
    } catch (err) {
      const msg =
        err instanceof ApiError ? err.message : '포지션 청산에 실패했습니다.';
      addToast({ severity: 'error', title: '청산 실패', message: msg });
    } finally {
      setClosingSymbol(null);
    }
  };

  if (positions.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-[#848E9C]">
        보유 중인 포지션이 없습니다.
      </div>
    );
  }

  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[940px] text-left text-xs">
          <thead>
            <tr className="border-b border-[#2B3139] text-[11px] text-[#848E9C]">
              <th className="px-3 py-2 font-medium">심볼 (Symbol)</th>
              <th className="px-3 py-2 font-medium">수량 (Size)</th>
              <th className="px-3 py-2 font-medium">진입가 (Entry)</th>
              <th className="px-3 py-2 font-medium">마크가 (Mark)</th>
              <th className="px-3 py-2 font-medium">청산가 (Liq. Price)</th>
              <th className="px-3 py-2 font-medium">증거금 (Margin)</th>
              <th className="px-3 py-2 font-medium">미실현 손익 (uPnL)</th>
              <th className="px-3 py-2 font-medium">예상 펀딩비 (Est. Funding)</th>
              <th className="px-3 py-2 font-medium">TP / SL</th>
              <th className="px-3 py-2 text-right font-medium">작업</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#2B3139]/60">
            {positions.map((pos) => {
              const spec = SYMBOL_SPECS[pos.symbol];
              const isLong = pos.side === 'LONG';
              const marginUsed =
                pos.marginMode === 'ISOLATED'
                  ? pos.isolatedMargin
                  : pos.initialMargin;
              const fundingRate = tickers[pos.symbol]?.fundingRate ?? 0;
              const estFunding = calculateFundingFee(
                pos.side,
                pos.markPrice,
                pos.quantity,
                fundingRate,
              );
              return (
                <tr key={pos.id} className="hover:bg-[#1E2329]/50">
                  <td className="px-3 py-2.5">
                    <div className="flex items-center gap-1.5">
                      <span className="font-semibold text-[#EAECEF]">
                        {pos.symbol}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          isLong
                            ? 'bg-[#0ECB81]/15 text-[#0ECB81]'
                            : 'bg-[#F6465D]/15 text-[#F6465D]'
                        }`}
                      >
                        {pos.side}
                      </span>
                      <button
                        type="button"
                        data-testid={`position-leverage-btn-${pos.symbol}`}
                        onClick={() => {
                          setLeverageError(null);
                          setLeverageSymbol(pos.symbol);
                        }}
                        title="레버리지 조정"
                        className="rounded bg-[#2B3139] px-1.5 py-0.5 text-[10px] text-[#F0B90B] tabular-nums transition hover:bg-[#3A424D]"
                      >
                        {pos.marginMode === 'ISOLATED' ? '격리' : '교차'} {pos.leverage}x
                      </button>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 font-medium text-[#EAECEF] tabular-nums">
                    {formatQuantity(pos.quantity, pos.symbol)} {spec.baseAsset}
                  </td>
                  <td className="px-3 py-2.5 text-[#EAECEF] tabular-nums">
                    {formatPrice(pos.entryPrice, pos.symbol)}
                  </td>
                  <td className="px-3 py-2.5 text-[#EAECEF] tabular-nums">
                    {formatPrice(pos.markPrice, pos.symbol)}
                  </td>
                  <td className="px-3 py-2.5 font-medium text-[#F6465D] tabular-nums">
                    {pos.liquidationPrice > 0
                      ? formatPrice(pos.liquidationPrice, pos.symbol)
                      : '-'}
                  </td>
                  <td className="px-3 py-2.5 text-[#EAECEF] tabular-nums">
                    <div className="inline-flex items-center gap-1.5">
                      <span>{formatUsdt(marginUsed)} USDT</span>
                      {pos.marginMode === 'ISOLATED' && (
                        <button
                          type="button"
                          data-testid={`position-margin-btn-${pos.symbol}`}
                          onClick={() => setMarginSymbol(pos.symbol)}
                          title="격리 증거금 추가 / 제거"
                          className="rounded border border-[#2B3139] bg-[#0B0E11] px-1.5 py-0.5 text-[10px] font-bold text-[#F0B90B] transition hover:border-[#F0B90B]/60 hover:bg-[#1E2329]"
                        >
                          ±
                        </button>
                      )}
                    </div>
                  </td>
                  <td className={`px-3 py-2.5 font-semibold tabular-nums ${getPnlColorClass(pos.unrealizedPnl)}`}>
                    <div>{formatPnl(pos.unrealizedPnl)} USDT</div>
                    <div className="text-[11px]">({formatPercent(pos.roePercent)})</div>
                  </td>
                  <td
                    data-testid={`position-est-funding-${pos.symbol}`}
                    className={`px-3 py-2.5 font-medium tabular-nums ${getPnlColorClass(estFunding, 4)}`}
                  >
                    <div>{formatPnl(estFunding, 4)} USDT</div>
                    <div className="text-[10px] text-[#848E9C]">
                      ({formatFundingRate(fundingRate)})
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-[11px] tabular-nums">
                    <div className="text-[#0ECB81]">
                      TP:{' '}
                      {pos.takeProfitPrice !== null
                        ? formatPrice(pos.takeProfitPrice, pos.symbol)
                        : '-'}
                    </div>
                    <div className="text-[#F6465D]">
                      SL:{' '}
                      {pos.stopLossPrice !== null
                        ? formatPrice(pos.stopLossPrice, pos.symbol)
                        : '-'}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        data-testid={`position-tpsl-btn-${pos.symbol}`}
                        onClick={() => setEditingSymbol(pos.symbol)}
                        className="rounded border border-[#2B3139] bg-[#0B0E11] px-2 py-1 text-[11px] font-medium text-[#EAECEF] transition hover:border-[#F0B90B]/60 hover:text-[#F0B90B]"
                      >
                        TP/SL
                      </button>
                      <button
                        type="button"
                        data-testid={`position-partial-close-btn-${pos.symbol}`}
                        onClick={() => setCloseModalSymbol(pos.symbol)}
                        className="rounded border border-[#2B3139] bg-[#0B0E11] px-2 py-1 text-[11px] font-medium text-[#EAECEF] transition hover:border-[#F0B90B]/60 hover:text-[#F0B90B]"
                      >
                        부분/지정가
                      </button>
                      <button
                        type="button"
                        data-testid={`position-close-btn-${pos.symbol}`}
                        disabled={closingSymbol === pos.symbol}
                        onClick={() => void handleClosePosition(pos)}
                        className="rounded border border-[#F6465D]/40 bg-[#F6465D]/10 px-2 py-1 text-[11px] font-medium text-[#F6465D] transition hover:bg-[#F6465D] hover:text-white disabled:opacity-50"
                      >
                        {closingSymbol === pos.symbol ? '청산 중...' : '시장가 청산 (Close)'}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <TpSlModal
        position={editingPosition}
        onSave={async (symbol, tp, sl) => {
          await updatePositionTpSl(symbol, {
            takeProfitPrice: tp,
            stopLossPrice: sl,
          });
          addToast({
            severity: 'success',
            title: 'TP/SL 업데이트 완료',
            message: `${symbol} TP/SL이 저장되었습니다.`,
            symbol,
          });
        }}
        onClose={() => setEditingSymbol(null)}
      />

      <AdjustMarginModal
        position={marginPosition}
        onClose={() => setMarginSymbol(null)}
      />

      <ClosePositionModal
        position={closeModalPosition}
        onClose={() => setCloseModalSymbol(null)}
      />

      {leveragePosition && (
        <LeverageModal
          isOpen
          symbol={leveragePosition.symbol}
          currentLeverage={leveragePosition.leverage}
          hasOpenPosition
          openPosition={leveragePosition}
          openOrders={openOrders}
          availableBalance={account?.availableBalance ?? 0}
          walletBalance={account?.walletBalance ?? 0}
          isolatedUsed={account?.isolatedUsed ?? 0}
          isSubmitting={updatingLeverage}
          errorMessage={leverageError}
          onConfirm={async (leverage) => {
            setUpdatingLeverage(true);
            setLeverageError(null);
            try {
              await updatePreference({
                symbol: leveragePosition.symbol,
                leverage,
              });
              addToast({
                severity: 'success',
                title: '레버리지 변경 완료',
                message: `${leveragePosition.symbol} 레버리지가 ${leverage}x로 변경되었습니다.`,
                symbol: leveragePosition.symbol,
              });
              setLeverageSymbol(null);
            } catch (err) {
              const msg =
                err instanceof ApiError
                  ? err.message
                  : '레버리지 변경에 실패했습니다.';
              setLeverageError(msg);
              addToast({ severity: 'error', title: '레버리지 변경 실패', message: msg });
            } finally {
              setUpdatingLeverage(false);
            }
          }}
          onClose={() => {
            setLeverageSymbol(null);
            setLeverageError(null);
          }}
        />
      )}
    </>
  );
}
