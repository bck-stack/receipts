# Architecture

Receipts separates language-model text processing from deterministic verification so no verdict or numeric figure is ever invented.

```mermaid
flowchart LR
  User["Web / Telegram Input"] --> Pre["Regex Pre-pass & Injection Filter"]
  Pre --> Ext["Claim Extractor (Schema + Optional LLM)"]
  Ext --> Res["Token Resolver (CoinGecko Pro / x402 / Public)"]
  Res --> Pay["Solana x402 Payer (Per-check & Daily Caps)"]
  Res --> Ver["Deterministic Verdict Engine"]
  Ver --> Sum["Grounded 1-Line Summary (Post-checked)"]
  Sum --> Bun["Canonical JSON + SHA-256 Bundle"]
  Bun --> Memo["Solana Memo Seal (MemoSq4...)"]
  Bun --> Share["Share Page /r/<id> + OG SVG"]
```

## Production hosting

The code is a Cloudflare Worker and runs unchanged under `wrangler dev` for anyone reproducing it. The public site at [receipts-check.vercel.app](https://receipts-check.vercel.app) runs the same handler on Vercel:

- [`vercel/entry.ts`](../vercel/entry.ts) turns Vercel's Node.js request into the Worker's `fetch(Request)` call and streams the response back (the check page uses a streamed response).
- [`vercel/kv.ts`](../vercel/kv.ts) stores receipts in a Turso (libSQL) table with the two Workers KV calls the store uses (`get`, `put`), and implements the check limiter (six checks per connection per minute) on a second table. The connection address comes from Vercel's `x-real-ip`; a client-sent `cf-connecting-ip` is discarded.
- [`vercel/build.mjs`](../vercel/build.mjs) bundles everything with esbuild; [`vercel/migrate.mjs`](../vercel/migrate.mjs) creates the two tables.
- The Telegram webhook points at `/api/telegram/webhook` and is protected by `TELEGRAM_WEBHOOK_SECRET`.

## Design guarantees

- **No LLM verdicts**: `src/checker/verdict.ts` evaluates every claim mathematically against CoinGecko payloads using `src/checker/tolerances.ts`.
- **Grounded summaries**: `src/checker/summarizer.ts` asks the model for one sentence only on numeric claims, checks every digit against the evidence pool, requires both the claimed and the observed number to appear (`keepsComparison`), and falls back to the deterministic reason otherwise. Yes/no claims (listings, authorities, trending) and `Can't check` verdicts always use the deterministic sentence.
- **Capped public spending**: `src/solana/allowance.ts` keeps two per-day counters next to the receipts: USDC spent on x402 and mainnet seals sent. A public check pays only while today's USDC allowance has room for a whole check (the per-check budget), and records every payment it signed, even if the check fails afterwards. A seal goes to mainnet while the seal counter is under its cap and falls back to `SOLANA_RPC_URL` if the cap is reached or the mainnet send fails.
- **A payment is never made twice**: once a payment is signed, the paid request has a 30 s timeout and is not retried (`src/solana/x402.ts`, `src/coingecko/client.ts`). If the wallet cannot pay, the client finishes the check with the API key and stops trying to pay for the rest of it.
- **Verifiable receipts**: `src/bundle/canonical.ts` sorts keys recursively before SHA-256 hashing, allowing identical verification in the Worker (`/api/r/<id>/verify`) and the browser.
