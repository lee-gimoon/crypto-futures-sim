// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CopilotMarkdown } from '../components/copilot/CopilotMarkdown';

describe('CopilotMarkdown', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders ordered lists, bold text, inline code, and nested bold code without raw markers', () => {
    const sample = [
      '2. **[실시간 시세·기술적 흐름]** 현재 마크가는 **$47,991.9**이며 호가창은 매도 우위(`ASK_HEAVY`, -0.9594)입니다.',
      '3. **`autoExecute: false`** 상태이므로 직접 확정해 주세요.',
    ].join('\n');

    const { container } = render(<CopilotMarkdown content={sample} />);

    const ol = container.querySelector('ol');
    expect(ol).not.toBeNull();
    expect(ol).toHaveAttribute('start', '2');
    expect(container.querySelectorAll('ol > li')).toHaveLength(2);

    const strongTexts = Array.from(container.querySelectorAll('strong')).map(
      (el) => el.textContent,
    );
    expect(strongTexts).toContain('[실시간 시세·기술적 흐름]');
    expect(strongTexts).toContain('$47,991.9');
    expect(strongTexts).toContain('autoExecute: false');

    const codeTexts = Array.from(container.querySelectorAll('code')).map(
      (el) => el.textContent,
    );
    expect(codeTexts).toContain('ASK_HEAVY');
    expect(codeTexts).toContain('autoExecute: false');

    expect(screen.getByTestId('copilot-markdown').textContent).not.toContain('**');
    expect(screen.getByTestId('copilot-markdown').textContent).not.toContain('`');
  });

  it('renders headings, bullet lists, italics, safe https links, and blocks unsafe javascript links', () => {
    const sample = [
      '### 핵심 요약',
      '- *단기 변동성* 확대 주의',
      '- 참고: [바이낸스](https://www.binance.com/en/futures/BTCUSDT)',
      '- 차단 테스트: [위험 링크](javascript:alert(1))',
    ].join('\n');

    const { container } = render(<CopilotMarkdown content={sample} />);

    expect(container.querySelector('h4')).toHaveTextContent('핵심 요약');
    expect(container.querySelectorAll('ul > li')).toHaveLength(3);
    expect(container.querySelector('em')).toHaveTextContent('단기 변동성');

    const safeLink = screen.getByRole('link', { name: '바이낸스' });
    expect(safeLink).toHaveAttribute(
      'href',
      'https://www.binance.com/en/futures/BTCUSDT',
    );
    expect(safeLink).toHaveAttribute('target', '_blank');
    expect(safeLink).toHaveAttribute('rel', 'noopener noreferrer');

    expect(screen.queryByRole('link', { name: '위험 링크' })).toBeNull();
    expect(screen.getByText(/위험 링크/)).toBeInTheDocument();
  });
});
