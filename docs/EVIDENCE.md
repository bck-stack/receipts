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

## Mainnet run (3 Dec 2026, UTC)

The agent wallet was funded with 0.50 USDC and 0.003 SOL. CoinGecko's facilitator pays the network fee for each x402 payment (fee payer `D6ZhtNQ5nT9ZnTHUbqXZsTx5MH2rPFiBBggX4hY1WePM`), so the SOL only pays for Memo seals.

| What | Transaction | Result |
| --- | --- | --- |
| `scripts/x402-smoke.ts --send` (JUP token price) | [`234b63j1…`](https://solscan.io/tx/234b63j1DuMp6AaqQH4L88xG437tdxNevrfbZJYYDVg4PAMNhTNp4ULPXet7ZeAqRJ6Ky8SBHm6as89wA6tQtMYc) | 0.005 USDC to CoinGecko, data returned |
| Full check, `x402` mode: pool search | [`3aaY7PVC…`](https://solscan.io/tx/3aaY7PVCzibuXqSbyEWKZi69T1bgEc9BAB22FvNR5RMvveyAFv88kGVd7NkpArncB186vC4Y4RhAS1jwM52Mowno) | 0.005 USDC |
| Full check, `x402` mode: token data | [`26JY9iSk…`](https://solscan.io/tx/26JY9iSkkWFoXGSuon2YGfFMrvoB3FjBJgbrehd15v9rwpSuXxhc3to9ftqEf43FU8HQAzgXBMnQdT5Ynhrhp2km) | 0.005 USDC |
| Mainnet Memo seal of the receipt | [`3ZB8R2B4…`](https://solscan.io/tx/3ZB8R2B4un3qrgSZTo23kVSWTfEGTPQs564PZ7MfnQFdGbjtcscUixzwxte5BAkgzenqh6b2h6ESGuWnoJCmP5Pj) | memo `receipts:v1:rcpt_8458cfb732:9a16a8fc…` |

The receipt is public at <https://receipts-check.vercel.app/r/rcpt_8458cfb732> ($WIF: 2 of 4 claims false, liquidity $2.64M against a claimed $50M, top 10 wallets 45.23% against a claimed 20%). The whole check took 9.6 s. Check it yourself:

```bash
npm run verify -- https://receipts-check.vercel.app/r/rcpt_8458cfb732
# hashValid: true, memoMatchesBundle: true, dataCostUsd: 0.01, paidCount: 2, onChain.status: matched
```

One earlier attempt the same evening paid for the pool search (0.005 USDC) and then waited forever on the next paid response. That run found two faults, both fixed with tests in `tests/coingecko.test.ts`: the paid request had no timeout, and a failed paid request was retried, which can pay twice. A paid request now times out after 30 s and is never retried. Total spent on the mainnet run: 0.02 USDC.

## Public checks on mainnet (from 3 Dec 2026, 22:2x UTC)

The live site now spends from the agent wallet for real visitors, under daily caps ($0.10 of x402 data and 40 mainnet seals per UTC day, `tests/public_spend_caps.test.ts`). First public check after the switch: <https://receipts-check.vercel.app/r/rcpt_18dccade69> ($BONK), two x402 payments ([`3Un5NQdY…`](https://solscan.io/tx/3Un5NQdYMZiXbKBTBc3LFfvFjy9tQ7NmijAUzcx5YPZQM4dNqeNtgQmuybiNmTvJbwPT4KAsHJGLqTvSWsZCYDfp), [`4h5KE5Yc…`](https://solscan.io/tx/4h5KE5YcMczhhgAvWh6xijsMx3BWY8wwtWWw4FZZC2XyqZyqTW8Js1iB9h6cikEyBXP6WRsBbs5tCoJgd91ZouaA)) and a mainnet seal ([`39UvhZ8Y…`](https://solscan.io/tx/39UvhZ8Y8gVVdF6Fohfq7X7yS74KvZtQSb9hy1Uo4uJ1K99KhXf26hWayird8c4SUWzKrP429yLuzJ9jGjhLZfaE)); `npm run verify` reports `matched`.
