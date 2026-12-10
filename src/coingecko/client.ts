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
import { captureError } from "../observability.js";
import { BudgetExceededError } from "../solana/budget.js";

export interface X402PaymentHandler {
  payAndRetry(params: {
    url: string;
    challengeResponse: Response;
    fetchFn: typeof fetch;
  }): Promise<{ response: Response; paidUsd: number; paymentTx: string }>;
}

export interface CoinGeckoClientOptions {
  mode: CoinGeckoMode;
  x402Enabled?: boolean;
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
  /** CoinGecko's own status.error_code from the response body, when it sent one. */
  readonly errorCode?: number;
  constructor(message: string, status: number, url: string, errorCode?: number) {
    super(message);
    this.name = "CoinGeckoApiError";
    this.status = status;
    this.url = url;
    this.errorCode = errorCode;
  }
}

/** CoinGecko's answer to a Demo key sent to the Pro root URL ("Wrong key type"). */
export const WRONG_KEY_TYPE_PRO_ROOT = 10010;

/** A paid x402 request that failed after the payment was signed. Never retried. */
export class X402PaymentError extends CoinGeckoApiError {
  constructor(message: string, url: string) {
    super(message, 402, url);
    this.name = "X402PaymentError";
  }
}

export function isX402SupportedPath(v3Path: string): boolean {
  const pathOnly = v3Path.split("?")[0];
  return (
    pathOnly === "/simple/price" ||
    /^\/onchain\/simple\/networks\/[^/]+\/token_price\/[^/]+$/.test(pathOnly) ||
    pathOnly === "/onchain/search/pools" ||
    /^\/onchain\/networks\/[^/]+\/trending_pools$/.test(pathOnly) ||
    /^\/onchain\/networks\/[^/]+\/tokens\/[^/]+$/.test(pathOnly)
  );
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
  private readonly x402Enabled: boolean;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly x402Handler?: X402PaymentHandler;

  constructor(options: CoinGeckoClientOptions) {
    this.mode = options.mode;
    this.demoKey = options.mode === "demo";
    this.x402Enabled = Boolean(options.x402Enabled);
    this.apiKey = (options.apiKey || "").trim();
    this.fetchFn = options.fetchFn || ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 12_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.baseDelayMs = options.baseDelayMs ?? 300;
    this.sleepFn =
      options.sleepFn || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.x402Handler = options.x402Handler;
  }

  /** Set after a payment fails, so the rest of the check uses the API key instead of paying. */
  private x402Stopped = false;

  /** Set when CoinGecko says the key is a Demo key (or the mode says so): api.coingecko.com from then on. */
  private demoKey = false;

  private resolveUrlAndHeaders(
    v3Path: string
  ): { url: string; headers: Record<string, string>; effectiveMode: CoinGeckoMode } {
    if ((this.mode === "x402" || this.x402Enabled) && !this.x402Stopped && isX402SupportedPath(v3Path)) {
      // Never send API keys on x402 calls
      return {
        url: `https://pro-api.coingecko.com/api/v3/x402${v3Path}`,
        headers: { Accept: "application/json" },
        effectiveMode: "x402",
      };
    }

    if (this.demoKey && this.apiKey) {
      return {
        url: `https://api.coingecko.com/api/v3${v3Path}`,
        headers: {
          "x-cg-demo-api-key": this.apiKey,
          Accept: "application/json",
        },
        effectiveMode: "demo",
      };
    }

    if ((this.mode === "pro" || this.mode === "x402" || this.x402Enabled) && this.apiKey) {
      return {
        url: `https://pro-api.coingecko.com/api/v3${v3Path}`,
        headers: {
          "x-cg-pro-api-key": this.apiKey,
          Accept: "application/json",
        },
        effectiveMode: "pro",
      };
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
    try {
      return await this.requestRouted<T>(v3Path);
    } catch (err) {
      // A free Demo key configured as "pro": CoinGecko names the problem (error 10010), so the
      // rest of this client uses the Demo root URL and header instead of failing every request.
      if (err instanceof CoinGeckoApiError && err.errorCode === WRONG_KEY_TYPE_PRO_ROOT && !this.demoKey && this.apiKey) {
        this.demoKey = true;
        return this.requestRouted<T>(v3Path);
      }
      throw err;
    }
  }

  private async requestRouted<T>(v3Path: string): Promise<FetchedEvidence<T>> {
    const target = this.resolveUrlAndHeaders(v3Path);
    if (target.effectiveMode !== "x402" || !this.apiKey) {
      return this.requestFrom<T>(target);
    }
    try {
      return await this.requestFrom<T>(target);
    } catch (err) {
      if (!(err instanceof X402PaymentError || err instanceof BudgetExceededError)) throw err;
      // The wallet could not pay (empty, over budget, or the paid request failed): the check
      // still finishes with the API key, and no further payment is tried by this client.
      captureError(err, "coingecko/client.ts:x402-fallback", "warning");
      this.x402Stopped = true;
      return this.requestFrom<T>(this.resolveUrlAndHeaders(v3Path));
    }
  }

  private async requestFrom<T>(target: {
    url: string;
    headers: Record<string, string>;
    effectiveMode: CoinGeckoMode;
  }): Promise<FetchedEvidence<T>> {
    const { url, headers, effectiveMode } = target;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchFn(url, {
          method: "GET",
          headers,
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (res.status === 402 && effectiveMode === "x402" && this.x402Handler) {
          // Once a payment has been signed it may already be settled, so nothing after this
          // point is retried: a retry would pay again for the same data.
          let paid: Awaited<ReturnType<X402PaymentHandler["payAndRetry"]>>;
          let raw: string;
          let value: T;
          try {
            paid = await this.x402Handler.payAndRetry({
              url,
              challengeResponse: res,
              fetchFn: this.fetchFn,
            });
            if (!paid.response.ok) {
              // Keep the seller's own answer: on 6 Dec one paid request came back 400 with no
              // payment-response header and the status alone did not say why.
              const detail = (await paid.response.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 300);
              throw new Error(`HTTP ${paid.response.status}${detail ? `: ${detail}` : ""}`);
            }
            raw = await paid.response.text();
            value = JSON.parse(raw) as T;
          } catch (payErr) {
            if (payErr instanceof BudgetExceededError) throw payErr;
            const reason = payErr instanceof Error ? payErr.message : String(payErr);
            throw new X402PaymentError(`x402 paid request did not complete: ${reason}`, url);
          }
          return {
            value,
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
          const body = await res.text().catch(() => "");
          let errorCode: number | undefined;
          try {
            const code = (JSON.parse(body) as { status?: { error_code?: unknown } })?.status?.error_code;
            if (typeof code === "number") errorCode = code;
          } catch {
            // not JSON: keep the HTTP status only
          }
          throw new CoinGeckoApiError(
            `CoinGecko HTTP ${res.status}${errorCode !== undefined ? ` (error ${errorCode})` : ""}`,
            res.status,
            url,
            errorCode
          );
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
        captureError(err, "coingecko/client.ts:196", "warning");
        if (err instanceof X402PaymentError || err instanceof BudgetExceededError) {
          throw err;
        }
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
