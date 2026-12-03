import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { createAppHandler } from "../src/index.js";
import { BudgetExceededError } from "../src/solana/budget.js";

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

describe("Web UI", () => {
  it("serves accessible home HTML with Try an example buttons and handles empty/budget errors", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore(), fetchFn: makeFixtureFetch() });
    const home = await app(new Request("http://localhost/"), {});
    expect(home.status).toBe(200);
    const html = await home.text();
    expect(html).toContain("Data by CoinGecko API");
    expect(html).toContain('for="post-input"');
    expect(html).toContain("Try an example:");
    expect(html).toContain("Mostly true");
    expect(html).toContain("Mostly false");
    expect(html).toContain("Mixed");

    const empty = await app(
      new Request("http://localhost/api/check", {
        method: "POST",
        body: JSON.stringify({ post: "   " }),
      }),
      {}
    );
    expect(empty.status).toBe(400);

    const budgetApp = createAppHandler({
      store: new MemoryBundleStore(),
      fetchFn: makeFixtureFetch(),
      x402Handler: {
        async payAndRetry() {
          throw new BudgetExceededError("Per-check x402 budget exceeded");
        },
      },
    });
    const budgetFail = await budgetApp(
      new Request("http://localhost/api/check", {
        method: "POST",
        body: JSON.stringify({ post: `$JUP ${JUP} liquidity $3.5M` }),
      }),
      {}
    );
    expect(budgetFail.status).toBe(200);
  });

  it("streams progress steps, hides technical proof above Proof section, and renders 1200x630 PNG OG card", async () => {
    const store = new MemoryBundleStore();
    const app = createAppHandler({ store, fetchFn: makeFixtureFetch() });

    const streamRes = await app(
      new Request("http://localhost/api/check/stream", {
        method: "POST",
        body: JSON.stringify({ post: `$JUP ${JUP} up 300% today, liquidity $3.5M` }),
      }),
      {}
    );
    expect(streamRes.status).toBe(200);
    const lines = (await streamRes.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(lines.some((l) => l.step === "extracted")).toBe(true);
    expect(lines.some((l) => l.step === "fetching")).toBe(true);
    const done = lines.find((l) => l.step === "done");
    expect(done?.bundle?.id).toMatch(/^rcpt_/);

    const share = await app(new Request(`http://localhost/r/${done.bundle.id}`), {});
    expect(share.status).toBe(200);
    const shareHtml = await share.text();
    expect(shareHtml).toContain(`property="og:image" content="http://localhost/r/${done.bundle.id}/card.png"`);
    expect(shareHtml).toContain(`name="twitter:image" content="http://localhost/r/${done.bundle.id}/card.png"`);
    expect(shareHtml).toContain("Share on X");
    expect(shareHtml).toContain("Copy link");
    expect(shareHtml).toContain("See the data");
    expect(shareHtml).toContain("Not sealed on Solana: no seal transaction was sent for this check.");
    expect(shareHtml).not.toContain("wallet not funded");
    expect(shareHtml).toContain("Data by CoinGecko API");
    expect(shareHtml).not.toContain("Data: CoinGecko API · Data by");
    expect(shareHtml).toContain("Data by CoinGecko API");

    // Strip head/script/style and split at #proof-section to verify NO SHA-256/mint/memo above Proof!
    const bodyOnly = shareHtml
      .replace(/<head[\s\S]*?<\/head>/i, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "");
    const proofIdx = bodyOnly.indexOf('id="proof-section"');
    expect(proofIdx).toBeGreaterThan(0);
    const aboveProof = bodyOnly.slice(0, proofIdx);
    const inProof = bodyOnly.slice(proofIdx);

    expect(aboveProof).not.toMatch(/sha-?256/i);
    expect(aboveProof).not.toMatch(/\bmint\b/i);
    expect(aboveProof).not.toMatch(/\bmemo\b/i);
    expect(aboveProof).toContain("Claimed");
    expect(aboveProof).toContain("Actually");

    expect(inProof).toContain("Bundle SHA-256");
    expect(inProof).toContain("Token mint address");
    expect(inProof).toContain("Memo text: receipts:v1:");
    expect(inProof).toContain("Verify hash &amp; on-chain memo");

    // 1200x630 PNG OG card verification
    const pngRes = await app(new Request(`http://localhost/r/${done.bundle.id}/card.png`), {});
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("Content-Type")).toBe("image/png");
    const buf = Buffer.from(await pngRes.arrayBuffer());
    expect(buf[0]).toBe(0x89);
    expect(buf[1]).toBe(0x50);
    expect(buf[2]).toBe(0x4e);
    expect(buf[3]).toBe(0x47);
    expect(buf.readUInt32BE(16)).toBe(1200);
    expect(buf.readUInt32BE(20)).toBe(630);

    const og = await app(new Request(`http://localhost/r/${done.bundle.id}/og.svg`), {});
    expect(og.status).toBe(200);
    expect(og.headers.get("Content-Type")).toContain("image/svg+xml");
  });

  it("renders Can't check label, singular doesn't match grammar, deduplicates Bonk token header, and shows sealed state when signature exists", async () => {
    const store = new MemoryBundleStore();
    const BONK = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
    const bonkFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes(`/tokens/${BONK}/info`)) return new Response(JSON.stringify(loadBody("pro_mid_bonk_info.json")), { status: 200 });
      if (u.includes(`/tokens/${BONK}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_mid_bonk_holders.json")), { status: 200 });
      if (u.includes(`/tokens/${BONK}/pools`)) return new Response(JSON.stringify(loadBody("gecko_mid_bonk_pools.json")), { status: 200 });
      if (u.includes(`/tokens/${BONK}`)) return new Response(JSON.stringify(loadBody("gecko_mid_bonk_token.json")), { status: 200 });
      return new Response("not found", { status: 404 });
    };

    const app = createAppHandler({
      store,
      fetchFn: bonkFetch,
      sealBundleFn: async (bundle) => ({
        ...bundle,
        seal: {
          ...bundle.seal,
          network: "devnet",
          signature: "5FakeDevnetSig1111111111111111111111111111111",
          explorerUrl: "https://explorer.solana.com/tx/5FakeDevnetSig1111111111111111111111111111111?cluster=devnet",
        },
      }),
    });

    const res = await app(
      new Request("http://localhost/api/check", {
        method: "POST",
        body: JSON.stringify({
          post: `$BONK ${BONK} market cap over $100M, up 400% today, team is fully doxxed`,
        }),
      }),
      {}
    );
    expect(res.status).toBe(200);
    const bundle = (await res.json()) as { id: string };
    const shareHtml = await (await app(new Request(`http://localhost/r/${bundle.id}`), {})).text();

    expect(shareHtml).toContain("1 of 3 claims doesn&#39;t match the data");
    expect(shareHtml).not.toContain("1 of 3 claims don&#39;t match");
    expect(shareHtml).toContain("Can&#39;t check");
    expect(shareHtml).not.toContain("Uncheckable");
    expect(shareHtml).toContain("Market data can&#39;t show who runs a project");
    expect(shareHtml).not.toContain("Bonk</strong>");
    expect(shareHtml).toContain("This receipt is sealed on Solana (devnet): anyone can check it hasn't been changed.");
    expect(shareHtml).toContain("5FakeDevnetSig1111111111111111111111111111111");
  });
});
