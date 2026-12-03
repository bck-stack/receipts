import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { describe, expect, it } from "vitest";
import { buildEvidenceBundle } from "../src/bundle/canonical.js";
import { BudgetExceededError, X402BudgetTracker } from "../src/solana/budget.js";
import {
  buildSealMemoTransaction,
  MEMO_PROGRAM_ID,
  sealEvidenceBundleOnSolana,
  verifyMemoOnChain,
} from "../src/solana/memo.js";
import { CoinGeckoClient, isX402SupportedPath } from "../src/coingecko/client.js";
import { loadSolanaKeypair } from "../src/solana/wallet.js";
import { createSolanaX402Handler } from "../src/solana/x402.js";

describe("Solana: budgets, x402 payer, and memo seal", () => {
  it("loads keypairs from JSON byte arrays and base58 strings", () => {
    const kp = Keypair.generate();
    const fromJson = loadSolanaKeypair(JSON.stringify(Array.from(kp.secretKey)));
    const fromB58 = loadSolanaKeypair(bs58.encode(kp.secretKey));
    expect(fromJson?.publicKey.toBase58()).toBe(kp.publicKey.toBase58());
    expect(fromB58?.publicKey.toBase58()).toBe(kp.publicKey.toBase58());
    expect(loadSolanaKeypair("")).toBeNull();
  });

  it("enforces per-check and daily x402 budgets", () => {
    const tracker = new X402BudgetTracker({ perCheckUsd: 0.01, dailyUsd: 0.015 });
    const now = new Date("2026-12-02T12:00:00Z");

    tracker.assertAndRecord({ amountUsd: 0.005, checkSpentUsd: 0, now });
    tracker.assertAndRecord({ amountUsd: 0.005, checkSpentUsd: 0.005, now });
    expect(() =>
      tracker.assertAndRecord({ amountUsd: 0.005, checkSpentUsd: 0.01, now })
    ).toThrow(BudgetExceededError);

    // New check, same day: 0.01 already spent, adding 0.01 exceeds daily 0.015
    expect(() =>
      tracker.assertAndRecord({ amountUsd: 0.01, checkSpentUsd: 0, now })
    ).toThrow(BudgetExceededError);
  });

  it("routes only the 5 CoinGecko x402 endpoints via /x402 and handles official v2 402 -> PAYMENT-SIGNATURE -> 200", async () => {
    expect(isX402SupportedPath("/simple/price?ids=solana")).toBe(true);
    expect(isX402SupportedPath("/onchain/simple/networks/solana/token_price/abc")).toBe(true);
    expect(isX402SupportedPath("/onchain/search/pools?query=JUP")).toBe(true);
    expect(isX402SupportedPath("/onchain/networks/solana/trending_pools")).toBe(true);
    expect(isX402SupportedPath("/onchain/networks/solana/tokens/abc")).toBe(true);
    expect(isX402SupportedPath("/onchain/networks/solana/tokens/abc/info")).toBe(false);
    expect(isX402SupportedPath("/onchain/networks/solana/tokens/abc/top_holders")).toBe(false);
    expect(isX402SupportedPath("/coins/jupiter-exchange-solana")).toBe(false);

    const kp = Keypair.generate();
    const tracker = new X402BudgetTracker({ perCheckUsd: 0.05, dailyUsd: 1.0 });
    const payer = createSolanaX402Handler({ keypair: kp, budget: tracker });

    const paymentRequiredObj = {
      x402Version: 2,
      resource: {
        url: "https://pro-api.coingecko.com/api/v3/x402/simple/price?ids=solana&vs_currencies=usd",
        mimeType: "application/json",
      },
      accepts: [
        {
          scheme: "exact",
          network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
          amount: "5000",
          asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
          payTo: "8XhngTRitTcUJMiaDJ6azw8GRSiFPpwhnmV3HYQLHUpL",
          maxTimeoutSeconds: 60,
          extra: {
            feePayer: "D6ZhtNQ5nT9ZnTHUbqXZsTx5MH2rPFiBBggX4hY1WePM",
          },
        },
      ],
    };
    const settleObj = {
      success: true,
      transaction: "5x402MockedSolanaSettlementSig999",
      network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
    };

    const seenCalls: Array<{ url: string; hasProKey: boolean; hasPaymentSig: boolean }> = [];
    const client = new CoinGeckoClient({
      mode: "pro",
      x402Enabled: true,
      apiKey: "CG-pro-fallback",
      x402Handler: payer,
      fetchFn: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = String(input);
        const hdrs = (init?.headers || {}) as Record<string, string>;
        const hasProKey = Boolean(hdrs["x-cg-pro-api-key"]);
        const hasPaymentSig = Boolean(hdrs["PAYMENT-SIGNATURE"] || hdrs["X-PAYMENT"]);
        seenCalls.push({ url: u, hasProKey, hasPaymentSig });

        if (u.includes("/x402/") && !hasPaymentSig) {
          return new Response(JSON.stringify({ error: "Payment required" }), {
            status: 402,
            headers: {
              "payment-required": Buffer.from(JSON.stringify(paymentRequiredObj)).toString("base64"),
            },
          });
        }
        return new Response(JSON.stringify({ solana: { usd: 72.3 } }), {
          status: 200,
          headers: {
            "PAYMENT-RESPONSE": Buffer.from(JSON.stringify(settleObj)).toString("base64"),
          },
        });
      }) as typeof fetch,
    });

    const ev = await client.getSimplePrice(["solana"]);
    expect(ev.mode).toBe("x402");
    expect(ev.paidUsd).toBe(0.005);
    expect(ev.paymentTx).toBe("5x402MockedSolanaSettlementSig999");
    expect(seenCalls.length).toBe(2);
    expect(seenCalls[0].hasProKey).toBe(false);
    expect(seenCalls[1].hasPaymentSig).toBe(true);
  }, 15_000);

  it("builds, signs, sends, and verifies Memo seal transactions with mocked RPC", async () => {
    const kp = Keypair.generate();
    const bundle = await buildEvidenceBundle({
      id: "rcpt_memo01",
      inputPost: "$JUP test",
      snapshot: {
        address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
        symbol: "JUP",
        name: "Jupiter",
        coingeckoCoinId: "jupiter-exchange-solana",
        resolutionNote: null,
        ambiguousCandidates: [],
        evidenceList: [],
        tokenData: {
          value: { data: { id: "x", type: "token", attributes: { address: "x", name: "Jupiter", symbol: "JUP" } } },
          raw: "{}",
          url: "https://pro-api.coingecko.com/api/v3/test",
          fetchedAt: "2026-12-02T18:00:00Z",
          sha256: "a".repeat(64),
          mode: "pro",
        },
        tokenInfo: null,
        topHolders: null,
        pools: null,
        coinDetails: null,
        trendingPools: null,
        totalPaidUsd: 0,
        paymentTxs: [],
      },
      verdicts: [],
    });

    const tx = buildSealMemoTransaction({
      payer: kp,
      memoText: bundle.seal.memo,
      recentBlockhash: "11111111111111111111111111111111",
    });
    expect(tx.instructions[0]?.programId.toBase58()).toBe(MEMO_PROGRAM_ID.toBase58());
    expect(tx.instructions[0]?.data.toString("utf8")).toBe(bundle.seal.memo);

    const sealed = await sealEvidenceBundleOnSolana({
      bundle,
      payer: kp,
      rpcUrl: "https://api.devnet.solana.com",
      rpcClient: {
        getLatestBlockhash: async () => ({
          blockhash: "11111111111111111111111111111111",
          lastValidBlockHeight: 123,
        }),
        sendRawTransaction: async () => "5mockDevnetMemoSig12345",
      },
    });
    expect(sealed.seal.network).toBe("devnet");
    expect(sealed.seal.signature).toBe("5mockDevnetMemoSig12345");
    expect(sealed.seal.explorerUrl).toContain("?cluster=devnet");

    const verified = await verifyMemoOnChain({
      signature: "5mockDevnetMemoSig12345",
      expectedMemo: sealed.seal.memo,
      rpcUrl: "https://api.devnet.solana.com",
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            result: {
              transaction: {
                message: {
                  instructions: [{ program: "spl-memo", parsed: sealed.seal.memo }],
                },
              },
            },
          }),
          { status: 200 }
        ),
    });
    expect(verified.verified).toBe(true);
    expect(verified.onChainMemo).toBe(sealed.seal.memo);
  });
});
