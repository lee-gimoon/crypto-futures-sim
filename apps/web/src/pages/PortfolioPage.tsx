import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  EquityPointDto,
  FundingPaymentDto,
  LedgerEntryDto,
  PortfolioStatsDto,
  TradeDto,
} from '@crypto-futures-sim/shared';
import {
  ColorType,
  createChart,
  type AreaData,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { RefreshCw } from 'lucide-react';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { FundingHistoryTable } from '../components/positions/FundingHistoryTable';
import { TradeHistoryTable } from '../components/positions/TradeHistoryTable';
import { ApiError, apiClient } from '../lib/api-client';
import {
  formatDateTime,
  formatPercent,
  formatPnl,
  formatUsdt,
  getPnlColorClass,
} from '../lib/format';
import { useTradingStore } from '../stores/trading-store';

function buildMonotonicEquitySeries(points: EquityPointDto[]): AreaData<Time>[] {
  const result: AreaData<Time>[] = [];
  let prevSec = 0;
  for (const pt of points) {
    const parsedMs = Date.parse(pt.time);
    if (!Number.isFinite(parsedMs)) continue;
    let sec = Math.floor(parsedMs / 1000);
    if (sec <= prevSec) {
      sec = prevSec + 1;
    }
    prevSec = sec;
    result.push({
      time: sec as UTCTimestamp,
      value: pt.balance,
    });
  }
  return result;
}

function EquityCurveChart({ points }: { points: EquityPointDto[] }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const seriesData = useMemo(() => buildMonotonicEquitySeries(points), [points]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || seriesData.length === 0) return;

    const chart = createChart(container, {
      layout: {
        background: { type: ColorType.Solid, color: '#0B0E11' },
        textColor: '#848E9C',
      },
      grid: {
        vertLines: { color: '#1E2329' },
        horzLines: { color: '#1E2329' },
      },
      localization: {
        timeFormatter: (time: Time) => {
          if (typeof time !== 'number') return String(time);
          return new Date(time * 1000).toLocaleString('ko-KR', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
        },
      },
      rightPriceScale: { borderColor: '#2B3139' },
      timeScale: {
        borderColor: '#2B3139',
        timeVisible: true,
        tickMarkFormatter: (time: Time) => {
          if (typeof time !== 'number') return String(time);
          return new Date(time * 1000).toLocaleTimeString('ko-KR', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
          });
        },
      },
      width: Math.max(container.clientWidth, 300),
      height: 240,
    });

    const areaSeries = chart.addAreaSeries({
      lineColor: '#0ECB81',
      topColor: 'rgba(14, 203, 129, 0.28)',
      bottomColor: 'rgba(14, 203, 129, 0.0)',
      lineWidth: 2,
    });
    areaSeries.setData(seriesData);
    chart.timeScale().fitContent();

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.floor(entry.contentRect.width);
      if (w > 0) chart.resize(w, 240);
    });
    observer.observe(container);

    return () => {
      observer.disconnect();
      chart.remove();
    };
  }, [seriesData]);

  if (seriesData.length === 0) {
    return (
      <div className="flex h-60 items-center justify-center rounded-lg border border-[#2B3139] bg-[#0B0E11] text-xs text-[#848E9C]">
        아직 수익 곡선 데이터가 없습니다.
      </div>
    );
  }

  return <div ref={containerRef} className="h-60 w-full overflow-hidden rounded-lg" />;
}

export function PortfolioPage() {
  const resetAccount = useTradingStore((s) => s.resetAccount);
  const addToast = useTradingStore((s) => s.addToast);

  const [portfolio, setPortfolio] = useState<PortfolioStatsDto | null>(null);
  const [trades, setTrades] = useState<TradeDto[]>([]);
  const [fundingPayments, setFundingPayments] = useState<FundingPaymentDto[]>([]);
  const [ledger, setLedger] = useState<LedgerEntryDto[]>([]);
  const [activeTab, setActiveTab] = useState<'TRADES' | 'FUNDING' | 'LEDGER'>('TRADES');
  const [isLoading, setIsLoading] = useState(true);
  const [resetOpen, setResetOpen] = useState(false);
  const [isResetting, setIsResetting] = useState(false);

  const loadPortfolioData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [portRes, tradesRes, fundingRes, ledgerRes] = await Promise.all([
        apiClient.getPortfolio(),
        apiClient.listTrades({ limit: 100 }),
        apiClient.listFundingPayments({ limit: 100 }),
        apiClient.getLedger({ limit: 100 }),
      ]);
      setPortfolio(portRes.portfolio);
      setTrades(tradesRes.trades);
      setFundingPayments(fundingRes.payments);
      setLedger(ledgerRes.entries);
    } catch (err) {
      addToast({
        severity: 'error',
        title: '포트폴리오 조회 실패',
        message:
          err instanceof ApiError ? err.message : '데이터를 불러오지 못했습니다.',
      });
    } finally {
      setIsLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    void loadPortfolioData();
  }, [loadPortfolioData]);

  const handleConfirmReset = async () => {
    setIsResetting(true);
    try {
      await resetAccount();
      setResetOpen(false);
      addToast({
        severity: 'success',
        title: '계좌 리셋 완료',
        message: '가상 시드가 10,000.00 USDT로 초기화되었습니다.',
      });
      await loadPortfolioData();
    } catch (err) {
      addToast({
        severity: 'error',
        title: '계좌 리셋 실패',
        message:
          err instanceof ApiError ? err.message : '계좌 초기화에 실패했습니다.',
      });
    } finally {
      setIsResetting(false);
    }
  };

  if (isLoading && !portfolio) {
    return (
      <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center bg-[#0B0E11] text-sm text-[#848E9C]">
        포트폴리오 불러오는 중...
      </div>
    );
  }

  const acc = portfolio?.account;

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-[#EAECEF]">
            포트폴리오 (Portfolio)
          </h1>
          <p className="mt-0.5 text-xs text-[#848E9C]">
            계좌 요약, 수익률 통계, 원장 내역 및 계좌 리셋 관리
          </p>
        </div>

        <button
          type="button"
          data-testid="reset-account-btn"
          onClick={() => setResetOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#F6465D]/50 bg-[#F6465D]/10 px-3.5 py-2 text-xs font-semibold text-[#F6465D] transition hover:bg-[#F6465D] hover:text-white"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>계좌 리셋 (Reset Account)</span>
        </button>
      </div>

      {portfolio && acc && (
        <div
          data-testid="portfolio-stats"
          className="grid grid-cols-2 gap-3 md:grid-cols-4"
        >
          <div className="rounded-xl border border-[#2B3139] bg-[#161A1E] p-4">
            <div className="text-xs text-[#848E9C]">총자산 (Total Equity)</div>
            <div className="mt-1 text-lg font-bold text-[#EAECEF] tabular-nums">
              {formatUsdt(acc.totalEquity)} USDT
            </div>
            <div className={`mt-0.5 text-xs font-medium tabular-nums ${getPnlColorClass(acc.roiPercent)}`}>
              ROI {formatPercent(acc.roiPercent)}
            </div>
          </div>

          <div className="rounded-xl border border-[#2B3139] bg-[#161A1E] p-4">
            <div className="text-xs text-[#848E9C]">지갑 잔고 / 가용 잔고</div>
            <div className="mt-1 text-lg font-bold text-[#EAECEF] tabular-nums">
              {formatUsdt(acc.walletBalance)} USDT
            </div>
            <div className="mt-0.5 text-xs text-[#848E9C] tabular-nums">
              가용: {formatUsdt(acc.availableBalance)} USDT
            </div>
          </div>

          <div className="rounded-xl border border-[#2B3139] bg-[#161A1E] p-4">
            <div className="text-xs text-[#848E9C]">총 실현 손익 (Realized PnL)</div>
            <div
              className={`mt-1 text-lg font-bold tabular-nums ${getPnlColorClass(portfolio.totalRealizedPnl)}`}
            >
              {formatPnl(portfolio.totalRealizedPnl)} USDT
            </div>
            <div className="mt-0.5 text-xs text-[#848E9C] tabular-nums">
              수수료: {formatUsdt(portfolio.totalFees, 2)} · 펀딩비:{' '}
              <span
                data-testid="portfolio-total-funding"
                className={`font-medium ${getPnlColorClass(portfolio.totalFundingFee, 4)}`}
              >
                {formatPnl(portfolio.totalFundingFee, 4)} USDT
              </span>
            </div>
          </div>

          <div className="rounded-xl border border-[#2B3139] bg-[#161A1E] p-4">
            <div className="text-xs text-[#848E9C]">승률 / Profit Factor</div>
            <div className="mt-1 text-lg font-bold text-[#F0B90B] tabular-nums">
              {formatPercent(portfolio.winRate, 1, false)}
            </div>
            <div className="mt-0.5 text-xs text-[#848E9C] tabular-nums">
              PF: {portfolio.profitFactor !== null ? portfolio.profitFactor.toFixed(2) : '-'} · MDD:{' '}
              {formatPercent(portfolio.maxDrawdownPercent, 2, false)}
            </div>
          </div>
        </div>
      )}

      <section className="rounded-xl border border-[#2B3139] bg-[#161A1E] p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#EAECEF]">
            자산 수익 곡선 (Equity Curve)
          </h2>
          {portfolio && (
            <div className="flex items-center gap-4 text-xs text-[#848E9C] tabular-nums">
              <span>최고 거래: {formatPnl(portfolio.bestTradePnl)} USDT</span>
              <span>최저 거래: {formatPnl(portfolio.worstTradePnl)} USDT</span>
              <span>리셋 횟수: {acc?.resetCount ?? 0}회</span>
            </div>
          )}
        </div>
        <EquityCurveChart points={portfolio?.equityCurve ?? []} />
      </section>

      <section className="rounded-xl border border-[#2B3139] bg-[#161A1E]">
        <div className="flex items-center gap-1 border-b border-[#2B3139] px-3 py-2">
          <button
            type="button"
            data-testid="portfolio-tab-trades"
            onClick={() => setActiveTab('TRADES')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'TRADES'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            체결 내역 (Trade History)
          </button>
          <button
            type="button"
            data-testid="portfolio-tab-funding"
            onClick={() => setActiveTab('FUNDING')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'FUNDING'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            펀딩 내역 (Funding History)
          </button>
          <button
            type="button"
            data-testid="portfolio-tab-ledger"
            onClick={() => setActiveTab('LEDGER')}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'LEDGER'
                ? 'bg-[#1E2329] text-[#F0B90B]'
                : 'text-[#848E9C] hover:text-[#EAECEF]'
            }`}
          >
            원장 내역 (Ledger)
          </button>
        </div>

        {activeTab === 'TRADES' ? (
          <TradeHistoryTable trades={trades} />
        ) : activeTab === 'FUNDING' ? (
          <FundingHistoryTable payments={fundingPayments} />
        ) : ledger.length === 0 ? (
          <div className="py-10 text-center text-xs text-[#848E9C]">
            원장 기록이 없습니다.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead>
                <tr className="border-b border-[#2B3139] text-[11px] text-[#848E9C]">
                  <th className="px-3 py-2 font-medium">시간</th>
                  <th className="px-3 py-2 font-medium">유형 (Type)</th>
                  <th className="px-3 py-2 font-medium">심볼</th>
                  <th className="px-3 py-2 font-medium">변동 금액</th>
                  <th className="px-3 py-2 font-medium">이후 잔고</th>
                  <th className="px-3 py-2 font-medium">메모</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2B3139]/60">
                {ledger.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[#1E2329]/50">
                    <td className="px-3 py-2 text-[#848E9C] tabular-nums">
                      {formatDateTime(entry.createdAt)}
                    </td>
                    <td className="px-3 py-2 font-semibold text-[#EAECEF]">
                      {entry.type}
                    </td>
                    <td className="px-3 py-2 text-[#848E9C]">
                      {entry.symbol ?? '-'}
                    </td>
                    <td
                      className={`px-3 py-2 font-semibold tabular-nums ${getPnlColorClass(entry.amount)}`}
                    >
                      {formatPnl(entry.amount)} USDT
                    </td>
                    <td className="px-3 py-2 text-[#EAECEF] tabular-nums">
                      {formatUsdt(entry.balanceAfter)} USDT
                    </td>
                    <td className="px-3 py-2 text-[#848E9C]">
                      {entry.note ?? '-'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmModal
        isOpen={resetOpen}
        title="계좌 리셋 확인 (Reset Account)"
        description="보유 중인 모든 오픈 포지션과 미체결 주문을 정리하고 지갑 잔고를 10,000.00 USDT로 초기화합니다. 계속하시겠습니까?"
        confirmLabel="계좌 리셋 실행"
        confirmTestId="confirm-reset-btn"
        isLoading={isResetting}
        danger
        onConfirm={handleConfirmReset}
        onClose={() => setResetOpen(false)}
      />
    </div>
  );
}
