import { buildEvidenceBundle, type EvidenceBundle } from "../bundle/canonical.js";
import type { BundleStore } from "../bundle/store.js";
import { resolveTokenEvidence } from "../checker/resolver.js";
import { evaluateAllClaims } from "../checker/verdict.js";
import { extractClaimsDeterministic } from "../claims/extractor.js";
import { expandXPostLink, findXPostLink, XPostUnavailableError } from "../claims/xpost.js";
import { CoinGeckoClient } from "../coingecko/client.js";
import type { CoinGeckoMode } from "../coingecko/types.js";
import { captureError } from "../observability.js";
import { fetchRetry } from "../net/fetchRetry.js";

export interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    chat: { id: number; type: string };
    from?: { id: number; username?: string };
    text?: string;
    reply_to_message?: {
      message_id: number;
      text?: string;
    };
  };
}

export interface GroupBotState {
  enabled: boolean;
  perCheckBudgetUsd: number;
  seenMessageKeys: Set<string>;
  replyTimestampsByChat: Map<number, number[]>;
}

function randomReceiptId(): string {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  return `rcpt_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const TELEGRAM_HELP_TEXT = [
  "Receipts checks crypto claims against live CoinGecko data.",
  "",
  "Send me a post about a Solana token, for example:",
  "$BONK has over $10M liquidity and is listed on Binance",
  "",
  "Or send the link of a public X post and I read the post for you.",
  "",
  "I reply with what each claim says, what the data shows now, and a link to the full receipt.",
  "In a group, reply to a post with /check.",
].join("\n");

export const TELEGRAM_NOT_CHECKABLE_TEXT =
  "I could not find a token and a checkable claim in that message. Name the token ($TICKER or its address) and a number or fact, for example: $WIF has over $50M liquidity.";

export function createGroupBotState(defaultBudgetUsd = 0.05): GroupBotState {
  return {
    enabled: true,
    perCheckBudgetUsd: defaultBudgetUsd,
    seenMessageKeys: new Set<string>(),
    replyTimestampsByChat: new Map<number, number[]>(),
  };
}

export function formatCompactTelegramReply(params: {
  symbol: string;
  address: string;
  verdicts: ReturnType<typeof evaluateAllClaims>;
  shareUrl: string;
}): string {
  const lines = [
    `Receipts check for $${params.symbol} (${params.address.slice(0, 6)}...${params.address.slice(-4)}):`,
  ];
  for (const v of params.verdicts.slice(0, 5)) {
    lines.push(`- ${v.verdict}: ${v.claimedDisplay} -> ${v.observedDisplay}`);
  }
  lines.push(`Receipt: ${params.shareUrl}`);
  lines.push("Data by CoinGecko API");
  return lines.join("\n");
}

export async function handleTelegramWebhook(params: {
  update: TelegramUpdate;
  botToken: string;
  adminIds?: number[];
  mode: CoinGeckoMode;
  apiKey?: string;
  store: BundleStore;
  state: GroupBotState;
  origin: string;
  fetchFn?: typeof fetch;
  nowMs?: number;
  rateLimitPerMin?: number;
  /** Receipt ids are random so a public link never carries the chat or user id. */
  makeId?: () => string;
  /** Seals the receipt on Solana, like receipts made on the website. */
  sealFn?: (bundle: EvidenceBundle) => Promise<EvidenceBundle>;
}): Promise<{ status: string; bundleId?: string; message?: string }> {
  const msg = params.update.message;
  if (!msg || !msg.text) {
    return { status: "ignored_no_text" };
  }

  const text = msg.text.trim();
  const chatId = msg.chat.id;
  const dedupeKey = `${chatId}:${msg.message_id}`;
  if (params.state.seenMessageKeys.has(dedupeKey)) {
    return { status: "ignored_duplicate" };
  }
  params.state.seenMessageKeys.add(dedupeKey);

  const fetchFn = params.fetchFn || fetch;
  /**
   * Calls the Bot API and reads its answer. Telegram reports refusals in the JSON body
   * (`ok: false`, `description`), so a reply that never arrived is visible in Sentry instead
   * of vanishing. A group upgraded to a supergroup gets a new chat id; the call is retried there.
   */
  const callTelegram = async (method: "sendPhoto" | "sendMessage", payload: Record<string, unknown>) => {
    const send = async (body: Record<string, unknown>) => {
      const res = await fetchRetry(fetchFn, `https://api.telegram.org/bot${params.botToken}/${method}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }, { timeoutMs: 15_000, connectOnly: true });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; description?: string; error_code?: number; parameters?: { migrate_to_chat_id?: number } }
        | null;
      return { ok: res.ok && data?.ok !== false, data, status: res.status };
    };
    let result = await send(payload);
    const migrateTo = result.data?.parameters?.migrate_to_chat_id;
    if (!result.ok && migrateTo) {
      // The reply_to id belongs to the old chat, so the retry is a plain message in the new one.
      const { reply_to_message_id: _dropped, ...rest } = payload;
      result = await send({ ...rest, chat_id: migrateTo });
    }
    if (!result.ok) {
      const reason = result.data?.description ?? `HTTP ${result.status}`;
      captureError(
        `Telegram ${method} failed (${result.data?.error_code ?? result.status}): ${reason}`,
        `telegram/bot.ts:${method}`,
        method === "sendPhoto" ? "warning" : "error"
      );
    }
    return result.ok;
  };

  const sendReply = async (replyText: string, cardImageUrl?: string): Promise<boolean> => {
    if (!params.botToken) return false;
    if (cardImageUrl) {
      const sentPhoto = await callTelegram("sendPhoto", {
        chat_id: chatId,
        photo: cardImageUrl,
        caption: replyText,
        reply_to_message_id: msg.message_id,
      });
      if (sentPhoto) return true;
    }
    return callTelegram("sendMessage", {
      chat_id: chatId,
      text: replyText,
      reply_to_message_id: msg.message_id,
      disable_web_page_preview: true,
    });
  };

  let targetText = text;
  let explicitCheck = false;
  const isPrivateChat = msg.chat.type === "private";

  // Admin & /check commands
  if (text.startsWith("/")) {
    const [rawCmd, ...restParts] = text.split(/\s+/);
    const cmd = rawCmd.split("@")[0].toLowerCase();
    const arg = restParts.join(" ").trim();

    if (cmd === "/start" || cmd === "/help") {
      await sendReply(TELEGRAM_HELP_TEXT);
      return { status: "help_sent" };
    }

    if (cmd === "/check") {
      explicitCheck = true;
      targetText = arg || (msg.reply_to_message?.text || "").trim();
      if (!targetText) {
        await sendReply("Reply to a post with /check or paste claims after /check.");
        return { status: "ignored_not_checkable" };
      }
    } else {
      // Group settings change only for listed admins; with no admin list nobody can change them.
      const senderId = msg.from?.id;
      const admins = params.adminIds || [];
      if (!senderId || !admins.includes(senderId)) {
        return { status: "ignored_non_admin_command" };
      }
      if (cmd === "/on") {
        params.state.enabled = true;
        await sendReply("Receipts group monitoring enabled.");
        return { status: "admin_on" };
      }
      if (cmd === "/off") {
        params.state.enabled = false;
        await sendReply("Receipts group monitoring paused.");
        return { status: "admin_off" };
      }
      if (cmd === "/budget") {
        const next = Number(arg);
        if (Number.isFinite(next) && next > 0 && next <= 3.0) {
          params.state.perCheckBudgetUsd = next;
          await sendReply(`Per-check x402 budget set to $${next.toFixed(3)}.`);
          return { status: "admin_budget_updated" };
        }
        await sendReply(`Current per-check x402 budget: $${params.state.perCheckBudgetUsd.toFixed(3)}.`);
        return { status: "admin_budget_read" };
      }
      return { status: "ignored_unknown_command" };
    }
  }

  if (!explicitCheck && !params.state.enabled) {
    return { status: "ignored_disabled" };
  }

  let inputPost = targetText;
  if (findXPostLink(targetText)) {
    try {
      const expanded = await expandXPostLink(targetText, fetchFn);
      targetText = expanded.checkText;
      inputPost = expanded.inputPost;
    } catch (err) {
      if (!(err instanceof XPostUnavailableError)) throw err;
      // In a group a dead link is not worth a reply; one-to-one or on /check, say why.
      if (isPrivateChat || explicitCheck) await sendReply(err.message);
      return { status: "ignored_x_post_unavailable", message: err.message };
    }
  }

  const extracted = extractClaimsDeterministic(targetText);
  if ((!extracted.tokenQuery.address && !extracted.tokenQuery.ticker) || extracted.claims.length === 0) {
    // In a group, posts without checkable claims are ignored quietly; one-to-one, say why.
    if (isPrivateChat || explicitCheck) await sendReply(TELEGRAM_NOT_CHECKABLE_TEXT);
    return { status: "ignored_not_checkable" };
  }

  // Per-chat rate limit
  const nowMs = params.nowMs ?? Date.now();
  const maxPerMin = params.rateLimitPerMin ?? 5;
  const history = (params.state.replyTimestampsByChat.get(chatId) || []).filter(
    (t) => nowMs - t < 60_000
  );
  if (history.length >= maxPerMin) {
    return { status: "rate_limited" };
  }
  history.push(nowMs);
  params.state.replyTimestampsByChat.set(chatId, history);

  const cgClient = new CoinGeckoClient({
    mode: params.mode,
    apiKey: params.apiKey,
    fetchFn,
  });

  const snapshot = await resolveTokenEvidence(cgClient, extracted.tokenQuery, {
    includeTrending: extracted.claims.some((c) => c.type === "trending"),
  });
  const verdicts = evaluateAllClaims(extracted.claims, snapshot, nowMs);
  const id = params.makeId ? params.makeId() : randomReceiptId();
  const built = await buildEvidenceBundle({
    id,
    inputPost,
    snapshot,
    verdicts,
  });
  const bundle = params.sealFn ? await params.sealFn(built) : built;
  await params.store.put(bundle);

  const replyText = formatCompactTelegramReply({
    symbol: snapshot.symbol,
    address: snapshot.address,
    verdicts,
    shareUrl: `${params.origin}/r/${bundle.id}`,
  });
  const delivered = await sendReply(replyText, `${params.origin}/r/${bundle.id}/card.png`);

  return { status: delivered ? "replied" : "reply_failed", bundleId: bundle.id, message: replyText };
}
