import { buildEvidenceBundle, type EvidenceBundle } from "../bundle/canonical.js";
import type { BundleStore } from "../bundle/store.js";
import type { ExtractionResult } from "../claims/schema.js";
import { CoinGeckoClient } from "../coingecko/client.js";
import type { CoinGeckoMode } from "../coingecko/types.js";
import { resolveTokenEvidence } from "./resolver.js";
import { evaluateAllClaims } from "./verdict.js";

/** True when a post names a token and makes at least one claim Receipts can check. */
export function isCheckable(extracted: ExtractionResult): boolean {
  return Boolean(extracted.tokenQuery.address || extracted.tokenQuery.ticker) && extracted.claims.length > 0;
}

/**
 * The check shared by the Telegram bot and the channel watch: CoinGecko evidence for the token,
 * a verdict per claim, the canonical bundle, the Solana seal, and the stored receipt.
 */
export async function runExtractedCheck(params: {
  extracted: ExtractionResult;
  inputPost: string;
  mode: CoinGeckoMode;
  apiKey?: string;
  fetchFn?: typeof fetch;
  nowMs?: number;
  makeId: () => string;
  sealFn?: (bundle: EvidenceBundle) => Promise<EvidenceBundle>;
  store: BundleStore;
  /** Decides from the verdicts whether this check becomes a receipt; nothing is sealed or stored otherwise. */
  keepIf?: (verdicts: ReturnType<typeof evaluateAllClaims>) => boolean;
}) {
  const cgClient = new CoinGeckoClient({ mode: params.mode, apiKey: params.apiKey, fetchFn: params.fetchFn });
  const snapshot = await resolveTokenEvidence(cgClient, params.extracted.tokenQuery, {
    includeTrending: params.extracted.claims.some((c) => c.type === "trending"),
  });
  const verdicts = evaluateAllClaims(params.extracted.claims, snapshot, params.nowMs ?? Date.now());
  if (params.keepIf && !params.keepIf(verdicts)) return null;
  const built = await buildEvidenceBundle({ id: params.makeId(), inputPost: params.inputPost, snapshot, verdicts });
  const bundle = params.sealFn ? await params.sealFn(built) : built;
  await params.store.put(bundle);
  return { bundle, snapshot, verdicts };
}
