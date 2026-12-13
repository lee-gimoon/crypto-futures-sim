import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CopilotStreamEvent } from '@crypto-futures-sim/shared';
import { ApiError } from '../lib/api-client';
import { parseSseBuffer, streamCopilotMessage } from '../lib/copilot-sse';

function makeStreamResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('copilot-sse', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses fragmented SSE blocks, CRLF delimiters, and skips malformed frames', () => {
    const raw =
      'data: {"type":"stage","stage":"MARKET_DATA","label":"수집 중"}\r\n\r\n' +
      'data: {broken json}\n\n' +
      'data: {"type":"done"}\n\n' +
      'data: {"type":"stage"';

    const parsed = parseSseBuffer(raw);
    expect(parsed.events).toEqual([
      { type: 'stage', stage: 'MARKET_DATA', label: '수집 중' },
      { type: 'done' },
    ]);
    expect(parsed.remainder).toBe('data: {"type":"stage"');
  });

  it('streams multi-chunk SSE responses and delivers events in order', async () => {
    const stageEv: CopilotStreamEvent = {
      type: 'stage',
      stage: 'WEB_SEARCH',
      label: '시황 검색 중...',
    };
    const doneEv: CopilotStreamEvent = { type: 'done' };

    const full = `data: ${JSON.stringify(stageEv)}\n\ndata: ${JSON.stringify(doneEv)}\n\n`;
    const midpoint = Math.floor(full.length / 2);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      makeStreamResponse([full.slice(0, midpoint), full.slice(midpoint)]),
    );

    const received: CopilotStreamEvent[] = [];
    await streamCopilotMessage({
      sessionId: 'sess-1',
      body: { content: 'BTC 분석' },
      onEvent: (ev) => received.push(ev),
    });

    expect(received).toEqual([stageEv, doneEv]);
  });

  it('throws typed ApiError on non-200 JSON responses and network failures', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: 'RATE_LIMITED', message: '분당 한도 초과' },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(
      streamCopilotMessage({
        sessionId: 'sess-1',
        body: { content: 'test' },
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({
      status: 429,
      code: 'RATE_LIMITED',
      message: '분당 한도 초과',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response('upstream error', { status: 503, statusText: 'Service Unavailable' }),
    );
    await expect(
      streamCopilotMessage({
        sessionId: 'sess-1',
        body: { content: 'test' },
        onEvent: () => undefined,
      }),
    ).rejects.toBeInstanceOf(ApiError);

    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    await expect(
      streamCopilotMessage({
        sessionId: 'sess-1',
        body: { content: 'test' },
        onEvent: () => undefined,
      }),
    ).rejects.toMatchObject({ code: 'NETWORK_ERROR' });
  });

  it('returns cleanly when aborted via AbortSignal', async () => {
    const controller = new AbortController();
    controller.abort();
    const abortErr = new Error('aborted');
    abortErr.name = 'AbortError';
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(abortErr);

    await expect(
      streamCopilotMessage({
        sessionId: 'sess-1',
        body: { content: 'test' },
        signal: controller.signal,
        onEvent: () => undefined,
      }),
    ).resolves.toBeUndefined();
  });
});
