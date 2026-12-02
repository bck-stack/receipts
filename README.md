# Receipts

Receipts verifies crypto token claims from any X or Telegram post against live CoinGecko data, returning a deterministic verdict (`TRUE`, `FALSE`, `MISLEADING`, `UNVERIFIABLE`) per claim, raw API receipts with SHA-256 hashes, and an on-chain Solana Memo seal.

Live app: pending deployment (run locally with `npm run dev`).

## Quick start

```bash
npm install
cp .env.example .env
npm test
npm run dev
```

Open `http://localhost:8787`, paste a token post or click **Load sample post**, and click **Verify claims**.

## How Coingecko API is used

Receipts connects to CoinGecko behind a unified three-mode client (`src/coingecko/client.ts`):
- `pro` (Analyst API key via `x-cg-pro-api-key`)
- `x402` (keyless pay-per-request via `/api/v3/x402/...` paid in USDC on Solana)
- `public` (GeckoTerminal public fallback for local development)

Endpoints queried on network `solana`:
- `/onchain/networks/solana/tokens/{address}` and `/info` (price, FDV, market cap, liquidity, holders distribution, `mint_authority`, `freeze_authority`)
- `/onchain/networks/solana/tokens/{address}/top_holders` and `/pools` (top holder percentages, pool reserves, 5m/15m/1h/6h/24h price changes, pool creation timestamp)
- `/onchain/networks/solana/trending_pools` and `/onchain/search/pools` (trending status and ticker disambiguation)
- `/coins/{id}` (CEX exchange tickers, ATH, 7d/30d change)

Every API response is hashed with SHA-256 and stored verbatim inside the evidence bundle. Data by CoinGecko API.

## How Solana is used

1. **x402 Data Payments**: When `COINGECKO_API_MODE=x402`, the agent wallet (`src/solana/x402.ts`) responds to CoinGecko HTTP `402` challenges by signing a Solana USDC payment within strict per-check (`$0.05`) and daily (`$1.00`) caps (`src/solana/budget.ts`).
2. **Evidence Seal**: After checking claims, the agent submits a Solana Memo instruction (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) containing `receipts:v1:<id>:<sha256>` (`src/solana/memo.ts`). Any share page (`/r/<id>`) lets visitors recompute the canonical SHA-256 hash in the browser and compare it against the on-chain memo.

## Project layout

- `src/coingecko/` — three-mode CoinGecko client with retries, timeouts, and SHA-256 hashing
- `src/claims/` — 17-type claim taxonomy, regex pre-pass, and prompt-injection-safe extractor
- `src/checker/` — deterministic verdict engine, tolerances config, token resolver, grounded summarizer
- `src/bundle/` — canonical JSON serializer, SHA-256 bundler, KV/memory store
- `src/solana/` — keypair loader, x402 USDC budget tracker and payer, Memo seal & verification
- `src/web/` — accessible web interface, share receipt page, and OG SVG renderer
- `src/telegram/` — group monitoring webhook with admin commands (`/on`, `/off`, `/budget`) and rate limiting

## Screenshots

- [Home page](docs/screenshots/home-desktop.png)
- [Share receipt page](docs/screenshots/receipt-desktop.png)
- [Mobile view](docs/screenshots/home-mobile.png)
