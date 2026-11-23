import { useEffect, useState } from 'react';
import type { LeaderboardEntryDto, LeaderboardSortBy } from '@crypto-futures-sim/shared';
import { Trophy } from 'lucide-react';
import { apiClient } from '../lib/api-client';
import {
  formatPercent,
  formatPnl,
  formatUsdt,
  getPnlColorClass,
} from '../lib/format';

const SORT_OPTIONS: Array<{ value: LeaderboardSortBy; label: string }> = [
  { value: 'roi', label: 'ROI%' },
  { value: 'realizedPnl', label: '실현손익' },
  { value: 'winRate', label: '승률' },
];

export function LeaderboardPage() {
  const [sortBy, setSortBy] = useState<LeaderboardSortBy>('roi');
  const [entries, setEntries] = useState<LeaderboardEntryDto[]>([]);
  const [myRank, setMyRank] = useState<LeaderboardEntryDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setIsLoading(true);
    apiClient
      .getLeaderboard({ sortBy, limit: 50 })
      .then((res) => {
        if (cancelled) return;
        setEntries(res.entries);
        setMyRank(res.myRank);
      })
      .catch(() => {
        if (cancelled) return;
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sortBy]);

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Trophy className="h-5 w-5 text-[#F0B90B]" />
          <div>
            <h1 className="text-xl font-bold text-[#EAECEF]">
              수익률 리더보드 (Leaderboard)
            </h1>
            <p className="text-xs text-[#848E9C]">
              실시간 마크가 반영 총자산 기준 전체 트레이더 순위
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-[#2B3139] bg-[#161A1E] p-1">
          {SORT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setSortBy(opt.value)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                sortBy === opt.value
                  ? 'bg-[#2B3139] text-[#F0B90B]'
                  : 'text-[#848E9C] hover:text-[#EAECEF]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {myRank && (
        <div
          data-testid="my-rank-card"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#F0B90B]/50 bg-[#161A1E] p-4"
        >
          <div className="flex items-center gap-3">
            <span className="rounded-lg bg-[#F0B90B] px-3 py-1 text-sm font-extrabold text-[#0B0E11] tabular-nums">
              #{myRank.rank}
            </span>
            <div>
              <div className="text-sm font-bold text-[#EAECEF]">
                내 순위 · {myRank.nickname}
              </div>
              <div className="text-xs text-[#848E9C] tabular-nums">
                총자산 {formatUsdt(myRank.totalEquity)} USDT · 거래 {myRank.totalTrades}회
              </div>
            </div>
          </div>

          <div className="flex items-center gap-6 text-xs tabular-nums">
            <div>
              <div className="text-[#848E9C]">ROI%</div>
              <div className={`font-bold ${getPnlColorClass(myRank.roiPercent)}`}>
                {formatPercent(myRank.roiPercent)}
              </div>
            </div>
            <div>
              <div className="text-[#848E9C]">실현손익</div>
              <div className={`font-bold ${getPnlColorClass(myRank.realizedPnl)}`}>
                {formatPnl(myRank.realizedPnl)} USDT
              </div>
            </div>
            <div>
              <div className="text-[#848E9C]">승률</div>
              <div className="font-bold text-[#EAECEF]">
                {formatPercent(myRank.winRate, 1, false)}
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-[#2B3139] bg-[#161A1E]">
        <table className="w-full min-w-[760px] text-left text-xs">
          <thead>
            <tr className="border-b border-[#2B3139] text-[11px] text-[#848E9C]">
              <th className="px-4 py-3 font-medium">순위</th>
              <th className="px-4 py-3 font-medium">트레이더</th>
              <th className="px-4 py-3 font-medium">총자산 (Equity)</th>
              <th className="px-4 py-3 font-medium">ROI%</th>
              <th className="px-4 py-3 font-medium">실현손익</th>
              <th className="px-4 py-3 font-medium">승률</th>
              <th className="px-4 py-3 text-right font-medium">거래 / 리셋</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#2B3139]/60">
            {isLoading && entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-[#848E9C]">
                  리더보드 불러오는 중...
                </td>
              </tr>
            ) : entries.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-10 text-center text-[#848E9C]">
                  등록된 트레이더가 없습니다.
                </td>
              </tr>
            ) : (
              entries.map((entry) => (
                <tr
                  key={entry.userId}
                  data-testid="leaderboard-row"
                  className={
                    entry.isMe
                      ? 'bg-[#F0B90B]/10 font-medium'
                      : 'hover:bg-[#1E2329]/60'
                  }
                >
                  <td className="px-4 py-3 font-bold text-[#F0B90B] tabular-nums">
                    #{entry.rank}
                  </td>
                  <td className="px-4 py-3 font-semibold text-[#EAECEF]">
                    {entry.nickname}
                    {entry.isMe && (
                      <span className="ml-1.5 rounded bg-[#F0B90B] px-1.5 py-0.5 text-[10px] font-bold text-[#0B0E11]">
                        ME
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-[#EAECEF] tabular-nums">
                    {formatUsdt(entry.totalEquity)} USDT
                  </td>
                  <td
                    className={`px-4 py-3 font-semibold tabular-nums ${getPnlColorClass(entry.roiPercent)}`}
                  >
                    {formatPercent(entry.roiPercent)}
                  </td>
                  <td
                    className={`px-4 py-3 font-semibold tabular-nums ${getPnlColorClass(entry.realizedPnl)}`}
                  >
                    {formatPnl(entry.realizedPnl)} USDT
                  </td>
                  <td className="px-4 py-3 text-[#EAECEF] tabular-nums">
                    {formatPercent(entry.winRate, 1, false)}
                  </td>
                  <td className="px-4 py-3 text-right text-[#848E9C] tabular-nums">
                    {entry.totalTrades} / {entry.resetCount}회
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
