/**
 * Call audit: checks a call achievement ("@caller made a x17 call: $9.3K ➡️ $160K") against the
 * token's price history on CoinGecko.
 *
 * - Entry: the market cap in the 5-minute candle (or hour, for long spans) that contains the
 *   caller's post. The claim holds if it falls inside that candle's low-high range, widened by
 *   ENTRY_TOLERANCE (a candle is coarse and bots may read market cap a little differently).
 * - Peak: the highest market cap between the call and the achievement post. The claim holds if
 *   that peak reached the claimed value within PEAK_TOLERANCE.
 * - Now: today's market cap against the entry, so a reader sees what holding from the call
 *   gives today. It is reported, not judged: "x17 at the peak" can be true and the holder down.
 *
 * Market cap over time = price over time x (current market cap / current price): the circulating
 * supply is taken as today's. When CoinGecko has no market cap, FDV is used and the receipt says so.
 */
import { buildSealedCore, type EvidenceBundle } from "../bundle/canonical.js";
import type { BundleStore } from "../bundle/store.js";
import type { ClaimVerdict } from "../checker/verdict.js";
import type { CoinGeckoClient } from "../coingecko/client.js";
import type { FetchedEvidence } from "../coingecko/types.js";
import type { ChannelPost } from "../watch/channelPage.js";
import { isTokenAddress, type CallAchievement } from "./achievement.js";

export const ENTRY_TOLERANCE = 0.25;
export const PEAK_TOLERANCE = 0.15;
/** Up to this span the history is read in 5-minute candles (1000 candles = 83 h), then hours (41 days), then days. */
const MINUTE_SPAN_SECONDS = 80 * 3600;
const HOUR_SPAN_SECONDS = 40 * 86400;
const RESOLUTIONS = [
  { timeframe: "minute", aggregate: 5, step: 300, word: "5-minute candle" },
  { timeframe: "hour", aggregate: 1, step: 3600, word: "hour candle" },
  { timeframe: "day", aggregate: 1, step: 86400, word: "day candle" },
] as const;

type Candle = [number, number, number, number, number, number]; // ts, open, high, low, close, volume

interface SearchPools {
  data: Array<{
    id: string;
    attributes: { address: string; name: string; reserve_in_usd?: string | null };
    relationships?: { base_token?: { data?: { id?: string } } };
  }>;
}
interface TokenResp {
  data: { attributes: { symbol?: string; name?: string; price_usd?: string | null; fdv_usd?: string | null; market_cap_usd?: string | null } };
}
interface OhlcvResp {
  data: { attributes: { ohlcv_list: Candle[] } };
}

export type AuditFailure = "no_address" | "no_pool" | "no_price" | "no_history";

export interface CallAuditResult {
  bundle: EvidenceBundle;
  verdicts: ClaimVerdict[];
  network: string;
  basis: "market cap" | "FDV";
  entryLowUsd: number | null;
  entryHighUsd: number | null;
  peakUsd: number;
  peakAt: string;
  nowUsd: number;
  /** Today's market cap divided by the market cap at the call (candle open); null when the call predates trading. */
  holdMultiple: number | null;
}

function usd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  return `$${n.toFixed(0)}`;
}

function utc(sec: number): string {
  return new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
}

function hhmm(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(11, 16) + " UTC";
}

/** The token named by the achievement's links, the call post's links, or the call post's text. */
export function tokenAddressFor(achievement: CallAchievement, call: ChannelPost): string | null {
  if (achievement.address) return achievement.address;
  if (call.mint) return call.mint;
  for (const word of call.text.split(/[\s,;:()"'`]+/)) {
    if (isTokenAddress(word)) return word;
  }
  return null;
}

/** The deepest pool whose base token is the address; its network is read from the token id. */
export function pickPool(search: SearchPools, address: string): { network: string; pool: string } | null {
  const want = address.toLowerCase();
  let best: { network: string; pool: string; reserve: number } | null = null;
  for (const p of search.data ?? []) {
    const baseId = p.relationships?.base_token?.data?.id ?? "";
    if (!baseId.toLowerCase().endsWith(`_${want}`)) continue;
    const network = baseId.slice(0, baseId.length - address.length - 1);
    const reserve = Number(p.attributes.reserve_in_usd || 0);
    if (!best || reserve > best.reserve) best = { network, pool: p.attributes.address, reserve };
  }
  return best ? { network: best.network, pool: best.pool } : null;
}

export async function auditCall(params: {
  achievement: CallAchievement;
  achievementPost: ChannelPost;
  call: ChannelPost;
  client: CoinGeckoClient;
  nowMs: number;
  makeId: () => string;
  sealFn?: (bundle: EvidenceBundle) => Promise<EvidenceBundle>;
  store: BundleStore;
}): Promise<CallAuditResult | AuditFailure> {
  const { achievement, achievementPost, call, client } = params;
  const address = tokenAddressFor(achievement, call);
  if (!address) return "no_address";
  const callAt = Math.floor(Date.parse(call.postedAt ?? "") / 1000);
  const achievedAt = Math.floor(Date.parse(achievementPost.postedAt ?? "") / 1000);
  if (!Number.isFinite(callAt) || !Number.isFinite(achievedAt) || achievedAt <= callAt) return "no_history";

  const search = await client.request<SearchPools>(`/onchain/search/pools?query=${encodeURIComponent(address)}`);
  const picked = pickPool(search.value, address);
  if (!picked) return "no_pool";
  const { network, pool } = picked;
  const token = await client.request<TokenResp>(`/onchain/networks/${network}/tokens/${address}`);
  const a = token.value.data.attributes;
  const price = Number(a.price_usd || 0);
  const mcap = Number(a.market_cap_usd || 0);
  const fdv = Number(a.fdv_usd || 0);
  const basis: "market cap" | "FDV" = mcap > 0 ? "market cap" : "FDV";
  const nowUsd = mcap > 0 ? mcap : fdv;
  if (!(price > 0) || !(nowUsd > 0)) return "no_price";
  const supply = nowUsd / price;

  const span = achievedAt - callAt;
  const res = span <= MINUTE_SPAN_SECONDS ? RESOLUTIONS[0] : span <= HOUR_SPAN_SECONDS ? RESOLUTIONS[1] : RESOLUTIONS[2];
  const step = res.step;
  const ohlcvPath = `/onchain/networks/${network}/pools/${pool}/ohlcv/${res.timeframe}?aggregate=${res.aggregate}&limit=1000&before_timestamp=${achievedAt + step}&token=${address}`;
  const ohlcv: FetchedEvidence<OhlcvResp> = await client.request<OhlcvResp>(ohlcvPath);
  const candles = [...(ohlcv.value.data?.attributes?.ohlcv_list ?? [])].sort((x, y) => x[0] - y[0]);
  const at = candles.find((c) => c[0] <= callAt && callAt < c[0] + step) ?? candles.find((c) => c[0] >= callAt && c[0] < callAt + step);
  const after = candles.filter((c) => c[0] + step > callAt && c[0] <= achievedAt);
  if (after.length === 0) return "no_history";

  const when = (sec: number) => (step >= 86400 ? utc(sec).slice(0, 10) : hhmm(sec));
  const peakCandle = after.reduce((m, c) => (c[2] > m[2] ? c : m));
  const peakUsd = peakCandle[2] * supply;
  const peakOk = peakUsd >= achievement.peakUsd * (1 - PEAK_TOLERANCE);
  const ohlcvMeta = { sourceUrl: ohlcv.url, fetchedAt: ohlcv.fetchedAt, evidenceSha256: ohlcv.sha256 };
  const candleWord = res.word;
  const firstTrade = step >= 86400 ? `on ${utc(candles[0][0]).slice(0, 10)}` : utc(candles[0][0]);

  // No candle at the call: the token had no pool on CoinGecko yet (often still on a launchpad's
  // bonding curve), so the entry cannot be checked; the peak after the call still can.
  const entry = at
    ? { low: at[3] * supply, high: at[2] * supply, open: at[1] * supply }
    : null;
  const holdMultiple = entry ? nowUsd / entry.open : null;
  const entryOk = entry
    ? achievement.entryUsd >= entry.low * (1 - ENTRY_TOLERANCE) && achievement.entryUsd <= entry.high * (1 + ENTRY_TOLERANCE)
    : null;
  const metrics: Record<string, number> = {
    peakUsd: Math.round(peakUsd),
    nowUsd: Math.round(nowUsd),
    claimedMultiple: achievement.multiple,
    callAt,
    achievedAt,
    ...(entry
      ? {
          entryLowUsd: Math.round(entry.low),
          entryHighUsd: Math.round(entry.high),
          entryOpenUsd: Math.round(entry.open),
          peakMultiple: Number((peakUsd / entry.open).toFixed(2)),
          holdMultiple: Number((holdMultiple as number).toFixed(2)),
        }
      : {}),
  };
  const holdText = holdMultiple !== null ? ` Holding from the call to now gives x${holdMultiple.toFixed(2)} (${usd(nowUsd)}).` : ` Now ${usd(nowUsd)}.`;
  const verdicts: ClaimVerdict[] = [
    {
      claim: { type: "call_entry_mcap", rawText: `Called at ${usd(achievement.entryUsd)}`, value: achievement.entryUsd, unit: "usd", comparator: "eq" },
      verdict: entry ? (entryOk ? "TRUE" : "FALSE") : "UNVERIFIABLE",
      claimedDisplay: usd(achievement.entryUsd),
      observedDisplay: entry
        ? `${usd(entry.low)}–${usd(entry.high)} (${basis}, ${candleWord} of the call, ${when(at![0])})`
        : `no pool traded yet at the call (first trades ${firstTrade})`,
      observedValue: entry ? Math.round(entry.open) : null,
      reason: entry
        ? entryOk
          ? `When ${achievement.caller} posted the call (${utc(callAt)}), the ${basis} was ${usd(entry.low)}–${usd(entry.high)}; the claimed entry fits.`
          : `When ${achievement.caller} posted the call (${utc(callAt)}), the ${basis} was ${usd(entry.low)}–${usd(entry.high)}, not ${usd(achievement.entryUsd)}.`
        : `The call was posted ${utc(callAt)}, before the first pool CoinGecko tracks for this token traded (first trades ${firstTrade}), so the entry cannot be checked.`,
      ...ohlcvMeta,
      metrics,
    },
    {
      claim: { type: "call_peak_mcap", rawText: `Reached ${usd(achievement.peakUsd)} (x${achievement.multiple})`, value: achievement.peakUsd, unit: "usd", comparator: "gte" },
      verdict: peakOk ? "TRUE" : "FALSE",
      claimedDisplay: usd(achievement.peakUsd),
      observedDisplay: `peak ${usd(peakUsd)} (${when(peakCandle[0])}); now ${usd(nowUsd)}${holdMultiple !== null ? ` (x${holdMultiple.toFixed(2)} from the call)` : ""}`,
      observedValue: Math.round(peakUsd),
      reason:
        (peakOk
          ? `After the call the ${basis} peaked at ${usd(peakUsd)} (${utc(peakCandle[0])}), so ${usd(achievement.peakUsd)} was reached.`
          : `After the call the ${basis} peaked at ${usd(peakUsd)} (${utc(peakCandle[0])}), short of ${usd(achievement.peakUsd)}.`) + holdText,
      ...ohlcvMeta,
      metrics,
    },
  ];

  const inputPost = [
    `${call.url} `,
    "",
    `Call audit of ${achievementPost.url}:`,
    achievementPost.text,
    "",
    `Original call, ${call.postedAt}:`,
    call.text,
  ].join("\n");
  const sources = [search, token, ohlcv];
  const built = await buildSealedCore({
    id: params.makeId(),
    createdAt: new Date(params.nowMs).toISOString(),
    inputPost,
    token: {
      address,
      symbol: a.symbol || achievement.tokenName,
      name: a.name || achievement.tokenName,
      coingeckoCoinId: null,
      resolutionNote: `${network} pool ${pool} (deepest pool for this token); ${basis} history = price history x today's ${basis} / price`,
    },
    verdicts,
    sources,
  });
  const bundle = params.sealFn ? await params.sealFn(built) : built;
  await params.store.put(bundle);
  return {
    bundle,
    verdicts,
    network,
    basis,
    entryLowUsd: entry?.low ?? null,
    entryHighUsd: entry?.high ?? null,
    peakUsd,
    peakAt: utc(peakCandle[0]),
    nowUsd,
    holdMultiple,
  };
}
