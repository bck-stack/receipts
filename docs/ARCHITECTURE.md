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

## Design guarantees

- **No LLM verdicts**: `src/checker/verdict.ts` evaluates every claim mathematically against CoinGecko payloads using `src/checker/tolerances.ts`.
- **Grounded summaries**: `src/checker/summarizer.ts` checks every digit in any model-generated sentence against the evidence pool and falls back to a deterministic template if any ungrounded number appears.
- **Verifiable receipts**: `src/bundle/canonical.ts` sorts keys recursively before SHA-256 hashing, allowing identical verification in the Worker (`/api/r/<id>/verify`) and the browser.
