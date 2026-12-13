/**
 * Call audit: checks a call achievement ("@caller made a x17 call: $9.3K ➡️ $160K") against the
 * token's price history on CoinGecko.
 *
 * - Entry: the market cap in the 1-minute candle that contains the caller's post (the 5-minute
 *   candle when CoinGecko has no minute at the call). The claim holds if it falls inside that
 *   candle's low-high range, widened by ENTRY_TOLERANCE (bots may read market cap a little differently).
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
const FINE_STEP = 300;
const MINUTE_STEP = 60;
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

/**
 * A time inside a 5-minute series, read next to the brag: "16:30 UTC" on the brag's own UTC day,
 * "2026-12-08 16:30 UTC" otherwise. Five-minute candles cover calls up to 80 hours old, and on
 * 10 Dec a call made on 8 Dec 16:31 was shown as "16:30 UTC" in a post about a peak at 11:45 that day.
 */
function fineTime(sec: number, achievedAt: number): string {
  const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
  return day(sec) === day(achievedAt) ? hhmm(sec) : `${day(sec)} ${hhmm(sec)}`;
}

/** "2.23", and two significant digits below 0.1 so a token that fell to almost nothing reads "0.0033", not "0.00". */
export function formatMultiple(m: number): string {
  return m >= 0.1 || m === 0 ? m.toFixed(2) : m.toPrecision(2);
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
/** Pools with less liquidity than this are not used: a thin pool's price can be far from the token's. */
/**
 * A pool stands for the token's price only if it actually traded between the call and the brag:
 * on 9 Dec a thin pool whose candles all had zero volume showed a peak a third below the token's
 * real one. Its candles' USD volume over the window must reach this much.
 */
export const MIN_WINDOW_VOLUME_USD = 500;
const MIN_WINDOW_VOLUME_TEXT = "US$500";

/** The token's own pools, deepest first, with enough liquidity to stand for its price. */
export function pickPools(search: SearchPools, address: string): Array<{ network: string; pool: string; reserve: number }> {
  const want = address.toLowerCase();
  const out: Array<{ network: string; pool: string; reserve: number }> = [];
  for (const p of search.data ?? []) {
    const baseId = p.relationships?.base_token?.data?.id ?? "";
    if (!baseId.toLowerCase().endsWith(`_${want}`)) continue;
    const network = baseId.slice(0, baseId.length - address.length - 1);
    const reserve = Number(p.attributes.reserve_in_usd || 0);
    out.push({ network, pool: p.attributes.address, reserve });
  }
  return out.sort((a, b) => b.reserve - a.reserve);
}

/** The deepest liquid pool of the token, or null. */
export function pickPool(search: SearchPools, address: string): { network: string; pool: string } | null {
  const best = pickPools(search, address)[0];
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
  /** false for the history walk: its receipts stay out of the recent list. */
  listed?: boolean;
}): Promise<CallAuditResult | AuditFailure> {
  const { achievement, achievementPost, call, client } = params;
  const address = tokenAddressFor(achievement, call);
  if (!address) return "no_address";
  const callAt = Math.floor(Date.parse(call.postedAt ?? "") / 1000);
  const achievedAt = Math.floor(Date.parse(achievementPost.postedAt ?? "") / 1000);
  if (!Number.isFinite(callAt) || !Number.isFinite(achievedAt) || achievedAt <= callAt) return "no_history";

  type Measured = {
    network: string;
    pool: string;
    token: FetchedEvidence<TokenResp>;
    a: TokenResp["data"]["attributes"];
    basis: "market cap" | "FDV";
    /** A claim failed on the market cap and held on the FDV. */
    fdvUsed: boolean;
    verdicts: ClaimVerdict[];
    sources: FetchedEvidence<unknown>[];
    entryLow: number | null;
    entryHigh: number | null;
    peakUsd: number;
    peakAt: string;
    nowUsd: number;
    holdMultiple: number | null;
    windowVolume: number;
  };
  const measure = async (network: string, pool: string): Promise<Measured | AuditFailure> => {
  const token = await client.request<TokenResp>(`/onchain/networks/${network}/tokens/${address}`);
    const a = token.value.data.attributes;
    const price = Number(a.price_usd || 0);
    const mcap = Number(a.market_cap_usd || 0);
    const fdv = Number(a.fdv_usd || 0);
    const basis: "market cap" | "FDV" = mcap > 0 ? "market cap" : "FDV";
    const nowRef = mcap > 0 ? mcap : fdv;
    if (!(price > 0) || !(nowRef > 0)) return "no_price";
    const supply = nowRef / price;

    const span = achievedAt - callAt;
    const res = span <= MINUTE_SPAN_SECONDS ? RESOLUTIONS[0] : span <= HOUR_SPAN_SECONDS ? RESOLUTIONS[1] : RESOLUTIONS[2];
    const step = res.step;
    const ohlcvPath = `/onchain/networks/${network}/pools/${pool}/ohlcv/${res.timeframe}?aggregate=${res.aggregate}&limit=1000&before_timestamp=${achievedAt + step}&token=${address}`;
    const ohlcv: FetchedEvidence<OhlcvResp> = await client.request<OhlcvResp>(ohlcvPath);
    const candles = [...(ohlcv.value.data?.attributes?.ohlcv_list ?? [])].sort((x, y) => x[0] - y[0]);
    const coarseAt = candles.find((c) => c[0] <= callAt && callAt < c[0] + step) ?? candles.find((c) => c[0] >= callAt && c[0] < callAt + step);
    const after = candles.filter((c) => c[0] + step > callAt && c[0] <= achievedAt);
    if (after.length === 0) return "no_history";
    const windowVolume = after.reduce((sum, c) => sum + (Number(c[5]) || 0), 0);

    // The entry is always read in 5-minute candles at the call itself: an hour or day candle of an
    // old call spans the whole day's swing and would pass almost any claimed entry. Pools leave
    // out windows with no trades, so without a candle at the call the last trade before it counts.
    let entryFetch: FetchedEvidence<OhlcvResp> | null = null;
    let fine: Candle[] = candles;
    if (step !== FINE_STEP) {
      entryFetch = await client.request<OhlcvResp>(
        `/onchain/networks/${network}/pools/${pool}/ohlcv/minute?aggregate=5&limit=12&before_timestamp=${callAt + FINE_STEP}&token=${address}`,
      );
      fine = [...(entryFetch.value.data?.attributes?.ohlcv_list ?? [])].sort((x, y) => x[0] - y[0]);
    }
    const fineAt = fine.find((c) => c[0] <= callAt && callAt < c[0] + FINE_STEP);
    const finePrev = fineAt ? undefined : [...fine].reverse().find((c) => c[0] + FINE_STEP <= callAt && callAt - c[0] <= 3600);
    const at = fineAt ?? finePrev ?? (step === FINE_STEP ? fine.find((c) => c[0] >= callAt && c[0] < callAt + FINE_STEP) : coarseAt);
    const atWord = fineAt || (step === FINE_STEP && at) ? "5-minute candle of the call" : finePrev ? "last trade before the call" : `${RESOLUTIONS.find((r) => r.step === step)!.word} of the call`;
    const atStep = fineAt || finePrev || step === FINE_STEP ? FINE_STEP : step;

    // Inside the 5-minute candle of the call, the minute of the call itself is read: a launch
    // candle can span several times its low (10 Dec: BITPE's 17:50 candle ran $81.2K–$389.9K, the
    // minute of the call $179K–$286K), and a range that wide passes almost any claimed entry. A
    // minute without trades counts as the last trade before the call in the same candle; with no
    // trade before the call in it, the 5-minute candle stays.
    let minuteFetch: FetchedEvidence<OhlcvResp> | null = null;
    let minuteAt: Candle | undefined;
    let minutePrev: Candle | undefined;
    if (fineAt) {
      minuteFetch = await client.request<OhlcvResp>(
        `/onchain/networks/${network}/pools/${pool}/ohlcv/minute?aggregate=1&limit=${FINE_STEP / MINUTE_STEP}&before_timestamp=${callAt + MINUTE_STEP}&token=${address}`,
      );
      const minutes = [...(minuteFetch.value.data?.attributes?.ohlcv_list ?? [])].sort((x, y) => x[0] - y[0]);
      minuteAt = minutes.find((c) => c[0] <= callAt && callAt < c[0] + MINUTE_STEP);
      minutePrev = minuteAt ? undefined : [...minutes].reverse().find((c) => c[0] >= fineAt[0] && c[0] + MINUTE_STEP <= callAt);
    }
    const entryCandle = minuteAt ?? minutePrev ?? at;
    const entryWord = minuteAt ? "1-minute candle of the call" : minutePrev ? "last trade before the call" : atWord;

    // An hour or day candle that holds the call or the brag also holds time outside the claim
    // (before the call, after the brag). Those edges are read in 5-minute candles instead.
    const edgeFetches: Array<FetchedEvidence<OhlcvResp>> = [];
    let peakSeries: Array<{ c: Candle; fine: boolean }> = after.map((c) => ({ c, fine: step === FINE_STEP }));
    if (step !== FINE_STEP) {
      const inner = after.filter((c) => c[0] >= callAt && c[0] + step <= achievedAt);
      const headEnd = inner.length ? inner[0][0] : achievedAt;
      const tailStart = inner.length ? inner[inner.length - 1][0] + step : achievedAt;
      const edges: Candle[] = [];
      for (const [from, to] of [[callAt, headEnd], [tailStart, achievedAt]] as const) {
        if (to <= from) continue;
        const f = await client.request<OhlcvResp>(
          `/onchain/networks/${network}/pools/${pool}/ohlcv/minute?aggregate=5&limit=${Math.min(1000, Math.ceil((to - from) / FINE_STEP) + 1)}&before_timestamp=${to}&token=${address}`,
        );
        edgeFetches.push(f);
        edges.push(...(f.value.data?.attributes?.ohlcv_list ?? []).filter((c) => c[0] + FINE_STEP > from && c[0] < to));
      }
      peakSeries = [...inner.map((c) => ({ c, fine: false })), ...edges.map((c) => ({ c, fine: true }))];
      if (peakSeries.length === 0) return "no_history";
    }
    const peakPick = peakSeries.reduce((m, x) => (x.c[2] > m.c[2] ? x : m));
    const peakCandle = peakPick.c;
    const when = (sec: number) => (peakPick.fine ? (step === FINE_STEP ? fineTime(sec, achievedAt) : `${utc(sec).slice(0, 10)} ${hhmm(sec)}`) : step >= 86400 ? utc(sec).slice(0, 10) : `${utc(sec).slice(0, 10)} ${hhmm(sec)}`);
    // Trackers rarely say which figure they read. 12 Dec (NOTUS): "$212K ➡️ $681K" matched the FDV
    // ($156.5K at the call, $502.6K peak) while the market cap was 1.355 times lower, so both
    // claims read as false. A claim the post does not label is judged on the market cap and, where
    // that fails and the FDV is higher, on the FDV as well; the receipt says which one it used.
    const judge = (basis: "market cap" | "FDV", supply: number) => {
      const nowUsd = supply * price;
      const peakUsd = peakCandle[2] * supply;
      const peakOk = peakUsd >= achievement.peakUsd * (1 - PEAK_TOLERANCE);
      const ohlcvMeta = { sourceUrl: ohlcv.url, fetchedAt: ohlcv.fetchedAt, evidenceSha256: ohlcv.sha256 };
      // Written like the other times in the caption: "05:15 UTC" on the brag's day, the date as well otherwise.
      const firstTrade = step >= 86400 ? `on ${utc(candles[0][0]).slice(0, 10)}` : step === FINE_STEP ? fineTime(candles[0][0], achievedAt) : `${utc(candles[0][0]).slice(0, 10)} ${hhmm(candles[0][0])}`;

      // No candle at the call: the token had no pool on CoinGecko yet (often still on a launchpad's
      // bonding curve), so the entry cannot be checked; the peak after the call still can.
      const lastTradeOnly = Boolean(minutePrev) || (!minuteAt && Boolean(finePrev) && at === finePrev);
      const entry = at && entryCandle
        ? lastTradeOnly
          ? { low: entryCandle[4] * supply, high: entryCandle[4] * supply, open: entryCandle[4] * supply }
          : { low: entryCandle[3] * supply, high: entryCandle[2] * supply, open: entryCandle[1] * supply }
        : null;
      const entryWhen = (sec: number) => (atStep >= 86400 ? utc(sec).slice(0, 10) : step >= 86400 || step === 3600 ? `${utc(sec).slice(0, 10)} ${hhmm(sec)}` : fineTime(sec, achievedAt));
      const entrySource = minuteFetch && (minuteAt || minutePrev) ? minuteFetch : entryFetch;
      const entryMeta = entrySource ? { sourceUrl: entrySource.url, fetchedAt: entrySource.fetchedAt, evidenceSha256: entrySource.sha256 } : null;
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
              holdMultiple: Number(formatMultiple(holdMultiple as number)),
            }
          : {}),
      };
      const holdText = holdMultiple !== null ? ` Holding from the call to now gives x${formatMultiple(holdMultiple)} (${usd(nowUsd)}).` : ` Now ${usd(nowUsd)}.`;
      // 12 Dec (rcpt_6b1b9a7467): when the token rises after the brag is posted, now exceeds the
      // call-to-brag peak; spell out the window so "peak $277.6K; now $466.4K" does not contradict itself.
      const roseAfterBrag = nowUsd > peakUsd;
      // The brag's own minute, whatever the series step: on an hour or day series when() would give
      // only the hour or the date, and times without a date are read on the brag's UTC day.
      const bragWhen = hhmm(achievedAt);
      const peakLead = roseAfterBrag ? `Between the call and the brag (${bragWhen})` : "After the call";
      const roseNote = roseAfterBrag ? " It rose after the brag was posted." : "";
      const verdicts: ClaimVerdict[] = [
        {
          claim: { type: "call_entry_mcap", rawText: `Called at ${usd(achievement.entryUsd)}`, value: achievement.entryUsd, unit: "usd", comparator: "eq" },
          verdict: entry ? (entryOk ? "TRUE" : "FALSE") : "UNVERIFIABLE",
          claimedDisplay: usd(achievement.entryUsd),
          observedDisplay: entry
            ? `${entry.low === entry.high ? usd(entry.low) : `${usd(entry.low)}–${usd(entry.high)}`} (${basis}, ${entryWord}, ${entryWhen(entryCandle![0])})`
            : `no pool traded yet at the call (first trades ${firstTrade})`,
          observedValue: entry ? Math.round(entry.open) : null,
          reason: entry
            ? entryOk
              ? `When ${achievement.caller} posted the call (${utc(callAt)}), the ${basis} was ${usd(entry.low)}–${usd(entry.high)}; ${
                  achievement.entryUsd >= entry.low && achievement.entryUsd <= entry.high
                    ? "the claimed entry fits"
                    : `the claimed entry is within ${Math.round(ENTRY_TOLERANCE * 100)}% of that range`
                }.`
              : `When ${achievement.caller} posted the call (${utc(callAt)}), the ${basis} was ${usd(entry.low)}–${usd(entry.high)}, not ${usd(achievement.entryUsd)}.`
            : `The call was posted ${utc(callAt)}, before the first pool CoinGecko tracks for this token traded (first trades ${firstTrade}), so the entry cannot be checked.`,
          ...(entry && entryMeta && (entrySource === minuteFetch || at !== coarseAt) ? entryMeta : ohlcvMeta),
          metrics,
        },
        {
          claim: { type: "call_peak_mcap", rawText: `Reached ${usd(achievement.peakUsd)} (x${achievement.multiple})`, value: achievement.peakUsd, unit: "usd", comparator: "gte" },
          verdict: peakOk ? "TRUE" : "FALSE",
          claimedDisplay: usd(achievement.peakUsd),
          observedDisplay: `peak ${usd(peakUsd)} (${when(peakCandle[0])})${roseAfterBrag ? ` before the brag at ${bragWhen}` : ""}; now ${usd(nowUsd)}${holdMultiple !== null ? ` (x${formatMultiple(holdMultiple)} from the call)` : ""}`,
          observedValue: Math.round(peakUsd),
          reason:
            (peakOk
              ? // 11 Dec (OFFROUTER): a $1.58M peak against a claimed $1.6M read "so $1.60M was reached".
                peakUsd >= achievement.peakUsd
                ? `${peakLead} the ${basis} peaked at ${usd(peakUsd)} (${utc(peakCandle[0])}), so ${usd(achievement.peakUsd)} was reached.`
                : `${peakLead} the ${basis} peaked at ${usd(peakUsd)} (${utc(peakCandle[0])}), within ${Math.round(PEAK_TOLERANCE * 100)}% of the claimed ${usd(achievement.peakUsd)}.`
              : `${peakLead} the ${basis} peaked at ${usd(peakUsd)} (${utc(peakCandle[0])}), short of ${usd(achievement.peakUsd)}.`) +
            holdText +
            roseNote,
          ...ohlcvMeta,
          metrics,
        },
      ];
      return { verdicts, entry, peakUsd, nowUsd, holdMultiple };
    };
    const primary = judge(basis, supply);
    const fdvSupply = basis === "market cap" && fdv > mcap * 1.01 ? fdv / price : null;
    const alt = fdvSupply !== null && primary.verdicts.some((v) => v.verdict === "FALSE") ? judge("FDV", fdvSupply) : null;
    let fdvUsed = false;
    const verdicts = primary.verdicts.map((v, i) => {
      const w = alt?.verdicts[i];
      if (v.verdict !== "FALSE" || !w || w.verdict !== "TRUE") return v;
      fdvUsed = true;
      const onMcap =
        i === 0 && primary.entry
          ? `On market cap it was ${usd(primary.entry.low)}–${usd(primary.entry.high)}`
          : `On market cap the peak was ${usd(primary.peakUsd)}`;
      return { ...w, reason: `${w.reason} ${onMcap}: the brag uses the FDV.` };
    });
    const { entry, peakUsd, nowUsd, holdMultiple } = primary;
    return {
      network,
      pool,
      token,
      a,
      basis,
      fdvUsed,
      verdicts,
      sources: [token, ohlcv, ...(entryFetch ? [entryFetch] : []), ...(minuteFetch ? [minuteFetch] : []), ...edgeFetches] as FetchedEvidence<unknown>[],
      entryLow: entry ? entry.low : null,
      entryHigh: entry ? entry.high : null,
      peakUsd,
      peakAt: utc(peakCandle[0]),
      nowUsd,
      holdMultiple,
      windowVolume,
    };
  };

  const search = await client.request<SearchPools>(`/onchain/search/pools?query=${encodeURIComponent(address)}`);
  const pools = pickPools(search.value, address);
  if (pools.length === 0) return "no_pool";
  // Pools are tried deepest first (up to four); a pool counts only if it traded in the window.
  // Each claim is judged on its own: it holds if it holds on any pool that has data for it, it is
  // false only if every pool with data says so, and it can't be checked if no pool has data.
  const results: Measured[] = [];
  let firstFailure: AuditFailure | null = null;
  let checkedPools = 0;
  for (const cand of pools.slice(0, 4)) {
    if (results.length && !results[0].verdicts.some((v) => v.verdict === "FALSE")) break;
    const r = await measure(cand.network, cand.pool);
    checkedPools += 1;
    if (typeof r === "string") {
      firstFailure = firstFailure ?? r;
      continue;
    }
    if (r.windowVolume < MIN_WINDOW_VOLUME_USD) {
      firstFailure = firstFailure ?? "no_history";
      continue;
    }
    results.push(r);
  }
  if (results.length === 0) return firstFailure ?? "no_history";
  const byClaim = (i: number) =>
    results.find((r) => r.verdicts[i].verdict === "TRUE") ?? results.find((r) => r.verdicts[i].verdict === "FALSE") ?? results[0];
  const entryFrom = byClaim(0);
  const peakFrom = byClaim(1);
  const m = entryFrom;
  const { network, pool, a, basis, nowUsd, holdMultiple } = m;
  const verdicts: ClaimVerdict[] = [entryFrom.verdicts[0], peakFrom.verdicts[1]];
  const peakUsd = peakFrom.peakUsd;
  const usedPools = entryFrom === peakFrom ? [entryFrom] : [entryFrom, peakFrom];

  const inputPost = [
    `${call.url} `,
    "",
    `Call audit of ${achievementPost.url}:`,
    achievementPost.text,
    "",
    `Original call, ${call.postedAt}:`,
    call.text,
  ].join("\n");
  const sources = [search, ...usedPools.flatMap((u) => u.sources)];
  const built = await buildSealedCore({
    id: params.makeId(),
    createdAt: new Date(params.nowMs).toISOString(),
    inputPost,
    token: {
      address,
      symbol: a.symbol || achievement.tokenName,
      name: a.name || achievement.tokenName,
      coingeckoCoinId: null,
      resolutionNote: `${
        entryFrom === peakFrom
          ? `${network} pool ${pool}`
          : `entry on ${entryFrom.network} pool ${entryFrom.pool}, peak on ${peakFrom.network} pool ${peakFrom.pool}`
      } (${checkedPools} pool${checkedPools === 1 ? "" : "s"} checked, deepest first; a pool counts only with at least ${MIN_WINDOW_VOLUME_TEXT} traded between the call and the brag, and a claim is false only if it fails on every pool that counts); ${basis} history = price history x today's ${basis} / price${
        entryFrom.fdvUsed || peakFrom.fdvUsed ? "; a claim that fails on the market cap is also judged on the FDV (same history x today's FDV / market cap)" : ""
      }`,
    },
    verdicts,
    sources,
  });
  const bundle = params.sealFn ? await params.sealFn(built) : built;
  await params.store.put(bundle, { listed: params.listed });
  return {
    bundle,
    verdicts,
    network,
    basis,
    entryLowUsd: m.entryLow,
    entryHighUsd: m.entryHigh,
    peakUsd,
    peakAt: peakFrom.peakAt,
    nowUsd,
    holdMultiple,
  };
}
