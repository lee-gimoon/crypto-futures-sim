import { Radio } from 'lucide-react';
import { useMarketStore } from '../../stores/market-store';

export function FeedStatusBadge() {
  const feedSource = useMarketStore((s) => s.feedSource);
  const wsStatus = useMarketStore((s) => s.wsStatus);

  const isLive = feedSource === 'BINANCE_LIVE';

  return (
    <div
      data-testid="feed-status-badge"
      title={`WebSocket: ${wsStatus}`}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${
        isLive
          ? 'border-[#0ECB81]/40 bg-[#0ECB81]/10 text-[#0ECB81]'
          : 'border-[#F0B90B]/40 bg-[#F0B90B]/10 text-[#F0B90B]'
      }`}
    >
      <Radio
        className={`h-3 w-3 ${
          wsStatus === 'connected' ? 'animate-pulse' : 'opacity-70'
        }`}
      />
      <span>{isLive ? '실시간 (Binance)' : '시뮬레이션 (Simulated)'}</span>
    </div>
  );
}
