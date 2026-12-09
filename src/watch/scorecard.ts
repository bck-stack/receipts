/**
 * Channel report card: every post the channel watch checked on its own, grouped by channel.
 *
 * Only claims CoinGecko could settle are counted (UNVERIFIABLE is shown apart). A receipt with a
 * published correction (our own parsing error) is listed as withdrawn and left out of the counts:
 * the channel is not blamed for our mistake. The sealed receipts stay as they were.
 */
import type { EvidenceBundle } from "../bundle/canonical.js";
import type { Verdict } from "../checker/verdict.js";

export interface WatchReceiptRef {
  id: string;
  createdAt: string;
  symbol: string;
  postUrl: string;
  verdicts: Verdict[];
  withdrawn: boolean;
}

export interface ChannelCard {
  channel: string;
  checks: number;
  claims: Record<Verdict, number>;
  settled: number; // TRUE + MISLEADING + FALSE
  heldUpPct: number | null; // TRUE / settled, one decimal
  lastCheckedAt: string | null;
  receipts: WatchReceiptRef[];
}

export interface CallAuditRef {
  id: string;
  createdAt: string;
  symbol: string;
  callUrl: string;
  claimedMultiple: number | null;
  entry: Verdict;
  peak: Verdict;
  /** Today's market cap / market cap at the call, when the call candle exists. */
  holdMultiple: number | null;
}

export interface CallerCard {
  caller: string;
  audits: number;
  entryHeld: number;
  entrySettled: number;
  peakHeld: number;
  peakSettled: number;
  medianClaimedMultiple: number | null;
  medianHoldMultiple: number | null;
  /** Audits where holding from the call to now is below the entry. */
  holdersDown: number;
  receipts: CallAuditRef[];
}

/** Every call audit added up: the numbers behind "what a brag is worth". */
export interface CallSummary {
  audits: number;
  callers: number;
  entrySettled: number;
  entryHeld: number;
  /** Entry claims below the low of the call's candle: the token was already higher when the call went out. */
  entryClaimedTooLow: number;
  entryUnverifiable: number;
  peakSettled: number;
  peakHeld: number;
  medianClaimedMultiple: number | null;
  /** Peak market cap after the call / market cap at the call, as measured. */
  medianMeasuredPeakMultiple: number | null;
  medianHoldMultiple: number | null;
  holdKnown: number;
  holdersDown: number;
  firstCallAt: string | null;
  lastCallAt: string | null;
}

/** Calls posted by different callers with the same text within two minutes of each other. */
export interface CopyGroup {
  postedAt: string;
  callers: string[];
  receipts: Array<{ id: string; caller: string; callUrl: string; postedAt: string }>;
  snippet: string;
}

export interface Scorecard {
  generatedAt: string;
  since: string | null;
  totalChecks: number;
  channels: ChannelCard[];
  withdrawn: WatchReceiptRef[];
  /** Call audits (src/calls), per caller; kept apart from the channel checks above. */
  callers: CallerCard[];
  totalAudits: number;
  callSummary?: CallSummary;
  copyGroups?: CopyGroup[];
}

export function isCallAudit(b: Pick<EvidenceBundle, "verdicts">): boolean {
  return b.verdicts.some((v) => v.claim?.type === "call_entry_mcap" || v.claim?.type === "call_peak_mcap");
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Number(((s[m - 1] + s[m]) / 2).toFixed(2));
}

export function buildCallerBoard(bundles: EvidenceBundle[], withdrawnIds: Set<string>): CallerCard[] {
  const by = new Map<string, CallerCard>();
  const seen = new Set<string>();
  for (const b of bundles) {
    if (seen.has(b.id) || withdrawnIds.has(b.id) || !isCallAudit(b)) continue;
    seen.add(b.id);
    const src = watchSourceOf(b);
    if (!src) continue;
    const entry = b.verdicts.find((v) => v.claim?.type === "call_entry_mcap");
    const peak = b.verdicts.find((v) => v.claim?.type === "call_peak_mcap");
    if (!entry || !peak) continue;
    const metrics = peak.metrics ?? entry.metrics ?? {};
    const ref: CallAuditRef = {
      id: b.id,
      createdAt: b.createdAt,
      symbol: b.token.symbol,
      callUrl: src.postUrl,
      claimedMultiple: typeof metrics.claimedMultiple === "number" ? metrics.claimedMultiple : null,
      entry: entry.verdict,
      peak: peak.verdict,
      holdMultiple: typeof metrics.holdMultiple === "number" ? metrics.holdMultiple : null,
    };
    const key = src.channel.toLowerCase();
    let card = by.get(key);
    if (!card) {
      card = { caller: src.channel, audits: 0, entryHeld: 0, entrySettled: 0, peakHeld: 0, peakSettled: 0, medianClaimedMultiple: null, medianHoldMultiple: null, holdersDown: 0, receipts: [] };
      by.set(key, card);
    }
    card.audits += 1;
    if (ref.entry !== "UNVERIFIABLE") {
      card.entrySettled += 1;
      if (ref.entry === "TRUE") card.entryHeld += 1;
    }
    if (ref.peak !== "UNVERIFIABLE") {
      card.peakSettled += 1;
      if (ref.peak === "TRUE") card.peakHeld += 1;
    }
    if (ref.holdMultiple !== null && ref.holdMultiple < 1) card.holdersDown += 1;
    card.receipts.push(ref);
  }
  const cards = [...by.values()].map((c) => {
    c.medianClaimedMultiple = median(c.receipts.flatMap((r) => (r.claimedMultiple !== null ? [r.claimedMultiple] : [])));
    c.medianHoldMultiple = median(c.receipts.flatMap((r) => (r.holdMultiple !== null ? [r.holdMultiple] : [])));
    c.receipts.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return c;
  });
  cards.sort((a, b) => b.audits - a.audits || a.caller.localeCompare(b.caller));
  return cards;
}

const WATCH_SOURCE = /^https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)\s/;

/** The channel and post a watch-made receipt came from, or null for a check a person asked for. */
export function watchSourceOf(bundle: Pick<EvidenceBundle, "inputPost">): { channel: string; postUrl: string } | null {
  const m = bundle.inputPost.match(WATCH_SOURCE);
  if (!m) return null;
  return { channel: m[1], postUrl: `https://t.me/${m[1]}/${m[2]}` };
}

/** The caller's own post as the audit stored it: "Original call, <time>:" and its text, at the end of the input. */
export function originalCallOf(b: Pick<EvidenceBundle, "inputPost">): { postedAt: string; text: string } | null {
  const m = b.inputPost.match(/\nOriginal call, (\S+):\n([\s\S]*)$/);
  return m ? { postedAt: m[1], text: m[2] } : null;
}

export function buildCallSummary(bundles: EvidenceBundle[], withdrawnIds: Set<string>): CallSummary {
  const sum: CallSummary = {
    audits: 0, callers: 0, entrySettled: 0, entryHeld: 0, entryClaimedTooLow: 0, entryUnverifiable: 0,
    peakSettled: 0, peakHeld: 0, medianClaimedMultiple: null, medianMeasuredPeakMultiple: null,
    medianHoldMultiple: null, holdKnown: 0, holdersDown: 0, firstCallAt: null, lastCallAt: null,
  };
  const callers = new Set<string>();
  const claimed: number[] = [];
  const measured: number[] = [];
  const hold: number[] = [];
  const seen = new Set<string>();
  for (const b of bundles) {
    if (seen.has(b.id) || withdrawnIds.has(b.id) || !isCallAudit(b)) continue;
    seen.add(b.id);
    const entry = b.verdicts.find((v) => v.claim?.type === "call_entry_mcap");
    const peak = b.verdicts.find((v) => v.claim?.type === "call_peak_mcap");
    const src = watchSourceOf(b);
    if (!entry || !peak || !src) continue;
    sum.audits += 1;
    callers.add(src.channel.toLowerCase());
    const m = entry.metrics ?? peak.metrics ?? {};
    if (entry.verdict === "UNVERIFIABLE") sum.entryUnverifiable += 1;
    else {
      sum.entrySettled += 1;
      if (entry.verdict === "TRUE") sum.entryHeld += 1;
      if (typeof m.entryLowUsd === "number" && typeof entry.claim.value === "number" && entry.claim.value < m.entryLowUsd * 0.75) sum.entryClaimedTooLow += 1;
    }
    if (peak.verdict !== "UNVERIFIABLE") {
      sum.peakSettled += 1;
      if (peak.verdict === "TRUE") sum.peakHeld += 1;
    }
    if (typeof m.claimedMultiple === "number") claimed.push(m.claimedMultiple);
    if (typeof m.peakMultiple === "number") measured.push(m.peakMultiple);
    if (typeof m.holdMultiple === "number") {
      hold.push(m.holdMultiple);
      sum.holdKnown += 1;
      if (m.holdMultiple < 1) sum.holdersDown += 1;
    }
    const call = originalCallOf(b);
    if (call) {
      if (!sum.firstCallAt || call.postedAt < sum.firstCallAt) sum.firstCallAt = call.postedAt;
      if (!sum.lastCallAt || call.postedAt > sum.lastCallAt) sum.lastCallAt = call.postedAt;
    }
  }
  sum.callers = callers.size;
  sum.medianClaimedMultiple = median(claimed);
  sum.medianMeasuredPeakMultiple = median(measured);
  sum.medianHoldMultiple = median(hold);
  return sum;
}

const COPY_WINDOW_MS = 120_000;

function normalizeCallText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Different callers posting the same text within two minutes. A copy of a public post is not
 * proof of one owner, so the page shows the posts side by side and lets the reader judge.
 */
export function findCopyGroups(bundles: EvidenceBundle[], withdrawnIds: Set<string>): CopyGroup[] {
  const byText = new Map<string, Array<{ id: string; caller: string; callUrl: string; postedAt: string; ms: number; text: string }>>();
  for (const b of bundles) {
    if (withdrawnIds.has(b.id) || !isCallAudit(b)) continue;
    const src = watchSourceOf(b);
    const call = originalCallOf(b);
    if (!src || !call) continue;
    const norm = normalizeCallText(call.text);
    if (norm.length < 12) continue;
    const ms = Date.parse(call.postedAt);
    if (!Number.isFinite(ms)) continue;
    const list = byText.get(norm) ?? [];
    if (!list.some((x) => x.id === b.id)) list.push({ id: b.id, caller: src.channel, callUrl: src.postUrl, postedAt: call.postedAt, ms, text: call.text });
    byText.set(norm, list);
  }
  const groups: CopyGroup[] = [];
  for (const list of byText.values()) {
    list.sort((a, b) => a.ms - b.ms);
    let cluster: typeof list = [];
    const flush = () => {
      const callers = [...new Set(cluster.map((x) => x.caller.toLowerCase()))];
      if (callers.length >= 2) {
        const snippet = cluster[0].text.replace(/\s+/g, " ").trim();
        groups.push({
          postedAt: cluster[0].postedAt,
          callers: [...new Set(cluster.map((x) => x.caller))],
          receipts: cluster.map(({ id, caller, callUrl, postedAt }) => ({ id, caller, callUrl, postedAt })),
          snippet: snippet.length > 140 ? `${snippet.slice(0, 137)}...` : snippet,
        });
      }
    };
    for (const x of list) {
      if (cluster.length && x.ms - cluster[cluster.length - 1].ms > COPY_WINDOW_MS) {
        flush();
        cluster = [];
      }
      cluster.push(x);
    }
    flush();
  }
  return groups.sort((a, b) => (a.postedAt < b.postedAt ? 1 : -1));
}

export function buildScorecard(bundles: EvidenceBundle[], withdrawnIds: Set<string>, nowMs = Date.now()): Scorecard {
  const byChannel = new Map<string, ChannelCard>();
  const withdrawn: WatchReceiptRef[] = [];
  let since: string | null = null;
  let total = 0;
  const seen = new Set<string>();
  for (const b of bundles) {
    if (seen.has(b.id)) continue;
    seen.add(b.id);
    const src = watchSourceOf(b);
    if (!src) continue;
    const ref: WatchReceiptRef = {
      id: b.id,
      createdAt: b.createdAt,
      symbol: b.token.symbol,
      postUrl: src.postUrl,
      verdicts: b.verdicts.map((v) => v.verdict),
      withdrawn: withdrawnIds.has(b.id),
    };
    if (!since || b.createdAt < since) since = b.createdAt;
    if (ref.withdrawn) {
      withdrawn.push(ref);
      continue;
    }
    if (isCallAudit(b)) continue;
    total += 1;
    const key = src.channel.toLowerCase();
    let card = byChannel.get(key);
    if (!card) {
      card = {
        channel: src.channel,
        checks: 0,
        claims: { TRUE: 0, MISLEADING: 0, FALSE: 0, UNVERIFIABLE: 0 },
        settled: 0,
        heldUpPct: null,
        lastCheckedAt: null,
        receipts: [],
      };
      byChannel.set(key, card);
    }
    card.checks += 1;
    for (const v of ref.verdicts) card.claims[v] += 1;
    if (!card.lastCheckedAt || b.createdAt > card.lastCheckedAt) card.lastCheckedAt = b.createdAt;
    card.receipts.push(ref);
  }
  const channels = [...byChannel.values()].map((c) => {
    c.settled = c.claims.TRUE + c.claims.MISLEADING + c.claims.FALSE;
    c.heldUpPct = c.settled ? Math.round((c.claims.TRUE / c.settled) * 1000) / 10 : null;
    c.receipts.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return c;
  });
  channels.sort((a, b) => b.checks - a.checks || a.channel.localeCompare(b.channel));
  const callers = buildCallerBoard(bundles, withdrawnIds);
  const totalAudits = callers.reduce((s, c) => s + c.audits, 0);
  return {
    generatedAt: new Date(nowMs).toISOString(),
    since,
    totalChecks: total,
    channels,
    withdrawn,
    callers,
    totalAudits,
    callSummary: buildCallSummary(bundles, withdrawnIds),
    copyGroups: findCopyGroups(bundles, withdrawnIds),
  };
}

/** KV key holding the ids of every receipt the watch made (the recent list keeps only 50). */
export const WATCH_INDEX_KEY = "watch:index";

interface KvLike {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: { expirationTtl?: number }): Promise<void>;
}

export async function appendWatchIndex(kv: KvLike, id: string): Promise<void> {
  const ids = await readWatchIndex(kv);
  if (ids.includes(id)) return;
  ids.unshift(id);
  await kv.put(WATCH_INDEX_KEY, JSON.stringify(ids.slice(0, 5000)));
}

export async function readWatchIndex(kv: KvLike): Promise<string[]> {
  const raw = await kv.get(WATCH_INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}
