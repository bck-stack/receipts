import { describe, expect, it } from "vitest";
import { createAppHandler, isOverCheckLimit } from "../src/index.js";
import { CHECK_RATE_LIMIT_MESSAGE } from "../src/checkLimitMessage.js";

function limiter(allow: boolean, keys: string[] = []) {
  return {
    async limit({ key }: { key: string }) {
      keys.push(key);
      return { success: allow };
    },
  };
}

function checkRequest(path: string) {
  return new Request(`https://receipts.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.7" },
    body: JSON.stringify({ post: "$BONK has over $100M liquidity" }),
  });
}

describe("check rate limit", () => {
  it("answers 429 with a plain message once a connection is over its limit", async () => {
    const handler = createAppHandler();
    for (const path of ["/api/check", "/api/check/stream"]) {
      const res = await handler(checkRequest(path), { CHECK_LIMITER: limiter(false) } as never);
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({ error: CHECK_RATE_LIMIT_MESSAGE });
    }
  });

  it("keys the limit by the connecting address", async () => {
    const keys: string[] = [];
    expect(await isOverCheckLimit(checkRequest("/api/check"), { CHECK_LIMITER: limiter(true, keys) } as never)).toBe(false);
    expect(keys).toEqual(["check:203.0.113.7"]);
  });

  it("lets checks through when the limiter is missing or failing", async () => {
    expect(await isOverCheckLimit(checkRequest("/api/check"), {} as never)).toBe(false);
    const broken = { async limit() { throw new Error("binding unavailable"); } };
    expect(await isOverCheckLimit(checkRequest("/api/check"), { CHECK_LIMITER: broken } as never)).toBe(false);
  });
});
