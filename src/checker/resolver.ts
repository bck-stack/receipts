import type { CoinGeckoClient } from "../coingecko/client.js";
import type {
  CoinDetailsResponse,
  FetchedEvidence,
  PoolItem,
  PoolsResponse,
  TokenDataResponse,
  TokenInfoResponse,
  TopHoldersResponse,
} from "../coingecko/types.js";

export interface TokenEvidenceSnapshot {
  address: string;
  symbol: string;
  name: string;
  coingeckoCoinId: string | null;
  resolutionNote: string | null;
  ambiguousCandidates: Array<{ address: string; name: string; liquidityUsd: number }>;
  evidenceList: Array<FetchedEvidence<unknown>>;
  tokenData: FetchedEvidence<TokenDataResponse>;
  tokenInfo: FetchedEvidence<TokenInfoResponse> | null;
  topHolders: FetchedEvidence<TopHoldersResponse> | null;
  pools: FetchedEvidence<PoolsResponse> | null;
  coinDetails: FetchedEvidence<CoinDetailsResponse> | null;
  trendingPools: FetchedEvidence<PoolsResponse> | null;
  totalPaidUsd: number;
  paymentTxs: string[];
}

export class TokenResolutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenResolutionError";
  }
}

async function safeFetch<T>(
  fn: () => Promise<FetchedEvidence<T>>
): Promise<FetchedEvidence<T> | null> {
  try {
    return await fn();
  } catch {
    return null;
  }
}

export async function resolveTokenEvidence(
  client: CoinGeckoClient,
  query: { address: string | null; ticker: string | null },
  options: { includeTrending?: boolean } = {}
): Promise<TokenEvidenceSnapshot> {
  let address = query.address;
  let resolutionNote: string | null = null;
  const ambiguousCandidates: Array<{ address: string; name: string; liquidityUsd: number }> = [];
  const extraEvidence: Array<FetchedEvidence<unknown>> = [];

  if (!address) {
    if (!query.ticker) {
      throw new TokenResolutionError("No Solana token address or $TICKER found in post.");
    }
    const poolSearch = await safeFetch(() => client.searchPools(query.ticker!, "solana"));
    if (poolSearch) extraEvidence.push(poolSearch);

    const items: PoolItem[] = poolSearch?.value.data || [];
    const byToken = new Map<string, { address: string; name: string; liquidityUsd: number }>();
    for (const pool of items) {
      const baseId = pool.relationships?.base_token?.data?.id || "";
      if (!baseId.startsWith("solana_")) continue;
      const addr = baseId.replace(/^solana_/, "");
      const liq = Number(pool.attributes.reserve_in_usd || 0) || 0;
      const existing = byToken.get(addr);
      if (!existing || liq > existing.liquidityUsd) {
        byToken.set(addr, {
          address: addr,
          name: pool.attributes.name || query.ticker!,
          liquidityUsd: liq,
        });
      }
    }

    const sorted = Array.from(byToken.values()).sort(
      (a, b) => b.liquidityUsd - a.liquidityUsd
    );
    if (sorted.length === 0) {
      throw new TokenResolutionError(`Token $${query.ticker} was not found on Solana.`);
    }
    address = sorted[0].address;
    if (sorted.length > 1) {
      ambiguousCandidates.push(...sorted.slice(0, 5));
      resolutionNote = `Ticker $${query.ticker} matched ${sorted.length} Solana tokens; picked highest-liquidity pool token (${address}, $${Math.round(sorted[0].liquidityUsd).toLocaleString("en-US")} reserve).`;
    }
  }

  let tokenData: FetchedEvidence<TokenDataResponse>;
  try {
    tokenData = await client.getTokenData(address, "solana");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (detail.includes("429")) {
      throw new TokenResolutionError("CoinGecko rate limit reached. Please retry in a few seconds.");
    }
    throw new TokenResolutionError(`Solana token ${address} was not found in CoinGecko.`);
  }

  const [tokenInfo, topHolders, pools, trendingPools] = await Promise.all([
    safeFetch(() => client.getTokenInfo(address!, "solana")),
    safeFetch(() => client.getTopHolders(address!, "solana")),
    safeFetch(() => client.getTokenPools(address!, "solana")),
    options.includeTrending
      ? safeFetch(() => client.getTrendingPools("solana"))
      : Promise.resolve(null),
  ]);

  const attrs = tokenData.value.data.attributes;
  const coingeckoCoinId =
    attrs.coingecko_coin_id ||
    tokenInfo?.value.data.attributes.coingecko_coin_id ||
    null;

  const coinDetails = coingeckoCoinId
    ? await safeFetch(() => client.getCoinDetails(coingeckoCoinId))
    : null;

  const evidenceList: Array<FetchedEvidence<unknown>> = [
    ...extraEvidence,
    tokenData,
    ...(tokenInfo ? [tokenInfo] : []),
    ...(topHolders ? [topHolders] : []),
    ...(pools ? [pools] : []),
    ...(coinDetails ? [coinDetails] : []),
    ...(trendingPools ? [trendingPools] : []),
  ];

  let totalPaidUsd = 0;
  const paymentTxs: string[] = [];
  for (const ev of evidenceList) {
    if (ev.paidUsd) totalPaidUsd += ev.paidUsd;
    if (ev.paymentTx) paymentTxs.push(ev.paymentTx);
  }

  return {
    address,
    symbol: attrs.symbol || query.ticker || "UNKNOWN",
    name: attrs.name || attrs.symbol || address,
    coingeckoCoinId,
    resolutionNote,
    ambiguousCandidates,
    evidenceList,
    tokenData,
    tokenInfo,
    topHolders,
    pools,
    coinDetails,
    trendingPools,
    totalPaidUsd,
    paymentTxs,
  };
}
