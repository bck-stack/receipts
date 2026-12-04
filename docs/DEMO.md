# Demo Script (3 minutes)

## 0:00 – 0:10 | Hook (10s)
Paste or point to a viral Solana meme post claiming `"up 300% today, liquidity $500M, top 10 wallets hold under 5%"` and say:
> "In Solana chats, hype posts travel faster than block explorers. Receipts checks every claim in seconds and gives you a permanent, cryptographic receipt link you can drop straight into the thread."

## 0:10 – 0:40 | The Wow Moment (30s)
1. Open Receipts ([receipts-check.vercel.app](https://receipts-check.vercel.app)) and click **Mostly false** (or **Mixed**) under **Try an example**.
2. Point out the 5-second consumer hero at the top: `"3 of 3 claims don't match the data"`, coloured verdict pills, and side-by-side **Claimed** vs **Actually** boxes (`up 300%` vs observed 24h %, `$500.00M` vs real pool liquidity, `<= 5%` vs `64.63%`).
3. Click **See the data** on one card to show the exact CoinGecko endpoint URL and UTC timestamp, then click **Share on X** or **Copy link** to open `/r/<id>` and preview `/r/<id>/card.png` (`1200x630` PNG Open Graph card).

## 0:40 – 1:45 | Ambiguity, Edge Cases & Proof (1m)
1. Show `$BONK` or `$WIF` checked by ticker alone: Receipts disambiguates by 24h trading volume and shows `"We checked Bonk (...), the most traded token with this ticker. Wrong token? Paste its address."`
2. Mention period-mismatch `MISLEADING` detection (claiming `"today"` using a 5-minute candle) and honest `UNVERIFIABLE` handling for unexposed metrics like `LP locked`.
3. Scroll to the collapsed **Proof** accordion at the bottom (`<details id="proof-section">`) and click **Verify hash & on-chain memo** — the browser recomputes the canonical JSON SHA-256 locally and shows the CoinGecko x402 / Solana Memo proof.

## 1:45 – 2:30 | Solana x402 + Telegram Group Bot (45s)
1. Highlight `src/solana/x402.ts` (official `@x402/core` + `@x402/svm` v2 paying `$0.005` USDC on CoinGecko's x402 routes within per-check `$0.05` and daily `$1.00` caps) and `src/solana/memo.ts` (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr` seal).
2. Show `src/telegram/bot.ts` + `scripts/set-webhook.ts`: ignores normal chat, replies once per post with compact verdicts and `/r/<id>`, and supports `/off`, `/on`, `/budget` admin controls.

## 2:30 – 3:00 | Close
Wrap up: every number on a card comes from a CoinGecko response the viewer can open (`npm run eval`: `44/45` exact extraction across 45 posts, `9/10` on held-out, `1.000` claim precision); the agent pays CoinGecko per request in USDC on Solana mainnet with x402 and seals each receipt on mainnet, and `npm run verify -- <receipt URL>` checks a seal against a public Solana RPC without trusting the Receipts server (example: [`rcpt_18dccade69`](https://receipts-check.vercel.app/r/rcpt_18dccade69), `matched`).
