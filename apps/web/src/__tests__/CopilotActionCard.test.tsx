// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CopilotActionProposalDto,
  CopilotMessageDto,
  CopilotPreferenceDto,
} from '@crypto-futures-sim/shared';
import { CopilotActionCard } from '../components/copilot/CopilotActionCard';
import { CopilotMessageItem } from '../components/copilot/CopilotMessageItem';
import { CopilotSettingsPanel } from '../components/copilot/CopilotSettingsPanel';

const ORDER_PROPOSAL: CopilotActionProposalDto = {
  actionType: 'PLACE_ORDER',
  symbol: 'BTCUSDT',
  summary: 'BTCUSDT 롱 시장가 진입 제안',
  reason: '15m 정배열 추세와 긍정 시황',
  referenceMarkPrice: 95_000,
  orderParams: {
    side: 'BUY',
    type: 'MARKET',
    marginMode: 'ISOLATED',
    leverage: 10,
    quantity: 0.105,
    takeProfitPrice: 100_700,
    stopLossPrice: 92_150,
  },
  estimatedMargin: 1_002.49,
  estimatedLiquidationPrice: 85_843.4,
  guardrailWarnings: ['요청 레버리지 한도 경고 테스트'],
  requiresConfirmation: true,
};

const PREFERENCE: CopilotPreferenceDto = {
  autoExecute: false,
  defaultMarginPercent: 10,
  maxMarginPercent: 25,
  maxLeverage: 20,
  defaultMarginMode: 'ISOLATED',
  requireStopLoss: true,
  defaultStopLossPercent: 3,
  defaultTakeProfitPercent: 6,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('Copilot UI components', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders CopilotActionCard details, warnings, and invokes execute/reject actions', async () => {
    const user = userEvent.setup();
    const onExecute = vi.fn().mockResolvedValue(true);
    const onReject = vi.fn().mockResolvedValue(undefined);

    render(
      <CopilotActionCard
        messageId="m1"
        proposal={ORDER_PROPOSAL}
        status="PENDING"
        result={null}
        isExecuting={false}
        onExecute={onExecute}
        onReject={onReject}
      />,
    );

    expect(screen.getByTestId('copilot-action-card-m1')).toBeInTheDocument();
    expect(screen.getByText('롱 매수 (Long)')).toBeInTheDocument();
    expect(screen.getByText('격리 10x')).toBeInTheDocument();
    expect(screen.getByTestId('copilot-guardrail-warnings-m1')).toHaveTextContent(
      '요청 레버리지 한도 경고 테스트',
    );

    await user.click(screen.getByTestId('copilot-execute-btn-m1'));
    expect(onExecute).toHaveBeenCalledWith('m1');

    await user.click(screen.getByTestId('copilot-reject-btn-m1'));
    expect(onReject).toHaveBeenCalledWith('m1');
  });

  it('renders PRICE_DRIFT alert and force-execute button, plus EXPIRED and EXECUTED badges', async () => {
    const user = userEvent.setup();
    const onExecute = vi.fn().mockResolvedValue(true);
    const onReject = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <CopilotActionCard
        messageId="m2"
        proposal={ORDER_PROPOSAL}
        status="PENDING"
        result={null}
        priceDrift={{
          referenceMarkPrice: 95_000,
          currentMarkPrice: 96_900,
          driftPercent: 2,
        }}
        isExecuting={false}
        onExecute={onExecute}
        onReject={onReject}
      />,
    );

    expect(screen.getByTestId('copilot-price-drift-m2')).toHaveTextContent('2.00%');
    await user.click(screen.getByTestId('copilot-force-execute-btn-m2'));
    expect(onExecute).toHaveBeenCalledWith('m2', { forcePriceDrift: true });

    rerender(
      <CopilotActionCard
        messageId="m2"
        proposal={ORDER_PROPOSAL}
        status="EXECUTED"
        result={{ ok: true, summary: 'BTCUSDT 체결 완료' }}
        isExecuting={false}
        onExecute={onExecute}
        onReject={onReject}
      />,
    );
    expect(screen.getByTestId('copilot-action-status-m2')).toHaveTextContent('실행 완료');
    expect(screen.getByTestId('copilot-action-result-m2')).toHaveTextContent('체결 완료');

    rerender(
      <CopilotActionCard
        messageId="m2"
        proposal={ORDER_PROPOSAL}
        status="EXPIRED"
        result={null}
        isExecuting={false}
        onExecute={onExecute}
        onReject={onReject}
      />,
    );
    expect(screen.getByTestId('copilot-action-status-m2')).toHaveTextContent('만료됨');
    expect(screen.queryByTestId('copilot-execute-btn-m2')).not.toBeInTheDocument();
  });

  it('renders CopilotMessageItem sources, simulated feed badge, choices, and triggers selection', async () => {
    const user = userEvent.setup();
    const onSelectChoice = vi.fn();
    const msg: CopilotMessageDto = {
      id: 'm3',
      sessionId: 's1',
      role: 'ASSISTANT',
      content: '시황 분석 브리핑입니다.',
      symbol: 'BTCUSDT',
      confidence: 'LOW',
      feedSource: 'SIMULATED_FALLBACK',
      referenceMarkPrice: 95_000,
      sources: [
        { title: 'Binance Futures', url: 'https://www.binance.com/en/futures/BTCUSDT' },
      ],
      choices: [
        {
          id: 'c1',
          label: '관망 유지',
          kind: 'LOW_CONFIDENCE_HOLD',
          symbol: 'BTCUSDT',
          prompt: '관망 유지',
        },
      ],
      actionProposal: ORDER_PROPOSAL,
      actionStatus: 'PENDING',
      actionResult: null,
      createdAt: '2026-01-01T00:00:00.000Z',
    };

    render(
      <CopilotMessageItem
        message={msg}
        isStreaming={false}
        executingMessageId={null}
        onSelectChoice={onSelectChoice}
        onExecuteAction={vi.fn().mockResolvedValue(true)}
        onRejectAction={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByTestId('copilot-simulated-feed-badge')).toBeInTheDocument();
    expect(screen.getByTestId('copilot-confidence-m3')).toHaveTextContent('확신 낮음');
    expect(screen.getByTestId('copilot-source-link')).toHaveAttribute(
      'href',
      'https://www.binance.com/en/futures/BTCUSDT',
    );

    await user.click(screen.getByTestId('copilot-choice-LOW_CONFIDENCE_HOLD-BTCUSDT'));
    expect(onSelectChoice).toHaveBeenCalledWith(msg.choices[0]);
  });

  it('validates and saves risk presets in CopilotSettingsPanel', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <CopilotSettingsPanel
        preference={PREFERENCE}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    const defInput = screen.getByTestId('copilot-pref-default-margin');
    await user.clear(defInput);
    await user.type(defInput, '30');
    await user.click(screen.getByTestId('copilot-pref-save-btn'));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('초과할 수 없습니다');

    await user.clear(defInput);
    await user.type(defInput, '15');
    await user.click(screen.getByTestId('copilot-pref-save-btn'));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultMarginPercent: 15,
        maxMarginPercent: 25,
        maxLeverage: 20,
      }),
    );
  });
});
