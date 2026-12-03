/**
 * Daily caps on what public traffic may spend from the agent wallet: USDC for x402 data and
 * mainnet Memo seals. Counters live in KV, so the cap holds across requests and instances.
 * Two checks finishing at the same moment can each pass the check before either records,
 * so a day can overshoot by one check; the per-check x402 budget bounds that overshoot.
 */
export interface AllowanceKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** Counters are kept a little past their day so a late write never resets a fresh one. */
const COUNTER_TTL_SECONDS = 3 * 24 * 60 * 60;

export function utcDay(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export class DailyAllowance {
  constructor(
    private readonly kv: AllowanceKv,
    private readonly name: string,
    private readonly dailyCap: number,
    private readonly now: () => number = () => Date.now()
  ) {}

  private key(): string {
    return `allowance:${this.name}:${utcDay(this.now())}`;
  }

  async used(): Promise<number> {
    const raw = await this.kv.get(this.key());
    const n = Number(raw);
    return raw !== null && Number.isFinite(n) && n > 0 ? n : 0;
  }

  /** True when `amount` more still fits under today's cap. A cap of 0 or less allows nothing. */
  async canSpend(amount: number): Promise<boolean> {
    if (!(this.dailyCap > 0)) return false;
    return (await this.used()) + amount <= this.dailyCap + 1e-9;
  }

  async record(amount: number): Promise<void> {
    if (!(amount > 0)) return;
    const next = (await this.used()) + amount;
    await this.kv.put(this.key(), String(Number(next.toFixed(6))), { expirationTtl: COUNTER_TTL_SECONDS });
  }
}
