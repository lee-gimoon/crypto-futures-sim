import { Fragment, type ReactNode } from 'react';

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const INLINE_TOKEN_SOURCE =
  '(`[^`\\n]+`|\\*\\*[^*\\n]+?\\*\\*|\\[[^\\]\\n]+\\]\\([^)\\s]+\\)|(?<!\\*)\\*(?!\\s)[^*\\n]+?(?<!\\s)\\*(?!\\*))';

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;

  const regex = new RegExp(INLINE_TOKEN_SOURCE, 'g');
  let match: RegExpExecArray | null = regex.exec(text);

  while (match !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const token = match[0];
    const key = `${keyPrefix}-${tokenIdx++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key}
          className="rounded bg-[#0B0E11] px-1 py-0.5 font-mono text-[11px] text-[#F0B90B]"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const inner = token.slice(2, -2);
      nodes.push(
        <strong key={key} className="font-semibold text-[#EAECEF]">
          {renderInline(inner, `${key}-b`)}
        </strong>,
      );
    } else if (token.startsWith('[') && token.includes('](') && token.endsWith(')')) {
      const splitIdx = token.indexOf('](');
      const label = token.slice(1, splitIdx);
      const url = token.slice(splitIdx + 2, -1);
      if (isSafeHttpUrl(url)) {
        nodes.push(
          <a
            key={key}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[#F0B90B] underline decoration-[#F0B90B]/40 underline-offset-2 transition hover:decoration-[#F0B90B]"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(<Fragment key={key}>{label}</Fragment>);
      }
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key} className="italic text-[#EAECEF]/90">
          {token.slice(1, -1)}
        </em>,
      );
    } else {
      nodes.push(token);
    }

    lastIndex = match.index + token.length;
    match = regex.exec(text);
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'ordered'; start: number; items: string[] }
  | { kind: 'unordered'; items: string[] }
  | { kind: 'paragraph'; lines: string[] };

const HEADING_RE = /^(#{1,3})\s+(.+)$/;
const ORDERED_RE = /^(\d+)\.\s+(.+)$/;
const UNORDERED_RE = /^[-*•]\s+(.+)$/;

function parseBlocks(content: string): MarkdownBlock[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let idx = 0;

  while (idx < lines.length) {
    const rawLine = lines[idx] ?? '';
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      idx += 1;
      continue;
    }

    const headingMatch = HEADING_RE.exec(trimmed);
    if (headingMatch) {
      blocks.push({
        kind: 'heading',
        level: headingMatch[1]?.length ?? 3,
        text: headingMatch[2] ?? '',
      });
      idx += 1;
      continue;
    }

    const orderedMatch = ORDERED_RE.exec(trimmed);
    if (orderedMatch) {
      const start = Number(orderedMatch[1] ?? '1');
      const items: string[] = [];
      while (idx < lines.length) {
        const lineText = (lines[idx] ?? '').trim();
        const m = ORDERED_RE.exec(lineText);
        if (!m) break;
        items.push(m[2] ?? '');
        idx += 1;
      }
      blocks.push({ kind: 'ordered', start, items });
      continue;
    }

    const unorderedMatch = UNORDERED_RE.exec(trimmed);
    if (unorderedMatch) {
      const items: string[] = [];
      while (idx < lines.length) {
        const lineText = (lines[idx] ?? '').trim();
        const m = UNORDERED_RE.exec(lineText);
        if (!m) break;
        items.push(m[1] ?? '');
        idx += 1;
      }
      blocks.push({ kind: 'unordered', items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (idx < lines.length) {
      const lineText = (lines[idx] ?? '').trim();
      if (
        lineText.length === 0 ||
        HEADING_RE.test(lineText) ||
        ORDERED_RE.test(lineText) ||
        UNORDERED_RE.test(lineText)
      ) {
        break;
      }
      paragraphLines.push(lineText);
      idx += 1;
    }
    blocks.push({ kind: 'paragraph', lines: paragraphLines });
  }

  return blocks;
}

export interface CopilotMarkdownProps {
  content: string;
}

export function CopilotMarkdown({ content }: CopilotMarkdownProps) {
  const blocks = parseBlocks(content);

  return (
    <div
      data-testid="copilot-markdown"
      className="space-y-2 text-xs leading-relaxed text-[#EAECEF]/95 break-words"
    >
      {blocks.map((block, blockIdx) => {
        const blockKey = `blk-${blockIdx}`;
        if (block.kind === 'heading') {
          const sizeClass =
            block.level === 1
              ? 'text-sm font-bold text-[#EAECEF]'
              : block.level === 2
                ? 'text-[13px] font-bold text-[#EAECEF]'
                : 'text-xs font-bold text-[#F0B90B]';
          return (
            <h4 key={blockKey} className={sizeClass}>
              {renderInline(block.text, blockKey)}
            </h4>
          );
        }

        if (block.kind === 'ordered') {
          return (
            <ol
              key={blockKey}
              start={block.start}
              className="list-decimal space-y-1.5 pl-4 marker:text-[#848E9C]"
            >
              {block.items.map((item, itemIdx) => (
                <li key={`${blockKey}-ol-${itemIdx}`} className="pl-0.5">
                  {renderInline(item, `${blockKey}-ol-${itemIdx}`)}
                </li>
              ))}
            </ol>
          );
        }

        if (block.kind === 'unordered') {
          return (
            <ul
              key={blockKey}
              className="list-disc space-y-1 pl-4 marker:text-[#848E9C]"
            >
              {block.items.map((item, itemIdx) => (
                <li key={`${blockKey}-ul-${itemIdx}`} className="pl-0.5">
                  {renderInline(item, `${blockKey}-ul-${itemIdx}`)}
                </li>
              ))}
            </ul>
          );
        }

        return (
          <p key={blockKey} className="leading-relaxed">
            {block.lines.map((line, lineIdx) => (
              <Fragment key={`${blockKey}-p-${lineIdx}`}>
                {lineIdx > 0 && <br />}
                {renderInline(line, `${blockKey}-p-${lineIdx}`)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}
