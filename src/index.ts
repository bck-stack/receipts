import { buildEvidenceBundle, computeBundleSha256, type EvidenceBundle } from "./bundle/canonical.js";
import { KvBundleStore, MemoryBundleStore, type BundleStore } from "./bundle/store.js";
import { resolveTokenEvidence, TokenResolutionError } from "./checker/resolver.js";
import { summarizeVerdict } from "./checker/summarizer.js";
import { evaluateAllClaims } from "./checker/verdict.js";
import { extractClaims } from "./claims/extractor.js";
import { CoinGeckoClient, type X402PaymentHandler } from "./coingecko/client.js";
import type { CoinGeckoMode } from "./coingecko/types.js";

export interface Env {
  RECEIPTS_KV?: KVNamespace;
  COINGECKO_API_KEY?: string;
  COINGECKO_API_MODE?: string;
  OPENROUTER_API_KEY?: string;
  OPENROUTER_MODEL?: string;
  SOLANA_RPC_URL?: string;
  SOLANA_MAINNET_RPC_URL?: string;
  SOLANA_WALLET_SECRET?: string;
  X402_PER_CHECK_BUDGET_USD?: string;
  X402_DAILY_BUDGET_USD?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_ADMIN_IDS?: string;
}

const defaultMemoryStore = new MemoryBundleStore();

export interface AppDependencies {
  store?: BundleStore;
  fetchFn?: typeof fetch;
  x402Handler?: X402PaymentHandler;
  sealBundleFn?: (bundle: EvidenceBundle, env: Env) => Promise<EvidenceBundle>;
}

function getStore(env: Env, deps?: AppDependencies): BundleStore {
  if (deps?.store) return deps.store;
  if (env.RECEIPTS_KV) return new KvBundleStore(env.RECEIPTS_KV);
  return defaultMemoryStore;
}

function resolveMode(env: Env): CoinGeckoMode {
  const raw = (env.COINGECKO_API_MODE || "").trim().toLowerCase();
  if (raw === "x402" || raw === "pro" || raw === "public") return raw;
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

export function createAppHandler(deps: AppDependencies = {}) {
  return async function handleRequest(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const store = getStore(env, deps);

    if (url.pathname === "/api/health") {
      return Response.json({
        ok: true,
        service: "receipts",
        mode: resolveMode(env),
      });
    }

    if (request.method === "POST" && url.pathname === "/api/check") {
      try {
        const body = (await request.json()) as { post?: string };
        const postText = String(body?.post || "").trim();
        if (!postText) {
          return Response.json({ error: "Please paste a crypto post or token address." }, { status: 400 });
        }

        const extracted = await extractClaims(postText, {
          openRouterApiKey: env.OPENROUTER_API_KEY,
          openRouterModel: env.OPENROUTER_MODEL,
          fetchFn: deps.fetchFn,
        });

        const cgClient = new CoinGeckoClient({
          mode: resolveMode(env),
          apiKey: env.COINGECKO_API_KEY,
          fetchFn: deps.fetchFn,
          x402Handler: deps.x402Handler,
        });

        const includeTrending = extracted.claims.some((c) => c.type === "trending");
        const snapshot = await resolveTokenEvidence(cgClient, extracted.tokenQuery, {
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

        let bundle = await buildEvidenceBundle({
          id: makeBundleId(),
          inputPost: postText,
          snapshot,
          verdicts,
        });
        if (deps.sealBundleFn) {
          bundle = await deps.sealBundleFn(bundle, env);
        }
        await store.put(bundle);
        return Response.json(bundle, { status: 200 });
      } catch (err) {
        if (err instanceof TokenResolutionError) {
          return Response.json({ error: err.message }, { status: 404 });
        }
        return Response.json(
          { error: err instanceof Error ? err.message : "Unable to check post right now." },
          { status: 500 }
        );
      }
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
      return Response.json({
        id,
        hashValid,
        computedSha256,
        bundleSha256: bundle.bundleSha256,
        memo: bundle.seal.memo,
        signature: bundle.seal.signature,
        network: bundle.seal.network,
      });
    }

    const jsonBundleMatch = url.pathname.match(/^\/(?:api\/)?r\/([A-Za-z0-9_-]+)\.json$/);
    if (jsonBundleMatch) {
      const bundle = await store.get(jsonBundleMatch[1]);
      if (!bundle) return Response.json({ error: "Receipt not found." }, { status: 404 });
      return Response.json(bundle);
    }

    return new Response("Receipts Worker ready", { status: 200 });
  };
}

const defaultHandler = createAppHandler();

export function handleRequest(request: Request, env: Env): Promise<Response> {
  return defaultHandler(request, env);
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
