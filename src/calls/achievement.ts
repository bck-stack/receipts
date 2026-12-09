/**
 * Call achievements: call-tracking bots (SpyDefi is the largest) post lines such as
 *
 *   Achievement Unlocked: x17! ⚡️
 *   @mrboocalls made a x17+ call on 奶蛙.
 *   $9.3K ➡️ $160K
 *   👁 View Call 📊 View Stats
 *
 * Each one is two checkable claims about a public post: the market cap when the caller posted
 * ("$9.3K"), and the market cap the token reached afterwards ("$160K"). "View Call" links to the
 * caller's original post, which carries the time and the token.
 */

export interface CallAchievement {
  /** The multiple in the headline ("x17"). */
  multiple: number;
  /** The caller's channel as the bot names it, without "@". */
  caller: string;
  /** Token name as the bot writes it (may be cut short with "..."). */
  tokenName: string;
  entryUsd: number;
  peakUsd: number;
  /** The caller's original post ("View Call"). */
  callUrl: string | null;
  /** Token address when one of the post's links carries it (the bot's deep link). */
  address: string | null;
}

const HEADLINE = /Achievement Unlocked:\s*x(\d+(?:\.\d+)?)/i;
const CALLER = /@([A-Za-z0-9_]{4,64})\s+made a x\d+(?:\.\d+)?\+?\s+call on\s+(.+?)\.?\s*$/im;
const RANGE = /\$\s?([\d.,]+)\s*([KMB])?\s*(?:➡️|➡|->|→)\s*\$\s?([\d.,]+)\s*([KMB])?/i;
const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function parseUsdAmount(num: string, suffix?: string): number {
  const n = Number(num.replace(/,/g, ""));
  if (!Number.isFinite(n)) return NaN;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(suffix || "").toUpperCase() as "K" | "M" | "B"] ?? 1;
  return n * mult;
}

export function isTokenAddress(s: string): boolean {
  return SOLANA_ADDRESS.test(s) || EVM_ADDRESS.test(s);
}

/** The caller's post behind "View Call": a t.me post link that is not the bot's own channel post. */
export function callUrlFromLinks(links: string[], ownPostUrl?: string): string | null {
  for (const href of links) {
    const m = href.match(/^https:\/\/t\.me\/([A-Za-z0-9_]{4,64})\/(\d+)$/);
    if (!m) continue;
    const url = `https://t.me/${m[1]}/${m[2]}`;
    if (ownPostUrl && url.toLowerCase() === ownPostUrl.toLowerCase()) continue;
    if (/^spydefi$/i.test(m[1])) continue;
    return url;
  }
  return null;
}

/** Token address from a bot deep link such as t.me/spydefi_bot?start=<address>. */
export function addressFromLinks(links: string[]): string | null {
  for (const href of links) {
    const m = href.match(/[?&]start=([A-Za-z0-9]+)/);
    if (m && isTokenAddress(m[1])) return m[1];
  }
  return null;
}

export function parseAchievement(text: string, links: string[] = [], ownPostUrl?: string): CallAchievement | null {
  const head = text.match(HEADLINE);
  const who = text.match(CALLER);
  const range = text.match(RANGE);
  if (!head || !who || !range) return null;
  const entryUsd = parseUsdAmount(range[1], range[2]);
  const peakUsd = parseUsdAmount(range[3], range[4]);
  if (!(entryUsd > 0) || !(peakUsd > 0)) return null;
  return {
    multiple: Number(head[1]),
    caller: who[1],
    tokenName: who[2].trim(),
    entryUsd,
    peakUsd,
    callUrl: callUrlFromLinks(links, ownPostUrl),
    address: addressFromLinks(links),
  };
}
