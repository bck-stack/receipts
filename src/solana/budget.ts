export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

export interface BudgetConfig {
  perCheckUsd: number;
  dailyUsd: number;
}

export class X402BudgetTracker {
  private readonly perCheckUsd: number;
  private readonly dailyUsd: number;
  private readonly dailyTotals = new Map<string, number>();

  constructor(config: Partial<BudgetConfig> = {}) {
    this.perCheckUsd = Math.min(config.perCheckUsd ?? 0.05, 3.0);
    this.dailyUsd = Math.min(config.dailyUsd ?? 1.0, 3.0);
  }

  private dayKey(now: Date): string {
    return now.toISOString().slice(0, 10);
  }

  getDailySpent(now = new Date()): number {
    return Number((this.dailyTotals.get(this.dayKey(now)) || 0).toFixed(6));
  }

  assertAndRecord(params: {
    amountUsd: number;
    checkSpentUsd: number;
    now?: Date;
  }): void {
    const now = params.now || new Date();
    const key = this.dayKey(now);
    const nextCheck = params.checkSpentUsd + params.amountUsd;
    if (nextCheck > this.perCheckUsd + 1e-9) {
      throw new BudgetExceededError(
        `Per-check x402 budget exceeded ($${nextCheck.toFixed(4)} > $${this.perCheckUsd.toFixed(2)}).`
      );
    }

    const dailySpent = this.dailyTotals.get(key) || 0;
    const nextDaily = dailySpent + params.amountUsd;
    if (nextDaily > this.dailyUsd + 1e-9) {
      throw new BudgetExceededError(
        `Daily x402 budget exceeded ($${nextDaily.toFixed(4)} > $${this.dailyUsd.toFixed(2)}).`
      );
    }

    this.dailyTotals.set(key, nextDaily);
  }
}
