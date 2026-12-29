import { config } from '../../config.js';
import { LoginHelper } from '../../connect/login-helper.js';
import { type SavedReference, savedKey } from '../../variables/saved-references.js';

export interface ResolvedSavedValues {
  // By key. Ex: { 'secrets.user.GITHUB_TOKEN': '...' }
  values: Map<string, string>;
  // Keys of the values that are secrets
  secretKeys: Set<string>;
}

/**
 * Saved variables and secrets (Codify dashboard: Settings › Variables & Secrets), read with the CLI's login. The
 * database only returns the entries the user may use (personal entries, the entries of their organization, and the
 * secrets of documents they can edit).
 */
export const SavedValuesClient = {
  get isLoggedIn(): boolean {
    return Boolean(LoginHelper.get()?.isLoggedIn && LoginHelper.get()?.credentials?.accessToken);
  },

  /**
   * The values of the references. References that don't exist (or that the user can't use) are left out.
   * @param documentId the dashboard document being run. Needed for `secrets.file.*`.
   */
  async resolve(references: SavedReference[], documentId?: string): Promise<ResolvedSavedValues> {
    const rows = await request<Array<{ ref_kind: SavedReference['kind']; ref_name: string; ref_scope: SavedReference['scope']; ref_value: string }>>(
      'rpc/resolve_variables',
      {
        method: 'POST',
        body: JSON.stringify({
          // eslint-disable-next-line camelcase
          p_document_id: documentId ?? null,
          // eslint-disable-next-line camelcase
          p_refs: references.map(({ kind, name, scope }) => ({ kind, name, scope })),
        }),
      },
    );

    const values = new Map<string, string>();
    const secretKeys = new Set<string>();
    for (const row of rows ?? []) {
      const key = savedKey(row.ref_kind, row.ref_scope, row.ref_name);
      values.set(key, row.ref_value);
      if (row.ref_kind === 'secret') {
        secretKeys.add(key);
      }
    }

    return { values, secretKeys };
  },

  /** The keys of every entry the user can use (names only, never values). Used to suggest a fix for a typo. */
  async listKeys(): Promise<string[]> {
    const rows = await request<Array<{ kind: SavedReference['kind']; name: string; scope: SavedReference['scope'] }>>(
      'variables?select=kind,scope,name',
      { method: 'GET' },
    );

    return (rows ?? []).map((r) => savedKey(r.kind, r.scope, r.name));
  },

  /** The names taken in the user's personal entries, or in a document's. Names only, never values. */
  async listEntries(target: SecretTarget): Promise<SavedEntry[]> {
    const filter = target.scope === 'user' ? 'scope=eq.user' : `scope=eq.document&document_id=eq.${encodeURIComponent(target.documentId)}`;
    return await request<SavedEntry[]>(`variables?select=id,kind,name&${filter}`, { method: 'GET' }) ?? [];
  },

  /** Saves a secret, encrypted in the dashboard. `existingId` replaces the value of an entry. */
  async saveSecret(target: SecretTarget, secret: { existingId?: string; name: string; value: string }): Promise<void> {
    /* eslint-disable camelcase */
    const [path, body] = secret.existingId
      ? ['rpc/update_variable', { p_id: secret.existingId, p_value: secret.value }]
      : ['rpc/create_variable', {
        p_kind: 'secret',
        p_scope: target.scope,
        p_name: secret.name,
        p_value: secret.value,
        p_document_id: target.scope === 'document' ? target.documentId : null,
      }];
    /* eslint-enable camelcase */

    const response = await send(path as string, { method: 'POST', body: JSON.stringify(body) });
    if (!response.ok) {
      // Only the code: this message goes to the agent, and a database error can quote the values it was given
      const { code } = await response.json().catch(() => ({})) as { code?: string };
      throw new Error(SAVE_ERRORS[code ?? ''] ?? `Unable to save the secret ${secret.name} (${response.status})`);
    }
  },
};

/** Where a secret is saved: the user's own entries, or a dashboard document (shared with its editors) */
export type SecretTarget = { documentId: string; scope: 'document' } | { scope: 'user' };

export interface SavedEntry {
  id: string;
  kind: SavedReference['kind'];
  name: string;
}

const SAVE_ERRORS: Record<string, string> = {
  '22001': 'The value is too long to be saved as a secret (64 KB at most).',
  '23505': 'An entry with this name already exists. Pick another name.',
  '42501': 'You need edit access to the document to save secrets in it.',
  '54000': 'The limit of 500 saved variables and secrets is reached.',
};

async function request<T>(path: string, init: RequestInit): Promise<T> {
  const response = await send(path, init);
  if (!response.ok) {
    throw new Error(`Unable to load saved variables and secrets (${response.status}): ${await response.text()}`);
  }

  return (await response.json()) as T;
}

async function send(path: string, init: RequestInit): Promise<Response> {
  const token = LoginHelper.get()?.credentials?.accessToken;
  if (!token) {
    throw new Error('Not logged in');
  }

  return fetch(`${config.supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: config.supabasePublishableKey,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
  });
}
