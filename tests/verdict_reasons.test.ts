import { describe, expect, it } from "vitest";
import type { ExtractedClaim } from "../src/claims/schema.js";
import type { TokenEvidenceSnapshot } from "../src/checker/resolver.js";
import { checkSingleClaim } from "../src/checker/verdict.js";
import { summarizeVerdict } from "../src/checker/summarizer.js";

const NOW_ISO = "2026-12-03T06:00:00Z";
const NOW_MS = Date.parse(NOW_ISO);

function makeSnapshot(overrides: Partial<TokenEvidenceSnapshot> = {}): TokenEvidenceSnapshot {
  const meta = { url: "https://pro-api.coingecko.com/mock", fetchedAt: NOW_ISO, sha256: "abc123" };
  return {
    address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    name: "Jupiter",
    symbol: "JUP",
    coingeckoCoinId: "jupiter-exchange-solana",
    resolutionNote: null,
    ambiguousCandidates: [],
    evidenceList: [],
    totalPaidUsd: 0,
    paymentTxs: [],
    tokenData: {
      ...meta,
      value: {
        data: {
          id: "solana_jup",
          type: "token",
          attributes: {
            address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
            name: "Jupiter",
            symbol: "JUP",
            decimals: 6,
            price_usd: "1.00",
            market_cap_usd: "180000000",
            fdv_usd: "500000000",
            total_reserve_in_usd: "4000000",
            volume_usd: { h24: "12000000" },
          },
          relationships: {
            top_pools: { data: [{ id: "p1", type: "pool" }, { id: "p2", type: "pool" }, { id: "p3", type: "pool" }] },
          },
        },
      },
    } as never,
    tokenInfo: {
      ...meta,
      value: {
        data: {
          attributes: {
            mint_authority: "no",
            freeze_authority: "yes",
            holders: {
              count: 800_000,
              distribution_percentage: { top_10: 60 },
            },
          },
        },
      },
    } as never,
    topHolders: null,
    pools: {
      ...meta,
      value: {
        data: [
          {
            id: "solana_pool1",
            type: "pool",
            attributes: {
              name: "JUP / USDC",
              pool_created_at: new Date(NOW_MS - 100 * 86_400_000).toISOString(),
              reserve_in_usd: "4000000",
              market_cap_usd: "180000000",
              fdv_usd: "500000000",
              volume_usd: { h24: "12000000" },
              price_change_percentage: {
                m5: "0.5",
                m15: "1.0",
                m30: "1.2",
                h1: "5.0",
                h6: "-2.0",
                h24: "12.0",
              },
            },
          },
          { id: "solana_pool2", type: "pool", attributes: {} },
          { id: "solana_pool3", type: "pool", attributes: {} },
        ],
      },
    } as never,
    coinDetails: {
      ...meta,
      value: {
        market_data: {
          ath: { usd: 2.0 },
          ath_change_percentage: { usd: -50.0 },
          price_change_percentage_7d: 20.0,
          price_change_percentage_30d: -10.0,
        },
        tickers: [
          { market: { name: "Binance", identifier: "binance" } },
          { market: { name: "OKX", identifier: "okx" } },
        ],
      },
    } as never,
    trendingPools: {
      ...meta,
      value: {
        data: [
          {
            id: "t1",
            type: "pool",
            relationships: { base_token: { data: { id: "solana_JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" } } },
          },
        ],
      },
    } as never,
    ...overrides,
  };
}

function claim(partial: Partial<ExtractedClaim> & Pick<ExtractedClaim, "type">): ExtractedClaim {
  return { rawText: `${partial.type} test`, ...partial };
}

describe("All 17 claim type reasons, comparators, periods, and LLM direction guard", () => {
  const snap = makeSnapshot();

  it("1. price — TRUE/FALSE across eq, gt, gte, lt, lte", () => {
    expect(checkSingleClaim(claim({ type: "price", value: 1.0, comparator: "eq" }), snap, NOW_MS).reason).toBe(
      "Price now is $1.00, within 10% of the claimed $1.00."
    );
    expect(checkSingleClaim(claim({ type: "price", value: 2.0, comparator: "eq" }), snap, NOW_MS).reason).toBe(
      "Price now is $1.00, more than 10% below the claimed $2.00."
    );
    expect(checkSingleClaim(claim({ type: "price", value: 0.5, comparator: "gt" }), snap, NOW_MS).reason).toBe(
      "Price now is $1.00, above the claimed $0.50."
    );
    expect(checkSingleClaim(claim({ type: "price", value: 2.0, comparator: "gte" }), snap, NOW_MS).reason).toBe(
      "Price now is $1.00, below the claimed $2.00."
    );
    expect(checkSingleClaim(claim({ type: "price", value: 2.0, comparator: "lt" }), snap, NOW_MS).reason).toBe(
      "Price now is $1.00, below the claimed $2.00."
    );
    expect(checkSingleClaim(claim({ type: "price", value: 0.5, comparator: "lte" }), snap, NOW_MS).reason).toBe(
      "Price now is $1.00, above the claimed $0.50."
    );
  });

  it("2. market_cap — TRUE/FALSE across comparators", () => {
    const gtOk = checkSingleClaim(claim({ type: "market_cap", value: 100e6, comparator: "gt" }), snap, NOW_MS);
    expect(gtOk.verdict).toBe("TRUE");
    expect(gtOk.reason).toBe("Market cap now is $180.00M, above the claimed $100.00M.");
    const gtFail = checkSingleClaim(claim({ type: "market_cap", value: 250e6, comparator: "gte" }), snap, NOW_MS);
    expect(gtFail.verdict).toBe("FALSE");
    expect(gtFail.reason).toBe("Market cap now is $180.00M, below the claimed $250.00M.");
    const lteFail = checkSingleClaim(claim({ type: "market_cap", value: 100e6, comparator: "lte" }), snap, NOW_MS);
    expect(lteFail.verdict).toBe("FALSE");
    expect(lteFail.reason).toBe("Market cap now is $180.00M, above the claimed $100.00M.");
  });

  it("2b. market_cap — a posted FDV labelled as market cap stays FALSE and says so", () => {
    // 12 Dec SolTrending MPLX: "Market Cap $44,946,162" against FDV $44.98M, market cap $21.17M.
    const asFdv = checkSingleClaim(claim({ type: "market_cap", value: 501e6, comparator: "eq" }), snap, NOW_MS);
    expect(asFdv.verdict).toBe("FALSE");
    expect(asFdv.observedDisplay).toBe("$180.00M (the posted figure is the FDV, $500.00M)");
    expect(asFdv.reason).toBe(
      "Market cap now is $180.00M, more than 10% below the claimed $501.00M. The posted figure matches the FDV ($500.00M), which also counts tokens not yet in circulation."
    );
    const neither = checkSingleClaim(claim({ type: "market_cap", value: 300e6, comparator: "eq" }), snap, NOW_MS);
    expect(neither.verdict).toBe("FALSE");
    expect(neither.observedDisplay).toBe("$180.00M");
  });

  it("3. fdv — TRUE/FALSE across comparators", () => {
    const eqOk = checkSingleClaim(claim({ type: "fdv", value: 500e6, comparator: "eq" }), snap, NOW_MS);
    expect(eqOk.verdict).toBe("TRUE");
    expect(eqOk.reason).toBe("FDV now is $500.00M, within 10% of the claimed $500.00M.");
    const ltFail = checkSingleClaim(claim({ type: "fdv", value: 300e6, comparator: "lt" }), snap, NOW_MS);
    expect(ltFail.verdict).toBe("FALSE");
    expect(ltFail.reason).toBe("FDV now is $500.00M, above the claimed $300.00M.");
  });

  it("4. liquidity_usd — TRUE/FALSE across comparators", () => {
    const lteOk = checkSingleClaim(claim({ type: "liquidity_usd", value: 5e6, comparator: "lte" }), snap, NOW_MS);
    expect(lteOk.verdict).toBe("TRUE");
    expect(lteOk.reason).toBe("Liquidity now is $4.00M, below the claimed $5.00M.");
    const gteFail = checkSingleClaim(claim({ type: "liquidity_usd", value: 6e6, comparator: "gte" }), snap, NOW_MS);
    expect(gteFail.verdict).toBe("FALSE");
    expect(gteFail.reason).toBe("Liquidity now is $4.00M, below the claimed $6.00M.");
  });

  it("5. volume_24h — TRUE/FALSE across comparators", () => {
    const eqOk = checkSingleClaim(claim({ type: "volume_24h", value: 12e6, comparator: "eq" }), snap, NOW_MS);
    expect(eqOk.verdict).toBe("TRUE");
    expect(eqOk.reason).toBe("24h volume is $12.00M, within 10% of the claimed $12.00M.");
    const eqFail = checkSingleClaim(claim({ type: "volume_24h", value: 5e6, comparator: "eq" }), snap, NOW_MS);
    expect(eqFail.verdict).toBe("FALSE");
    expect(eqFail.reason).toBe("24h volume is $12.00M, more than 10% above the claimed $5.00M.");
  });

  it("6. price_change — TRUE/FALSE across eq, gt, gte, lt, lte and periods", () => {
    const eqOk = checkSingleClaim(claim({ type: "price_change", value: 12, period: "24h", comparator: "eq" }), snap, NOW_MS);
    expect(eqOk.verdict).toBe("TRUE");
    expect(eqOk.reason).toBe("24h price change is 12.00%, within tolerance of the claimed 12.00%.");
    expect(eqOk.reason.toLowerCase()).not.toContain("matches");

    const gteOk = checkSingleClaim(claim({ type: "price_change", value: 10, period: "24h", comparator: "gte" }), snap, NOW_MS);
    expect(gteOk.verdict).toBe("TRUE");
    expect(gteOk.reason).toBe("24h price change is 12.00%, above the claimed 10.00%.");

    const ltFail = checkSingleClaim(claim({ type: "price_change", value: 5, period: "24h", comparator: "lt" }), snap, NOW_MS);
    expect(ltFail.verdict).toBe("FALSE");
    expect(ltFail.reason).toBe("24h price change is 12.00%, above the claimed 5.00%.");

    const eqFail7d = checkSingleClaim(claim({ type: "price_change", value: 50, period: "7d", comparator: "eq" }), snap, NOW_MS);
    expect(eqFail7d.verdict).toBe("FALSE");
    expect(eqFail7d.reason).toBe("7d price change is 20.00%, below the claimed 50.00%.");

    const misleading = checkSingleClaim(claim({ type: "price_change", value: 5, period: "24h", comparator: "eq" }), snap, NOW_MS);
    expect(misleading.verdict).toBe("MISLEADING");
    expect(misleading.reason).toContain("whereas 1h change was 5.00%");
  });

  it("7. holder_concentration — TRUE/FALSE across lte, gte, eq", () => {
    const lteOk = checkSingleClaim(claim({ type: "holder_concentration", value: 70, comparator: "lte", topN: 10 }), snap, NOW_MS);
    expect(lteOk.verdict).toBe("TRUE");
    expect(lteOk.reason).toBe("Top 10 wallets now hold 60.00%, below the claimed 70.00%.");

    const lteFail = checkSingleClaim(claim({ type: "holder_concentration", value: 20, comparator: "lt", topN: 10 }), snap, NOW_MS);
    expect(lteFail.verdict).toBe("FALSE");
    expect(lteFail.reason).toBe("Top 10 wallets now hold 60.00%, above the claimed 20.00%.");

    const eqOk = checkSingleClaim(claim({ type: "holder_concentration", value: 60, comparator: "eq", topN: 10 }), snap, NOW_MS);
    expect(eqOk.verdict).toBe("TRUE");
    expect(eqOk.reason).toBe("Top 10 wallets now hold 60.00%, within 2pp of the claimed 60%.");
  });

  it("8. holders_count — TRUE/FALSE across comparators", () => {
    const gteOk = checkSingleClaim(claim({ type: "holders_count", value: 500_000, comparator: "gte" }), snap, NOW_MS);
    expect(gteOk.verdict).toBe("TRUE");
    expect(gteOk.reason).toBe("Holder count now is 800,000, above the claimed 500,000.");

    const lteFail = checkSingleClaim(claim({ type: "holders_count", value: 100_000, comparator: "lte" }), snap, NOW_MS);
    expect(lteFail.verdict).toBe("FALSE");
    expect(lteFail.reason).toBe("Holder count now is 800,000, above the claimed 100,000.");
  });

  it("9. mint_authority — TRUE/FALSE", () => {
    const ok = checkSingleClaim(claim({ type: "mint_authority", value: 0 }), snap, NOW_MS);
    expect(ok.verdict).toBe("TRUE");
    expect(ok.reason).toBe("Nobody can mint new tokens any more (mint authority renounced), as claimed.");

    const fail = checkSingleClaim(claim({ type: "mint_authority", value: 1 }), snap, NOW_MS);
    expect(fail.verdict).toBe("FALSE");
    expect(fail.reason).toBe("Nobody can mint new tokens any more (mint authority renounced); the post said it is active.");
  });

  it("10. freeze_authority — TRUE/FALSE", () => {
    const ok = checkSingleClaim(claim({ type: "freeze_authority", value: 1 }), snap, NOW_MS);
    expect(ok.verdict).toBe("TRUE");
    expect(ok.reason).toBe("The team can still freeze wallets (freeze authority active), as claimed.");

    const fail = checkSingleClaim(claim({ type: "freeze_authority", value: 0 }), snap, NOW_MS);
    expect(fail.verdict).toBe("FALSE");
    expect(fail.reason).toBe("The team can still freeze wallets (freeze authority active); the post said it is renounced.");
  });

  it("11. token_age — TRUE/FALSE across gte, lte, eq", () => {
    const gteOk = checkSingleClaim(claim({ type: "token_age", value: 30, comparator: "gte" }), snap, NOW_MS);
    expect(gteOk.verdict).toBe("TRUE");
    expect(gteOk.reason).toBe("Pool age now is 100 days, above the claimed 30 days.");

    const lteFail = checkSingleClaim(claim({ type: "token_age", value: 7, comparator: "lt" }), snap, NOW_MS);
    expect(lteFail.verdict).toBe("FALSE");
    expect(lteFail.reason).toBe("Pool age now is 100 days, above the claimed 7 days.");

    const eqFail = checkSingleClaim(claim({ type: "token_age", value: 10, comparator: "eq" }), snap, NOW_MS);
    expect(eqFail.verdict).toBe("FALSE");
    expect(eqFail.reason).toBe("Pool age now is 100 days, above the claimed 10 days.");
  });

  it("12. pool_count — TRUE/FALSE across eq, gt, gte, lt, lte", () => {
    const eqOk = checkSingleClaim(claim({ type: "pool_count", value: 3, comparator: "eq" }), snap, NOW_MS);
    expect(eqOk.verdict).toBe("TRUE");
    expect(eqOk.reason).toBe("CoinGecko tracks 3 pools now, equal to the claimed 3.");

    const gtFail = checkSingleClaim(claim({ type: "pool_count", value: 3, comparator: "gt" }), snap, NOW_MS);
    expect(gtFail.verdict).toBe("FALSE");
    expect(gtFail.reason).toBe("CoinGecko tracks 3 pools now, equal to (not above) the claimed 3.");

    const lteOk = checkSingleClaim(claim({ type: "pool_count", value: 5, comparator: "lte" }), snap, NOW_MS);
    expect(lteOk.verdict).toBe("TRUE");
    expect(lteOk.reason).toBe("CoinGecko tracks 3 pools now, below the claimed 5.");
  });

  it("13. cex_listing — TRUE/FALSE", () => {
    const ok = checkSingleClaim(claim({ type: "cex_listing", targetName: "Binance" }), snap, NOW_MS);
    expect(ok.verdict).toBe("TRUE");
    expect(ok.reason).toBe("CoinGecko lists an active Binance market for this token now.");

    const fail = checkSingleClaim(claim({ type: "cex_listing", targetName: "Coinbase" }), snap, NOW_MS);
    expect(fail.verdict).toBe("FALSE");
    expect(fail.reason).toBe("Coinbase is not among the 2 exchange markets CoinGecko lists for this token now.");
  });

  it("14. ath — TRUE/FALSE across USD and drawdown percent + comparators", () => {
    const usdOk = checkSingleClaim(claim({ type: "ath", value: 2.0, unit: "usd", comparator: "eq" }), snap, NOW_MS);
    expect(usdOk.verdict).toBe("TRUE");
    expect(usdOk.reason).toBe("CoinGecko ATH now is $2.00, within 10% of the claimed $2.00.");

    const usdFail = checkSingleClaim(claim({ type: "ath", value: 5.0, unit: "usd", comparator: "gte" }), snap, NOW_MS);
    expect(usdFail.verdict).toBe("FALSE");
    expect(usdFail.reason).toBe("CoinGecko ATH now is $2.00, below the claimed $5.00.");

    const pctOk = checkSingleClaim(claim({ type: "ath", value: 50, unit: "percent", comparator: "eq" }), snap, NOW_MS);
    expect(pctOk.verdict).toBe("TRUE");
    expect(pctOk.reason).toBe("Drawdown from CoinGecko ATH ($2) now is 50.00%, within 5pp of the claimed 50%.");

    const pctFail = checkSingleClaim(claim({ type: "ath", value: 80, unit: "percent", comparator: "gte" }), snap, NOW_MS);
    expect(pctFail.verdict).toBe("FALSE");
    expect(pctFail.reason).toBe("Drawdown from CoinGecko ATH ($2) now is 50.00%, below the claimed 80.00%.");
  });

  it("15. trending — TRUE/FALSE", () => {
    const ok = checkSingleClaim(claim({ type: "trending", value: 1 }), snap, NOW_MS);
    expect(ok.verdict).toBe("TRUE");
    expect(ok.reason).toBe("Token appears in CoinGecko Solana trending pools now.");

    const notTrendingSnap = makeSnapshot({
      trendingPools: { url: "https://pro-api.coingecko.com/mock", fetchedAt: NOW_ISO, sha256: "x", value: { data: [] } } as never,
    });
    const fail = checkSingleClaim(claim({ type: "trending", value: 1 }), notTrendingSnap, NOW_MS);
    expect(fail.verdict).toBe("FALSE");
    expect(fail.reason).toBe("Token is not in CoinGecko Solana trending pools now.");
  });

  it("16. lp_locked_or_burned — UNVERIFIABLE with explicit 'now' period", () => {
    const v = checkSingleClaim(claim({ type: "lp_locked_or_burned" }), snap, NOW_MS);
    expect(v.verdict).toBe("UNVERIFIABLE");
    expect(v.reason).toBe("CoinGecko API does not expose LP lock or burn status for Solana pools now.");
  });

  it("17. unverifiable — UNVERIFIABLE with plain sentence", () => {
    const v = checkSingleClaim(claim({ type: "unverifiable", rawText: "team is doxxed" }), snap, NOW_MS);
    expect(v.verdict).toBe("UNVERIFIABLE");
    expect(v.reason).toBe("Market data can't show who runs a project.");
  });

  it("rejects LLM sentences contradicting verdict direction and falls back to template", async () => {
    const mcapAbove = checkSingleClaim(claim({ type: "market_cap", value: 100e6, comparator: "gt" }), snap, NOW_MS);
    const badWithin = await summarizeVerdict(mcapAbove, {
      openRouterApiKey: "k",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Market cap now is $180.00M, within 10% of the claimed $100.00M." } }],
          }),
          { status: 200 }
        ),
    });
    expect(badWithin).toBe("Market cap now is $180.00M, above the claimed $100.00M.");

    const badBelow = await summarizeVerdict(mcapAbove, {
      openRouterApiKey: "k",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Market cap now is $180.00M, below the claimed $100.00M." } }],
          }),
          { status: 200 }
        ),
    });
    expect(badBelow).toBe("Market cap now is $180.00M, above the claimed $100.00M.");

    const authRenounced = checkSingleClaim(claim({ type: "mint_authority", value: 0 }), snap, NOW_MS);
    const badActive = await summarizeVerdict(authRenounced, {
      openRouterApiKey: "k",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: "Mint authority is active now." } }],
          }),
          { status: 200 }
        ),
    });
    expect(badActive).toBe("Nobody can mint new tokens any more (mint authority renounced), as claimed.");
  });
});
