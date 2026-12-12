import type { ExtractedClaim } from "../claims/schema.js";
import type { TokenEvidenceSnapshot } from "./resolver.js";
import { CHECKER_TOLERANCES } from "./tolerances.js";

export type Verdict = "TRUE" | "FALSE" | "MISLEADING" | "UNVERIFIABLE";

export interface ClaimVerdict {
  claim: ExtractedClaim;
  verdict: Verdict;
  claimedDisplay: string;
  observedDisplay: string;
  observedValue: number | string | boolean | null;
  reason: string;
  sourceUrl: string;
  fetchedAt: string;
  evidenceSha256: string;
  sentence?: string;
  /** Extra measured numbers behind the verdict (call audits: entry, peak, now). */
  metrics?: Record<string, number>;
}

function compareNumeric(
  claimed: number,
  observed: number,
  comparator: ExtractedClaim["comparator"],
  relTol: number
): boolean {
  const mode = comparator || "eq";
  if (mode === "lte" || mode === "lt") {
    return observed <= claimed * (1 + relTol);
  }
  if (mode === "gte" || mode === "gt") {
    return observed >= claimed * (1 - relTol);
  }
  if (claimed === 0) return Math.abs(observed) <= 1e-6;
  return Math.abs(observed - claimed) / Math.abs(claimed) <= relTol;
}

function numericReason(
  label: string,
  observed: number,
  claimed: number,
  comparator: ExtractedClaim["comparator"],
  ok: boolean,
  fmt: (n: number) => string,
  tolText = "10%",
  verb = "is"
): string {
  const mode = comparator || "eq";
  const obs = fmt(observed);
  const cl = fmt(claimed);
  if (mode === "gte" || mode === "gt") {
    if (!ok) return `${label} ${verb} ${obs}, below the claimed ${cl}.`;
    if (observed > claimed) return `${label} ${verb} ${obs}, above the claimed ${cl}.`;
    if (observed === claimed) return `${label} ${verb} ${obs}, at or above the claimed ${cl}.`;
    return `${label} ${verb} ${obs}, within ${tolText} of the claimed ${cl}.`;
  }
  if (mode === "lte" || mode === "lt") {
    if (!ok) return `${label} ${verb} ${obs}, above the claimed ${cl}.`;
    if (observed < claimed) return `${label} ${verb} ${obs}, below the claimed ${cl}.`;
    if (observed === claimed) return `${label} ${verb} ${obs}, at or below the claimed ${cl}.`;
    return `${label} ${verb} ${obs}, within ${tolText} of the claimed ${cl}.`;
  }
  if (ok) return `${label} ${verb} ${obs}, within ${tolText} of the claimed ${cl}.`;
  if (claimed === 0) return `${label} ${verb} ${obs}, away from the claimed ${cl}.`;
  return `${label} ${verb} ${obs}, more than ${tolText} ${observed > claimed ? "above" : "below"} the claimed ${cl}.`;
}

function comparatorSymbol(mode: ExtractedClaim["comparator"]): string {
  if (mode === "gt") return ">";
  if (mode === "gte") return "≥";
  if (mode === "lt") return "<";
  if (mode === "lte") return "≤";
  return "=";
}

/** "> $100.00M" for "market cap over $100M"; plain value for exact claims. */
function withComparator(mode: ExtractedClaim["comparator"], text: string): string {
  return mode && mode !== "eq" ? `${comparatorSymbol(mode)} ${text}` : text;
}

const POOL_PERIOD_LABELS: Record<string, string> = {
  m5: "5m",
  m15: "15m",
  m30: "30m",
  h1: "1h",
  h6: "6h",
  h24: "24h",
};

/** Model-written notes such as "team doxxed" are not shown as reasons; only full sentences are. */
function isFullSentence(text: string | null | undefined): boolean {
  const t = (text || "").trim();
  return /^[A-Z].{20,}[.!]$/.test(t) && t.split(/\s+/).length >= 5;
}

function formatUsd(n: number): string {
  if (Math.abs(n) >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 1_000) return `$${(n / 1_000).toFixed(2)}k`;
  if (Math.abs(n) < 0.01 && n !== 0) return `$${n.toPrecision(4)}`;
  return `$${n.toFixed(2)}`;
}

export function checkSingleClaim(
  claim: ExtractedClaim,
  snap: TokenEvidenceSnapshot,
  nowMs = Date.now()
): ClaimVerdict {
  const td = snap.tokenData;
  const attrs = td.value.data.attributes;
  const info = snap.tokenInfo;
  const pools = snap.pools;
  const topPool = pools?.value.data?.[0];

  const baseMeta = {
    sourceUrl: td.url,
    fetchedAt: td.fetchedAt,
    evidenceSha256: td.sha256,
  };

  if (claim.type === "call_entry_mcap" || claim.type === "call_peak_mcap") {
    // Call audits build their own verdicts from price history (src/calls/audit.ts).
    return {
      claim,
      verdict: "UNVERIFIABLE",
      claimedDisplay: claim.rawText,
      observedDisplay: "Needs the price history around the call",
      observedValue: null,
      reason: "A call claim is checked against price history, not a current snapshot.",
      ...baseMeta,
    };
  }

  if (claim.type === "unverifiable") {
    return {
      claim,
      verdict: "UNVERIFIABLE",
      claimedDisplay: claim.rawText,
      observedDisplay: "Market data can't show who runs a project",
      observedValue: null,
      reason: isFullSentence(claim.unverifiableReason) ? claim.unverifiableReason!.trim() : "Market data can't show who runs a project.",
      ...baseMeta,
    };
  }

  // Staleness check on primary token data timestamp (10-minute price freshness threshold)
  const fetchedMs = Date.parse(td.fetchedAt);
  if (Number.isFinite(fetchedMs) && nowMs - fetchedMs > CHECKER_TOLERANCES.staleThresholdMs) {
    return {
      claim,
      verdict: "UNVERIFIABLE",
      claimedDisplay: claim.rawText,
      observedDisplay: `Stale snapshot (${td.fetchedAt})`,
      observedValue: null,
      reason: "Fetched CoinGecko price snapshot is older than the 10-minute freshness limit.",
      ...baseMeta,
    };
  }

  switch (claim.type) {
    case "price": {
      const obs = Number(attrs.price_usd);
      if (!Number.isFinite(obs) || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "Price missing",
          observedValue: null,
          reason: "Token price_usd is missing in CoinGecko response.",
          ...baseMeta,
        };
      }
      const ok = compareNumeric(claim.value, obs, claim.comparator, CHECKER_TOLERANCES.numericRelative);
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: withComparator(claim.comparator, formatUsd(claim.value)),
        observedDisplay: formatUsd(obs),
        observedValue: obs,
        reason: numericReason("Price now", obs, claim.value, claim.comparator, ok, formatUsd),
        ...baseMeta,
      };
    }

    case "market_cap": {
      let obs = Number(attrs.market_cap_usd ?? topPool?.attributes.market_cap_usd);
      let viaFdv = false;
      // CoinGecko lists most pump.fun tokens without a market cap, only an FDV. A pump.fun mint
      // puts its whole fixed supply into circulation at launch (no team or vesting allocation),
      // so for those tokens the FDV is the market cap; the verdict says which figure it used.
      if ((!Number.isFinite(obs) || obs === 0) && snap.address.endsWith("pump")) {
        const fdv = Number(attrs.fdv_usd ?? topPool?.attributes.fdv_usd);
        if (Number.isFinite(fdv) && fdv > 0) {
          obs = fdv;
          viaFdv = true;
        }
      }
      if (viaFdv && claim.value != null) {
        const okFdv = compareNumeric(claim.value, obs, claim.comparator, CHECKER_TOLERANCES.numericRelative);
        return {
          claim,
          verdict: okFdv ? "TRUE" : "FALSE",
          claimedDisplay: withComparator(claim.comparator, formatUsd(claim.value)),
          observedDisplay: `${formatUsd(obs)} (FDV; a pump.fun token's whole supply circulates)`,
          observedValue: obs,
          reason: `${numericReason("Market cap now (CoinGecko FDV: a pump.fun mint's fixed supply all circulates)", obs, claim.value, claim.comparator, okFdv, formatUsd)}`,
          ...baseMeta,
        };
      }
      if (!Number.isFinite(obs) || obs === 0 || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "Market cap unavailable",
          observedValue: null,
          reason: "market_cap_usd is null or missing in CoinGecko response.",
          ...baseMeta,
        };
      }
      const ok = compareNumeric(claim.value, obs, claim.comparator, CHECKER_TOLERANCES.numericRelative);
      // 12 Dec: SolTrending's "Market Cap" for MPLX ($44.95M) and DOOD ($11.45M) was the FDV
      // ($44.98M, $11.50M), not the market cap ($21.17M, $8.97M). Still false as labelled, but the
      // receipt says which figure the post used.
      const fdv = Number(attrs.fdv_usd ?? topPool?.attributes.fdv_usd);
      const fdvLabelled =
        !ok && claim.comparator === "eq" && Number.isFinite(fdv) && fdv > 0 && compareNumeric(claim.value, fdv, "eq", CHECKER_TOLERANCES.numericRelative);
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: withComparator(claim.comparator, formatUsd(claim.value)),
        observedDisplay: fdvLabelled ? `${formatUsd(obs)} (the posted figure is the FDV, ${formatUsd(fdv)})` : formatUsd(obs),
        observedValue: obs,
        reason:
          numericReason("Market cap now", obs, claim.value, claim.comparator, ok, formatUsd) +
          (fdvLabelled ? ` The posted figure matches the FDV (${formatUsd(fdv)}), which also counts tokens not yet in circulation.` : ""),
        ...baseMeta,
      };
    }

    case "fdv": {
      const obs = Number(attrs.fdv_usd ?? topPool?.attributes.fdv_usd);
      if (!Number.isFinite(obs) || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "FDV unavailable",
          observedValue: null,
          reason: "fdv_usd is missing in CoinGecko response.",
          ...baseMeta,
        };
      }
      const ok = compareNumeric(claim.value, obs, claim.comparator, CHECKER_TOLERANCES.numericRelative);
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: withComparator(claim.comparator, formatUsd(claim.value)),
        observedDisplay: formatUsd(obs),
        observedValue: obs,
        reason: numericReason("FDV now", obs, claim.value, claim.comparator, ok, formatUsd),
        ...baseMeta,
      };
    }

    case "liquidity_usd": {
      const obs = Number(attrs.total_reserve_in_usd ?? topPool?.attributes.reserve_in_usd);
      if (!Number.isFinite(obs) || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "Liquidity unavailable",
          observedValue: null,
          reason: "Pool reserve_in_usd is missing.",
          ...baseMeta,
        };
      }
      const ok = compareNumeric(claim.value, obs, claim.comparator, CHECKER_TOLERANCES.numericRelative);
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: withComparator(claim.comparator, formatUsd(claim.value)),
        observedDisplay: formatUsd(obs),
        observedValue: obs,
        reason: numericReason("Liquidity now", obs, claim.value, claim.comparator, ok, formatUsd),
        ...baseMeta,
      };
    }

    case "volume_24h": {
      const obs = Number(attrs.volume_usd?.h24 ?? topPool?.attributes.volume_usd?.h24);
      if (!Number.isFinite(obs) || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "24h volume unavailable",
          observedValue: null,
          reason: "24h volume is missing in CoinGecko response.",
          ...baseMeta,
        };
      }
      const ok = compareNumeric(claim.value, obs, claim.comparator, CHECKER_TOLERANCES.numericRelative);
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: withComparator(claim.comparator, formatUsd(claim.value)),
        observedDisplay: formatUsd(obs),
        observedValue: obs,
        reason: numericReason("24h volume", obs, claim.value, claim.comparator, ok, formatUsd),
        ...baseMeta,
      };
    }

    case "price_change": {
      const period = claim.period || "24h";
      const pctMap = topPool?.attributes.price_change_percentage || {};
      const key = period === "5m" ? "m5" : period === "15m" ? "m15" : period === "1h" ? "h1" : period === "6h" ? "h6" : "h24";
      let obs: number | null = null;
      let src: { url: string; fetchedAt: string; sha256: string } = pools || td;
      if (period === "7d" && snap.coinDetails?.value.market_data?.price_change_percentage_7d != null) {
        obs = snap.coinDetails.value.market_data.price_change_percentage_7d;
        src = snap.coinDetails;
      } else if (period === "30d" && snap.coinDetails?.value.market_data?.price_change_percentage_30d != null) {
        obs = snap.coinDetails.value.market_data.price_change_percentage_30d;
        src = snap.coinDetails;
      } else if (pctMap[key] != null) {
        obs = Number(pctMap[key]);
      }

      if (obs == null || !Number.isFinite(obs) || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: `${period} change unavailable`,
          observedValue: null,
          reason: `No ${period} price change data returned by CoinGecko.`,
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }

      const mode = claim.comparator || "eq";
      const tol = CHECKER_TOLERANCES.percentPoints;
      const ok =
        mode === "gte" || mode === "gt"
          ? obs >= claim.value - tol
          : mode === "lte" || mode === "lt"
            ? obs <= claim.value + tol
            : Math.abs(obs - claim.value) <= tol ||
              compareNumeric(claim.value, obs, "eq", CHECKER_TOLERANCES.numericRelative);

      const claimedPctDisplay = `${mode === "eq" ? "" : `${comparatorSymbol(mode)} `}${claim.value}% (${period})`;
      const observedPctDisplay = `${obs.toFixed(2)}% (${period})`;

      if (ok) {
        const reason =
          mode === "eq"
            ? `${period} price change is ${obs.toFixed(2)}%, within tolerance of the claimed ${claim.value.toFixed(2)}%.`
            : numericReason(`${period} price change`, obs, claim.value, mode, true, (n) => `${n.toFixed(2)}%`, "2pp");
        return {
          claim,
          verdict: "TRUE",
          claimedDisplay: claimedPctDisplay,
          observedDisplay: observedPctDisplay,
          observedValue: obs,
          reason,
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }

      // Check for period-mismatch (MISLEADING): e.g. claims "up 20% today (24h)" while 1h/5m is ~20% but 24h is negative
      const altMatch =
        mode === "eq"
          ? Object.entries(pctMap).find(([k, v]) => {
              if (k === key || v == null) return false;
              const alt = Number(v);
              return Number.isFinite(alt) && Math.abs(alt - claim.value!) <= Math.max(2.0, Math.abs(claim.value!) * 0.15);
            })
          : undefined;
      if (altMatch) {
        const altLabel = POOL_PERIOD_LABELS[altMatch[0]] || altMatch[0];
        return {
          claim,
          verdict: "MISLEADING",
          claimedDisplay: claimedPctDisplay,
          observedDisplay: observedPctDisplay,
          observedValue: obs,
          reason: `Period mismatch: ${period} change is ${obs.toFixed(2)}%, whereas ${altLabel} change was ${Number(altMatch[1]).toFixed(2)}% near the claimed ${claim.value.toFixed(2)}%.`,
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }

      const failReason =
        mode === "eq"
          ? `${period} price change is ${obs.toFixed(2)}%, ${obs > claim.value ? "above" : "below"} the claimed ${claim.value.toFixed(2)}%.`
          : numericReason(`${period} price change`, obs, claim.value, mode, false, (n) => `${n.toFixed(2)}%`, "2pp");
      return {
        claim,
        verdict: "FALSE",
        claimedDisplay: claimedPctDisplay,
        observedDisplay: observedPctDisplay,
        observedValue: obs,
        reason: failReason,
        sourceUrl: src.url,
        fetchedAt: src.fetchedAt,
        evidenceSha256: src.sha256,
      };
    }

    case "holder_concentration": {
      const topN = claim.topN || 10;
      let obsPct: number | null = null;
      let src: { url: string; fetchedAt: string; sha256: string } = info || td;

      if (topN === 10 && info?.value.data.attributes.holders?.distribution_percentage?.top_10 != null) {
        obsPct = Number(info.value.data.attributes.holders.distribution_percentage.top_10);
        src = info;
      } else if (snap.topHolders?.value.data.attributes.holders?.length) {
        const list = snap.topHolders.value.data.attributes.holders.slice(0, topN);
        obsPct = list.reduce((acc, h) => acc + (Number(h.percentage) || 0), 0);
        src = snap.topHolders;
      }

      if (obsPct == null || !Number.isFinite(obsPct) || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "Holder distribution unavailable",
          observedValue: null,
          reason: "Top holder distribution is missing from CoinGecko token info.",
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }

      const comp = claim.comparator || "lte";
      const tol = CHECKER_TOLERANCES.percentPoints;
      const ok =
        comp === "lte" || comp === "lt"
          ? obsPct <= claim.value + tol
          : comp === "gte" || comp === "gt"
            ? obsPct >= claim.value - tol
            : Math.abs(obsPct - claim.value) <= tol;

      const reason =
        comp === "eq"
          ? ok
            ? `Top ${topN} wallets now hold ${obsPct.toFixed(2)}%, within 2pp of the claimed ${claim.value}%.`
            : `Top ${topN} wallets now hold ${obsPct.toFixed(2)}%, ${obsPct > claim.value ? "above" : "below"} the claimed ${claim.value}%.`
          : numericReason(`Top ${topN} wallets now`, obsPct, claim.value, comp, ok, (n) => `${n.toFixed(2)}%`, "2pp", "hold");

      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: `Top ${topN} ${comparatorSymbol(comp)} ${claim.value}%`,
        observedDisplay: `Top ${topN} hold ${obsPct.toFixed(2)}%`,
        observedValue: Number(obsPct.toFixed(2)),
        reason,
        sourceUrl: src.url,
        fetchedAt: src.fetchedAt,
        evidenceSha256: src.sha256,
      };
    }

    case "holders_count": {
      const obs = info?.value.data.attributes.holders?.count;
      const src = info || td;
      if (obs == null || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "Holders count unavailable",
          observedValue: null,
          reason: "Holder count is missing from CoinGecko token info.",
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }
      const ok = compareNumeric(claim.value, obs, claim.comparator, CHECKER_TOLERANCES.numericRelative);
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: `${claim.value.toLocaleString("en-US")} holders`,
        observedDisplay: `${obs.toLocaleString("en-US")} holders`,
        observedValue: obs,
        reason: numericReason("Holder count now", obs, claim.value, claim.comparator, ok, (n) => n.toLocaleString("en-US")),
        sourceUrl: src.url,
        fetchedAt: src.fetchedAt,
        evidenceSha256: src.sha256,
      };
    }

    case "mint_authority": {
      const rawAuth = info?.value.data.attributes.mint_authority;
      const src = info || td;
      if (rawAuth == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "No record",
          observedValue: null,
          reason: "CoinGecko has no mint authority record for this token, so this cannot be checked.",
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }
      const isActive = rawAuth !== "no" && rawAuth !== "false" && rawAuth !== "renounced";
      const expectedActive = claim.value === 1;
      const ok = isActive === expectedActive;
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: expectedActive ? "active" : "renounced",
        observedDisplay: isActive ? "Active" : "Renounced",
        observedValue: rawAuth,
        reason: `${isActive ? "The team can still mint new tokens" : "Nobody can mint new tokens any more"} (mint authority ${isActive ? "active" : "renounced"})${
          ok ? ", as claimed." : `; the post said it is ${expectedActive ? "active" : "renounced"}.`
        }`,
        sourceUrl: src.url,
        fetchedAt: src.fetchedAt,
        evidenceSha256: src.sha256,
      };
    }

    case "freeze_authority": {
      const rawAuth = info?.value.data.attributes.freeze_authority;
      const src = info || td;
      if (rawAuth == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "No record",
          observedValue: null,
          reason: "CoinGecko has no freeze authority record for this token, so this cannot be checked.",
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }
      const isActive = rawAuth !== "no" && rawAuth !== "false" && rawAuth !== "renounced";
      const expectedActive = claim.value === 1;
      const ok = isActive === expectedActive;
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: expectedActive ? "active" : "renounced",
        observedDisplay: isActive ? "Active" : "Renounced",
        observedValue: rawAuth,
        reason: `${isActive ? "The team can still freeze wallets" : "Nobody can freeze wallets any more"} (freeze authority ${isActive ? "active" : "renounced"})${
          ok ? ", as claimed." : `; the post said it is ${expectedActive ? "active" : "renounced"}.`
        }`,
        sourceUrl: src.url,
        fetchedAt: src.fetchedAt,
        evidenceSha256: src.sha256,
      };
    }

    case "token_age": {
      const createdIso =
        topPool?.attributes.pool_created_at ||
        info?.value.data.attributes.launchpad_details?.completed_at;
      const src = pools || info || td;
      if (!createdIso || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "Pool creation date unavailable",
          observedValue: null,
          reason: "pool_created_at is missing in CoinGecko pool data.",
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }
      const ageDays = Math.max(0, Math.floor((nowMs - Date.parse(createdIso)) / 86_400_000));
      const mode = claim.comparator || "gte";
      const tol = CHECKER_TOLERANCES.ageDays;
      const ok =
        mode === "gte" || mode === "gt"
          ? ageDays >= claim.value - tol
          : mode === "lte" || mode === "lt"
            ? ageDays <= claim.value + tol
            : Math.abs(ageDays - claim.value) <= tol;
      const reason =
        mode === "eq"
          ? ok
            ? `Pool age now is ${ageDays} days, within 1 day of the claimed ${claim.value} days.`
            : `Pool age now is ${ageDays} days, ${ageDays > claim.value ? "above" : "below"} the claimed ${claim.value} days.`
          : numericReason("Pool age now", ageDays, claim.value, mode, ok, (n) => `${n} days`, "1 day");
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: `${comparatorSymbol(mode)} ${claim.value} days`,
        observedDisplay: `${ageDays} days (since ${createdIso.slice(0, 10)})`,
        observedValue: ageDays,
        reason,
        sourceUrl: src.url,
        fetchedAt: src.fetchedAt,
        evidenceSha256: src.sha256,
      };
    }

    case "pool_count": {
      const poolItems = pools?.value.data || [];
      const relPools = td.value.data.relationships?.top_pools?.data || [];
      const count = poolItems.length || relPools.length;
      const src = pools || td;
      if (claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: `${count} pools`,
          observedValue: count,
          reason: "No claimed pool count to compare.",
          sourceUrl: src.url,
          fetchedAt: src.fetchedAt,
          evidenceSha256: src.sha256,
        };
      }
      const mode = claim.comparator || "gte";
      const ok =
        mode === "gt"
          ? count > claim.value
          : mode === "gte"
            ? count >= claim.value
            : mode === "lt"
              ? count < claim.value
              : mode === "lte"
                ? count <= claim.value
                : count === claim.value;
      const reason =
        mode === "eq"
          ? ok
            ? `CoinGecko tracks ${count} pools now, equal to the claimed ${claim.value}.`
            : `CoinGecko tracks ${count} pools now, ${count > claim.value ? "above" : "below"} the claimed ${claim.value}.`
          : ok
            ? `CoinGecko tracks ${count} pools now, ${count === claim.value ? (mode.includes("gt") ? "at or above" : "at or below") : count > claim.value ? "above" : "below"} the claimed ${claim.value}.`
            : `CoinGecko tracks ${count} pools now, ${mode === "gt" || mode === "gte" ? (count === claim.value ? "equal to (not above)" : "below") : count === claim.value ? "equal to (not below)" : "above"} the claimed ${claim.value}.`;
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: `${comparatorSymbol(mode)} ${claim.value} pools`,
        observedDisplay: `${count} pools tracked`,
        observedValue: count,
        reason,
        sourceUrl: src.url,
        fetchedAt: src.fetchedAt,
        evidenceSha256: src.sha256,
      };
    }

    case "cex_listing": {
      const target = (claim.targetName || "").toLowerCase();
      if (!snap.coinDetails) {
        return {
          claim,
          verdict: "FALSE",
          claimedDisplay: claim.targetName || claim.rawText,
          observedDisplay: "No CoinGecko coin listing",
          observedValue: false,
          reason: `Token ${snap.symbol} has no CoinGecko coin listing now for centralized exchanges.`,
          ...baseMeta,
        };
      }
      const tickers = snap.coinDetails.value.tickers || [];
      const matched = tickers.some((t) => {
        const name = (t.market?.name || "").toLowerCase();
        const id = (t.market?.identifier || "").toLowerCase();
        return name.includes(target) || id.includes(target.replace(/\./g, "_"));
      });
      return {
        claim,
        verdict: matched ? "TRUE" : "FALSE",
        claimedDisplay: `Listed on ${claim.targetName}`,
        observedDisplay: matched ? `Found on ${claim.targetName}` : `Not found in ${tickers.length} CoinGecko tickers`,
        observedValue: matched,
        reason: matched
          ? `CoinGecko lists an active ${claim.targetName} market for this token now.`
          : `${claim.targetName} is not among the ${tickers.length} exchange markets CoinGecko lists for this token now.`,
        sourceUrl: snap.coinDetails.url,
        fetchedAt: snap.coinDetails.fetchedAt,
        evidenceSha256: snap.coinDetails.sha256,
      };
    }

    case "ath": {
      const md = snap.coinDetails?.value.market_data;
      if (!md || !snap.coinDetails) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "ATH unavailable",
          observedValue: null,
          reason: "CoinGecko coin ATH data is unavailable for unmapped onchain tokens.",
          ...baseMeta,
        };
      }
      if (claim.unit === "percent" && claim.value != null) {
        const obs = md.ath_change_percentage?.usd;
        if (obs == null) {
          return {
            claim,
            verdict: "UNVERIFIABLE",
            claimedDisplay: claim.rawText,
            observedDisplay: "ATH % unavailable",
            observedValue: null,
            reason: "ath_change_percentage.usd is missing.",
            sourceUrl: snap.coinDetails.url,
            fetchedAt: snap.coinDetails.fetchedAt,
            evidenceSha256: snap.coinDetails.sha256,
          };
        }
        const drawObs = Math.abs(obs);
        const drawClaim = Math.abs(claim.value);
        const mode = claim.comparator || "eq";
        const tol = 5.0;
        const ok =
          mode === "gte" || mode === "gt"
            ? drawObs >= drawClaim - tol
            : mode === "lte" || mode === "lt"
              ? drawObs <= drawClaim + tol
              : Math.abs(drawObs - drawClaim) <= tol;
        const reason =
          mode === "eq"
            ? ok
              ? `Drawdown from CoinGecko ATH ($${md.ath?.usd}) now is ${drawObs.toFixed(2)}%, within 5pp of the claimed ${drawClaim}%.`
              : `Drawdown from CoinGecko ATH ($${md.ath?.usd}) now is ${drawObs.toFixed(2)}%, ${drawObs > drawClaim ? "above" : "below"} the claimed ${drawClaim}%.`
            : numericReason(`Drawdown from CoinGecko ATH ($${md.ath?.usd}) now`, drawObs, drawClaim, mode, ok, (n) => `${n.toFixed(2)}%`, "5pp");
        return {
          claim,
          verdict: ok ? "TRUE" : "FALSE",
          claimedDisplay: `${comparatorSymbol(mode)} ${claim.value}% from ATH`,
          observedDisplay: `${obs.toFixed(2)}% from ATH ($${md.ath?.usd})`,
          observedValue: Number(obs.toFixed(2)),
          reason,
          sourceUrl: snap.coinDetails.url,
          fetchedAt: snap.coinDetails.fetchedAt,
          evidenceSha256: snap.coinDetails.sha256,
        };
      }
      const athUsd = md.ath?.usd;
      if (athUsd == null || claim.value == null) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: claim.rawText,
          observedDisplay: "ATH USD unavailable",
          observedValue: null,
          reason: "ATH USD value is missing.",
          sourceUrl: snap.coinDetails.url,
          fetchedAt: snap.coinDetails.fetchedAt,
          evidenceSha256: snap.coinDetails.sha256,
        };
      }
      const ok = compareNumeric(claim.value, athUsd, claim.comparator, CHECKER_TOLERANCES.numericRelative);
      return {
        claim,
        verdict: ok ? "TRUE" : "FALSE",
        claimedDisplay: `${claim.comparator && claim.comparator !== "eq" ? `${comparatorSymbol(claim.comparator)} ` : ""}${formatUsd(claim.value)}`,
        observedDisplay: formatUsd(athUsd),
        observedValue: athUsd,
        reason: numericReason("CoinGecko ATH now", athUsd, claim.value, claim.comparator, ok, formatUsd),
        sourceUrl: snap.coinDetails.url,
        fetchedAt: snap.coinDetails.fetchedAt,
        evidenceSha256: snap.coinDetails.sha256,
      };
    }

    case "trending": {
      if (!snap.trendingPools) {
        return {
          claim,
          verdict: "UNVERIFIABLE",
          claimedDisplay: "Trending on Solana",
          observedDisplay: "Trending list not fetched",
          observedValue: null,
          reason: "Trending pools endpoint unavailable.",
          ...baseMeta,
        };
      }
      const hit = snap.trendingPools.value.data.some(
        (p) => p.relationships?.base_token?.data?.id === `solana_${snap.address}`
      );
      return {
        claim,
        verdict: hit ? "TRUE" : "FALSE",
        claimedDisplay: "Trending on Solana",
        observedDisplay: hit ? "In Solana trending pools" : "Not in top Solana trending pools",
        observedValue: hit,
        reason: hit
          ? "Token appears in CoinGecko Solana trending pools now."
          : "Token is not in CoinGecko Solana trending pools now.",
        sourceUrl: snap.trendingPools.url,
        fetchedAt: snap.trendingPools.fetchedAt,
        evidenceSha256: snap.trendingPools.sha256,
      };
    }

    case "lp_locked_or_burned": {
      return {
        claim,
        verdict: "UNVERIFIABLE",
        claimedDisplay: claim.rawText,
        observedDisplay: "Not exposed by CoinGecko",
        observedValue: null,
        reason: "CoinGecko API does not expose LP lock or burn status for Solana pools now.",
        ...baseMeta,
      };
    }
  }
}

export function evaluateAllClaims(
  claims: ExtractedClaim[],
  snap: TokenEvidenceSnapshot,
  nowMs = Date.now()
): ClaimVerdict[] {
  return claims.map((c) => checkSingleClaim(c, snap, nowMs));
}
