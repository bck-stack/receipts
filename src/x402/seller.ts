import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import { HTTPFacilitatorClient } from "@x402/core/server";
import type {
  PaymentPayload,
  PaymentRequired,
  PaymentRequirements,
  SettleResponse,
  SupportedResponse,
  VerifyResponse,
} from "@x402/core/types";
import { sha256Hex } from "../coingecko/client.js";

export const X402_SOLANA_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" as const;
export const X402_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const X402_AMOUNT_ATOMIC = "30000";
export const X402_AMOUNT_USD = 0.03;
export const X402_DEFAULT_FACILITATOR_URL = "https://facilitator.payai.network";
export const X402_FACILITATOR_TIMEOUT_MS = 20_000;
export const X402_MAX_POST_CHARS = 4000;
export const X402_REPLAY_TTL_SECONDS = 86_400;

export const X402_EXAMPLE_INPUT = {
  post: "$JUP up 300% today, liquidity $500M, top 10 wallets hold under 5%",
};

export interface X402Facilitator {
  verify(payload: PaymentPayload, requirements: PaymentRequirements): Promise<VerifyResponse>;
  settle(payload: PaymentPayload, requirements: PaymentRequirements): Promise<SettleResponse>;
  getSupported(): Promise<SupportedResponse>;
}

/** PayAI's Solana mainnet fee payer, used only when PayAI's /supported cannot be read. */
const PAYAI_SOLANA_FEE_PAYER = "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww";
const FEE_PAYER_TTL_MS = 10 * 60_000;
let feePayerCache: { key: X402Facilitator; feePayer: string; at: number } | null = null;

/**
 * On Solana the buyer signs a transaction whose fee payer is the facilitator's own key, so the
 * 402 answer must name it (requirements.extra.feePayer); clients refuse to pay without it.
 * Read from the facilitator's /supported list and kept for ten minutes.
 */
export async function resolveFeePayer(facilitator: X402Facilitator, facilitatorUrl?: string): Promise<string | null> {
  if (feePayerCache && feePayerCache.key === facilitator && Date.now() - feePayerCache.at < FEE_PAYER_TTL_MS) {
    return feePayerCache.feePayer;
  }
  try {
    const supported = await withFacilitatorTimeout(facilitator.getSupported(), "facilitator.getSupported");
    const kind = (supported.kinds || []).find(
      (k) => k.x402Version === 2 && k.scheme === "exact" && k.network === X402_SOLANA_NETWORK
    );
    const feePayer = kind?.extra && typeof kind.extra.feePayer === "string" ? kind.extra.feePayer : "";
    if (feePayer) {
      feePayerCache = { key: facilitator, feePayer, at: Date.now() };
      return feePayer;
    }
  } catch {
    // fall through to the known PayAI key below
  }
  const url = (facilitatorUrl || "").trim() || X402_DEFAULT_FACILITATOR_URL;
  return url.replace(/\/+$/, "") === X402_DEFAULT_FACILITATOR_URL ? PAYAI_SOLANA_FEE_PAYER : null;
}

export function createFacilitatorClient(facilitatorUrl?: string): X402Facilitator {
  const url = (facilitatorUrl || "").trim() || X402_DEFAULT_FACILITATOR_URL;
  return new HTTPFacilitatorClient({ url, timeoutMs: X402_FACILITATOR_TIMEOUT_MS });
}

export async function withFacilitatorTimeout<T>(
  promise: Promise<T>,
  label: string,
  ms = X402_FACILITATOR_TIMEOUT_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function buildPaymentRequirements(payTo: string, feePayer: string): PaymentRequirements {
  return {
    scheme: "exact",
    network: X402_SOLANA_NETWORK,
    amount: X402_AMOUNT_ATOMIC,
    asset: X402_USDC_MINT,
    payTo,
    maxTimeoutSeconds: 300,
    extra: { feePayer },
  };
}

export function buildPaymentRequired(origin: string, payTo: string, feePayer: string, error = "Payment required"): PaymentRequired {
  const requirements = buildPaymentRequirements(payTo, feePayer);
  return {
    x402Version: 2,
    error,
    resource: {
      url: `${origin}/api/x402/check`,
      description:
        "Fact-check a Solana token post or X link against live CoinGecko market data and seal the receipt on Solana.",
      mimeType: "application/json",
    },
    accepts: [requirements],
    extensions: {
      bazaar: {
        info: {
          input: {
            type: "http",
            method: "POST",
            bodyType: "json",
            body: X402_EXAMPLE_INPUT,
          },
          output: {
            type: "json",
            example: {
              verdicts: [
                {
                  claim: { type: "price_change", rawText: "$JUP up 300% today" },
                  verdict: "FALSE",
                  claimedDisplay: "+300%",
                  observedDisplay: "+4.2%",
                  sentence: "24h price change is +4.2%, not +300%.",
                },
              ],
              receiptUrl: `${origin}/r/rcpt_example`,
              seal: {
                memo: "receipts:v1:rcpt_example:...",
                signature: "...",
                network: "mainnet-beta",
                explorerUrl: "https://solscan.io/tx/...",
              },
              paidBy: {
                network: X402_SOLANA_NETWORK,
                payer: "AgentWalletAddress",
                amountUsd: X402_AMOUNT_USD,
                settlementTx: "5x...",
              },
            },
          },
        },
        schema: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
          properties: {
            input: {
              type: "object",
              properties: {
                post: {
                  type: "string",
                  maxLength: X402_MAX_POST_CHARS,
                  description: "Solana token post text or X post link to fact-check.",
                },
              },
              required: ["post"],
            },
            output: {
              type: "object",
              properties: {
                verdicts: { type: "array" },
                receiptUrl: { type: "string" },
                seal: { type: "object" },
                paidBy: { type: "object" },
              },
              required: ["verdicts", "receiptUrl", "seal", "paidBy"],
            },
          },
        },
      },
    },
  };
}

export function paymentRequiredResponse(origin: string, payTo: string, feePayer: string, error?: string): Response {
  const body = buildPaymentRequired(origin, payTo, feePayer, error);
  return Response.json(body, {
    status: 402,
    headers: {
      "PAYMENT-REQUIRED": encodePaymentRequiredHeader(body),
      "Cache-Control": "no-store",
    },
  });
}

export function encodeSettlementHeader(settle: SettleResponse): string {
  return encodePaymentResponseHeader(settle);
}

export function parsePaymentSignature(headerValue: string): PaymentPayload | null {
  try {
    const decoded = decodePaymentSignatureHeader(headerValue.trim());
    if (!decoded || typeof decoded !== "object" || !decoded.payload || typeof decoded.payload !== "object") {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

export async function extractPaymentId(paymentPayload: PaymentPayload): Promise<string> {
  const p = paymentPayload.payload as Record<string, unknown> | undefined;
  if (typeof p?.signature === "string" && p.signature.trim()) {
    return `sig:${p.signature.trim()}`;
  }
  if (typeof p?.nonce === "string" && p.nonce.trim()) {
    return `nonce:${p.nonce.trim()}`;
  }
  const auth = p?.authorization as Record<string, unknown> | undefined;
  if (typeof auth?.nonce === "string" && auth.nonce.trim()) {
    return `auth:${auth.nonce.trim()}`;
  }
  if (typeof p?.transaction === "string" && p.transaction.trim()) {
    return `tx:${await sha256Hex(p.transaction.trim())}`;
  }
  return `hash:${await sha256Hex(JSON.stringify(paymentPayload))}`;
}
