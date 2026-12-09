/**
 * Vercel entry point. The same request handler as the Cloudflare Worker, with Workers KV and
 * the rate-limiting binding replaced by tables in a Turso database (vercel/migrations).
 */
import * as Sentry from "@sentry/node";
import { createClient } from "@libsql/client/web";
import { handleRequest, type Env } from "../src/index.js";
import { reportResponse, sentryOptions } from "../src/observability.js";
import { recentPublicBundleIds, TursoKv, TursoRateLimiter } from "./kv.js";
import { toNodeHandler } from "./node-handler.js";

const RELEASE = "receipts@0.1.0";
/** Same limit as `[[ratelimits]]` in wrangler.toml: six checks per connection per minute. */
const CHECKS_PER_MINUTE = 6;

function buildEnv(): Env {
  const e = process.env;
  const url = (e.TURSO_DATABASE_URL || "").trim();
  const client = url ? createClient({ url, authToken: (e.TURSO_AUTH_TOKEN || "").trim() }) : null;
  return {
    RECEIPTS_KV: client ? (new TursoKv(client) as unknown as KVNamespace) : undefined,
    CHECK_LIMITER: client ? new TursoRateLimiter(client, CHECKS_PER_MINUTE, 60) : undefined,
    RECENT_PUBLIC_IDS: client ? (limit: number) => recentPublicBundleIds(client, limit) : undefined,
    COINGECKO_API_KEY: e.COINGECKO_API_KEY,
    COINGECKO_API_MODE: e.COINGECKO_API_MODE,
    X402_ENABLED: e.X402_ENABLED,
    OPENROUTER_API_KEY: e.OPENROUTER_API_KEY,
    OPENROUTER_MODEL: e.OPENROUTER_MODEL,
    SOLANA_RPC_URL: e.SOLANA_RPC_URL,
    SOLANA_MAINNET_RPC_URL: e.SOLANA_MAINNET_RPC_URL,
    SOLANA_WALLET_SECRET: e.SOLANA_WALLET_SECRET,
    X402_PER_CHECK_BUDGET_USD: e.X402_PER_CHECK_BUDGET_USD,
    X402_DAILY_BUDGET_USD: e.X402_DAILY_BUDGET_USD,
    PUBLIC_X402_DAILY_USD: e.PUBLIC_X402_DAILY_USD,
    PUBLIC_MAINNET_SEALS_PER_DAY: e.PUBLIC_MAINNET_SEALS_PER_DAY,
    TELEGRAM_BOT_TOKEN: e.TELEGRAM_BOT_TOKEN,
    TELEGRAM_WEBHOOK_SECRET: e.TELEGRAM_WEBHOOK_SECRET,
    TELEGRAM_ADMIN_IDS: e.TELEGRAM_ADMIN_IDS,
    WATCH_CHANNELS: e.WATCH_CHANNELS,
    CALL_FEEDS: e.CALL_FEEDS,
    CALL_AUDITS_PER_DAY: e.CALL_AUDITS_PER_DAY,
    WATCH_CHAT_ID: e.WATCH_CHAT_ID,
    WATCH_CRON_SECRET: e.WATCH_CRON_SECRET,
    WATCH_MAX_PER_DAY: e.WATCH_MAX_PER_DAY,
    SENTRY_DSN: e.SENTRY_DSN,
    SENTRY_ENVIRONMENT: e.SENTRY_ENVIRONMENT,
    RECEIPTS_PAY_TO: e.RECEIPTS_PAY_TO,
    X402_FACILITATOR_URL: e.X402_FACILITATOR_URL,
  };
}

const env = buildEnv();
Sentry.init(sentryOptions(env, RELEASE));

export async function handleVercelRequest(request: Request, runtimeEnv: Env = env): Promise<Response> {
  try {
    return reportResponse(request, await handleRequest(request, runtimeEnv));
  } catch (caught) {
    Sentry.captureException(caught);
    return new Response("Something went wrong on our side. Please try again in a minute.", {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  } finally {
    await Sentry.flush(1500);
  }
}

export default toNodeHandler((request) => handleVercelRequest(request));
