import { afterEach, describe, expect, it, vi } from 'vitest';

import { SavedValuesClient } from '../../src/api/saved-values/index.js';
import { LoginHelper } from '../../src/connect/login-helper.js';

describe('SavedValuesClient.saveSecret', () => {
  afterEach(() => vi.restoreAllMocks());

  function respond(status: number, body: unknown) {
    vi.spyOn(LoginHelper, 'get').mockReturnValue({ isLoggedIn: true, credentials: { accessToken: 'token' } } as never);
    return vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(body), { status }));
  }

  it('creates an entry, or updates the existing one', async () => {
    const fetch = respond(200, 'id');
    await SavedValuesClient.saveSecret({ scope: 'user' }, { name: 'APP_ENV', value: 'A=1' });
    expect(String(fetch.mock.calls[0][0])).toMatch(/rpc\/create_variable$/);
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toEqual({ p_kind: 'secret', p_scope: 'user', p_name: 'APP_ENV', p_value: 'A=1', p_document_id: null });

    await SavedValuesClient.saveSecret({ scope: 'user' }, { existingId: 'x', name: 'APP_ENV', value: 'A=1' });
    expect(JSON.parse(fetch.mock.calls[1][1]!.body as string)).toEqual({ p_id: 'x', p_value: 'A=1' });
  });

  it('never repeats what the database said: it can quote the value', async () => {
    respond(400, { code: '54000', message: 'value A=hunter2' });
    await expect(SavedValuesClient.saveSecret({ scope: 'user' }, { name: 'APP_ENV', value: 'A=hunter2' })).rejects.toThrow('The limit of 500');
    respond(500, { code: 'XX000', message: 'value A=hunter2' });
    await expect(SavedValuesClient.saveSecret({ scope: 'user' }, { name: 'APP_ENV', value: 'A=hunter2' })).rejects.toThrow(/^Unable to save the secret APP_ENV \(500\)$/);
  });
});
