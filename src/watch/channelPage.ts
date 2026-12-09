/**
 * Reads a public Telegram channel's web preview (https://t.me/s/<channel>), which lists the
 * channel's latest posts without an account or a bot in the channel.
 */

export interface ChannelPost {
  /** "<channel>/<number>", as Telegram writes it in data-post. */
  key: string;
  channel: string;
  number: number;
  url: string;
  text: string;
  /** Token mint named in the post's links (Jupiter, pump.fun, Birdeye, Solscan token pages). */
  mint: string | null;
  /** Every link in the post's text, in order. */
  links: string[];
  postedAt: string | null;
}

/** The hrefs of a post's text, with HTML entities decoded. */
export function linksOf(html: string): string[] {
  return (html.match(/href="[^"]+"/g) ?? []).map((h) => h.slice(6, -1).replace(/&amp;/g, "&"));
}

/** One post by number, read from the channel's web preview page that ends with it. */
export async function fetchChannelPost(channel: string, number: number, fetchFn: typeof fetch = fetch): Promise<ChannelPost | null> {
  const res = await fetchFn(`https://t.me/s/${encodeURIComponent(channel)}?before=${number + 1}`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; ReceiptsBot/1.0; +https://receipts-check.vercel.app)" },
  });
  if (!res.ok) throw new Error(`t.me/s/${channel} answered HTTP ${res.status}`);
  return parseChannelPage(await res.text()).find((p) => p.number === number) ?? null;
}

/** The page of posts just before `before` (about 20), oldest first; used to walk a channel's history. */
export async function fetchChannelPageBefore(channel: string, before: number, fetchFn: typeof fetch = fetch): Promise<ChannelPost[]> {
  const res = await fetchFn(`https://t.me/s/${encodeURIComponent(channel)}?before=${before}`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; ReceiptsBot/1.0; +https://receipts-check.vercel.app)" },
  });
  if (!res.ok) throw new Error(`t.me/s/${channel} answered HTTP ${res.status}`);
  return parseChannelPage(await res.text()).filter((p) => p.number < before);
}

const MINT_LINK_PATTERNS = [
  /jup\.ag\/swap\/(?:SOL|USDC)-([1-9A-HJ-NP-Za-km-z]{32,44})/,
  /pump\.fun\/(?:coin\/)?([1-9A-HJ-NP-Za-km-z]{32,44})/,
  /birdeye\.so\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})/,
  /solscan\.io\/token\/([1-9A-HJ-NP-Za-km-z]{32,44})/,
  /gmgn\.ai\/sol\/token\/(?:[A-Za-z0-9]+_)?([1-9A-HJ-NP-Za-km-z]{32,44})/,
];

export function mintFromLinks(html: string): string | null {
  for (const href of html.match(/href="[^"]+"/g) ?? []) {
    for (const re of MINT_LINK_PATTERNS) {
      const m = href.match(re);
      if (m && m[1] !== "So11111111111111111111111111111111111111112") return m[1];
    }
  }
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, code: string) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[code.toLowerCase()] ?? m;
  });
}

/** Message HTML to plain text: line breaks kept, links reduced to their text. */
export function messageHtmlToText(html: string): string {
  const withBreaks = html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div)>/gi, "\n");
  return decodeEntities(withBreaks.replace(/<[^>]+>/g, ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function parseChannelPage(html: string): ChannelPost[] {
  const posts: ChannelPost[] = [];
  const blocks = html.split(/(?=<div class="tgme_widget_message_wrap)/);
  for (const block of blocks) {
    const keyMatch = block.match(/data-post="([A-Za-z0-9_]+)\/(\d+)"/);
    if (!keyMatch) continue;
    const textMatch = block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    if (!textMatch) continue;
    const text = messageHtmlToText(textMatch[1]);
    if (!text) continue;
    const timeMatch = block.match(/<time[^>]*datetime="([^"]+)"/);
    const channel = keyMatch[1];
    const number = Number(keyMatch[2]);
    posts.push({
      key: `${channel}/${number}`,
      channel,
      number,
      url: `https://t.me/${channel}/${number}`,
      text,
      mint: mintFromLinks(textMatch[1]),
      links: linksOf(textMatch[1]),
      postedAt: timeMatch ? new Date(timeMatch[1]).toISOString() : null,
    });
  }
  return posts.sort((a, b) => a.number - b.number);
}

export async function fetchChannelPosts(channel: string, fetchFn: typeof fetch = fetch): Promise<ChannelPost[]> {
  const res = await fetchFn(`https://t.me/s/${encodeURIComponent(channel)}`, {
    headers: { "user-agent": "Mozilla/5.0 (compatible; ReceiptsBot/1.0; +https://receipts-check.vercel.app)" },
  });
  if (!res.ok) throw new Error(`t.me/s/${channel} answered HTTP ${res.status}`);
  return parseChannelPage(await res.text());
}
