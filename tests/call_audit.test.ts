import { describe, expect, it } from "vitest";
import { renderChannelsPage } from "../src/web/ui.js";
import { parseAchievement, parseUsdAmount, callUrlFromLinks, addressFromLinks } from "../src/calls/achievement.js";
import { auditCall, pickPool, formatMultiple } from "../src/calls/audit.js";
import { runCallWatch, formatCallCaption } from "../src/calls/watchCalls.js";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { computeBundleSha256 } from "../src/bundle/canonical.js";
import type { ChannelPost } from "../src/watch/channelPage.js";

// Real posts, 8-9 Dec 2026 (t.me/SIGNALCALLS/38471, t.me/spydefi/1678200 and 1678204).
const ALM_TEXT = `Achievement Unlocked: x4! 🖖

@SIGNALCALLS made a x4+ call on Asian Lives Mat....

$705K ➡️ $3.1M

👁 View Call 📊 View Stats

🔸 RIVER - TRENDING #1`;
const ALM_LINKS = [
  "https://t.me/SIGNALCALLS",
  "https://t.me/spydefi_bot?start=0x435d3b5ae24181a5a0423c7c22ccdb0e66967777",
  "https://t.me/SIGNALCALLS/38455",
  "https://t.me/SpyDefi_bot?start=tgSIGNALCALLStelegram-1001712874965",
  "https://t.me/spydefi/1467624",
];
const ALPHA_TEXT = `Achievement Unlocked: Alpha caller! 🐺

Belgian Malinoi... first posted by @dxtcalls has since been posted by 10+ callers in the network.

👁 View Call 📊 View Stats`;

const ADDR = "0x435d3b5ae24181a5a0423c7c22ccdb0e66967777";
const CALL_AT = Date.parse("2026-12-08T07:07:04Z") / 1000;
const ACH_AT = Date.parse("2026-12-08T20:03:50Z") / 1000;

function post(over: Partial<ChannelPost>): ChannelPost {
  return { key: "x/1", channel: "x", number: 1, url: "https://t.me/x/1", text: "", mint: null, links: [], postedAt: null, ...over };
}

/** CoinGecko answers for one BSC token: price 1e-6 now, supply 1e12 (market cap $1M now). */
function fakeFetch(candles: number[][], minutes: number[][] = [], marketCapUsd = "1000000"): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    let body: unknown;
    if (url.includes("/search/pools")) {
      body = {
        data: [
          { id: "bsc_0xsmall", attributes: { address: "0xsmall", name: "ALM / USDT", reserve_in_usd: "500" }, relationships: { base_token: { data: { id: `bsc_${ADDR}` } } } },
          { id: "bsc_0xdeep", attributes: { address: "0xdeep", name: "ALM / WBNB", reserve_in_usd: "100000" }, relationships: { base_token: { data: { id: `bsc_${ADDR}` } } } },
          { id: "eth_0xother", attributes: { address: "0xother", name: "OTHER / WETH", reserve_in_usd: "9e9" }, relationships: { base_token: { data: { id: "eth_0xother" } } } },
        ],
      };
    } else if (url.includes("/ohlcv/minute?aggregate=1&")) {
      body = { data: { attributes: { ohlcv_list: minutes } } };
    } else if (url.includes("/ohlcv/")) {
      body = { data: { attributes: { ohlcv_list: candles } } };
    } else if (url.includes(`/tokens/${ADDR}`)) {
      body = { data: { attributes: { symbol: "ALM", name: "Asian Lives Matter", price_usd: "0.000001", fdv_usd: "1000000", market_cap_usd: marketCapUsd } } };
    } else {
      return new Response("not found", { status: 404 });
    }
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

/** 5-minute candles in price units (x 1e12 supply = market cap). */
function candlesAround(entryLowUsd: number, entryHighUsd: number, peakUsd: number): number[][] {
  const s = 1e12;
  const callCandle = Math.floor(CALL_AT / 300) * 300;
  return [
    [callCandle - 300, 0.6e6 / s, 0.65e6 / s, 0.55e6 / s, 0.6e6 / s, 1000],
    [callCandle, entryLowUsd / s, entryHighUsd / s, entryLowUsd / s, entryHighUsd / s, 1000],
    [callCandle + 3600, 2e6 / s, peakUsd / s, 1.9e6 / s, 2e6 / s, 1000],
    [callCandle + 7200, 1.5e6 / s, 1.6e6 / s, 1.2e6 / s, 1.3e6 / s, 1000],
  ];
}

const achievementPost = post({ channel: "SIGNALCALLS", number: 38471, url: "https://t.me/SIGNALCALLS/38471", text: ALM_TEXT, links: ALM_LINKS, postedAt: new Date(ACH_AT * 1000).toISOString() });
const callPost = post({ channel: "SIGNALCALLS", number: 38455, url: "https://t.me/SIGNALCALLS/38455", text: `going viral\n\n${ADDR}`, postedAt: new Date(CALL_AT * 1000).toISOString() });

describe("call achievements", () => {
  it("reads the caller, the multiple, both market caps, the call link and the token", () => {
    const a = parseAchievement(ALM_TEXT, ALM_LINKS, "https://t.me/SIGNALCALLS/38471");
    expect(a).toEqual({
      multiple: 4,
      caller: "SIGNALCALLS",
      tokenName: "Asian Lives Mat...",
      entryUsd: 705_000,
      peakUsd: 3_100_000,
      callUrl: "https://t.me/SIGNALCALLS/38455",
      address: ADDR,
    });
  });

  it("skips achievements without numbers and plain posts", () => {
    expect(parseAchievement(ALPHA_TEXT)).toBeNull();
    expect(parseAchievement("btc close to reclaiming 50k")).toBeNull();
  });

  it("parses amounts and ignores the feed's own links", () => {
    expect(parseUsdAmount("9.3", "K")).toBe(9300);
    expect(parseUsdAmount("1,250", "")).toBe(1250);
    expect(callUrlFromLinks(["https://t.me/spydefi/1678200", "https://t.me/mrboocalls/5090"], "https://t.me/spydefi/1678200")).toBe("https://t.me/mrboocalls/5090");
    expect(addressFromLinks(["https://t.me/SpyDefi_bot?start=tgSIGNALCALLStelegram-1001712874965"])).toBeNull();
  });

  it("picks the deepest pool of the token itself", () => {
    expect(pickPool({ data: [] }, ADDR)).toBeNull();
  });
});

describe("call audit", () => {
  it("holds up when the entry fits the call candle and the peak was reached, and reports holding to now", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 3_230_000)), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const store = new MemoryBundleStore();
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000 + 86_400_000, makeId: () => "rcpt_t1", store });
    if (typeof r === "string") throw new Error(r);
    expect(r.network).toBe("bsc");
    expect(r.verdicts.map((v) => v.verdict)).toEqual(["TRUE", "TRUE"]);
    expect(r.verdicts[1].metrics?.holdMultiple).toBeCloseTo(1_000_000 / 705_900, 2);
    expect(r.bundle.inputPost.startsWith("https://t.me/SIGNALCALLS/38455 ")).toBe(true);
    expect(r.bundle.token.resolutionNote).toContain("0xdeep");
    expect(r.bundle.bundleSha256).toBe(await computeBundleSha256(r.bundle));
    expect(await store.get("rcpt_t1")).not.toBeNull();
  });

  it("says 'within' rather than 'reached' when a TRUE claim only fits the tolerance (11 Dec: OFFROUTER $1.58M vs $1.6M)", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(720_000, 761_000, 3_000_000)), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_tw", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts.map((v) => v.verdict)).toEqual(["TRUE", "TRUE"]);
    expect(r.verdicts[0].reason).toContain("the claimed entry is within 25% of that range.");
    expect(r.verdicts[1].reason).toContain("peaked at $3.00M");
    expect(r.verdicts[1].reason).toContain("within 15% of the claimed $3.10M.");
    expect(r.verdicts[1].reason).not.toContain("was reached");
  });

  it("judges an unlabelled brag on the FDV when it fails on the market cap (12 Dec: NOTUS, FDV 1.355 x market cap)", async () => {
    // Candles are in FDV units here (supply 1e12); the market cap is 1.355 times lower.
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 3_230_000), [], "738007"), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_fdv", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts.map((v) => v.verdict)).toEqual(["TRUE", "TRUE"]);
    expect(r.verdicts[0].observedDisplay).toContain("(FDV,");
    expect(r.verdicts[0].reason).toContain("the FDV was $705.9K–$761.0K");
    expect(r.verdicts[0].reason).toContain("On market cap it was $521.0K–$561.6K: the brag uses the FDV.");
    expect(r.verdicts[1].reason).toContain("the FDV peaked at $3.23M");
    expect(r.verdicts[1].reason).toContain("On market cap the peak was $2.38M: the brag uses the FDV.");
    expect(r.bundle.token.resolutionNote).toContain("also judged on the FDV");
  });

  it("stays FALSE when the brag fails on the FDV too", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(2_000_000, 2_100_000, 3_230_000), [], "738007"), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_fdv2", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts[0].verdict).toBe("FALSE");
    expect(r.verdicts[0].reason).toContain("the market cap was");
    expect(r.verdicts[0].reason).not.toContain("uses the FDV");
  });

  it("is FALSE when the claimed entry is far below the call candle (the call came after the pump)", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(2_000_000, 2_100_000, 3_230_000)), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_t2", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts[0].verdict).toBe("FALSE");
    expect(r.verdicts[0].reason).toContain("not $705.0K");
  });

  it("is FALSE when the peak never reached the claim", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 2_000_000)), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_t3", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts[1].verdict).toBe("FALSE");
  });

  it("spells out the call-to-brag peak window when now exceeds the peak (12 Dec: rcpt_6b1b9a7467)", async () => {
    const callAt = Date.parse("2026-12-12T14:00:00Z") / 1000;
    const peakAt = Date.parse("2026-12-12T15:05:00Z") / 1000;
    const bragAt = Date.parse("2026-12-12T19:10:00Z") / 1000;
    const s = 1e12;
    const fdvCandles = [
      [callAt, 176_667 / s, 180_000 / s, 170_000 / s, 178_000 / s, 1000],
      [peakAt, 240_000 / s, 277_600 / s, 230_000 / s, 250_000 / s, 1000],
      [bragAt - 300, 220_000 / s, 230_000 / s, 210_000 / s, 225_000 / s, 1000],
    ];
    const fdvFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes(`/tokens/${ADDR}`)) {
        return new Response(
          JSON.stringify({ data: { attributes: { symbol: "ALM", name: "Asian Lives Matter", price_usd: String(466_400 / s), fdv_usd: "466400", market_cap_usd: null } } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return fakeFetch(fdvCandles)(input);
    }) as typeof fetch;
    const ach = { ...parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!, entryUsd: 176_700, peakUsd: 469_000 };
    const bragPost = post({ ...achievementPost, postedAt: new Date(bragAt * 1000).toISOString() });
    const origCall = post({ ...callPost, postedAt: new Date(callAt * 1000).toISOString() });
    const r = await auditCall({
      achievement: ach,
      achievementPost: bragPost,
      call: origCall,
      client: new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fdvFetch, maxRetries: 0 }),
      nowMs: bragAt * 1000 + 3_600_000,
      makeId: () => "rcpt_postbrag_fdv",
      store: new MemoryBundleStore(),
    });
    if (typeof r === "string") throw new Error(r);
    expect(r.basis).toBe("FDV");
    expect(r.verdicts[1].verdict).toBe("FALSE");
    expect(r.verdicts[1].observedDisplay).toBe("peak $277.6K (15:05 UTC) before the brag at 19:10 UTC; now $466.4K (x2.64 from the call)");
    expect(r.verdicts[1].reason).toBe(
      "Between the call and the brag (19:10 UTC) the FDV peaked at $277.6K (2026-12-12T15:05:00Z), short of $469.0K. Holding from the call to now gives x2.64 ($466.4K). It rose after the brag was posted.",
    );

    // Same clarification applies when the basis is market cap (nowUsd > peakUsd).
    const callCandle = Math.floor(CALL_AT / 300) * 300;
    const belowNowCandles = [
      [callCandle, 705_900 / s, 761_000 / s, 705_900 / s, 761_000 / s, 1000],
      [callCandle + 3600, 800_000 / s, 900_000 / s, 790_000 / s, 850_000 / s, 1000],
    ];
    const mcapHigherNow = await auditCall({
      achievement: parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!,
      achievementPost,
      call: callPost,
      client: new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(belowNowCandles), maxRetries: 0 }),
      nowMs: ACH_AT * 1000 + 3_600_000,
      makeId: () => "rcpt_postbrag_mcap",
      store: new MemoryBundleStore(),
    });
    if (typeof mcapHigherNow === "string") throw new Error(mcapHigherNow);
    expect(mcapHigherNow.basis).toBe("market cap");
    expect(mcapHigherNow.verdicts[1].verdict).toBe("FALSE");
    expect(mcapHigherNow.verdicts[1].observedDisplay).toBe("peak $900.0K (08:05 UTC) before the brag at 20:03 UTC; now $1.00M (x1.42 from the call)");
    expect(mcapHigherNow.verdicts[1].reason).toBe(
      "Between the call and the brag (20:03 UTC) the market cap peaked at $900.0K (2026-12-08T08:05:00Z), short of $3.10M. Holding from the call to now gives x1.42 ($1.00M). It rose after the brag was posted.",
    );
  });

  it("keeps the original peak wording unchanged whenever nowUsd <= peakUsd", async () => {
    const s = 1e12;
    const callCandle = Math.floor(CALL_AT / 300) * 300;
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;

    // Equal: nowUsd === peakUsd ($1.00M)
    const equalCandles = [
      [callCandle, 705_900 / s, 761_000 / s, 705_900 / s, 761_000 / s, 1000],
      [callCandle + 3600, 900_000 / s, 1_000_000 / s, 850_000 / s, 950_000 / s, 1000],
    ];
    const eq = await auditCall({
      achievement: ach,
      achievementPost,
      call: callPost,
      client: new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(equalCandles), maxRetries: 0 }),
      nowMs: ACH_AT * 1000,
      makeId: () => "rcpt_eq_peak",
      store: new MemoryBundleStore(),
    });
    if (typeof eq === "string") throw new Error(eq);
    expect(eq.verdicts[1].verdict).toBe("FALSE");
    expect(eq.verdicts[1].observedDisplay).toBe("peak $1.00M (08:05 UTC); now $1.00M (x1.42 from the call)");
    expect(eq.verdicts[1].reason).toBe(
      "After the call the market cap peaked at $1.00M (2026-12-08T08:05:00Z), short of $3.10M. Holding from the call to now gives x1.42 ($1.00M).",
    );

    // Lower: nowUsd < peakUsd ($1.00M < $2.00M)
    const lt = await auditCall({
      achievement: ach,
      achievementPost,
      call: callPost,
      client: new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 2_000_000)), maxRetries: 0 }),
      nowMs: ACH_AT * 1000,
      makeId: () => "rcpt_lt_peak",
      store: new MemoryBundleStore(),
    });
    if (typeof lt === "string") throw new Error(lt);
    expect(lt.verdicts[1].verdict).toBe("FALSE");
    expect(lt.verdicts[1].observedDisplay).toBe("peak $2.00M (08:05 UTC); now $1.00M (x1.42 from the call)");
    expect(lt.verdicts[1].reason).toBe(
      "After the call the market cap peaked at $2.00M (2026-12-08T08:05:00Z), short of $3.10M. Holding from the call to now gives x1.42 ($1.00M).",
    );
  });

  it("marks the entry UNVERIFIABLE when no pool traded at the call, and still checks the peak", async () => {
    const later = candlesAround(705_900, 761_000, 3_230_000).filter((c) => c[0] > CALL_AT + 300);
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(later), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_t4", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts.map((v) => v.verdict)).toEqual(["UNVERIFIABLE", "TRUE"]);
    // The first trade is written like the caption's other times, not as a raw ISO stamp.
    expect(r.verdicts[0].observedDisplay).toMatch(/^no pool traded yet at the call \(first trades (\d{4}-\d{2}-\d{2} )?\d{2}:\d{2} UTC\)$/);
    expect(r.holdMultiple).toBeNull();
  });

  it("dates the call candle and the peak when they are not on the brag's day (10 Dec: an 8 Dec call read as today)", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 3_230_000)), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const twoDaysLater = { ...achievementPost, postedAt: "2026-12-10T05:00:00.000Z" };
    const r = await auditCall({ achievement: ach, achievementPost: twoDaysLater, call: callPost, client, nowMs: Date.parse("2026-12-10T05:10:00Z"), makeId: () => "rcpt_t5", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts[0].observedDisplay).toContain("5-minute candle of the call, 2026-12-08 07:05 UTC)");
    expect(r.verdicts[1].observedDisplay).toMatch(/^peak \$3\.23M \(2026-12-08 08:05 UTC\)/);
    // On the brag's own day the time stays short.
    const sameDay = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_t6", store: new MemoryBundleStore() });
    if (typeof sameDay === "string") throw new Error(sameDay);
    expect(sameDay.verdicts[0].observedDisplay).toContain("5-minute candle of the call, 07:05 UTC)");
  });

  it("reads the entry in the minute of the call when CoinGecko has it (10 Dec: BITPE's launch candle ran $81K-$390K)", async () => {
    const s = 1e12;
    const minuteOfCall = Math.floor(CALL_AT / 60) * 60;
    // The 5-minute candle of the call spans 300K-2.1M and would pass a 705K entry; the minute of the call is 1.5M-1.6M.
    const wide = candlesAround(300_000, 2_100_000, 3_230_000);
    const minutes = [[minuteOfCall - 60, 0.4e6 / s, 0.5e6 / s, 0.3e6 / s, 0.45e6 / s, 10], [minuteOfCall, 1.5e6 / s, 1.6e6 / s, 1.5e6 / s, 1.55e6 / s, 10]];
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(wide, minutes), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_m1", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts[0].verdict).toBe("FALSE");
    expect(r.verdicts[0].observedDisplay).toBe("$1.50M–$1.60M (market cap, 1-minute candle of the call, 07:07 UTC)");
    expect(r.verdicts[0].sourceUrl).toContain("aggregate=1&");
    expect(r.verdicts[0].metrics?.entryOpenUsd).toBe(1_500_000);
    // Without a minute at the call, the last trade before it in the same 5-minute candle counts.
    const prevOnly = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(wide, minutes.slice(0, 1)), maxRetries: 0 });
    const p = await auditCall({ achievement: ach, achievementPost, call: callPost, client: prevOnly, nowMs: ACH_AT * 1000, makeId: () => "rcpt_m2", store: new MemoryBundleStore() });
    if (typeof p === "string") throw new Error(p);
    expect(p.verdicts[0].observedDisplay).toBe("$450.0K (market cap, last trade before the call, 07:06 UTC)");
    // No minute data at all: the 5-minute candle stays.
    const none = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(wide), maxRetries: 0 });
    const n = await auditCall({ achievement: ach, achievementPost, call: callPost, client: none, nowMs: ACH_AT * 1000, makeId: () => "rcpt_m3", store: new MemoryBundleStore() });
    if (typeof n === "string") throw new Error(n);
    expect(n.verdicts[0].verdict).toBe("TRUE");
    expect(n.verdicts[0].observedDisplay).toContain("5-minute candle of the call, 07:05 UTC");
  });

  it("writes a multiple near zero with two significant digits, not x0.00 (10 Dec: $16.0K call, now $52)", () => {
    expect(formatMultiple(53 / 16_000)).toBe("0.0033");
    expect(formatMultiple(2.2296)).toBe("2.23");
    expect(formatMultiple(0.24)).toBe("0.24");
  });

  it("gives up without a token address", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch([]), maxRetries: 0 });
    const ach = { ...parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!, address: null };
    const r = await auditCall({ achievement: ach, achievementPost, call: { ...callPost, text: "no address here" }, client, nowMs: 0, makeId: () => "x", store: new MemoryBundleStore() });
    expect(r).toBe("no_address");
  });
});

describe("call watch", () => {
  it("formats a short caption", () => {
    const c = formatCallCaption({ caller: "SIGNALCALLS", callUrl: "https://t.me/SIGNALCALLS/38455", symbol: "ALM", claimed: "x4", verdicts: [{ verdict: "TRUE", claimedDisplay: "$705.0K", observedDisplay: "$705.9K–$761.0K" }], shareUrl: "https://r/x" });
    expect(c).toContain("✅ $705.0K → $705.9K–$761.0K");
    // Every post that shows CoinGecko data carries the attribution (the channel-watch posts already did).
    expect(c.split("\n").at(-1)).toBe("Data by CoinGecko API");
  });

  it("audits the newest achievement once, then skips the same caller and token", async () => {
    const page = `<div class="tgme_widget_message_wrap"><div data-post="spydefi/10"><div class="tgme_widget_message_text js-message_text">${ALM_TEXT.replace(/\n/g, "<br/>")} <a href="${ALM_LINKS[1]}">x</a> <a href="https://t.me/SIGNALCALLS/38455">View Call</a></div><time datetime="${new Date(ACH_AT * 1000).toISOString()}"></time></div></div>`;
    const callPage = `<div class="tgme_widget_message_wrap"><div data-post="SIGNALCALLS/38455"><div class="tgme_widget_message_text js-message_text">going viral<br/>${ADDR}</div><time datetime="${new Date(CALL_AT * 1000).toISOString()}"></time></div></div>`;
    const cg = fakeFetch(candlesAround(705_900, 761_000, 3_230_000));
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://t.me/s/spydefi")) return new Response(page);
      if (url.startsWith("https://t.me/s/SIGNALCALLS")) return new Response(callPage);
      return cg(input, init);
    }) as typeof fetch;
    const kvMap = new Map<string, string>();
    const kv = { get: async (k: string) => kvMap.get(k) ?? null, put: async (k: string, v: string) => void kvMap.set(k, v) };
    const posted: string[] = [];
    const base = { feeds: ["spydefi"], kv, store: new MemoryBundleStore(), mode: "pro" as const, apiKey: "k", fetchFn, origin: "https://r", nowMs: ACH_AT * 1000 + 3_600_000, makeId: () => `rcpt_${kvMap.size}`, post: async (c: string) => (posted.push(c), true) };
    // Ten minutes after the brag it is not audited yet (and the feed pointer does not move).
    const early = await runCallWatch({ ...base, nowMs: ACH_AT * 1000 + 600_000 });
    expect(early[0].status).toBe("no_new_post");
    expect(kvMap.get("calls:last:spydefi")).toBeUndefined();
    const first = await runCallWatch(base);
    expect(first[0].status).toBe("audited");
    expect(posted[0]).toContain("Call audit: @SIGNALCALLS on ALM (x4)");
    kvMap.delete("calls:last:spydefi");
    const second = await runCallWatch(base);
    expect(second[0].status).toBe("skipped");
  });
});

describe("caller report card", () => {
  it("adds up audits per caller, keeps them out of the channel checks, and reports holding from the call", async () => {
    const { buildScorecard } = await import("../src/watch/scorecard.js");
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const good = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 3_230_000)), maxRetries: 0 });
    const late = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(2_000_000, 2_100_000, 3_230_000)), maxRetries: 0 });
    const store = new MemoryBundleStore();
    const a = await auditCall({ achievement: ach, achievementPost, call: callPost, client: good, nowMs: ACH_AT * 1000, makeId: () => "rcpt_a", store });
    const b = await auditCall({ achievement: ach, achievementPost, call: callPost, client: late, nowMs: ACH_AT * 1000, makeId: () => "rcpt_b", store });
    if (typeof a === "string" || typeof b === "string") throw new Error("audit failed");
    const card = buildScorecard([a.bundle, b.bundle], new Set());
    expect(card.channels).toEqual([]);
    expect(card.totalAudits).toBe(2);
    expect(card.callers[0]).toMatchObject({ caller: "SIGNALCALLS", audits: 2, entryHeld: 1, entrySettled: 2, peakHeld: 2, peakSettled: 2, medianClaimedMultiple: 4, holdersDown: 1 });
    const page = renderChannelsPage(card);
    expect(page).toContain("Caller report card");
    expect(page).toContain("t.me/SIGNALCALLS");
  });
});

describe("receipt source line", () => {
  it("names the call-tracker post and the caller's post on an audit receipt", async () => {
    const { renderWatchSourceLine } = await import("../src/web/ui.js");
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 3_230_000)), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_s", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    const line = renderWatchSourceLine(r.bundle);
    expect(line).toContain("Audited on its own");
    expect(line).toContain("t.me/SIGNALCALLS/38471");
    expect(line).toContain("t.me/SIGNALCALLS/38455");
  });
});

describe("call audit over a long span", () => {
  // A call 5 days before the brag: history comes in hour candles, the edges in 5-minute candles.
  const callAt = ACH_AT - 5 * 86400 + 1234;
  const s = 1e12;
  const hourOf = (t: number) => Math.floor(t / 3600) * 3600;
  function longFetch(): typeof fetch {
    const base = fakeFetch([]);
    return (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/ohlcv/hour")) {
        // The hour holding the call swings 0.3M-3M; the hour holding the brag spikes to 5M after it.
        const list = [
          [hourOf(callAt), 0.4e6 / s, 3e6 / s, 0.3e6 / s, 0.7e6 / s, 1000],
          [hourOf(callAt) + 7200, 1e6 / s, 1.2e6 / s, 0.9e6 / s, 1e6 / s, 1000],
          [hourOf(ACH_AT), 2e6 / s, 5e6 / s, 1.9e6 / s, 4e6 / s, 1000],
        ];
        return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: list } } }), { status: 200 });
      }
      if (url.includes("/ohlcv/minute?aggregate=1&")) return base(input); // no minute data: the 5-minute candle stays
      if (url.includes("/ohlcv/minute")) {
        const before = Number(new URL(url).searchParams.get("before_timestamp"));
        const five = (t: number) => Math.floor(t / 300) * 300;
        const list =
          before <= callAt + 300
            ? [[five(callAt), 0.69e6 / s, 0.72e6 / s, 0.68e6 / s, 0.7e6 / s, 1]]
            : before <= hourOf(callAt) + 3600
              ? [[five(callAt), 0.69e6 / s, 0.72e6 / s, 0.68e6 / s, 0.7e6 / s, 1]]
              : [[hourOf(ACH_AT), 2e6 / s, 2.1e6 / s, 1.9e6 / s, 2e6 / s, 1]];
        return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: list } } }), { status: 200 });
      }
      return base(input);
    }) as typeof fetch;
  }

  it("reads the entry from the 5-minute candle of the call and the peak only up to the brag", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: longFetch(), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const call = post({ ...callPost, postedAt: new Date(callAt * 1000).toISOString() });
    const r = await auditCall({ achievement: ach, achievementPost, call, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_long", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    // The hour candle (0.3M-3M) would pass a 705K entry; the 5-minute candle (680K-720K) is the real test.
    expect(r.verdicts[0].verdict).toBe("TRUE");
    expect(r.verdicts[0].observedDisplay).toContain("$680.0K–$720.0K");
    expect(r.verdicts[0].observedDisplay).toContain("5-minute candle of the call");
    // The 3M high of the call's hour came before the call and the 5M spike after the brag: neither counts.
    expect(r.verdicts[1].verdict).toBe("FALSE");
    expect(r.peakUsd).toBe(2_100_000);
    // Two 5-minute edges, the 5-minute entry candles and the 1-minute candles of the call (none here).
    expect(r.bundle.sources.filter((x) => x.url.includes("/ohlcv/minute")).length).toBe(4);
  });
});

describe("share card lines", () => {
  it("keeps a long call-audit line inside the card, shortening wording before cutting", async () => {
    const { fitCardLine } = await import("../src/web/ui");
    const line = "Claimed: $41.0K  ->  Actually: $45.8K–$46.6K (market cap, 5-minute candle of the call, 2026-05-27 08:35 UTC)";
    const fitted = fitCardLine(line, 880, 19);
    expect(fitted.length).toBeLessThanOrEqual(Math.floor(880 / (19 * 0.5)));
    expect(fitted).toBe("Claimed: $41.0K  ->  Actually: $45.8K–$46.6K (mcap, 5-min candle, 2026-05-27 08:35 UTC)");
    expect(fitCardLine("Claimed: $41.0K  ->  Actually: $45.8K–$46.6K (market cap, 1-minute candle of the call, 2026-05-27 08:35 UTC)", 880, 19)).toBe("Claimed: $41.0K  ->  Actually: $45.8K–$46.6K (mcap, 1-min candle, 2026-05-27 08:35 UTC)");
    expect(fitCardLine("Claimed: $5  ->  Actually: $5", 880, 19)).toBe("Claimed: $5  ->  Actually: $5");
    expect(fitCardLine("x".repeat(200), 880, 19).endsWith("…")).toBe(true);
  });
});

describe("what a brag is worth", () => {
  it("adds up every audit, counts entries claimed below the call candle, and shows the findings", async () => {
    const { buildScorecard } = await import("../src/watch/scorecard.js");
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const good = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 3_230_000)), maxRetries: 0 });
    const late = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(2_000_000, 2_100_000, 3_230_000)), maxRetries: 0 });
    const store = new MemoryBundleStore();
    const a = await auditCall({ achievement: ach, achievementPost, call: callPost, client: good, nowMs: ACH_AT * 1000, makeId: () => "rcpt_a", store });
    const b = await auditCall({ achievement: ach, achievementPost, call: callPost, client: late, nowMs: ACH_AT * 1000, makeId: () => "rcpt_b", store });
    if (typeof a === "string" || typeof b === "string") throw new Error("audit failed");
    const card = buildScorecard([a.bundle, b.bundle], new Set());
    expect(card.callSummary).toMatchObject({ audits: 2, callers: 1, entrySettled: 2, entryHeld: 1, entryClaimedTooLow: 1, peakHeld: 2, medianClaimedMultiple: 4, holdKnown: 2, holdersDown: 1 });
    expect(card.callSummary?.firstCallAt).toBe(new Date(CALL_AT * 1000).toISOString());
    const page = renderChannelsPage(card);
    expect(page).toContain("What a brag is worth");
    expect(page).toContain("1 of 2");
  });

  it("groups the same call text posted by different callers within two minutes", async () => {
    const { findCopyGroups, callRefOf } = await import("../src/watch/scorecard.js");
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 3_230_000)), maxRetries: 0 });
    const store = new MemoryBundleStore();
    const mk = async (caller: string, n: number, offsetSec: number, text: string, id: string) => {
      const ach = { ...parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!, caller, callUrl: `https://t.me/${caller}/${n}` };
      const call = post({ channel: caller, number: n, url: `https://t.me/${caller}/${n}`, text, postedAt: new Date((CALL_AT + offsetSec) * 1000).toISOString() });
      const r = await auditCall({ achievement: ach, achievementPost, call, client, nowMs: ACH_AT * 1000, makeId: () => id, store });
      if (typeof r === "string") throw new Error(r);
      return r.bundle;
    };
    const same = `Aped $ALM as gamble hearing things\n${ADDR}`;
    const bundles = [
      await mk("DoxxedGamble", 6033, 0, same, "rcpt_1"),
      await mk("CryptoAngelasCall", 4484, 0, same, "rcpt_2"),
      await mk("OtherCaller", 77, 3600, same, "rcpt_3"),
      await mk("Solo", 5, 0, `going viral\n${ADDR}`, "rcpt_4"),
    ];
    const groups = findCopyGroups(bundles.map((b) => callRefOf(b)!), new Set());
    expect(groups).toHaveLength(1);
    expect(groups[0].callers.sort()).toEqual(["CryptoAngelasCall", "DoxxedGamble"]);
    expect(renderChannelsPage({ generatedAt: "", since: null, totalChecks: 0, channels: [], withdrawn: [], copyGroups: groups })).toContain("Same post, different callers");
  });

  it("walks the feed back once per caller and token, without posting", async () => {
    const { runCallBackfill } = await import("../src/calls/watchCalls.js");
    const brag = (n: number) =>
      `<div class="tgme_widget_message_wrap"><div data-post="spydefi/${n}"><div class="tgme_widget_message_text js-message_text">${ALM_TEXT.replace(/\n/g, "<br/>")} <a href="${ALM_LINKS[1]}">x</a> <a href="https://t.me/SIGNALCALLS/38455">View Call</a></div><time datetime="${new Date(ACH_AT * 1000).toISOString()}"></time></div></div>`;
    const callPage = `<div class="tgme_widget_message_wrap"><div data-post="SIGNALCALLS/38455"><div class="tgme_widget_message_text js-message_text">going viral<br/>${ADDR}</div><time datetime="${new Date(CALL_AT * 1000).toISOString()}"></time></div></div>`;
    const cg = fakeFetch(candlesAround(705_900, 761_000, 3_230_000));
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://t.me/s/spydefi")) {
        const before = Number(new URL(url).searchParams.get("before"));
        return new Response(before > 20 ? brag(11) + brag(12) : "");
      }
      if (url.startsWith("https://t.me/s/SIGNALCALLS")) return new Response(callPage);
      return cg(input, init);
    }) as typeof fetch;
    const kvMap = new Map<string, string>();
    const kv = { get: async (k: string) => kvMap.get(k) ?? null, put: async (k: string, v: string) => void kvMap.set(k, v) };
    const store = new MemoryBundleStore();
    let n = 0;
    const r = await runCallBackfill({ feed: "spydefi", before: 30, kv, store, mode: "pro", apiKey: "k", fetchFn, makeId: () => `rcpt_bf${n++}`, deadlineMs: Date.now() + 20_000, nowMs: ACH_AT * 1000 });
    expect(r.outcomes.filter((o) => o.status === "audited")).toHaveLength(1);
    expect(kvMap.get("calls:bf:spydefi:11")).toBe("pair_done");
    // It keeps walking to older pages within one request; the feed has none, so the walk is done.
    expect(r.nextBefore).toBeNull();
    const again = await runCallBackfill({ feed: "spydefi", before: 30, kv, store, mode: "pro", apiKey: "k", fetchFn, makeId: () => "x", deadlineMs: Date.now() + 20_000 });
    expect(again.outcomes).toEqual([]);
  });
});

describe("home page finding", () => {
  it("states the finding only with enough audits", async () => {
    const { renderBragFindingHtml } = await import("../src/web/ui.js");
    const cs = { audits: 600, callers: 160, entrySettled: 560, entryHeld: 550, entryClaimedTooLow: 5, entryUnverifiable: 40, peakSettled: 600, peakHeld: 580, medianClaimedMultiple: 3, medianMeasuredPeakMultiple: 4.4, medianHoldMultiple: 0.24, holdKnown: 560, holdersDown: 392, firstCallAt: null, lastCallAt: null, firstBragAt: "2026-12-01T00:00:00Z", lastBragAt: "2026-12-09T20:00:00Z" };
    const html = renderBragFindingHtml(cs);
    expect(html).toContain("<strong>600</strong>");
    expect(html).toContain("<strong>97%</strong>");
    expect(html).toContain("x0.24");
    expect(html).toContain("<strong>70%</strong>");
    expect(renderBragFindingHtml({ ...cs, audits: 10 })).toBe("");
    expect(renderBragFindingHtml(null)).toBe("");
  });
});

describe("history walk and the recent list", () => {
  it("keeps history-walk receipts out of the recent list", async () => {
    const store = new MemoryBundleStore();
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: fakeFetch(candlesAround(705_900, 761_000, 3_230_000)), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_walk", store, listed: false });
    await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_live", store });
    expect((await store.listRecent(10)).map((b) => b.id)).toEqual(["rcpt_live"]);
    expect(await store.get("rcpt_walk")).not.toBeNull();
  });
});

describe("liquid pools only", () => {
  function twoPoolFetch(deepCandles: number[][], otherCandles: number[][], reserves: [string, string]): typeof fetch {
    return (async (input: RequestInfo | URL) => {
      const url = String(input);
      let body: unknown;
      if (url.includes("/search/pools")) {
        body = {
          data: [
            { id: "bsc_0xthin", attributes: { address: "0xthin", name: "ALM / USDT", reserve_in_usd: reserves[0] }, relationships: { base_token: { data: { id: `bsc_${ADDR}` } } } },
            { id: "bsc_0xmain", attributes: { address: "0xmain", name: "ALM / WBNB", reserve_in_usd: reserves[1] }, relationships: { base_token: { data: { id: `bsc_${ADDR}` } } } },
          ],
        };
      } else if (url.includes("/pools/0xthin/ohlcv/")) {
        body = { data: { attributes: { ohlcv_list: deepCandles } } };
      } else if (url.includes("/pools/0xmain/ohlcv/")) {
        body = { data: { attributes: { ohlcv_list: otherCandles } } };
      } else if (url.includes(`/tokens/${ADDR}`)) {
        body = { data: { attributes: { symbol: "ALM", name: "Asian Lives Matter", price_usd: "0.000001", fdv_usd: "1000000", market_cap_usd: "1000000" } } };
      } else {
        return new Response("not found", { status: 404 });
      }
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
  }

  it("does not call a peak false when another liquid pool shows it was reached", async () => {
    // The deepest pool at audit time never got near the claim; the other liquid pool did.
    const fetchFn = twoPoolFetch(candlesAround(705_900, 761_000, 2_000_000), candlesAround(705_900, 761_000, 3_230_000), ["90000", "60000"]);
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn, maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_pools", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts.map((v) => v.verdict)).toEqual(["TRUE", "TRUE"]);
    expect(r.bundle.token.resolutionNote).toContain("0xmain");
    expect(r.bundle.token.resolutionNote).toContain("2 pools checked");
  });

  it("judges each claim on its own: a pool with no data at the call cannot erase a false entry", async () => {
    // Deepest pool: traded at the call, entry far below its candle, peak short.
    const deep = candlesAround(2_000_000, 2_100_000, 2_000_000);
    // Second pool: opened after the call, so it has no entry data, but it reached the peak.
    const late = candlesAround(705_900, 761_000, 3_230_000).slice(2);
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: twoPoolFetch(deep, late, ["90000", "60000"]), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_each", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts.map((v) => v.verdict)).toEqual(["FALSE", "TRUE"]);
    expect(r.bundle.token.resolutionNote).toContain("entry on bsc pool 0xthin, peak on bsc pool 0xmain");
  });

  it("still says false when every traded pool agrees, and skips a pool with no volume in the window", async () => {
    const low = candlesAround(705_900, 761_000, 2_000_000);
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: twoPoolFetch(low, low, ["90000", "60000"]), maxRetries: 0 });
    const ach = parseAchievement(ALM_TEXT, ALM_LINKS, achievementPost.url)!;
    const r = await auditCall({ achievement: ach, achievementPost, call: callPost, client, nowMs: ACH_AT * 1000, makeId: () => "rcpt_f", store: new MemoryBundleStore() });
    if (typeof r === "string") throw new Error(r);
    expect(r.verdicts[1].verdict).toBe("FALSE");
    // The deepest pool's candles carry no volume (as on 9 Dec): it is skipped, the traded pool decides.
    const noVolume = low.map((c) => [...c.slice(0, 5), 0]);
    const skip = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: twoPoolFetch(noVolume, candlesAround(705_900, 761_000, 3_230_000), ["90000", "60000"]), maxRetries: 0 });
    const s2 = await auditCall({ achievement: ach, achievementPost, call: callPost, client: skip, nowMs: ACH_AT * 1000, makeId: () => "rcpt_s", store: new MemoryBundleStore() });
    if (typeof s2 === "string") throw new Error(s2);
    expect(s2.verdicts.map((v) => v.verdict)).toEqual(["TRUE", "TRUE"]);
    expect(s2.bundle.token.resolutionNote).toContain("0xmain");
    const none = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: twoPoolFetch(noVolume, noVolume, ["90000", "60000"]), maxRetries: 0 });
    expect(await auditCall({ achievement: ach, achievementPost, call: callPost, client: none, nowMs: ACH_AT * 1000, makeId: () => "x", store: new MemoryBundleStore() })).toBe("no_history");
  });
});

describe("channels network share", () => {
  const caller = (networks?: string[]) => ({
    caller: "c1", audits: 2, entryHeld: 1, entrySettled: 2, peakHeld: 2, peakSettled: 2,
    medianClaimedMultiple: 3, medianHoldMultiple: 0.5, holdersDown: 1, networks,
    solana: networks?.includes("solana") ? { audits: 1, entryHeld: 1, entrySettled: 1, peakHeld: 1, peakSettled: 1, medianClaimedMultiple: 3, medianHoldMultiple: 0.5, holdersDown: 1 } : undefined,
    receipts: [],
  });
  const base = { generatedAt: "", since: null, totalChecks: 0, channels: [], withdrawn: [], copyGroups: [], totalAudits: 2 };
  it("hides the Solana share and filter while some audits have no network yet", () => {
    const page = renderChannelsPage({ ...base, callers: [caller(undefined)] } as never);
    expect(page).not.toContain("audits are Solana tokens");
    expect(page).not.toContain("Solana only");
    const partial = renderChannelsPage({ ...base, callers: [caller(["solana", "unknown"])], callSummary: { solanaAudits: 1 } } as never);
    expect(partial).not.toContain("audits are Solana tokens");
  });
  it("shows them once every audit has a network", () => {
    const page = renderChannelsPage({ ...base, callers: [caller(["solana", "bsc"])], callSummary: { solanaAudits: 1 } } as never);
    expect(page).toContain("1 of 2 audits are Solana tokens");
    expect(page).toContain("Solana only");
  });
  it("writes the audit count with a thousands separator", () => {
    const page = renderChannelsPage({ ...base, totalAudits: 1519, callers: [caller(["solana", "bsc"])], callSummary: { solanaAudits: 1127 } } as never);
    expect(page).toContain("<strong>1,519</strong> calls audited on their own");
    expect(page).toContain("1,127 of 1,519 audits are Solana tokens");
  });
});
