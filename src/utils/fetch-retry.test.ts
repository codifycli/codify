import { afterEach, describe, expect, it, vi } from 'vitest';

import { describeFetchError, fetchWithRetry } from './fetch-retry.js';

const networkError = () => new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.codifycli.com'), { code: 'ENOTFOUND', hostname: 'api.codifycli.com' }) });

describe('fetchWithRetry', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tries again after a network error or a server error', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchWithRetry('https://example.com', {}, { delaysMs: [0, 0] });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns other answers at once', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('missing', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    expect((await fetchWithRetry('https://example.com', {}, { delaysMs: [0, 0] })).status).toBe(404);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after the last try, with the reason', async () => {
    const fetchMock = vi.fn().mockRejectedValue(networkError());
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchWithRetry('https://example.com', {}, { delaysMs: [0, 0] }))
      .rejects.toThrow('fetch failed (ENOTFOUND api.codifycli.com)');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns the last server error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('down', { status: 502 })));
    expect((await fetchWithRetry('https://example.com', {}, { delaysMs: [0] })).status).toBe(502);
  });
});

describe('describeFetchError', () => {
  it('keeps messages without a cause', () => {
    expect(describeFetchError(new Error('fetch failed'))).toBe('fetch failed');
  });

  it('uses the cause message when there is no code', () => {
    expect(describeFetchError(new TypeError('fetch failed', { cause: new Error('other side closed') })))
      .toBe('fetch failed (other side closed)');
  });
});
