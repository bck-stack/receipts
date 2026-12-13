import { describe, expect, it } from "vitest";
import type { EvidenceBundle } from "../src/bundle/canonical.js";
import { buildScorecard, watchSourceOf } from "../src/watch/scorecard.js";
import { renderAutonomousBandHtml, renderChannelsPage, renderHomePage, renderLiveWatchHtml } from "../src/web/ui.js";

function bundle(id: string, inputPost: string, verdicts: string[], createdAt: string, symbol = "TKN"): EvidenceBundle {
  return {
    id,
    createdAt,
    inputPost,
    token: { address: "addr", symbol, name: symbol, coingeckoCoinId: null, resolutionNote: null },
    verdicts: verdicts.map((v) => ({ verdict: v })),
  } as unknown as EvidenceBundle;
}

describe("channel report card", () => {
  const bundles = [
    bundle("w1", "https://t.me/SolTrending/100 \n\ntext", ["TRUE", "FALSE", "UNVERIFIABLE"], "2026-12-09T01:00:00Z", "AAA"),
    bundle("w2", "https://t.me/SolTrending/101 \n\ntext", ["TRUE", "TRUE"], "2026-12-09T03:00:00Z", "BBB"),
    bundle("w3", "https://t.me/SIGNALCALLS/7 \n\ntext", ["MISLEADING"], "2026-12-09T02:00:00Z", "CCC"),
    bundle("w4", "https://t.me/SolTrending/90 \n\ntext", ["FALSE", "FALSE"], "2026-12-09T00:30:00Z", "ALM"),
    bundle("w5", "$JUP liquidity $5M", ["TRUE"], "2026-12-09T04:00:00Z"),
  ];

  it("counts only watch-made receipts, per channel, and leaves corrected ones out", () => {
    const card = buildScorecard(bundles, new Set(["w4"]), Date.parse("2026-12-09T05:00:00Z"));
    expect(card.totalChecks).toBe(3);
    expect(card.since).toBe("2026-12-09T00:30:00Z");
    expect(card.withdrawn.map((r) => r.id)).toEqual(["w4"]);
    const sol = card.channels.find((c) => c.channel === "SolTrending")!;
    expect(sol.checks).toBe(2);
    expect(sol.claims).toEqual({ TRUE: 3, MISLEADING: 0, FALSE: 1, UNVERIFIABLE: 1 });
    expect(sol.settled).toBe(4);
    expect(sol.heldUpPct).toBe(75);
    expect(sol.receipts.map((r) => r.id)).toEqual(["w2", "w1"]);
    const sig = card.channels.find((c) => c.channel === "SIGNALCALLS")!;
    expect(sig.heldUpPct).toBe(0);
    expect(card.channels[0].channel).toBe("SolTrending");
  });

  it("recognises a watch receipt only by the post link it starts with", () => {
    expect(watchSourceOf({ inputPost: "https://t.me/SolTrending/100 \n\nx" })).toEqual({ channel: "SolTrending", postUrl: "https://t.me/SolTrending/100" });
    expect(watchSourceOf({ inputPost: "see https://t.me/SolTrending/100 " })).toBeNull();
  });

  it("renders the page with the table, each receipt and the withdrawn list", () => {
    const html = renderChannelsPage(buildScorecard(bundles, new Set(["w4"])));
    expect(html).toContain("Channel report card");
    expect(html).toContain("<strong>75%</strong>");
    expect(html).toContain('href="/r/w2"');
    expect(html).toContain("Withdrawn by us");
    expect(html).toContain("Market cap / FDV history = price history x today's market cap (or FDV) / price");
    expect(html).not.toContain('href="/r/w5"');
  });

  it("shows the latest watch check as a live line on the home page", () => {
    const html = renderLiveWatchHtml(bundles[0], Date.parse("2026-12-09T01:12:00Z"));
    expect(html).toContain("Checked on its own 12 min ago");
    expect(html).toContain("1 of 2 claims did not hold up");
    expect(html).toContain('href="/channels"');
    expect(renderLiveWatchHtml(bundles[4], Date.now())).toBe("");
  });

  it("renders the autonomous watch band with up to 3 checks and /channels totals above the home form", () => {
    const html = renderHomePage({
      recentWatch: [bundles[1], bundles[2], bundles[0], bundles[3]],
      channelTotals: { totalChecks: 54, totalAudits: 1513, callers: 274, copyGroups: 28, withdrawn: 24 },
      nowMs: Date.parse("2026-12-09T03:15:00Z"),
    });
    const bandPos = html.indexOf('aria-label="Latest autonomous checks"');
    const formPos = html.indexOf('id="check-form"');
    expect(bandPos).toBeGreaterThan(-1);
    expect(formPos).toBeGreaterThan(bandPos);
    expect(html).toContain("Running on its own every 15 minutes");
    expect(html).toContain("1,513 call brags audited");
    expect(html).toContain("274 callers");
    expect(html).toContain("54 channel posts checked");
    expect(html).toContain("28 duplicate-post groups");
    expect(html).toContain('href="/r/w2"');
    expect(html).toContain('href="/r/w3"');
    expect(html).toContain('href="/r/w1"');
    expect(html).not.toContain('href="/r/w4"');
    expect(renderAutonomousBandHtml({ recentWatch: [], channelTotals: null, nowMs: Date.now() })).toBe("");
  });
});
