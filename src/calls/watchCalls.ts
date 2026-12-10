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
import { fetchChannelPageBefore, fetchChannelPost, fetchChannelPosts } from "../watch/channelPage.js";
import type { WatchKv } from "../watch/channelWatch.js";
import { appendCallRefs, appendWatchIndex, callRefOf } from "../watch/scorecard.js";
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
/** How old a brag must be before the live watch audits it. */
export const MIN_BRAG_AGE_MS = 45 * 60_000;
/** Achievements tried per feed per run (some have no checkable call behind them). */
const MAX_TRIES = 4;

/** Set once a caller's call on a token has a receipt; the history walk and the live watch both skip it. */
export function pairKey(caller: string, token: string): string {
  return `calls:pair:${caller.toLowerCase()}:${token.toLowerCase()}`;
}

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
    "Data by CoinGecko API",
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
      // A brag is audited once it is MIN_BRAG_AGE old: a new token's pools reach CoinGecko a
      // little later, and an audit run straight away can only see a thin early pool (10 Dec).
      const matureBefore = nowMs - MIN_BRAG_AGE_MS;
      const fresh = posts.filter((p) => p.number > last && Date.parse(p.postedAt ?? "") <= matureBefore);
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
        if (await opts.kv.get(pairKey(ach.caller, ach.address || ach.tokenName))) continue;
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
        await opts.kv.put(pairKey(ach.caller, ach.address || ach.tokenName), result.bundle.id);
        await appendWatchIndex(opts.kv, result.bundle.id);
        const ref = callRefOf(result.bundle);
        if (ref) await appendCallRefs(opts.kv, [ref]);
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

export interface CallBackfillOptions {
  feed: string;
  /** Walk posts older than this post number. */
  before: number;
  kv: WatchKv;
  store: BundleStore;
  mode: CoinGeckoMode;
  apiKey?: string;
  fetchFn?: typeof fetch;
  makeId: () => string;
  sealFn?: (bundle: EvidenceBundle) => Promise<EvidenceBundle>;
  nowMs?: number;
  /** Stop starting new audits after this moment (epoch ms), so one request ends inside its time limit. */
  deadlineMs: number;
  maxAudits?: number;
}

export interface CallBackfillResult {
  /** Pass as `before` to continue; null when the channel has no older posts. */
  nextBefore: number | null;
  oldestPostAt: string | null;
  outcomes: CallWatchOutcome[];
}

/**
 * Walks a call-tracker feed back in time and audits every brag in it, newest first, once per
 * caller and token (the newest brag, with the highest multiple). Nothing is posted to the group:
 * this builds the sample behind the caller report card, so it covers every brag of the period
 * rather than the one per run the live watch picks.
 */
export async function runCallBackfill(opts: CallBackfillOptions): Promise<CallBackfillResult> {
  const client = new CoinGeckoClient({ mode: opts.mode, apiKey: opts.apiKey, fetchFn: opts.fetchFn });
  const nowMs = opts.nowMs ?? Date.now();
  const maxAudits = opts.maxAudits ?? 8;
  const outcomes: CallWatchOutcome[] = [];
  let before = opts.before;
  let oldestPostAt: string | null = null;
  let audits = 0;
  while (Date.now() < opts.deadlineMs && audits < maxAudits) {
    const page = await fetchChannelPageBefore(opts.feed, before, opts.fetchFn);
    if (page.length === 0) return { nextBefore: null, oldestPostAt, outcomes };
    let stoppedAt: number | null = null;
    for (const p of [...page].reverse()) {
      if (Date.now() >= opts.deadlineMs || audits >= maxAudits) {
        stoppedAt = p.number + 1;
        break;
      }
      oldestPostAt = p.postedAt ?? oldestPostAt;
      const doneKey = `calls:bf:${opts.feed.toLowerCase()}:${p.number}`;
      if (await opts.kv.get(doneKey)) continue;
      const ach = parseAchievement(p.text, p.links, p.url);
      if (!ach || !ach.callUrl) {
        await opts.kv.put(doneKey, "not_an_achievement");
        continue;
      }
      const pk = pairKey(ach.caller, ach.address || ach.tokenName);
      const seenKey = `calls:seen:${ach.caller.toLowerCase()}:${(ach.address || ach.tokenName).toLowerCase()}`;
      if ((await opts.kv.get(pk)) || (await opts.kv.get(seenKey))) {
        await opts.kv.put(doneKey, "pair_done");
        continue;
      }
      try {
        const m = ach.callUrl.match(/t\.me\/([A-Za-z0-9_]+)\/(\d+)/);
        const call = m ? await fetchChannelPost(m[1], Number(m[2]), opts.fetchFn) : null;
        if (!call) {
          await opts.kv.put(doneKey, "call_unreadable");
          outcomes.push({ feed: opts.feed, post: p.url, status: "skipped", detail: "call post not readable" });
          continue;
        }
        const result = await auditCall({ achievement: ach, achievementPost: p, call, client, nowMs, makeId: opts.makeId, sealFn: opts.sealFn, store: opts.store, listed: false });
        if (typeof result === "string") {
          await opts.kv.put(doneKey, result);
          outcomes.push({ feed: opts.feed, post: p.url, status: "skipped", detail: result });
          continue;
        }
        await opts.kv.put(pk, result.bundle.id);
        await opts.kv.put(doneKey, result.bundle.id);
        await appendWatchIndex(opts.kv, result.bundle.id);
        const ref = callRefOf(result.bundle);
        if (ref) await appendCallRefs(opts.kv, [ref]);
        audits += 1;
        outcomes.push({ feed: opts.feed, post: p.url, status: "audited", receipt: result.bundle.id });
      } catch (caught) {
        captureError(caught, "calls/watchCalls.ts:backfill", "warning");
        const detail = caught instanceof Error ? caught.message : String(caught);
        // Marked so one broken post cannot stall the walk; the outcome list keeps it visible.
        await opts.kv.put(doneKey, `error: ${detail.slice(0, 120)}`);
        outcomes.push({ feed: opts.feed, post: p.url, status: "error", detail });
      }
    }
    before = stoppedAt ?? page[0].number;
    if (stoppedAt !== null) break;
  }
  return { nextBefore: before, oldestPostAt, outcomes };
}
