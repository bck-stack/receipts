# Receipts Verification Format (`receipts:v1`)

Every fact-check produced by **Receipts** emits a deterministic, self-verifying JSON bundle at `/r/<id>.json` committed onto Solana via the SPL Memo program. Any agent or client can verify a receipt offline or against Solana RPC without trusting our server.

## 1. Bundle Structure (`CoreEvidenceBundle` -> `EvidenceBundle`)

The hashed core payload (`CoreEvidenceBundle`) contains:
- `version`: `"receipts:v1"`
- `id`: short unique receipt identifier (`rcpt_...`)
- `createdAt`: ISO-8601 UTC timestamp
- `inputPost`: verbatim checked post text
- `token`: `{ address, symbol, name, coingeckoCoinId, resolutionNote }`
- `verdicts`: ordered array of deterministic `ClaimVerdict` records (`claim`, `verdict`, `claimedDisplay`, `observedDisplay`, `observedValue`, `reason`, `sourceUrl`, `fetchedAt`, `evidenceSha256`, `sentence`)
- `sources`: array of verbatim raw CoinGecko responses (`{ url, fetchedAt, sha256, mode, raw, paidUsd?, paymentTx? }`)
- `costs`: `{ dataCostUsd, paymentTxs }` summarizing Solana x402 micropayments made during verification

## 2. Canonical SHA-256 Digest

1. Recursively sort object keys alphabetically (dropping `undefined` properties; keeping array element order unchanged).
2. Serialize cleanly with `JSON.stringify(canonicalCore)` with zero insignificant whitespace.
3. Compute `bundleSha256 = lowercaseHex(SHA-256(utf8Bytes(canonicalJson)))`.

## 3. On-Chain Solana Memo Commitment

When sealed on Solana (`MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr`), the memo string is:

```text
receipts:v1:<id>:<bundleSha256>
```

## 4. Independent Verification

- **CLI:** `npm run verify -- /r/<id>.json` (or URL / local bundle `.json` file)
- **Web verifier:** Open `/verify`, paste any receipt ID, URL, or raw JSON bundle
- **HTTP API:** `GET /api/r/<id>/verify` returns `{ hashValid, memoVerified, computedSha256, bundleSha256, memo, signature, network }`
