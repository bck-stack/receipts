import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { extractClaimsDeterministic } from "../src/claims/extractor.js";
import { resolveTokenEvidence, TokenResolutionError } from "../src/checker/resolver.js";
import { evaluateAllClaims } from "../src/checker/verdict.js";
import { summarizeVerdict } from "../src/checker/summarizer.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const BUFFETT = "GeGrjnLfeHs5snvTRrVZMcHjtKbceiZ5iLa2m8Uvpump";

function loadFixture(name: string) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;
}

function makeFixtureClient(): CoinGeckoClient {
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadFixture("pro_jup_info.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadFixture("pro_jup_holders.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadFixture("gecko_large_jup_pools.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadFixture("pro_jup_token.json")), { status: 200 });
    if (url.includes(`/tokens/${BUFFETT}/info`)) return new Response(JSON.stringify(loadFixture("pro_small_buffett_info.json")), { status: 200 });
    if (url.includes(`/tokens/${BUFFETT}/top_holders`)) return new Response(JSON.stringify(loadFixture("pro_small_buffett_holders.json")), { status: 200 });
    if (url.includes(`/tokens/${BUFFETT}/pools`)) return new Response(JSON.stringify(loadFixture("gecko_small_buffett_pools.json")), { status: 200 });
    if (url.includes(`/tokens/${BUFFETT}`)) return new Response(JSON.stringify(loadFixture("gecko_small_buffett_token.json")), { status: 200 });
    if (url.includes("/trending_pools")) return new Response(JSON.stringify(loadFixture("pro_trending_pools.json")), { status: 200 });
    if (url.includes("/search/pools")) {
      const jupPools = loadFixture("gecko_large_jup_pools.json").data.slice(0, 1);
      const bufPools = loadFixture("gecko_small_buffett_pools.json").data.slice(0, 1);
      return new Response(JSON.stringify({ data: [...jupPools, ...bufPools] }), { status: 200 });
    }
    if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadFixture("pro_jup_coin.json")), { status: 200 });
    return new Response("not found", { status: 404 });
  };
  return new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn });
}

describe("Checker", () => {
  it("writes billions as B, not thousands of millions", async () => {
    const client = makeFixtureClient();
    const extracted = extractClaimsDeterministic(`$JUP ${JUP} market cap over $100B`);
    const snap = await resolveTokenEvidence(client, extracted.tokenQuery, { includeTrending: false });
    const [v] = evaluateAllClaims(extracted.claims, snap);
    expect(v.verdict).toBe("FALSE");
    expect(JSON.stringify(v)).toContain("$100.00B");
    expect(JSON.stringify(v)).not.toContain("100000.00M");
  });

  it("evaluates JUP claims accurately against real fixtures", async () => {
    const client = makeFixtureClient();
    const post = [
      `$JUP ${JUP}`,
      "up 300% today",
      "liquidity $3.5M",
      "top 10 wallets hold under 5%",
      "over 500k holders",
      "mint authority renounced",
      "freeze authority renounced",
      "LP locked",
      "listed on Binance",
      "team is fully doxxed",
    ].join("\n");

    const extracted = extractClaimsDeterministic(post);
    const snap = await resolveTokenEvidence(client, extracted.tokenQuery, { includeTrending: true });
    const verdicts = evaluateAllClaims(extracted.claims, snap);

    const byType = Object.fromEntries(verdicts.map((v) => [v.claim.type, v]));
    expect(byType.price_change.verdict).toBe("FALSE");
    expect(byType.liquidity_usd.verdict).toBe("TRUE");
    expect(byType.holder_concentration.verdict).toBe("FALSE"); // top 10 is ~64.6%
    expect(byType.holders_count.verdict).toBe("TRUE"); // 825,176 >= 500k
    expect(byType.mint_authority.verdict).toBe("TRUE");
    expect(byType.freeze_authority.verdict).toBe("TRUE");
    expect(byType.lp_locked_or_burned.verdict).toBe("UNVERIFIABLE");
    expect(byType.cex_listing.verdict).toBe("TRUE");
    expect(byType.unverifiable.verdict).toBe("UNVERIFIABLE");
    expect(byType.unverifiable.observedDisplay).toBe("Market data can't show who runs a project");
    expect(byType.price_change.reason).toContain("24h");
    expect(byType.liquidity_usd.reason).toContain("now");
    expect(byType.holders_count.reason).toContain("now");
    expect(byType.holders_count.reason).toContain("above the claimed 500,000");
    expect(byType.holders_count.reason).not.toContain("within 10%");
  });

  it("shows a full sentence, not a model note, for claims market data cannot check", async () => {
    const client = makeFixtureClient();
    const extracted = extractClaimsDeterministic(`$JUP ${JUP}
team is fully doxxed`);
    const snap = await resolveTokenEvidence(client, extracted.tokenQuery, { includeTrending: true });
    const [v] = evaluateAllClaims(
      [{ type: "unverifiable", rawText: "team is fully doxxed", unverifiableReason: "team doxxed" } as never],
      snap
    );
    expect(v.reason).toBe("Market data can't show who runs a project.");
  });

  it("never runs the language model on claims market data cannot check", async () => {
    let called = false;
    const fetchFn = (async () => { called = true; throw new Error("should not be called"); }) as unknown as typeof fetch;
    const sentence = await summarizeVerdict(
      { claim: { type: "unverifiable" }, verdict: "UNVERIFIABLE", claimedDisplay: "team is fully doxxed", observedDisplay: "Market data can't show who runs a project", observedValue: null, reason: "Market data can't show who runs a project." } as never,
      { openRouterApiKey: "test-key", fetchFn }
    );
    expect(called).toBe(false);
    expect(sentence).toBe("Market data can't show who runs a project.");
  });

  it("handles MISLEADING period mismatch, null authorities on pump tokens, stale data, and missing tokens", async () => {
    const client = makeFixtureClient();
    const snapBuffett = await resolveTokenEvidence(client, { address: BUFFETT, ticker: "BUFFETT" }, { includeTrending: true });

    // BUFFETT has mint_authority: null -> UNVERIFIABLE, trending: TRUE
    const buffettExtracted = extractClaimsDeterministic(
      `$BUFFETT ${BUFFETT} mint authority renounced; trending on Solana`
    );
    const buffettVerdicts = evaluateAllClaims(buffettExtracted.claims, snapBuffett);
    expect(buffettVerdicts[0].verdict).toBe("UNVERIFIABLE");
    expect(buffettVerdicts[1].verdict).toBe("TRUE");

    // Period mismatch test on JUP (m30 is +0.011%, h24 is -3.64%)
    const snapJup = await resolveTokenEvidence(client, { address: JUP, ticker: "JUP" });
    const mismatchClaim = extractClaimsDeterministic(`$JUP ${JUP} up 0.01% today`).claims;
    const mismatchVerdicts = evaluateAllClaims(mismatchClaim, snapJup);
    expect(mismatchVerdicts[0].verdict).toBe("MISLEADING");

    // Stale data check (>10 min old)
    const staleVerdicts = evaluateAllClaims(
      mismatchClaim,
      snapJup,
      Date.parse(snapJup.tokenData.fetchedAt) + 700_000
    );
    expect(staleVerdicts[0].verdict).toBe("UNVERIFIABLE");

    // Ambiguous ticker resolution picks highest 24h volume / liquidity with explicit note
    const resolvedByTicker = await resolveTokenEvidence(client, { address: null, ticker: "SOL" });
    expect(resolvedByTicker.resolutionNote).toContain("the most traded token with this ticker. Wrong token? Paste its address.");

    // Missing token throws TokenResolutionError
    const emptyClient = new CoinGeckoClient({
      mode: "public",
      fetchFn: async () => new Response("{}", { status: 404 }),
    });
    await expect(
      resolveTokenEvidence(emptyClient, { address: "Missing111111111111111111111111111111111111", ticker: null })
    ).rejects.toThrow(TokenResolutionError);
  });

  it("judges a pump.fun token's market cap against its FDV and says so; other tokens keep an empty market cap unverifiable", async () => {
    const client = makeFixtureClient();
    const snap = await resolveTokenEvidence(client, { address: BUFFETT, ticker: "BUFFETT" });
    const [near] = evaluateAllClaims(extractClaimsDeterministic(`$BUFFETT ${BUFFETT} market cap $48K`).claims, snap);
    expect(near.verdict).toBe("TRUE");
    expect(near.observedDisplay).toContain("FDV");
    const [far] = evaluateAllClaims(extractClaimsDeterministic(`$BUFFETT ${BUFFETT} market cap $5M`).claims, snap);
    expect(far.verdict).toBe("FALSE");
    const notPump = { ...snap, address: BUFFETT.replace(/pump$/, "abcd") };
    const [other] = evaluateAllClaims(extractClaimsDeterministic(`$BUFFETT ${BUFFETT} market cap $48K`).claims, notPump);
    expect(other.verdict).toBe("UNVERIFIABLE");
  });

  it("falls back to template sentence if LLM injects ungrounded numbers", async () => {
    const client = makeFixtureClient();
    const snap = await resolveTokenEvidence(client, { address: JUP, ticker: "JUP" });
    const [claim] = extractClaimsDeterministic(`$JUP ${JUP} liquidity $3.5M`).claims;
    const [verdict] = evaluateAllClaims([claim], snap);

    const sentence = await summarizeVerdict(verdict, {
      openRouterApiKey: "k",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Liquidity is $999.00M and 42x safer." } }],
          }),
          { status: 200 }
        ),
    });
    expect(sentence).toContain("within 10% of the claimed");
    expect(sentence).not.toContain("TRUE:");
    expect(sentence).not.toContain("999");
  });

  it("disambiguates $BONK and $WIF by exact symbol then 24h volume/liquidity", async () => {
    const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const WIF = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
    const WASH = "2Rh4dyNDrs6PRoZDAi8aEUmDjiJR6TFhk6qcYnbpp5Q7";

    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/search/pools") && url.includes("query=WIF")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "p_stacy",
                type: "pool",
                attributes: { name: "STACY / SOL", reserve_in_usd: "21778", volume_usd: { h24: "794314" } },
                relationships: { base_token: { data: { id: `solana_${WASH}` } } },
              },
              {
                id: "p_wif",
                type: "pool",
                attributes: { name: "$WIF / SOL", reserve_in_usd: "4010600", volume_usd: { h24: "174150" } },
                relationships: { base_token: { data: { id: `solana_${WIF}` } } },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/search/pools") && url.includes("query=BONK")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "p_bonk_fake",
                type: "pool",
                attributes: { name: "BONK / SOL", reserve_in_usd: "1000", volume_usd: { h24: "500" } },
                relationships: { base_token: { data: { id: "solana_FakeBonk111111111111111111111111111111111" } } },
              },
              {
                id: "p_bonk_real",
                type: "pool",
                attributes: { name: "BONK / SOL", reserve_in_usd: "3000000", volume_usd: { h24: "950000" } },
                relationships: { base_token: { data: { id: `solana_${BONK}` } } },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes(`/tokens/${WIF}`) && !url.includes("/info") && !url.includes("/pools") && !url.includes("/top_holders")) {
        return new Response(
          JSON.stringify({ data: { id: `solana_${WIF}`, attributes: { address: WIF, name: "dogwifhat", symbol: "$WIF", price_usd: "0.9" } } }),
          { status: 200 }
        );
      }
      if (url.includes(`/tokens/${BONK}`) && !url.includes("/info") && !url.includes("/pools") && !url.includes("/top_holders")) {
        return new Response(
          JSON.stringify({ data: { id: `solana_${BONK}`, attributes: { address: BONK, name: "Bonk", symbol: "Bonk", price_usd: "0.00002" } } }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn });
    const wifSnap = await resolveTokenEvidence(client, { address: null, ticker: "WIF" });
    expect(wifSnap.address).toBe(WIF);
    expect(wifSnap.resolutionNote).toBe(
      "We checked dogwifhat (EKpQ...zcjm), the most traded token with this ticker. Wrong token? Paste its address."
    );

    const bonkSnap = await resolveTokenEvidence(client, { address: null, ticker: "BONK" });
    expect(bonkSnap.address).toBe(BONK);
    expect(bonkSnap.resolutionNote).toBe(
      "We checked Bonk (DezX...B263), the most traded token with this ticker. Wrong token? Paste its address."
    );
  });
});
