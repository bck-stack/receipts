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

describe("Vercel environment", () => {
  it("passes every setting the Worker reads through to the Vercel function", async () => {
    const fs = await import("node:fs");
    const index = fs.readFileSync("src/index.ts", "utf8");
    const entry = fs.readFileSync("vercel/entry.ts", "utf8");
    const envBlock = index.slice(index.indexOf("export interface Env {"), index.indexOf("}", index.indexOf("export interface Env {")));
    const settings = [...envBlock.matchAll(/^\s{2}([A-Z][A-Z0-9_]+)\?:\s*string;/gm)].map((m) => m[1]);
    expect(settings.length).toBeGreaterThan(10);
    const missing = settings.filter((name) => !entry.includes(`${name}: e.${name}`));
    expect(missing).toEqual([]);
  });
});
