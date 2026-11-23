import { useState } from 'react';
import { SYMBOL_SPECS, type OrderDto } from '@crypto-futures-sim/shared';
import { ApiError } from '../../lib/api-client';
import {
  formatDateTime,
  formatPrice,
  formatQuantity,
  formatUsdt,
} from '../../lib/format';
import { useTradingStore } from '../../stores/trading-store';

function formatOrderTypeLabel(order: OrderDto): string {
  switch (order.type) {
    case 'LIMIT':
      return '지정가 (Limit)';
    case 'MARKET':
      return '시장가 (Market)';
    case 'TAKE_PROFIT_MARKET':
      return '익절 (TP)';
    case 'STOP_MARKET':
      return '손절 (SL)';
  }
}

export function OpenOrdersTable() {
  const openOrders = useTradingStore((s) => s.openOrders);
  const cancelOrder = useTradingStore((s) => s.cancelOrder);
  const cancelAllOrders = useTradingStore((s) => s.cancelAllOrders);
  const addToast = useTradingStore((s) => s.addToast);

  const [cancelingId, setCancelingId] = useState<string | null>(null);
  const [cancelingAll, setCancelingAll] = useState(false);

  const handleCancel = async (orderId: string) => {
    setCancelingId(orderId);
    try {
      await cancelOrder(orderId);
      addToast({
        severity: 'info',
        title: '주문 취소',
        message: '미체결 주문이 취소되었습니다.',
      });
    } catch (err) {
      addToast({
        severity: 'error',
        title: '취소 실패',
        message:
          err instanceof ApiError ? err.message : '주문 취소에 실패했습니다.',
      });
    } finally {
      setCancelingId(null);
    }
  };

  const handleCancelAll = async () => {
    setCancelingAll(true);
    try {
      await cancelAllOrders();
      addToast({
        severity: 'info',
        title: '전체 취소 완료',
        message: '모든 미체결 주문이 취소되었습니다.',
      });
    } catch (err) {
      addToast({
        severity: 'error',
        title: '전체 취소 실패',
        message:
          err instanceof ApiError ? err.message : '전체 취소에 실패했습니다.',
      });
    } finally {
      setCancelingAll(false);
    }
  };

  if (openOrders.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-[#848E9C]">
        미체결 주문이 없습니다.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[780px] text-left text-xs">
        <thead>
          <tr className="border-b border-[#2B3139] text-[11px] text-[#848E9C]">
            <th className="px-3 py-2 font-medium">시간</th>
            <th className="px-3 py-2 font-medium">심볼</th>
            <th className="px-3 py-2 font-medium">유형</th>
            <th className="px-3 py-2 font-medium">방향</th>
            <th className="px-3 py-2 font-medium">주문가 / 트리거가</th>
            <th className="px-3 py-2 font-medium">수량</th>
            <th className="px-3 py-2 font-medium">잠금 증거금</th>
            <th className="px-3 py-2 text-right font-medium">
              <button
                type="button"
                data-testid="cancel-all-orders-btn"
                disabled={cancelingAll}
                onClick={() => void handleCancelAll()}
                className="rounded border border-[#F6465D]/40 bg-[#F6465D]/10 px-2 py-0.5 text-[11px] font-medium text-[#F6465D] transition hover:bg-[#F6465D] hover:text-white disabled:opacity-50"
              >
                {cancelingAll ? '취소 중...' : '전체 취소'}
              </button>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#2B3139]/60">
          {openOrders.map((order) => {
            const spec = SYMBOL_SPECS[order.symbol];
            const displayPrice = order.price ?? order.triggerPrice;
            return (
              <tr key={order.id} className="hover:bg-[#1E2329]/50">
                <td className="px-3 py-2 text-[#848E9C] tabular-nums">
                  {formatDateTime(order.createdAt)}
                </td>
                <td className="px-3 py-2 font-semibold text-[#EAECEF]">
                  {order.symbol}
                </td>
                <td className="px-3 py-2 text-[#EAECEF]">
                  {formatOrderTypeLabel(order)}
                  {order.reduceOnly && (
                    <span className="ml-1 rounded bg-[#2B3139] px-1 py-0.5 text-[10px] text-[#848E9C]">
                      Reduce
                    </span>
                  )}
                </td>
                <td
                  className={`px-3 py-2 font-semibold ${
                    order.side === 'BUY' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                  }`}
                >
                  {order.side === 'BUY' ? '매수 (BUY)' : '매도 (SELL)'}
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {displayPrice !== null
                    ? formatPrice(displayPrice, order.symbol)
                    : '시장가'}
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {formatQuantity(order.quantity, order.symbol)} {spec.baseAsset}
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {formatUsdt(order.lockedMargin)} USDT
                </td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    data-testid="cancel-order-btn"
                    disabled={cancelingId === order.id}
                    onClick={() => void handleCancel(order.id)}
                    className="rounded border border-[#2B3139] bg-[#0B0E11] px-2.5 py-1 text-[11px] font-medium text-[#EAECEF] transition hover:border-[#F6465D] hover:text-[#F6465D] disabled:opacity-50"
                  >
                    {cancelingId === order.id ? '...' : '취소'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
