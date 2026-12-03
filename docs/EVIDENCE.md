# Evidence & Reproducibility Log

Every verification output and number shown by **Receipts** is produced by real CoinGecko Pro / GeckoTerminal responses, real OpenRouter extraction runs, or real Solana RPC transaction simulations.

## Recorded CoinGecko API Fixtures (`fixtures/`)

All 24 JSON API fixtures under `fixtures/` preserve their exact `request_url` and UTC `recorded_at` timestamp (recorded **2026-12-02** across 5 Solana tokens: `JUP`, `BONK`, `WIF`, `BUFFETT`, and new pool `Hikigaeru`):

| Group | Example Request URLs | Recorded At (UTC) |
| --- | --- | --- |
| Token & Pool endpoints (`pro_jup_token.json`, `gecko_mid_bonk_token.json`, `gecko_mid_wif_pools.json`, etc.) | `https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/{address}` & `/pools` | `2026-12-02T18:07:53Z` – `18:09:19Z` |
| Security & Top Holders (`pro_jup_info.json`, `pro_jup_holders.json`, `pro_mid_bonk_info.json`, `pro_small_buffett_holders.json`) | `.../tokens/{address}/info` & `/top_holders` | `2026-12-02T18:07:55Z` – `18:09:18Z` |
| Coin Tickers, ATH & Trending (`pro_jup_coin.json`, `pro_trending_pools.json`, `pro_simple_price.json`, `pro_search_jup.json`) | `.../coins/jupiter-exchange-solana`, `/onchain/networks/solana/trending_pools` | `2026-12-02T18:07:55Z` – `18:09:19Z` |
| Extraction Benchmark (`fixtures/posts/samples.json`) | `45` labeled synthetic crypto post test cases (`post-01`..`post-45`, including 10 held-out posts) | `2026-12-02` |

## Reproducing Every Reported Metric

1. **Full offline unit & integration test suite (no API keys required):**
   ```bash
   npm run typecheck && npm test
   ```
2. **LLM extraction accuracy (`44/45` exact posts live, `9/10` held-out, `34/45` offline deterministic fallback, `docs/EVAL.md`):**
   ```bash
   npm run eval
   ```
3. **CoinGecko x402 v2 payment construction + simulation (`src/solana/x402.ts`):**
   ```bash
   npx tsx scripts/x402-smoke.ts
   ```
4. **Solana Memo seal devnet & mainnet `simulateTransaction` verification (`src/solana/memo.ts`):**
   ```bash
   npx tsx scripts/seal-mainnet-smoke.ts
   ```
5. **All 17 claim types + live `$BONK`/`$WIF` ticker disambiguation (`docs/CLAIMS.md`):**
   Verified live against CoinGecko Pro on `2026-12-02`; inspect locally with `npm run dev` + **Try an example**.
