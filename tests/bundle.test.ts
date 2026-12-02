import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { extractClaimsDeterministic } from "../src/claims/extractor.js";
import { resolveTokenEvidence } from "../src/checker/resolver.js";
import { evaluateAllClaims } from "../src/checker/verdict.js";
import {
  buildEvidenceBundle,
  canonicalJsonString,
  computeBundleSha256,
} from "../src/bundle/canonical.js";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { createAppHandler } from "../src/index.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

function loadBody(name: string) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;
}

function makeFixtureFetch(): typeof fetch {
  return async (input) => {
    const url = String(input);
    if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadBody("pro_jup_info.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_jup_holders.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadBody("gecko_large_jup_pools.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadBody("pro_jup_token.json")), { status: 200 });
    if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadBody("pro_jup_coin.json")), { status: 200 });
    return new Response("not found", { status: 404 });
  };
}

describe("Evidence bundle", () => {
  it("produces deterministic canonical JSON independent of key insertion order", () => {
    const a = canonicalJsonString({ b: 2, a: { z: 1, y: 2 } });
    const b = canonicalJsonString({ a: { y: 2, z: 1 }, b: 2 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"y":2,"z":1},"b":2}');
  });

  it("builds, stores, serves, and verifies evidence bundles via /r/<id> and verify endpoint", async () => {
    const fetchFn = makeFixtureFetch();
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn });
    const extracted = extractClaimsDeterministic(`$JUP ${JUP} liquidity $3.5M`);
    const snap = await resolveTokenEvidence(client, extracted.tokenQuery);
    const verdicts = evaluateAllClaims(extracted.claims, snap);

    const bundle = await buildEvidenceBundle({
      id: "rcpt_test01",
      inputPost: `$JUP ${JUP} liquidity $3.5M`,
      snapshot: snap,
      verdicts,
    });
    expect(bundle.bundleSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(bundle.seal.memo).toBe(`receipts:v1:rcpt_test01:${bundle.bundleSha256}`);
    expect(await computeBundleSha256(bundle)).toBe(bundle.bundleSha256);

    const store = new MemoryBundleStore();
    await store.put(bundle);

    const app = createAppHandler({ store, fetchFn });
    const getRes = await app(new Request("http://localhost/r/rcpt_test01.json"), {});
    expect(getRes.status).toBe(200);
    const got = (await getRes.json()) as { bundleSha256: string };
    expect(got.bundleSha256).toBe(bundle.bundleSha256);

    const verifyRes = await app(new Request("http://localhost/api/r/rcpt_test01/verify"), {});
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as { hashValid: boolean; computedSha256: string };
    expect(verified.hashValid).toBe(true);
    expect(verified.computedSha256).toBe(bundle.bundleSha256);

    const missingRes = await app(new Request("http://localhost/api/r/nope/verify"), {});
    expect(missingRes.status).toBe(404);
  });
});
