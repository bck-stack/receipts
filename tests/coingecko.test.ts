import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CoinGeckoApiError, CoinGeckoClient, X402PaymentError } from "../src/coingecko/client.js";
import { BudgetExceededError } from "../src/solana/budget.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");

function loadFixture(name: string) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8"));
}

const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

describe("CoinGeckoClient", () => {
  it("supports pro mode with API key and returns sha256 evidence across all endpoints", async () => {
    const seen: Array<{ url: string; headers: HeadersInit | undefined }> = [];
    const routes: Record<string, string> = {
      [`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/${JUP}`]: "pro_jup_token.json",
      [`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/${JUP}/info`]: "pro_jup_info.json",
      [`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/${JUP}/top_holders`]: "pro_jup_holders.json",
      [`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/${JUP}/pools?page=1`]: "gecko_large_jup_pools.json",
      [`https://pro-api.coingecko.com/api/v3/onchain/networks/solana/trending_pools?page=1`]: "pro_trending_pools.json",
      [`https://pro-api.coingecko.com/api/v3/search?query=JUP`]: "pro_search_jup.json",
      [`https://pro-api.coingecko.com/api/v3/coins/jupiter-exchange-solana?localization=false&tickers=true&market_data=true&community_data=false&developer_data=false`]: "pro_jup_coin.json",
      [`https://pro-api.coingecko.com/api/v3/coins/jupiter-exchange-solana/market_chart?vs_currency=usd&days=1`]: "pro_jup_ohlcv.json",
      [`https://pro-api.coingecko.com/api/v3/simple/price?ids=jupiter-exchange-solana&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true`]: "pro_simple_price.json",
    };

    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push({ url, headers: init?.headers });
      if (url.includes("/onchain/simple/networks/solana/token_price/")) {
        return new Response(
          JSON.stringify({
            data: { id: "x", type: "simple_token_price", attributes: { token_prices: { [JUP]: "0.2385" } } },
          }),
          { status: 200 }
        );
      }
      if (url.includes("/onchain/search/pools")) {
        return new Response(JSON.stringify(loadFixture("pro_trending_pools.json").body), { status: 200 });
      }
      const fname = routes[url];
      if (!fname) return new Response("not found", { status: 404 });
      return new Response(JSON.stringify(loadFixture(fname).body), { status: 200 });
    };

    const client = new CoinGeckoClient({ mode: "pro", apiKey: "secret-key", fetchFn });
    const token = await client.getTokenData(JUP);
    expect(token.value.data.attributes.symbol).toBe("JUP");
    expect(token.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(token.mode).toBe("pro");

    const info = await client.getTokenInfo(JUP);
    expect(info.value.data.attributes.mint_authority).toBe("no");

    const holders = await client.getTopHolders(JUP);
    expect(holders.value.data.attributes.holders.length).toBeGreaterThan(0);

    const pools = await client.getTokenPools(JUP);
    expect(pools.value.data.length).toBeGreaterThan(0);

    const simpleToken = await client.getSimpleTokenPrice([JUP]);
    expect(simpleToken.value.data.attributes.token_prices[JUP]).toBe("0.2385");

    const trending = await client.getTrendingPools();
    expect(trending.value.data.length).toBeGreaterThan(0);

    const poolSearch = await client.searchPools("JUP");
    expect(poolSearch.value.data.length).toBeGreaterThan(0);

    const coinSearch = await client.searchCoins("JUP");
    expect(coinSearch.value.coins[0]?.id).toBe("jupiter-exchange-solana");

    const coin = await client.getCoinDetails("jupiter-exchange-solana");
    expect(coin.value.market_data?.ath?.usd).toBeGreaterThan(0);

    const chart = await client.getCoinMarketChart("jupiter-exchange-solana", 1);
    expect(chart.value.prices.length).toBeGreaterThan(0);

    const sp = await client.getSimplePrice(["jupiter-exchange-solana"]);
    expect(sp.value["jupiter-exchange-solana"]?.usd).toBeGreaterThan(0);

    expect(seen.every((s) => (s.headers as Record<string, string>)["x-cg-pro-api-key"] === "secret-key")).toBe(true);
  });

  it("uses /x402/ without API key in x402 mode and handles 402 payment flow", async () => {
    const tokenBody = loadFixture("pro_jup_token.json").body;
    let sawApiKeyHeader = false;
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      expect(url).toContain("/api/v3/x402/onchain/networks/solana/tokens/");
      const hdrs = (init?.headers || {}) as Record<string, string>;
      if ("x-cg-pro-api-key" in hdrs) sawApiKeyHeader = true;
      if (hdrs["PAYMENT-SIGNATURE"]) {
        return new Response(JSON.stringify(tokenBody), { status: 200 });
      }
      return new Response(JSON.stringify({ error: "payment required" }), { status: 402 });
    };

    const client = new CoinGeckoClient({
      mode: "x402",
      apiKey: "should-not-send",
      fetchFn,
      x402Handler: {
        async payAndRetry({ url, fetchFn: innerFetch }) {
          const response = await innerFetch(url, {
            headers: { "PAYMENT-SIGNATURE": "signed-usdc-payload" },
          });
          return { response, paidUsd: 0.005, paymentTx: "5mockSolanaTxSig" };
        },
      },
    });

    const res = await client.getTokenData(JUP);
    expect(sawApiKeyHeader).toBe(false);
    expect(res.mode).toBe("x402");
    expect(res.paidUsd).toBe(0.005);
    expect(res.paymentTx).toBe("5mockSolanaTxSig");
  });

  it("never pays twice: a paid request that fails or times out is not retried", async () => {
    for (const failure of ["throws", "http503", "badJson"] as const) {
      let payments = 0;
      const client = new CoinGeckoClient({
        mode: "x402",
        fetchFn: async () => new Response("{}", { status: 402 }),
        baseDelayMs: 1,
        sleepFn: async () => {},
        x402Handler: {
          async payAndRetry() {
            payments++;
            if (failure === "throws") throw new DOMException("The operation timed out.", "TimeoutError");
            if (failure === "http503") {
              return { response: new Response("busy", { status: 503 }), paidUsd: 0.005, paymentTx: "sig" };
            }
            return { response: new Response("not json", { status: 200 }), paidUsd: 0.005, paymentTx: "sig" };
          },
        },
      });

      await expect(client.getTokenData(JUP)).rejects.toThrow(X402PaymentError);
      expect(payments).toBe(1);
    }
  });

  it("keeps the seller's reason when a paid request is refused", async () => {
    const client = new CoinGeckoClient({
      mode: "x402",
      fetchFn: async () => new Response("{}", { status: 402 }),
      baseDelayMs: 1,
      sleepFn: async () => {},
      x402Handler: {
        async payAndRetry() {
          const body = JSON.stringify({ error: "invalid_payload", detail: "blockhash expired" });
          return { response: new Response(body, { status: 400 }), paidUsd: 0.005, paymentTx: "sig" };
        },
      },
    });
    await expect(client.getTokenData(JUP)).rejects.toThrow(/HTTP 400: .*blockhash expired/);
  });

  it("stops at once when the x402 budget is spent instead of retrying", async () => {
    let payments = 0;
    const client = new CoinGeckoClient({
      mode: "x402",
      fetchFn: async () => new Response("{}", { status: 402 }),
      baseDelayMs: 1,
      sleepFn: async () => {},
      x402Handler: {
        async payAndRetry() {
          payments++;
          throw new BudgetExceededError("Per-check x402 budget exceeded.");
        },
      },
    });

    await expect(client.getTokenData(JUP)).rejects.toThrow(BudgetExceededError);
    expect(payments).toBe(1);
  });

  it("retries 429/5xx with backoff and routes public mode to geckoterminal", async () => {
    let calls = 0;
    const body = loadFixture("gecko_large_jup_token.json").body;
    const fetchFn: typeof fetch = async (input) => {
      expect(String(input)).toBe(`https://api.geckoterminal.com/api/v2/networks/solana/tokens/${JUP}`);
      calls++;
      if (calls === 1) return new Response("rate limited", { status: 429 });
      if (calls === 2) return new Response("bad gateway", { status: 502 });
      return new Response(JSON.stringify(body), { status: 200 });
    };

    const client = new CoinGeckoClient({
      mode: "public",
      fetchFn,
      baseDelayMs: 1,
      sleepFn: async () => {},
    });
    const res = await client.getTokenData(JUP);
    expect(calls).toBe(3);
    expect(res.mode).toBe("public");
    expect(res.value.data.attributes.symbol).toBe("JUP");

    const failClient = new CoinGeckoClient({
      mode: "public",
      fetchFn: async () => new Response("not found", { status: 404 }),
    });
    await expect(failClient.getTokenData("bad")).rejects.toThrow(CoinGeckoApiError);
  });
});

describe("CoinGecko Demo keys", () => {
  const body = () => JSON.stringify(loadFixture("gecko_large_jup_token.json").body);
  const wrongKeyType = () =>
    new Response(
      JSON.stringify({ status: { error_code: 10010, error_message: "Invalid API Key. Wrong key type. If using a Pro key, your root URL must be pro-api.coingecko.com" } }),
      { status: 401 }
    );

  it("demo mode sends the key to api.coingecko.com with the demo header", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const client = new CoinGeckoClient({
      mode: "demo",
      apiKey: "CG-demo",
      fetchFn: async (input, init) => {
        seen.push({ url: String(input), headers: init?.headers as Record<string, string> });
        return new Response(body(), { status: 200 });
      },
    });
    const res = await client.getTokenData(JUP);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe(`https://api.coingecko.com/api/v3/onchain/networks/solana/tokens/${JUP}`);
    expect(seen[0].headers["x-cg-demo-api-key"]).toBe("CG-demo");
    expect(seen[0].headers["x-cg-pro-api-key"]).toBeUndefined();
    expect(res.mode).toBe("demo");
  });

  it("a Demo key configured as pro switches to the demo root after CoinGecko's error 10010, once", async () => {
    const seen: string[] = [];
    const client = new CoinGeckoClient({
      mode: "pro",
      apiKey: "CG-demo",
      fetchFn: async (input, init) => {
        const url = String(input);
        seen.push(url);
        if (url.startsWith("https://pro-api.coingecko.com/")) return wrongKeyType();
        expect((init?.headers as Record<string, string>)["x-cg-demo-api-key"]).toBe("CG-demo");
        return new Response(body(), { status: 200 });
      },
    });
    const first = await client.getTokenData(JUP);
    const second = await client.getTokenData(JUP);
    expect(first.mode).toBe("demo");
    expect(second.mode).toBe("demo");
    expect(seen.filter((u) => u.startsWith("https://pro-api.coingecko.com/"))).toHaveLength(1);
    expect(seen.filter((u) => u.startsWith("https://api.coingecko.com/api/v3/onchain/"))).toHaveLength(2);
  });

  it("other client errors keep failing as before and carry CoinGecko's error code", async () => {
    const client = new CoinGeckoClient({
      mode: "pro",
      apiKey: "CG-x",
      fetchFn: async () =>
        new Response(JSON.stringify({ status: { error_code: 10005, error_message: "Plan Restricted" } }), { status: 403 }),
    });
    const err = await client.getTokenData(JUP).catch((e) => e);
    expect(err).toBeInstanceOf(CoinGeckoApiError);
    expect(err.errorCode).toBe(10005);
    expect(err.message).toBe("CoinGecko HTTP 403 (error 10005)");
  });
});
