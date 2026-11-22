import { INITIAL_BALANCE_USDT, SYMBOLS } from '@crypto-futures-sim/shared';

export function App() {
  return (
    <div className="min-h-screen bg-[#0B0E11] text-[#EAECEF] flex items-center justify-center p-6">
      <div className="max-w-md w-full rounded-xl bg-[#161A1E] border border-[#2B3139] p-6 space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-bold text-[#F0B90B]">CryptoFutures Sim</h1>
          <span className="text-xs px-2 py-0.5 rounded bg-[#2B3139] text-[#848E9C]">
            STEP 3 Skeleton
          </span>
        </div>
        <p className="text-sm text-[#848E9C]">
          Binance USDT-M Futures 기반 모의 선물 코인 거래소 공통 뼈대 준비 완료
        </p>
        <div className="text-xs text-[#EAECEF] tabular-nums space-y-1 pt-2 border-t border-[#2B3139]">
          <div>지원 종목: {SYMBOLS.join(' · ')}</div>
          <div>초기 가상 시드: {INITIAL_BALANCE_USDT.toLocaleString()} USDT</div>
        </div>
      </div>
    </div>
  );
}
