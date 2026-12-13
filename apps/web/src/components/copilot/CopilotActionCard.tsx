import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import type {
  CopilotActionProposalDto,
  CopilotActionResultDto,
  CopilotActionStatus,
  ExecuteCopilotActionRequest,
  PriceDriftDetailsDto,
} from '@crypto-futures-sim/shared';
import { formatPrice, formatQuantity, formatUsdt } from '../../lib/format';

export interface CopilotActionCardProps {
  messageId: string;
  proposal: CopilotActionProposalDto;
  status: CopilotActionStatus | null;
  result: CopilotActionResultDto | null;
  priceDrift?: PriceDriftDetailsDto;
  isExecuting: boolean;
  onExecute: (
    messageId: string,
    opts?: ExecuteCopilotActionRequest,
  ) => Promise<boolean>;
  onReject: (messageId: string) => Promise<void>;
}

const ACTION_TYPE_LABELS: Record<CopilotActionProposalDto['actionType'], string> = {
  PLACE_ORDER: '주문 제안',
  CLOSE_POSITION: '포지션 청산',
  UPDATE_TPSL: 'TP/SL 수정',
  UPDATE_PREFERENCE: '레버리지·마진 설정',
  CANCEL_ORDER: '미체결 주문 취소',
  CANCEL_ALL_ORDERS: '미체결 전체 취소',
  NO_TRADE: '관망',
};

function renderStatusBadge(status: CopilotActionStatus | null) {
  switch (status) {
    case 'EXECUTED':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[#0ECB81]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#0ECB81]">
          <CheckCircle2 className="h-3 w-3" />
          실행 완료
        </span>
      );
    case 'REJECTED':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[#848E9C]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#848E9C]">
          <XCircle className="h-3 w-3" />
          거절됨
        </span>
      );
    case 'EXPIRED':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[#F0B90B]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#F0B90B]">
          <Clock className="h-3 w-3" />
          만료됨
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[#F6465D]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#F6465D]">
          <XCircle className="h-3 w-3" />
          실행 실패
        </span>
      );
    case 'PENDING':
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded bg-[#F0B90B]/20 px-1.5 py-0.5 text-[10px] font-semibold text-[#F0B90B]">
          승인 대기
        </span>
      );
  }
}

export function CopilotActionCard({
  messageId,
  proposal,
  status,
  result,
  priceDrift,
  isExecuting,
  onExecute,
  onReject,
}: CopilotActionCardProps) {
  const { symbol, orderParams, closeParams, tpSlParams, preferenceParams } = proposal;
  const isLong = orderParams?.side === 'BUY';

  return (
    <div
      data-testid={`copilot-action-card-${messageId}`}
      className="mt-2.5 rounded-lg border border-[#2B3139] bg-[#0B0E11] p-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="rounded bg-[#1E2329] px-1.5 py-0.5 text-[10px] font-semibold text-[#F0B90B]">
            {ACTION_TYPE_LABELS[proposal.actionType]}
          </span>
          <span className="font-bold text-[#EAECEF]">{symbol}</span>
        </div>
        <div data-testid={`copilot-action-status-${messageId}`}>
          {renderStatusBadge(status)}
        </div>
      </div>

      <p className="mt-1.5 font-medium text-[#EAECEF]">{proposal.summary}</p>
      <p className="mt-0.5 text-[11px] text-[#848E9C]">{proposal.reason}</p>

      {orderParams && (
        <div className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 rounded border border-[#2B3139]/70 bg-[#161A1E] p-2.5 text-[11px]">
          <div className="flex justify-between">
            <span className="text-[#848E9C]">방향</span>
            <span
              className={`font-semibold ${
                isLong ? 'text-[#0ECB81]' : 'text-[#F6465D]'
              }`}
            >
              {isLong ? '롱 매수 (Long)' : '숏 매도 (Short)'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#848E9C]">유형</span>
            <span className="font-medium text-[#EAECEF]">
              {orderParams.type === 'LIMIT' ? '지정가 (Limit)' : '시장가 (Market)'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#848E9C]">마진·레버리지</span>
            <span className="font-medium text-[#EAECEF] tabular-nums">
              {orderParams.marginMode === 'ISOLATED' ? '격리' : '교차'}{' '}
              {orderParams.leverage}x
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#848E9C]">수량</span>
            <span className="font-medium text-[#EAECEF] tabular-nums">
              {formatQuantity(orderParams.quantity, symbol)}
            </span>
          </div>
          {orderParams.price !== undefined && (
            <div className="flex justify-between">
              <span className="text-[#848E9C]">지정가</span>
              <span className="font-medium text-[#EAECEF] tabular-nums">
                {formatPrice(orderParams.price, symbol)}
              </span>
            </div>
          )}
          <div className="flex justify-between">
            <span className="text-[#848E9C]">기준 마크가</span>
            <span className="font-medium text-[#EAECEF] tabular-nums">
              {formatPrice(proposal.referenceMarkPrice, symbol)}
            </span>
          </div>
          {proposal.estimatedMargin !== undefined && (
            <div className="flex justify-between">
              <span className="text-[#848E9C]">예상 증거금</span>
              <span className="font-medium text-[#EAECEF] tabular-nums">
                {formatUsdt(proposal.estimatedMargin)} USDT
              </span>
            </div>
          )}
          {proposal.estimatedLiquidationPrice !== undefined && (
            <div className="flex justify-between">
              <span className="text-[#848E9C]">예상 청산가</span>
              <span className="font-medium text-[#F0B90B] tabular-nums">
                {formatPrice(proposal.estimatedLiquidationPrice, symbol)}
              </span>
            </div>
          )}
          {orderParams.takeProfitPrice !== undefined && (
            <div className="flex justify-between">
              <span className="text-[#848E9C]">익절가 (TP)</span>
              <span className="font-medium text-[#0ECB81] tabular-nums">
                {formatPrice(orderParams.takeProfitPrice, symbol)}
              </span>
            </div>
          )}
          {orderParams.stopLossPrice !== undefined && (
            <div className="flex justify-between">
              <span className="text-[#848E9C]">손절가 (SL)</span>
              <span className="font-medium text-[#F6465D] tabular-nums">
                {formatPrice(orderParams.stopLossPrice, symbol)}
              </span>
            </div>
          )}
        </div>
      )}

      {closeParams && (
        <div className="mt-2 rounded border border-[#2B3139]/70 bg-[#161A1E] px-2.5 py-1.5 text-[11px] text-[#EAECEF]">
          청산 수량:{' '}
          <span className="font-semibold tabular-nums">
            {closeParams.quantity !== undefined
              ? formatQuantity(closeParams.quantity, symbol)
              : '전량 (100%)'}
          </span>
        </div>
      )}

      {tpSlParams && (
        <div className="mt-2 flex gap-4 rounded border border-[#2B3139]/70 bg-[#161A1E] px-2.5 py-1.5 text-[11px]">
          <span className="text-[#848E9C]">
            TP:{' '}
            <strong className="text-[#0ECB81] tabular-nums">
              {tpSlParams.takeProfitPrice !== null
                ? formatPrice(tpSlParams.takeProfitPrice, symbol)
                : '해제'}
            </strong>
          </span>
          <span className="text-[#848E9C]">
            SL:{' '}
            <strong className="text-[#F6465D] tabular-nums">
              {tpSlParams.stopLossPrice !== null
                ? formatPrice(tpSlParams.stopLossPrice, symbol)
                : '해제'}
            </strong>
          </span>
        </div>
      )}

      {preferenceParams && (
        <div className="mt-2 flex gap-4 rounded border border-[#2B3139]/70 bg-[#161A1E] px-2.5 py-1.5 text-[11px] text-[#EAECEF]">
          {preferenceParams.marginMode && (
            <span>
              마진 모드:{' '}
              <strong>
                {preferenceParams.marginMode === 'ISOLATED'
                  ? '격리 (Isolated)'
                  : '교차 (Cross)'}
              </strong>
            </span>
          )}
          {preferenceParams.leverage !== undefined && (
            <span>
              레버리지: <strong>{preferenceParams.leverage}x</strong>
            </span>
          )}
        </div>
      )}

      {proposal.guardrailWarnings.length > 0 && (
        <div
          data-testid={`copilot-guardrail-warnings-${messageId}`}
          className="mt-2.5 rounded border border-[#F0B90B]/40 bg-[#F0B90B]/10 p-2 text-[11px] text-[#F0B90B]"
        >
          <div className="mb-1 flex items-center gap-1 font-semibold">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
            <span>리스크 가드레일 확인</span>
          </div>
          <ul className="list-disc space-y-0.5 pl-4">
            {proposal.guardrailWarnings.map((warning, idx) => (
              <li key={idx}>{warning}</li>
            ))}
          </ul>
        </div>
      )}

      {priceDrift && status === 'PENDING' && (
        <div
          data-testid={`copilot-price-drift-${messageId}`}
          className="mt-2.5 rounded border border-[#F6465D]/50 bg-[#F6465D]/10 p-2 text-[11px] text-[#F6465D]"
        >
          <div className="flex items-center gap-1 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>시세 급변 감지 ({priceDrift.driftPercent.toFixed(2)}%)</span>
          </div>
          <p className="mt-0.5 text-[#EAECEF]/90 tabular-nums">
            기준가 {formatPrice(priceDrift.referenceMarkPrice, symbol)} → 현재가{' '}
            {formatPrice(priceDrift.currentMarkPrice, symbol)}
          </p>
        </div>
      )}

      {result && (
        <div
          data-testid={`copilot-action-result-${messageId}`}
          className={`mt-2.5 rounded border px-2.5 py-1.5 text-[11px] ${
            result.ok
              ? 'border-[#0ECB81]/40 bg-[#0ECB81]/10 text-[#0ECB81]'
              : 'border-[#F6465D]/40 bg-[#F6465D]/10 text-[#F6465D]'
          }`}
        >
          {result.summary}
        </div>
      )}

      {status === 'PENDING' && (
        <div className="mt-3 flex items-center gap-2">
          {priceDrift ? (
            <button
              type="button"
              disabled={isExecuting}
              data-testid={`copilot-force-execute-btn-${messageId}`}
              onClick={() => void onExecute(messageId, { forcePriceDrift: true })}
              className="flex-1 rounded bg-[#F0B90B] px-3 py-1.5 text-xs font-semibold text-[#0B0E11] transition hover:bg-[#F0B90B]/90 disabled:opacity-50"
            >
              {isExecuting ? '실행 중...' : '최신가로 재확인 실행'}
            </button>
          ) : (
            <button
              type="button"
              disabled={isExecuting}
              data-testid={`copilot-execute-btn-${messageId}`}
              onClick={() => void onExecute(messageId)}
              className="flex-1 rounded bg-[#0ECB81] px-3 py-1.5 text-xs font-semibold text-[#0B0E11] transition hover:bg-[#0ECB81]/90 disabled:opacity-50"
            >
              {isExecuting ? '실행 중...' : '실행'}
            </button>
          )}
          <button
            type="button"
            disabled={isExecuting}
            data-testid={`copilot-reject-btn-${messageId}`}
            onClick={() => void onReject(messageId)}
            className="rounded border border-[#2B3139] bg-[#1E2329] px-3 py-1.5 text-xs font-medium text-[#EAECEF] transition hover:border-[#F6465D]/60 hover:text-[#F6465D] disabled:opacity-50"
          >
            거절
          </button>
        </div>
      )}
    </div>
  );
}
