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

export interface Scorecard {
  generatedAt: string;
  since: string | null;
  totalChecks: number;
  channels: ChannelCard[];
  withdrawn: WatchReceiptRef[];
}

const WATCH_SOURCE = /^https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)\s/;

/** The channel and post a watch-made receipt came from, or null for a check a person asked for. */
export function watchSourceOf(bundle: Pick<EvidenceBundle, "inputPost">): { channel: string; postUrl: string } | null {
  const m = bundle.inputPost.match(WATCH_SOURCE);
  if (!m) return null;
  return { channel: m[1], postUrl: `https://t.me/${m[1]}/${m[2]}` };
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
  return { generatedAt: new Date(nowMs).toISOString(), since, totalChecks: total, channels, withdrawn };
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
