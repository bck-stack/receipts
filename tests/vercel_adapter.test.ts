import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import { toRequest } from "../vercel/node-handler.js";

describe("Node request bridge", () => {
  const message = (headers: Record<string, string>) =>
    ({ method: "GET", url: "/live?x=1", headers } as unknown as IncomingMessage);

  it("rebuilds the public URL from the forwarded host and protocol", () => {
    const req = toRequest(message({ host: "internal", "x-forwarded-host": "weekend-tape.vercel.app", "x-forwarded-proto": "https" }));
    expect(req.url).toBe("https://weekend-tape.vercel.app/live?x=1");
  });

  it("takes the client address from Vercel, never from the client", () => {
    const spoofed = toRequest(message({ host: "a", "cf-connecting-ip": "1.1.1.1", "x-real-ip": "203.0.113.9" }));
    expect(spoofed.headers.get("cf-connecting-ip")).toBe("203.0.113.9");
    const none = toRequest(message({ host: "a", "cf-connecting-ip": "1.1.1.1" }));
    expect(none.headers.get("cf-connecting-ip")).toBeNull();
  });
});
