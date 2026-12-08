import fs from "node:fs";
import path from "node:path";
import { encodePaymentSignatureHeader, decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import type { PaymentPayload } from "@x402/core/types";
import { describe, expect, it, vi } from "vitest";
import { computeBundleSha256 } from "../src/bundle/canonical.js";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { createAppHandler, type Env } from "../src/index.js";
import {
  X402_AMOUNT_ATOMIC,
  X402_SOLANA_NETWORK,
  X402_USDC_MINT,
  type X402Facilitator,
} from "../src/x402/seller.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const PAY_TO = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const PAYER = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

function loadBody(name: string) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;
}

function makeFixtureFetch(seenUrls: string[] = []): typeof fetch {
  return async (input) => {
    const url = String(input);
    seenUrls.push(url);
    if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadBody("pro_jup_info.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_jup_holders.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadBody("gecko_large_jup_pools.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadBody("pro_jup_token.json")), { status: 200 });
    if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadBody("pro_jup_coin.json")), { status: 200 });
    if (url.includes("search/pools")) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: "solana_jup_pool",
              attributes: {
                name: "JUP / SOL",
                reserve_in_usd: "50000000",
                volume_usd: { h24: "12000000" },
              },
              relationships: {
                base_token: { data: { id: `solana_${JUP}` } },
              },
            },
          ],
        }),
        { status: 200 }
      );
    }
    return new Response("not found", { status: 404 });
  };
}

function makePaymentHeader(sig = "sig-test-1"): string {
  const payload = {
    x402Version: 2,
    accepted: {
      scheme: "exact",
      network: X402_SOLANA_NETWORK,
      amount: X402_AMOUNT_ATOMIC,
      asset: X402_USDC_MINT,
      payTo: PAY_TO,
      maxTimeoutSeconds: 300,
    },
    payload: {
      signature: sig,
      transaction: "AQAAAA==",
    },
  } as unknown as PaymentPayload;
  return encodePaymentSignatureHeader(payload);
}

const baseEnv: Env = {
  RECEIPTS_PAY_TO: PAY_TO,
  COINGECKO_API_KEY: "test-key",
  COINGECKO_API_MODE: "pro",
};

const FEE_PAYER = "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww";
const SUPPORTED = {
  kinds: [{ x402Version: 2, scheme: "exact", network: X402_SOLANA_NETWORK, extra: { feePayer: FEE_PAYER } }],
  extensions: [],
  signers: {},
};

describe("Receipts for agents (x402)", () => {
  it("returns 503 when RECEIPTS_PAY_TO is not configured", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });
    const res = await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ post: `Check ${JUP}` }),
      }),
      {}
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("agent checks are not enabled");
  });

  it("answers an unpaid request with the price whatever its body, and checks the body before verifying a payment", async () => {
    const facilitator: X402Facilitator = { getSupported: vi.fn(async () => SUPPORTED), verify: vi.fn(), settle: vi.fn() };
    const app = createAppHandler({ store: new MemoryBundleStore(), x402Facilitator: facilitator });
    const bodies = ["{bad", JSON.stringify({}), JSON.stringify({ post: "   " }), JSON.stringify({ post: "a".repeat(4001) })];

    // Indexers probe with no body or {}: they must get the 402 and its input schema, not 400.
    const noBody = await app(new Request("https://receipts.example/api/x402/check", { method: "POST" }), baseEnv);
    expect(noBody.status).toBe(402);
    expect(decodePaymentRequiredHeader(noBody.headers.get("PAYMENT-REQUIRED")!).extensions?.bazaar).toBeTruthy();
    for (const body of bodies) {
      const res = await app(new Request("https://receipts.example/api/x402/check", { method: "POST", body }), baseEnv);
      expect(res.status).toBe(402);
    }

    // With a payment attached, a bad body is refused before the payment is verified or settled.
    for (const body of bodies) {
      const res = await app(
        new Request("https://receipts.example/api/x402/check", {
          method: "POST",
          headers: { "PAYMENT-SIGNATURE": makePaymentHeader() },
          body,
        }),
        baseEnv
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toContain("You were not charged.");
    }
    expect(facilitator.verify).not.toHaveBeenCalled();
    expect(facilitator.settle).not.toHaveBeenCalled();
  });

  it("returns 402 with x402 v2 PAYMENT-REQUIRED and Bazaar schema when unpaid", async () => {
    const facilitator: X402Facilitator = {
      getSupported: vi.fn(async () => SUPPORTED),
      verify: vi.fn(),
      settle: vi.fn(),
    };
    const app = createAppHandler({ store: new MemoryBundleStore(), x402Facilitator: facilitator });
    const res = await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ post: `${JUP} liquidity $500M` }),
      }),
      baseEnv
    );
    expect(res.status).toBe(402);
    const hdr = res.headers.get("PAYMENT-REQUIRED");
    expect(hdr).toBeTruthy();
    const decoded = decodePaymentRequiredHeader(hdr!);
    expect(decoded.x402Version).toBe(2);
    expect(decoded.accepts).toHaveLength(1);
    expect(decoded.accepts[0]).toMatchObject({
      scheme: "exact",
      network: X402_SOLANA_NETWORK,
      asset: X402_USDC_MINT,
      amount: X402_AMOUNT_ATOMIC,
      payTo: PAY_TO,
      // Solana buyers build their transaction around the facilitator's fee payer; without it they cannot pay.
      extra: { feePayer: FEE_PAYER },
    });
    const bazaar = decoded.extensions?.bazaar as { info?: { input?: { body?: { post?: string } } } };
    expect(bazaar?.info?.input?.body?.post).toBe(
      "$JUP up 300% today, liquidity $500M, top 10 wallets hold under 5%"
    );
  });

  it("names the fee payer even when the facilitator list is unreachable, and stops for an unknown facilitator", async () => {
    const down: X402Facilitator = {
      getSupported: vi.fn(async () => {
        throw new Error("offline");
      }),
      verify: vi.fn(),
      settle: vi.fn(),
    };
    const req = () =>
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ post: "$JUP up 300% today" }),
      });
    const payai = await createAppHandler({ store: new MemoryBundleStore(), x402Facilitator: down })(req(), baseEnv);
    expect(payai.status).toBe(402);
    expect(decodePaymentRequiredHeader(payai.headers.get("PAYMENT-REQUIRED")!).accepts[0].extra).toEqual({ feePayer: FEE_PAYER });
    const other = await createAppHandler({ store: new MemoryBundleStore(), x402Facilitator: { ...down } })(req(), {
      ...baseEnv,
      X402_FACILITATOR_URL: "https://facilitator.example",
    });
    expect(other.status).toBe(503);
    expect(down.verify).not.toHaveBeenCalled();
  });

  it("answers GET and HEAD on the paid route with the price, and serves /favicon.svg", async () => {
    const facilitator: X402Facilitator = { getSupported: vi.fn(async () => SUPPORTED), verify: vi.fn(), settle: vi.fn() };
    const app = createAppHandler({ store: new MemoryBundleStore(), x402Facilitator: facilitator });
    const get = await app(new Request("https://receipts.example/api/x402/check"), baseEnv);
    expect(get.status).toBe(402);
    expect(decodePaymentRequiredHeader(get.headers.get("PAYMENT-REQUIRED")!).accepts[0]).toMatchObject({
      amount: X402_AMOUNT_ATOMIC,
      payTo: PAY_TO,
      extra: { feePayer: FEE_PAYER },
    });
    const head = await app(new Request("https://receipts.example/api/x402/check", { method: "HEAD" }), baseEnv);
    expect(head.status).toBe(402);
    expect(await head.text()).toBe("");
    expect(facilitator.verify).not.toHaveBeenCalled();
    const opts = await app(new Request("https://receipts.example/api/x402/check", { method: "OPTIONS" }), baseEnv);
    expect(opts.status).toBe(204);
    expect(opts.headers.get("access-control-allow-headers")).toContain("PAYMENT-SIGNATURE");
    for (const method of ["PUT", "DELETE", "PATCH"]) {
      const res = await app(new Request("https://receipts.example/api/x402/check", { method }), baseEnv);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toContain("POST");
    }
    // MCP Streamable HTTP: no SSE stream, so GET/HEAD/DELETE get 405 (8 Dec: HEAD /mcp got 404).
    for (const method of ["GET", "HEAD", "DELETE"]) {
      const res = await app(new Request("https://receipts.example/mcp", { method }), baseEnv);
      expect(res.status).toBe(405);
      expect(res.headers.get("allow")).toContain("POST");
    }
    const mcpOpts = await app(new Request("https://receipts.example/mcp", { method: "OPTIONS" }), baseEnv);
    expect(mcpOpts.status).toBe(204);
    const icon = await app(new Request("https://receipts.example/favicon.svg"), baseEnv);
    expect(icon.status).toBe(200);
    expect(icon.headers.get("content-type")).toContain("image/svg+xml");
  });

  it("returns 402 on invalid payment and makes NO CoinGecko or OpenRouter calls", async () => {
    const seenUrls: string[] = [];
    const facilitator: X402Facilitator = {
      getSupported: vi.fn(async () => SUPPORTED),
      verify: vi.fn(async () => ({ isValid: false, invalidReason: "invalid_signature" })),
      settle: vi.fn(async () => ({ success: true, transaction: "tx1", network: X402_SOLANA_NETWORK })),
    };
    const app = createAppHandler({
      store: new MemoryBundleStore(),
      fetchFn: makeFixtureFetch(seenUrls),
      x402Facilitator: facilitator,
    });

    const res = await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PAYMENT-SIGNATURE": makePaymentHeader("bad-sig"),
        },
        body: JSON.stringify({ post: `${JUP} liquidity $500M` }),
      }),
      baseEnv
    );
    expect(res.status).toBe(402);
    expect(facilitator.verify).toHaveBeenCalledTimes(1);
    expect(facilitator.settle).not.toHaveBeenCalled();
    expect(seenUrls).toHaveLength(0);
  });

  it("verifies before check, settles once after success, stores paidBy outside hash, and verifies cleanly", async () => {
    const seenUrls: string[] = [];
    const store = new MemoryBundleStore();
    const facilitator: X402Facilitator = {
      getSupported: vi.fn(async () => SUPPORTED),
      verify: vi.fn(async () => ({ isValid: true, payer: PAYER })),
      settle: vi.fn(async () => ({
        success: true,
        transaction: "5xSettlementTx1234567890abcdef",
        network: X402_SOLANA_NETWORK,
        payer: PAYER,
      })),
    };
    const app = createAppHandler({
      store,
      fetchFn: makeFixtureFetch(seenUrls),
      x402Facilitator: facilitator,
    });

    const res = await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PAYMENT-SIGNATURE": makePaymentHeader("sig-valid-1"),
        },
        body: JSON.stringify({ post: `${JUP} liquidity $500M` }),
      }),
      baseEnv
    );
    expect(res.status).toBe(200);
    expect(facilitator.verify).toHaveBeenCalledTimes(1);
    expect(facilitator.settle).toHaveBeenCalledTimes(1);
    expect(seenUrls.length).toBeGreaterThan(0);

    const settleHdr = res.headers.get("PAYMENT-RESPONSE");
    expect(settleHdr).toBeTruthy();
    const settled = decodePaymentResponseHeader(settleHdr!);
    expect(settled.transaction).toBe("5xSettlementTx1234567890abcdef");

    const data = (await res.json()) as {
      verdicts: unknown[];
      receiptUrl: string;
      seal: { memo: string };
      paidBy: { network: string; payer: string; amountUsd: number; settlementTx: string };
    };
    expect(data.verdicts.length).toBeGreaterThan(0);
    expect(data.receiptUrl).toMatch(/^https:\/\/receipts\.example\/r\/rcpt_/);
    expect(data.paidBy).toEqual({
      network: X402_SOLANA_NETWORK,
      payer: PAYER,
      amountUsd: 0.03,
      settlementTx: "5xSettlementTx1234567890abcdef",
    });

    const id = data.receiptUrl.split("/r/")[1];
    const stored = await store.get(id);
    expect(stored?.paidBy).toEqual(data.paidBy);
    expect(await computeBundleSha256(stored!)).toBe(stored!.bundleSha256);

    const verifyRes = await app(new Request(`https://receipts.example/api/r/${id}/verify`), baseEnv);
    expect(verifyRes.status).toBe(200);
    const verifyJson = (await verifyRes.json()) as { hashValid: boolean };
    expect(verifyJson.hashValid).toBe(true);

    const pageRes = await app(new Request(`https://receipts.example/r/${id}`), baseEnv);
    const pageHtml = await pageRes.text();
    expect(pageHtml).toContain("Requested and paid by an agent · $0.03 USDC on Solana");
    expect(pageHtml).toContain("https://solscan.io/tx/5xSettlementTx1234567890abcdef");
  });

  it("does not settle when check fails and says user was not charged", async () => {
    const facilitator: X402Facilitator = {
      getSupported: vi.fn(async () => SUPPORTED),
      verify: vi.fn(async () => ({ isValid: true, payer: PAYER })),
      settle: vi.fn(async () => ({ success: true, transaction: "tx-nope", network: X402_SOLANA_NETWORK })),
    };
    const app = createAppHandler({
      store: new MemoryBundleStore(),
      fetchFn: async () => new Response("not found", { status: 404 }),
      x402Facilitator: facilitator,
    });

    const res = await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PAYMENT-SIGNATURE": makePaymentHeader("sig-fail-check"),
        },
        body: JSON.stringify({ post: "$UNKNOWNCOIN up 300% today" }),
      }),
      baseEnv
    );
    expect(res.status).toBe(404);
    expect(facilitator.verify).toHaveBeenCalledTimes(1);
    expect(facilitator.settle).not.toHaveBeenCalled();
    const body = (await res.json()) as { error: string };
    expect(body.error.toLowerCase()).toContain("not charged");
  });

  it("rejects replayed payments with 409 before calling verify", async () => {
    const facilitator: X402Facilitator = {
      getSupported: vi.fn(async () => SUPPORTED),
      verify: vi.fn(async () => ({ isValid: true, payer: PAYER })),
      settle: vi.fn(async () => ({
        success: true,
        transaction: "5xReplayTx",
        network: X402_SOLANA_NETWORK,
        payer: PAYER,
      })),
    };
    const app = createAppHandler({
      store: new MemoryBundleStore(),
      fetchFn: makeFixtureFetch(),
      x402Facilitator: facilitator,
    });
    const sig = makePaymentHeader("sig-replay-1");

    const first = await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": sig },
        body: JSON.stringify({ post: `${JUP} liquidity $500M` }),
      }),
      baseEnv
    );
    expect(first.status).toBe(200);
    expect(facilitator.verify).toHaveBeenCalledTimes(1);

    const second = await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: { "Content-Type": "application/json", "PAYMENT-SIGNATURE": sig },
        body: JSON.stringify({ post: `${JUP} liquidity $500M` }),
      }),
      baseEnv
    );
    expect(second.status).toBe(409);
    expect(facilitator.verify).toHaveBeenCalledTimes(1);
  });

  it("returns 502 with unpaid receipt when settlement fails after a successful check", async () => {
    const store = new MemoryBundleStore();
    const facilitator: X402Facilitator = {
      getSupported: vi.fn(async () => SUPPORTED),
      verify: vi.fn(async () => ({ isValid: true, payer: PAYER })),
      settle: vi.fn(async () => ({
        success: false,
        errorReason: "facilitator_down",
        network: X402_SOLANA_NETWORK,
        transaction: "",
      })),
    };
    const app = createAppHandler({
      store,
      fetchFn: makeFixtureFetch(),
      x402Facilitator: facilitator,
    });

    const res = await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PAYMENT-SIGNATURE": makePaymentHeader("sig-settle-fail"),
        },
        body: JSON.stringify({ post: `${JUP} liquidity $500M` }),
      }),
      baseEnv
    );
    expect(res.status).toBe(502);
    const body = (await res.json()) as {
      unpaid: boolean;
      receiptUrl: string;
      paidBy: { status: string; settlementTx: string | null };
    };
    expect(body.unpaid).toBe(true);
    expect(body.paidBy.status).toBe("unpaid");
    expect(body.paidBy.settlementTx).toBeNull();
    const id = body.receiptUrl.split("/r/")[1];
    const stored = await store.get(id);
    expect(stored?.paidBy?.status).toBe("unpaid");
  });

  it("serves discovery routes and For agents card on home page", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });

    const wk = await app(new Request("https://receipts.example/.well-known/x402"), baseEnv);
    expect(wk.status).toBe(200);
    const wkJson = (await wk.json()) as {
      version: number;
      x402Version: number;
      resources: string[];
      endpoints: Array<{ url: string; price: string; network: string; example: { post: string } }>;
    };
    expect(wkJson.version).toBe(1);
    expect(wkJson.x402Version).toBe(2);
    expect(wkJson.resources).toEqual(["https://receipts.example/api/x402/check"]);
    expect(wkJson.endpoints[0].price).toBe("$0.03");
    expect(wkJson.endpoints[0].network).toBe(X402_SOLANA_NETWORK);

    const oa = await app(new Request("https://receipts.example/openapi.json"), baseEnv);
    expect(oa.status).toBe(200);
    const oaJson = (await oa.json()) as { paths: Record<string, unknown> };
    expect(Object.keys(oaJson.paths)).toEqual(["/api/x402/check"]);

    const llms = await app(new Request("https://receipts.example/llms.txt"), baseEnv);
    expect(llms.status).toBe(200);
    const llmsText = await llms.text();
    const lines = llmsText.trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(5);
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(llmsText).toContain("/api/x402/check");
    expect(llmsText).toContain("$0.03");

    const home = await app(new Request("https://receipts.example/"), baseEnv);
    const homeHtml = await home.text();
    expect(homeHtml).toContain("For agents");
    expect(homeHtml).toContain("/api/x402/check");
  });

  it("handles MCP initialize, tools/list, and unpaid/paid tools/call", async () => {
    const facilitator: X402Facilitator = {
      getSupported: vi.fn(async () => SUPPORTED),
      verify: vi.fn(async () => ({ isValid: true, payer: PAYER })),
      settle: vi.fn(async () => ({
        success: true,
        transaction: "5xMcpTx",
        network: X402_SOLANA_NETWORK,
        payer: PAYER,
      })),
    };
    const app = createAppHandler({
      store: new MemoryBundleStore(),
      fetchFn: makeFixtureFetch(),
      x402Facilitator: facilitator,
    });

    const initRes = await app(
      new Request("https://receipts.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
      }),
      baseEnv
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
    expect(initJson.result.serverInfo.name).toBe("receipts");

    const listRes = await app(
      new Request("https://receipts.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      }),
      baseEnv
    );
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listJson.result.tools.map((t) => t.name)).toEqual(["check_claims"]);

    const unpaidRes = await app(
      new Request("https://receipts.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "check_claims", arguments: { post: `${JUP} liquidity $500M` } },
        }),
      }),
      baseEnv
    );
    const unpaidJson = (await unpaidRes.json()) as {
      result: { isError: boolean; structuredContent: { x402Version: number; accepts: Array<{ amount: string }> } };
    };
    expect(unpaidJson.result.isError).toBe(true);
    expect(unpaidJson.result.structuredContent.x402Version).toBe(2);
    expect(unpaidJson.result.structuredContent.accepts[0].amount).toBe(X402_AMOUNT_ATOMIC);

    const paidRes = await app(
      new Request("https://receipts.example/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "check_claims",
            arguments: { post: `${JUP} liquidity $500M` },
            _meta: { "x402/payment": makePaymentHeader("sig-mcp-1") },
          },
        }),
      }),
      baseEnv
    );
    const paidJson = (await paidRes.json()) as {
      result: { isError?: boolean; structuredContent: { verdicts: unknown[] }; _meta?: Record<string, unknown> };
    };
    expect(paidJson.result.isError).toBeUndefined();
    expect(paidJson.result.structuredContent.verdicts.length).toBeGreaterThan(0);
    expect(paidJson.result._meta?.["x402/payment-response"]).toBeTruthy();
  });

  it("reports checks paid by agents on /recent and /api/recent", async () => {
    const store = new MemoryBundleStore();
    const facilitator: X402Facilitator = {
      getSupported: vi.fn(async () => SUPPORTED),
      verify: vi.fn(async () => ({ isValid: true, payer: PAYER })),
      settle: vi.fn(async () => ({
        success: true,
        transaction: "5xRecentTx",
        network: X402_SOLANA_NETWORK,
        payer: PAYER,
      })),
    };
    const app = createAppHandler({
      store,
      fetchFn: makeFixtureFetch(),
      x402Facilitator: facilitator,
    });

    await app(
      new Request("https://receipts.example/api/x402/check", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PAYMENT-SIGNATURE": makePaymentHeader("sig-recent-1"),
        },
        body: JSON.stringify({ post: `${JUP} liquidity $500M` }),
      }),
      baseEnv
    );

    const recentApi = await app(new Request("https://receipts.example/api/recent"), baseEnv);
    const recentJson = (await recentApi.json()) as { checksPaidByAgents7d: number };
    expect(recentJson.checksPaidByAgents7d).toBe(1);

    const recentHtmlRes = await app(new Request("https://receipts.example/recent"), baseEnv);
    const recentHtml = await recentHtmlRes.text();
    expect(recentHtml).toContain("1 check paid by agents");
  });
});
