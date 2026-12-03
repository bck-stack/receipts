import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { createAppHandler } from "../src/index.js";
import { verifyMemoOnChain } from "../src/solana/memo.js";

const MEMO = "receipts:v1:rcpt_abc:" + "a".repeat(64);
const SIG = "5mockMemoSig";

function rpcReturning(body: unknown, status = 200): typeof fetch {
  return async () => new Response(JSON.stringify(body), { status });
}

const txWithMemo = (memo: string) => ({
  result: { transaction: { message: { instructions: [{ program: "spl-memo", parsed: memo }] } } },
});

describe("On-chain memo check separates 'different' from 'could not read'", () => {
  it("matched and mismatch only when the transaction was read", async () => {
    const ok = await verifyMemoOnChain({ signature: SIG, expectedMemo: MEMO, rpcUrl: "x", fetchFn: rpcReturning(txWithMemo(MEMO)) });
    expect(ok).toMatchObject({ verified: true, status: "matched" });

    const other = await verifyMemoOnChain({ signature: SIG, expectedMemo: MEMO, rpcUrl: "x", fetchFn: rpcReturning(txWithMemo("receipts:v1:rcpt_abc:" + "b".repeat(64))) });
    expect(other).toMatchObject({ verified: false, status: "mismatch" });
  });

  it("a blocked or failing RPC is 'unreachable', never a mismatch", async () => {
    const blocked = await verifyMemoOnChain({ signature: SIG, expectedMemo: MEMO, rpcUrl: "x", fetchFn: rpcReturning({ error: "blocked" }, 403) });
    expect(blocked).toEqual({ verified: null, status: "unreachable", onChainMemo: null });

    const thrown = await verifyMemoOnChain({
      signature: SIG,
      expectedMemo: MEMO,
      rpcUrl: "x",
      fetchFn: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(thrown.status).toBe("unreachable");
    expect(thrown.verified).toBeNull();
  });

  it("an RPC that has no such transaction is 'not_found', not a mismatch", async () => {
    let calls = 0;
    const res = await verifyMemoOnChain({
      signature: SIG,
      expectedMemo: MEMO,
      rpcUrl: "x",
      retryDelayMs: 0,
      fetchFn: async () => {
        calls++;
        return new Response(JSON.stringify({ result: null }), { status: 200 });
      },
    });
    expect(res).toEqual({ verified: null, status: "not_found", onChainMemo: null });
    expect(calls).toBe(5);
  });

  it("the verify API reports memoStatus and reads devnet seals from devnet even when new seals go to mainnet", async () => {
    const store = new MemoryBundleStore();
    const urls: string[] = [];
    // Store a devnet-sealed bundle directly; the check itself is covered elsewhere.
    const { buildEvidenceBundle } = await import("../src/bundle/canonical.js");
    const bundle = await buildEvidenceBundle({
      id: "rcpt_devnet1",
      inputPost: "$JUP up 5%",
      snapshot: {
        address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
        symbol: "JUP",
        name: "Jupiter",
        coingeckoCoinId: null,
        resolutionNote: null,
        evidenceList: [],
        totalPaidUsd: 0,
        paymentTxs: [],
      } as never,
      verdicts: [],
    });
    await store.put({ ...bundle, seal: { ...bundle.seal, signature: SIG, network: "devnet", explorerUrl: "https://explorer.solana.com/tx/x?cluster=devnet" } });

    const appWithRpc = createAppHandler({
      store,
      fetchFn: async (input) => {
        urls.push(String(input));
        return new Response(JSON.stringify(txWithMemo(bundle.seal.memo)), { status: 200 });
      },
    });
    const res = await appWithRpc(new Request("http://localhost/api/r/rcpt_devnet1/verify"), {
      SOLANA_RPC_URL: "https://solana-rpc.publicnode.com",
    });
    const json = (await res.json()) as { memoStatus: string; memoVerified: boolean | null; hashValid: boolean };
    expect(json.hashValid).toBe(true);
    expect(json.memoStatus).toBe("matched");
    expect(json.memoVerified).toBe(true);
    expect(urls[0]).toBe("https://api.devnet.solana.com");
  });

  it("unsealed receipts report memoStatus 'unsealed'", async () => {
    const store = new MemoryBundleStore();
    const { buildEvidenceBundle } = await import("../src/bundle/canonical.js");
    const bundle = await buildEvidenceBundle({
      id: "rcpt_unsealed1",
      inputPost: "$JUP",
      snapshot: {
        address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
        symbol: "JUP",
        name: "Jupiter",
        coingeckoCoinId: null,
        resolutionNote: null,
        evidenceList: [],
        totalPaidUsd: 0,
        paymentTxs: [],
      } as never,
      verdicts: [],
    });
    await store.put(bundle);
    const app = createAppHandler({ store });
    const json = (await (await app(new Request("http://localhost/api/r/rcpt_unsealed1/verify"), {})).json()) as { memoStatus: string; memoVerified: unknown };
    expect(json.memoStatus).toBe("unsealed");
    expect(json.memoVerified).toBeNull();
  });
});

describe("CLI verifier reads the seal straight from Solana", () => {
  it("uses the public RPC of the receipt's network and reports the status", async () => {
    const { checkSealOnChain } = await import("../scripts/verify.js");
    const { buildEvidenceBundle } = await import("../src/bundle/canonical.js");
    const bundle = await buildEvidenceBundle({
      id: "rcpt_cli1",
      inputPost: "$JUP",
      snapshot: {
        address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
        symbol: "JUP",
        name: "Jupiter",
        coingeckoCoinId: null,
        resolutionNote: null,
        evidenceList: [],
        totalPaidUsd: 0,
        paymentTxs: [],
      } as never,
      verdicts: [],
    });
    expect((await checkSealOnChain(bundle)).status).toBe("unsealed");

    const sealed = { ...bundle, seal: { ...bundle.seal, signature: SIG, network: "mainnet-beta" as const, explorerUrl: "x" } };
    const seen: string[] = [];
    const res = await checkSealOnChain(sealed, {
      fetchFn: async (input) => {
        seen.push(String(input));
        return new Response(JSON.stringify(txWithMemo(bundle.seal.memo)), { status: 200 });
      },
    });
    expect(res.status).toBe("matched");
    expect(seen[0]).toBe("https://api.mainnet-beta.solana.com");
  });
});

describe("Seal network comes from the RPC's genesis hash, not from the URL text", () => {
  it("labels a devnet RPC devnet even when its URL does not say so", async () => {
    const { sealEvidenceBundleOnSolana } = await import("../src/solana/memo.js");
    const { buildEvidenceBundle } = await import("../src/bundle/canonical.js");
    const { Keypair } = await import("@solana/web3.js");
    const bundle = await buildEvidenceBundle({
      id: "rcpt_net1",
      inputPost: "$JUP",
      snapshot: {
        address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
        symbol: "JUP",
        name: "Jupiter",
        coingeckoCoinId: null,
        resolutionNote: null,
        evidenceList: [],
        totalPaidUsd: 0,
        paymentTxs: [],
      } as never,
      verdicts: [],
    });
    const rpcClient = (genesis: string | Error) => ({
      getGenesisHash: async () => {
        if (genesis instanceof Error) throw genesis;
        return genesis;
      },
      getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
      sendRawTransaction: async () => "5sig",
    });
    const payer = Keypair.generate();

    const dev = await sealEvidenceBundleOnSolana({ bundle, payer, rpcUrl: "https://my-private-rpc.example", rpcClient: rpcClient("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") });
    expect(dev.seal.network).toBe("devnet");
    expect(dev.seal.explorerUrl).toContain("?cluster=devnet");

    const main = await sealEvidenceBundleOnSolana({ bundle, payer, rpcUrl: "https://my-private-rpc.example", rpcClient: rpcClient("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") });
    expect(main.seal.network).toBe("mainnet-beta");
    expect(main.seal.explorerUrl).not.toContain("cluster=");

    const fallback = await sealEvidenceBundleOnSolana({ bundle, payer, rpcUrl: "https://api.devnet.solana.com", rpcClient: rpcClient(new Error("down")) });
    expect(fallback.seal.network).toBe("devnet");
  });
});
