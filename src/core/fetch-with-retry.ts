export interface FetchRetryOptions {
  attempts?: number;
  timeoutMs?: number;
  retryStatuses?: number[];
  backoffMs?: number;
}

function isRetryableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: string }).name;
  return name === "TimeoutError" || name === "AbortError" || err instanceof TypeError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * fetch with per-attempt timeout and one-shot retry on transient failures
 * (timeout/abort, network TypeError, 502/503/504). The final failure throws
 * (or returns the last transient-status response so callers can read its status).
 */
export async function fetchWithRetry(
  input: string | URL,
  init: RequestInit = {},
  options: FetchRetryOptions = {}
): Promise<Response> {
  const attempts = Math.max(1, options.attempts ?? 2);
  const retryStatuses = options.retryStatuses ?? [502, 503, 504];
  const backoffMs = options.backoffMs ?? 400;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const callInit: RequestInit = { ...init };
    if (options.timeoutMs && !callInit.signal) {
      callInit.signal = AbortSignal.timeout(options.timeoutMs);
    }
    try {
      const res = await fetch(input, callInit);
      if (retryStatuses.includes(res.status) && attempt < attempts) {
        try {
          await res.body?.cancel();
        } catch {
          // best-effort body discard before retry
        }
        await sleep(backoffMs * attempt);
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < attempts && isRetryableError(err)) {
        await sleep(backoffMs * attempt);
        continue;
      }
      throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export function isTimeoutError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === "object" &&
    ((err as { name?: string }).name === "TimeoutError" || (err as { name?: string }).name === "AbortError")
  );
}
