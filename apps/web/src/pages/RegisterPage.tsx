import { useEffect, useState, type FormEvent } from 'react';
import { INITIAL_BALANCE_USDT, registerSchema } from '@crypto-futures-sim/shared';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { resolveRedirectTarget } from '../lib/auth-redirect';
import { useAuthStore } from '../stores/auth-store';

export function RegisterPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTo = resolveRedirectTarget(location.state);
  const register = useAuthStore((s) => s.register);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isLoading = useAuthStore((s) => s.isLoading);
  const storeError = useAuthStore((s) => s.error);
  const clearError = useAuthStore((s) => s.clearError);

  const [email, setEmail] = useState('');
  const [nickname, setNickname] = useState('');
  const [password, setPassword] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    clearError();
  }, [clearError]);

  useEffect(() => {
    if (isAuthenticated) {
      navigate(redirectTo, { replace: true });
    }
  }, [isAuthenticated, navigate, redirectTo]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearError();

    const parsed = registerSchema.safeParse({ email, nickname, password });
    if (!parsed.success) {
      setLocalError(parsed.error.issues[0]?.message ?? '입력값을 확인해 주세요.');
      return;
    }

    try {
      await register(parsed.data);
      navigate(redirectTo, { replace: true });
    } catch {
      // Error already surfaced in authStore.error
    }
  };

  const displayError = localError ?? storeError;

  return (
    <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center bg-[#0B0E11] px-4 py-10">
      <div className="w-full max-w-md rounded-xl border border-[#2B3139] bg-[#161A1E] p-6 shadow-2xl">
        <div className="mb-5">
          <h1 className="text-xl font-bold text-[#EAECEF]">회원가입 (Register)</h1>
          <p className="mt-1 text-xs text-[#848E9C]">
            가입 즉시 가상 선물 시드{' '}
            <span className="font-semibold text-[#F0B90B] tabular-nums">
              {INITIAL_BALANCE_USDT.toLocaleString()} USDT
            </span>
            가 자동 지급됩니다.
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div>
            <label
              htmlFor="register-email"
              className="mb-1.5 block text-xs font-medium text-[#848E9C]"
            >
              이메일
            </label>
            <input
              id="register-email"
              type="email"
              autoComplete="email"
              data-testid="auth-email-input"
              placeholder="trader@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2.5 text-sm text-[#EAECEF] focus:border-[#F0B90B] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="register-nickname"
              className="mb-1.5 block text-xs font-medium text-[#848E9C]"
            >
              닉네임
            </label>
            <input
              id="register-nickname"
              type="text"
              autoComplete="username"
              data-testid="auth-nickname-input"
              placeholder="2~20자 한글/영문/숫자"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2.5 text-sm text-[#EAECEF] focus:border-[#F0B90B] focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="register-password"
              className="mb-1.5 block text-xs font-medium text-[#848E9C]"
            >
              비밀번호
            </label>
            <input
              id="register-password"
              type="password"
              autoComplete="new-password"
              data-testid="auth-password-input"
              placeholder="6자 이상 입력"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-[#2B3139] bg-[#0B0E11] px-3 py-2.5 text-sm text-[#EAECEF] focus:border-[#F0B90B] focus:outline-none"
            />
          </div>

          {displayError && (
            <div
              data-testid="auth-error"
              role="alert"
              className="rounded-lg border border-[#F6465D]/40 bg-[#F6465D]/10 px-3 py-2 text-xs text-[#F6465D]"
            >
              {displayError}
            </div>
          )}

          <button
            type="submit"
            data-testid="auth-submit-btn"
            disabled={isLoading}
            className="w-full rounded-lg bg-[#F0B90B] py-2.5 text-sm font-bold text-[#0B0E11] transition hover:bg-[#F0B90B]/90 disabled:opacity-50"
          >
            {isLoading ? '가입 처리 중...' : '회원가입 (Register)'}
          </button>
        </form>

        <p className="mt-5 text-center text-xs text-[#848E9C]">
          이미 계정이 있으신가요?{' '}
          <Link
            to="/login"
            state={location.state}
            className="font-semibold text-[#F0B90B] hover:underline"
          >
            로그인 (Login)
          </Link>
        </p>
      </div>
    </div>
  );
}
