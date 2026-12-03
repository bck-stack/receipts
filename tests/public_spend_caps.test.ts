import fs from "node:fs";
import path from "node:path";
import { Keypair } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { createAppHandler, type Env } from "../src/index.js";
import { DailyAllowance, utcDay } from "../src/solana/allowance.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const MAINNET_RPC = "https://mainnet.example-rpc.test";
const DEVNET_RPC = "https://devnet.example-rpc.test";
const POST = `$JUP ${JUP} liquidity $3.5M`;

function loadBody(name: string) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;
}

class MemoryKv {
  readonly map = new Map<string, string>();
  async get(key: string) {
    return this.map.get(key) ?? null;
  }
  async put(key: string, value: string) {
    this.map.set(key, value);
  }
}

/** CoinGecko fixtures; x402 paths answer 402 until a payment header is sent. */
function coingeckoFetch(seen: string[]): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    const paid = Boolean(((init?.headers || {}) as Record<string, string>)["PAYMENT-SIGNATURE"]);
    seen.push(`${paid ? "PAID " : ""}${url}`);
    if (url.includes("/x402/") && !paid) return new Response("{}", { status: 402 });
    if (url.includes(`/tokens/${JUP}/info`)) return Response.json(loadBody("pro_jup_info.json"));
    if (url.includes(`/tokens/${JUP}/top_holders`)) return Response.json(loadBody("pro_jup_holders.json"));
    if (url.includes(`/tokens/${JUP}/pools`)) return Response.json(loadBody("gecko_large_jup_pools.json"));
    if (url.includes(`/tokens/${JUP}`)) return Response.json(loadBody("pro_jup_token.json"));
    if (url.includes("/coins/jupiter-exchange-solana")) return Response.json(loadBody("pro_jup_coin.json"));
    return new Response("not found", { status: 404 });
  };
}

const payingHandler = {
  async payAndRetry({ url, fetchFn }: { url: string; fetchFn: typeof fetch }) {
    const response = await fetchFn(url, { headers: { "PAYMENT-SIGNATURE": "signed" } });
    return { response, paidUsd: 0.005, paymentTx: "paidTxSig" };
  },
};

/** A Solana RPC that records which URL each seal was sent to; `failMainnet` rejects mainnet sends. */
function stubSolanaRpc(sentTo: string[], opts: { failMainnet?: boolean } = {}) {
  const blockhash = Keypair.generate().publicKey.toBase58();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body || "{}")) as { method?: string };
    const isMainnet = url === MAINNET_RPC;
    if (body.method === "getGenesisHash") {
      return Response.json({ result: isMainnet ? MAINNET_GENESIS : DEVNET_GENESIS });
    }
    if (body.method === "getLatestBlockhash") {
      return Response.json({ result: { value: { blockhash, lastValidBlockHeight: 1 } } });
    }
    if (body.method === "sendTransaction") {
      if (isMainnet && opts.failMainnet) {
        return Response.json({ error: { message: "insufficient funds for fee" } });
      }
      sentTo.push(url);
      return Response.json({ result: `${isMainnet ? "main" : "dev"}Sig${sentTo.length}` });
    }
    return new Response("unexpected", { status: 500 });
  });
}

function baseEnv(kv: MemoryKv, extra: Partial<Env> = {}): Env {
  return {
    RECEIPTS_KV: kv as unknown as KVNamespace,
    COINGECKO_API_KEY: "analyst-key",
    SOLANA_WALLET_SECRET: JSON.stringify(Array.from(Keypair.generate().secretKey)),
    SOLANA_RPC_URL: DEVNET_RPC,
    ...extra,
  };
}

async function runCheck(app: ReturnType<typeof createAppHandler>, env: Env) {
  const res = await app(
    new Request("http://localhost/api/check", { method: "POST", body: JSON.stringify({ post: POST }) }),
    env
  );
  expect(res.status).toBe(200);
  return (await res.json()) as {
    costs: { dataCostUsd: number; paymentTxs: string[] };
    seal: { network: string; signature: string | null };
  };
}

const today = () => utcDay(Date.now());

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("DailyAllowance", () => {
  it("allows spending up to the cap, starts again the next UTC day, and allows nothing at cap 0", async () => {
    const kv = new MemoryKv();
    let now = Date.parse("2026-12-04T23:59:00Z");
    const allowance = new DailyAllowance(kv, "x402-usd", 0.1, () => now);

    expect(await allowance.canSpend(0.05)).toBe(true);
    await allowance.record(0.05);
    await allowance.record(0.03);
    expect(await allowance.used()).toBeCloseTo(0.08);
    expect(await allowance.canSpend(0.02)).toBe(true);
    expect(await allowance.canSpend(0.05)).toBe(false);
    expect(kv.map.get("allowance:x402-usd:2026-12-04")).toBe("0.08");

    now = Date.parse("2026-12-05T00:00:30Z");
    expect(await allowance.used()).toBe(0);
    expect(await allowance.canSpend(0.05)).toBe(true);

    expect(await new DailyAllowance(kv, "x402-usd", 0).canSpend(0.001)).toBe(false);
  });
});

describe("Public checks: x402 under a daily cap", () => {
  it("pays with x402 while today's allowance has room, records the spend, then uses the API key", async () => {
    stubSolanaRpc([]);
    const kv = new MemoryKv();
    const seen: string[] = [];
    const app = createAppHandler({ store: new MemoryBundleStore(), fetchFn: coingeckoFetch(seen), x402Handler: payingHandler });
    const env = baseEnv(kv, { PUBLIC_X402_DAILY_USD: "0.054" });

    const paid = await runCheck(app, env);
    expect(paid.costs.dataCostUsd).toBeGreaterThan(0);
    expect(seen.some((u) => u.startsWith("PAID "))).toBe(true);
    const spent = Number(kv.map.get(`allowance:x402-usd:${today()}`));
    expect(spent).toBeCloseTo(paid.costs.dataCostUsd);

    // 0.054 - 0.005 is less than a whole check's budget (0.05): the next check uses the key.
    seen.length = 0;
    const keyed = await runCheck(app, env);
    expect(keyed.costs.dataCostUsd).toBe(0);
    expect(seen.some((u) => u.includes("/x402/"))).toBe(false);
    expect(Number(kv.map.get(`allowance:x402-usd:${today()}`))).toBeCloseTo(spent);
  });

  it("never pays when the public cap is unset", async () => {
    stubSolanaRpc([]);
    const seen: string[] = [];
    const app = createAppHandler({ store: new MemoryBundleStore(), fetchFn: coingeckoFetch(seen), x402Handler: payingHandler });
    const result = await runCheck(app, baseEnv(new MemoryKv()));
    expect(result.costs.dataCostUsd).toBe(0);
    expect(seen.some((u) => u.includes("/x402/"))).toBe(false);
  });

  it("finishes the check with the API key when the wallet cannot pay, and stops paying", async () => {
    let attempts = 0;
    const seen: string[] = [];
    const client = new CoinGeckoClient({
      mode: "pro",
      x402Enabled: true,
      apiKey: "analyst-key",
      fetchFn: coingeckoFetch(seen),
      x402Handler: {
        async payAndRetry() {
          attempts++;
          throw new Error("insufficient USDC");
        },
      },
    });

    const token = await client.getTokenData(JUP);
    expect(token.mode).toBe("pro");
    expect(token.value.data.attributes.symbol).toBe("JUP");
    const pools = await client.searchPools("JUP", "solana").catch(() => null);
    expect(attempts).toBe(1);
    expect(seen.filter((u) => u.includes("/x402/")).length).toBe(1);
    expect(pools === null || pools.mode === "pro").toBe(true);
  });
});

describe("Public receipts: mainnet seals under a daily cap", () => {
  it("seals on mainnet up to the cap, then on the fallback network", async () => {
    const sentTo: string[] = [];
    stubSolanaRpc(sentTo);
    const kv = new MemoryKv();
    const app = createAppHandler({ store: new MemoryBundleStore(), fetchFn: coingeckoFetch([]) });
    const env = baseEnv(kv, { PUBLIC_MAINNET_SEALS_PER_DAY: "2", SOLANA_MAINNET_RPC_URL: MAINNET_RPC });

    const networks: string[] = [];
    for (let i = 0; i < 3; i++) networks.push((await runCheck(app, env)).seal.network);
    expect(networks).toEqual(["mainnet-beta", "mainnet-beta", "devnet"]);
    expect(sentTo).toEqual([MAINNET_RPC, MAINNET_RPC, DEVNET_RPC]);
    expect(kv.map.get(`allowance:mainnet-seals:${today()}`)).toBe("2");
  });

  it("falls back to the other network when the mainnet seal fails, without using up the cap", async () => {
    const sentTo: string[] = [];
    stubSolanaRpc(sentTo, { failMainnet: true });
    const kv = new MemoryKv();
    const app = createAppHandler({ store: new MemoryBundleStore(), fetchFn: coingeckoFetch([]) });
    const env = baseEnv(kv, { PUBLIC_MAINNET_SEALS_PER_DAY: "40", SOLANA_MAINNET_RPC_URL: MAINNET_RPC });

    const result = await runCheck(app, env);
    expect(result.seal.network).toBe("devnet");
    expect(result.seal.signature).toBeTruthy();
    expect(sentTo).toEqual([DEVNET_RPC]);
    expect(kv.map.get(`allowance:mainnet-seals:${today()}`)).toBeUndefined();
  });
});
