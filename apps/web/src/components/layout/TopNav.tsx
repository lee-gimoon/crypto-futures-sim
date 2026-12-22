import {
  CandlestickChart,
  LogOut,
  Sparkles,
  Trophy,
  User,
  Wallet,
} from 'lucide-react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { formatUsdt } from '../../lib/format';
import { useAuthStore } from '../../stores/auth-store';
import { useCopilotStore } from '../../stores/copilot-store';
import { useTradingStore } from '../../stores/trading-store';

export function TopNav() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const sessionCheckFailed = useAuthStore((s) => s.sessionCheckFailed);
  const logout = useAuthStore((s) => s.logout);
  const account = useTradingStore((s) => s.account);
  const copilotOpen = useCopilotStore((s) => s.isOpen);
  const toggleCopilot = useCopilotStore((s) => s.toggleDrawer);

  const handleLogout = async () => {
    if (await logout()) {
      navigate('/trade/BTCUSDT');
    }
  };

  const navLinkClass = ({ isActive }: { isActive: boolean }) =>
    `inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
      isActive
        ? 'bg-[#1E2329] text-[#F0B90B]'
        : 'text-[#848E9C] hover:bg-[#1E2329]/70 hover:text-[#EAECEF]'
    }`;

  return (
    <header className="sticky top-0 z-40 flex h-14 items-center justify-between border-b border-[#2B3139] bg-[#161A1E] px-4">
      <div className="flex items-center gap-6">
        <Link
          to="/trade/BTCUSDT"
          className="flex items-center gap-2 text-sm font-bold tracking-tight text-[#EAECEF]"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[#F0B90B] text-xs font-extrabold text-[#0B0E11]">
            CF
          </span>
          <span>
            CryptoFutures <span className="text-[#F0B90B]">Sim</span>
          </span>
        </Link>

        <nav className="flex items-center gap-1">
          <NavLink to="/trade/BTCUSDT" className={navLinkClass}>
            <CandlestickChart className="h-3.5 w-3.5" />
            <span>거래 (Trade)</span>
          </NavLink>
          <NavLink to="/portfolio" className={navLinkClass}>
            <Wallet className="h-3.5 w-3.5" />
            <span>포트폴리오 (Portfolio)</span>
          </NavLink>
          <NavLink to="/leaderboard" className={navLinkClass}>
            <Trophy className="h-3.5 w-3.5" />
            <span>리더보드 (Leaderboard)</span>
          </NavLink>
        </nav>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          data-testid="copilot-nav-toggle"
          onClick={() => toggleCopilot(isAuthenticated)}
          className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition ${
            copilotOpen
              ? 'border-[#F0B90B] bg-[#F0B90B]/15 text-[#F0B90B]'
              : 'border-[#2B3139] bg-[#1E2329] text-[#EAECEF] hover:border-[#F0B90B]/60 hover:text-[#F0B90B]'
          }`}
        >
          <Sparkles className="h-3.5 w-3.5 text-[#F0B90B]" />
          <span>AI 코파일럿</span>
        </button>

        {isAuthenticated && user ? (
          <>
            {account && (
              <div className="hidden items-center gap-2 rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-1 text-xs md:flex">
                <span className="text-[#848E9C]">총자산 (Equity)</span>
                <span className="font-semibold text-[#EAECEF] tabular-nums">
                  {formatUsdt(account.totalEquity)} USDT
                </span>
              </div>
            )}
            <div className="flex items-center gap-1.5 rounded-lg border border-[#2B3139] bg-[#0B0E11] px-2.5 py-1 text-xs text-[#EAECEF]">
              <User className="h-3.5 w-3.5 text-[#F0B90B]" />
              <span className="font-medium">{user.nickname}</span>
            </div>
            <button
              type="button"
              data-testid="logout-btn"
              onClick={() => void handleLogout()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#2B3139] bg-[#1E2329] px-3 py-1.5 text-xs font-medium text-[#EAECEF] transition hover:border-[#F6465D]/60 hover:text-[#F6465D]"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>로그아웃 (Logout)</span>
            </button>
          </>
        ) : (
          <div className="flex items-center gap-2">
            {sessionCheckFailed && (
              <span
                role="status"
                data-testid="session-check-failed"
                className="text-xs text-[#F0B90B]"
              >
                서버 연결 재시도 중...
              </span>
            )}
            <Link
              to="/login"
              className="rounded-md px-3 py-1.5 text-xs font-medium text-[#EAECEF] transition hover:bg-[#1E2329]"
            >
              로그인 (Login)
            </Link>
            <Link
              to="/register"
              className="rounded-md bg-[#F0B90B] px-3 py-1.5 text-xs font-semibold text-[#0B0E11] transition hover:bg-[#F0B90B]/90"
            >
              회원가입 (Register)
            </Link>
          </div>
        )}
      </div>
    </header>
  );
}
