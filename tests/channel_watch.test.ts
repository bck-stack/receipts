import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { extractClaimsDeterministic } from "../src/claims/extractor.js";
import { isCheckable } from "../src/checker/runCheck.js";
import { parseChannelPage } from "../src/watch/channelPage.js";
import { checkTextFor, parseChannelList, runChannelWatch, type WatchKv } from "../src/watch/channelWatch.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const loadBody = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;

function memoryKv(): WatchKv & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async get(k) {
      return data.get(k) ?? null;
    },
    async put(k, v) {
      data.set(k, v);
    },
  };
}

function channelHtml(posts: Array<{ n: number; html: string }>): string {
  return posts
    .map(
      (p) => `<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="testcalls/${p.n}">
        <div class="tgme_widget_message_text js-message_text" dir="auto">${p.html}</div>
        <time datetime="2026-12-09T00:0${p.n % 10}:00+00:00" class="time">00:00</time></div></div>`
    )
    .join("\n");
}

describe("channel watch", () => {
  it("reads a recorded t.me/s page: posts, text, links to the token", () => {
    const html = fs.readFileSync(path.join(FIXTURES_DIR, "telegram_channel_soltrending_2026-12-09.html"), "utf8");
    const posts = parseChannelPage(html);
    expect(posts.length).toBe(20);
    expect(posts.every((p) => p.url.startsWith("https://t.me/"))).toBe(true);
    const withMint = posts.filter((p) => p.mint);
    expect(withMint.length).toBe(20);
    const checkable = posts.filter((p) => isCheckable(extractClaimsDeterministic(checkTextFor(p))));
    expect(checkable.length).toBeGreaterThanOrEqual(15);
    expect(posts[0].number).toBeLessThan(posts[posts.length - 1].number);
  });

  it("keeps only well-formed channel names", () => {
    expect(parseChannelList("SolTrending, @SIGNALCALLS, https://t.me/s/abc_def, bad name, x")).toEqual([
      "SolTrending",
      "SIGNALCALLS",
      "abc_def",
    ]);
  });

  it("checks the newest checkable post on its own, posts the verdict, and never checks it twice", async () => {
    const page = channelHtml([
      { n: 7, html: "gm, big week ahead" },
      { n: 8, html: `$JUP market cap over $100M <a href="https://jup.ag/swap/SOL-${JUP}">Buy</a>` },
      { n: 9, html: "chart looks good" },
    ]);
    const telegram: Array<{ method: string; body: Record<string, unknown> }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.startsWith("https://t.me/s/")) return new Response(page);
      if (url.includes("api.telegram.org")) {
        telegram.push({ method: url.slice(url.lastIndexOf("/") + 1), body: JSON.parse(String(init?.body)) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }));
      }
      if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadBody("pro_jup_info.json")));
      if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_jup_holders.json")));
      if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadBody("gecko_large_jup_pools.json")));
      if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadBody("pro_jup_token.json")));
      if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadBody("pro_jup_coin.json")));
      return new Response("not found", { status: 404 });
    };
    const kv = memoryKv();
    const store = new MemoryBundleStore();
    let n = 0;
    const base = {
      channels: ["testcalls"],
      kv,
      store,
      mode: "pro" as const,
      apiKey: "k",
      botToken: "tg",
      chatId: "@receipts_check",
      origin: "https://receipts.example.com",
      fetchFn,
      makeId: () => `rcpt_w${++n}`,
      paceOverDay: false,
    };

    const first = await runChannelWatch(base);
    expect(first).toEqual([
      { channel: "testcalls", post: "https://t.me/testcalls/8", status: "checked", receipt: "rcpt_w1", posted: true },
    ]);
    expect(telegram[0].method).toBe("sendPhoto");
    expect(telegram[0].body.chat_id).toBe("@receipts_check");
    expect(String(telegram[0].body.caption)).toContain("https://t.me/testcalls/8");
    const saved = await store.get("rcpt_w1");
    expect(saved?.inputPost.startsWith("https://t.me/testcalls/8")).toBe(true);
    expect(JSON.parse(kv.data.get("watch:index") || "[]")).toEqual(["rcpt_w1"]);
    expect(kv.data.get("watch:last:testcalls")).toBe("9");

    const second = await runChannelWatch(base);
    expect(second[0].status).toBe("no_new_post");
    expect(telegram).toHaveLength(1);

    // The same post seen again (as when a channel repeats a token): the token was checked in
    // the last 24 hours, so nothing is checked or posted.
    expect(kv.data.get(`watch:token:${JUP.toLowerCase()}`)).toBe("rcpt_w1");
    kv.data.delete("watch:last:testcalls");
    const repeat = await runChannelWatch(base);
    expect(repeat[0].status).toBe("recent_token");
    expect(telegram).toHaveLength(1);

    kv.data.delete("watch:last:testcalls");
    const capped = await runChannelWatch({ ...base, maxPerDay: 1 });
    expect(capped[0].status).toBe("daily_cap");

    // When CoinGecko cannot settle any claim (here: data older than the freshness limit for the
    // run's clock) the check is neither stored nor sealed nor posted.
    const freshStore = new MemoryBundleStore();
    const skipped = await runChannelWatch({ ...base, kv: memoryKv(), store: freshStore, nowMs: Date.now() + 3_600_000 });
    expect(skipped[0].status).toBe("unverifiable");
    expect(telegram).toHaveLength(1);
    expect(await freshStore.listRecent()).toEqual([]);
  });
});

describe("receipt page for a watched post", () => {
  it("names the channel post the watch found", async () => {
    const { renderWatchSourceLine } = await import("../src/web/ui.js");
    const line = renderWatchSourceLine({ inputPost: "https://t.me/SOLTRENDING/20825346\n\nMarket Cap $160,923" } as never);
    expect(line).toContain('href="https://t.me/SOLTRENDING/20825346"');
    expect(line).toContain("checked on its own by the channel watch");
    expect(renderWatchSourceLine({ inputPost: "$JUP up 300%" } as never)).toBe("");
  });
});

describe("published correction on a receipt page", () => {
  it("shows the correction above the receipt and leaves the page unchanged without one", async () => {
    const { renderCorrectionHtml } = await import("../src/web/ui.js");
    const html = renderCorrectionHtml("This check read a buy-alert line as the token's 24h change.");
    expect(html).toContain("Correction");
    expect(html).toContain("buy-alert line");
    expect(html).toContain("still matches the Solana memo");
    expect(renderCorrectionHtml(null)).toBe("");
  });
});

describe("channel watch pacing", () => {
  it("spreads the day's checks over the day instead of spending them after midnight", async () => {
    const kv = memoryKv();
    const pageFetch: typeof fetch = async (input) =>
      String(input).startsWith("https://t.me/s/") ? new Response(channelHtml([{ n: 1, html: "gm" }])) : new Response("nf", { status: 404 });
    const opts = {
      channels: ["testcalls"],
      kv,
      store: new MemoryBundleStore(),
      mode: "pro" as const,
      origin: "https://receipts.example.com",
      fetchFn: pageFetch,
      makeId: () => "rcpt_x",
      maxPerDay: 12,
    };
    kv.data.set("watch:count:2026-12-10", "1");
    // 01:00 UTC: one check already ran today, and only one is allowed before 02:00.
    const early = await runChannelWatch({ ...opts, nowMs: Date.parse("2026-12-10T01:00:00Z") });
    expect(early).toEqual([{ channel: "testcalls", status: "paced" }]);
    // 03:00 UTC: a second check is allowed, so the channel is read.
    const later = await runChannelWatch({ ...opts, nowMs: Date.parse("2026-12-10T03:00:00Z") });
    expect(later[0].status).toBe("not_checkable");
    // 23:30 UTC with 12 done: the daily cap still holds.
    kv.data.set("watch:count:2026-12-10", "12");
    const capped = await runChannelWatch({ ...opts, nowMs: Date.parse("2026-12-10T23:30:00Z") });
    expect(capped[0].status).toBe("daily_cap");
  });
});
