/**
 * On Vercel the app runs on Node.js, so `@sentry/cloudflare` is swapped for `@sentry/node`
 * at bundle time (see scripts/build-vercel.mjs). `withSentry` becomes a pass-through because
 * the Vercel entry initialises Sentry and reports thrown errors itself.
 */
export * from "@sentry/node";

export function withSentry<T>(_options: unknown, handler: T): T {
  return handler;
}
