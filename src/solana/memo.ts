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

export interface MemoRpcClient {
  getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }>;
  sendRawTransaction(rawTx: Uint8Array): Promise<string>;
}

export function createConnectionMemoRpc(rpcUrl: string): MemoRpcClient {
  const conn = new Connection(rpcUrl, "confirmed");
  return {
    getLatestBlockhash: () => conn.getLatestBlockhash("confirmed"),
    sendRawTransaction: (rawTx) =>
      conn.sendRawTransaction(rawTx, { skipPreflight: false }),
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
