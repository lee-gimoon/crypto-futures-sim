import { X } from 'lucide-react';

interface ConfirmModalProps {
  isOpen: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  confirmTestId?: string;
  isLoading?: boolean;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

export function ConfirmModal({
  isOpen,
  title,
  description,
  confirmLabel = '확인 (Confirm)',
  cancelLabel = '취소 (Cancel)',
  confirmTestId = 'confirm-modal-btn',
  isLoading = false,
  danger = false,
  onConfirm,
  onClose,
}: ConfirmModalProps) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
      <div className="w-full max-w-md rounded-xl border border-[#2B3139] bg-[#161A1E] p-5 shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#2B3139] pb-3">
          <h3 className="text-base font-semibold text-[#EAECEF]">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            aria-label="닫기"
            className="rounded p-1 text-[#848E9C] transition hover:bg-[#1E2329] hover:text-[#EAECEF] disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-[#848E9C]">{description}</p>

        <div className="mt-6 flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            disabled={isLoading}
            className="rounded-lg border border-[#2B3139] bg-[#1E2329] px-4 py-2 text-xs font-medium text-[#EAECEF] transition hover:bg-[#2B3139] disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            data-testid={confirmTestId}
            onClick={() => void onConfirm()}
            disabled={isLoading}
            className={`rounded-lg px-4 py-2 text-xs font-semibold transition disabled:opacity-50 ${
              danger
                ? 'bg-[#F6465D] text-white hover:bg-[#F6465D]/90'
                : 'bg-[#F0B90B] text-[#0B0E11] hover:bg-[#F0B90B]/90'
            }`}
          >
            {isLoading ? '처리 중...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
