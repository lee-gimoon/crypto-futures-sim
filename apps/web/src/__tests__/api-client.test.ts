import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiClient } from '../lib/api-client';

function reply(status: number, body: string, statusText = ''): Response {
  return new Response(body, { status, statusText });
}

function stubFetch(result: Response | Error) {
  const mock = vi.fn((_url: string, _init?: RequestInit) =>
    result instanceof Error ? Promise.reject(result) : Promise.resolve(result),
  );
  vi.stubGlobal('fetch', mock);
  return mock;
}

async function failureOf(promise: Promise<unknown>): Promise<ApiError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof ApiError)) throw new Error('Expected an ApiError');
  return err;
}

describe('apiClient request handling', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends cookies, JSON bodies, and only the query values that are set', async () => {
    let fetchMock = stubFetch(reply(200, '{"orders":[]}'));
    await expect(apiClient.listOrders({ status: 'OPEN', limit: 50 })).resolves.toEqual({
      orders: [],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/orders?status=OPEN&limit=50',
      expect.objectContaining({ method: 'GET', credentials: 'include', headers: {} }),
    );

    fetchMock = stubFetch(reply(200, '{}'));
    await apiClient.cancelAllOrders();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/orders');

    fetchMock = stubFetch(reply(200, '{}'));
    await apiClient.login({ email: 'a@b.co', password: 'password123' });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email":"a@b.co","password":"password123"}',
    });
  });

  it('separates "no answer from the server" from "not logged in"', async () => {
    stubFetch(new TypeError('Failed to fetch'));
    expect(await failureOf(apiClient.getMe())).toMatchObject({
      status: 0,
      code: 'NETWORK_ERROR',
    });

    stubFetch(reply(401, '{"error":{"code":"UNAUTHORIZED","message":"인증이 필요합니다."}}'));
    expect(await failureOf(apiClient.getMe())).toMatchObject({
      status: 401,
      code: 'UNAUTHORIZED',
      message: '인증이 필요합니다.',
    });
  });

  it('turns proxy error pages and unknown bodies into a readable error', async () => {
    stubFetch(reply(502, '<html>Bad Gateway</html>', 'Bad Gateway'));
    expect(await failureOf(apiClient.getMe())).toMatchObject({
      status: 502,
      code: 'INTERNAL_ERROR',
      message: 'Bad Gateway',
    });

    for (const body of ['null', '{"error":null}', '{"error":{"code":1}}']) {
      stubFetch(reply(500, body));
      expect((await failureOf(apiClient.getMe())).message).toBe(
        '요청 처리 중 오류가 발생했습니다.',
      );
    }
  });
});
