# Receipts

Paste any crypto post or token claim and Receipts verifies every checkable claim against live CoinGecko data, returning a deterministic verdict per claim (`TRUE`, `FALSE`, `MISLEADING`, `UNVERIFIABLE`), raw API evidence with SHA-256 hashes, and an on-chain Solana Memo seal.

Live app: pending deployment (run locally with `npm run dev`).

## Quick start

```bash
npm install
cp .env.example .env
npm test
npm run dev
```

Data by CoinGecko API.
