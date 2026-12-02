# Demo Script (3 minutes)

## 0:00 – 0:10 | Hook
Show a typical Solana token post claiming huge 24h gains, locked LP, low top-10 concentration, and renounced mint authority. Explain that community mods and traders need proof in seconds, not spreadsheets.

## 0:10 – 0:45 | The Wow Moment
1. Open Receipts (`http://localhost:8787`), click **Load sample post**, and click **Verify claims**.
2. Point out the live progress steps (`Found 6 claims...`, `Checking CoinGecko pools, holders, and security info...`).
3. Highlight the verdicts: `TRUE` for liquidity and mint authority, `FALSE` for top-10 holder concentration and 24h price change, `UNVERIFIABLE` for LP lock (with plain reason).
4. Click **Inspect receipt #1** to show the exact CoinGecko URL, fetch timestamp, and SHA-256 digest.

## 0:45 – 1:45 | On-chain Proof & Share Page
1. Click **Share receipt `/r/<id>`** to open the permanent receipt page.
2. Point out the Solana cost / Memo seal line (`receipts:v1:<id>:<sha256>`).
3. Click **Verify SHA-256 in browser** to recompute the canonical JSON hash locally via `crypto.subtle.digest` and verify it matches the bundle and memo.

## 1:45 – 2:30 | Autonomous Group Bot & Edge Cases
1. Show `src/telegram/bot.ts` test/webhook flow: quiet on casual messages, instant compact reply with `/r/<id>` link when claims appear, `/off`, `/on`, `/budget` admin commands.
2. Explain deterministic edge cases: period-mismatch (`MISLEADING`), null authority fields on Pump.fun tokens (`UNVERIFIABLE`), and prompt-injection filtering.

## 2:30 – 3:00 | Close
Summarize: Data by CoinGecko API (Pro + x402 SVM), deterministic verification, canonical SHA-256 bundles sealed on Solana.
