import { SYMBOL_SPECS } from '@crypto-futures-sim/shared';
import { formatPrice, formatQuantity, formatTime } from '../../lib/format';
import { useMarketStore } from '../../stores/market-store';

export function RecentTrades() {
  const activeSymbol = useMarketStore((s) => s.activeSymbol);
  const recentTrades = useMarketStore((s) => s.recentTrades);
  const selectOrderBookPrice = useMarketStore((s) => s.selectOrderBookPrice);
  const spec = SYMBOL_SPECS[activeSymbol];

  return (
    <div className="flex h-full flex-col">
      <div className="grid grid-cols-3 px-3 py-1.5 text-[11px] text-[#848E9C]">
        <span>가격 ({spec.quoteAsset})</span>
        <span className="text-right">수량 ({spec.baseAsset})</span>
        <span className="text-right">시간</span>
      </div>

      <div className="flex-1 overflow-y-auto px-1">
        {recentTrades.length === 0 ? (
          <div className="py-8 text-center text-xs text-[#848E9C]">
            체결 데이터를 기다리는 중입니다.
          </div>
        ) : (
          <div className="space-y-0.5">
            {recentTrades.slice(0, 30).map((trade) => (
              <button
                key={trade.id}
                type="button"
                onClick={() => selectOrderBookPrice(trade.price)}
                className="grid w-full grid-cols-3 rounded px-2 py-0.5 text-left text-xs tabular-nums transition hover:bg-[#1E2329]"
              >
                <span
                  className={
                    trade.isBuyerMaker
                      ? 'font-medium text-[#F6465D]'
                      : 'font-medium text-[#0ECB81]'
                  }
                >
                  {formatPrice(trade.price, activeSymbol)}
                </span>
                <span className="text-right text-[#EAECEF]">
                  {formatQuantity(trade.quantity, activeSymbol)}
                </span>
                <span className="text-right text-[#848E9C]">
                  {formatTime(trade.time)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
