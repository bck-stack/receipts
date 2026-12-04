import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { createGroupBotState, handleTelegramWebhook } from "../src/telegram/bot.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const loadBody = (name: string) => JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;

type TelegramAnswer = { status?: number; body: Record<string, unknown> };

/** Real CoinGecko fixtures; Telegram answers come from the queue, in call order. */
function harness(answers: TelegramAnswer[]) {
  const calls: Array<{ method: string; body: Record<string, unknown> }> = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("api.telegram.org")) {
      calls.push({ method: url.slice(url.lastIndexOf("/") + 1), body: JSON.parse(String(init?.body)) });
      const next = answers.shift() ?? { body: { ok: true, result: { message_id: 9 } } };
      return new Response(JSON.stringify(next.body), { status: next.status ?? 200 });
    }
    if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadBody("pro_jup_info.json")));
    if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_jup_holders.json")));
    if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadBody("gecko_large_jup_pools.json")));
    if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadBody("pro_jup_token.json")));
    if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadBody("pro_jup_coin.json")));
    return new Response("not found", { status: 404 });
  };
  const run = () =>
    handleTelegramWebhook({
      update: {
        update_id: 1,
        message: {
          message_id: 42,
          chat: { id: -1001, type: "supergroup" },
          text: "/check",
          reply_to_message: { message_id: 41, text: `$JUP ${JUP} market cap over $100M` },
        },
      },
      botToken: "tg-token",
      adminIds: [],
      mode: "pro",
      apiKey: "k",
      store: new MemoryBundleStore(),
      state: createGroupBotState(),
      origin: "https://receipts.example.com",
      fetchFn,
    });
  return { calls, run };
}

describe("Telegram reply delivery", () => {
  it("falls back to a text message when Telegram refuses the card photo", async () => {
    const { calls, run } = harness([
      { status: 400, body: { ok: false, error_code: 400, description: "Bad Request: wrong file identifier/HTTP URL specified" } },
    ]);
    const out = await run();
    expect(out.status).toBe("replied");
    expect(calls.map((c) => c.method)).toEqual(["sendPhoto", "sendMessage"]);
  });

  it("retries in the new chat when the group was upgraded to a supergroup", async () => {
    const migrated = { ok: false, error_code: 400, description: "Bad Request: group chat was upgraded to a supergroup chat", parameters: { migrate_to_chat_id: -1002 } };
    const { calls, run } = harness([
      { status: 400, body: migrated },
      { status: 400, body: { ok: false, error_code: 400, description: "photo failed" } },
      { status: 400, body: migrated },
    ]);
    const out = await run();
    expect(out.status).toBe("replied");
    const last = calls[calls.length - 1];
    expect(last.method).toBe("sendMessage");
    expect(last.body.chat_id).toBe(-1002);
    expect(last.body.reply_to_message_id).toBeUndefined();
  });

  it("reports reply_failed instead of replied when no reply reached the chat", async () => {
    const refused = { status: 403, body: { ok: false, error_code: 403, description: "Forbidden: bot was kicked from the supergroup chat" } };
    const { run } = harness([refused, refused]);
    const out = await run();
    expect(out.status).toBe("reply_failed");
    expect(out.bundleId).toBeTruthy();
  });
});
