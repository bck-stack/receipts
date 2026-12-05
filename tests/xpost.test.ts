import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { expandXPostLink, findXPostLink, textFromOembedHtml } from "../src/claims/xpost.js";
import { createAppHandler } from "../src/index.js";
import { createGroupBotState } from "../src/telegram/bot.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const loadBody = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;

// A real oEmbed answer (publish.x.com, 5 Dec 2026), kept verbatim.
const REAL_OEMBED = loadBody("x_oembed_cortensor.json");

// Same shape as the real answer, with a token claim: X renders a cashtag as a link.
const CLAIM_OEMBED = {
  author_name: "Some Caller",
  html:
    '<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">' +
    '<a href="https://twitter.com/search?q=%24JUP&amp;src=ctag&amp;ref_src=twsrc%5Etfw">$JUP</a> ' +
    "has over $10M liquidity &amp; is listed on Binance<br><br>CA: " + JUP + " " +
    '<a href="https://t.co/abc123">https://t.co/abc123</a></p>&mdash; Some Caller (@caller) ' +
    '<a href="https://twitter.com/caller/status/1900000000000000001?ref_src=twsrc%5Etfw">December 5, 2026</a></blockquote>',
};

function coingeckoAndX(oembed: { status: number; body?: unknown }, seen: string[] = []): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    seen.push(url);
    if (url.startsWith("https://publish.x.com/oembed")) {
      return new Response(oembed.body ? JSON.stringify(oembed.body) : "", { status: oembed.status });
    }
    if (url.includes("api.telegram.org")) {
      return new Response(JSON.stringify({ ok: true, result: { message_id: 1, body: String(init?.body) } }), { status: 200 });
    }
    if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadBody("pro_jup_info.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_jup_holders.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadBody("gecko_large_jup_pools.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadBody("pro_jup_token.json")), { status: 200 });
    if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadBody("pro_jup_coin.json")), { status: 200 });
    return new Response("not found", { status: 404 });
  };
}

describe("X post links", () => {
  it("finds x.com, twitter.com and mobile links and asks oEmbed for the twitter.com form", () => {
    for (const raw of [
      "https://x.com/caller/status/1900000000000000001",
      "https://twitter.com/caller/status/1900000000000000001?s=20",
      "https://mobile.twitter.com/caller/status/1900000000000000001",
      "https://www.x.com/caller/status/1900000000000000001/photo/1",
    ]) {
      const link = findXPostLink(`look ${raw} wow`);
      expect(link?.canonicalUrl).toBe("https://twitter.com/caller/status/1900000000000000001");
    }
    expect(findXPostLink("https://x.com/caller")).toBeNull();
  });

  it("reads the real oEmbed answer: line breaks kept, t.co dropped, entities decoded, cut-off noticed", () => {
    const { text, truncated } = textFromOembedHtml(REAL_OEMBED.html);
    expect(text.startsWith("🛠️ DevLog – Hackathon #5: Another Technical Screening Pass Today\n\nWith Hackathon #5")).toBe(true);
    expect(text).toContain("- 255 builders participating");
    expect(text).not.toContain("t.co");
    expect(text).not.toContain("<");
    expect(truncated).toBe(true);
  });

  it("keeps a cashtag's text and passes the post to the checker without the link's digits", async () => {
    const out = await expandXPostLink(
      "is this true? https://x.com/caller/status/1900000000000000001",
      coingeckoAndX({ status: 200, body: CLAIM_OEMBED })
    );
    expect(out.checkText).toBe(`$JUP has over $10M liquidity & is listed on Binance\n\nCA: ${JUP}\n\nis this true?`);
    expect(out.checkText).not.toContain("1900000000000000001");
    expect(out.inputPost.endsWith("Source: https://x.com/caller/status/1900000000000000001 (@caller)")).toBe(true);
  });

  it("checks an X link on the website and records the source on the receipt", async () => {
    const seen: string[] = [];
    const app = createAppHandler({ store: new MemoryBundleStore(), fetchFn: coingeckoAndX({ status: 200, body: CLAIM_OEMBED }, seen) });
    const res = await app(
      new Request("http://localhost/api/check", {
        method: "POST",
        body: JSON.stringify({ post: "https://x.com/caller/status/1900000000000000001" }),
      }),
      { COINGECKO_API_KEY: "k", COINGECKO_API_MODE: "pro" }
    );
    expect(res.status).toBe(200);
    const bundle = (await res.json()) as { inputPost: string; verdicts: Array<{ type: string }> };
    expect(bundle.inputPost).toContain("$JUP has over $10M liquidity");
    expect(bundle.inputPost).toContain("Source: https://x.com/caller/status/1900000000000000001 (@caller)");
    expect(bundle.verdicts.length).toBeGreaterThan(0);
    expect(seen[0]).toBe(
      "https://publish.x.com/oembed?url=https%3A%2F%2Ftwitter.com%2Fcaller%2Fstatus%2F1900000000000000001&omit_script=1&dnt=true"
    );
  });

  it("says plainly when the post is deleted or protected", async () => {
    const app = createAppHandler({ store: new MemoryBundleStore(), fetchFn: coingeckoAndX({ status: 404 }) });
    const res = await app(
      new Request("http://localhost/api/check", {
        method: "POST",
        body: JSON.stringify({ post: "https://x.com/caller/status/1900000000000000001" }),
      }),
      { COINGECKO_API_KEY: "k", COINGECKO_API_MODE: "pro" }
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string; code: string };
    expect(body.code).toBe("X_POST_UNAVAILABLE");
    expect(body.error).toContain("not public");
  });

  it("checks an X link sent to the bot privately, and stays quiet on a dead link in a group", async () => {
    const replies: string[] = [];
    const make = (oembed: { status: number; body?: unknown }): typeof fetch => {
      const inner = coingeckoAndX(oembed);
      return async (input, init) => {
        if (String(input).includes("api.telegram.org")) replies.push(String(init?.body));
        return inner(input, init);
      };
    };
    const env = { COINGECKO_API_KEY: "k", COINGECKO_API_MODE: "pro", TELEGRAM_BOT_TOKEN: "tg", TELEGRAM_WEBHOOK_SECRET: "s" };
    const hook = (app: ReturnType<typeof createAppHandler>, chat: { id: number; type: string }, id: number) =>
      app(
        new Request("http://localhost/api/telegram/webhook", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": "s" },
          body: JSON.stringify({
            update_id: id,
            message: { message_id: id, chat, from: { id: 5 }, text: "https://x.com/caller/status/1900000000000000001" },
          }),
        }),
        env
      );

    const ok = createAppHandler({ store: new MemoryBundleStore(), botState: createGroupBotState(), fetchFn: make({ status: 200, body: CLAIM_OEMBED }) });
    await hook(ok, { id: 42, type: "private" }, 1);
    expect(replies.some((r) => r.includes("Receipts check for $JUP"))).toBe(true);

    replies.length = 0;
    const dead = createAppHandler({ store: new MemoryBundleStore(), botState: createGroupBotState(), fetchFn: make({ status: 404 }) });
    await hook(dead, { id: -100, type: "supergroup" }, 2);
    expect(replies).toEqual([]);
    await hook(dead, { id: 43, type: "private" }, 3);
    expect(replies.some((r) => r.includes("not public"))).toBe(true);
  });
});

describe("Receipt proof steps", () => {
  it("returns the memo read from the chain so the page can show each step", async () => {
    const store = new MemoryBundleStore();
    const app = createAppHandler({ store, fetchFn: coingeckoAndX({ status: 200, body: CLAIM_OEMBED }) });
    const res = await app(
      new Request("http://localhost/api/check", { method: "POST", body: JSON.stringify({ post: `$JUP ${JUP} liquidity $3.5M` }) }),
      { COINGECKO_API_KEY: "k", COINGECKO_API_MODE: "pro" }
    );
    const bundle = (await res.json()) as { id: string };
    const stored = await store.get(bundle.id);
    await store.put({
      ...stored!,
      seal: { ...stored!.seal, signature: "5Sig", network: "mainnet-beta", explorerUrl: "https://explorer.solana.com/tx/5Sig" },
    });
    const rpc: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          result: { transaction: { message: { instructions: [{ program: "spl-memo", parsed: stored!.seal.memo }] } } },
        }),
        { status: 200 }
      );
    const verifyApp = createAppHandler({ store, fetchFn: rpc });
    const v = (await (await verifyApp(new Request(`http://localhost/api/r/${bundle.id}/verify`), {})).json()) as Record<string, unknown>;
    expect(v.memoStatus).toBe("matched");
    expect(v.onChainMemo).toBe(stored!.seal.memo);
    expect(v.explorerUrl).toBe("https://explorer.solana.com/tx/5Sig");

    const page = await (await verifyApp(new Request(`http://localhost/r/${bundle.id}`), {})).text();
    for (const step of ['data-step="content"', 'data-step="hash"', 'data-step="chain"', 'data-step="match"']) {
      expect(page).toContain(step);
    }
  });
});
