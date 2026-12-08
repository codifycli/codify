import { afterEach, describe, expect, it, vi } from 'vitest';

import { DashboardApiClient } from '../../src/api/dashboard/index.js';

const row = { type: 'nvm', description: 'Node versions', category: 'languages', keywords: [], os: [], template_count: 7 };

function response(status: number, body?: unknown): Response {
  return new Response(body === undefined ? 'Internal Server Error' : JSON.stringify(body), { status });
}

describe('DashboardApiClient.listResources', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks for the template counts of the OS', async () => {
    const fetchMock = vi.fn(async () => response(200, { resources: [row] }));
    vi.stubGlobal('fetch', fetchMock);

    const resources = await DashboardApiClient.listResources({ os: 'Linux' });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain('os=Linux');
    expect(resources[0].templateCount).toBe(7);
  });

  it('falls back to the counts of every OS when the per-OS request fails', async () => {
    const fetchMock = vi.fn(async (url: string) => url.includes('os=') ? response(500) : response(200, { resources: [row] }));
    vi.stubGlobal('fetch', fetchMock);

    const resources = await DashboardApiClient.listResources({ os: 'Darwin' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String((fetchMock.mock.calls[1] as unknown[])[0])).not.toContain('os=');
    expect(resources).toEqual([expect.objectContaining({ type: 'nvm', templateCount: 7, description: 'Node versions' })]);
  });

  it('throws when the request without OS fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response(500)));

    await expect(DashboardApiClient.listResources()).rejects.toThrow('Unable to list resources: 500');
  });
});
