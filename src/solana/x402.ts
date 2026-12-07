import { createKeyPairSignerFromBytes } from "@solana/kit";
import type { Keypair } from "@solana/web3.js";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import type { PaymentRequirements } from "@x402/core/types";
import { registerExactSvmScheme } from "@x402/svm/exact/client";
import type { X402PaymentHandler } from "../coingecko/client.js";
import { X402BudgetTracker } from "./budget.js";
import { captureError } from "../observability.js";

export interface X402PayerOptions {
  keypair: Keypair;
  budget: X402BudgetTracker;
  checkSpentUsdRef?: { value: number };
  /** How long to wait for the paid response, which includes on-chain settlement. */
  paidRequestTimeoutMs?: number;
}

/** CoinGecko settles the payment before answering; a slow facilitator must not hang a check. */
export const DEFAULT_PAID_REQUEST_TIMEOUT_MS = 30_000;

function selectSolanaRequirements(
  _version: number,
  requirements: PaymentRequirements[]
): PaymentRequirements {
  const solanaReq = requirements.find((r) =>
    String(r.network || "").toLowerCase().includes("solana")
  );
  if (!solanaReq) {
    throw new Error("No Solana payment option found in x402 402 response.");
  }
  return solanaReq;
}

export function extractUsdcCostFromRequirements(req: PaymentRequirements): number {
  const atomicStr =
    (req as { amount?: string; maxAmountRequired?: string }).amount ||
    (req as { maxAmountRequired?: string }).maxAmountRequired ||
    "5000";
  const atomic = Number(atomicStr);
  return Number.isFinite(atomic) && atomic > 0 ? atomic / 1_000_000 : 0.005;
}

export async function buildOfficialX402HttpClient(keypair: Keypair): Promise<x402HTTPClient> {
  const signer = await createKeyPairSignerFromBytes(keypair.secretKey);
  const client = new x402Client();
  registerExactSvmScheme(client, {
    signer,
    paymentRequirementsSelector: selectSolanaRequirements,
  });
  return new x402HTTPClient(client);
}

export function createSolanaX402Handler(options: X402PayerOptions): X402PaymentHandler {
  const spentRef = options.checkSpentUsdRef || { value: 0 };
  let cachedHttpClientPromise: Promise<x402HTTPClient> | null = null;

  return {
    async payAndRetry({ url, challengeResponse, fetchFn }) {
      const challengeText = await challengeResponse.text();
      let challengeBody: unknown;
      try {
        challengeBody = JSON.parse(challengeText);
      } catch (caught) {
        captureError(caught, "solana/x402.ts:57", "warning");
        challengeBody = undefined;
      }

      if (!cachedHttpClientPromise) {
        cachedHttpClientPromise = buildOfficialX402HttpClient(options.keypair);
      }
      const httpClient = await cachedHttpClientPromise;

      const paymentRequired = httpClient.getPaymentRequiredResponse(
        (name) => challengeResponse.headers.get(name),
        challengeBody
      );
      const selected = selectSolanaRequirements(
        paymentRequired.x402Version,
        paymentRequired.accepts
      );
      const amountUsd = extractUsdcCostFromRequirements(selected);

      options.budget.assertAndRecord({
        amountUsd,
        checkSpentUsd: spentRef.value,
      });
      spentRef.value += amountUsd;

      // Restrict accepts to Solana before generating payload
      const solanaOnlyRequired = {
        ...paymentRequired,
        accepts: [selected],
      };
      const paymentPayload = await httpClient.createPaymentPayload(solanaOnlyRequired);
      const paymentHeaders = httpClient.encodePaymentSignatureHeader(paymentPayload);

      const response = await fetchFn(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          ...paymentHeaders,
        },
        signal: AbortSignal.timeout(options.paidRequestTimeoutMs ?? DEFAULT_PAID_REQUEST_TIMEOUT_MS),
      });

      let paymentTx = "x402-settled";
      try {
        const settle = httpClient.getPaymentSettleResponse((name) =>
          response.headers.get(name)
        );
        if (settle?.transaction) {
          paymentTx = settle.transaction;
        }
      } catch (caught) {
        // A refused payment has no settlement header by design; the caller reports that refusal.
        if (response.ok) captureError(caught, "solana/x402.ts:106", "warning");
        // Fallback when mock server returns 200 without PAYMENT-RESPONSE settlement header
        const payloadObj = paymentPayload.payload as { transaction?: string } | undefined;
        if (payloadObj?.transaction) {
          paymentTx = `tx_${payloadObj.transaction.slice(0, 16)}`;
        }
      }

      return {
        response,
        paidUsd: amountUsd,
        paymentTx,
      };
    },
  };
}
