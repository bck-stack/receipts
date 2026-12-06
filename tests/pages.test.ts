import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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

describe("Home, 404 and static routes", () => {
  it("explains the check, the labels and the latest receipts in plain language", async () => {
    const store = new MemoryBundleStore();
    const app = createAppHandler({ store, fetchFn: makeFixtureFetch() });

    const before = await (await app(new Request("http://localhost/"), {})).text();
    expect(before).toContain("How a check works");
    expect(before).toContain("What the labels mean");
    expect(before).not.toContain("Latest receipts");
    expect(before).toContain("verify page");

    const checked = await app(
      new Request("http://localhost/api/check", {
        method: "POST",
        body: JSON.stringify({ post: `$JUP ${JUP} listed on Binance, up 300% today` }),
      }),
      {}
    );
    expect(checked.status).toBe(200);
    const bundle = (await checked.json()) as { id: string };

    const after = await (await app(new Request("http://localhost/"), { SOLANA_WALLET_SECRET: "" })).text();
    expect(after).toContain("Latest receipts");
    expect(after).toContain(`href="/r/${bundle.id}"`);
    // consumer page: no hashing or chain jargon in the visible markup (the result renderer script is excluded)
    expect(after.split("<script>")[0]).not.toMatch(/SHA-256|\bmint\b|\bmemo\b/i);
    expect(after).not.toContain("wallet not funded");
  });

  it("says the fingerprint is written to Solana only when a sealing wallet is configured", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });
    const withWallet = await (await app(new Request("http://localhost/"), { SOLANA_WALLET_SECRET: "set" })).text();
    expect(withWallet).toContain("the fingerprint is written to Solana");
    const without = await (await app(new Request("http://localhost/"), {})).text();
    expect(without).not.toContain("the fingerprint is written to Solana");
  });

  it("returns an HTML 404 for unknown paths and missing receipts", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });

    const unknown = await app(new Request("http://localhost/wp-login.php"), {});
    expect(unknown.status).toBe(404);
    expect(unknown.headers.get("X-Route")).toBe("unmatched");
    expect(unknown.headers.get("Content-Type")).toContain("text/html");
    expect(await unknown.text()).toContain("Nothing here");

    const missing = await app(new Request("http://localhost/r/rcpt_doesnotexist"), {});
    expect(missing.status).toBe(404);
    expect(missing.headers.get("X-Route")).toBeNull();
    expect(await missing.text()).toContain("Check a post");
  });

  it("serves a favicon and robots.txt so browsers and crawlers do not hit the 404", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });
    const icon = await app(new Request("http://localhost/favicon.ico"), {});
    expect(icon.status).toBe(200);
    expect(icon.headers.get("Content-Type")).toBe("image/svg+xml");
    const robots = await app(new Request("http://localhost/robots.txt"), {});
    expect(robots.status).toBe(200);
    expect(await robots.text()).toBe("User-agent: *\nAllow: /\n");
    const home = await (await app(new Request("http://localhost/"), {})).text();
    expect(home).toContain('rel="icon"');
  });

  it("rejects a Telegram webhook body that is not JSON with 400 instead of throwing", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });
    const res = await app(
      new Request("http://localhost/api/telegram/webhook", { method: "POST", body: "not json" }),
      {}
    );
    expect(res.status).toBe(400);
  });

  it("verify page escapes errors and explains each check", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });
    const html = await (await app(new Request("http://localhost/verify"), {})).text();
    expect(html).toContain("What is checked");
    expect(html).toContain("esc(e && e.message");
    expect(html).not.toContain("'<div class=\"status-box error\">' + (e && e.message");
  });
});

describe("Display polish", () => {
  it("writes token symbols one way in the weekly report", async () => {
    const { renderWeeklyReportPage } = await import("../src/web/ui");
    const report = {
      generatedAt: "2026-12-04T17:02:00.000Z",
      windowDays: 7,
      totalChecks: 2,
      totalClaims: 3,
      verdictBreakdown: { TRUE: 1, FALSE: 2, MISLEADING: 0, UNVERIFIABLE: 0 },
      topTokens: [
        { symbol: "$WIF", address: "a", checks: 1, falseOrMisleadingClaims: 1 },
        { symbol: "Bonk", address: "b", checks: 1, falseOrMisleadingClaims: 1 },
      ],
      commonFalseClaimTypes: [],
    } as any;
    const html = renderWeeklyReportPage(report);
    expect(html).toContain("<strong>WIF</strong>");
    expect(html).toContain("<strong>BONK</strong>");
    expect(html).not.toContain("$WIF");
  });
});

describe("HEAD requests", () => {
  it("answers HEAD like GET, without a body", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore() });
    const home = await app(new Request("http://localhost/", { method: "HEAD" }), {} as any);
    expect(home.status).toBe(200);
    expect(await home.text()).toBe("");
    const unknown = await app(new Request("http://localhost/nope", { method: "HEAD" }), {} as any);
    expect(unknown.status).toBe(404);
  });
});

describe("Home share card", () => {
  it("links an absolute card and draws it from a real wrong claim", async () => {
    const store = new MemoryBundleStore();
    const app = createAppHandler({ store, fetchFn: makeFixtureFetch() });

    const html = await (await app(new Request("https://receipts.test/"), {})).text();
    expect(html).toContain('<meta property="og:image" content="https://receipts.test/og.png" />');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');

    const empty = await app(new Request("https://receipts.test/og.png"), {});
    expect(empty.status).toBe(200);
    expect(empty.headers.get("Content-Type")).toBe("image/png");

    await app(
      new Request("https://receipts.test/api/check", {
        method: "POST",
        body: JSON.stringify({ post: `$JUP ${JUP} up 300% today` }),
      }),
      {},
    );
    const [latest] = await store.listRecent(1);
    const { renderHomeOgSvg } = await import("../src/web/ui.js");
    const svg = renderHomeOgSvg(latest);
    expect(svg).toContain("FALSE");
    expect(svg).toContain("Claimed 300% (24h)");
    expect(svg).toContain("Data by CoinGecko API");
    expect(renderHomeOgSvg(undefined)).not.toContain("FALSE");
  });
});

describe("Check from a link", () => {
  it("offers a bookmarklet and checks a ?post= link once, without re-running on reload", async () => {
    const { bookmarkletHref, MAX_LINKED_POST_CHARS } = await import("../src/web/ui.js");
    const store = new MemoryBundleStore();
    const app = createAppHandler({ store, fetchFn: makeFixtureFetch() });
    const html = await (await app(new Request("https://receipts.test/?post=x"), {})).text();
    expect(html).toContain("Check on Receipts");
    expect(bookmarkletHref("https://receipts.test")).toBe(
      'javascript:(()=>{location.href="https://receipts.test/?post="+encodeURIComponent(location.href)})()'
    );
    expect(html).toContain('params.get("post")');
    expect(html).toContain('history.replaceState(null, "", location.pathname)');
    expect(html).toContain(`linked.length > ${MAX_LINKED_POST_CHARS}`);
  });
});
