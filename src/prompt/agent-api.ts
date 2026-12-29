import type { UIMessage } from 'ai';

import { config } from '../config.js';
import type { AgentAuth } from './auth.js';

export interface AgentThread {
  id: string;
  title: string;
  updatedAt: Date;
}

/** What the user has left of one free allowance (GET /usage). `limit` and `remaining` are null when unlimited. */
export interface UsageAllowance {
  used: number;
  limit: null | number;
  remaining: null | number;
  period: 'lifetime' | 'month' | 'week' | null;
}

export interface AgentUsage {
  plan: string;
  prompts: UsageAllowance;
  diagnoses: UsageAllowance;
}

/** Gets new credentials after the server refused the current ones. Undefined when the user doesn't log in again. */
export type RenewAuth = (current: AgentAuth) => Promise<AgentAuth | undefined>;

export class AgentApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/**
 * Thin client for the Mastra memory REST API used by `codify prompt`. CLI threads are tagged with
 * `metadata.namespace = 'cli'` so they stay separate from the dashboard's chat lists.
 */
export class AgentApi {
  /** The renewal in progress: requests that fail together ask once */
  private renewal?: Promise<boolean>;

  constructor(public auth: AgentAuth, private renewAuth?: RenewAuth, private baseUrl = config.agentUrl) {}

  chatUrl(): string {
    return `${this.baseUrl}/chat/${config.cliAgentId}`;
  }

  /**
   * `fetch` with the user's credentials. When the server refuses them (401: the login expired or was ended on the
   * dashboard), they are renewed and the request is sent once more. `init` is called for each try, so a body that
   * names the user has the right one (so is `url` when it is a function).
   */
  async fetch(url: (() => string) | string, init: () => Promise<RequestInit> | RequestInit): Promise<Response> {
    const { token } = this.auth;
    const res = await this.send(url, await init());
    if (res.status !== 401 || !this.renewAuth) return res;

    // Another request may have renewed them in the meantime
    if (this.auth.token === token) {
      this.renewal ??= this.renew().finally(() => { this.renewal = undefined; });
      if (!(await this.renewal)) {
        throw new AgentApiError(401, 'Your Codify login has expired. Send your message again to log in, or run `codify login`.');
      }
    }

    return this.send(url, await init());
  }

  private async renew(): Promise<boolean> {
    const auth = await this.renewAuth!(this.auth);
    if (!auth) return false;
    this.auth = auth;
    return true;
  }

  private send(url: (() => string) | string, init: RequestInit): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${this.auth.token}`);
    return fetch(typeof url === 'string' ? url : url(), { ...init, headers });
  }

  async createThread(title: string): Promise<AgentThread> {
    const thread = await this.request<RawThread>(
      `/api/memory/threads?agentId=${config.cliAgentId}`,
      () => ({
        method: 'POST',
        body: JSON.stringify({
          resourceId: this.auth.userId,
          title,
          metadata: { namespace: config.cliThreadNamespace },
        }),
      }),
    );
    return toThread(thread);
  }

  async listThreads(limit = 20): Promise<AgentThread[]> {
    const path = () => `/api/memory/threads?${new URLSearchParams({
      agentId: config.cliAgentId,
      resourceId: this.auth.userId,
      metadata: JSON.stringify({ namespace: config.cliThreadNamespace }),
      perPage: String(limit),
      page: '0',
      orderBy: JSON.stringify({ field: 'updatedAt', direction: 'DESC' }),
    })}`;
    const result = await this.request<{ threads?: RawThread[] } | RawThread[]>(path);
    const threads = Array.isArray(result) ? result : result.threads ?? [];
    return threads.map(toThread);
  }

  async getMessages(threadId: string): Promise<UIMessage[]> {
    const params = new URLSearchParams({ agentId: config.cliAgentId, perPage: 'false' });
    const result = await this.request<{ messages?: RawMessage[] } | RawMessage[]>(
      `/api/memory/threads/${encodeURIComponent(threadId)}/messages?${params}`,
    );
    const messages = Array.isArray(result) ? result : result.messages ?? [];
    return toUIMessages(messages);
  }

  /** The user's AI allowances. Throws on errors and after `timeoutMs`: callers treat that as unknown. */
  async getUsage(timeoutMs = 3000): Promise<AgentUsage> {
    return this.request<AgentUsage>('/usage', () => ({ signal: AbortSignal.timeout(timeoutMs) }));
  }

  private async request<T>(pathAndQuery: (() => string) | string, init: () => RequestInit = () => ({})): Promise<T> {
    const res = await this.fetch(() => `${this.baseUrl}${typeof pathAndQuery === 'string' ? pathAndQuery : pathAndQuery()}`, () => ({ ...init(), headers: { 'Content-Type': 'application/json' } }));

    if (!res.ok) {
      throw new AgentApiError(res.status, `Codify agent request failed (${res.status}): ${await res.text()}`);
    }

    return await res.json() as T;
  }
}

interface RawThread {
  id: string;
  title?: null | string;
  updatedAt?: string;
  createdAt?: string;
}

interface RawMessage {
  id: string;
  role: string;
  createdAt?: string;
  content: unknown;
}

function toThread(raw: RawThread): AgentThread {
  return {
    id: raw.id,
    title: raw.title || 'New chat',
    updatedAt: new Date(raw.updatedAt ?? raw.createdAt ?? Date.now()),
  };
}

/**
 * Convert messages stored by Mastra memory (v2 format: `content.parts` with `tool-invocation` parts) into AI SDK UI
 * messages, the format the chat runtime is seeded with. Mirrors the dashboard's history adapter.
 */
export function toUIMessages(raw: RawMessage[]): UIMessage[] {
  return raw
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const content = m.content as unknown;
      const rawParts: unknown[] = Array.isArray(content)
        ? content
        : content && typeof content === 'object' && Array.isArray((content as { parts?: unknown[] }).parts)
          ? (content as { parts: unknown[] }).parts
          : typeof content === 'string'
            ? [{ type: 'text', text: content }]
            : [];

      const parts = rawParts.flatMap((p) => {
        const part = p as Record<string, unknown>;
        if (part.type === 'step-start') return [];
        if (part.type === 'tool-invocation' && part.toolInvocation) {
          const invocation = part.toolInvocation as Record<string, unknown>;
          const hasResult = invocation.state === 'result';
          return [{
            type: 'dynamic-tool',
            toolName: invocation.toolName,
            toolCallId: invocation.toolCallId,
            // A call that never got a result (e.g. the CLI was closed mid-run) is shown as finished with an error
            // rather than left pending, so resuming doesn't try to re-run it.
            state: hasResult ? 'output-available' : 'output-error',
            input: invocation.args,
            ...(hasResult ? { output: invocation.result } : { errorText: 'Interrupted' }),
          }];
        }

        if ((part.type === 'text' || part.type === 'reasoning') && typeof part.text !== 'string') {
          return part.text == null ? [] : [{ ...part, text: String(part.text) }];
        }

        return [part];
      });

      return { id: m.id, role: m.role as 'assistant' | 'user', parts } as UIMessage;
    })
    .filter((m) => m.parts.length > 0);
}
