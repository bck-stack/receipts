/** "pro": paid key on pro-api.coingecko.com; "demo": free Demo key on api.coingecko.com. */
export type CoinGeckoMode = "pro" | "demo" | "x402" | "public";

export interface FetchedEvidence<T> {
  value: T;
  raw: string;
  url: string;
  fetchedAt: string;
  sha256: string;
  mode: CoinGeckoMode;
  paidUsd?: number;
  paymentTx?: string;
}

export interface TokenAttributes {
  address: string;
  name: string;
  symbol: string;
  decimals?: number;
  image_url?: string | null;
  coingecko_coin_id?: string | null;
  total_supply?: string | null;
  normalized_total_supply?: string | null;
  price_usd?: string | null;
  fdv_usd?: string | null;
  total_reserve_in_usd?: string | null;
  volume_usd?: { h24?: string | null } | null;
  market_cap_usd?: string | null;
}

export interface TokenDataResponse {
  data: {
    id: string;
    type: string;
    attributes: TokenAttributes;
    relationships?: {
      top_pools?: { data: Array<{ id: string; type: string }> };
    };
  };
}

export interface TokenInfoAttributes {
  address: string;
  name: string;
  symbol: string;
  coingecko_coin_id?: string | null;
  gt_score?: number | null;
  gt_verified?: boolean | null;
  holders?: {
    count?: number | null;
    distribution_percentage?: {
      top_10?: string | null;
      "11_20"?: string | null;
      "21_40"?: string | null;
      rest?: string | null;
    } | null;
    last_updated?: string | null;
  } | null;
  mint_authority?: string | null;
  freeze_authority?: string | null;
  is_honeypot?: string | null;
  developer_holding_percentage?: string | null;
  launchpad_details?: {
    graduation_percentage?: number | null;
    completed?: boolean | null;
    completed_at?: string | null;
  } | null;
}

export interface TokenInfoResponse {
  data: {
    id: string;
    type: string;
    attributes: TokenInfoAttributes;
  };
}

export interface TopHoldersResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      last_updated_at?: string | null;
      holders: Array<{
        rank: number;
        address: string;
        label?: string | null;
        amount: string;
        percentage: string;
        value?: string | null;
      }>;
    };
  };
}

export interface PoolAttributes {
  address: string;
  name: string;
  pool_created_at?: string | null;
  base_token_price_usd?: string | null;
  fdv_usd?: string | null;
  market_cap_usd?: string | null;
  reserve_in_usd?: string | null;
  price_change_percentage?: Record<string, string | undefined>;
  volume_usd?: Record<string, string | undefined>;
  transactions?: Record<
    string,
    { buys?: number; sells?: number; buyers?: number; sellers?: number } | undefined
  >;
}

export interface PoolItem {
  id: string;
  type: string;
  attributes: PoolAttributes;
  relationships?: {
    dex?: { data?: { id: string } };
    base_token?: { data?: { id: string } };
    quote_token?: { data?: { id: string } };
  };
}

export interface PoolsResponse {
  data: PoolItem[];
}

export interface SimpleTokenPriceResponse {
  data: {
    id: string;
    type: string;
    attributes: {
      token_prices: Record<string, string | null>;
      market_cap_usd?: Record<string, string | null>;
      h24_volume_usd?: Record<string, string | null>;
      h24_price_change_percentage?: Record<string, string | null>;
    };
  };
}

export interface SearchCoinsResponse {
  coins: Array<{
    id: string;
    name: string;
    symbol: string;
    market_cap_rank?: number | null;
    thumb?: string;
  }>;
}

export interface CoinDetailsResponse {
  id: string;
  symbol: string;
  name: string;
  asset_platform_id?: string | null;
  platforms?: Record<string, string>;
  market_cap_rank?: number | null;
  market_data?: {
    current_price?: Record<string, number>;
    ath?: Record<string, number>;
    ath_change_percentage?: Record<string, number>;
    ath_date?: Record<string, string>;
    market_cap?: Record<string, number>;
    fully_diluted_valuation?: Record<string, number>;
    total_volume?: Record<string, number>;
    price_change_percentage_24h?: number | null;
    price_change_percentage_7d?: number | null;
    price_change_percentage_30d?: number | null;
  };
  tickers?: Array<{
    base: string;
    target: string;
    market: { name: string; identifier: string };
    converted_volume?: { usd?: number };
    trust_score?: string | null;
  }>;
}

export interface MarketChartResponse {
  prices: Array<[number, number]>;
  market_caps?: Array<[number, number]>;
  total_volumes?: Array<[number, number]>;
}

export interface SimplePriceResponse {
  [coinId: string]: {
    usd?: number;
    usd_market_cap?: number;
    usd_24h_vol?: number;
    usd_24h_change?: number;
  };
}
