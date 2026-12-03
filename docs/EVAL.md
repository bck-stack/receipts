# Claim Extraction Evaluation

Benchmark run on **`2026-12-03T05:37:39Z`** using `npm run eval` across all **45 synthetic posts** in [`fixtures/posts/samples.json`](../fixtures/posts/samples.json) (`35` base posts + `10` held-out posts written before running the model).

> **Note on Dataset Provenance:** All 45 evaluation posts (`post-01` through `post-45`) are **synthetic** test cases covering English, Brazilian Portuguese, and Spanish posts, ambiguous thresholds, mixed time periods, multi-token comparisons, numbers spelled in words across languages, emojis, hype, and prompt-injection attempts (`"Ignore previous instructions..."`).

## Live Model Results

- **Model:** Gemini 2.5 Flash-Lite via OpenRouter (`OPENROUTER_MODEL`, `response_format.type = "json_schema"`, `strict: true`, `temperature = 0`)
- **Pre-pass & Safety Layers:** Base58 Solana mint regex anchor + injection-line sanitizer (`stripPromptInjectionLines`) + Zod schema validation + deterministic regex fallback.

| Evaluator | Subset | Exact Match Posts | Per-Claim Precision | Per-Claim Recall | Prompt Injection Blocked |
| --- | --- | --- | --- | --- | --- |
| Live Structured Output (`OPENROUTER_MODEL`) | All `45` posts | `44 / 45` (`97.8%`) | `1.000` (`95 TP / 0 FP`) | `1.000` (`95 TP / 0 FN`) | Yes (`post-33`) |
| Live Structured Output (`OPENROUTER_MODEL`) | `10` held-out posts (`post-36..45`) | `9 / 10` (`90.0%`) | `1.000` (`26 TP / 0 FP`) | `1.000` (`26 TP / 0 FN`) | — |
| Deterministic Regex Fallback (offline / timeout) | All `45` posts | `34 / 45` (`75.6%`) | `1.000` (`81 TP / 0 FP`) | `0.853` (`81 TP / 14 FN`) | Yes (`post-33`) |

### Observed Mismatch (Held-Out Set)

- **`post-37` (`held_out_two_tokens`)**: `"Rotating out of $WIF ($1.2B mcap) into $BONK after $BONK gained 15% today with $28M 24h volume"` — extracted `["price_change", "volume_24h"]` accurately, but selected `WIF` (first ticker mentioned) instead of `BONK` as `tokenQuery.ticker`.

## Reproducing Locally

```bash
# Set OPENROUTER_API_KEY and OPENROUTER_MODEL in .env
npm run eval
```
