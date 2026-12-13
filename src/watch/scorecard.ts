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
  /** CoinGecko network id used for the audit (e.g. "solana", "bsc", "eth", "unknown"). */
  network?: string;
}

export interface CallerNetworkSlice {
  audits: number;
  entryHeld: number;
  entrySettled: number;
  peakHeld: number;
  peakSettled: number;
  medianClaimedMultiple: number | null;
  medianHoldMultiple: number | null;
  holdersDown: number;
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
  /** Networks observed across this caller's audits (Solana first when present). */
  networks?: string[];
  /** Stats for Solana-token audits only, used by the /channels network filter. */
  solana?: CallerNetworkSlice;
  receipts: CallAuditRef[];
}

/** Every call audit added up: the numbers behind "what a brag is worth". */
export interface CallSummary {
  audits: number;
  callers: number;
  solanaAudits?: number;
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
  firstBragAt?: string | null;
  lastBragAt?: string | null;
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

const WATCH_SOURCE = /^https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)\s/;

/** The post a watch receipt was made from: its input starts with the post's t.me URL. */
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

/**
 * Everything the report needs from one call audit, a few hundred bytes. A full receipt carries
 * its raw CoinGecko answers (about 50 KB), so the report reads these instead of every receipt.
 */
export interface CallRef {
  id: string;
  createdAt: string;
  caller: string;
  callUrl: string;
  symbol: string;
  /** CoinGecko network id for the audited token's pool (e.g. "solana", "bsc", "eth", "base", "unknown"). */
  network?: string;
  entry: Verdict;
  peak: Verdict;
  entryClaimUsd: number | null;
  entryLowUsd: number | null;
  claimedMultiple: number | null;
  peakMultiple: number | null;
  holdMultiple: number | null;
  callPostedAt: string | null;
  /** When the call tracker posted the brag (epoch seconds). */
  bragAt?: number | null;
  /** Normalized text of the caller's post, up to 300 characters, for spotting the same post. */
  callText: string;
}

const SOLANA_MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const NOTE_NETWORK_RE = /^(?:entry on\s+)?([a-z0-9_-]+)\s+pool\b/i;
const SOURCE_NETWORK_RE = /\/onchain\/networks\/([a-z0-9_-]+)\//i;

export function normalizeNetworkId(raw: string | null | undefined): string {
  const s = (raw || "").trim().toLowerCase();
  if (!s) return "unknown";
  if (s === "sol" || s === "solana") return "solana";
  if (s === "ethereum" || s === "eth") return "eth";
  if (s === "bnb" || s === "bsc") return "bsc";
  return s;
}

/** Extracts the token's network from a receipt bundle (resolutionNote, CoinGecko source URLs, or mint format). */
export function networkOfBundle(b: Pick<EvidenceBundle, "token" | "sources">): string {
  const note = b.token?.resolutionNote || "";
  const mNote = note.match(NOTE_NETWORK_RE);
  if (mNote) return normalizeNetworkId(mNote[1]);
  for (const s of b.sources || []) {
    const mUrl = (s?.url || "").match(SOURCE_NETWORK_RE);
    if (mUrl) return normalizeNetworkId(mUrl[1]);
  }
  const addr = (b.token?.address || "").trim();
  if (SOLANA_MINT_RE.test(addr)) return "solana";
  return "unknown";
}

/** Network for a compact CallRef, falling back to link/domain cues in callText for legacy records. */
export function networkOfCallRef(r: Pick<CallRef, "network" | "callText">): string {
  if (r.network) return normalizeNetworkId(r.network);
  const t = (r.callText || "").toLowerCase();
  if (/dexscreener\.com\/solana|pump\.fun|solscan\.io|birdeye\.so\/token\/[^?\s]+\?chain=solana|\bjup\.ag\b/.test(t)) return "solana";
  if (/dexscreener\.com\/bsc|bscscan\.com|four\.meme/.test(t)) return "bsc";
  if (/dexscreener\.com\/ethereum|etherscan\.io/.test(t)) return "eth";
  if (/dexscreener\.com\/base|basescan\.org/.test(t)) return "base";
  return "unknown";
}

const NETWORK_LABELS: Record<string, string> = {
  solana: "Solana",
  bsc: "BSC",
  eth: "ETH",
  base: "Base",
  arbitrum: "Arbitrum",
  polygon_pos: "Polygon",
  ton: "TON",
  sui: "Sui",
  tron: "Tron",
  avax: "Avalanche",
  unknown: "Unknown",
};

export function formatNetworkLabel(network: string | null | undefined): string {
  const id = normalizeNetworkId(network);
  return NETWORK_LABELS[id] ?? id.toUpperCase();
}

function normalizeCallText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function callRefOf(b: EvidenceBundle): CallRef | null {
  if (!isCallAudit(b)) return null;
  const src = watchSourceOf(b);
  const entry = b.verdicts.find((v) => v.claim?.type === "call_entry_mcap");
  const peak = b.verdicts.find((v) => v.claim?.type === "call_peak_mcap");
  if (!src || !entry || !peak) return null;
  const m = peak.metrics ?? entry.metrics ?? {};
  const call = originalCallOf(b);
  const num = (x: unknown) => (typeof x === "number" ? x : null);
  return {
    id: b.id,
    createdAt: b.createdAt,
    caller: src.channel,
    callUrl: src.postUrl,
    symbol: b.token.symbol,
    network: networkOfBundle(b),
    entry: entry.verdict,
    peak: peak.verdict,
    entryClaimUsd: num(entry.claim.value),
    entryLowUsd: num(m.entryLowUsd),
    claimedMultiple: num(m.claimedMultiple),
    peakMultiple: num(m.peakMultiple),
    holdMultiple: num(m.holdMultiple),
    callPostedAt: call?.postedAt ?? null,
    bragAt: num(m.achievedAt),
    callText: call ? normalizeCallText(call.text).slice(0, 300) : "",
  };
}

function liveRefs(refs: CallRef[], withdrawnIds: Set<string>): CallRef[] {
  const seen = new Set<string>();
  return refs.filter((r) => !withdrawnIds.has(r.id) && !seen.has(r.id) && (seen.add(r.id), true));
}

export function buildCallerBoard(refs: CallRef[], withdrawnIds: Set<string>): CallerCard[] {
  const by = new Map<string, CallerCard>();
  for (const r of liveRefs(refs, withdrawnIds)) {
    const net = networkOfCallRef(r);
    const ref: CallAuditRef = {
      id: r.id,
      createdAt: r.createdAt,
      symbol: r.symbol,
      callUrl: r.callUrl,
      claimedMultiple: r.claimedMultiple,
      entry: r.entry,
      peak: r.peak,
      holdMultiple: r.holdMultiple,
      network: net,
    };
    const key = r.caller.toLowerCase();
    let card = by.get(key);
    if (!card) {
      card = { caller: r.caller, audits: 0, entryHeld: 0, entrySettled: 0, peakHeld: 0, peakSettled: 0, medianClaimedMultiple: null, medianHoldMultiple: null, holdersDown: 0, networks: [], receipts: [] };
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
    const netCounts = new Map<string, number>();
    const solRows: CallAuditRef[] = [];
    for (const r of c.receipts) {
      const net = normalizeNetworkId(r.network);
      netCounts.set(net, (netCounts.get(net) ?? 0) + 1);
      if (net === "solana") solRows.push(r);
    }
    c.networks = [...netCounts.entries()]
      .sort((a, b) => (a[0] === "solana" ? -1 : b[0] === "solana" ? 1 : b[1] - a[1] || a[0].localeCompare(b[0])))
      .map(([k]) => k);
    if (solRows.length > 0) {
      c.solana = {
        audits: solRows.length,
        entryHeld: solRows.filter((r) => r.entry === "TRUE").length,
        entrySettled: solRows.filter((r) => r.entry !== "UNVERIFIABLE").length,
        peakHeld: solRows.filter((r) => r.peak === "TRUE").length,
        peakSettled: solRows.filter((r) => r.peak !== "UNVERIFIABLE").length,
        medianClaimedMultiple: median(solRows.flatMap((r) => (r.claimedMultiple !== null ? [r.claimedMultiple] : []))),
        medianHoldMultiple: median(solRows.flatMap((r) => (r.holdMultiple !== null ? [r.holdMultiple] : []))),
        holdersDown: solRows.filter((r) => r.holdMultiple !== null && r.holdMultiple < 1).length,
      };
    }
    return c;
  });
  cards.sort((a, b) => b.audits - a.audits || a.caller.localeCompare(b.caller));
  return cards;
}

export function buildCallSummary(refs: CallRef[], withdrawnIds: Set<string>): CallSummary {
  const sum: CallSummary = {
    audits: 0, callers: 0, solanaAudits: 0, entrySettled: 0, entryHeld: 0, entryClaimedTooLow: 0, entryUnverifiable: 0,
    peakSettled: 0, peakHeld: 0, medianClaimedMultiple: null, medianMeasuredPeakMultiple: null,
    medianHoldMultiple: null, holdKnown: 0, holdersDown: 0, firstCallAt: null, lastCallAt: null,
    firstBragAt: null, lastBragAt: null,
  };
  const callers = new Set<string>();
  const claimed: number[] = [];
  const measured: number[] = [];
  const hold: number[] = [];
  for (const r of liveRefs(refs, withdrawnIds)) {
    sum.audits += 1;
    if (networkOfCallRef(r) === "solana") sum.solanaAudits = (sum.solanaAudits ?? 0) + 1;
    callers.add(r.caller.toLowerCase());
    if (r.entry === "UNVERIFIABLE") sum.entryUnverifiable += 1;
    else {
      sum.entrySettled += 1;
      if (r.entry === "TRUE") sum.entryHeld += 1;
      if (r.entryLowUsd !== null && r.entryClaimUsd !== null && r.entryClaimUsd < r.entryLowUsd * 0.75) sum.entryClaimedTooLow += 1;
    }
    if (r.peak !== "UNVERIFIABLE") {
      sum.peakSettled += 1;
      if (r.peak === "TRUE") sum.peakHeld += 1;
    }
    if (r.claimedMultiple !== null) claimed.push(r.claimedMultiple);
    if (r.peakMultiple !== null) measured.push(r.peakMultiple);
    if (r.holdMultiple !== null) {
      hold.push(r.holdMultiple);
      sum.holdKnown += 1;
      if (r.holdMultiple < 1) sum.holdersDown += 1;
    }
    if (typeof r.bragAt === "number") {
      const iso = new Date(r.bragAt * 1000).toISOString();
      if (!sum.firstBragAt || iso < sum.firstBragAt) sum.firstBragAt = iso;
      if (!sum.lastBragAt || iso > sum.lastBragAt) sum.lastBragAt = iso;
    }
    if (r.callPostedAt) {
      if (!sum.firstCallAt || r.callPostedAt < sum.firstCallAt) sum.firstCallAt = r.callPostedAt;
      if (!sum.lastCallAt || r.callPostedAt > sum.lastCallAt) sum.lastCallAt = r.callPostedAt;
    }
  }
  sum.callers = callers.size;
  sum.medianClaimedMultiple = median(claimed);
  sum.medianMeasuredPeakMultiple = median(measured);
  sum.medianHoldMultiple = median(hold);
  return sum;
}

const COPY_WINDOW_MS = 120_000;

/**
 * Different callers posting the same text within two minutes. A copy of a public post is not
 * proof of one owner, so the page shows the posts side by side and lets the reader judge.
 */
export function findCopyGroups(refs: CallRef[], withdrawnIds: Set<string>): CopyGroup[] {
  const byText = new Map<string, Array<CallRef & { ms: number }>>();
  for (const r of liveRefs(refs, withdrawnIds)) {
    if (!r.callPostedAt || r.callText.length < 12) continue;
    const ms = Date.parse(r.callPostedAt);
    if (!Number.isFinite(ms)) continue;
    const list = byText.get(r.callText) ?? [];
    list.push({ ...r, ms });
    byText.set(r.callText, list);
  }
  const groups: CopyGroup[] = [];
  for (const list of byText.values()) {
    list.sort((a, b) => a.ms - b.ms);
    let cluster: typeof list = [];
    const flush = () => {
      const callers = [...new Set(cluster.map((x) => x.caller.toLowerCase()))];
      if (callers.length >= 2) {
        const snippet = cluster[0].callText;
        groups.push({
          postedAt: cluster[0].callPostedAt as string,
          callers: [...new Set(cluster.map((x) => x.caller))],
          receipts: cluster.map((x) => ({ id: x.id, caller: x.caller, callUrl: x.callUrl, postedAt: x.callPostedAt as string })),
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

/**
 * `callRefs` are the compact call-audit records; without them they are made from `bundles`.
 * Call-audit bundles in `bundles` are only used for the withdrawn list.
 */
export function buildScorecard(
  bundles: EvidenceBundle[],
  withdrawnIds: Set<string>,
  nowMs = Date.now(),
  callRefs: CallRef[] = bundles.flatMap((b) => callRefOf(b) ?? []),
): Scorecard {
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
  const callers = buildCallerBoard(callRefs, withdrawnIds);
  const totalAudits = callers.reduce((s, c) => s + c.audits, 0);
  return {
    generatedAt: new Date(nowMs).toISOString(),
    since,
    totalChecks: total,
    channels,
    withdrawn,
    callers,
    totalAudits,
    callSummary: buildCallSummary(callRefs, withdrawnIds),
    copyGroups: findCopyGroups(callRefs, withdrawnIds),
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

/** KV key holding the compact record of every call audit (see CallRef). */
export const CALL_REFS_KEY = "calls:refs";

export async function readCallRefs(kv: KvLike): Promise<CallRef[]> {
  const raw = await kv.get(CALL_REFS_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CallRef[]) : [];
  } catch {
    return [];
  }
}

/** Adds records, one per receipt id (a new record replaces an older one); newest first. */
export async function appendCallRefs(kv: KvLike, refs: CallRef[]): Promise<void> {
  if (refs.length === 0) return;
  const current = await readCallRefs(kv);
  const ids = new Set(refs.map((r) => r.id));
  const merged = [...refs, ...current.filter((r) => !ids.has(r.id))];
  await kv.put(CALL_REFS_KEY, JSON.stringify(merged));
}
