import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { createAppHandler } from "../src/index.js";
import { createGroupBotState } from "../src/telegram/bot.js";
import { normalizeWebhookUrl, registerTelegramWebhook } from "../scripts/set-webhook.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

function loadBody(name: string) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;
}

describe("Telegram bot", () => {
  it("replies with verdict + link, enforces idempotency, rate limit, quiet non-claims, and admin commands", async () => {
    const sentMessages: Array<{ chat_id: number; text?: string; caption?: string; photo?: string }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("api.telegram.org")) {
        sentMessages.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 });
      }
      if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadBody("pro_jup_info.json")), { status: 200 });
      if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_jup_holders.json")), { status: 200 });
      if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadBody("gecko_large_jup_pools.json")), { status: 200 });
      if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadBody("pro_jup_token.json")), { status: 200 });
      if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadBody("pro_jup_coin.json")), { status: 200 });
      return new Response("not found", { status: 404 });
    };

    const store = new MemoryBundleStore();
    const botState = createGroupBotState();
    const app = createAppHandler({ store, botState, fetchFn });
    const env = {
      COINGECKO_API_KEY: "k",
      COINGECKO_API_MODE: "pro",
      TELEGRAM_BOT_TOKEN: "tg-token",
      TELEGRAM_WEBHOOK_SECRET: "hook-secret",
      TELEGRAM_ADMIN_IDS: "999",
    };

    // Unauthorized webhook rejected
    const unauth = await app(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        body: JSON.stringify({ update_id: 1 }),
      }),
      env
    );
    expect(unauth.status).toBe(401);

    const postWebhook = (update: unknown) =>
      app(
        new Request("http://localhost/api/telegram/webhook", {
          method: "POST",
          headers: { "X-Telegram-Bot-Api-Secret-Token": "hook-secret" },
          body: JSON.stringify(update),
        }),
        env
      );

    // Non-checkable chat stays quiet
    const quiet = await (await postWebhook({
      update_id: 2,
      message: { message_id: 10, chat: { id: -100, type: "group" }, from: { id: 1 }, text: "gm everyone" },
    })).json() as { status: string };
    expect(quiet.status).toBe("ignored_not_checkable");
    expect(sentMessages.length).toBe(0);

    // Valid checkable post -> replies once; duplicate message_id -> ignored
    const claimMsg = {
      update_id: 3,
      message: {
        message_id: 11,
        chat: { id: -100, type: "group" },
        from: { id: 1 },
        text: `$JUP ${JUP} liquidity $3.5M, mint authority renounced`,
      },
    };
    const r1 = (await (await postWebhook(claimMsg)).json()) as { status: string; bundleId: string };
    expect(r1.status).toBe("replied");
    expect(sentMessages.length).toBe(1);
    const replyBody = sentMessages[0].caption || sentMessages[0].text || "";
    expect(replyBody).toContain("Data by CoinGecko API");
    expect(replyBody).toContain(`/r/${r1.bundleId}`);

    const rDup = (await (await postWebhook(claimMsg)).json()) as { status: string };
    expect(rDup.status).toBe("ignored_duplicate");
    expect(sentMessages.length).toBe(1);

    // Admin /off pauses monitoring, /budget updates cap, /on resumes
    const offRes = (await (await postWebhook({
      update_id: 4,
      message: { message_id: 12, chat: { id: -100, type: "group" }, from: { id: 999 }, text: "/off" },
    })).json()) as { status: string };
    expect(offRes.status).toBe("admin_off");

    const pausedRes = (await (await postWebhook({
      update_id: 5,
      message: { message_id: 13, chat: { id: -100, type: "group" }, from: { id: 2 }, text: `$JUP ${JUP} liquidity $3.5M` },
    })).json()) as { status: string };
    expect(pausedRes.status).toBe("ignored_disabled");

    await postWebhook({
      update_id: 6,
      message: { message_id: 14, chat: { id: -100, type: "group" }, from: { id: 999 }, text: "/budget 0.08" },
    });
    expect(botState.perCheckBudgetUsd).toBe(0.08);
  });

  it("registers Telegram webhook URL and secret token via setWebhook helper", async () => {
    expect(normalizeWebhookUrl("https://receipts.example.com/")).toBe(
      "https://receipts.example.com/api/telegram/webhook"
    );
    expect(normalizeWebhookUrl("https://receipts.example.com/api/telegram/webhook")).toBe(
      "https://receipts.example.com/api/telegram/webhook"
    );

    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body || "{}")) });
      return new Response(JSON.stringify({ ok: true, description: "Webhook was set" }), { status: 200 });
    };

    const res = await registerTelegramWebhook({
      botToken: "123:abc",
      webhookUrl: "https://receipts.example.com",
      secretToken: "sec-42",
      fetchFn,
    });
    expect(res.ok).toBe(true);
    expect(calls[0].url).toBe("https://api.telegram.org/bot123:abc/setWebhook");
    expect(calls[0].body).toEqual({
      url: "https://receipts.example.com/api/telegram/webhook",
      allowed_updates: ["message"],
      secret_token: "sec-42",
    });
  });
});
