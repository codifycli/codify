// Imports of every type at once (init, import all, the uninstall scan): well under the 100 listeners Node warns about
export const IMPORT_CONCURRENCY = 24;

/**
 * Like Promise.all over items.map(fn), with at most `limit` calls running at once. Results keep the order of items.
 * Use it for many requests to one plugin: each pending request holds listeners on the plugin process (more than 100
 * triggers Node's MaxListenersExceededWarning).
 */
export async function mapConcurrent<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;

  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      // eslint-disable-next-line no-await-in-loop
      results[index] = await fn(items[index], index);
    }
  };

  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}
