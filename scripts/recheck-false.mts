// Re-runs call audits that ended FALSE with the current rules (liquid pools only, every liquid
// pool checked before a claim is called false) and lists the ones whose verdict changes.
// Usage: npx tsx --env-file=.env scripts/recheck-false.mts <ids.json> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { parseAchievement } from "../src/calls/achievement.js";
import { auditCall } from "../src/calls/audit.js";
import { fetchChannelPost } from "../src/watch/channelPage.js";
import { MemoryBundleStore } from "../src/bundle/store.js";

const ids = JSON.parse(readFileSync(process.argv[2], "utf8")) as Array<{ id: string; entry: string; peak: string }>;
const client = new CoinGeckoClient({ mode: "pro", apiKey: process.env.COINGECKO_API_KEY });
const out: unknown[] = [];
for (const item of ids) {
  try {
    const b = await (await fetch(`https://receipts-check.vercel.app/r/${item.id}.json`)).json();
    const am = String(b.inputPost).match(/Call audit of https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+):/);
    if (!am) throw new Error("no achievement url");
    const post = await fetchChannelPost(am[1], Number(am[2]));
    if (!post) throw new Error("achievement post gone");
    const ach = parseAchievement(post.text, post.links, post.url);
    const cm = ach?.callUrl?.match(/t\.me\/([A-Za-z0-9_]+)\/(\d+)/);
    const call = cm ? await fetchChannelPost(cm[1], Number(cm[2])) : null;
    if (!ach || !call) throw new Error("call post not readable");
    const r = await auditCall({ achievement: ach, achievementPost: post, call, client, nowMs: Date.now(), makeId: () => "rcpt_recheck", store: new MemoryBundleStore() });
    if (typeof r === "string") {
      out.push({ ...item, now: r });
    } else {
      const [e, p] = r.verdicts;
      out.push({
        ...item,
        nowEntry: e.verdict,
        nowPeak: p.verdict,
        entryObserved: e.observedDisplay,
        peakObserved: p.observedDisplay,
        claimEntry: e.claimedDisplay,
        claimPeak: p.claimedDisplay,
        pool: r.bundle.token.resolutionNote,
        oldPool: b.token.resolutionNote,
      });
    }
  } catch (caught) {
    out.push({ ...item, error: caught instanceof Error ? caught.message : String(caught) });
  }
  writeFileSync(process.argv[3], JSON.stringify(out, null, 1));
}
console.log("done", out.length);
