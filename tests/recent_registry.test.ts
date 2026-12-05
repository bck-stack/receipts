import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildEvidenceBundle, type EvidenceBundle } from "../src/bundle/canonical.js";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { resolveTokenEvidence } from "../src/checker/resolver.js";
import { evaluateAllClaims } from "../src/checker/verdict.js";
import { extractClaimsDeterministic } from "../src/claims/extractor.js";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { createAppHandler } from "../src/index.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const loadBody = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;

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

async function receipt(id: string, post: string, sealed: boolean): Promise<EvidenceBundle> {
  const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: makeFixtureFetch() });
  const extracted = extractClaimsDeterministic(post);
  const snap = await resolveTokenEvidence(client, extracted.tokenQuery);
  const bundle = await buildEvidenceBundle({ id, inputPost: post, snapshot: snap, verdicts: evaluateAllClaims(extracted.claims, snap) });
  if (!sealed) return bundle;
  return {
    ...bundle,
    seal: {
      ...bundle.seal,
      signature: "5sigMainnet",
      network: "mainnet-beta",
      explorerUrl: "https://explorer.solana.com/tx/5sigMainnet",
    },
  };
}

describe("Public registry (/recent)", () => {
  it("shows the week's totals, the tokens with the most wrong claims, and a seal link on every sealed row", async () => {
    const store = new MemoryBundleStore();
    await store.put(await receipt("rcpt_a", `$JUP ${JUP} up 300% today, liquidity $3.5M`, true));
    await store.put(await receipt("rcpt_b", `$JUP ${JUP} liquidity $3.5M`, false));
    const app = createAppHandler({ store });

    const html = await (await app(new Request("http://localhost/recent"), {})).text();

    expect(html).toContain("2 checks, 1 of 3 claims did not match the data, 1 of the 2 checks sealed on Solana mainnet");
    expect(html).toContain("Tokens with the most wrong claims");
    expect(html).toContain('href="https://explorer.solana.com/tx/5sigMainnet"');
    expect(html).toContain("Sealed on Solana mainnet ↗");
    expect(html).toContain("Not sealed");
    expect(html).toMatch(/FALSE: claimed <b>[^<]+<\/b>, data shows <b>[^<]+<\/b>/);

    const api = (await (await app(new Request("http://localhost/api/recent"), {})).json()) as {
      receipts: Array<{ id: string; wrongClaims: number; seal: { network: string; explorerUrl: string | null } }>;
    };
    const a = api.receipts.find((r) => r.id === "rcpt_a");
    expect(a?.seal.explorerUrl).toBe("https://explorer.solana.com/tx/5sigMainnet");
    expect(a?.wrongClaims).toBe(1);
  });
});
