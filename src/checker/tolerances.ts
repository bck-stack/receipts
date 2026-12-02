export const CHECKER_TOLERANCES = {
  numericRelative: 0.1, // 10% relative tolerance for USD/count claims
  percentPoints: 2.0, // +/- 2 percentage points for concentration & pct claims
  ageDays: 2, // +/- 2 days for token age claims
  staleThresholdMs: 600_000, // 10-minute staleness threshold for prices
} as const;
