import { z } from "zod";

export const CLAIM_TYPES = [
  "price_change",
  "price",
  "market_cap",
  "fdv",
  "liquidity_usd",
  "volume_24h",
  "holder_concentration",
  "holders_count",
  "mint_authority",
  "freeze_authority",
  "token_age",
  "pool_count",
  "cex_listing",
  "ath",
  "trending",
  "lp_locked_or_burned",
  "unverifiable",
  // Call audits (src/calls): never produced by the post extractor.
  "call_entry_mcap",
  "call_peak_mcap",
] as const;

/** Claim types the post extractor may produce. */
export const EXTRACTABLE_CLAIM_TYPES = CLAIM_TYPES.filter((t) => !t.startsWith("call_"));

export type ClaimType = (typeof CLAIM_TYPES)[number];

export const ClaimSchema = z.object({
  type: z.enum(CLAIM_TYPES),
  rawText: z.string().min(1),
  value: z.number().nullable().optional(),
  unit: z.enum(["usd", "percent", "count", "days", "bool", "text"]).optional(),
  comparator: z.enum(["eq", "lte", "gte", "lt", "gt"]).optional(),
  period: z.enum(["5m", "15m", "1h", "6h", "24h", "7d", "30d"]).nullable().optional(),
  topN: z.number().int().positive().nullable().optional(),
  targetName: z.string().nullable().optional(),
  unverifiableReason: z.string().nullable().optional(),
});

export type ExtractedClaim = z.infer<typeof ClaimSchema>;

export const ExtractionResultSchema = z.object({
  tokenQuery: z.object({
    address: z.string().nullable(),
    ticker: z.string().nullable(),
  }),
  claims: z.array(ClaimSchema),
});

export type ExtractionResult = z.infer<typeof ExtractionResultSchema>;
