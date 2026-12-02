export interface PrepassEntities {
  solanaAddresses: string[];
  tickers: string[];
  percentages: number[];
  dollarAmounts: number[];
}

const SOLANA_ADDRESS_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const TICKER_RE = /\$([A-Za-z][A-Za-z0-9]{1,14})\b/g;
const PERCENT_RE = /([-+]?\d+(?:\.\d+)?)\s*%/g;
const DOLLAR_RE = /\$\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*([kmbKMB])?\b/g;

const SUFFIX_MULTIPLIER: Record<string, number> = {
  k: 1_000,
  m: 1_000_000,
  b: 1_000_000_000,
};

export function parseHumanNumber(numStr: string, suffix?: string): number {
  const base = Number(numStr.replace(/,/g, ""));
  if (!Number.isFinite(base)) return 0;
  const mult = suffix ? SUFFIX_MULTIPLIER[suffix.toLowerCase()] ?? 1 : 1;
  return base * mult;
}

export function runRegexPrepass(text: string): PrepassEntities {
  const solanaAddresses = Array.from(
    new Set(
      (text.match(SOLANA_ADDRESS_RE) || []).filter(
        (cand) => cand.length >= 32 && /[A-Z]/.test(cand) && /[a-z0-9]/.test(cand)
      )
    )
  );

  const tickers: string[] = [];
  for (const m of text.matchAll(TICKER_RE)) {
    const sym = m[1].toUpperCase();
    if (!tickers.includes(sym)) tickers.push(sym);
  }

  const percentages: number[] = [];
  for (const m of text.matchAll(PERCENT_RE)) {
    const v = Number(m[1]);
    if (Number.isFinite(v)) percentages.push(v);
  }

  const dollarAmounts: number[] = [];
  for (const m of text.matchAll(DOLLAR_RE)) {
    dollarAmounts.push(parseHumanNumber(m[1], m[2]));
  }

  return { solanaAddresses, tickers, percentages, dollarAmounts };
}
