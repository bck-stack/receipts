# Receipts on one page: each judging criterion and where to check it

## Try it in 3 minutes

| Minute | Do this | You should see |
|---|---|---|
| 0–1 | Open https://receipts-check.vercel.app and paste the link of a public X post about a Solana token (or click an example) | Each claim as `Claimed` vs `Actually`, with `TRUE`, `FALSE`, `MISLEADING` or `Can't check`, in under a minute |
| 1–2 | On the receipt, open **Proof** and press **Verify** | Four green steps: receipt content, SHA-256 recomputed in your browser, the memo read back from the Solana transaction, match |
| 2–3 | Open https://receipts-check.vercel.app/recent | Every public check of the week, the tokens with the most wrong claims, and a Solana transaction link on each sealed receipt |

Example sealed on mainnet: https://receipts-check.vercel.app/r/rcpt_6208fc8856 (an X post by Jupiter plus a liquidity claim: claimed over $10M, CoinGecko shows $3.11M; two x402 payments to CoinGecko and a mainnet memo seal).

## Judging criteria

| Criterion | What Receipts shows | Where |
|---|---|---|
| Usefulness | Anyone reading a token post on X or Telegram can check its numbers before buying; groups can add the bot and reply `/check` | [Live site](https://receipts-check.vercel.app), [@Receipts_2027_bot](https://t.me/Receipts_2027_bot), [demo group](https://t.me/receipts_check) |
| CoinGecko data at work | 17 claim types, each proven by a named CoinGecko endpoint with tolerances; every verdict links to the exact response it came from; ticker disambiguation by 24 h volume | [`docs/CLAIMS.md`](CLAIMS.md), README "How the CoinGecko API is used" |
| Execution | Works end to end on the site and in Telegram; 261 offline tests on recorded real CoinGecko responses; `npm run verify` checks any receipt | README "Try it in 2 minutes", [`docs/EVAL.md`](EVAL.md) |
| Solana integration | The agent pays CoinGecko per request in USDC on Solana mainnet (x402 v2) and seals every receipt with a Memo transaction; anyone can read the seal back | [Mainnet receipt](https://receipts-check.vercel.app/r/rcpt_6208fc8856), [`docs/RECEIPT-SPEC.md`](RECEIPT-SPEC.md) |
| Design and demo | One input, one answer: claimed against actual, in plain English; share card PNG for X; technical proof kept in one section | [`docs/DEMO.md`](DEMO.md) |
| Track lens: acts on its own, grounded answers | Every 15 minutes Receipts reads public Telegram channels (`SolTrending`, `SIGNALCALLS`) and call-tracker achievements (`t.me/spydefi`), checks each claim or "x17 call" brag against CoinGecko, seals the receipt on Solana, and posts verdicts to [t.me/receipts_check](https://t.me/receipts_check). Live on `/channels` (14 Dec 2026, 04:37 UTC): **62** channel checks and **1,529** call-brag audits across **276** callers, 1,135 of them on Solana tokens (17 Nov – 14 Dec 2026; entries held up 1,361/1,396, peaks 1,501/1,529, yet median holding from the call is **x0.14** and 1,051/1,395 or 75% are below entry), plus **28** duplicate-post groups where different callers posted the same text word for word within two minutes. Numerical verdicts are always decided by deterministic code (`src/checker/verdict.ts`, `src/calls/audit.ts`) rather than a language model; the autonomous channel watch intentionally uses deterministic extraction (`src/watch/channelWatch.ts`), and the language model is used only for free-form post claim extraction and grounded one-line summaries. Every number on a receipt comes from a stored CoinGecko response with its URL and time; a model sentence is kept only if every number in it appears in the claimed value, the observed value or the reason (`isSentenceGrounded`); daily spending caps keep the public site running unattended | [`/channels`](https://receipts-check.vercel.app/channels), [`docs/ARCHITECTURE.md`](ARCHITECTURE.md), [`docs/EVIDENCE.md`](EVIDENCE.md) |
| Public self-correction | Receipts publishes its own mistakes without altering sealed receipts: **24** receipts are listed under "Withdrawn by us" on `/channels` with corrections. On 10 Dec, after a thin-pool peak error (XANAI), all 63 false audits were re-run (16 re-issued, 5 withdrawn); on 12 Dec, after an unlabelled market-cap-vs-FDV error (NOTUS), all 72 false audits were re-run (2 re-issued: NOTUS and RUGRIOT), each old receipt linking to its replacement | [`/channels`](https://receipts-check.vercel.app/channels), [`README.md`](../README.md) |
| Agents (x402 + MCP) | `POST /api/x402/check` and `POST /mcp` (`check_claims`) accept `$0.03` USDC on Solana mainnet via x402 v2; payment is verified before work and settled only after a successful check | [`README.md`](../README.md#for-agents), `/.well-known/x402`, `/openapi.json`, `/llms.txt` |

## Built from 1 Dec 2026

The whole project was built during the hackathon (first commit 2 Dec 2026).
