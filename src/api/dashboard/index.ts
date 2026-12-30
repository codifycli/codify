import { config } from '../../config.js';
import { LoginHelper } from '../../connect/login-helper.js';
import { RegistryResourceSummary, RemoteDocument, RegistryTemplate, DocumentSummary, DocumentText, TemplateList, TemplateSort } from './types.js';
import { UnauthorizedError } from '../../common/errors.js';
import { parseTemplateRef } from '../../templates/template-ref.js';
import { fetchWithRetry } from '../../utils/fetch-retry.js';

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
    // Templates are often fetched several at a time (nested templates): a dropped connection shouldn't stop the run
    const res = await fetchWithRetry(
      `${config.apiUrl}/v1/templates/${encodeURIComponent(ref.source)}${query}`,
      { method: 'GET', headers: { 'Content-Type': 'application/json' } },
    );

    if (res.status === 404) {
      return null;
    }

    if (!res.ok) {
      const message = await res.text();
      throw new Error(`Unable to fetch template "${nameOrId}": ${res.status} ${message}`.trim());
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
   * The resources of the registry (default plugin): description, category, keywords and the number of templates that
   * use each one. With `os`, only the templates for that OS are counted (all of them if the API fails to count per OS).
   * Does not require login.
   */
  async listResources(options: { os?: 'Darwin' | 'Linux'; signal?: AbortSignal } = {}): Promise<RegistryResourceSummary[]> {
    const params = new URLSearchParams();
    if (config.isBeta) params.set('prerelease', 'true');
    // The template counts (popularity) of that OS only: homebrew is used by most macOS templates, few Linux ones
    if (options.os) params.set('os', options.os);

    const query = params.size > 0 ? `?${params}` : '';
    const res = await fetch(`${config.apiUrl}/v1/resources${query}`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      signal: options.signal,
    });

    if (!res.ok) {
      // An API without the per-OS counts: the counts of every OS still rank better than none (alphabetical)
      if (options.os && res.status >= 500) {
        return DashboardApiClient.listResources({ signal: options.signal });
      }

      throw new Error(`Unable to list resources: ${res.status}`);
    }

    const json = await res.json() as { resources?: Array<Record<string, unknown>> };
    return (json.resources ?? []).map((row) => ({
      type: String(row.type),
      description: typeof row.description === 'string' ? row.description : null,
      category: typeof row.category === 'string' ? row.category : null,
      keywords: Array.isArray(row.keywords) ? row.keywords.filter((k): k is string => typeof k === 'string') : [],
      os: Array.isArray(row.os) ? row.os.filter((o): o is string => typeof o === 'string') : [],
      templateCount: Number(row.template_count ?? 0) || 0,
    }));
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

  /** The dashboard documents the user can open, most recently edited first (the browser's setups). Needs a login. */
  async listDocuments(options: { signal?: AbortSignal } = {}): Promise<DocumentSummary[]> {
    const login = LoginHelper.get()?.credentials;
    if (!login) {
      throw new Error('Not logged in');
    }

    const res = await fetch(`${config.apiUrl}/v1/documents?limit=100`, {
      headers: { 'authorization': `Bearer ${login.accessToken}` },
      signal: options.signal,
    });

    if (res.status === 401) {
      throw new UnauthorizedError({ requestName: 'listDocuments' });
    }

    if (!res.ok) {
      throw new Error(`Couldn't load your setups (${res.status})`);
    }

    const json = await res.json() as { documents: DocumentSummary[] };
    return json.documents;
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
  },

  /** A document's text exactly as stored (comments and formatting kept). */
  async getDocumentText(id: string): Promise<DocumentText> {
    return documentRequest<DocumentText>(`/${encodeURIComponent(id)}/text`, { method: 'GET' });
  },

  /** Creates a document with exactly this text. Fails when the user's plan has no room for another one. */
  async createDocument(name: string, text: string): Promise<{ id: string }> {
    return documentRequest<{ id: string }>('', {
      method: 'POST',
      body: JSON.stringify({ name, initialContents: text, preserveText: true, enforceLimit: true }),
    });
  },

  /** Replaces a document's text (connected editors see the change) and/or renames it. */
  async updateDocument(id: string, changes: { name?: string; text?: string }): Promise<void> {
    await documentRequest(`/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name: changes.name, contents: changes.text, preserveText: true }),
    });
  },

  /** Moves a document to the trash of the dashboard, where it can be restored for 30 days. */
  async trashDocument(id: string): Promise<void> {
    await documentRequest(`/${encodeURIComponent(id)}/trash`, { method: 'POST' });
  },
}

async function documentRequest<T>(path: string, init: RequestInit): Promise<T> {
  const login = LoginHelper.get()?.credentials;
  if (!login) {
    throw new Error('Not logged in');
  }

  const res = await fetch(`${config.apiUrl}/v1/documents${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', 'authorization': `Bearer ${login.accessToken}` },
  });

  if (res.status === 401) {
    throw new Error('Your Codify login has expired. Run `codify login` and try again.');
  }

  if (!res.ok) {
    const message = (await res.text()).slice(0, 300);
    throw new Error(message || `The Codify dashboard answered with an error (${res.status})`);
  }

  return await res.json() as T;
}
