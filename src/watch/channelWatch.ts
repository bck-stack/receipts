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
  nowMs?: number;
  fetchFn?: typeof fetch;
  makeId: () => string;
  sealFn?: (bundle: EvidenceBundle) => Promise<EvidenceBundle>;
}

export interface WatchOutcome {
  channel: string;
  post?: string;
  status: "checked" | "no_new_post" | "not_checkable" | "daily_cap" | "run_cap" | "error";
  receipt?: string;
  posted?: boolean;
  error?: string;
}

export function parseChannelList(raw: string | undefined): string[] {
  return (raw || "")
    .split(",")
    .map((c) => c.trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\/(s\/)?/, ""))
    .filter((c) => /^[A-Za-z0-9_]{4,64}$/.test(c));
}

/** The text that is checked: the post, plus the token its links name when the text does not. */
export function checkTextFor(post: ChannelPost): string {
  return post.mint && !post.text.includes(post.mint) ? `${post.text}\nCA: ${post.mint}` : post.text;
}

async function postVerdict(opts: WatchOptions, caption: string, photoUrl: string): Promise<boolean> {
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

  for (const channel of opts.channels) {
    if (today >= maxPerDay) {
      outcomes.push({ channel, status: "daily_cap" });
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
      // Every post up to the newest is now seen; only the newest checkable one is checked.
      await opts.kv.put(lastKey, String(fresh[fresh.length - 1].number));
      const candidate = [...fresh].reverse().find((p) => isCheckable(extractClaimsDeterministic(checkTextFor(p))));
      if (!candidate) {
        outcomes.push({ channel, post: fresh[fresh.length - 1].url, status: "not_checkable" });
        continue;
      }
      const extracted = extractClaimsDeterministic(checkTextFor(candidate));
      const { bundle, snapshot, verdicts } = await runExtractedCheck({
        extracted,
        inputPost: `${candidate.url}\n\n${candidate.text}`,
        mode: opts.mode,
        apiKey: opts.apiKey,
        fetchFn: opts.fetchFn,
        nowMs,
        makeId: opts.makeId,
        sealFn: opts.sealFn,
        store: opts.store,
      });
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
