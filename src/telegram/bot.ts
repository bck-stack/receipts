import { buildEvidenceBundle } from "../bundle/canonical.js";
import type { BundleStore } from "../bundle/store.js";
import { resolveTokenEvidence } from "../checker/resolver.js";
import { evaluateAllClaims } from "../checker/verdict.js";
import { extractClaimsDeterministic } from "../claims/extractor.js";
import { CoinGeckoClient } from "../coingecko/client.js";
import type { CoinGeckoMode } from "../coingecko/types.js";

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
  const sendReply = async (replyText: string, cardImageUrl?: string) => {
    if (!params.botToken) return;
    if (cardImageUrl) {
      const photoRes = await fetchFn(`https://api.telegram.org/bot${params.botToken}/sendPhoto`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          photo: cardImageUrl,
          caption: replyText,
          reply_to_message_id: msg.message_id,
        }),
      });
      if (photoRes.ok) return;
    }
    await fetchFn(`https://api.telegram.org/bot${params.botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: replyText,
        reply_to_message_id: msg.message_id,
        disable_web_page_preview: true,
      }),
    });
  };

  let targetText = text;
  let explicitCheck = false;

  // Admin & /check commands
  if (text.startsWith("/")) {
    const [rawCmd, ...restParts] = text.split(/\s+/);
    const cmd = rawCmd.split("@")[0].toLowerCase();
    const arg = restParts.join(" ").trim();

    if (cmd === "/check") {
      explicitCheck = true;
      targetText = arg || (msg.reply_to_message?.text || "").trim();
      if (!targetText) {
        await sendReply("Reply to a post with /check or paste claims after /check.");
        return { status: "ignored_not_checkable" };
      }
    } else {
      const senderId = msg.from?.id;
      const admins = params.adminIds || [];
      if (admins.length > 0 && (!senderId || !admins.includes(senderId))) {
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

  const extracted = extractClaimsDeterministic(targetText);
  if ((!extracted.tokenQuery.address && !extracted.tokenQuery.ticker) || extracted.claims.length === 0) {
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
  const id = `rcpt_tg_${chatId}_${msg.message_id}`.replace(/[^A-Za-z0-9_-]/g, "");
  const bundle = await buildEvidenceBundle({
    id,
    inputPost: targetText,
    snapshot,
    verdicts,
  });
  await params.store.put(bundle);

  const replyText = formatCompactTelegramReply({
    symbol: snapshot.symbol,
    address: snapshot.address,
    verdicts,
    shareUrl: `${params.origin}/r/${bundle.id}`,
  });
  await sendReply(replyText, `${params.origin}/r/${bundle.id}/card.png`);

  return { status: "replied", bundleId: bundle.id, message: replyText };
}
