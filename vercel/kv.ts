/**
 * Workers KV and the Cloudflare rate-limiting binding, rebuilt on a Turso table so the Worker
 * code runs unchanged on Vercel. Only get/put (receipt store) and limit() (check limiter) are used.
 */
import type { Client } from "@libsql/client/web";

export class TursoKv {
  constructor(private readonly client: Client) {}

  async get(key: string): Promise<string | null> {
    const rs = await this.client.execute({ sql: "SELECT value FROM kv WHERE key = ?", args: [key] });
    const row = rs.rows[0];
    return row ? String(row[0]) : null;
  }

  async put(key: string, value: string): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
            WHERE kv.value IS NOT excluded.value`,
      args: [key, value, new Date().toISOString()],
    });
  }
}

/**
 * Receipt ids newest first, leaving out the history walk of call audits (call audits sealed on
 * devnet). Used once to rebuild the recent list after the walk had pushed public checks out of it.
 */
export async function recentPublicBundleIds(client: Client, limit: number): Promise<string[]> {
  const rs = await client.execute({
    sql: `SELECT substr(key, 8) FROM kv
          WHERE key LIKE 'bundle:%'
            AND NOT (value LIKE '%"call_entry_mcap"%' AND json_extract(value, '$.seal.network') = 'devnet')
          ORDER BY json_extract(value, '$.createdAt') DESC
          LIMIT ?`,
    args: [limit],
  });
  return rs.rows.map((r) => String(r[0]));
}

export class TursoRateLimiter {
  constructor(
    private readonly client: Client,
    private readonly limitPerWindow: number,
    private readonly windowSeconds: number,
    private readonly nowFn: () => number = Date.now
  ) {}

  async limit({ key }: { key: string }): Promise<{ success: boolean }> {
    const windowStart = Math.floor(this.nowFn() / (this.windowSeconds * 1000));
    const rs = await this.client.execute({
      sql: `INSERT INTO rate_limits (key, window_start, hits) VALUES (?, ?, 1)
            ON CONFLICT(key, window_start) DO UPDATE SET hits = rate_limits.hits + 1
            RETURNING hits`,
      args: [key, windowStart],
    });
    const hits = Number(rs.rows[0]?.[0] ?? 1);
    if (hits === 1) {
      // A connection's first check in a window also clears windows older than an hour.
      await this.client.execute({
        sql: "DELETE FROM rate_limits WHERE window_start < ?",
        args: [windowStart - Math.ceil(3600 / this.windowSeconds)],
      });
    }
    return { success: hits <= this.limitPerWindow };
  }
}
