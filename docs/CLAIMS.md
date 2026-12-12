# Claim Taxonomy & CoinGecko Evidence Mapping

Every extracted claim falls into one of 17 taxonomy types defined in `src/claims/schema.ts`. Numeric and period tolerances live in `src/checker/tolerances.ts`, and every snapshot older than `600_000` ms (10 minutes) is marked `UNVERIFIABLE` so stale price snapshots never produce false verdicts.

| Claim Type | CoinGecko Endpoint | Field(s) Inspected | Tolerance | Live-Verified Date | Notes |
| --- | --- | --- | --- | --- | --- |
| `price_change` | `/onchain/networks/solana/tokens/{address}/pools?page=1` or `/coins/{id}` | `attributes.price_change_percentage.{m5,m15,h1,h6,h24}`, `market_data.price_change_percentage_{7d,30d}` | `±2.0` percentage points or `±10%` relative | 2026-12-02 | Flags `MISLEADING` if another window matches within `max(2.0, 0.15 * \|claimed\|)` |
| `price` | `/onchain/networks/solana/tokens/{address}` | `attributes.price_usd` | `±10%` relative (`lt`/`lte`/`gt`/`gte` supported) | 2026-12-02 | — |
| `market_cap` | `/onchain/networks/solana/tokens/{address}` | `attributes.market_cap_usd` (fallback top pool `market_cap_usd`; for a pump.fun mint, whose fixed supply all circulates from launch, `fdv_usd` when no market cap is listed, and the verdict says so; a labelled market cap that matches the FDV stays false and the verdict names the FDV) | `±10%` relative | 2026-12-09 | Returns `UNVERIFIABLE` if `null` or `0` (and not a pump.fun mint with an FDV) |
| `fdv` | `/onchain/networks/solana/tokens/{address}` | `attributes.fdv_usd` (fallback top pool `fdv_usd`) | `±10%` relative | 2026-12-02 | — |
| `liquidity_usd` | `/onchain/networks/solana/tokens/{address}` | `attributes.total_reserve_in_usd` (fallback top pool `reserve_in_usd`) | `±10%` relative | 2026-12-02 | — |
| `volume_24h` | `/onchain/networks/solana/tokens/{address}` | `attributes.volume_usd.h24` (fallback top pool `volume_usd.h24`) | `±10%` relative | 2026-12-02 | Consistently states `24h volume` |
| `holder_concentration` | `/onchain/networks/solana/tokens/{address}/info` or `/top_holders` | `holders.distribution_percentage.top_10` or sum of `top_holders[0..N]` | `±2.0` percentage points | 2026-12-02 | Supports `top N` (`top 10`, `top 5`, etc.) |
| `holders_count` | `/onchain/networks/solana/tokens/{address}/info` | `attributes.holders.count` | `±10%` relative (`gte`/`lte` supported) | 2026-12-02 | — |
| `mint_authority` | `/onchain/networks/solana/tokens/{address}/info` | `attributes.mint_authority` | Exact (`"no"` / `"false"` / `"renounced"` vs active) | 2026-12-02 | Downgraded to `UNVERIFIABLE` when CoinGecko returns `null` (common on pump.fun tokens) |
| `freeze_authority` | `/onchain/networks/solana/tokens/{address}/info` | `attributes.freeze_authority` | Exact (`"no"` / `"false"` / `"renounced"` vs active) | 2026-12-02 | Downgraded to `UNVERIFIABLE` when CoinGecko returns `null` |
| `token_age` | `/onchain/networks/solana/tokens/{address}/pools?page=1` | `attributes.pool_created_at` (fallback `launchpad_details.completed_at`) | `±2` days (`ageDays >= claimed - 2`) | 2026-12-02 | — |
| `pool_count` | `/onchain/networks/solana/tokens/{address}/pools?page=1` | `pools.data.length` (fallback `relationships.top_pools.data.length`) | Exact lower bound (`count >= claimed`) | 2026-12-02 | Top page returns up to 20 tracked pools |
| `cex_listing` | `/coins/{id}?tickers=true` | `tickers[].market.name` / `tickers[].market.identifier` | Case-insensitive substring match | 2026-12-02 | Returns `FALSE` if token has no CoinGecko `coingecko_coin_id` |
| `ath` | `/coins/{id}?market_data=true` | `market_data.ath.usd`, `market_data.ath_change_percentage.usd` | `±5.0` percentage points (%) or `±10%` relative (USD) | 2026-12-02 | Returns `UNVERIFIABLE` when token has no `coingecko_coin_id` |
| `trending` | `/onchain/networks/solana/trending_pools?page=1` | `data[].relationships.base_token.data.id` | Exact token ID match (`solana_<address>`) | 2026-12-02 | — |
| `lp_locked_or_burned` | `/onchain/networks/solana/tokens/{address}` | Not exposed by CoinGecko Solana endpoints | Always `UNVERIFIABLE` | 2026-12-02 | Explicitly downgraded to `UNVERIFIABLE` — CoinGecko API does not expose LP lock/burn status |
| `unverifiable` | `/onchain/networks/solana/tokens/{address}` | None (subjective/off-chain claims, e.g. `"team doxxed"`) | Always `UNVERIFIABLE` | 2026-12-02 | Explicitly downgraded to `UNVERIFIABLE` |

## Ticker Disambiguation (`$TICKER`)

When a post provides only a `$TICKER` without a Solana mint address, `resolveTokenEvidence` queries `/onchain/search/pools?query=<TICKER>&network=solana`, aggregates 24h volume and liquidity per Solana base token, prioritizes exact base-symbol matches (ignoring leading `$`), and selects the highest 24h volume (then liquidity) candidate. When multiple candidates match, the receipt surfaces:

> `We checked <name> (<short mint>), the most traded token with this ticker. Wrong token? Paste its address.`
