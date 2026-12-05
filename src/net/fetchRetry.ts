/**
 * One outbound request that survives a short network break.
 *
 * - Every attempt gets its own timeout (a hung connection never blocks the caller).
 * - Retried: a thrown network error, HTTP 429 and HTTP 5xx, with a short growing pause.
 * - Not retried: any other answer (it is the server's real reply), and, with `connectOnly`,
 *   any error after the request may have reached the server (used for calls that must not
 *   happen twice).
 * - When every attempt fails, the error names the host and the number of attempts, so a
 *   Sentry report says where the network broke.
 */
export interface FetchRetryOptions {
  timeoutMs?: number;
  /** Extra attempts after the first. */
  retries?: number;
  baseDelayMs?: number;
  /** Retry only errors raised before the request left this machine. */
  connectOnly?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

const CONNECT_PHASE_CODES = new Set([
  "ECONNREFUSED",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function errorCode(err: unknown): string {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return String(e?.cause?.code ?? e?.code ?? "");
}

export function isConnectPhaseError(err: unknown): boolean {
  return CONNECT_PHASE_CODES.has(errorCode(err));
}

function hostOf(url: string | URL): string {
  try {
    return new URL(String(url)).host;
  } catch {
    return "unknown-host";
  }
}

export async function fetchRetry(
  fetchFn: typeof fetch,
  url: string | URL,
  init: RequestInit = {},
  options: FetchRetryOptions = {}
): Promise<Response> {
  const retries = options.retries ?? 2;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const baseDelayMs = options.baseDelayMs ?? 400;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let lastError: unknown = null;
  let attempts = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    attempts = attempt + 1;
    try {
      const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const transient = res.status === 429 || res.status >= 500;
      if (!transient || options.connectOnly || attempt === retries) return res;
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
      if (options.connectOnly && !isConnectPhaseError(err)) break;
      if (attempt === retries) break;
    }
    await sleep(baseDelayMs * 2 ** attempt);
  }
  const reason = lastError instanceof Error ? lastError.message : String(lastError);
  const code = errorCode(lastError);
  throw new Error(`${hostOf(url)} unreachable after ${attempts} attempt${attempts === 1 ? "" : "s"} (${code || reason})`, { cause: lastError });
}
