import { describe, expect, it } from "vitest";
import { TursoKv, TursoRateLimiter } from "../vercel/kv.js";

/** Minimal in-memory stand-in for the two tables the Vercel adapter uses. */
function fakeTurso() {
  const kv = new Map<string, string>();
  const hits = new Map<string, number>();
  const deleted: number[] = [];
  return {
    deleted,
    async execute({ sql, args }: { sql: string; args: unknown[] }) {
      if (sql.startsWith("SELECT value FROM kv")) {
        const v = kv.get(String(args[0]));
        return { rows: v === undefined ? [] : [[v]] };
      }
      if (sql.startsWith("INSERT INTO kv")) {
        kv.set(String(args[0]), String(args[1]));
        return { rows: [] };
      }
      if (sql.startsWith("INSERT INTO rate_limits")) {
        const k = `${args[0]}|${args[1]}`;
        const n = (hits.get(k) ?? 0) + 1;
        hits.set(k, n);
        return { rows: [[n]] };
      }
      if (sql.startsWith("DELETE FROM rate_limits")) {
        deleted.push(Number(args[0]));
        return { rows: [] };
      }
      throw new Error(`unexpected SQL: ${sql}`);
    },
  };
}

describe("Turso-backed receipt store", () => {
  it("returns null for a missing key and the stored text after put", async () => {
    const store = new TursoKv(fakeTurso() as never);
    expect(await store.get("bundle:rcpt_x")).toBeNull();
    await store.put("bundle:rcpt_x", '{"id":"rcpt_x"}');
    expect(await store.get("bundle:rcpt_x")).toBe('{"id":"rcpt_x"}');
  });
});

describe("Turso-backed check limiter", () => {
  it("allows six checks per connection per minute and starts again next minute", async () => {
    let now = Date.parse("2026-12-05T12:00:05Z");
    const client = fakeTurso();
    const limiter = new TursoRateLimiter(client as never, 6, 60, () => now);
    const results = [];
    for (let i = 0; i < 7; i += 1) results.push((await limiter.limit({ key: "check:203.0.113.7" })).success);
    expect(results).toEqual([true, true, true, true, true, true, false]);
    expect((await limiter.limit({ key: "check:198.51.100.2" })).success).toBe(true);
    now += 60_000;
    expect((await limiter.limit({ key: "check:203.0.113.7" })).success).toBe(true);
    expect(client.deleted.length).toBeGreaterThan(0);
  });
});
