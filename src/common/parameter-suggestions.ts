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
      .then(withoutCurrentKeyword)
      .catch(() => [] as string[]);

    if (this.cache.size >= MAX_CACHED) {
      this.cache.delete(this.cache.keys().next().value!);
    }

    this.cache.set(key, result);
    return signal ? abortable(result, signal) : result;
  }
}

/**
 * Version parameters offer the `current` keyword ("whatever is installed, the newest LTS when nothing is") next to
 * `lts` and `latest`. It's useful when writing a setup for other machines (the dashboard shows it), but here the user
 * is applying to this machine, and leaving the answer empty already keeps what's installed. Only dropped from lists
 * that also hold a version keyword, so a package that happens to be called "current" still shows up.
 */
export function withoutCurrentKeyword(values: string[]): string[] {
  const isVersionList = values.includes('latest') || values.includes('lts');
  return isVersionList ? values.filter((v) => v !== 'current') : values;
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { reject(new Error('Aborted')); }, { once: true });
    promise.then(resolve, reject);
  });
}
