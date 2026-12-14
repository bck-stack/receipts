# Receipts

[![CI](https://github.com/bck-stack/receipts/actions/workflows/ci.yml/badge.svg)](https://github.com/bck-stack/receipts/actions/workflows/ci.yml)

Token posts on X and Telegram are full of numbers nobody checks: "liquidity $5M", "top 10 wallets hold under 5%", "up 300% today". Paste one into Receipts and every claim comes back checked against live CoinGecko data, with the claimed and the real number side by side and a receipt anyone can verify on Solana.

![A checked post: claimed vs. actual for each claim, with the CoinGecko data and the Solana seal behind it](docs/screenshots/receipt-desktop.png)

**For the judges**

- Receipts fact-checks Solana token claims from any X or Telegram post (paste the text, or just the X post's link) against live CoinGecko data, returning `Claimed` vs `Actually` cards (`TRUE`, `FALSE`, `MISLEADING`, `Can't check`) in plain English.
- Every API payload is canonically hashed (`SHA-256`), rendered as a `1200x630` PNG share card (`/r/<id>/card.png`) and sealed with a Solana Memo instruction. In `x402` mode the agent pays CoinGecko per request in USDC on Solana mainnet through the official x402 v2 protocol (`@x402/svm`). [Paid, mainnet-sealed example receipt](https://receipts-check.vercel.app/r/rcpt_8458cfb732): two `$0.005` x402 payments to CoinGecko and a mainnet Memo seal, checked end to end with `npm run verify`. The public site does the same for real visitors: each UTC day the first checks pay CoinGecko with x402 (up to $0.10 a day) and the first 40 receipts are sealed on mainnet; after that, or whenever the wallet cannot pay, a check falls back to the Analyst API key and a devnet seal, so the site never breaks and a visitor can never drain the wallet.
- Live OpenRouter structured extraction (`OPENROUTER_MODEL`, Gemini 2.5 Flash-Lite) scored `44/45` exact posts (`9/10` on held-out, `1.000` claim precision, injection-safe) on my benchmark; all 17 claim types and `$BONK`/`$WIF` ticker disambiguation are live-verified against CoinGecko Pro.
- **Live link:** [receipts-check.vercel.app](https://receipts-check.vercel.app) · Telegram bot: [@Receipts_2027_bot](https://t.me/Receipts_2027_bot) (send it a post or an X post link, or add it to a group and reply with `/check`).
- **Public registry:** [receipts-check.vercel.app/recent](https://receipts-check.vercel.app/recent) lists every public check with the week's totals, the tokens with the most wrong claims, and each receipt's Solana transaction.
- Every judging criterion with its evidence on one page: [`docs/JUDGES.md`](docs/JUDGES.md).
- **Try it in a group:** the public demo group [t.me/receipts_check](https://t.me/receipts_check) has the bot as a member; paste a claim about a Solana token and reply to it with `/check` to get the verdict card and a receipt sealed on Solana.
- **Acts on its own:** every 15 minutes Receipts reads public Telegram call channels (`SolTrending`, `SIGNALCALLS`) through their web preview, picks the newest post that names a Solana token (in its text or in its Jupiter / pump.fun / Birdeye / Solscan links) and makes a checkable claim, checks it, seals the receipt and posts the verdict with a link to the post in [t.me/receipts_check](https://t.me/receipts_check). Buy-alert lines (`Position +14%` is one buyer's position, not the token's move) and link bars are dropped first; a check where CoinGecko cannot settle any claim is not sealed or posted; a token is checked at most once a day, and at most 12 checks a day, spread over the day ([`src/watch/`](src/watch/)). The newest of these checks is shown on the home page with its age, and the [channel report card](https://receipts-check.vercel.app/channels) adds them up per channel: how many checkable claims held up, how many were misleading or false, with every row linked to its sealed receipt. A check I got wrong is listed there as withdrawn, with its published correction, and is not counted against the channel.
- **Audits "x17 call" brags:** call trackers such as [t.me/spydefi](https://t.me/spydefi) post achievements for many callers ("@caller made a x17 call: $9.3K ➡️ $160K"). On the same 15-minute run Receipts opens the caller's original post (the achievement's "View Call" link), takes the token and the time, and checks both numbers against CoinGecko's on-chain price history ([`src/calls/`](src/calls/)): the claimed entry against the price range of the 1-minute candle that holds the call, the claimed peak against the highest market cap after it, then what holding from the call gives today, because a peak is not what a follower takes home. A call posted before any pool traded is "can't check" for the entry and never counted against the caller. Each audit is sealed and posted like a channel check, and the [caller report card](https://receipts-check.vercel.app/channels) adds them up per caller. First live example: SIGNALCALLS' "$705K ➡️ $3.1M" on ALM held up on both numbers (call candle $705.9K–$761.0K, peak $3.23M), and holding from the call was x1.21 the day after. Try one by hand: `npx tsx --env-file=.env scripts/call-audit.ts https://t.me/SIGNALCALLS/38471`.
- **What a brag is worth (the finding):** Receipts walked back through every brag the tracker posted from 17 Nov 2026 and audited each caller's call once; the live watch keeps adding new ones. As of 14 Dec 2026 (04:37 UTC): **1,529 brags by 276 callers**, 1,135 of them on Solana tokens, each a receipt ([`/channels`](https://receipts-check.vercel.app/channels#findings), data in [`/api/channels`](https://receipts-check.vercel.app/api/channels)). The numbers in the brags are true: entries held up 97% (1,361/1,396) and peaks 98% (1,501/1,529) — 98% overall — and the median brag (x4) is close to the measured peak from the call (x4.5). What a follower takes home is another matter: bought at the call and still held at the audit, the median position is at **x0.14**, and **75%** (1,051/1,395) are below their entry. The same report lists **calls posted word for word by different callers within two minutes** (28 times; one pair of channels did it 5 times). History-walk receipts are sealed on Solana devnet; the live watch seals on mainnet.
- **It corrects itself in public:** on 10 Dec a live audit called a XANAI peak false because it had read a thin pool with no trading in the window, while the token's main pool had reached the claim. The rules changed the same morning (a pool counts only if at least US$500 traded on it between the call and the brag; each claim is judged across the token's pools and is false only if it fails on every pool that counts; the live watch waits 45 minutes after a brag), and all 63 audits with a false verdict were run again: 16 changed and were re-issued, 5 could no longer be checked and were withdrawn. Each old receipt keeps its seal and shows a correction that links to the new one; the report lists them under "Withdrawn by us". On 12 Dec a NOTUS brag ("$212K ➡️ $681K") read false on both claims, but both numbers matched the FDV, which for that token is 1.355 times the market cap. Call trackers do not say which figure they quote, so a claim that fails on the market cap is now also judged on the FDV, and the receipt says which one held; of the 72 audits with a false verdict, 2 changed (NOTUS, and RUGRIOT on the same pattern) and were re-issued, and the group got a correction for NOTUS. A post that labels its number "Market Cap" is still held to the market cap: when that number is really the FDV, the receipt stays false and names the FDV.
- **Demo video:** [Watch on YouTube (2:12)](https://youtu.be/Tbjk761fv58) ([3-minute script](docs/DEMO.md)).

## Try it in 2 minutes

- **Without running code:** Open the live link above, paste an X post link or click **All true**, **Mostly false**, or **Mixed** under **Try an example**, inspect **See the data**, then open **Proof** at the bottom and press **Verify**: four steps turn green as your browser recomputes the SHA-256 and the memo is read back from Solana.
- **Run offline with recorded fixtures (no API keys required):**
  ```bash
  git clone https://github.com/bck-stack/receipts.git
  cd receipts
  npm install
  npm run typecheck && npm test
  ```
  Expected output summary:
  ```text
   Test Files  30 passed (30)
        Tests  261 passed (261)
  ```
- **Run live with CoinGecko & OpenRouter keys:**
  ```bash
  cp .env.example .env   # add COINGECKO_API_KEY (a free Demo key: also set COINGECKO_API_MODE=demo) and optional OPENROUTER_API_KEY
  npm run eval
  npm run dev
  ```
  Open `http://localhost:8787`, click any **Try an example** button or paste a post, and click **Check post**.

## For agents

AI agents can pay Receipts per check via x402 v2 (`POST /api/x402/check`, `$0.03` USDC on Solana mainnet `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`, or via MCP `POST /mcp` tool `check_claims`). Payment is verified with the facilitator before any X-post, LLM, or CoinGecko work runs, and settled only after the check succeeds; failed checks are not charged.

Listed on x402scan: [Receipts](https://www.x402scan.com/server/f5a10386-ba83-40e3-aa3e-0126b4df42e3). Discovery files: [`/.well-known/x402`](https://receipts-check.vercel.app/.well-known/x402), [`/openapi.json`](https://receipts-check.vercel.app/openapi.json), [`/llms.txt`](https://receipts-check.vercel.app/llms.txt).

Example request:
```bash
curl -X POST https://receipts-check.vercel.app/api/x402/check \
  -H "Content-Type: application/json" \
  -H "PAYMENT-SIGNATURE: <x402-v2-base64-payload>" \
  -d '{"post": "$JUP up 300% today, liquidity $500M, top 10 wallets hold under 5%"}'
```

Example `200` response (a real paid call on 6 Dec 2026, trimmed; receipt [`rcpt_ac3979fff4`](https://receipts-check.vercel.app/r/rcpt_ac3979fff4), settlement [`3p3b36…MvS3qi`](https://solscan.io/tx/3p3b36QahanP7ztt6mDsz9n6EwmohRvvrvRZSG3x6p5xSs7ZMo6ZNFfAPviC2RdDfEfNQK7SfsvPATJcZZMvS3qi)):
```json
{
  "verdicts": [
    { "claim": { "type": "price_change", "rawText": "up 300% today" }, "verdict": "FALSE", "claimedDisplay": "300% (24h)", "observedDisplay": "11.74% (24h)" },
    { "claim": { "type": "liquidity_usd", "rawText": "liquidity $500M" }, "verdict": "FALSE", "claimedDisplay": "$500.00M", "observedDisplay": "$3.11M" }
  ],
  "receiptUrl": "https://receipts-check.vercel.app/r/rcpt_ac3979fff4",
  "seal": { "network": "mainnet-beta", "signature": "4UiyCtD4Ej5XkBsaQSQjG5gQv9hWSaHmQcviSUFnnBumCBJbH2k1Z9m9B7DRkBE69sSymgMvsW5ibw5YGogmYYSE" },
  "paidBy": { "network": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "payer": "HrpmL…7kYg", "amountUsd": 0.03, "settlementTx": "3p3b36QahanP7ztt6mDsz9n6EwmohRvvrvRZSG3x6p5xSs7ZMo6ZNFfAPviC2RdDfEfNQK7SfsvPATJcZZMvS3qi" }
}
```
Receipts' wallet pays CoinGecko per call over x402, so an agent's $0.03 covers the check's data ($0.005 here).

Discovery: `/.well-known/x402`, `/openapi.json`, `/llms.txt`.

## How the CoinGecko API is used

Receipts connects to CoinGecko through a three-mode client (`src/coingecko/client.ts`):
- `pro` (Analyst API key via `x-cg-pro-api-key`)
- `x402` (keyless Solana USDC pay-per-request via `/api/v3/x402/...` using official `@x402/core` + `@x402/svm`)
- `public` (GeckoTerminal public fallback for local development)

Every CoinGecko endpoint and what claim types it proves (full details and tolerances in `docs/CLAIMS.md`):
- `GET /onchain/search/pools?query=<TICKER>&network=solana` — resolves ambiguous `$TICKER` posts to the highest 24h-volume/liquidity Solana mint (`resolveTokenEvidence`)
- `GET /onchain/networks/solana/tokens/{address}` — proves `price` (`price_usd`), `market_cap` (`market_cap_usd`), `fdv` (`fdv_usd`), `liquidity_usd` (`total_reserve_in_usd`), and `volume_24h` (`volume_usd.h24`)
- `GET /onchain/networks/solana/tokens/{address}/info` — proves `holders_count`, `holder_concentration` (top 10 %), `mint_authority`, and `freeze_authority` (or returns `UNVERIFIABLE` when null)
- `GET /onchain/networks/solana/tokens/{address}/top_holders` — proves custom `top N` `holder_concentration` claims (e.g. top 5 / top 20 wallets)
- `GET /onchain/networks/solana/tokens/{address}/pools?page=1` — proves `price_change` (`m5`, `m15`, `h1`, `h6`, `h24`) with period-mismatch `MISLEADING` detection, `token_age` (`pool_created_at`), and `pool_count`
- `GET /onchain/networks/solana/trending_pools?page=1` — proves `trending` claims on Solana
- `GET /coins/{id}?tickers=true&market_data=true` — proves `cex_listing` (exchange tickers), `ath`, and `7d`/`30d` `price_change`

Claims not exposed by CoinGecko (such as `lp_locked_or_burned` or `"team is fully doxxed"`) are explicitly marked `UNVERIFIABLE`. Data by CoinGecko API.

## How Solana is used

1. **Solana Token Verification**: Fact-checks Solana mint addresses and `$TICKER` symbols (`solana` network on CoinGecko Onchain API), handling multi-token disambiguation by 24h volume and liquidity.
2. **CoinGecko x402 Micropayments (`src/solana/x402.ts`)**: Uses official `@x402/core` (`2.33.0`), `@x402/svm`, and `@solana/kit` to parse CoinGecko HTTP `402` (`PAYMENT-REQUIRED` v2 header on `solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`), sign `$0.005` USDC SPL transfers for CoinGecko's 5 supported x402 paths within a per-check cap (`$0.05`) and a hard daily ceiling (`$1.00`, `src/solana/budget.ts`); the public site uses a lower daily allowance of `$0.10` (see Honest Limits), and retry with `PAYMENT-SIGNATURE`.
3. **Immutable Memo Seal (`src/solana/memo.ts`)**: Seals every receipt bundle on Solana (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`) as `receipts:v1:<id>:<sha256>`. Visitors on `/r/<id>` can recompute the canonical JSON SHA-256 digest right in their browser inside the **Proof** panel, and `npm run verify -- <receipt URL>` reads the memo back from a public Solana RPC without trusting the Receipts server.

## Honest Limits

- **LP lock/burn & subjective claims stay `UNVERIFIABLE`:** CoinGecko Solana APIs do not expose LP lock/burn status or off-chain claims like `"team doxxed"`, so Receipts explicitly refuses to guess.
- **Pump.fun null authorities:** Newly launched Pump.fun tokens frequently report `mint_authority: null` / `freeze_authority: null`; Receipts marks those `UNVERIFIABLE` rather than assuming renounced.
- **Public spending is capped per day:** visitors' checks pay CoinGecko through x402 only while today's allowance (`PUBLIC_X402_DAILY_USD`, $0.10 on the live site) has room for a whole check, and receipts are sealed on mainnet up to `PUBLIC_MAINNET_SEALS_PER_DAY` (40). The counters live in the same store as the receipts, so the cap holds across server instances; two checks finishing at the same moment can overshoot by one check. Past the caps, or if the wallet runs dry, checks use the Analyst API key and seal on devnet. Mainnet transactions from 3 Dec 2026: x402 payments [`234b63j1…`](https://solscan.io/tx/234b63j1DuMp6AaqQH4L88xG437tdxNevrfbZJYYDVg4PAMNhTNp4ULPXet7ZeAqRJ6Ky8SBHm6as89wA6tQtMYc), [`3aaY7PVC…`](https://solscan.io/tx/3aaY7PVCzibuXqSbyEWKZi69T1bgEc9BAB22FvNR5RMvveyAFv88kGVd7NkpArncB186vC4Y4RhAS1jwM52Mowno), [`26JY9iSk…`](https://solscan.io/tx/26JY9iSkkWFoXGSuon2YGfFMrvoB3FjBJgbrehd15v9rwpSuXxhc3to9ftqEf43FU8HQAzgXBMnQdT5Ynhrhp2km) and the mainnet seal [`3ZB8R2B4…`](https://solscan.io/tx/3ZB8R2B4un3qrgSZTo23kVSWTfEGTPQs564PZ7MfnQFdGbjtcscUixzwxte5BAkgzenqh6b2h6ESGuWnoJCmP5Pj). `npm run verify` reads any seal back from a public RPC.
- **A paid request is never retried:** once a payment is signed it may already be settled, so a timeout (30 s) or error after that point fails the request instead of paying again for the same data.
- **Six checks per connection per minute:** each check spends a model call and several CoinGecko requests, so the website answers `429` with a plain message after six in a minute.

## Project layout

- `src/coingecko/` — three-mode CoinGecko client (`pro`, `x402`, `public`) with retries, timeouts, and SHA-256 hashing
- `src/claims/` — 17-type claim taxonomy, regex pre-pass, OpenRouter `json_schema` extractor, and deterministic fallback
- `src/checker/` — deterministic verdict engine (`10m` staleness cutoff), `$TICKER` resolver, and grounded summarizer
- `src/bundle/` — canonical JSON serializer, SHA-256 bundler, KV/memory store
- `src/solana/` — keypair loader, x402 USDC budget tracker and payer, JSON-RPC Memo seal & `simulateTransaction`
- `src/web/` — consumer-first web UI, shareable `/r/<id>` receipt pages, `/recent` anonymized log, `/report` weekly summary, `/verify` standalone SHA-256 verifier, and `@resvg/resvg-wasm` `1200x630` PNG card renderer
- `src/telegram/` — Telegram bot: `/start` and `/help`, one-to-one checks, group monitoring with `/check` card replies, admin-only `/on`, `/off`, `/budget` (`TELEGRAM_ADMIN_IDS`), and `scripts/set-webhook.ts`
- `vercel/` — runs the same Worker handler on Vercel (production): Node request bridge, receipt store and rate limiter on a Turso table, esbuild bundle
- `docs/` — architecture (`ARCHITECTURE.md`), claim matrix (`CLAIMS.md`), open spec (`RECEIPT-SPEC.md`), extraction eval (`EVAL.md`), fixture evidence (`EVIDENCE.md`), and demo guide (`DEMO.md`)

## Screenshots

![Home page (desktop)](docs/screenshots/home-desktop.png)
![Receipt result page (desktop)](docs/screenshots/receipt-desktop.png)
![Channel report cards: what a brag is worth (desktop)](docs/screenshots/channels-desktop.png)

- [Home page (desktop)](docs/screenshots/home-desktop.png)
- [Home page (mobile)](docs/screenshots/home-mobile.png)
- [Receipt result page (desktop)](docs/screenshots/receipt-desktop.png)
- [Receipt result page (mobile)](docs/screenshots/receipt-mobile.png)
- [Shareable 1200x630 PNG OG card](docs/screenshots/og-card.png)
- [Channel report cards: what a brag is worth (desktop)](docs/screenshots/channels-desktop.png)
