import { SYMBOL_SPECS, type OrderStatus } from '@crypto-futures-sim/shared';
import {
  formatDateTime,
  formatPrice,
  formatQuantity,
} from '../../lib/format';
import { useTradingStore } from '../../stores/trading-store';

function getStatusBadgeClass(status: OrderStatus): string {
  switch (status) {
    case 'FILLED':
    case 'TRIGGERED':
      return 'bg-[#0ECB81]/15 text-[#0ECB81]';
    case 'LIQUIDATED':
    case 'REJECTED':
      return 'bg-[#F6465D]/15 text-[#F6465D]';
    default:
      return 'bg-[#2B3139] text-[#848E9C]';
  }
}

export function OrderHistoryTable() {
  const orderHistory = useTradingStore((s) => s.orderHistory);

  if (orderHistory.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-[#848E9C]">
        주문 내역이 없습니다.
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
            <th className="px-3 py-2 font-medium">평균 체결가</th>
            <th className="px-3 py-2 font-medium">체결 / 주문 수량</th>
            <th className="px-3 py-2 font-medium">상태</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#2B3139]/60">
          {orderHistory.map((order) => {
            const spec = SYMBOL_SPECS[order.symbol];
            const execPrice = order.avgFillPrice ?? order.price ?? order.triggerPrice;
            return (
              <tr key={order.id} className="hover:bg-[#1E2329]/50">
                <td className="px-3 py-2 text-[#848E9C] tabular-nums">
                  {formatDateTime(order.createdAt)}
                </td>
                <td className="px-3 py-2 font-semibold text-[#EAECEF]">
                  {order.symbol}
                </td>
                <td className="px-3 py-2 text-[#EAECEF]">{order.type}</td>
                <td
                  className={`px-3 py-2 font-semibold ${
                    order.side === 'BUY' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                  }`}
                >
                  {order.side}
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {execPrice !== null
                    ? formatPrice(execPrice, order.symbol)
                    : '-'}
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {formatQuantity(order.filledQuantity, order.symbol)} /{' '}
                  {formatQuantity(order.quantity, order.symbol)} {spec.baseAsset}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-semibold ${getStatusBadgeClass(order.status)}`}
                  >
                    {order.status}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
