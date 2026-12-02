/**
 * CoinGecko x402 Solana smoke script (run with `--send` after funding the wallet with mainnet USDC;
 * default mode simulates the CoinGecko HTTP 402 -> official @x402/svm signed payload without spending).
 */
import fs from "node:fs";
import path from "node:path";
import { CoinGeckoClient, CoinGeckoApiError } from "../src/coingecko/client.js";
import { X402BudgetTracker } from "../src/solana/budget.js";
import { loadSolanaKeypair } from "../src/solana/wallet.js";
import { createSolanaX402Handler } from "../src/solana/x402.js";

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
  const keypair = loadSolanaKeypair(process.env.SOLANA_WALLET_SECRET);
  if (!keypair) {
    throw new Error("SOLANA_WALLET_SECRET is required in .env");
  }

  const budget = new X402BudgetTracker({ perCheckUsd: 0.05, dailyUsd: 1.0 });
  const rpcUrl = process.env.SOLANA_MAINNET_RPC_URL || "https://api.mainnet-beta.solana.com";
  const jupMint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

  if (!shouldSend) {
    // Dry-run mode: fetch live 402 from CoinGecko x402, sign official @x402/svm tx, and simulate it via RPC
    const inner = createSolanaX402Handler({ keypair, budget });
    const result = {
      mode: "simulate",
      payer: keypair.publicKey.toBase58(),
      challengeUrl: `https://pro-api.coingecko.com/api/v3/x402/onchain/simple/networks/solana/token_price/${jupMint}`,
      paymentHeaderCreated: false,
      simulatedOk: false,
      simErr: null as unknown,
      paidUsd: 0,
    };

    try {
      const client = new CoinGeckoClient({
        mode: "x402",
        x402Handler: {
          async payAndRetry({ url, challengeResponse, fetchFn }) {
            let capturedHeader = "";
            try {
              const out = await inner.payAndRetry({
                url,
                challengeResponse,
                fetchFn: async (_u, init) => {
                  const h = (init?.headers || {}) as Record<string, string>;
                  capturedHeader = h["PAYMENT-SIGNATURE"] || h["X-PAYMENT"] || "";
                  result.paymentHeaderCreated = Boolean(capturedHeader);
                  // Do NOT submit to live CoinGecko facilitator in simulate mode
                  return new Response(
                    JSON.stringify({ data: { id: "simulated", attributes: { token_prices: {} } } }),
                    { status: 200 }
                  );
                },
              });
              result.paidUsd = out.paidUsd;
              if (capturedHeader) {
                const decoded = JSON.parse(Buffer.from(capturedHeader, "base64").toString("utf8")) as {
                  payload?: { transaction?: string };
                };
                const txB64 = decoded.payload?.transaction;
                if (txB64) {
                  const simRes = await fetchFn(rpcUrl, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      jsonrpc: "2.0",
                      id: 1,
                      method: "simulateTransaction",
                      params: [txB64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true }],
                    }),
                  });
                  const simJson = (await simRes.json()) as {
                    result?: { value?: { err?: unknown; logs?: string[] } };
                  };
                  result.simErr = simJson.result?.value?.err ?? null;
                  result.simulatedOk = simJson.result?.value?.err === null;
                }
              }
              return out;
            } catch (err) {
              throw err;
            }
          },
        },
      });
      await client.getSimpleTokenPrice([jupMint], "solana");
    } catch (err) {
      if (err instanceof CoinGeckoApiError) {
        console.error("CoinGecko x402 check error:", err.status, err.message);
      } else {
        throw err;
      }
    }
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  // Live paid call mode (only after the wallet is funded with USDC + SOL)
  const client = new CoinGeckoClient({
    mode: "x402",
    x402Handler: createSolanaX402Handler({ keypair, budget }),
  });
  const ev = await client.getSimpleTokenPrice([jupMint], "solana");
  console.log("Paid USDC:", ev.paidUsd, "Payment TX signature:", ev.paymentTx);
  console.log("Explorer:", `https://solscan.io/tx/${ev.paymentTx}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
