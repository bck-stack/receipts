import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import type { EvidenceBundle } from "../bundle/canonical.js";
import { detectSolanaNetwork, explorerTxUrl } from "./wallet.js";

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
}

export function createConnectionMemoRpc(rpcUrl: string, fetchFn?: typeof fetch): MemoRpcClient {
  const f = fetchFn ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  return {
    async getLatestBlockhash() {
      const res = await f(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getLatestBlockhash",
          params: [{ commitment: "confirmed" }],
        }),
      });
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
      const res = await f(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "sendTransaction",
          params: [b64, { encoding: "base64", skipPreflight: false, preflightCommitment: "confirmed" }],
        }),
      });
      const json = (await res.json()) as { result?: string; error?: { message?: string } };
      if (!json.result) {
        throw new Error(`sendTransaction failed: ${json.error?.message || res.status}`);
      }
      return json.result;
    },
    async simulateRawTransaction(rawTx) {
      const b64 = Buffer.from(rawTx).toString("base64");
      const res = await f(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "simulateTransaction",
          params: [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: false }],
        }),
      });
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
  const network = detectSolanaNetwork(params.rpcUrl);
  const rpc = params.rpcClient || createConnectionMemoRpc(params.rpcUrl);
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

export async function verifyMemoOnChain(params: {
  signature: string;
  expectedMemo: string;
  rpcUrl: string;
  fetchFn?: typeof fetch;
}): Promise<{ verified: boolean; onChainMemo: string | null }> {
  const fetchFn = params.fetchFn || fetch;
  try {
    const res = await fetchFn(params.rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: [params.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }],
      }),
    });
    if (!res.ok) return { verified: false, onChainMemo: null };
    const payload = (await res.json()) as {
      result?: {
        meta?: { logMessages?: string[] };
        transaction?: {
          message?: {
            instructions?: Array<{ program?: string; parsed?: unknown }>;
          };
        };
      };
    };
    const instructions = payload.result?.transaction?.message?.instructions || [];
    for (const ix of instructions) {
      if (ix.program === "spl-memo" && typeof ix.parsed === "string") {
        return {
          verified: ix.parsed === params.expectedMemo,
          onChainMemo: ix.parsed,
        };
      }
    }
    const logs = payload.result?.meta?.logMessages || [];
    const hit = logs.find((l) => l.includes(params.expectedMemo));
    return {
      verified: Boolean(hit),
      onChainMemo: hit || null,
    };
  } catch {
    return { verified: false, onChainMemo: null };
  }
}
