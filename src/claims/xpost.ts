/**
 * Reads the text of a public X (Twitter) post from its link, through X's public oEmbed
 * endpoint (no key, no login). The checker then runs on that text as if it had been pasted.
 */

import { captureError } from "../observability.js";

const X_STATUS_RE =
  /https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{5,25})[^\s]*/i;

export const X_OEMBED_ENDPOINT = "https://publish.x.com/oembed";

export class XPostUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XPostUnavailableError";
  }
}

export interface XPostLink {
  /** The link as it appeared in the message. */
  raw: string;
  user: string;
  statusId: string;
  /** The twitter.com form oEmbed expects. */
  canonicalUrl: string;
}

export interface XPost {
  link: XPostLink;
  text: string;
  author: string;
  /** X cuts long posts in embeds and ends them with "…" and a t.co link. */
  truncated: boolean;
}

export function findXPostLink(text: string): XPostLink | null {
  const match = X_STATUS_RE.exec(text);
  if (!match) return null;
  return {
    raw: match[0],
    user: match[1],
    statusId: match[2],
    canonicalUrl: `https://twitter.com/${match[1]}/status/${match[2]}`,
  };
}

const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
  "&mdash;": "—",
};

function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&[a-z]+;|&#39;/gi, (m) => ENTITIES[m.toLowerCase()] ?? m);
}

/** The post text from oEmbed's blockquote: line breaks kept, link text kept, t.co links dropped. */
export function textFromOembedHtml(html: string): { text: string; truncated: boolean } {
  const p = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(html);
  if (!p) return { text: "", truncated: false };
  const withBreaks = p[1].replace(/<br\s*\/?>/gi, "\n");
  // A cashtag or mention is a link whose text is the token; a bare t.co link is only a pointer.
  const linksResolved = withBreaks.replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (_, inner: string) =>
    /^https?:\/\/t\.co\//i.test(inner.trim()) ? "" : inner
  );
  const text = decodeEntities(linksResolved.replace(/<[^>]+>/g, ""))
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
  return { text, truncated: /…\s*$/.test(text) };
}

export async function fetchXPost(link: XPostLink, fetchFn: typeof fetch = fetch): Promise<XPost> {
  const url = `${X_OEMBED_ENDPOINT}?url=${encodeURIComponent(link.canonicalUrl)}&omit_script=1&dnt=true`;
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { Accept: "application/json" }, redirect: "follow" });
  } catch (caught) {
    captureError(caught, "claims/xpost.ts:fetch", "warning");
    throw new XPostUnavailableError("Could not reach X to read that post. Paste its text instead.");
  }
  if (res.status === 404 || res.status === 403) {
    throw new XPostUnavailableError(
      "That X post is not public (deleted, protected or age-restricted). Paste its text instead."
    );
  }
  if (!res.ok) {
    captureError(`X oEmbed answered HTTP ${res.status}`, "claims/xpost.ts:status", "warning");
    throw new XPostUnavailableError(`X did not return that post (HTTP ${res.status}). Paste its text instead.`);
  }
  const data = (await res.json().catch(() => null)) as { html?: string; author_name?: string } | null;
  const { text, truncated } = textFromOembedHtml(String(data?.html || ""));
  if (!text) {
    throw new XPostUnavailableError("That X post has no text to check. Paste its text instead.");
  }
  return { link, text, author: String(data?.author_name || link.user), truncated };
}

/**
 * If the message holds an X post link: `checkText` is the post's text plus whatever else the user
 * wrote (what the claims are read from), and `inputPost` adds the source on its own line so the
 * receipt shows where the post came from. The link's digits never reach the claim reader.
 */
export async function expandXPostLink(
  message: string,
  fetchFn: typeof fetch = fetch
): Promise<{ checkText: string; inputPost: string; post: XPost | null }> {
  const link = findXPostLink(message);
  if (!link) return { checkText: message, inputPost: message, post: null };
  const post = await fetchXPost(link, fetchFn);
  const rest = message.replace(link.raw, "").trim();
  const checkText = rest ? `${post.text}\n\n${rest}` : post.text;
  const source = `Source: https://x.com/${link.user}/status/${link.statusId} (@${link.user})${
    post.truncated ? ", shortened by X in embeds" : ""
  }`;
  return { checkText, inputPost: `${checkText}\n\n${source}`, post };
}
