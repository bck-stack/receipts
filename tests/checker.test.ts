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

    // Stale data check (>1h old)
    const staleVerdicts = evaluateAllClaims(
      mismatchClaim,
      snapJup,
      Date.parse(snapJup.tokenData.fetchedAt) + 4_000_000
    );
    expect(staleVerdicts[0].verdict).toBe("UNVERIFIABLE");

    // Ambiguous ticker resolution picks highest liquidity with explicit note
    const resolvedByTicker = await resolveTokenEvidence(client, { address: null, ticker: "SOL" });
    expect(resolvedByTicker.resolutionNote).toContain("picked highest-liquidity");

    // Missing token throws TokenResolutionError
    const emptyClient = new CoinGeckoClient({
      mode: "public",
      fetchFn: async () => new Response("{}", { status: 404 }),
    });
    await expect(
      resolveTokenEvidence(emptyClient, { address: "Missing111111111111111111111111111111111111", ticker: null })
    ).rejects.toThrow(TokenResolutionError);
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
    expect(sentence).toContain("CoinGecko");
    expect(sentence).not.toContain("TRUE:");
    expect(sentence).not.toContain("999");
  });
});
