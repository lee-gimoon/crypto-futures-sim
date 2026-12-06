import { SYMBOL_SPECS, type FundingPaymentDto } from '@crypto-futures-sim/shared';
import {
  formatDateTime,
  formatFundingRate,
  formatPnl,
  formatPrice,
  formatQuantity,
  getPnlColorClass,
} from '../../lib/format';
import { useTradingStore } from '../../stores/trading-store';

interface FundingHistoryTableProps {
  payments?: FundingPaymentDto[];
}

export function FundingHistoryTable({
  payments: propPayments,
}: FundingHistoryTableProps) {
  const storePayments = useTradingStore((s) => s.fundingPayments);
  const payments = propPayments ?? storePayments;

  if (payments.length === 0) {
    return (
      <div
        data-testid="funding-history-empty"
        className="py-10 text-center text-xs text-[#848E9C]"
      >
        펀딩비 정산 내역이 없습니다.
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table
        data-testid="funding-history-table"
        className="w-full min-w-[820px] text-left text-xs"
      >
        <thead>
          <tr className="border-b border-[#2B3139] text-[11px] text-[#848E9C]">
            <th className="px-3 py-2 font-medium">정산 시간</th>
            <th className="px-3 py-2 font-medium">심볼 (Symbol)</th>
            <th className="px-3 py-2 font-medium">포지션 (Side)</th>
            <th className="px-3 py-2 font-medium">수량 (Size)</th>
            <th className="px-3 py-2 font-medium">마크가 (Mark)</th>
            <th className="px-3 py-2 font-medium">펀딩비율 (Rate)</th>
            <th className="px-3 py-2 text-right font-medium">
              정산 금액 (Funding Fee)
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-[#2B3139]/60">
          {payments.map((payment) => {
            const spec = SYMBOL_SPECS[payment.symbol];
            const isLong = payment.positionSide === 'LONG';
            return (
              <tr
                key={payment.id}
                data-testid="funding-history-row"
                className="hover:bg-[#1E2329]/50"
              >
                <td className="px-3 py-2 text-[#848E9C] tabular-nums">
                  {formatDateTime(payment.fundingTime)}
                </td>
                <td className="px-3 py-2 font-semibold text-[#EAECEF]">
                  {payment.symbol}
                </td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        isLong
                          ? 'bg-[#0ECB81]/15 text-[#0ECB81]'
                          : 'bg-[#F6465D]/15 text-[#F6465D]'
                      }`}
                    >
                      {payment.positionSide}
                    </span>
                    <span className="rounded bg-[#2B3139] px-1.5 py-0.5 text-[10px] text-[#848E9C]">
                      {payment.marginMode === 'ISOLATED' ? '격리' : '교차'}
                    </span>
                  </div>
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {formatQuantity(payment.quantity, payment.symbol)} {spec.baseAsset}
                </td>
                <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                  {formatPrice(payment.markPrice, payment.symbol)}
                </td>
                <td className="px-3 py-2 font-medium text-[#F0B90B] tabular-nums">
                  {formatFundingRate(payment.fundingRate)}
                </td>
                <td
                  className={`px-3 py-2 text-right font-semibold tabular-nums ${getPnlColorClass(payment.amount, 4)}`}
                >
                  <div>{formatPnl(payment.amount, 4)} USDT</div>
                  {payment.isolatedMarginDelta < 0 && (
                    <div className="text-[10px] font-normal text-[#F0B90B]">
                      격리 증거금 {formatPnl(payment.isolatedMarginDelta, 4)} USDT
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
