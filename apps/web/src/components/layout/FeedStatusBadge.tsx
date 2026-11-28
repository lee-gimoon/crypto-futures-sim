import type { FeedSource } from '@crypto-futures-sim/shared';
import { Radio } from 'lucide-react';
import { useMarketStore } from '../../stores/market-store';

const FEED_BADGE_CONFIG: Record<
  FeedSource,
  { badgeClass: string; label: string }
> = {
  BINANCE_LIVE: {
    badgeClass: 'border-[#0ECB81]/40 bg-[#0ECB81]/10 text-[#0ECB81]',
    label: '실시간 (Binance)',
  },
  SIMULATED_FALLBACK: {
    badgeClass: 'border-[#F0B90B]/40 bg-[#F0B90B]/10 text-[#F0B90B]',
    label: '시뮬레이션 (Simulated)',
  },
  CONNECTING: {
    badgeClass: 'border-[#848E9C]/40 bg-[#848E9C]/10 text-[#EAECEF]',
    label: '연결 중 (Connecting)',
  },
  DISCONNECTED: {
    badgeClass: 'border-[#F6465D]/40 bg-[#F6465D]/10 text-[#F6465D]',
    label: '연결 끊김 (Disconnected)',
  },
};

export function FeedStatusBadge() {
  const feedSource = useMarketStore((s) => s.feedSource);
  const wsStatus = useMarketStore((s) => s.wsStatus);
  const { badgeClass, label } = Object.hasOwn(FEED_BADGE_CONFIG, feedSource)
    ? FEED_BADGE_CONFIG[feedSource]
    : FEED_BADGE_CONFIG.DISCONNECTED;

  return (
    <div
      data-testid="feed-status-badge"
      title={`WebSocket: ${wsStatus}`}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${badgeClass}`}
    >
      <Radio
        className={`h-3 w-3 ${
          wsStatus === 'connected' ? 'animate-pulse' : 'opacity-70'
        }`}
      />
      <span>{label}</span>
    </div>
  );
}
