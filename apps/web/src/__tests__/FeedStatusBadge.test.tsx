// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { FeedSource } from '@crypto-futures-sim/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FeedStatusBadge } from '../components/layout/FeedStatusBadge';
import { useMarketStore } from '../stores/market-store';

describe('FeedStatusBadge', () => {
  beforeEach(() => {
    useMarketStore.getState().resetStore();
  });

  afterEach(() => {
    cleanup();
    useMarketStore.getState().resetStore();
  });

  it('renders green live badge for BINANCE_LIVE', () => {
    const feedSource: FeedSource = 'BINANCE_LIVE';
    useMarketStore.setState({ feedSource, wsStatus: 'connected' });
    render(<FeedStatusBadge />);

    const badge = screen.getByTestId('feed-status-badge');
    expect(badge).toHaveTextContent('실시간 (Binance)');
    expect(badge.className).toContain('text-[#0ECB81]');
  });

  it('renders yellow simulated badge for SIMULATED_FALLBACK', () => {
    const feedSource: FeedSource = 'SIMULATED_FALLBACK';
    useMarketStore.setState({ feedSource, wsStatus: 'connected' });
    render(<FeedStatusBadge />);

    const badge = screen.getByTestId('feed-status-badge');
    expect(badge).toHaveTextContent('시뮬레이션 (Simulated)');
    expect(badge.className).toContain('text-[#F0B90B]');
  });

  it('renders neutral connecting badge for CONNECTING without falling back to Simulated', () => {
    const feedSource: FeedSource = 'CONNECTING';
    useMarketStore.setState({ feedSource, wsStatus: 'connecting' });
    render(<FeedStatusBadge />);

    const badge = screen.getByTestId('feed-status-badge');
    expect(badge).toHaveTextContent('연결 중 (Connecting)');
    expect(badge).not.toHaveTextContent(/시뮬레이션|Simulated/i);
    expect(badge.className).toContain('text-[#EAECEF]');
  });

  it('renders red disconnected badge for DISCONNECTED without falling back to Simulated', () => {
    const feedSource: FeedSource = 'DISCONNECTED';
    useMarketStore.setState({ feedSource, wsStatus: 'disconnected' });
    render(<FeedStatusBadge />);

    const badge = screen.getByTestId('feed-status-badge');
    expect(badge).toHaveTextContent('연결 끊김 (Disconnected)');
    expect(badge).not.toHaveTextContent(/시뮬레이션|Simulated/i);
    expect(badge.className).toContain('text-[#F6465D]');
  });

  it('falls back to disconnected badge for unexpected runtime feedSource values', () => {
    useMarketStore.setState({
      feedSource: 'UNKNOWN_RUNTIME' as unknown as FeedSource,
      wsStatus: 'disconnected',
    });
    render(<FeedStatusBadge />);

    const badge = screen.getByTestId('feed-status-badge');
    expect(badge).toHaveTextContent('연결 끊김 (Disconnected)');
    expect(badge.className).toContain('text-[#F6465D]');

    cleanup();
    useMarketStore.setState({
      feedSource: 'toString' as unknown as FeedSource,
      wsStatus: 'disconnected',
    });
    render(<FeedStatusBadge />);

    const protoBadge = screen.getByTestId('feed-status-badge');
    expect(protoBadge).toHaveTextContent('연결 끊김 (Disconnected)');
    expect(protoBadge.className).toContain('text-[#F6465D]');
  });
});
