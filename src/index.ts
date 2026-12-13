import { parseChannelList, postVerdict, runChannelWatch } from "./watch/channelWatch.js";
import { runCallWatch, runCallBackfill } from "./calls/watchCalls.js";
import { appendCallRefs, appendWatchIndex, buildScorecard, callRefOf, readCallRefs, readWatchIndex, watchSourceOf, WATCH_INDEX_KEY, type CallRef, type Scorecard } from "./watch/scorecard.js";
import { parseAchievement } from "./calls/achievement.js";
import { auditCall } from "./calls/audit.js";
import { fetchChannelPost } from "./watch/channelPage.js";
import * as Sentry from "@sentry/cloudflare";
import { buildEvidenceBundle, computeBundleSha256, type EvidenceBundle } from "./bundle/canonical.js";
import { buildWeeklyReport } from "./bundle/report.js";
import { KvBundleStore, MemoryBundleStore, type BundleStore } from "./bundle/store.js";
import { resolveTokenEvidence, TokenResolutionError } from "./checker/resolver.js";
import { summarizeVerdict } from "./checker/summarizer.js";
import { evaluateAllClaims } from "./checker/verdict.js";
import { extractClaims } from "./claims/extractor.js";
import { expandXPostLink, XPostUnavailableError } from "./claims/xpost.js";
import { CoinGeckoClient, type X402PaymentHandler } from "./coingecko/client.js";
import type { CoinGeckoMode } from "./coingecko/types.js";
import { CHECK_RATE_LIMIT_MESSAGE } from "./checkLimitMessage.js";
import { DailyAllowance } from "./solana/allowance.js";
import { BudgetExceededError, X402BudgetTracker } from "./solana/budget.js";
import { sealEvidenceBundleOnSolana, verifyMemoOnChain, type MemoCheckStatus } from "./solana/memo.js";
import { detectSolanaNetwork, loadSolanaKeypair } from "./solana/wallet.js";
import { createSolanaX402Handler } from "./solana/x402.js";
import { createGroupBotState, handleTelegramWebhook, type GroupBotState, type TelegramUpdate } from "./telegram/bot.js";
import { renderReceiptSvgToPng } from "./web/cardPng.js";
import {
  FAVICON_SVG,
  renderHomePage,
  renderHomeOgSvg,
  renderNotFoundPage,
  renderOgSvg,
  renderRecentPage,
  renderSharePage,
  renderVerifyPage,
  renderWeeklyReportPage,
  renderChannelsPage,
} from "./web/ui.js";
import {
  renderLlmsTxt,
  renderOpenApiSpec,
  renderWellKnownX402,
} from "./x402/discovery.js";
import { handleMcpRequest } from "./x402/mcp.js";
import {
  X402_AMOUNT_USD,
  X402_MAX_POST_CHARS,
  X402_REPLAY_TTL_SECONDS,
  X402_SOLANA_NETWORK,
  buildPaymentRequirements,
  createFacilitatorClient,
  encodeSettlementHeader,
  extractPaymentId,
  parsePaymentSignature,
  paymentRequiredResponse,
  resolveFeePayer,
  withFacilitatorTimeout,
  type X402Facilitator,
} from "./x402/seller.js";
import { captureError, reportResponse, sentryOptions } from "./observability.js";

export interface Env {
  SENTRY_DSN?: string;
  SENTRY_ENVIRONMENT?: string;
  RECEIPTS_KV?: KVNamespace;
  COINGECKO_API_KEY?: string;
  COINGECKO_API_MODE?: string;
  X402_ENABLED?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  SOLANA_RPC_URL?: string;
  SOLANA_MAINNET_RPC_URL?: string;
  SOLANA_WALLET_SECRET?: string;
  X402_PER_CHECK_BUDGET_USD?: string;
  X402_DAILY_BUDGET_USD?: string;
  /** USDC per UTC day that public checks may spend on x402 data; 0 or unset keeps them on the API key. */
  PUBLIC_X402_DAILY_USD?: string;
  /** Public receipts sealed on mainnet per UTC day (needs SOLANA_MAINNET_RPC_URL); the rest seal on SOLANA_RPC_URL. */
  PUBLIC_MAINNET_SEALS_PER_DAY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ADMIN_IDS?: string;
  /** Public Telegram channels the channel watch reads, comma-separated (e.g. "SolTrending,SIGNALCALLS"). */
  WATCH_CHANNELS?: string;
  /** Call-tracker feeds whose "x17 call" achievements are audited (e.g. "spydefi"). */
  CALL_FEEDS?: string;
  CALL_AUDITS_PER_DAY?: string;
  /** Where the watch posts its verdicts (e.g. "@receipts_check"). */
  WATCH_CHAT_ID?: string;
  /** Receipt ids newest first without the call-audit history walk (Vercel/Turso only). */
  RECENT_PUBLIC_IDS?: (limit: number) => Promise<string[]>;
  /** Bearer secret for POST /api/cron/watch (the 15-minute timer). */
  WATCH_CRON_SECRET?: string;
  WATCH_MAX_PER_DAY?: string;
  /** Cloudflare rate-limiting binding (see `[[ratelimits]]` in wrangler.toml). */
  CHECK_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  /** Solana USDC address that receives x402 agent check payments. */
  RECEIPTS_PAY_TO?: string;
  /** x402 facilitator URL (defaults to https://facilitator.payai.network). */
  X402_FACILITATOR_URL?: string;
}

export async function isOverCheckLimit(request: Request, env: Env): Promise<boolean> {
  if (!env.CHECK_LIMITER) return false;
  const client = request.headers.get("cf-connecting-ip") || "unknown";
  try {
    const { success } = await env.CHECK_LIMITER.limit({ key: `check:${client}` });
    return !success;
  } catch (caught) {
    captureError(caught, "index.ts:rate-limit", "warning");
    return false;
  }
}

const defaultMemoryStore = new MemoryBundleStore();
const defaultBotState = createGroupBotState();

export interface AppDependencies {
  store?: BundleStore;
  botState?: GroupBotState;
  fetchFn?: typeof fetch;
  x402Handler?: X402PaymentHandler;
  x402Facilitator?: X402Facilitator;
  sealBundleFn?: (bundle: EvidenceBundle, env: Env) => Promise<EvidenceBundle>;
}

function getStore(env: Env, deps?: AppDependencies): BundleStore {
  if (deps?.store) return deps.store;
  if (env.RECEIPTS_KV) return new KvBundleStore(env.RECEIPTS_KV);
  return defaultMemoryStore;
}

function resolveMode(env: Env): CoinGeckoMode {
  const raw = (env.COINGECKO_API_MODE || "").trim().toLowerCase();
  if (raw === "x402" || raw === "pro" || raw === "demo" || raw === "public") return raw;
  return env.COINGECKO_API_KEY ? "pro" : "public";
}

function makeBundleId(): string {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `rcpt_${hex}`;
}

/** Seals a bundle with a Solana Memo when a wallet is configured; a failed seal leaves it unsealed. */
async function sealIfConfigured(
  bundle: EvidenceBundle,
  env: Env,
  deps: AppDependencies,
  where: string
): Promise<EvidenceBundle> {
  if (deps.sealBundleFn) return deps.sealBundleFn(bundle, env);
  const keypair = loadSolanaKeypair(env.SOLANA_WALLET_SECRET);
  if (!keypair) return bundle;
  const mainnetSeals = mainnetSealAllowance(env);
  if (mainnetSeals && env.SOLANA_MAINNET_RPC_URL) {
    try {
      if (await mainnetSeals.canSpend(1)) {
        const sealed = await sealEvidenceBundleOnSolana({
          bundle,
          payer: keypair,
          rpcUrl: env.SOLANA_MAINNET_RPC_URL,
        });
        await mainnetSeals.record(1);
        return sealed;
      }
    } catch (sealErr) {
      // Out of SOL or RPC trouble: the receipt is still sealed, on the fallback network below.
      captureError(sealErr, `${where}:mainnet`, "warning");
    }
  }
  try {
    return await sealEvidenceBundleOnSolana({
      bundle,
      payer: keypair,
      rpcUrl: env.SOLANA_RPC_URL || "https://api.devnet.solana.com",
    });
  } catch (sealErr) {
    captureError(sealErr, where, "warning");
    console.warn("Solana seal failed:", sealErr instanceof Error ? sealErr.message : String(sealErr));
    return bundle;
  }
}

const DEVNET_RPC = "https://api.devnet.solana.com";

/** History-walk receipts are sealed on devnet: the same proof of time and content, at no cost. */
async function sealOnDevnet(bundle: EvidenceBundle, env: Env, deps: AppDependencies, where: string): Promise<EvidenceBundle> {
  if (deps.sealBundleFn) return deps.sealBundleFn(bundle, env);
  const keypair = loadSolanaKeypair(env.SOLANA_WALLET_SECRET);
  if (!keypair) return bundle;
  try {
    return await sealEvidenceBundleOnSolana({ bundle, payer: keypair, rpcUrl: DEVNET_RPC });
  } catch (sealErr) {
    captureError(sealErr, where, "warning");
    return bundle;
  }
}

function mainnetSealAllowance(env: Env): DailyAllowance | null {
  const perDay = Number(env.PUBLIC_MAINNET_SEALS_PER_DAY || "0");
  if (!(perDay > 0) || !env.RECEIPTS_KV) return null;
  return new DailyAllowance(env.RECEIPTS_KV, "mainnet-seals", perDay);
}

/**
 * Builds the CoinGecko client for one check. Public checks pay with x402 only while today's
 * USDC allowance has room for a whole check; otherwise, and whenever a payment fails, the
 * check uses the API key. `settle` records every payment the check signed, even when the
 * check itself fails afterwards, so the allowance never undercounts.
 */
async function prepareCoinGecko(
  env: Env,
  deps: AppDependencies
): Promise<{ client: CoinGeckoClient; settle: () => Promise<void> }> {
  const keypair = loadSolanaKeypair(env.SOLANA_WALLET_SECRET);
  const perCheckUsd = Number(env.X402_PER_CHECK_BUDGET_USD || "0.05");
  let x402Enabled = resolveMode(env) === "x402" || env.X402_ENABLED === "true";
  let allowance: DailyAllowance | null = null;
  const publicDailyUsd = Number(env.PUBLIC_X402_DAILY_USD || "0");
  if (!x402Enabled && publicDailyUsd > 0 && env.RECEIPTS_KV && (keypair || deps.x402Handler)) {
    allowance = new DailyAllowance(env.RECEIPTS_KV, "x402-usd", publicDailyUsd);
    try {
      x402Enabled = await allowance.canSpend(perCheckUsd);
    } catch (caught) {
      captureError(caught, "index.ts:x402-allowance", "warning");
      x402Enabled = false;
    }
  }
  const budget = new X402BudgetTracker({
    perCheckUsd,
    dailyUsd: Number(env.X402_DAILY_BUDGET_USD || "1.0"),
  });
  const signedUsd = { value: 0 };
  let x402Handler: X402PaymentHandler | undefined;
  if (deps.x402Handler) {
    const injected = deps.x402Handler;
    x402Handler = {
      async payAndRetry(params) {
        const out = await injected.payAndRetry(params);
        signedUsd.value += out.paidUsd;
        return out;
      },
    };
  } else if (keypair && x402Enabled) {
    x402Handler = createSolanaX402Handler({ keypair, budget, checkSpentUsdRef: signedUsd });
  }
  const client = new CoinGeckoClient({
    mode: resolveMode(env),
    x402Enabled,
    apiKey: env.COINGECKO_API_KEY,
    fetchFn: deps.fetchFn,
    x402Handler,
  });
  return {
    client,
    async settle() {
      const spent = signedUsd.value;
      signedUsd.value = 0;
      if (!allowance || !(spent > 0)) return;
      try {
        await allowance.record(spent);
      } catch (caught) {
        captureError(caught, "index.ts:x402-allowance-record", "warning");
      }
    },
  };
}

async function runCheckPipeline(
  postText: string,
  env: Env,
  deps: AppDependencies,
  sealWhere: string
): Promise<EvidenceBundle> {
  let coingecko: Awaited<ReturnType<typeof prepareCoinGecko>> | null = null;
  try {
    const expanded = await expandXPostLink(postText, deps.fetchFn);
    const extracted = await extractClaims(expanded.checkText, {
      openRouterApiKey: env.OPENROUTER_API_KEY,
      openRouterModel: env.OPENROUTER_MODEL,
      fetchFn: deps.fetchFn,
    });

    coingecko = await prepareCoinGecko(env, deps);

    const includeTrending = extracted.claims.some((c) => c.type === "trending");
    const snapshot = await resolveTokenEvidence(coingecko.client, extracted.tokenQuery, {
      includeTrending,
    });
    const verdicts = evaluateAllClaims(extracted.claims, snapshot);
    for (const v of verdicts) {
      v.sentence = await summarizeVerdict(v, {
        openRouterApiKey: env.OPENROUTER_API_KEY,
        openRouterModel: env.OPENROUTER_MODEL,
        fetchFn: deps.fetchFn,
      });
    }

    const bundle = await buildEvidenceBundle({
      id: makeBundleId(),
      inputPost: expanded.inputPost,
      snapshot,
      verdicts,
    });
    return await sealIfConfigured(bundle, env, deps, sealWhere);
  } finally {
    await coingecko?.settle();
  }
}

export function createAppHandler(deps: AppDependencies = {}) {
  return async function handleRequest(request: Request, env: Env): Promise<Response> {
    if (request.method === "HEAD") {
      // HEAD gets the same status and headers as GET, without a body. Link previewers,
      // uptime monitors and some wallets send HEAD first; every route used to answer 404.
      const res = await handleRequest(new Request(request.url, { method: "GET", headers: request.headers }), env);
      return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
    const url = new URL(request.url);
    const store = getStore(env, deps);

    if (url.pathname === "/api/health") {
      return Response.json({
        ok: true,
        service: "receipts",
        mode: resolveMode(env),
      });
    }

    if (request.method === "GET" && url.pathname === "/") {
      const recent20 = await store.listRecent(20).catch((caught) => {
        captureError(caught, "index.ts:home-recent", "warning");
        return [] as EvidenceBundle[];
      });
      const recentWatch = recent20.filter((b) => watchSourceOf(b)).slice(0, 3);
      const watchIds = new Set(recentWatch.map((b) => b.id));
      const recent = recent20.filter((b) => !watchIds.has(b.id)).slice(0, 3);
      const latestWatch = recentWatch[0] ?? null;
      // Only the cached report: the home page never rebuilds it.
      let callSummary = null;
      let channelTotals = null;
      const cachedRaw = env.RECEIPTS_KV ? await env.RECEIPTS_KV.get(SCORECARD_CACHE_KEY).catch(() => null) : null;
      if (cachedRaw) {
        try {
          const cachedCard = JSON.parse(cachedRaw) as Scorecard;
          callSummary = cachedCard.callSummary ?? null;
          channelTotals = {
            totalChecks: cachedCard.totalChecks ?? 0,
            totalAudits: cachedCard.totalAudits ?? cachedCard.callSummary?.audits ?? 0,
            callers: cachedCard.callSummary?.callers ?? cachedCard.callers?.length ?? 0,
            copyGroups: cachedCard.copyGroups?.length ?? 0,
            withdrawn: cachedCard.withdrawn?.length ?? 0,
          };
        } catch {
          callSummary = null;
          channelTotals = null;
        }
      }
      return new Response(renderHomePage({ recent, latestWatch, recentWatch, channelTotals, callSummary, sealing: Boolean((env.SOLANA_WALLET_SECRET || "").trim()), origin: url.origin }), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "POST" && url.pathname === "/api/check/stream") {
      if (await isOverCheckLimit(request, env)) {
        return Response.json({ error: CHECK_RATE_LIMIT_MESSAGE }, { status: 429 });
      }
      let postText = "";
      try {
        const body = (await request.json()) as { post?: string };
        postText = String(body?.post || "").trim();
      } catch (caught) {
        captureError(caught, "index.ts:99", "warning");
        return Response.json({ error: "Invalid JSON body." }, { status: 400 });
      }
      if (!postText) {
        return Response.json({ error: "Please paste a crypto post or token address." }, { status: 400 });
      }

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const emit = (obj: unknown) =>
            controller.enqueue(encoder.encode(JSON.stringify(obj) + "\n"));
          let coingecko: Awaited<ReturnType<typeof prepareCoinGecko>> | null = null;
          try {
            const expanded = await expandXPostLink(postText, deps.fetchFn);
            if (expanded.post) {
              emit({ step: "x_post", message: `Read the X post by @${expanded.post.link.user}.` });
            }
            const extracted = await extractClaims(expanded.checkText, {
              openRouterApiKey: env.OPENROUTER_API_KEY,
              openRouterModel: env.OPENROUTER_MODEL,
              fetchFn: deps.fetchFn,
            });
            emit({
              step: "extracted",
              message: `Found ${extracted.claims.length} claims${extracted.tokenQuery.ticker ? ` for $${extracted.tokenQuery.ticker}` : ""}.`,
            });

            coingecko = await prepareCoinGecko(env, deps);
            emit({ step: "fetching", message: "Checking CoinGecko pools, holders, and security info..." });
            const snapshot = await resolveTokenEvidence(coingecko.client, extracted.tokenQuery, {
              includeTrending: extracted.claims.some((c) => c.type === "trending"),
            });
            const verdicts = evaluateAllClaims(extracted.claims, snapshot);
            for (const v of verdicts) {
              v.sentence = await summarizeVerdict(v, {
                openRouterApiKey: env.OPENROUTER_API_KEY,
                openRouterModel: env.OPENROUTER_MODEL,
                fetchFn: deps.fetchFn,
              });
            }
            emit({ step: "sealing", message: "Hashing evidence bundle..." });
            let bundle = await buildEvidenceBundle({
              id: makeBundleId(),
              inputPost: expanded.inputPost,
              snapshot,
              verdicts,
            });
            bundle = await sealIfConfigured(bundle, env, deps, "index.ts:seal-stream");
            await store.put(bundle);
            emit({ step: "done", bundle });
          } catch (err) {
            if (!(err instanceof XPostUnavailableError)) captureError(err, "index.ts:174", "warning");
            emit({
              step: "error",
              error: err instanceof Error ? err.message : "Unable to check post right now.",
            });
          } finally {
            await coingecko?.settle();
            controller.close();
          }
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
      });
    }

    if (request.method === "POST" && url.pathname === "/api/check") {
      if (await isOverCheckLimit(request, env)) {
        return Response.json({ error: CHECK_RATE_LIMIT_MESSAGE }, { status: 429 });
      }
      try {
        const body = (await request.json()) as { post?: string };
        const postText = String(body?.post || "").trim();
        if (!postText) {
          return Response.json({ error: "Please paste a crypto post or token address." }, { status: 400 });
        }

        const bundle = await runCheckPipeline(postText, env, deps, "index.ts:seal-check");
        await store.put(bundle);
        return Response.json(bundle, { status: 200 });
      } catch (err) {
        if (err instanceof XPostUnavailableError) {
          return Response.json({ error: err.message, code: "X_POST_UNAVAILABLE" }, { status: 422 });
        }
        captureError(err, "index.ts:262", "warning");
        if (err instanceof BudgetExceededError) {
          return Response.json({ error: err.message, code: "BUDGET_EXCEEDED" }, { status: 402 });
        }
        if (err instanceof TokenResolutionError) {
          return Response.json({ error: err.message }, { status: 404 });
        }
        return Response.json(
          { error: err instanceof Error ? err.message : "Unable to check post right now." },
          { status: 500 }
        );
      }
    }

    if (url.pathname === "/api/x402/check" && !["GET", "POST"].includes(request.method)) {
      // x402scan tried every method on the route after registering it; each got "unknown path".
      const allow = { Allow: "GET, HEAD, POST, OPTIONS" };
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            ...allow,
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE",
            "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE",
          },
        });
      }
      return Response.json({ error: "Use POST with a JSON body {\"post\": \"...\"}; GET shows the price." }, { status: 405, headers: allow });
    }

    if (request.method === "GET" && url.pathname === "/api/x402/check") {
      // Indexers and agents look a paid route up with GET first (x402scan did on 7 Dec and got
      // 404). Answer with the price, as an unpaid POST would; no work runs and nothing is charged.
      const payTo = (env.RECEIPTS_PAY_TO || "").trim();
      if (!payTo) {
        return Response.json({ error: "agent checks are not enabled" }, { status: 503 });
      }
      const facilitator = deps.x402Facilitator ?? createFacilitatorClient(env.X402_FACILITATOR_URL);
      const feePayer = await resolveFeePayer(facilitator, env.X402_FACILITATOR_URL);
      if (!feePayer) {
        return Response.json(
          { error: "The payment service is not answering; try again in a minute. You were not charged." },
          { status: 503 }
        );
      }
      return paymentRequiredResponse(url.origin, payTo, feePayer, "Payment required: POST a JSON body {\"post\": \"...\"} with a PAYMENT-SIGNATURE header.");
    }

    if (request.method === "POST" && url.pathname === "/api/x402/check") {
      if (await isOverCheckLimit(request, env)) {
        return Response.json({ error: CHECK_RATE_LIMIT_MESSAGE }, { status: 429 });
      }
      const payTo = (env.RECEIPTS_PAY_TO || "").trim();
      if (!payTo) {
        return Response.json({ error: "agent checks are not enabled" }, { status: 503 });
      }

      const facilitator = deps.x402Facilitator ?? createFacilitatorClient(env.X402_FACILITATOR_URL);
      const feePayer = await resolveFeePayer(facilitator, env.X402_FACILITATOR_URL);
      if (!feePayer) {
        return Response.json(
          { error: "The payment service is not answering; try again in a minute. You were not charged." },
          { status: 503 }
        );
      }

      // An unpaid request gets the price first, whatever its body: indexers and x402 clients POST
      // without a body (or with {}) to read the payment terms, and the 402 carries the input schema.
      // On 7 Dec such probes got 400 here. The body is checked once a payment is attached, still
      // before verify, so a bad body never costs anything.
      const sigHeader = request.headers.get("payment-signature");
      if (!sigHeader) {
        return paymentRequiredResponse(url.origin, payTo, feePayer);
      }

      let rawPost: unknown;
      try {
        const body = (await request.json()) as { post?: unknown };
        rawPost = body?.post;
      } catch {
        return Response.json({ error: "Invalid JSON body. You were not charged." }, { status: 400 });
      }
      if (typeof rawPost !== "string") {
        return Response.json({ error: "Please provide a post or X post link. You were not charged." }, { status: 400 });
      }
      if (rawPost.length > X402_MAX_POST_CHARS) {
        return Response.json(
          { error: `Post exceeds ${X402_MAX_POST_CHARS} characters. You were not charged.` },
          { status: 400 }
        );
      }
      const postText = rawPost.trim();
      if (!postText) {
        return Response.json({ error: "Please provide a post or X post link. You were not charged." }, { status: 400 });
      }

      const paymentPayload = parsePaymentSignature(sigHeader);
      if (!paymentPayload) {
        return paymentRequiredResponse(url.origin, payTo, feePayer, "Invalid PAYMENT-SIGNATURE header.");
      }

      const paymentId = await extractPaymentId(paymentPayload);
      if (store.hasSettledPayment && (await store.hasSettledPayment(paymentId))) {
        return Response.json({ error: "Payment already used." }, { status: 409 });
      }

      const requirements = buildPaymentRequirements(payTo, feePayer);

      let verifyRes;
      try {
        verifyRes = await withFacilitatorTimeout(
          facilitator.verify(paymentPayload, requirements),
          "facilitator.verify"
        );
      } catch (err) {
        captureError(err, "index.ts:x402-verify", "warning");
        return Response.json(
          { error: "Payment verification failed; you were not charged." },
          { status: 502 }
        );
      }
      if (!verifyRes.isValid) {
        return paymentRequiredResponse(
          url.origin,
          payTo,
          feePayer,
          verifyRes.invalidMessage || verifyRes.invalidReason || "Payment verification failed."
        );
      }

      // Claim the payment before the work starts, so the same signed payment sent twice at once
      // cannot buy two checks. A payment that fails its check cannot be reused either: the agent
      // signs a fresh one, which costs nothing because nothing was settled.
      if (store.markSettledPayment) {
        await store.markSettledPayment(paymentId, X402_REPLAY_TTL_SECONDS);
      }

      let bundle: EvidenceBundle;
      try {
        bundle = await runCheckPipeline(postText, env, deps, "index.ts:seal-x402");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unable to check post right now.";
        if (err instanceof XPostUnavailableError) {
          return Response.json(
            { error: `${msg} You were not charged.`, code: "X_POST_UNAVAILABLE" },
            { status: 422 }
          );
        }
        captureError(err, "index.ts:x402-check", "warning");
        if (err instanceof BudgetExceededError) {
          return Response.json(
            { error: `${msg} You were not charged.`, code: "BUDGET_EXCEEDED" },
            { status: 402 }
          );
        }
        if (err instanceof TokenResolutionError) {
          return Response.json({ error: `${msg} You were not charged.` }, { status: 404 });
        }
        return Response.json({ error: `${msg} You were not charged.` }, { status: 500 });
      }

      const receiptUrl = `${url.origin}/r/${bundle.id}`;
      try {
        const settleRes = await withFacilitatorTimeout(
          facilitator.settle(paymentPayload, requirements),
          "facilitator.settle"
        );
        if (!settleRes.success) {
          throw new Error(settleRes.errorMessage || settleRes.errorReason || "Settlement rejected.");
        }
        bundle.paidBy = {
          network: X402_SOLANA_NETWORK,
          payer: settleRes.payer || verifyRes.payer || null,
          amountUsd: X402_AMOUNT_USD,
          settlementTx: settleRes.transaction || null,
        };
        await store.put(bundle);
        return Response.json(
          {
            verdicts: bundle.verdicts,
            receiptUrl,
            seal: bundle.seal,
            paidBy: bundle.paidBy,
          },
          {
            status: 200,
            headers: {
              "PAYMENT-RESPONSE": encodeSettlementHeader(settleRes),
            },
          }
        );
      } catch (settleErr) {
        captureError(settleErr, "index.ts:x402-settle", "error");
        bundle.paidBy = {
          network: X402_SOLANA_NETWORK,
          payer: verifyRes.payer || null,
          amountUsd: X402_AMOUNT_USD,
          settlementTx: null,
          status: "unpaid",
        };
        await store.put(bundle);
        return Response.json(
          {
            error: "Payment settlement failed.",
            unpaid: true,
            verdicts: bundle.verdicts,
            receiptUrl,
            seal: bundle.seal,
            paidBy: bundle.paidBy,
          },
          { status: 502 }
        );
      }
    }

    if (request.method === "GET" && url.pathname === "/.well-known/x402") {
      return renderWellKnownX402(url.origin);
    }

    if (request.method === "GET" && url.pathname === "/openapi.json") {
      return renderOpenApiSpec(url.origin);
    }

    if (request.method === "GET" && url.pathname === "/llms.txt") {
      return renderLlmsTxt(url.origin);
    }

    if (url.pathname === "/mcp" && request.method !== "POST") {
      // MCP Streamable HTTP: a server without an SSE stream answers GET with 405, not 404 (an MCP
      // client probed HEAD /mcp on 8 Dec and got "unknown path"). Only POST carries requests here.
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            Allow: "POST, OPTIONS",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version",
          },
        });
      }
      return Response.json(
        { error: "This MCP endpoint takes JSON-RPC over POST; it offers no SSE stream." },
        { status: 405, headers: { Allow: "POST, OPTIONS" } }
      );
    }

    if (request.method === "POST" && url.pathname === "/mcp") {
      const clientIp = request.headers.get("cf-connecting-ip");
      return handleMcpRequest(request, url.origin, (checkReq) => {
        // The inner check is rate limited per caller like a direct call.
        if (clientIp) checkReq.headers.set("cf-connecting-ip", clientIp);
        return handleRequest(checkReq, env);
      });
    }

    if (request.method === "POST" && url.pathname === "/api/cron/watch") {
      const secret = (env.WATCH_CRON_SECRET || "").trim();
      if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const channels = parseChannelList(env.WATCH_CHANNELS);
      if (!env.RECEIPTS_KV || channels.length === 0) {
        return Response.json({ ok: true, outcomes: [], note: "watch not configured" });
      }
      const outcomes = await runChannelWatch({
        channels,
        kv: env.RECEIPTS_KV,
        store,
        mode: resolveMode(env),
        apiKey: env.COINGECKO_API_KEY,
        botToken: env.TELEGRAM_BOT_TOKEN,
        chatId: env.WATCH_CHAT_ID,
        origin: url.origin,
        maxPerDay: Number(env.WATCH_MAX_PER_DAY || 12) || 12,
        fetchFn: deps.fetchFn,
        makeId: makeBundleId,
        sealFn: (bundle) => sealIfConfigured(bundle, env, deps, "index.ts:seal-watch"),
      });
      const feeds = parseChannelList(env.CALL_FEEDS);
      const callOutcomes = feeds.length
        ? await runCallWatch({
            feeds,
            kv: env.RECEIPTS_KV,
            store,
            mode: resolveMode(env),
            apiKey: env.COINGECKO_API_KEY,
            origin: url.origin,
            maxPerDay: Number(env.CALL_AUDITS_PER_DAY || 24) || 24,
            fetchFn: deps.fetchFn,
            makeId: makeBundleId,
            sealFn: (bundle) => sealIfConfigured(bundle, env, deps, "index.ts:seal-calls"),
            post: (caption, id) =>
              postVerdict({ botToken: env.TELEGRAM_BOT_TOKEN, chatId: env.WATCH_CHAT_ID, fetchFn: deps.fetchFn }, caption, `${url.origin}/r/${id}/card.png`),
          })
        : [];
      return Response.json({ ok: true, outcomes, callOutcomes });
    }

    if (request.method === "POST" && url.pathname === "/api/cron/correction") {
      const secret = (env.WATCH_CRON_SECRET || "").trim();
      if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const body = (await request.json().catch(() => ({}))) as { id?: string; text?: string; announce?: string; cardId?: string };
      const id = String(body.id || "");
      const text = String(body.text || "").trim();
      const announce = String(body.announce || "").trim();
      const cardId = /^rcpt_[a-f0-9]{10}$/.test(String(body.cardId || "")) ? String(body.cardId) : id;
      if (!env.RECEIPTS_KV || !/^rcpt_[a-f0-9]{10}$/.test(id) || (text.length < 20 && !announce) || !(await store.get(id))) {
        return Response.json({ error: "a known receipt id and a correction text are required" }, { status: 400 });
      }
      if (text.length >= 20) await env.RECEIPTS_KV.put(`correction:${id}`, text);
      // A verdict the group already saw is corrected in the group too.
      const posted = announce
        ? await postVerdict({ botToken: env.TELEGRAM_BOT_TOKEN, chatId: env.WATCH_CHAT_ID, fetchFn: deps.fetchFn }, announce, `${url.origin}/r/${cardId}/card.png`)
        : false;
      return Response.json({ ok: true, id, posted });
    }

    // Re-runs one call audit with the current rules. When the verdicts change, the new receipt is
    // added to the report and the old one is withdrawn with a correction that links to it.
    if (request.method === "POST" && url.pathname === "/api/cron/reaudit") {
      const secret = (env.WATCH_CRON_SECRET || "").trim();
      if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const body = (await request.json().catch(() => ({}))) as { id?: string; reason?: string; apply?: boolean };
      const old = /^rcpt_[a-f0-9]{10}$/.test(String(body.id || "")) ? await store.get(String(body.id)) : null;
      const am = old?.inputPost.match(/Call audit of https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+):/);
      if (!env.RECEIPTS_KV || !old || !am) return Response.json({ error: "a known call-audit receipt id is required" }, { status: 400 });
      const post = await fetchChannelPost(am[1], Number(am[2]), deps.fetchFn);
      const ach = post ? parseAchievement(post.text, post.links, post.url) : null;
      const cm = ach?.callUrl?.match(/t\.me\/([A-Za-z0-9_]+)\/(\d+)/);
      const call = cm ? await fetchChannelPost(cm[1], Number(cm[2]), deps.fetchFn) : null;
      if (!post || !ach || !call) return Response.json({ error: "the brag or the call post is no longer readable" }, { status: 409 });
      const before = old.verdicts.map((v) => v.verdict);
      const client = new CoinGeckoClient({ mode: resolveMode(env), apiKey: env.COINGECKO_API_KEY, fetchFn: deps.fetchFn });
      const scratch = new MemoryBundleStore();
      const dry = await auditCall({ achievement: ach, achievementPost: post, call, client, nowMs: Date.now(), makeId: makeBundleId, store: scratch, listed: false });
      if (typeof dry === "string") return Response.json({ id: old.id, before, now: dry });
      const after = dry.verdicts.map((v) => v.verdict);
      const changed = before.join() !== after.join();
      if (!changed || !body.apply) return Response.json({ id: old.id, before, after, changed, applied: false });
      const sealed = await sealOnDevnet(dry.bundle, env, deps, "index.ts:seal-reaudit");
      await store.put(sealed, { listed: false });
      await appendWatchIndex(env.RECEIPTS_KV, sealed.id);
      const ref = callRefOf(sealed);
      if (ref) await appendCallRefs(env.RECEIPTS_KV, [ref]);
      const day = new Date().toISOString().slice(0, 10);
      const reason = String(body.reason || "").trim();
      await env.RECEIPTS_KV.put(
        `correction:${old.id}`,
        `Withdrawn by us on ${day}. ${reason ? `${reason} ` : ""}Re-audited with the current rules: ${url.origin}/r/${sealed.id} (entry ${after[0]}, peak ${after[1]}).`,
      );
      return Response.json({ id: old.id, before, after, changed, applied: true, newId: sealed.id });
    }

    if (request.method === "POST" && url.pathname === "/api/cron/rebuild-recent") {
      const secret = (env.WATCH_CRON_SECRET || "").trim();
      if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (!env.RECEIPTS_KV || !env.RECENT_PUBLIC_IDS) return Response.json({ error: "not available here" }, { status: 503 });
      const ids = await env.RECENT_PUBLIC_IDS(50);
      await env.RECEIPTS_KV.put("recent:index", JSON.stringify(ids));
      return Response.json({ ok: true, count: ids.length, newest: ids.slice(0, 5) });
    }

    if (request.method === "POST" && (url.pathname === "/api/cron/calls-backfill" || url.pathname === "/api/cron/scorecard")) {
      const secret = (env.WATCH_CRON_SECRET || "").trim();
      if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      if (!env.RECEIPTS_KV) return Response.json({ error: "watch not configured" }, { status: 503 });
      if (url.pathname === "/api/cron/scorecard") {
        const card = await refreshScorecardCache(env, store);
        return Response.json({ ok: true, generatedAt: card.generatedAt, totalAudits: card.totalAudits, totalChecks: card.totalChecks });
      }
      const body = (await request.json().catch(() => ({}))) as { feed?: string; before?: number; max?: number };
      const feed = (body.feed || parseChannelList(env.CALL_FEEDS)[0] || "").trim();
      const before = Number(body.before);
      if (!feed || !(before > 0)) return Response.json({ error: "feed and before are required" }, { status: 400 });
      const result = await runCallBackfill({
        feed,
        before,
        kv: env.RECEIPTS_KV,
        store,
        mode: resolveMode(env),
        apiKey: env.COINGECKO_API_KEY,
        fetchFn: deps.fetchFn,
        makeId: makeBundleId,
        sealFn: (bundle) => sealOnDevnet(bundle, env, deps, "index.ts:seal-backfill"),
        deadlineMs: Date.now() + 38_000,
        maxAudits: Math.min(Math.max(Number(body.max) || 6, 1), 10),
      });
      return Response.json(result);
    }

    if (request.method === "POST" && url.pathname === "/api/telegram/webhook") {
      if (env.TELEGRAM_WEBHOOK_SECRET) {
        const hdr = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
        if (hdr !== env.TELEGRAM_WEBHOOK_SECRET) {
          return Response.json({ error: "Unauthorized webhook." }, { status: 401 });
        }
      }
      let update: TelegramUpdate;
      try {
        update = (await request.json()) as TelegramUpdate;
      } catch (caught) {
        captureError(caught, "index.ts:telegram-body", "warning");
        return Response.json({ error: "Invalid JSON body." }, { status: 400 });
      }
      const adminIds = (env.TELEGRAM_ADMIN_IDS || "")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isFinite(n) && n > 0);
      const outcome = await handleTelegramWebhook({
        update,
        botToken: env.TELEGRAM_BOT_TOKEN || "",
        adminIds,
        mode: resolveMode(env),
        apiKey: env.COINGECKO_API_KEY,
        store,
        state: deps.botState || defaultBotState,
        origin: url.origin,
        fetchFn: deps.fetchFn,
        makeId: makeBundleId,
        sealFn: (bundle) => sealIfConfigured(bundle, env, deps, "index.ts:seal-telegram"),
      });
      return Response.json(outcome);
    }

    const verifyMatch = url.pathname.match(/^\/api\/r\/([A-Za-z0-9_-]+)\/verify$/);
    if (verifyMatch) {
      const id = verifyMatch[1];
      const bundle = await store.get(id);
      if (!bundle) {
        return Response.json({ error: "Receipt not found." }, { status: 404 });
      }
      const computedSha256 = await computeBundleSha256(bundle);
      const hashValid = computedSha256 === bundle.bundleSha256;
      let memoVerified: boolean | null = null;
      let memoStatus: MemoCheckStatus | "unsealed" = "unsealed";
      let onChainMemo: string | null = null;
      if (bundle.seal.signature) {
        // Read the seal back from the network it was written to, whatever network new seals use.
        const configured = (env.SOLANA_RPC_URL || "").trim();
        const configuredNetwork = configured ? detectSolanaNetwork(configured) : null;
        const rpcUrl =
          bundle.seal.network === "devnet"
            ? configuredNetwork === "devnet" ? configured : "https://api.devnet.solana.com"
            : env.SOLANA_MAINNET_RPC_URL || (configuredNetwork === "mainnet-beta" ? configured : "https://solana-rpc.publicnode.com");
        const onChain = await verifyMemoOnChain({
          signature: bundle.seal.signature,
          expectedMemo: bundle.seal.memo,
          rpcUrl,
          fetchFn: deps.fetchFn,
        });
        memoVerified = onChain.verified;
        memoStatus = onChain.status;
        onChainMemo = onChain.onChainMemo;
      }
      return Response.json({
        id,
        hashValid,
        memoVerified,
        memoStatus,
        computedSha256,
        bundleSha256: bundle.bundleSha256,
        memo: bundle.seal.memo,
        onChainMemo,
        signature: bundle.seal.signature,
        network: bundle.seal.network,
        explorerUrl: bundle.seal.explorerUrl,
      });
    }

    const jsonBundleMatch = url.pathname.match(/^\/(?:api\/)?r\/([A-Za-z0-9_-]+)\.json$/);
    if (jsonBundleMatch) {
      const bundle = await store.get(jsonBundleMatch[1]);
      if (!bundle) return Response.json({ error: "Receipt not found." }, { status: 404 });
      return Response.json(bundle);
    }

    const pngMatch = url.pathname.match(/^\/r\/([A-Za-z0-9_-]+)\/card\.png$/);
    if (pngMatch) {
      const bundle = await store.get(pngMatch[1]);
      if (!bundle) return new Response("Not found", { status: 404 });
      const pngBytes = await renderReceiptSvgToPng(renderOgSvg(bundle));
      return new Response(Buffer.from(pngBytes), {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }

    const ogMatch = url.pathname.match(/^\/r\/([A-Za-z0-9_-]+)\/og\.svg$/);
    if (ogMatch) {
      const bundle = await store.get(ogMatch[1]);
      if (!bundle) return new Response("Not found", { status: 404 });
      return new Response(renderOgSvg(bundle), {
        status: 200,
        headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
      });
    }

    const htmlShareMatch = url.pathname.match(/^\/r\/([A-Za-z0-9_-]+)$/);
    if (htmlShareMatch) {
      const bundle = await store.get(htmlShareMatch[1]);
      if (!bundle) return notFound();
      let correction: string | null = null;
      try {
        correction = env.RECEIPTS_KV ? await env.RECEIPTS_KV.get(`correction:${bundle.id}`) : null;
      } catch (caught) {
        captureError(caught, "index.ts:correction", "warning");
      }
      return new Response(renderSharePage(bundle, url.origin, correction), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "GET" && (url.pathname === "/channels" || url.pathname === "/api/channels")) {
      const card = await cachedScorecard(env, store);
      if (url.pathname === "/api/channels") return Response.json(card);
      return new Response(renderChannelsPage(card), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "GET" && url.pathname === "/recent") {
      const recent = await store.listRecent(50);
      return new Response(renderRecentPage(recent), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "GET" && url.pathname === "/api/recent") {
      const allRecent = await store.listRecent(50);
      const recent = allRecent.slice(0, 25);
      const cutoff7d = Date.now() - 7 * 86_400_000;
      const checksPaidByAgents7d = allRecent.filter(
        (b) =>
          b.paidBy &&
          b.paidBy.status !== "unpaid" &&
          (Number.isNaN(Date.parse(b.createdAt)) || Date.parse(b.createdAt) >= cutoff7d)
      ).length;
      return Response.json({
        count: recent.length,
        checksPaidByAgents7d,
        receipts: recent.map((b) => ({
          id: b.id,
          createdAt: b.createdAt,
          token: { symbol: b.token.symbol, name: b.token.name, address: b.token.address },
          verdictsCount: b.verdicts.length,
          dataCostUsd: b.costs.dataCostUsd,
          wrongClaims: b.verdicts.filter((v) => v.verdict === "FALSE" || v.verdict === "MISLEADING").length,
          seal: { network: b.seal.network, signature: b.seal.signature, explorerUrl: b.seal.explorerUrl },
          ...(b.paidBy ? { paidBy: b.paidBy } : {}),
          url: `/r/${b.id}`,
        })),
      });
    }

    if (request.method === "GET" && url.pathname === "/report") {
      const recent = await store.listRecent(50);
      const report = buildWeeklyReport(recent);
      return new Response(renderWeeklyReportPage(report), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "GET" && url.pathname === "/api/report") {
      const recent = await store.listRecent(50);
      return Response.json(buildWeeklyReport(recent));
    }

    if (request.method === "GET" && url.pathname === "/verify") {
      return new Response(renderVerifyPage(), {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "GET" && url.pathname === "/og.png") {
      const recent = await store.listRecent(10).catch((caught) => {
        captureError(caught, "index.ts:home-og", "warning");
        return [] as EvidenceBundle[];
      });
      const latestWrong = recent.find((b) => b.verdicts.some((v) => v.verdict === "FALSE"));
      const png = await renderReceiptSvgToPng(renderHomeOgSvg(latestWrong), 1200);
      return new Response(png, {
        status: 200,
        headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=600" },
      });
    }

    if (request.method === "GET" && (url.pathname === "/favicon.png" || url.pathname === "/apple-touch-icon.png")) {
      const png = await renderReceiptSvgToPng(FAVICON_SVG, url.pathname === "/favicon.png" ? 64 : 180);
      return new Response(png, {
        status: 200,
        headers: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" },
      });
    }

    if (request.method === "GET" && (url.pathname === "/favicon.ico" || url.pathname === "/favicon.svg")) {
      return new Response(FAVICON_SVG, {
        status: 200,
        headers: { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" },
      });
    }

    if (request.method === "GET" && url.pathname === "/robots.txt") {
      return new Response("User-agent: *\nAllow: /\n", { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }

    return notFound({ unmatched: true });
  };
}

/** HTML 404. `unmatched` marks paths no route knows, so error reporting groups them into one issue. */
function notFound(opts: { unmatched?: boolean } = {}): Response {
  const headers: Record<string, string> = { "Content-Type": "text/html; charset=utf-8" };
  if (opts.unmatched) headers["X-Route"] = "unmatched";
  return new Response(renderNotFoundPage(), { status: 404, headers });
}

const defaultHandler = createAppHandler();

export function handleRequest(request: Request, env: Env): Promise<Response> {
  return defaultHandler(request, env);
}

export default Sentry.withSentry((env: Env) => sentryOptions(env, "receipts@0.1.0"), {
  async fetch(request: Request, env: Env): Promise<Response> {
    return reportResponse(request, await handleRequest(request, env));
  },
} satisfies ExportedHandler<Env>);

/**
 * Every receipt the channel watch made, with corrections marking our own withdrawn checks.
 * The watch index is merged with the recent list, so receipts made before the index existed
 * are picked up once and written back.
 */
async function loadScorecard(env: Env, store: BundleStore): Promise<Scorecard> {
  const kv = env.RECEIPTS_KV;
  const indexIds = kv ? await readWatchIndex(kv) : [];
  const recent = await store.listRecent(50).catch(() => [] as EvidenceBundle[]);
  const fromRecent = recent.filter((b) => watchSourceOf(b)).map((b) => b.id);
  const ids = [...new Set([...indexIds, ...fromRecent])];
  if (kv && ids.length !== indexIds.length) {
    await kv.put(WATCH_INDEX_KEY, JSON.stringify(ids)).catch((caught) => captureError(caught, "index.ts:watch-index", "warning"));
  }
  // Call audits are read from their compact records; only channel checks, and any audit whose
  // record is missing, are read in full.
  const storedRefs = kv ? await readCallRefs(kv) : [];
  // Records written before a field was added are rebuilt from their receipts, a batch per refresh.
  const stale = new Set(storedRefs.filter((r) => r.bragAt === undefined || r.network === undefined).slice(0, 150).map((r) => r.id));
  const callRefs = storedRefs.filter((r) => !stale.has(r.id));
  const haveRef = new Set(callRefs.map((r) => r.id));
  const bundles: EvidenceBundle[] = [];
  const withdrawn = new Set<string>();
  const missingRefs: CallRef[] = [];
  const toLoad = ids.filter((id) => !haveRef.has(id));
  for (let i = 0; i < toLoad.length; i += 16) {
    const batch = await Promise.all(toLoad.slice(i, i + 16).map((id) => store.get(id)));
    for (const b of batch) {
      if (!b) continue;
      const ref = callRefOf(b);
      if (ref) missingRefs.push(ref);
      else bundles.push(b);
    }
  }
  if (kv && missingRefs.length) {
    await appendCallRefs(kv, missingRefs).catch((caught) => captureError(caught, "index.ts:call-refs", "warning"));
  }
  if (kv) {
    for (let i = 0; i < ids.length; i += 32) {
      const corr = await Promise.all(ids.slice(i, i + 32).map((id) => kv.get(`correction:${id}`)));
      corr.forEach((c, j) => c && withdrawn.add(ids[i + j]));
    }
  }
  // Withdrawn audits are listed with the withdrawn checks, so their bundles are read too.
  for (const id of withdrawn) {
    if (haveRef.has(id)) {
      const b = await store.get(id);
      if (b) bundles.push(b);
    }
  }
  return buildScorecard(bundles, withdrawn, Date.now(), [...missingRefs, ...callRefs]);
}

const SCORECARD_CACHE_KEY = "scorecard:cache";

/** Recomputed by the 15-minute timer (and on a cold cache), so the page never reads every receipt. */
async function refreshScorecardCache(env: Env, store: BundleStore): Promise<Scorecard> {
  const card = await loadScorecard(env, store);
  if (env.RECEIPTS_KV) {
    await env.RECEIPTS_KV.put(SCORECARD_CACHE_KEY, JSON.stringify(card)).catch((caught) => captureError(caught, "index.ts:scorecard-cache", "warning"));
  }
  return card;
}

async function cachedScorecard(env: Env, store: BundleStore): Promise<Scorecard> {
  const raw = env.RECEIPTS_KV ? await env.RECEIPTS_KV.get(SCORECARD_CACHE_KEY).catch(() => null) : null;
  if (raw) {
    try {
      return JSON.parse(raw) as Scorecard;
    } catch {
      /* rebuilt below */
    }
  }
  return refreshScorecardCache(env, store);
}
