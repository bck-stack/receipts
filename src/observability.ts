import * as Sentry from "@sentry/cloudflare";

/**
 * Optional Sentry reporting. Enabled only when the Worker has a `SENTRY_DSN` secret.
 * - every thrown error is captured by `withSentry` (see `src/index.ts`),
 * - every 4xx/5xx response is reported by `reportResponse` (method, path and status only),
 * - every error that the code catches and handles is reported by `captureError`,
 * - `console.warn` / `console.error` lines are forwarded.
 * No request bodies, query strings, keys or wallet secrets are attached.
 */
export interface SentryEnv {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
}

export function sentryOptions(env: SentryEnv, release: string) {
  const dsn = (env.SENTRY_DSN || "").trim();
  return {
    dsn: dsn || undefined,
    enabled: Boolean(dsn),
    environment: env.SENTRY_ENVIRONMENT || "production",
    release,
    tracesSampleRate: 0,
    attachStacktrace: false,
    integrations: [Sentry.captureConsoleIntegration({ levels: ["warn", "error"] })],
    beforeSend: <T extends SentryEventLike>(event: T): T | null =>
      isRuntimeNotice(event) ? null : stripPersonalData(event),
  };
}

type SentryEventLike = {
  message?: string;
  logentry?: { message?: string };
  user?: unknown;
  request?: { headers?: unknown; cookies?: unknown; query_string?: unknown; data?: unknown };
};

/**
 * Node.js prints "(node:8) ExperimentalWarning: ..." through console.error when the hosting
 * platform loads the function. Only that exact notice is dropped; deprecation warnings, thrown
 * errors and every other console.warn/error line are still sent.
 */
export function isRuntimeNotice(event: SentryEventLike): boolean {
  const text = String(event.message || event.logentry?.message || "");
  return /^\(node:\d+\) ExperimentalWarning: /.test(text);
}

/** Drop visitor IPs, headers and cookies before an event leaves the Worker. */
export function stripPersonalData<T extends { user?: unknown; request?: { headers?: unknown; cookies?: unknown; query_string?: unknown; data?: unknown } }>(event: T): T {
  delete event.user;
  if (event.request) {
    delete event.request.headers;
    delete event.request.cookies;
    delete event.request.query_string;
    delete event.request.data;
  }
  return event;
}

/** Report a handled error with the place it was caught. No-op when Sentry is not initialised. */
export function captureError(err: unknown, where: string, level: "error" | "warning" = "error"): void {
  if (!Sentry.isInitialized()) return;
  Sentry.withScope((scope) => {
    scope.setTag("caught_at", where);
    scope.setLevel(level);
    if (err instanceof Error) Sentry.captureException(err);
    else Sentry.captureMessage(`${where}: ${String(err).slice(0, 200)}`);
  });
}

/** Report every response with status >= 400. Returns the response unchanged. */
export function reportResponse(request: Request, response: Response): Response {
  // 402 on the paid agent route is the protocol's normal "here is the price" answer, not a fault.
  // 405 there is a scanner trying other methods (x402scan tries all of them).
  // 405 on /mcp is the MCP transport's required answer to GET/HEAD when there is no SSE stream.
  const reqPath = new URL(request.url).pathname;
  const priceAnswer =
    ((response.status === 402 || response.status === 405) && reqPath === "/api/x402/check") ||
    (response.status === 405 && reqPath === "/mcp");
  if (response.status >= 400 && !priceAnswer && Sentry.isInitialized()) {
    const path = new URL(request.url).pathname;
    // Paths no route knows (typos, scanners) share one issue; the exact path stays in the tag.
    const route = response.headers.get("X-Route") === "unmatched" ? "(unknown path)" : routeOf(path);
    Sentry.withScope((scope) => {
      scope.setTag("http.method", request.method);
      scope.setTag("http.status_code", String(response.status));
      scope.setTag("http.path", path.slice(0, 200));
      scope.setLevel(response.status >= 500 ? "error" : "warning");
      scope.setFingerprint(["http-response", request.method, route, String(response.status)]);
      Sentry.captureMessage(`${request.method} ${route} -> ${response.status}`);
    });
  }
  return response;
}

/** Collapse ids in paths (/r/rcpt_ab12 -> /r/:id) so one route groups into one issue. */
export function routeOf(path: string): string {
  return path
    .split("/")
    .map((seg) => (/^(rcpt_|inv_)[A-Za-z0-9]+$|^[0-9a-f]{8,}$|^[1-9A-HJ-NP-Za-km-z]{32,44}$|^\d+$/.test(seg) ? ":id" : seg))
    .join("/");
}
