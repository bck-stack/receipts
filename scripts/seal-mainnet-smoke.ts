/**
 * Solana Memo Seal smoke script (default simulates tx cleanly via simulateTransaction;
 * pass `--send` to submit to SOLANA_MAINNET_RPC_URL once funded).
 */
import fs from "node:fs";
import path from "node:path";
import { buildEvidenceBundle } from "../src/bundle/canonical.js";
import type { TokenEvidenceSnapshot } from "../src/checker/resolver.js";
import { createConnectionMemoRpc, sealEvidenceBundleOnSolana, simulateSealMemoOnSolana } from "../src/solana/memo.js";
import { loadSolanaKeypair } from "../src/solana/wallet.js";

function loadEnvFromFile() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, k, v] = m;
    if (!process.env[k]) process.env[k] = v.replace(/^["']|["']$/g, "");
  }
}

async function main() {
  loadEnvFromFile();
  const shouldSend = process.argv.includes("--send");
  const useDevnet = process.argv.includes("--devnet");
  const keypair = loadSolanaKeypair(process.env.SOLANA_WALLET_SECRET);
  if (!keypair) {
    throw new Error("SOLANA_WALLET_SECRET is required in .env");
  }

  const rpcUrl = useDevnet
    ? process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com"
    : process.env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";

  const fakeTokenData = {
    value: { data: { id: "solana_JUP", type: "token", attributes: { address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", name: "Jupiter", symbol: "JUP" } } },
    raw: "{}",
    url: "https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    fetchedAt: new Date().toISOString(),
    sha256: "0".repeat(64),
    mode: "pro" as const,
  };

  const snapshot: TokenEvidenceSnapshot = {
    address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    symbol: "JUP",
    name: "Jupiter",
    coingeckoCoinId: "jupiter-exchange-solana",
    resolutionNote: null,
    ambiguousCandidates: [],
    evidenceList: [fakeTokenData],
    tokenData: fakeTokenData,
    tokenInfo: null,
    topHolders: null,
    pools: null,
    coinDetails: null,
    trendingPools: null,
    totalPaidUsd: 0,
    paymentTxs: [],
  };

  const sampleBundle = await buildEvidenceBundle({
    id: "rcpt_smoke_01",
    inputPost: "$JUP liquidity $3.5M",
    snapshot,
    verdicts: [],
  });

  if (!shouldSend) {
    const sim = await simulateSealMemoOnSolana({
      memoText: sampleBundle.seal.memo,
      payer: keypair,
      rpcUrl,
      rpcClient: createConnectionMemoRpc(rpcUrl),
    });
    console.log(
      JSON.stringify(
        {
          mode: "simulate",
          rpcUrl,
          memo: sampleBundle.seal.memo,
          payer: keypair.publicKey.toBase58(),
          ...sim,
        },
        null,
        2
      )
    );
    return;
  }

  const sealed = await sealEvidenceBundleOnSolana({
    bundle: sampleBundle,
    payer: keypair,
    rpcUrl,
    rpcClient: createConnectionMemoRpc(rpcUrl),
  });
  console.log("Sealed signature:", sealed.seal.signature);
  console.log("Explorer:", sealed.seal.explorerUrl);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
