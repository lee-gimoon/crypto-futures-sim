import { useEffect } from 'react';
import { AlertCircle, CheckCircle2, Info, AlertTriangle, X } from 'lucide-react';
import { formatPnl, getPnlColorClass } from '../../lib/format';
import { useTradingStore, type ToastItem } from '../../stores/trading-store';

const AUTO_DISMISS_MS = 5000;

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  useEffect(() => {
    const timer = setTimeout(() => {
      onDismiss(toast.id);
    }, AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [toast.id, onDismiss]);

  const borderClass =
    toast.severity === 'success'
      ? 'border-[#0ECB81]/50'
      : toast.severity === 'error'
        ? 'border-[#F6465D]/60'
        : toast.severity === 'warning'
          ? 'border-[#F0B90B]/60'
          : 'border-[#2B3139]';

  const Icon =
    toast.severity === 'success'
      ? CheckCircle2
      : toast.severity === 'error'
        ? AlertCircle
        : toast.severity === 'warning'
          ? AlertTriangle
          : Info;

  const iconColor =
    toast.severity === 'success'
      ? 'text-[#0ECB81]'
      : toast.severity === 'error'
        ? 'text-[#F6465D]'
        : toast.severity === 'warning'
          ? 'text-[#F0B90B]'
          : 'text-[#F0B90B]';

  return (
    <div
      role="status"
      data-testid={`toast-${toast.severity}`}
      className={`pointer-events-auto flex items-start gap-3 rounded-lg border ${borderClass} bg-[#161A1E] p-3.5 shadow-xl`}
    >
      <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${iconColor}`} />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#EAECEF]">{toast.title}</span>
          {toast.symbol && (
            <span className="rounded bg-[#2B3139] px-1.5 py-0.5 text-[10px] font-medium text-[#848E9C]">
              {toast.symbol}
            </span>
          )}
        </div>
        <p className="text-xs text-[#848E9C]">{toast.message}</p>
        {toast.pnl !== undefined && (
          <p
            className={`text-xs font-medium tabular-nums ${getPnlColorClass(
              toast.pnl,
              Math.abs(toast.pnl) > 0 && Math.abs(toast.pnl) < 0.01 ? 4 : 2,
            )}`}
          >
            {toast.pnlLabel ?? '실현손익 (PnL)'}:{' '}
            {formatPnl(
              toast.pnl,
              Math.abs(toast.pnl) > 0 && Math.abs(toast.pnl) < 0.01 ? 4 : 2,
            )}{' '}
            USDT
          </p>
        )}
      </div>
      <button
        type="button"
        onClick={() => onDismiss(toast.id)}
        aria-label="닫기"
        className="rounded p-0.5 text-[#848E9C] transition hover:bg-[#1E2329] hover:text-[#EAECEF]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function ToastContainer() {
  const toasts = useTradingStore((s) => s.toasts);
  const dismissToast = useTradingStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      data-testid="toast-container"
      className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
    >
      {toasts.map((toast) => (
        <ToastCard key={toast.id} toast={toast} onDismiss={dismissToast} />
      ))}
    </div>
  );
}
