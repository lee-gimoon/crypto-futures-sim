import type { ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '../../stores/auth-store';

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const location = useLocation();
  const initialized = useAuthStore((s) => s.initialized);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const sessionCheckFailed = useAuthStore((s) => s.sessionCheckFailed);

  if (!initialized) {
    return (
      <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center bg-[#0B0E11] text-sm text-[#848E9C]">
        <div className="flex items-center gap-2.5">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-[#F0B90B] border-t-transparent" />
          <span>
            {sessionCheckFailed
              ? '서버에 연결할 수 없어 다시 시도하고 있습니다...'
              : '세션 확인 중...'}
          </span>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
}
