import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { buildEvidenceBundle, canonicalJsonString, computeBundleSha256 } from "../src/bundle/canonical.js";
import { KvBundleStore, MemoryBundleStore } from "../src/bundle/store.js";
import { resolveTokenEvidence, TokenResolutionError } from "../src/checker/resolver.js";
import { buildTemplateSentence, isSentenceGrounded, numbersInText, summarizeVerdict } from "../src/checker/summarizer.js";
import { checkSingleClaim } from "../src/checker/verdict.js";
import { extractClaims } from "../src/claims/extractor.js";
import { parseHumanNumber, runRegexPrepass } from "../src/claims/prepass.js";
import { CLAIM_TYPES } from "../src/claims/schema.js";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { createAppHandler } from "../src/index.js";
import { BudgetExceededError, X402BudgetTracker } from "../src/solana/budget.js";
import { detectSolanaNetwork, explorerTxUrl, loadSolanaKeypair } from "../src/solana/wallet.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

function loadBody(name: string) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;
}

function makeFixtureClient(): CoinGeckoClient {
  return new CoinGeckoClient({
    mode: "pro",
    apiKey: "k",
    fetchFn: async (input) => {
      const url = String(input);
      if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadBody("pro_jup_info.json")), { status: 200 });
      if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_jup_holders.json")), { status: 200 });
      if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadBody("gecko_large_jup_pools.json")), { status: 200 });
      if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadBody("pro_jup_token.json")), { status: 200 });
      if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadBody("pro_jup_coin.json")), { status: 200 });
      if (url.includes("/trending_pools")) return new Response(JSON.stringify(loadBody("pro_trending_pools.json")), { status: 200 });
      return new Response("not found", { status: 404 });
    },
  });
}

describe("Receipts deep coverage across prepass, checker, bundle, solana & HTTP error paths", () => {
  it.each([
    ["500", "k", 500_000],
    ["3.5", "M", 3_500_000],
    ["1.25", "B", 1_250_000_000],
    ["1,250.50", undefined, 1250.5],
    ["bad", undefined, 0],
  ])("parseHumanNumber converts %s + %s cleanly", (n, suffix, expected) => {
    expect(parseHumanNumber(n, suffix)).toBe(expected);
  });

  it("extracts multiple addresses, tickers, percentages, and dollar values in prepass", () => {
    const res = runRegexPrepass(
      `$BONK DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 vs $JUP ${JUP} +42.5% mcap $1.2B`
    );
    expect(res.tickers).toEqual(["BONK", "JUP"]);
    expect(res.solanaAddresses.length).toBe(2);
    expect(res.percentages).toEqual([42.5]);
    expect(res.dollarAmounts).toEqual([1_200_000_000]);
  });

  it("falls back to deterministic extraction when OpenRouter returns non-JSON or HTTP 500", async () => {
    const out = await extractClaims(`$JUP ${JUP} liquidity $3.5M, mint authority renounced`, {
      openRouterApiKey: "k",
      fetchFn: async () => new Response("server error", { status: 500 }),
    });
    expect(out.tokenQuery.address).toBe(JUP);
    expect(out.claims.length).toBeGreaterThanOrEqual(2);
  });

  it("accepts valid OpenRouter json_schema response and preserves regex token address", async () => {
    const out = await extractClaims(`$JUP ${JUP} liquidity $3.5M`, {
      openRouterApiKey: "k",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    tokenQuery: { address: null, ticker: "JUP" },
                    claims: [
                      {
                        type: "liquidity_usd",
                        rawText: "liquidity $3.5M",
                        value: 3500000,
                        unit: "usd",
                        comparator: "eq",
                        period: null,
                        topN: null,
                        targetName: null,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        ),
    });
    expect(out.tokenQuery.address).toBe(JUP);
    expect(out.claims[0].type).toBe("liquidity_usd");
  });

  it("validates summarizer grounding guard rejects hallucinated multipliers", () => {
    const verdict = {
      claim: {
        type: "liquidity_usd" as const,
        rawText: "liquidity $3.5M",
        value: 3_500_000,
        unit: "usd" as const,
        comparator: "eq" as const,
        period: null,
        topN: null,
        targetName: null,
      },
      verdict: "TRUE" as const,
      claimedDisplay: "$3.50M",
      observedDisplay: "$3.52M",
      observedValue: 3_520_000,
      reason: "Matches CoinGecko pool reserves within 10%.",
      sourceUrl: "https://pro-api.coingecko.com/test",
      fetchedAt: "2026-12-02T00:00:00Z",
      evidenceSha256: "0".repeat(64),
    };
    expect(isSentenceGrounded("CoinGecko shows $3.52M in pool reserves.", verdict)).toBe(true);
    expect(isSentenceGrounded("Pool has $99.00M reserves.", verdict)).toBe(false);
    expect(numbersInText("Up 1,250.5% today")).toEqual([1250.5]);
    expect(buildTemplateSentence(verdict)).toBe("Matches CoinGecko pool reserves within 10%.");
  });

  it("summarizer returns template offline with no API key", async () => {
    const snap = await resolveTokenEvidence(makeFixtureClient(), { address: JUP, ticker: "JUP" });
    const v = checkSingleClaim(
      {
        type: "liquidity_usd",
        rawText: "liquidity $3.5M",
        value: 3_500_000,
        unit: "usd",
        comparator: "eq",
        period: null,
        topN: null,
        targetName: null,
      },
      snap
    );
    const s = await summarizeVerdict(v, {});
    expect(s).toBe(buildTemplateSentence(v));
  });

  it.each(CLAIM_TYPES.map((t) => [t]))("evaluates claim taxonomy type %s without throwing", async (type) => {
    const snap = await resolveTokenEvidence(makeFixtureClient(), { address: JUP, ticker: "JUP" }, { includeTrending: true });
    const v = checkSingleClaim(
      {
        type,
        rawText: `probe ${type}`,
        value: 1,
        unit: "usd",
        comparator: "eq",
        period: "24h",
        topN: 5,
        targetName: type === "cex_listing" ? "Coinbase" : null,
      },
      snap
    );
    expect(["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"]).toContain(v.verdict);
    expect(v.sourceUrl).toContain("coingecko.com");
  });

  it("evaluates ATH USD claim accurately and returns UNVERIFIABLE when coin details missing", async () => {
    const snap = await resolveTokenEvidence(makeFixtureClient(), { address: JUP, ticker: "JUP" });
    const athRes = checkSingleClaim(
      {
        type: "ath",
        rawText: "ATH $2",
        value: 2,
        unit: "usd",
        comparator: "eq",
        period: null,
        topN: null,
        targetName: null,
      },
      snap
    );
    expect(["TRUE", "FALSE"]).toContain(athRes.verdict);

    const noCoinSnap = { ...snap, coinDetails: null };
    const missingAth = checkSingleClaim(
      {
        type: "ath",
        rawText: "ATH $2",
        value: 2,
        unit: "usd",
        comparator: "eq",
        period: null,
        topN: null,
        targetName: null,
      },
      noCoinSnap
    );
    expect(missingAth.verdict).toBe("UNVERIFIABLE");
  });

  it("throws TokenResolutionError when neither address nor ticker exists", async () => {
    await expect(resolveTokenEvidence(makeFixtureClient(), { address: null, ticker: null })).rejects.toThrow(
      TokenResolutionError
    );
  });

  it("canonicalJsonString strips undefined fields and hashes consistently regardless of key order", async () => {
    const a = canonicalJsonString({ z: 1, a: undefined, b: [{ d: 4, c: 3 }] });
    const b = canonicalJsonString({ b: [{ c: 3, d: 4 }], z: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"b":[{"c":3,"d":4}],"z":1}');
  });

  it("detects bundle SHA-256 mismatch on /api/r/<id>/verify if stored bundle was altered", async () => {
    const snap = await resolveTokenEvidence(makeFixtureClient(), { address: JUP, ticker: "JUP" });
    const v = checkSingleClaim(
      {
        type: "liquidity_usd",
        rawText: "liquidity $3.5M",
        value: 3_500_000,
        unit: "usd",
        comparator: "eq",
        period: null,
        topN: null,
        targetName: null,
      },
      snap
    );
    const bundle = await buildEvidenceBundle({
      id: "rcpt_tamper_test",
      inputPost: "$JUP liquidity $3.5M",
      snapshot: snap,
      verdicts: [v],
    });
    const hash = await computeBundleSha256(bundle);
    expect(hash).toBe(bundle.bundleSha256);

    const tampered = { ...bundle, inputPost: "$JUP liquidity $999M" };
    const store = new MemoryBundleStore();
    await store.put(tampered);

    const app = createAppHandler({ store });
    const res = await app(new Request("http://localhost/api/r/rcpt_tamper_test/verify"), {});
    expect(res.status).toBe(200);
    const json = (await res.json()) as { hashValid: boolean };
    expect(json.hashValid).toBe(false);
  });

  it("supports KvBundleStore get/put roundtrip", async () => {
    const kvData = new Map<string, string>();
    const fakeKv = {
      get: async (k: string) => kvData.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvData.set(k, v);
      },
    } as unknown as KVNamespace;

    const store = new KvBundleStore(fakeKv);
    expect(await store.get("missing")).toBeNull();
    await store.put({
      version: "receipts:v1",
      id: "r1",
      createdAt: "2026-12-02T00:00:00Z",
      inputPost: "x",
      token: { address: JUP, symbol: "JUP", name: "Jupiter", coingeckoCoinId: null, resolutionNote: null },
      verdicts: [],
      sources: [],
      costs: { dataCostUsd: 0, paymentTxs: [] },
      bundleSha256: "a".repeat(64),
      seal: { memo: "m", signature: null, network: "unsealed", explorerUrl: null },
    });
    expect((await store.get("r1"))?.token.symbol).toBe("JUP");
  });

  it("enforces X402BudgetTracker per-check and daily caps", () => {
    const tracker = new X402BudgetTracker({ perCheckUsd: 0.02, dailyUsd: 0.03 });
    expect(() => tracker.assertAndRecord({ amountUsd: 0.025, checkSpentUsd: 0 })).toThrow(BudgetExceededError);
    tracker.assertAndRecord({ amountUsd: 0.015, checkSpentUsd: 0 });
    tracker.assertAndRecord({ amountUsd: 0.015, checkSpentUsd: 0 });
    expect(() => tracker.assertAndRecord({ amountUsd: 0.005, checkSpentUsd: 0 })).toThrow(BudgetExceededError);
  });

  it("loads Solana keypairs from JSON byte array and base58 and derives explorer URLs cleanly", () => {
    const kp = Keypair.generate();
    const fromJson = loadSolanaKeypair(JSON.stringify(Array.from(kp.secretKey)));
    const fromB58 = loadSolanaKeypair(bs58.encode(kp.secretKey));
    expect(fromJson?.publicKey.toBase58()).toBe(kp.publicKey.toBase58());
    expect(fromB58?.publicKey.toBase58()).toBe(kp.publicKey.toBase58());
    expect(loadSolanaKeypair("")).toBeNull();
    expect(detectSolanaNetwork("https://api.devnet.solana.com")).toBe("devnet");
    expect(detectSolanaNetwork("https://api.mainnet-beta.solana.com")).toBe("mainnet-beta");
    expect(explorerTxUrl("sig1", "devnet")).toContain("?cluster=devnet");
    expect(explorerTxUrl("sig1", "mainnet-beta")).not.toContain("cluster=");
  });

  it("returns 400 on empty /api/check post and 404 on unknown receipt routes", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });
    const badCheck = await app(
      new Request("http://localhost/api/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ post: "   " }),
      }),
      {}
    );
    expect(badCheck.status).toBe(400);
    expect((await app(new Request("http://localhost/r/nope"), {})).status).toBe(404);
    expect((await app(new Request("http://localhost/r/nope.json"), {})).status).toBe(404);
    expect((await app(new Request("http://localhost/r/nope/card.png"), {})).status).toBe(404);
    expect((await app(new Request("http://localhost/api/r/nope/verify"), {})).status).toBe(404);
  });

  it("supports all 24 recorded CoinGecko fixtures having request_url and recorded_at", () => {
    const files = fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith(".json"));
    expect(files.length).toBeGreaterThanOrEqual(24);
    for (const f of files) {
      const parsed = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, f), "utf8")) as {
        request_url?: string;
        recorded_at?: string;
      };
      expect(parsed.request_url).toBeTruthy();
      expect(parsed.recorded_at).toBeTruthy();
    }
  });
});
