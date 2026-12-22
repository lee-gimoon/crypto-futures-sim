import { useEffect, useState, type FormEvent } from 'react';
import type {
  CopilotPreferenceDto,
  MarginMode,
  UpdateCopilotPreferenceRequest,
} from '@crypto-futures-sim/shared';

export interface CopilotSettingsPanelProps {
  preference: CopilotPreferenceDto;
  onSave: (body: UpdateCopilotPreferenceRequest) => Promise<void>;
  onClose: () => void;
}

export function CopilotSettingsPanel({
  preference,
  onSave,
  onClose,
}: CopilotSettingsPanelProps) {
  const [defaultMarginPercent, setDefaultMarginPercent] = useState(
    String(preference.defaultMarginPercent),
  );
  const [maxMarginPercent, setMaxMarginPercent] = useState(
    String(preference.maxMarginPercent),
  );
  const [maxLeverage, setMaxLeverage] = useState(String(preference.maxLeverage));
  const [defaultMarginMode, setDefaultMarginMode] = useState<MarginMode>(
    preference.defaultMarginMode,
  );
  const [requireStopLoss, setRequireStopLoss] = useState(
    preference.requireStopLoss,
  );
  const [defaultTakeProfitPercent, setDefaultTakeProfitPercent] = useState(
    String(preference.defaultTakeProfitPercent),
  );
  const [defaultStopLossPercent, setDefaultStopLossPercent] = useState(
    String(preference.defaultStopLossPercent),
  );
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setDefaultMarginPercent(String(preference.defaultMarginPercent));
    setMaxMarginPercent(String(preference.maxMarginPercent));
    setMaxLeverage(String(preference.maxLeverage));
    setDefaultMarginMode(preference.defaultMarginMode);
    setRequireStopLoss(preference.requireStopLoss);
    setDefaultTakeProfitPercent(String(preference.defaultTakeProfitPercent));
    setDefaultStopLossPercent(String(preference.defaultStopLossPercent));
  }, [preference]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSavedNotice(false);

    const defMargin = Number(defaultMarginPercent);
    const maxMargin = Number(maxMarginPercent);
    const maxLev = Math.round(Number(maxLeverage));
    const tpPct = Number(defaultTakeProfitPercent);
    const slPct = Number(defaultStopLossPercent);

    if (
      !Number.isFinite(defMargin) ||
      !Number.isFinite(maxMargin) ||
      !Number.isFinite(maxLev) ||
      !Number.isFinite(tpPct) ||
      !Number.isFinite(slPct)
    ) {
      setFormError('모든 숫자 필드를 올바르게 입력해 주세요.');
      return;
    }

    if (defMargin > maxMargin) {
      setFormError('기본 증거금 비율은 1회 최대 비율을 초과할 수 없습니다.');
      return;
    }

    setIsSaving(true);
    try {
      await onSave({
        defaultMarginPercent: defMargin,
        maxMarginPercent: maxMargin,
        maxLeverage: maxLev,
        defaultMarginMode,
        requireStopLoss,
        defaultTakeProfitPercent: tpPct,
        defaultStopLossPercent: slPct,
      });
      setSavedNotice(true);
    } catch {
      setFormError('설정 저장에 실패했습니다. 입력 범위를 확인해 주세요.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      data-testid="copilot-settings-panel"
      onSubmit={(e) => void handleSubmit(e)}
      className="border-b border-[#2B3139] bg-[#0B0E11] px-4 py-3 text-xs"
    >
      <div className="mb-2.5 flex items-center justify-between">
        <h3 className="font-semibold text-[#EAECEF]">리스크 프리셋 & 가드레일 설정</h3>
        <button
          type="button"
          onClick={onClose}
          className="text-[11px] text-[#848E9C] hover:text-[#EAECEF]"
        >
          닫기
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-[#848E9C]">기본 증거금 비중 (1~50%)</span>
          <input
            type="number"
            min={1}
            max={50}
            step="0.5"
            data-testid="copilot-pref-default-margin"
            value={defaultMarginPercent}
            onChange={(e) => setDefaultMarginPercent(e.target.value)}
            className="rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-[#848E9C]">1회 최대 비중 (5~50%)</span>
          <input
            type="number"
            min={5}
            max={50}
            step="0.5"
            data-testid="copilot-pref-max-margin"
            value={maxMarginPercent}
            onChange={(e) => setMaxMarginPercent(e.target.value)}
            className="rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-[#848E9C]">최대 레버리지 (1~100x)</span>
          <input
            type="number"
            min={1}
            max={100}
            step={1}
            data-testid="copilot-pref-max-leverage"
            value={maxLeverage}
            onChange={(e) => setMaxLeverage(e.target.value)}
            className="rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-[#848E9C]">기본 마진 모드</span>
          <select
            data-testid="copilot-pref-margin-mode"
            value={defaultMarginMode}
            onChange={(e) => setDefaultMarginMode(e.target.value as MarginMode)}
            className="rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] focus:border-[#F0B90B] focus:outline-none"
          >
            <option value="ISOLATED">격리 (Isolated)</option>
            <option value="CROSS">교차 (Cross)</option>
          </select>
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-[#848E9C]">자동 익절 TP (+%)</span>
          <input
            type="number"
            min={0.5}
            max={200}
            step="0.5"
            data-testid="copilot-pref-tp"
            value={defaultTakeProfitPercent}
            onChange={(e) => setDefaultTakeProfitPercent(e.target.value)}
            className="rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
          />
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-[#848E9C]">자동 손절 SL (-%)</span>
          <input
            type="number"
            min={0.5}
            max={50}
            step="0.5"
            data-testid="copilot-pref-sl"
            value={defaultStopLossPercent}
            onChange={(e) => setDefaultStopLossPercent(e.target.value)}
            className="rounded border border-[#2B3139] bg-[#161A1E] px-2 py-1 text-xs text-[#EAECEF] tabular-nums focus:border-[#F0B90B] focus:outline-none"
          />
        </label>
      </div>

      <label className="mt-2.5 flex items-center gap-2 text-[11px] text-[#EAECEF]">
        <input
          type="checkbox"
          data-testid="copilot-pref-require-sl"
          checked={requireStopLoss}
          onChange={(e) => setRequireStopLoss(e.target.checked)}
          className="h-3.5 w-3.5 accent-[#F0B90B]"
        />
        <span>손절(SL) 필수: 신규 진입 시 TP/SL 자동 적용, 코파일럿의 손절 해제 차단</span>
      </label>

      {formError && (
        <p role="alert" className="mt-2 text-[11px] text-[#F6465D]">
          {formError}
        </p>
      )}
      {savedNotice && !formError && (
        <p className="mt-2 text-[11px] text-[#0ECB81]">설정이 저장되었습니다.</p>
      )}

      <div className="mt-3 flex justify-end gap-2">
        <button
          type="submit"
          disabled={isSaving}
          data-testid="copilot-pref-save-btn"
          className="rounded bg-[#F0B90B] px-3 py-1.5 text-xs font-semibold text-[#0B0E11] transition hover:bg-[#F0B90B]/90 disabled:opacity-50"
        >
          {isSaving ? '저장 중...' : '프리셋 저장'}
        </button>
      </div>
    </form>
  );
}
