/**
 * `fetch` for small API reads that tries again when the request fails on the network (DNS, a dropped connection, a
 * TLS reset) or the server answers 429 / 5xx. Other answers (404, 400) are returned at once.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  { delaysMs = [300, 1000] }: { delaysMs?: number[] } = {},
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const isLast = attempt >= delaysMs.length;
    try {
      const res = await fetch(url, init);
      if (isLast || !isRetryableStatus(res.status)) {
        return res;
      }
    } catch (error) {
      if (isLast || init.signal?.aborted) {
        throw new Error(describeFetchError(error), { cause: error });
      }
    }

    await sleep(delaysMs[attempt]);
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * Node's fetch only says "fetch failed": the reason (ENOTFOUND, ECONNRESET, a certificate error) is in `cause`.
 * Ex: "fetch failed (ENOTFOUND api.codifycli.com)".
 */
export function describeFetchError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const cause = error instanceof Error ? error.cause as undefined | { code?: string; hostname?: string; message?: string } : undefined;
  if (!cause || typeof cause !== 'object') {
    return message;
  }

  const reason = [cause.code, cause.hostname].filter(Boolean).join(' ') || cause.message;
  return reason && !message.includes(reason) ? `${message} (${reason})` : message;
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
