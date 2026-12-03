import { describe, expect, it } from "vitest";
import { MemoryBundleStore } from "../src/bundle/store.js";
import {
  createGroupBotState,
  handleTelegramWebhook,
  TELEGRAM_HELP_TEXT,
  TELEGRAM_NOT_CHECKABLE_TEXT,
} from "../src/telegram/bot.js";

function harness(adminIds: number[] = []) {
  const sent: Array<{ text?: string }> = [];
  const fetchFn: typeof fetch = async (input, init) => {
    if (String(input).includes("api.telegram.org")) {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response("unexpected", { status: 500 });
  };
  const state = createGroupBotState();
  let id = 0;
  const send = (text: string, chatType = "private", fromId = 42) =>
    handleTelegramWebhook({
      update: { update_id: ++id, message: { message_id: id, chat: { id: 7, type: chatType }, from: { id: fromId }, text } } as never,
      botToken: "tg-token",
      adminIds,
      mode: "pro",
      apiKey: "k",
      store: new MemoryBundleStore(),
      state,
      origin: "https://receipts.test",
      fetchFn,
    });
  return { sent, send, state };
}

describe("Telegram onboarding", () => {
  it("answers /start and /help with how to use the bot", async () => {
    const { sent, send } = harness();
    expect((await send("/start")).status).toBe("help_sent");
    expect((await send("/help@Receipts_2027_bot", "group")).status).toBe("help_sent");
    expect(sent.map((m) => m.text)).toEqual([TELEGRAM_HELP_TEXT, TELEGRAM_HELP_TEXT]);
  });

  it("explains an uncheckable message one-to-one but stays quiet in a group", async () => {
    const { sent, send } = harness();
    expect((await send("hello there")).status).toBe("ignored_not_checkable");
    expect(sent.map((m) => m.text)).toEqual([TELEGRAM_NOT_CHECKABLE_TEXT]);
    expect((await send("gm everyone", "group")).status).toBe("ignored_not_checkable");
    expect(sent).toHaveLength(1);
  });

  it("refuses group settings commands when no admin list is configured", async () => {
    const { sent, send, state } = harness([]);
    expect((await send("/off", "group")).status).toBe("ignored_non_admin_command");
    expect((await send("/budget 3", "group")).status).toBe("ignored_non_admin_command");
    expect(state.enabled).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it("lets a listed admin pause and resume monitoring", async () => {
    const { send, state } = harness([42]);
    expect((await send("/off", "group")).status).toBe("admin_off");
    expect(state.enabled).toBe(false);
    expect((await send("/on", "group")).status).toBe("admin_on");
  });
});

describe("Telegram receipts", () => {
  it("are sealed like web receipts and never carry the chat id", async () => {
    const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    const fs = await import("node:fs");
    const path = await import("node:path");
    const body = (name: string) => JSON.parse(fs.readFileSync(path.resolve("fixtures", name), "utf8")).body;
    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("api.telegram.org")) return new Response(JSON.stringify({ ok: true }), { status: 200 });
      if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(body("pro_jup_info.json")));
      if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(body("pro_jup_holders.json")));
      if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(body("gecko_large_jup_pools.json")));
      if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(body("pro_jup_token.json")));
      if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(body("pro_jup_coin.json")));
      return new Response("not found", { status: 404 });
    };
    const store = new MemoryBundleStore();
    const sealed: string[] = [];
    const out = await handleTelegramWebhook({
      update: { update_id: 1, message: { message_id: 55, chat: { id: 123456789, type: "private" }, from: { id: 123456789 }, text: `${JUP} has over $1M liquidity` } } as never,
      botToken: "tg-token",
      mode: "pro",
      apiKey: "k",
      store,
      state: createGroupBotState(),
      origin: "https://receipts.test",
      fetchFn,
      sealFn: async (bundle) => {
        sealed.push(bundle.id);
        return { ...bundle, seal: { ...bundle.seal, signature: "sig", network: "devnet" } } as never;
      },
    });
    expect(out.status).toBe("replied");
    expect(out.bundleId).toMatch(/^rcpt_[0-9a-f]{10}$/);
    expect(out.bundleId).not.toContain("123456789");
    expect(sealed).toEqual([out.bundleId]);
    expect((await store.get(out.bundleId!))?.seal.signature).toBe("sig");
  });
});
