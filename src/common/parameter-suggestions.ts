import { DashboardApiClient } from '../api/dashboard/index.js';

const LIMIT = 30;
const MAX_CACHED = 200;

/**
 * Suggestions for the values of a parameter (ex: homebrew formulae matching "rip"), from the completions the default
 * plugin collects. Results are cached for the run, so cycling or retyping doesn't ask again. Failures (offline) are
 * remembered as no suggestions for that query.
 */
export class ParameterSuggestions {
  private readonly cache = new Map<string, Promise<string[]>>();

  constructor(private readonly search = DashboardApiClient.searchCompletions) {}

  async get(resourceType: string, parameter: string, query: string, signal?: AbortSignal): Promise<string[]> {
    const key = JSON.stringify([resourceType, parameter, query.toLowerCase()]);
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }

    // Not tied to the caller's signal: a debounced lookup that is replaced still fills the cache
    const result = this.search({ resourceType, parameter, query, limit: LIMIT })
      .catch(() => [] as string[]);

    if (this.cache.size >= MAX_CACHED) {
      this.cache.delete(this.cache.keys().next().value!);
    }

    this.cache.set(key, result);
    return signal ? abortable(result, signal) : result;
  }
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { reject(new Error('Aborted')); }, { once: true });
    promise.then(resolve, reject);
  });
}
