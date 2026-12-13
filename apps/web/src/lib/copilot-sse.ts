import type {
  ApiErrorResponse,
  CopilotStreamEvent,
  SendCopilotMessageRequest,
} from '@crypto-futures-sim/shared';
import { ApiError } from './api-client';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isApiErrorResponse(value: unknown): value is ApiErrorResponse {
  if (!isRecord(value) || !('error' in value)) return false;
  const err = value.error;
  if (!isRecord(err)) return false;
  return typeof err.code === 'string' && typeof err.message === 'string';
}

export interface ParsedSseBuffer {
  events: CopilotStreamEvent[];
  remainder: string;
}

export function parseSseBuffer(buffer: string): ParsedSseBuffer {
  const normalized = buffer.replace(/\r\n/g, '\n');
  const blocks = normalized.split('\n\n');
  const remainder = blocks.pop() ?? '';
  const events: CopilotStreamEvent[] = [];

  for (const block of blocks) {
    const dataLines = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim());
    if (dataLines.length === 0) continue;
    const payload = dataLines.join('\n');
    if (payload.length === 0) continue;
    try {
      const parsed = JSON.parse(payload) as CopilotStreamEvent;
      if (isRecord(parsed) && typeof parsed.type === 'string') {
        events.push(parsed);
      }
    } catch {
      // Ignore malformed SSE frame
    }
  }

  return { events, remainder };
}

export interface StreamCopilotMessageParams {
  sessionId: string;
  body: SendCopilotMessageRequest;
  onEvent: (event: CopilotStreamEvent) => void;
  signal?: AbortSignal;
}

export async function streamCopilotMessage(
  params: StreamCopilotMessageParams,
): Promise<void> {
  const { sessionId, body, onEvent, signal } = params;
  const url = `/api/copilot/sessions/${encodeURIComponent(sessionId)}/messages/stream`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) {
      return;
    }
    if (err instanceof Error && err.name === 'AbortError') {
      return;
    }
    throw new ApiError(0, 'NETWORK_ERROR', '코파일럿 스트림 연결에 실패했습니다.');
  }

  if (!res.ok) {
    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    if (isApiErrorResponse(parsed)) {
      throw new ApiError(
        res.status,
        parsed.error.code,
        parsed.error.message,
        parsed.error.details,
      );
    }
    throw new ApiError(
      res.status,
      'INTERNAL_ERROR',
      res.statusText || '코파일럿 요청 처리 중 오류가 발생했습니다.',
    );
  }

  if (!res.body) {
    const text = await res.text();
    const { events } = parseSseBuffer(`${text}\n\n`);
    for (const ev of events) {
      onEvent(ev);
    }
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseBuffer(buffer);
      buffer = parsed.remainder;
      for (const ev of parsed.events) {
        onEvent(ev);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const trailing = parseSseBuffer(`${buffer}\n\n`);
      for (const ev of trailing.events) {
        onEvent(ev);
      }
    }
  } catch (err) {
    if (signal?.aborted) {
      return;
    }
    if (err instanceof Error && err.name === 'AbortError') {
      return;
    }
    throw err;
  } finally {
    reader.releaseLock();
  }
}
