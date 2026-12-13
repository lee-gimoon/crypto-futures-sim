import { SYMBOL_SPECS, type SymbolCode } from '@crypto-futures-sim/shared';
import { formatPrice, formatQuantity, formatUsdt } from '../../lib/format';
import type { OrderPreviewResult } from '../../lib/order-form-math';

export interface OrderPreviewPanelProps {
  symbol: SymbolCode;
  orderType: 'MARKET' | 'LIMIT';
  reduceOnly: boolean;
  maxQty: number;
  isAuthenticated: boolean;
  longPreview: OrderPreviewResult;
  shortPreview: OrderPreviewResult;
}

export function OrderPreviewPanel({
  symbol,
  orderType,
  reduceOnly,
  maxQty,
  isAuthenticated,
  longPreview,
  shortPreview,
}: OrderPreviewPanelProps) {
  const spec = SYMBOL_SPECS[symbol];
  const feeRateLabel = orderType === 'MARKET' ? 'Taker 0.05%' : '최대 0.05%';

  return (
    <div className="mt-2.5 space-y-2 text-[11px] tabular-nums">
      <div className="space-y-1 rounded-lg border border-[#2B3139] bg-[#0B0E11] px-2.5 py-2">
        <div className="flex items-center justify-between">
          <span className="text-[#848E9C]">
            {reduceOnly ? '최대 청산 가능' : '최대 진입 가능'}
          </span>
          <span
            data-testid="order-max-qty"
            className="font-medium text-[#EAECEF]"
          >
            {isAuthenticated
              ? `${formatQuantity(maxQty, symbol)} ${spec.baseAsset}`
              : `-- ${spec.baseAsset}`}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[#848E9C]">예상 명목가 (Notional)</span>
          <span className="text-[#EAECEF]">
            {longPreview.notional > 0
              ? `${formatUsdt(longPreview.notional)} USDT`
              : '--'}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span className="text-[#848E9C]">예상 수수료 ({feeRateLabel})</span>
          <span data-testid="order-est-fee" className="text-[#EAECEF]">
            {longPreview.estimatedFee > 0
              ? `${formatUsdt(longPreview.estimatedFee)} USDT`
              : '--'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <div className="rounded-lg border border-[#0ECB81]/25 bg-[#0ECB81]/[0.04] p-2">
          <div className="mb-1 text-[10px] font-semibold text-[#0ECB81]">
            롱 매수 (Long)
          </div>
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[#848E9C]">증거금</span>
            <span
              data-testid="preview-long-margin"
              className={
                longPreview.hasInsufficientMargin
                  ? 'font-semibold text-[#F6465D]'
                  : 'text-[#EAECEF]'
              }
            >
              {longPreview.requiredMargin > 0
                ? `${formatUsdt(longPreview.requiredMargin)}`
                : '--'}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between text-[10px]">
            <span className="text-[#848E9C]">청산가</span>
            <span
              data-testid="preview-long-liq"
              className="font-medium text-[#0ECB81]"
            >
              {longPreview.estimatedLiquidationPrice !== null
                ? formatPrice(longPreview.estimatedLiquidationPrice, symbol)
                : '-'}
            </span>
          </div>
        </div>

        <div className="rounded-lg border border-[#F6465D]/25 bg-[#F6465D]/[0.04] p-2">
          <div className="mb-1 text-[10px] font-semibold text-[#F6465D]">
            숏 매도 (Short)
          </div>
          <div className="flex items-center justify-between text-[10px]">
            <span className="text-[#848E9C]">증거금</span>
            <span
              data-testid="preview-short-margin"
              className={
                shortPreview.hasInsufficientMargin
                  ? 'font-semibold text-[#F6465D]'
                  : 'text-[#EAECEF]'
              }
            >
              {shortPreview.requiredMargin > 0
                ? `${formatUsdt(shortPreview.requiredMargin)}`
                : '--'}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between text-[10px]">
            <span className="text-[#848E9C]">청산가</span>
            <span
              data-testid="preview-short-liq"
              className="font-medium text-[#F6465D]"
            >
              {shortPreview.estimatedLiquidationPrice !== null
                ? formatPrice(shortPreview.estimatedLiquidationPrice, symbol)
                : '-'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
