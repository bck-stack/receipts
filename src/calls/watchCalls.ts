/**
 * Call watch: reads call-tracker feeds (public channels where a bot posts "Achievement Unlocked: x17"
 * for many callers, such as t.me/spydefi), audits the newest achievements against price history,
 * seals each receipt, and posts it to Receipts' own group. Runs on the same 15-minute cron as the
 * channel watch, with its own caps.
 */
import type { EvidenceBundle } from "../bundle/canonical.js";
import type { BundleStore } from "../bundle/store.js";
import { CoinGeckoClient } from "../coingecko/client.js";
import type { CoinGeckoMode } from "../coingecko/types.js";
import { captureError } from "../observability.js";
import { fetchChannelPost, fetchChannelPosts } from "../watch/channelPage.js";
import type { WatchKv } from "../watch/channelWatch.js";
import { appendWatchIndex } from "../watch/scorecard.js";
import { parseAchievement } from "./achievement.js";
import { auditCall } from "./audit.js";

export interface CallWatchOptions {
  feeds: string[];
  kv: WatchKv;
  store: BundleStore;
  mode: CoinGeckoMode;
  apiKey?: string;
  maxPerRun?: number;
  maxPerDay?: number;
  nowMs?: number;
  fetchFn?: typeof fetch;
  makeId: () => string;
  sealFn?: (bundle: EvidenceBundle) => Promise<EvidenceBundle>;
  /** Posts the receipt to the group; returns whether it was posted. */
  post?: (caption: string, receiptId: string) => Promise<boolean>;
  origin: string;
}

export interface CallWatchOutcome {
  feed: string;
  post?: string;
  status: "audited" | "no_new_post" | "skipped" | "daily_cap" | "paced" | "run_cap" | "error";
  receipt?: string;
  detail?: string;
}

/** The same caller and token are audited at most once in this window (bots post x4, x5, x6...). */
const REPEAT_SECONDS = 3 * 86_400;
/** Achievements tried per feed per run (some have no checkable call behind them). */
const MAX_TRIES = 4;

export function formatCallCaption(params: {
  caller: string;
  callUrl: string;
  symbol: string;
  claimed: string;
  verdicts: Array<{ verdict: string; claimedDisplay: string; observedDisplay: string }>;
  shareUrl: string;
}): string {
  const mark = (v: string) => (v === "TRUE" ? "✅" : v === "FALSE" ? "❌" : v === "MISLEADING" ? "⚠️" : "❔");
  return [
    `Call audit: @${params.caller} on ${params.symbol} (${params.claimed})`,
    params.callUrl,
    "",
    ...params.verdicts.map((v) => `${mark(v.verdict)} ${v.claimedDisplay} → ${v.observedDisplay}`),
    "",
    `Receipt: ${params.shareUrl}`,
  ].join("\n");
}

export async function runCallWatch(opts: CallWatchOptions): Promise<CallWatchOutcome[]> {
  const nowMs = opts.nowMs ?? Date.now();
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const dayKey = `calls:count:${day}`;
  const maxPerRun = opts.maxPerRun ?? 1;
  const maxPerDay = opts.maxPerDay ?? 24;
  const at = new Date(nowMs);
  const hour = at.getUTCHours() + at.getUTCMinutes() / 60;
  const pacedLimit = Math.min(maxPerDay, Math.floor((hour * maxPerDay) / 24) + 1);
  let today = Number((await opts.kv.get(dayKey)) || 0);
  let thisRun = 0;
  const client = new CoinGeckoClient({ mode: opts.mode, apiKey: opts.apiKey, fetchFn: opts.fetchFn });
  const outcomes: CallWatchOutcome[] = [];

  for (const feed of opts.feeds) {
    if (today >= maxPerDay) {
      outcomes.push({ feed, status: "daily_cap" });
      continue;
    }
    if (today >= pacedLimit) {
      outcomes.push({ feed, status: "paced" });
      continue;
    }
    if (thisRun >= maxPerRun) {
      outcomes.push({ feed, status: "run_cap" });
      continue;
    }
    try {
      const lastKey = `calls:last:${feed.toLowerCase()}`;
      const last = Number((await opts.kv.get(lastKey)) || 0);
      const posts = await fetchChannelPosts(feed, opts.fetchFn);
      const fresh = posts.filter((p) => p.number > last);
      if (fresh.length === 0) {
        outcomes.push({ feed, status: "no_new_post" });
        continue;
      }
      await opts.kv.put(lastKey, String(fresh[fresh.length - 1].number));
      let tries = 0;
      let done = false;
      for (const p of [...fresh].reverse()) {
        if (tries >= MAX_TRIES || done) break;
        const ach = parseAchievement(p.text, p.links, p.url);
        if (!ach || !ach.callUrl) continue;
        const seenKey = `calls:seen:${ach.caller.toLowerCase()}:${(ach.address || ach.tokenName).toLowerCase()}`;
        if (await opts.kv.get(seenKey)) continue;
        tries += 1;
        const m = ach.callUrl.match(/t\.me\/([A-Za-z0-9_]+)\/(\d+)/);
        const call = m ? await fetchChannelPost(m[1], Number(m[2]), opts.fetchFn) : null;
        if (!call) {
          outcomes.push({ feed, post: p.url, status: "skipped", detail: "call post not readable" });
          continue;
        }
        const result = await auditCall({ achievement: ach, achievementPost: p, call, client, nowMs, makeId: opts.makeId, sealFn: opts.sealFn, store: opts.store });
        if (typeof result === "string") {
          await opts.kv.put(seenKey, result, { expirationTtl: REPEAT_SECONDS });
          outcomes.push({ feed, post: p.url, status: "skipped", detail: result });
          continue;
        }
        await opts.kv.put(seenKey, result.bundle.id, { expirationTtl: REPEAT_SECONDS });
        await appendWatchIndex(opts.kv, result.bundle.id);
        today += 1;
        thisRun += 1;
        await opts.kv.put(dayKey, String(today), { expirationTtl: 3 * 86_400 });
        const caption = formatCallCaption({
          caller: ach.caller,
          callUrl: call.url,
          symbol: result.bundle.token.symbol,
          claimed: `x${ach.multiple}`,
          verdicts: result.verdicts,
          shareUrl: `${opts.origin}/r/${result.bundle.id}`,
        });
        if (opts.post) await opts.post(caption, result.bundle.id);
        outcomes.push({ feed, post: p.url, status: "audited", receipt: result.bundle.id });
        done = true;
      }
      if (!done && !outcomes.some((o) => o.feed === feed)) outcomes.push({ feed, status: "skipped", detail: "no auditable achievement" });
    } catch (caught) {
      captureError(caught, "calls/watchCalls.ts:feed", "warning");
      outcomes.push({ feed, status: "error", detail: caught instanceof Error ? caught.message : String(caught) });
    }
  }
  return outcomes;
}
