import fs from "node:fs";
import path from "node:path";
import { computeBundleSha256, type EvidenceBundle } from "../src/bundle/canonical.js";
import { verifyMemoOnChain, type MemoCheckStatus } from "../src/solana/memo.js";

/** Public RPCs per network. Run from your own machine, so the check does not depend on the Receipts server. */
const PUBLIC_RPC: Record<string, string> = {
  devnet: "https://api.devnet.solana.com",
  "mainnet-beta": "https://api.mainnet-beta.solana.com",
};

export async function checkSealOnChain(
  bundle: EvidenceBundle,
  opts: { rpcUrl?: string; fetchFn?: typeof fetch } = {}
): Promise<{ status: MemoCheckStatus | "unsealed"; rpcUrl: string | null; signature: string | null }> {
  const signature = bundle.seal?.signature || null;
  if (!signature) return { status: "unsealed", rpcUrl: null, signature };
  const rpcUrl = opts.rpcUrl || PUBLIC_RPC[bundle.seal.network] || PUBLIC_RPC["mainnet-beta"];
  const res = await verifyMemoOnChain({ signature, expectedMemo: bundle.seal.memo, rpcUrl, fetchFn: opts.fetchFn });
  return { status: res.status, rpcUrl, signature };
}

export async function verifyBundleObject(bundle: EvidenceBundle): Promise<{
  id: string;
  hashValid: boolean;
  computedSha256: string;
  bundleSha256: string;
  memo: string;
  memoMatchesBundle: boolean;
  dataCostUsd: number;
  paidCount: number;
}> {
  const computedSha256 = await computeBundleSha256(bundle);
  const hashValid = computedSha256 === bundle.bundleSha256;
  const expectedMemo = `receipts:v1:${bundle.id}:${bundle.bundleSha256}`;
  const memoMatchesBundle = bundle.seal?.memo === expectedMemo;
  const paidCount = (bundle.sources || []).filter((s) => (s.paidUsd || 0) > 0 || Boolean(s.paymentTx)).length;
  return {
    id: bundle.id,
    hashValid,
    computedSha256,
    bundleSha256: bundle.bundleSha256,
    memo: bundle.seal?.memo || "",
    memoMatchesBundle,
    dataCostUsd: bundle.costs?.dataCostUsd || 0,
    paidCount,
  };
}

async function loadInputBundle(target: string): Promise<EvidenceBundle> {
  if (/^https?:\/\//i.test(target)) {
    const jsonUrl = target.endsWith(".json") ? target : `${target.replace(/\/+$/, "")}.json`;
    const res = await fetch(jsonUrl);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${jsonUrl}`);
    return (await res.json()) as EvidenceBundle;
  }
  const abs = path.resolve(process.cwd(), target);
  if (!fs.existsSync(abs)) {
    throw new Error(`File not found: ${abs}`);
  }
  return JSON.parse(fs.readFileSync(abs, "utf8")) as EvidenceBundle;
}

async function main() {
  const args = process.argv.slice(2);
  const target = args.find((a) => !a.startsWith("--"));
  const rpcArg = args.find((a) => a.startsWith("--rpc="));
  if (!target) {
    console.error("Usage: npm run verify -- <path-to-bundle.json | https://.../r/<id>> [--rpc=<solana rpc url>] [--offline]");
    process.exitCode = 1;
    return;
  }
  const bundle = await loadInputBundle(target);
  const result = await verifyBundleObject(bundle);
  const onChain = args.includes("--offline")
    ? { status: "skipped" as const }
    : await checkSealOnChain(bundle, { rpcUrl: rpcArg ? rpcArg.slice("--rpc=".length) : undefined });
  console.log(JSON.stringify({ ...result, onChain }, null, 2));
  if (!result.hashValid || !result.memoMatchesBundle || onChain.status === "mismatch") {
    process.exitCode = 1;
  }
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));

if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
