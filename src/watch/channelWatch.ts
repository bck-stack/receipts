/**
 * Channel watch: Receipts reads public Telegram channels on its own every 15 minutes, checks the
 * newest post of each channel that names a Solana token and makes a checkable claim, seals the
 * receipt like any other, and posts the verdict to its own public group. Nobody has to ask.
 *
 * Limits: at most one post per channel per run, a per-run and a per-UTC-day cap, and a post is
 * never checked twice (the last post number per channel is kept in KV).
 */
import type { EvidenceBundle } from "../bundle/canonical.js";
import type { BundleStore } from "../bundle/store.js";
import { isCheckable, runExtractedCheck } from "../checker/runCheck.js";
import { extractClaimsDeterministic } from "../claims/extractor.js";
import type { CoinGeckoMode } from "../coingecko/types.js";
import { fetchRetry } from "../net/fetchRetry.js";
import { captureError } from "../observability.js";
import { formatCompactTelegramReply } from "../telegram/bot.js";
import { fetchChannelPosts, type ChannelPost } from "./channelPage.js";
import { appendWatchIndex } from "./scorecard.js";

export interface WatchKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export interface WatchOptions {
  channels: string[];
  kv: WatchKv;
  store: BundleStore;
  mode: CoinGeckoMode;
  apiKey?: string;
  botToken?: string;
  chatId?: string;
  origin: string;
  maxPerRun?: number;
  maxPerDay?: number;
  /** Spread the day's checks over the day (default true). */
  paceOverDay?: boolean;
  nowMs?: number;
  fetchFn?: typeof fetch;
  makeId: () => string;
  sealFn?: (bundle: EvidenceBundle) => Promise<EvidenceBundle>;
}

export interface WatchOutcome {
  channel: string;
  post?: string;
  status: "checked" | "no_new_post" | "not_checkable" | "recent_token" | "unverifiable" | "daily_cap" | "paced" | "run_cap" | "error";
  receipt?: string;
  posted?: boolean;
  error?: string;
}

/** Checkable posts tried per channel per run before giving up until the next run. */
const MAX_TRIES = 3;
/** A token is checked again by the watch only after this long. */
const TOKEN_REPEAT_SECONDS = 24 * 3600;

function tokenKey(q: { address?: string | null; ticker?: string | null }): string {
  return (q.address || `ticker:${q.ticker || ""}`).toLowerCase();
}

export function parseChannelList(raw: string | undefined): string[] {
  return (raw || "")
    .split(",")
    .map((c) => c.trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\/(s\/)?/, ""))
    .filter((c) => /^[A-Za-z0-9_]{4,64}$/.test(c));
}

/** A bar of link labels such as "DexT | Screener | Buy | Trending": navigation, not a claim. */
const LINK_BAR = /^[A-Za-z][A-Za-z .]{0,20}(\s*\|\s*[A-Za-z][A-Za-z .]{0,20})+$/;
/**
 * Buy-alert lines describe one buyer, not the token: "Position +14%" is that buyer's position,
 * "Buyer / TX" and "New Holder" name the trade. Read as claims they would be judged as the
 * token's 24h change and so on, which they are not.
 */
const BUY_ALERT_LINE = /^(position|buyer|new holder)\b/i;

export function cleanPostText(text: string): string {
  return text
    .split("\n")
    .filter((line) => {
      const t = line.trim();
      const words = t.replace(/^[^A-Za-z0-9$]+/u, "");
      return !(LINK_BAR.test(t) || BUY_ALERT_LINE.test(words));
    })
    .join("\n")
    .trim();
}

/** The text that is checked: the cleaned post, plus the token its links name when the text does not. */
export function checkTextFor(post: ChannelPost): string {
  const text = cleanPostText(post.text);
  return post.mint && !text.includes(post.mint) ? `${text}\nCA: ${post.mint}` : text;
}

export async function postVerdict(opts: Pick<WatchOptions, "botToken" | "chatId" | "fetchFn">, caption: string, photoUrl: string): Promise<boolean> {
  if (!opts.botToken || !opts.chatId) return false;
  const fetchFn = opts.fetchFn ?? fetch;
  const call = async (method: string, body: Record<string, unknown>) => {
    const res = await fetchRetry(fetchFn, `https://api.telegram.org/bot${opts.botToken}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }, { timeoutMs: 15_000, connectOnly: true });
    const data = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (!res.ok || data?.ok === false) {
      captureError(`Telegram ${method} failed: ${data?.description ?? res.status}`, "watch/channelWatch.ts:post", "warning");
      return false;
    }
    return true;
  };
  if (await call("sendPhoto", { chat_id: opts.chatId, photo: photoUrl, caption })) return true;
  return call("sendMessage", { chat_id: opts.chatId, text: caption, disable_web_page_preview: true });
}

export async function runChannelWatch(opts: WatchOptions): Promise<WatchOutcome[]> {
  const nowMs = opts.nowMs ?? Date.now();
  const day = new Date(nowMs).toISOString().slice(0, 10);
  const dayKey = `watch:count:${day}`;
  const maxPerRun = opts.maxPerRun ?? 2;
  const maxPerDay = opts.maxPerDay ?? 12;
  let today = Number((await opts.kv.get(dayKey)) || 0);
  let thisRun = 0;
  const outcomes: WatchOutcome[] = [];
  // The day's checks are spread over the day: by hour h (UTC) at most floor(h * max / 24) + 1
  // may have run, so the watch keeps checking through the day instead of spending the whole
  // allowance in the first hours after midnight and then staying silent.
  const at = new Date(nowMs);
  const hour = at.getUTCHours() + at.getUTCMinutes() / 60;
  const pacedLimit = opts.paceOverDay === false ? maxPerDay : Math.min(maxPerDay, Math.floor((hour * maxPerDay) / 24) + 1);

  for (const channel of opts.channels) {
    if (today >= maxPerDay) {
      outcomes.push({ channel, status: "daily_cap" });
      continue;
    }
    if (today >= pacedLimit) {
      outcomes.push({ channel, status: "paced" });
      continue;
    }
    if (thisRun >= maxPerRun) {
      outcomes.push({ channel, status: "run_cap" });
      continue;
    }
    try {
      const lastKey = `watch:last:${channel.toLowerCase()}`;
      const last = Number((await opts.kv.get(lastKey)) || 0);
      const posts = await fetchChannelPosts(channel, opts.fetchFn);
      const fresh = posts.filter((p) => p.number > last);
      if (fresh.length === 0) {
        outcomes.push({ channel, status: "no_new_post" });
        continue;
      }
      // Every post up to the newest is now seen. The newest checkable posts are tried in turn
      // (at most MAX_TRIES) and the first with a claim CoinGecko can settle becomes a receipt; a
      // check where every claim is unverifiable is neither sealed nor posted.
      await opts.kv.put(lastKey, String(fresh[fresh.length - 1].number));
      // A token checked in the last 24 hours is skipped: buy-alert channels repeat the same few
      // tokens all day, and the group should see different tokens, not the same one every run.
      const candidates: ChannelPost[] = [];
      const tokensInRun = new Set<string>();
      let skippedRecent = 0;
      for (const p of [...fresh].reverse()) {
        const ex = extractClaimsDeterministic(checkTextFor(p));
        if (!isCheckable(ex)) continue;
        const token = tokenKey(ex.tokenQuery);
        if (tokensInRun.has(token) || (await opts.kv.get(`watch:token:${token}`))) {
          skippedRecent += 1;
          continue;
        }
        tokensInRun.add(token);
        candidates.push(p);
        if (candidates.length >= MAX_TRIES) break;
      }
      if (candidates.length === 0) {
        outcomes.push({ channel, post: fresh[fresh.length - 1].url, status: skippedRecent > 0 ? "recent_token" : "not_checkable" });
        continue;
      }
      let checked: { candidate: ChannelPost; result: NonNullable<Awaited<ReturnType<typeof runExtractedCheck>>> } | null = null;
      for (const candidate of candidates) {
        const result = await runExtractedCheck({
          extracted: extractClaimsDeterministic(checkTextFor(candidate)),
          inputPost: `${candidate.url}\n\n${candidate.text}`,
          mode: opts.mode,
          apiKey: opts.apiKey,
          fetchFn: opts.fetchFn,
          nowMs,
          makeId: opts.makeId,
          sealFn: opts.sealFn,
          store: opts.store,
          keepIf: (verdicts) => verdicts.some((v) => v.verdict !== "UNVERIFIABLE"),
        });
        if (result) {
          checked = { candidate, result };
          break;
        }
      }
      if (!checked) {
        outcomes.push({ channel, post: candidates[0].url, status: "unverifiable" });
        continue;
      }
      const { candidate } = checked;
      const { bundle, snapshot, verdicts } = checked.result;
      await opts.kv.put(`watch:token:${tokenKey(extractClaimsDeterministic(checkTextFor(candidate)).tokenQuery)}`, bundle.id, {
        expirationTtl: TOKEN_REPEAT_SECONDS,
      });
      await appendWatchIndex(opts.kv, bundle.id);
      today += 1;
      thisRun += 1;
      await opts.kv.put(dayKey, String(today), { expirationTtl: 3 * 86_400 });
      const caption = [
        `Checked on its own: a post in t.me/${candidate.channel}`,
        candidate.url,
        "",
        formatCompactTelegramReply({
          symbol: snapshot.symbol,
          address: snapshot.address,
          verdicts,
          shareUrl: `${opts.origin}/r/${bundle.id}`,
        }),
      ].join("\n");
      const posted = await postVerdict(opts, caption, `${opts.origin}/r/${bundle.id}/card.png`);
      outcomes.push({ channel, post: candidate.url, status: "checked", receipt: bundle.id, posted });
    } catch (caught) {
      captureError(caught, "watch/channelWatch.ts:channel", "warning");
      outcomes.push({ channel, status: "error", error: caught instanceof Error ? caught.message : String(caught) });
    }
  }
  return outcomes;
}
