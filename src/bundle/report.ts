import type { EvidenceBundle } from "./canonical.js";

export interface WeeklyReportSummary {
  generatedAt: string;
  windowDays: number;
  totalChecks: number;
  totalClaims: number;
  verdictBreakdown: {
    TRUE: number;
    FALSE: number;
    MISLEADING: number;
    UNVERIFIABLE: number;
  };
  topTokens: Array<{
    symbol: string;
    address: string;
    checks: number;
    falseOrMisleadingClaims: number;
  }>;
  commonFalseClaimTypes: Array<{
    type: string;
    count: number;
    exampleClaim: string;
  }>;
}

export function buildWeeklyReport(
  bundles: EvidenceBundle[],
  nowMs = Date.now(),
  windowDays = 7
): WeeklyReportSummary {
  const cutoffMs = nowMs - windowDays * 86_400_000;
  const recent = bundles.filter((b) => {
    const ts = Date.parse(b.createdAt);
    return Number.isNaN(ts) || ts >= cutoffMs;
  });

  const verdictBreakdown = { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 0 };
  const tokenMap = new Map<string, { symbol: string; address: string; checks: number; falseOrMisleadingClaims: number }>();
  const falseTypeMap = new Map<string, { type: string; count: number; exampleClaim: string }>();

  let totalClaims = 0;
  for (const b of recent) {
    const tok = tokenMap.get(b.token.address) || {
      symbol: b.token.symbol,
      address: b.token.address,
      checks: 0,
      falseOrMisleadingClaims: 0,
    };
    tok.checks += 1;

    for (const v of b.verdicts) {
      totalClaims += 1;
      verdictBreakdown[v.verdict] += 1;
      if (v.verdict === "FALSE" || v.verdict === "MISLEADING") {
        tok.falseOrMisleadingClaims += 1;
        const entry = falseTypeMap.get(v.claim.type) || {
          type: v.claim.type,
          count: 0,
          exampleClaim: v.claim.rawText,
        };
        entry.count += 1;
        falseTypeMap.set(v.claim.type, entry);
      }
    }
    tokenMap.set(b.token.address, tok);
  }

  return {
    generatedAt: new Date(nowMs).toISOString(),
    windowDays,
    totalChecks: recent.length,
    totalClaims,
    verdictBreakdown,
    topTokens: [...tokenMap.values()].sort((a, b) => b.checks - a.checks).slice(0, 10),
    commonFalseClaimTypes: [...falseTypeMap.values()].sort((a, b) => b.count - a.count).slice(0, 10),
  };
}
