import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";

export function loadSolanaKeypair(secret?: string): Keypair | null {
  const raw = (secret || "").trim();
  if (!raw) return null;

  if (raw.startsWith("[")) {
    const arr = JSON.parse(raw) as number[];
    return Keypair.fromSecretKey(Uint8Array.from(arr));
  }

  const decoded = bs58.decode(raw);
  return Keypair.fromSecretKey(decoded);
}

export function detectSolanaNetwork(rpcUrl?: string): "devnet" | "mainnet-beta" {
  const u = (rpcUrl || "").toLowerCase();
  if (u.includes("devnet")) return "devnet";
  return "mainnet-beta";
}

export function explorerTxUrl(signature: string, network: "devnet" | "mainnet-beta"): string {
  const cluster = network === "devnet" ? "?cluster=devnet" : "";
  return `https://explorer.solana.com/tx/${signature}${cluster}`;
}
