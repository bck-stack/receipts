import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import type { EvidenceBundle } from "../bundle/canonical.js";
import { detectSolanaNetwork, explorerTxUrl } from "./wallet.js";
import { captureError } from "../observability.js";
import { fetchRetry } from "../net/fetchRetry.js";

export const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
);

export interface MemoSimulationResult {
  ok: boolean;
  err: unknown;
  logs: string[];
  unitsConsumed: number | null;
  recentBlockhash: string;
}

export interface MemoRpcClient {
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  sendRawTransaction(rawTx: Uint8Array): Promise<string>;
  simulateRawTransaction?(rawTx: Uint8Array): Promise<MemoSimulationResult>;
  getGenesisHash?(): Promise<string>;
}

const RPC_HEADERS = {
  "Content-Type": "application/json",
};

/** Genesis hashes identify the cluster for certain; RPC URLs do not always say "devnet". */
export const GENESIS_HASHES: Record<string, "devnet" | "mainnet-beta"> = {
  "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d": "mainnet-beta",
  EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG: "devnet",
};

/** Ask the RPC which cluster it serves; fall back to the URL only if it cannot answer. */
export async function resolveSealNetwork(rpcUrl: string, rpc: MemoRpcClient): Promise<"devnet" | "mainnet-beta"> {
  if (rpc.getGenesisHash) {
    try {
      const known = GENESIS_HASHES[await rpc.getGenesisHash()];
      if (known) return known;
    } catch (caught) {
      captureError(caught, "solana/memo.ts:genesis", "warning");
    }
  }
  return detectSolanaNetwork(rpcUrl);
}

export function createConnectionMemoRpc(rpcUrl: string, fetchFn?: typeof fetch): MemoRpcClient {
  const f = fetchFn ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  return {
    async getGenesisHash() {
      const res = await fetchRetry(f, rpcUrl, {
        method: "POST",
        headers: RPC_HEADERS,
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash", params: [] }),
      }, { timeoutMs: 8_000 });
      const json = (await res.json()) as { result?: string; error?: { message?: string } };
      if (!json.result) throw new Error(`getGenesisHash failed: ${json.error?.message || res.status}`);
      return json.result;
    },
    async getLatestBlockhash() {
      const res = await fetchRetry(f, rpcUrl, {
        method: "POST",
        headers: RPC_HEADERS,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getLatestBlockhash",
          params: [{ commitment: "confirmed" }],
        }),
      }, { timeoutMs: 8_000 });
      const json = (await res.json()) as {
        result?: { value?: { blockhash: string; lastValidBlockHeight: number } };
        error?: { message?: string };
      };
      if (!json.result?.value?.blockhash) {
        throw new Error(`getLatestBlockhash failed: ${json.error?.message || res.status}`);
      }
      return json.result.value;
    },
    async sendRawTransaction(rawTx) {
      const b64 = Buffer.from(rawTx).toString("base64");
      const res = await fetchRetry(f, rpcUrl, {
        method: "POST",
        headers: RPC_HEADERS,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "sendTransaction",
          params: [b64, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }],
        }),
      }, { timeoutMs: 15_000, connectOnly: true });
      const json = (await res.json()) as { result?: string; error?: { message?: string } };
      if (!json.result) {
        throw new Error(`sendTransaction failed: ${json.error?.message || res.status}`);
      }
      return json.result;
    },
    async simulateRawTransaction(rawTx) {
      const b64 = Buffer.from(rawTx).toString("base64");
      const res = await fetchRetry(f, rpcUrl, {
        method: "POST",
        headers: RPC_HEADERS,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "simulateTransaction",
          params: [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: false }],
        }),
      }, { timeoutMs: 10_000 });
      const json = (await res.json()) as {
        result?: { value?: { err: unknown; logs?: string[]; unitsConsumed?: number } };
        error?: { message?: string };
      };
      if (!json.result?.value) {
        throw new Error(`simulateTransaction failed: ${json.error?.message || res.status}`);
      }
      return {
        ok: json.result.value.err === null,
        err: json.result.value.err,
        logs: json.result.value.logs || [],
        unitsConsumed: json.result.value.unitsConsumed ?? null,
        recentBlockhash: "",
      };
    },
  };
}

export function buildSealMemoTransaction(params: {
  payer: Keypair;
  memoText: string;
  recentBlockhash: string;
}): Transaction {
  const ix = new TransactionInstruction({
    keys: [{ pubkey: params.payer.publicKey, isSigner: true, isWritable: true }],
    programId: MEMO_PROGRAM_ID,
    data: Buffer.from(params.memoText, "utf8"),
  });
  const tx = new Transaction({
    recentBlockhash: params.recentBlockhash,
    feePayer: params.payer.publicKey,
  }).add(ix);
  tx.sign(params.payer);
  return tx;
}

export async function sealEvidenceBundleOnSolana(params: {
  bundle: EvidenceBundle;
  payer: Keypair;
  rpcUrl: string;
  rpcClient?: MemoRpcClient;
}): Promise<EvidenceBundle> {
  const rpc = params.rpcClient || createConnectionMemoRpc(params.rpcUrl);
  const network = await resolveSealNetwork(params.rpcUrl, rpc);
  const { blockhash } = await rpc.getLatestBlockhash();
  const tx = buildSealMemoTransaction({
    payer: params.payer,
    memoText: params.bundle.seal.memo,
    recentBlockhash: blockhash,
  });
  const signature = await rpc.sendRawTransaction(tx.serialize());
  return {
    ...params.bundle,
    seal: {
      ...params.bundle.seal,
      signature,
      network,
      explorerUrl: explorerTxUrl(signature, network),
    },
  };
}

export async function simulateSealMemoOnSolana(params: {
  memoText: string;
  payer: Keypair;
  rpcUrl: string;
  rpcClient?: MemoRpcClient;
}): Promise<MemoSimulationResult> {
  const rpc = params.rpcClient || createConnectionMemoRpc(params.rpcUrl);
  const { blockhash } = await rpc.getLatestBlockhash();
  const tx = buildSealMemoTransaction({
    payer: params.payer,
    memoText: params.memoText,
    recentBlockhash: blockhash,
  });
  if (!rpc.simulateRawTransaction) {
    throw new Error("RPC client does not implement simulateRawTransaction");
  }
  const sim = await rpc.simulateRawTransaction(tx.serialize());
  return { ...sim, recentBlockhash: blockhash };
}

/**
 * matched / mismatch: the transaction was read and its memo compared.
 * not_found: the RPC answered but has no such transaction (wrong network, not confirmed, pruned).
 * unreachable: the RPC could not be queried. Neither of the last two says anything about the receipt.
 */
export type MemoCheckStatus = "matched" | "mismatch" | "not_found" | "unreachable";

export async function verifyMemoOnChain(params: {
  signature: string;
  expectedMemo: string;
  rpcUrl: string;
  fetchFn?: typeof fetch;
  retryDelayMs?: number;
}): Promise<{ verified: boolean | null; status: MemoCheckStatus; onChainMemo: string | null }> {
  const fetchFn = params.fetchFn || fetch;
  const unknown = (status: MemoCheckStatus) => ({ verified: null, status, onChainMemo: null });
  try {
    let payload: {
      result?: {
        meta?: { logMessages?: string[] };
        transaction?: {
          message?: {
            instructions?: Array<{ program?: string; parsed?: unknown }>;
          };
        };
      } | null;
    } = {};
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetchRetry(fetchFn, params.rpcUrl, {
        method: "POST",
        headers: RPC_HEADERS,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getTransaction",
          params: [
            params.signature,
            { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" },
          ],
        }),
      }, { timeoutMs: 8_000 });
      if (!res.ok) {
        captureError(new Error(`getTransaction HTTP ${res.status}`), "solana/memo.ts:verify-rpc", "warning");
        return unknown("unreachable");
      }
      payload = (await res.json()) as typeof payload;
      if (payload.result) break;
      if (attempt < 4) await new Promise((r) => setTimeout(r, params.retryDelayMs ?? 1500));
    }
    if (!payload.result) return unknown("not_found");
    const instructions = payload.result.transaction?.message?.instructions || [];
    for (const ix of instructions) {
      if (ix.program === "spl-memo" && typeof ix.parsed === "string") {
        const verified = ix.parsed === params.expectedMemo;
        return { verified, status: verified ? "matched" : "mismatch", onChainMemo: ix.parsed };
      }
    }
    const logs = payload.result.meta?.logMessages || [];
    const hit = logs.find((l) => l.includes(params.expectedMemo));
    return { verified: Boolean(hit), status: hit ? "matched" : "mismatch", onChainMemo: hit || null };
  } catch (caught) {
    captureError(caught, "solana/memo.ts:verify", "warning");
    return unknown("unreachable");
  }
}
