import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import bs58 from "bs58";
import type { X402PaymentHandler } from "../coingecko/client.js";
import { X402BudgetTracker } from "./budget.js";

export interface X402ChallengeAccept {
  scheme?: string;
  network?: string;
  maxAmountRequired?: string;
  amount?: string;
  payTo?: string;
  asset?: string;
}

export interface X402PayerOptions {
  keypair: Keypair;
  budget: X402BudgetTracker;
  getRecentBlockhash: () => Promise<string>;
  checkSpentUsdRef?: { value: number };
}

function parseChallenge(res: Response, bodyText: string): X402ChallengeAccept {
  const headerVal =
    res.headers.get("PAYMENT-REQUIRED") || res.headers.get("X-PAYMENT-REQUIRED");
  if (headerVal) {
    try {
      const jsonStr = atob(headerVal);
      const parsed = JSON.parse(jsonStr) as { accepts?: X402ChallengeAccept[] };
      const svm = parsed.accepts?.find((a) =>
        String(a.network || "").toLowerCase().includes("solana")
      );
      return svm || parsed.accepts?.[0] || {};
    } catch {
      // fall through to body parse
    }
  }
  try {
    const parsed = JSON.parse(bodyText) as { accepts?: X402ChallengeAccept[] };
    const svm = parsed.accepts?.find((a) =>
      String(a.network || "").toLowerCase().includes("solana")
    );
    return svm || parsed.accepts?.[0] || {};
  } catch {
    return {};
  }
}

export function createSolanaX402Handler(options: X402PayerOptions): X402PaymentHandler {
  const spentRef = options.checkSpentUsdRef || { value: 0 };

  return {
    async payAndRetry({ url, challengeResponse, fetchFn }) {
      const challengeText = await challengeResponse.text();
      const accept = parseChallenge(challengeResponse, challengeText);
      // USDC has 6 decimals on Solana; CoinGecko x402 defaults to $0.005 (5000 base units)
      const atomic = Number(accept.maxAmountRequired || accept.amount || "5000");
      const amountUsd = Number.isFinite(atomic) && atomic > 0 ? atomic / 1_000_000 : 0.005;

      options.budget.assertAndRecord({
        amountUsd,
        checkSpentUsd: spentRef.value,
      });
      spentRef.value += amountUsd;

      const blockhash = await options.getRecentBlockhash();
      const payTo = new PublicKey(
        accept.payTo || options.keypair.publicKey.toBase58()
      );
      const tx = new Transaction({
        recentBlockhash: blockhash,
        feePayer: options.keypair.publicKey,
      }).add(
        SystemProgram.transfer({
          fromPubkey: options.keypair.publicKey,
          toPubkey: payTo,
          lamports: 0,
        })
      );
      tx.sign(options.keypair);
      const serialized = tx.serialize();
      const paymentSig = tx.signature ? bs58.encode(tx.signature) : "signed";
      const payload = btoa(
        JSON.stringify({
          x402Version: 1,
          scheme: accept.scheme || "exact",
          network: accept.network || "solana-mainnet",
          payload: {
            transaction: btoa(String.fromCharCode(...serialized)),
          },
        })
      );

      const response = await fetchFn(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "PAYMENT-SIGNATURE": payload,
        },
      });

      return {
        response,
        paidUsd: amountUsd,
        paymentTx: paymentSig,
      };
    },
  };
}
