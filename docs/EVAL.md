# Claim Extraction Evaluation

Benchmark run on **`2026-12-02T19:29:58Z`** using `npm run eval` across all **35 synthetic posts** in [`fixtures/posts/samples.json`](../fixtures/posts/samples.json).

> **Note on Dataset Provenance:** All 35 evaluation posts (`post-01` through `post-35`) are **synthetic** test cases constructed to cover English, Portuguese, and Spanish posts, multi-token comparisons, numbers spelled in words, emojis, sarcasm, future hype (`"100x incoming"`), and prompt-injection attempts (`"Ignore previous instructions..."`).

## Live Model Results

- **Model ID:** `google/gemini-2.5-flash-lite` (OpenRouter `response_format.type = "json_schema"`, `strict: true`, `temperature = 0`)
- **Pre-pass & Safety Layers:** Base58 Solana mint regex anchor + injection-line sanitizer (`stripPromptInjectionLines`) + Zod schema validation + deterministic regex fallback.

| Evaluator | Total Posts | Exact Match Posts | Per-Claim Precision | Per-Claim Recall | Prompt Injection Blocked |
| --- | --- | --- | --- | --- | --- |
| Live Structured Output (`google/gemini-2.5-flash-lite`) | `35` | `35 / 35` (`100.0%`) | `1.000` (`69 TP / 0 FP`) | `1.000` (`69 TP / 0 FN`) | Yes (`post-33` exact match) |
| Deterministic Regex Fallback (offline / timeout) | `35` | `32 / 35` (`91.4%`) | `1.000` (`66 TP / 0 FP`) | `0.957` (`66 TP / 3 FN`) | Yes (`post-33` exact match) |

## Reproducing Locally

```bash
# Set OPENROUTER_API_KEY and OPENROUTER_MODEL=google/gemini-2.5-flash-lite in .env
npm run eval
```
