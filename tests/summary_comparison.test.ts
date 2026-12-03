import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { extractClaimsDeterministic } from "../src/claims/extractor.js";
import { resolveTokenEvidence } from "../src/checker/resolver.js";
import { evaluateAllClaims } from "../src/checker/verdict.js";
import { keepsComparison, summarizeVerdict } from "../src/checker/summarizer.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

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
    if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadFixture("pro_jup_coin.json")), { status: 200 });
    return new Response("not found", { status: 404 });
  };
  return new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn });
}

async function verdictsFor(post: string) {
  const snap = await resolveTokenEvidence(makeFixtureClient(), { address: JUP, ticker: "JUP" });
  return evaluateAllClaims(extractClaimsDeterministic(post).claims, snap);
}

function modelSays(text: string): typeof fetch {
  return async () => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
}

describe("Claimed value and summary keep the comparison", () => {
  it("shows the comparator on dollar claims (over / under)", async () => {
    const [over] = await verdictsFor(`$JUP ${JUP} market cap over $100M`);
    expect(over.claim.type).toBe("market_cap");
    expect(over.claimedDisplay).toBe(">= $100.00M");
    const [exact] = await verdictsFor(`$JUP ${JUP} liquidity $3.5M`);
    expect(exact.claimedDisplay).toBe("$3.50M");
  });

  it("rejects a model sentence that names only the observed number", async () => {
    const [v] = await verdictsFor(`$JUP ${JUP} up 300% today`);
    expect(v.verdict).toBe("FALSE");
    const observed = v.observedDisplay.match(/-?\d+(?:\.\d+)?/)![0];
    expect(keepsComparison(`The observed price change was ${observed}% (24h).`, v)).toBe(false);
    expect(keepsComparison(`The 24h price change is ${observed}%, far below the claimed 300%.`, v)).toBe(true);

    const dropped = await summarizeVerdict(v, {
      openRouterApiKey: "k",
      fetchFn: modelSays(`The observed price change was ${observed}% (24h).`),
    });
    expect(dropped).toContain("300");
    expect(dropped).toContain(observed);

    const kept = await summarizeVerdict(v, {
      openRouterApiKey: "k",
      fetchFn: modelSays(`The 24h price change is ${observed}%, far below the claimed 300%.`),
    });
    expect(kept).toBe(`The 24h price change is ${observed}%, far below the claimed 300%.`);
  });

  it("does not demand numbers when the claim has none (listings, authorities)", async () => {
    const [listing] = await verdictsFor(`$JUP ${JUP} listed on Binance`);
    expect(keepsComparison("Jupiter trades on Binance according to CoinGecko tickers.", listing)).toBe(true);
  });
});

describe("Yes/no claims keep their deterministic sentence", () => {
  it("does not call the model for listings", async () => {
    const [listing] = await verdictsFor(`$JUP ${JUP} listed on Binance`);
    let called = false;
    const s = await summarizeVerdict(listing, {
      openRouterApiKey: "k",
      fetchFn: async () => {
        called = true;
        return new Response(JSON.stringify({ choices: [{ message: { content: "unused" } }] }), { status: 200 });
      },
    });
    expect(called).toBe(false);
    expect(s).toBe("CoinGecko lists an active Binance market for this token now.");
  });
});
