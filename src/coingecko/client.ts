import type {
  CoinDetailsResponse,
  CoinGeckoMode,
  FetchedEvidence,
  MarketChartResponse,
  PoolsResponse,
  SearchCoinsResponse,
  SimplePriceResponse,
  SimpleTokenPriceResponse,
  TokenDataResponse,
  TokenInfoResponse,
  TopHoldersResponse,
} from "./types.js";

export interface X402PaymentHandler {
  payAndRetry(params: {
    url: string;
    challengeResponse: Response;
    fetchFn: typeof fetch;
  }): Promise<{ response: Response; paidUsd: number; paymentTx: string }>;
}

export interface CoinGeckoClientOptions {
  mode: CoinGeckoMode;
  apiKey?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  baseDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  x402Handler?: X402PaymentHandler;
}

export class CoinGeckoApiError extends Error {
  readonly status: number;
  readonly url: string;
  constructor(message: string, status: number, url: string) {
    super(message);
    this.name = "CoinGeckoApiError";
    this.status = status;
    this.url = url;
  }
}

const X402_SUPPORTED_PREFIXES = [
  "/simple/price",
  "/onchain/simple/networks/",
  "/onchain/search/pools",
  "/onchain/networks/",
];

function isX402SupportedPath(path: string): boolean {
  if (path.includes("/top_holders") || path.endsWith("/info") || path.includes("/pools?")) {
    return path.includes("/trending_pools") || path.includes("/search/pools");
  }
  return X402_SUPPORTED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export class CoinGeckoClient {
  private readonly mode: CoinGeckoMode;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly x402Handler?: X402PaymentHandler;

  constructor(options: CoinGeckoClientOptions) {
    this.mode = options.mode;
    this.apiKey = (options.apiKey || "").trim();
    this.fetchFn = options.fetchFn || ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 12_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 300;
    this.sleepFn =
      options.sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.x402Handler = options.x402Handler;
  }

  private resolveUrlAndHeaders(
    v3Path: string
  ): { url: string; headers: Record<string, string>; effectiveMode: CoinGeckoMode } {
    if (this.mode === "pro" && this.apiKey) {
      return {
        url: `https://pro-api.coingecko.com/api/v3${v3Path}`,
        headers: {
          "x-cg-pro-api-key": this.apiKey,
          Accept: "application/json",
        },
        effectiveMode: "pro",
      };
    }

    if (this.mode === "x402") {
      if (isX402SupportedPath(v3Path)) {
        // Never send API keys on x402 calls
        return {
          url: `https://pro-api.coingecko.com/api/v3/x402${v3Path}`,
          headers: { Accept: "application/json" },
          effectiveMode: "x402",
        };
      }
      if (this.apiKey) {
        return {
          url: `https://pro-api.coingecko.com/api/v3${v3Path}`,
          headers: {
            "x-cg-pro-api-key": this.apiKey,
            Accept: "application/json",
          },
          effectiveMode: "pro",
        };
      }
    }

    if (v3Path.startsWith("/onchain/")) {
      const gtPath = v3Path.replace(/^\/onchain/, "");
      return {
        url: `https://api.geckoterminal.com/api/v2${gtPath}`,
        headers: { Accept: "application/json" },
        effectiveMode: "public",
      };
    }

    return {
      url: `https://api.coingecko.com/api/v3${v3Path}`,
      headers: { Accept: "application/json" },
      effectiveMode: "public",
    };
  }

  async request<T>(v3Path: string): Promise<FetchedEvidence<T>> {
    const { url, headers, effectiveMode } = this.resolveUrlAndHeaders(v3Path);
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchFn(url, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (res.status === 402 && effectiveMode === "x402" && this.x402Handler) {
          const paid = await this.x402Handler.payAndRetry({
            url,
            challengeResponse: res,
            fetchFn: this.fetchFn,
          });
          if (!paid.response.ok) {
            throw new CoinGeckoApiError(
              `x402 payment retry failed with HTTP ${paid.response.status}`,
              paid.response.status,
              url
            );
          }
          const raw = await paid.response.text();
          return {
            value: JSON.parse(raw) as T,
            raw,
            url,
            fetchedAt: new Date().toISOString(),
            sha256: await sha256Hex(raw),
            mode: "x402",
            paidUsd: paid.paidUsd,
            paymentTx: paid.paymentTx,
          };
        }

        if (res.status === 429 || res.status >= 500) {
          if (attempt < this.maxRetries) {
            const retryAfter = Number(res.headers.get("retry-after"));
            const backoff = Number.isFinite(retryAfter) && retryAfter > 0
              ? retryAfter * 1000
              : this.baseDelayMs * Math.pow(2, attempt);
            await this.sleepFn(backoff);
            continue;
          }
          throw new CoinGeckoApiError(
            `CoinGecko HTTP ${res.status} after ${attempt + 1} attempts`,
            res.status,
            url
          );
        }

        if (!res.ok) {
          throw new CoinGeckoApiError(`CoinGecko HTTP ${res.status}`, res.status, url);
        }

        const raw = await res.text();
        const value = JSON.parse(raw) as T;
        return {
          value,
          raw,
          url,
          fetchedAt: new Date().toISOString(),
          sha256: await sha256Hex(raw),
          mode: effectiveMode,
        };
      } catch (err) {
        if (err instanceof CoinGeckoApiError && err.status < 500 && err.status !== 429) {
          throw err;
        }
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < this.maxRetries) {
          await this.sleepFn(this.baseDelayMs * Math.pow(2, attempt));
          continue;
        }
      }
    }

    throw lastError || new CoinGeckoApiError("Request failed", 0, url);
  }

  getTokenData(address: string, network = "solana"): Promise<FetchedEvidence<TokenDataResponse>> {
    return this.request<TokenDataResponse>(
      `/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}`
    );
  }

  getTokenInfo(address: string, network = "solana"): Promise<FetchedEvidence<TokenInfoResponse>> {
    return this.request<TokenInfoResponse>(
      `/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}/info`
    );
  }

  getTopHolders(address: string, network = "solana"): Promise<FetchedEvidence<TopHoldersResponse>> {
    return this.request<TopHoldersResponse>(
      `/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}/top_holders`
    );
  }

  getTokenPools(address: string, network = "solana"): Promise<FetchedEvidence<PoolsResponse>> {
    return this.request<PoolsResponse>(
      `/onchain/networks/${encodeURIComponent(network)}/tokens/${encodeURIComponent(address)}/pools?page=1`
    );
  }

  getSimpleTokenPrice(
    addresses: string[],
    network = "solana"
  ): Promise<FetchedEvidence<SimpleTokenPriceResponse>> {
    const joined = addresses.map((a) => encodeURIComponent(a)).join(",");
    return this.request<SimpleTokenPriceResponse>(
      `/onchain/simple/networks/${encodeURIComponent(network)}/token_price/${joined}?include_market_cap=true&include_24hr_vol=true&include_24hr_price_change=true`
    );
  }

  getTrendingPools(network = "solana"): Promise<FetchedEvidence<PoolsResponse>> {
    return this.request<PoolsResponse>(
      `/onchain/networks/${encodeURIComponent(network)}/trending_pools?page=1`
    );
  }

  searchPools(query: string, network = "solana"): Promise<FetchedEvidence<PoolsResponse>> {
    return this.request<PoolsResponse>(
      `/onchain/search/pools?query=${encodeURIComponent(query)}&network=${encodeURIComponent(network)}&page=1`
    );
  }

  searchCoins(query: string): Promise<FetchedEvidence<SearchCoinsResponse>> {
    return this.request<SearchCoinsResponse>(
      `/search?query=${encodeURIComponent(query)}`
    );
  }

  getCoinDetails(coinId: string): Promise<FetchedEvidence<CoinDetailsResponse>> {
    return this.request<CoinDetailsResponse>(
      `/coins/${encodeURIComponent(coinId)}?localization=false&tickers=true&market_data=true&community_data=false&developer_data=false`
    );
  }

  getCoinMarketChart(
    coinId: string,
    days = 1
  ): Promise<FetchedEvidence<MarketChartResponse>> {
    return this.request<MarketChartResponse>(
      `/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=${days}`
    );
  }

  getSimplePrice(coinIds: string[]): Promise<FetchedEvidence<SimplePriceResponse>> {
    const ids = coinIds.map((id) => encodeURIComponent(id)).join(",");
    return this.request<SimplePriceResponse>(
      `/simple/price?ids=${ids}&vs_currencies=usd&include_market_cap=true&include_24hr_vol=true&include_24hr_change=true`
    );
  }
}
