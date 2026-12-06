import { config } from '../../config.js';
import { LoginHelper } from '../../connect/login-helper.js';
import { RemoteDocument, RegistryTemplate, TemplateList, TemplateSort } from './types.js';
import { UnauthorizedError } from '../../common/errors.js';
import { parseTemplateRef } from '../../templates/template-ref.js';

export const DashboardApiClient = {
  async getDocument(id: string): Promise<RemoteDocument> {
    const login = LoginHelper.get()?.credentials;
    if (!login) {
      throw new Error('Not logged in');
    }

    // The api worker owns the Yjs decode and returns { id, contents }.
    const res = await fetch(
      `${config.apiUrl}/v1/documents/${id}/contents`,
      {
        method: 'GET',
        headers: { 'Content-Type': 'application/json', 'authorization': `Bearer ${login.accessToken}` }
      },
    );

    if (!res.ok) {
      const message = await res.text();
      throw new Error(message);
    }

    const json = await res.json();
    return json as RemoteDocument;
  },

  /**
   * Fetch a public template by exact name or id. Does not require login.
   * Returns null if no template matches.
   */
  /**
   * A registry template by id, `name` (means `@codify/name`) or `@profile/name`. A version can be pinned with
   * `version` or a trailing `@X.Y.Z` (`@codify/nvm@1.2.0`). Returns null if the template or version doesn't exist.
   */
  async getTemplate(nameOrId: string, version?: string): Promise<null | RegistryTemplate> {
    const ref = version ? { source: nameOrId, version } : parseTemplateRef(nameOrId);
    const query = ref.version ? `?version=${encodeURIComponent(ref.version)}` : '';
    const res = await fetch(
      `${config.apiUrl}/v1/templates/${encodeURIComponent(ref.source)}${query}`,
      { method: 'GET', headers: { 'Content-Type': 'application/json' } },
    );

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      const message = await res.text();
      throw new Error(`Unable to fetch template "${nameOrId}": ${message}`);
    }

    return await res.json() as RegistryTemplate;
  },

  /**
   * The marketplace's templates, with its search and ranking. Does not require login. Without `query` the templates
   * are sorted by use (most_used), with one by relevance. `os` keeps the templates that support it.
   */
  async listTemplates(options: {
    limit?: number;
    os?: 'Darwin' | 'Linux';
    query?: string;
    signal?: AbortSignal;
    sort?: TemplateSort;
  } = {}): Promise<TemplateList> {
    const params = new URLSearchParams();
    if (options.query) params.set('q', options.query);
    if (options.sort) params.set('sort', options.sort);
    if (options.os) params.set('os', options.os);
    if (options.limit) params.set('limit', String(options.limit));

    const query = params.size > 0 ? `?${params}` : '';
    const res = await fetch(`${config.apiUrl}/v1/templates${query}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: options.signal,
    });

    if (!res.ok) {
      const message = await res.text();
      throw new Error(`Unable to list templates: ${message}`);
    }

    return await res.json() as TemplateList;
  },

  /**
   * Values to suggest for a top level parameter of a resource (ex: homebrew formulae matching "rip"), best matches
   * first. Collected daily from the tools' own sources (Homebrew, npm, Node releases...). Does not require login.
   */
  async searchCompletions(options: {
    limit?: number;
    parameter: string;
    query: string;
    resourceType: string;
    signal?: AbortSignal;
  }): Promise<string[]> {
    const params = new URLSearchParams({ parameter: options.parameter, q: options.query });
    if (options.limit) params.set('limit', String(options.limit));
    if (config.isBeta) params.set('prerelease', 'true');

    const res = await fetch(`${config.apiUrl}/v1/resources/${encodeURIComponent(options.resourceType)}/completions?${params}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: options.signal,
    });

    if (!res.ok) {
      throw new Error(`Unable to fetch suggestions: ${res.status}`);
    }

    const json = await res.json() as { values?: unknown };
    return Array.isArray(json.values) ? json.values.filter((v): v is string => typeof v === 'string') : [];
  },

  async getDefaultDocumentId(): Promise<null | string> {
    const login = LoginHelper.get()?.credentials;
    if (!login) {
      throw new Error('Not logged in');
    }

    const res = await fetch(
      `${config.dashboardUrl}/api/v1/documents/default/id`,
      {
        method: 'GET',
        headers: { 'Content-Type': 'application/json', 'authorization': `Bearer ${login.accessToken}` }
      },
    );

    if (!res.ok) {
      console.log('Request not okay', res.status)
      const message = await res.text();
      if (res.status === 401) {
        console.log('Unauthorized');
        throw new UnauthorizedError({ requestName: 'getDefaultDocumentId' });
      }

      throw new Error(message);
    }

    const json = await res.json();
    return json.defaultDocumentId;
  },

  async login(email: string, password: string): Promise<string> {
    const res = await fetch(
      `${config.dashboardUrl}/api/v1/auth/cli`,
      {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          email,
          password,
        })
      },
    );

    if (!res.ok) {
      const message = await res.text();
      throw new Error(message);
    }

    const json = await res.json();
    return json.accessToken;
  },

  async saveDocumentUpdate(id: string, contents: string): Promise<void> {
    const login = LoginHelper.get()?.credentials;
    if (!login) {
      throw new Error('Not logged in');
    }
  }
}
