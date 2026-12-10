/**
 * Each check spends a model call and several CoinGecko requests, so one connection gets a few per minute.
 * Kept out of src/index.ts: the Workers runtime treats every named export of the entry module as an
 * entrypoint and refuses to start on a plain string (wrangler dev failed with "Incorrect type for map entry").
 */
export const CHECK_RATE_LIMIT_MESSAGE =
  "Too many checks from this connection. Please wait a minute and try again.";
