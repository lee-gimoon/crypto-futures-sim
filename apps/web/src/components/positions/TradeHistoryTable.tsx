import { SYMBOL_SPECS, type TradeDto } from '@crypto-futures-sim/shared';
import {
  formatDateTime,
  formatPnl,
  formatPrice,
  formatQuantity,
  formatUsdt,
  getPnlColorClass,
} from '../../lib/format';
import { useTradingStore } from '../../stores/trading-store';

interface TradeHistoryTableProps {
  trades?: TradeDto[];
}

export function TradeHistoryTable({ trades: propTrades }: TradeHistoryTableProps) {
  const storeTrades = useTradingStore((s) => s.trades);
  const trades = propTrades ?? storeTrades;

  if (trades.length === 0) {
    return (
      <div className="py-10 text-center text-xs text-[#848E9C]">
        체결 내역이 없습니다.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[780px] text-left text-xs">
        <thead>
          <tr className="border-b border-[#2B3139] text-[11px] text-[#848E9C]">
            <th className="px-3 py-2 font-medium">체결 시간</th>
            <th className="px-3 py-2 font-medium">심볼</th>
            <th className="px-3 py-2 font-medium">구분 (Action)</th>
            <th className="px-3 py-2 font-medium">체결가</th>
            <th className="px-3 py-2 font-medium">수량</th>
            <th className="px-3 py-2 font-medium">수수료 (Fee)</th>
            <th className="px-3 py-2 text-right font-medium">실현 손익 (Realized PnL)</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#2B3139]/60">
          {trades.map((trade) => {
            const spec = SYMBOL_SPECS[trade.symbol];
            return (
              <tr key={trade.id} className="hover:bg-[#1E2329]/50">
                <td className="px-3 py-2 text-[#848E9C] tabular-nums">
                  {formatDateTime(trade.createdAt)}
                </td>
                <td className="px-3 py-2 font-semibold text-[#EAECEF]">
                  {trade.symbol}
                </td>
                <td className="px-3 py-2">
                  <span
                    className={
                      trade.side === 'BUY' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                    }
                  >
                    {trade.side}
                  </span>{' '}
                  <span className="text-[#848E9C]">({trade.action})</span>
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {formatPrice(trade.price, trade.symbol)}
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {formatQuantity(trade.quantity, trade.symbol)} {spec.baseAsset}
                </td>
                <td className="px-3 py-2 text-[#848E9C] tabular-nums">
                  {formatUsdt(trade.fee, 4)} USDT ({trade.feeRole})
                </td>
                <td
                  className={`px-3 py-2 text-right font-semibold tabular-nums ${getPnlColorClass(trade.realizedPnl)}`}
                >
                  {formatPnl(trade.realizedPnl)} USDT
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
