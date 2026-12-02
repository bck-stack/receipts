import fs from "node:fs";
import path from "node:path";
import { computeBundleSha256, type EvidenceBundle } from "../src/bundle/canonical.js";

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
  const target = process.argv[2];
  if (!target) {
    console.error("Usage: npm run verify -- <path-to-bundle.json | https://.../r/<id>>");
    process.exitCode = 1;
    return;
  }
  const bundle = await loadInputBundle(target);
  const result = await verifyBundleObject(bundle);
  console.log(JSON.stringify(result, null, 2));
  if (!result.hashValid || !result.memoMatchesBundle) {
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
