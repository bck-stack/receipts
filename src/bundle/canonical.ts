import { sha256Hex } from "../coingecko/client.js";
import type { ClaimVerdict } from "../checker/verdict.js";
import type { TokenEvidenceSnapshot } from "../checker/resolver.js";

export interface BundleSourceRecord {
  url: string;
  fetchedAt: string;
  sha256: string;
  mode: string;
  raw: string;
  paidUsd?: number;
  paymentTx?: string;
}

export interface CoreEvidenceBundle {
  version: "receipts:v1";
  id: string;
  createdAt: string;
  inputPost: string;
  token: {
    address: string;
    symbol: string;
    name: string;
    coingeckoCoinId: string | null;
    resolutionNote: string | null;
  };
  verdicts: ClaimVerdict[];
  sources: BundleSourceRecord[];
  costs: {
    dataCostUsd: number;
    paymentTxs: string[];
  };
}

export interface PaidByInfo {
  network: string;
  payer: string | null;
  amountUsd: number;
  settlementTx: string | null;
  status?: "paid" | "unpaid";
}

export interface EvidenceBundle extends CoreEvidenceBundle {
  bundleSha256: string;
  seal: {
    memo: string;
    signature: string | null;
    network: "devnet" | "mainnet-beta" | "unsealed";
    explorerUrl: string | null;
  };
  paidBy?: PaidByInfo;
}

export function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) {
        out[key] = canonicalizeValue(v);
      }
    }
    return out;
  }
  return value;
}

export function canonicalJsonString(value: unknown): string {
  return JSON.stringify(canonicalizeValue(value));
}

export function extractCoreBundle(bundle: EvidenceBundle | CoreEvidenceBundle): CoreEvidenceBundle {
  return {
    version: bundle.version,
    id: bundle.id,
    createdAt: bundle.createdAt,
    inputPost: bundle.inputPost,
    token: bundle.token,
    verdicts: bundle.verdicts,
    sources: bundle.sources,
    costs: bundle.costs,
  };
}

export async function computeBundleSha256(
  bundle: EvidenceBundle | CoreEvidenceBundle
): Promise<string> {
  return sha256Hex(canonicalJsonString(extractCoreBundle(bundle)));
}

export function formatSealMemo(id: string, sha256: string): string {
  return `receipts:v1:${id}:${sha256}`;
}

/** A bundle from verdicts and the raw evidence behind them (used by call audits). */
export async function buildSealedCore(params: {
  id: string;
  createdAt: string;
  inputPost: string;
  token: CoreEvidenceBundle["token"];
  verdicts: ClaimVerdict[];
  sources: Array<{ url: string; fetchedAt: string; sha256: string; mode: string; raw: string; paidUsd?: number; paymentTx?: string }>;
}): Promise<EvidenceBundle> {
  const paid = params.sources.reduce((s, ev) => s + (ev.paidUsd ?? 0), 0);
  const core: CoreEvidenceBundle = {
    version: "receipts:v1",
    id: params.id,
    createdAt: params.createdAt,
    inputPost: params.inputPost,
    token: params.token,
    verdicts: params.verdicts,
    sources: params.sources.map((ev) => ({
      url: ev.url,
      fetchedAt: ev.fetchedAt,
      sha256: ev.sha256,
      mode: ev.mode,
      raw: ev.raw,
      ...(ev.paidUsd !== undefined ? { paidUsd: ev.paidUsd } : {}),
      ...(ev.paymentTx !== undefined ? { paymentTx: ev.paymentTx } : {}),
    })),
    costs: {
      dataCostUsd: Number(paid.toFixed(6)),
      paymentTxs: params.sources.flatMap((ev) => (ev.paymentTx ? [ev.paymentTx] : [])),
    },
  };
  const bundleSha256 = await computeBundleSha256(core);
  return {
    ...core,
    bundleSha256,
    seal: { memo: formatSealMemo(core.id, bundleSha256), signature: null, network: "unsealed", explorerUrl: null },
  };
}

export async function buildEvidenceBundle(params: {
  id: string;
  createdAt?: string;
  inputPost: string;
  snapshot: TokenEvidenceSnapshot;
  verdicts: ClaimVerdict[];
}): Promise<EvidenceBundle> {
  const core: CoreEvidenceBundle = {
    version: "receipts:v1",
    id: params.id,
    createdAt: params.createdAt || new Date().toISOString(),
    inputPost: params.inputPost,
    token: {
      address: params.snapshot.address,
      symbol: params.snapshot.symbol,
      name: params.snapshot.name,
      coingeckoCoinId: params.snapshot.coingeckoCoinId,
      resolutionNote: params.snapshot.resolutionNote,
    },
    verdicts: params.verdicts,
    sources: params.snapshot.evidenceList.map((ev) => ({
      url: ev.url,
      fetchedAt: ev.fetchedAt,
      sha256: ev.sha256,
      mode: ev.mode,
      raw: ev.raw,
      ...(ev.paidUsd !== undefined ? { paidUsd: ev.paidUsd } : {}),
      ...(ev.paymentTx !== undefined ? { paymentTx: ev.paymentTx } : {}),
    })),
    costs: {
      dataCostUsd: Number(params.snapshot.totalPaidUsd.toFixed(6)),
      paymentTxs: params.snapshot.paymentTxs,
    },
  };

  const bundleSha256 = await computeBundleSha256(core);
  return {
    ...core,
    bundleSha256,
    seal: {
      memo: formatSealMemo(core.id, bundleSha256),
      signature: null,
      network: "unsealed",
      explorerUrl: null,
    },
  };
}
