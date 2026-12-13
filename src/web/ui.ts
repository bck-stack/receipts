import type { EvidenceBundle } from "../bundle/canonical.js";
import { formatNetworkLabel, networkOfBundle, type CallSummary, type CallerNetworkSlice, type CopyGroup } from "../watch/scorecard.js";
import { buildWeeklyReport } from "../bundle/report.js";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function summarizeVerdictCounts(bundle: EvidenceBundle) {
  const counts = { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 0 };
  for (const v of bundle.verdicts) {
    counts[v.verdict]++;
  }
  const mismatchCount = counts.FALSE + counts.MISLEADING;
  const total = bundle.verdicts.length;
  let headline = "No verifiable claims found";
  if (total > 0) {
    if (mismatchCount > 0) {
      headline = `${mismatchCount} of ${total} ${total === 1 ? "claim" : "claims"} ${mismatchCount === 1 ? "doesn't" : "don't"} match the data`;
    } else if (counts.TRUE > 0 && counts.UNVERIFIABLE === 0) {
      headline = `All ${counts.TRUE} ${counts.TRUE === 1 ? "claim matches" : "claims match"} the data`;
    } else if (counts.TRUE > 0) {
      headline = `${counts.TRUE} of ${total} claims match the data`;
    } else {
      headline = `${total} ${total === 1 ? "claim cannot" : "claims cannot"} be checked on-chain`;
    }
  }
  return { counts, mismatchCount, total, headline };
}

/** "2026-12-03 08:31 UTC": receipts are permanent links, so the date is always shown. */
function formatUtcTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toISOString().slice(0, 10)} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

function verdictDisplayLabel(verdict: string): string {
  return verdict === "UNVERIFIABLE" ? "Can't check" : verdict;
}

/** Tickers are shown upper-case ($BONK), whatever case the data source uses. */
function displaySymbol(symbol: string): string {
  return symbol.trim().replace(/^\$/, "").toUpperCase();
}

function renderTokenHeaderHtml(symbol: string, name: string): string {
  const sym = displaySymbol(symbol);
  const nm = name.trim();
  if (!nm || nm.toLowerCase() === sym.toLowerCase()) {
    return `<span class="token-pill">${escapeHtml(sym)}</span>`;
  }
  return `<span class="token-pill">${escapeHtml(sym)}</span><strong>${escapeHtml(nm)}</strong>`;
}

function renderTallyPillsHtml(counts: {
  TRUE: number;
  FALSE: number;
  MISLEADING: number;
  UNVERIFIABLE: number;
}): string {
  return [
    `<span class="badge badge-TRUE">${counts.TRUE} True</span>`,
    `<span class="badge badge-FALSE">${counts.FALSE} False</span>`,
    counts.MISLEADING > 0
      ? `<span class="badge badge-MISLEADING">${counts.MISLEADING} Misleading</span>`
      : "",
    counts.UNVERIFIABLE > 0
      ? `<span class="badge badge-UNVERIFIABLE">${counts.UNVERIFIABLE} Can't check</span>`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function hasPaidData(bundle: EvidenceBundle): boolean {
  return Boolean(bundle.costs && bundle.costs.dataCostUsd > 0);
}

function renderCostSummary(bundle: EvidenceBundle): string {
  const paidSources = (bundle.sources || []).filter((s) => (s.paidUsd || 0) > 0 || Boolean(s.paymentTx)).length;
  const count = paidSources || bundle.costs?.paymentTxs?.length || 0;
  if (bundle.costs && bundle.costs.dataCostUsd > 0) {
    const labelCount = count || 1;
    return `This check bought ${labelCount} data point${labelCount === 1 ? "" : "s"} from CoinGecko for $${bundle.costs.dataCostUsd.toFixed(3)} on Solana`;
  }
  return "Data: CoinGecko API";
}

const SHARED_CSS = `
:root {
  --bg: #f7f5f0;
  --surface: #ffffff;
  --surface-alt: #f1eee6;
  --ink: #14181f;
  --muted: #525b68;
  --border: #ddd7ca;
  --true-bg: #e7f5ee;
  --true-fg: #126b3d;
  --false-bg: #fdecec;
  --false-fg: #b42318;
  --mislead-bg: #fef6e0;
  --mislead-fg: #8a5300;
  --unver-bg: #eef0f4;
  --unver-fg: #3e4756;
  --accent: #14181f;
  --link: #0f4c81;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  line-height: 1.5;
  overflow-x: hidden;
}
a { color: var(--link); }
a:focus-visible, button:focus-visible, textarea:focus-visible, input:focus-visible, summary:focus-visible {
  outline: 3px solid var(--link);
  outline-offset: 2px;
}
.wrap { max-width: 840px; margin: 0 auto; padding: 20px 20px 56px; }
header.topbar { margin-bottom: 26px; }
.topbar-row { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px 16px; }
.brand { display: inline-flex; align-items: center; gap: 10px; font-size: 1.15rem; font-weight: 800; letter-spacing: -0.01em; margin: 0; color: var(--ink); text-decoration: none; }
.brand-mark { width: 30px; height: 30px; border-radius: 8px; background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%2314181f'/%3E%3Cpath d='M9 8h14v17l-3.5-2-3.5 2-3.5-2L9 25z' fill='%23fff'/%3E%3Cpath d='M12 14l3 3 5-6' stroke='%23126b3d' stroke-width='2.6' fill='none' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E") center / cover; }
.topnav { display: flex; flex-wrap: wrap; gap: 4px; }
.topnav a { color: var(--muted); text-decoration: none; font-size: 0.92rem; font-weight: 600; padding: 6px 12px; border-radius: 999px; }
.topnav a:hover { background: #ebe8df; color: var(--ink); }
.topnav a[aria-current="page"] { background: var(--ink); color: #fff; }
.sub { color: var(--muted); font-size: 0.94rem; margin: 4px 0 0; }
.topbar .sub { font-size: 0.98rem; margin-top: 14px; }
.hero-title { font-size: clamp(1.7rem, 4.6vw, 2.4rem); line-height: 1.12; letter-spacing: -0.03em; margin: 0 0 10px; }
.hero-lead { color: var(--muted); font-size: 1.05rem; margin: 0 0 22px; max-width: 640px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: 0 1px 2px rgba(20,24,31,0.05), 0 8px 28px rgba(20,24,31,0.06);
  padding: clamp(18px, 3vw, 24px);
  margin-bottom: 18px;
}
.hero-card { border-left: 5px solid var(--ink); }
.hero-card.has-false { border-left-color: var(--false-fg); }
.hero-card.all-true { border-left-color: var(--true-fg); }
.hero-headline { font-size: 1.45rem; font-weight: 750; margin: 6px 0 10px; letter-spacing: -0.02em; line-height: 1.22; }
.token-row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.token-pill + strong { margin-left: 8px; }
.token-row > .token-pill + strong { margin-left: 0; }
.token-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--ink);
  color: #fff;
  font-weight: 750;
  font-size: 0.86rem;
  padding: 4px 10px;
  border-radius: 999px;
}
label { display: block; font-weight: 650; margin-bottom: 8px; }
textarea {
  width: 100%; min-height: 120px; padding: 14px; font: inherit; font-size: 1rem; line-height: 1.5;
  border: 1px solid #c9c3b6; border-radius: 12px; background: #fff; color: var(--ink); resize: vertical;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.bookmarklet-row { margin: 14px 0 0; font-size: 14px; color: var(--muted, #525b68); }
.bookmarklet { display: inline-block; padding: 2px 10px; border: 1px dashed currentColor; border-radius: 999px; font-weight: 600; text-decoration: none; cursor: grab; }
textarea:focus { outline: none; border-color: var(--ink); box-shadow: 0 0 0 3px rgba(20,24,31,0.12); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; }
button, .btn-link {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  background: var(--accent); color: #fff; border: 1px solid var(--accent);
  border-radius: 10px; padding: 10px 16px; font: inherit; font-size: 0.92rem; font-weight: 650;
  cursor: pointer; text-decoration: none; transition: background 0.15s ease, border-color 0.15s ease;
}
button:hover, .btn-link:hover { background: #2a303a; border-color: #2a303a; }
button.secondary, .btn-link.secondary {
  background: #fff; color: var(--ink); border-color: #c9c3b6;
}
button.secondary:hover, .btn-link.secondary:hover { background: #f3f1ec; border-color: #a9a294; }
button.big { padding: 13px 22px; font-size: 1rem; border-radius: 12px; }
button:disabled { opacity: 0.55; cursor: not-allowed; }
.example-row { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 12px; }
.example-label { font-size: 0.85rem; font-weight: 650; color: var(--muted); }
.status-box { padding: 12px 14px; border: 1px solid var(--border); border-radius: 8px; background: #fff; margin-bottom: 16px; font-size: 0.94rem; }
.status-box.error { border-color: var(--false-fg); background: var(--false-bg); color: var(--false-fg); }
.steps { list-style: none; padding: 0; margin: 8px 0 0; font-size: 0.88rem; color: var(--muted); }
.badge {
  display: inline-block; padding: 3px 9px; font-size: 0.78rem; font-weight: 700;
  letter-spacing: 0.03em; border-radius: 999px;
}
.badge-TRUE { background: var(--true-bg); color: var(--true-fg); }
.badge-FALSE { background: var(--false-bg); color: var(--false-fg); }
.badge-MISLEADING { background: var(--mislead-bg); color: var(--mislead-fg); }
.badge-UNVERIFIABLE { background: var(--unver-bg); color: var(--unver-fg); }
.claim-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 14px;
  box-shadow: 0 1px 2px rgba(20,24,31,0.04);
  padding: 18px;
  margin-bottom: 12px;
}
.claim-quote {
  font-size: 1rem;
  font-weight: 650;
  margin: 8px 0 12px;
  color: var(--ink);
  overflow-wrap: anywhere;
}
.compare-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-bottom: 10px;
}
.compare-box {
  background: var(--surface-alt);
  border-radius: 8px;
  padding: 10px 12px;
}
.compare-box.actual-FALSE, .compare-box.actual-MISLEADING {
  background: var(--false-bg);
}
.compare-box.actual-TRUE {
  background: var(--true-bg);
}
.compare-kicker {
  font-size: 0.75rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--muted);
  font-weight: 700;
}
.compare-val {
  font-size: 1.25rem;
  font-weight: 750;
  margin-top: 2px;
  overflow-wrap: anywhere;
}
details { margin-top: 8px; }
summary { cursor: pointer; font-weight: 650; font-size: 0.88rem; color: var(--link); }
pre { background: #f3f1eb; padding: 11px; border-radius: 6px; overflow-x: auto; font-size: 0.78rem; border: 1px solid var(--border); white-space: pre-wrap; word-break: break-all; }
.section-h { font-size: 1.08rem; margin: 0 0 10px; letter-spacing: -0.01em; }
.how-steps { margin: 0; padding-left: 1.3rem; display: grid; gap: 10px; font-size: 0.94rem; }
.how-steps li::marker { font-weight: 750; }
.legend { display: grid; grid-template-columns: max-content 1fr; gap: 8px 12px; margin: 0; font-size: 0.92rem; align-items: baseline; }
.legend dt { margin: 0; }
.legend dd { margin: 0; color: var(--ink); }
.vsteps { list-style: none; margin: 0 0 12px; padding: 0; }
.vsteps li { display: flex; gap: 12px; align-items: flex-start; padding: 9px 0; border-top: 1px solid var(--border); }
.vsteps li:first-child { border-top: 0; }
.vsteps .vicon { flex: 0 0 28px; height: 28px; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-weight: 700; background: #eef0f3; color: #525b68; }
.vsteps li.run .vicon { background: #fff4d6; color: #8a5a00; }
.vsteps li.ok .vicon { background: #dcf3e6; color: #11633a; }
.vsteps li.bad .vicon { background: #fde2e2; color: #9b1c1c; }
.vsteps .vdetail { font-size: 0.86rem; color: #525b68; word-break: break-all; margin-top: 2px; }
table.mini { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
table.mini th, table.mini td { text-align: left; padding: 6px 8px; border-top: 1px solid var(--border); }
table.mini th { color: var(--muted, #525b68); font-size: 0.78rem; text-transform: uppercase; }
.brag-finding { margin: 6px 0 18px; padding: 14px 16px; border: 1px solid var(--border); border-left: 4px solid #126b3d; border-radius: 10px; background: var(--card, #fff); }
.brag-k { margin: 0 0 4px; font-size: 0.74rem; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; color: #126b3d; }
.brag-t { margin: 0; font-size: 0.98rem; line-height: 1.5; }
.brag-link { display: inline-block; margin-top: 6px; font-weight: 600; font-size: 0.92rem; }
.live-watch { margin: 0 0 14px; padding: 10px 14px; border: 1px solid var(--border); border-radius: 10px; background: var(--card, #fff); font-size: 0.92rem; line-height: 1.5; }
.live-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #1f9d55; margin-right: 8px; vertical-align: 1px; box-shadow: 0 0 0 3px rgba(31,157,85,.18); }
.auto-band { margin: 0 0 18px; padding: 14px 16px; border: 1px solid var(--border); border-radius: 14px; background: var(--surface); box-shadow: 0 1px 2px rgba(20,24,31,0.04); }
.auto-band-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px 12px; margin-bottom: 8px; font-size: 0.92rem; }
.auto-band-title { display: inline-flex; align-items: center; font-weight: 750; color: var(--ink); }
.auto-stats { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 10px; }
.auto-stat { display: inline-block; padding: 3px 9px; border-radius: 999px; background: var(--surface-alt); color: var(--ink); font-size: 0.82rem; font-weight: 600; }
.auto-list { list-style: none; margin: 0; padding: 0; }
.auto-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; padding: 7px 0; border-top: 1px solid var(--border); font-size: 0.9rem; line-height: 1.45; }
.auto-list li:first-child { border-top: 0; padding-top: 2px; }
.auto-list .when { color: var(--muted); margin-left: auto; font-size: 0.82rem; }
.net-pill { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 0.72rem; font-weight: 700; letter-spacing: 0.02em; background: var(--unver-bg); color: var(--unver-fg); }
.net-pill.net-solana { background: var(--true-bg); color: var(--true-fg); }
.net-filter { display: inline-flex; flex-wrap: wrap; gap: 6px; margin: 8px 0 4px; }
.net-filter button { padding: 6px 12px; font-size: 0.84rem; border-radius: 999px; }
.net-filter button[aria-pressed="true"] { background: var(--ink); color: #fff; border-color: var(--ink); }
.net-filter button[aria-pressed="false"] { background: #fff; color: var(--ink); border-color: #c9c3b6; }
.mini-list { list-style: none; margin: 0; padding: 0; }
.mini-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 9px 0; border-top: 1px solid var(--border); font-size: 0.92rem; }
.mini-list li:first-child { border-top: 0; padding-top: 0; }
.mini-list .when { color: var(--muted); margin-left: auto; font-size: 0.84rem; }
footer { margin-top: 26px; padding-top: 14px; border-top: 1px solid var(--border); color: var(--muted); font-size: 0.84rem; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
@media (max-width: 600px) {
  .wrap { padding: 14px 12px 44px; overflow-x: hidden; }
  .hero-headline { font-size: 1.24rem; }
  .compare-grid { grid-template-columns: 1fr; }
  .compare-val { font-size: 1.12rem; }
  .actions button, .actions .btn-link { padding: 8px 11px; font-size: 0.85rem; }
  .legend { grid-template-columns: 1fr; gap: 4px; }
  .legend dd { margin-bottom: 8px; }
  .mini-list .when, .auto-list .when { margin-left: 0; width: 100%; }
}
`;

const NAV: Array<[string, string]> = [
  ["/", "Check a post"],
  ["/recent", "Recent"],
  ["/channels", "Channels"],
  ["/report", "Report"],
  ["/verify", "Verify"],
];

/** Brand and navigation shown at the top of every page; `current` marks the open page. */
function topbar(current: string, sub = ""): string {
  const links = NAV.map(
    ([href, label]) => `<a href="${href}"${href === current ? ' aria-current="page"' : ""}>${label}</a>`
  ).join("");
  return `<header class="topbar">
      <div class="topbar-row">
        <a href="/" class="brand"><span class="brand-mark" aria-hidden="true"></span>Receipts</a>
        <nav class="topnav" aria-label="Receipts">${links}</nav>
      </div>
      ${sub ? `<p class="sub">${sub}</p>` : ""}
    </header>`;
}

/** Inline icon so browsers do not request /favicon.ico on every page. */
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#14181f"/><path d="M9 8h14v17l-3.5-2-3.5 2-3.5-2L9 25z" fill="#fff"/><path d="M12 14l3 3 5-6" stroke="#126b3d" stroke-width="2.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const FAVICON_LINK = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png" />`;

const UNSEALED_NOTE = "Not sealed on Solana: no seal transaction was sent for this check. You can still recheck the receipt's fingerprint under Proof.";

export interface HomeChannelTotals {
  totalChecks: number;
  totalAudits: number;
  callers: number;
  copyGroups: number;
  withdrawn: number;
}

export interface HomePageOptions {
  /** Most recent receipts, newest first (shown under the form). */
  recent?: EvidenceBundle[];
  /** True when a sealing wallet is configured, so new checks are written to Solana. */
  sealing?: boolean;
  /** Public origin (https://host) for absolute share-card URLs. */
  origin?: string;
  /** The newest receipt the channel watch made on its own, shown as a live line on top. */
  latestWatch?: EvidenceBundle | null;
  /** Up to 3 newest receipts made by the autonomous watch, shown above the form. */
  recentWatch?: EvidenceBundle[];
  /** Cached /channels summary totals shown in the autonomous watch band above the form. */
  channelTotals?: HomeChannelTotals | null;
  /** Clock for "x minutes ago" (tests pass a fixed value). */
  nowMs?: number;
  /** All call audits added up (from the cached report), shown as the finding under the title. */
  callSummary?: CallSummary | null;
}

/** One line under the title: what the call audits found, with a link to the full report. */
export function renderBragFindingHtml(cs: CallSummary | null | undefined): string {
  if (!cs || cs.audits < 50 || !cs.entrySettled || !cs.holdKnown || cs.medianHoldMultiple === null) return "";
  const heldPct = Math.round(((cs.entryHeld + cs.peakHeld) / (cs.entrySettled + cs.peakSettled)) * 100);
  const downPct = Math.round((cs.holdersDown / cs.holdKnown) * 100);
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dm = (iso: string) => `${Number(iso.slice(8, 10))} ${MON[Number(iso.slice(5, 7)) - 1]}`;
  const span = cs.firstBragAt && cs.lastBragAt ? ` posted ${escapeHtml(dm(cs.firstBragAt))} to ${escapeHtml(dm(cs.lastBragAt))}` : "";
  return `<section class="brag-finding" aria-label="What a brag is worth">
        <p class="brag-k">What a brag is worth</p>
        <p class="brag-t">Receipts audited <strong>${cs.audits.toLocaleString("en-US")}</strong> "x17 call" brags by ${cs.callers} callers${span}. The numbers in them held up <strong>${heldPct}%</strong> of the time, yet a follower who bought at the call and still holds is at <strong>x${cs.medianHoldMultiple}</strong> (median), and <strong>${downPct}%</strong> are below their entry.</p>
        <a class="brag-link" href="/channels#findings">See every caller and receipt</a>
      </section>`;
}

function renderRecentMiniHtml(bundles: EvidenceBundle[], showEmptyFallback = false): string {
  if (!bundles.length) {
    if (!showEmptyFallback) return "";
    return `<section class="card" aria-labelledby="latest-h">
        <h2 id="latest-h" class="section-h">Latest receipts</h2>
        <p class="sub" style="margin:0;">The latest checks are the automatic ones above; checks run by visitors appear here.</p>
        <p class="sub" style="margin:10px 0 0;"><a href="/recent">All recent checks</a> · <a href="/report">Weekly report</a></p>
      </section>`;
  }
  const items = bundles
    .map((b) => {
      const { headline } = summarizeVerdictCounts(b);
      return `<li><span class="token-pill">${escapeHtml(displaySymbol(b.token.symbol))}</span><a href="/r/${encodeURIComponent(b.id)}">${escapeHtml(headline)}</a><span class="when">${escapeHtml(formatUtcTime(b.createdAt))}${b.seal?.signature ? (b.seal.network === "devnet" ? " · sealed on Solana devnet" : " · sealed on Solana") : ""}</span></li>`;
    })
    .join("");
  return `<section class="card" aria-labelledby="latest-h">
        <h2 id="latest-h" class="section-h">Latest receipts</h2>
        <ul class="mini-list">${items}</ul>
        <p class="sub" style="margin:10px 0 0;"><a href="/recent">All recent checks</a> · <a href="/report">Weekly report</a></p>
      </section>`;
}

/** Longest text accepted from a ?post= link; longer input must be pasted. */
export const MAX_LINKED_POST_CHARS = 2000;

/** Bookmarklet: opens Receipts with the current page (an X post) in ?post=. */
export function bookmarkletHref(origin: string): string {
  return `javascript:(()=>{location.href=${JSON.stringify(origin + "/?post=")}+encodeURIComponent(location.href)})()`;
}

export function renderHomePage(opts: HomePageOptions = {}): string {
  const shownWatch = (opts.recentWatch && opts.recentWatch.length > 0 ? opts.recentWatch : opts.latestWatch ? [opts.latestWatch] : []).slice(0, 3);
  const watchIds = new Set(shownWatch.filter((b) => /^https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)\s/.test(b.inputPost)).map((b) => b.id));
  const rawRecent = opts.recent || [];
  const recent = rawRecent.filter((b) => !watchIds.has(b.id)).slice(0, 3);
  const showEmptyLatest = rawRecent.length > 0 && recent.length === 0;
  const sealStep = opts.sealing
    ? "All raw CoinGecko responses are fingerprinted into one receipt, and the fingerprint is written to Solana. Anyone can recheck it later and confirm nothing was edited."
    : "All raw CoinGecko responses are fingerprinted into one receipt with a shareable link. Anyone can recheck the fingerprint on the <a href=\"/verify\">verify page</a> and confirm nothing was edited.";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Receipts — Fact-Check Solana Token Posts</title>
  <meta name="description" content="Paste a Solana token post. Receipts checks every number in it against live CoinGecko onchain data and gives you a shareable, hash-verified receipt." />
  ${homeShareMeta(opts.origin)}
  ${FAVICON_LINK}
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div class="wrap">
    ${topbar("/")}

    <main>
      ${renderAutonomousBandHtml({
        recentWatch: opts.recentWatch,
        latestWatch: opts.latestWatch ?? null,
        channelTotals: opts.channelTotals ?? null,
        callSummary: opts.callSummary ?? null,
        nowMs: opts.nowMs ?? Date.now(),
      })}
      <h1 class="hero-title">Is that coin post true?</h1>
      <p class="hero-lead">Fact-check any Solana coin post against live CoinGecko numbers in seconds. Every verdict comes with the data behind it and a receipt sealed on Solana.</p>
      ${renderBragFindingHtml(opts.callSummary)}
      <section class="card" aria-label="Check claims">
        <form id="check-form">
          <label for="post-input">Paste a crypto post, an X post link, a token address, or $TICKER with claims</label>
          <textarea id="post-input" name="post" placeholder="Example: $JUP up 300% today, liquidity $3.5M, listed on Binance"></textarea>
          <div class="actions">
            <button id="submit-btn" type="submit" class="big">Check post</button>
          </div>
          <div class="example-row" aria-label="Try an example">
            <span class="example-label">Try an example:</span>
            <button type="button" class="secondary ex-btn" data-post="$JUP JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN listed on Binance, market cap over $100M, liquidity over $1M">All true</button>
            <button type="button" class="secondary ex-btn" data-post="$JUP JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN up 300% today, liquidity $500M, top 10 wallets hold under 5%">Mostly false</button>
            <button type="button" class="secondary ex-btn" data-post="$BONK DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263 market cap over $100M, up 400% today, team is fully doxxed">Mixed</button>
          </div>
          ${opts.origin ? `<p class="bookmarklet-row">Reading X? Drag <a class="bookmarklet" href="${escapeHtml(bookmarkletHref(opts.origin))}" title="Drag me to your bookmarks bar">Check on Receipts</a> to your bookmarks bar, then click it on any post to check it here.</p>` : ""}
        </form>
      </section>

      <div id="status-area" aria-live="polite"></div>
      <section id="result-area" aria-label="Fact-check results"></section>

      ${renderRecentMiniHtml(recent, showEmptyLatest)}

      <section class="card" aria-labelledby="how-h">
        <h2 id="how-h" class="section-h">How a check works</h2>
        <ol class="how-steps">
          <li><strong>Read the post.</strong> Receipts pulls out every claim with a number or a yes/no fact in it: price moves, market cap, FDV, liquidity, 24h volume, holder count, top-wallet share, whether the team can still create tokens or freeze wallets, token age, pool count, exchange listings, all-time high and trending.</li>
          <li><strong>Check it against CoinGecko.</strong> The token is matched on Solana and each claim is compared with live CoinGecko onchain data using fixed tolerances: ±10% for dollar amounts and counts, ±2 points for percentages, ±2 days for age. The verdict is decided by code, not by a language model.</li>
          <li><strong>Keep the evidence.</strong> ${sealStep}</li>
        </ol>
      </section>

      <section class="card" aria-labelledby="legend-h">
        <h2 id="legend-h" class="section-h">What the labels mean</h2>
        <dl class="legend">
          <dt><span class="badge badge-TRUE">TRUE</span></dt><dd>The number matches CoinGecko within tolerance.</dd>
          <dt><span class="badge badge-FALSE">FALSE</span></dt><dd>The number is outside tolerance. The card shows the claimed and the actual value side by side.</dd>
          <dt><span class="badge badge-MISLEADING">MISLEADING</span></dt><dd>The number is real, but for a different time window than the post says, such as a 1-hour move posted as a 24-hour gain.</dd>
          <dt><span class="badge badge-UNVERIFIABLE">Can't check</span></dt><dd>CoinGecko does not publish it (LP locks, "team is doxxed"). Receipts says so instead of guessing.</dd>
        </dl>
      </section>

      <section class="card" aria-labelledby="agents-h">
        <h2 id="agents-h" class="section-h">For agents</h2>
        <p class="sub" style="margin:0 0 8px;">AI agents can pay $0.03 USDC on Solana via x402 per check for verdicts and a Solana-sealed receipt.</p>
        <pre class="mono" style="margin:0;white-space:pre-wrap;word-break:break-all;">curl -i -X POST ${escapeHtml(opts.origin || "https://receipts-check.vercel.app")}/api/x402/check -H "Content-Type: application/json" -d '{"post":"$JUP up 300% today"}'</pre>
      </section>
    </main>

    <footer>
      <span>Numbers checked against CoinGecko onchain data for Solana tokens. Not financial advice.</span>
      <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Data by CoinGecko API</a>
    </footer>
  </div>

  <script>
    const form = document.getElementById("check-form");
    const input = document.getElementById("post-input");
    const submitBtn = document.getElementById("submit-btn");
    const statusArea = document.getElementById("status-area");
    const resultArea = document.getElementById("result-area");

    function esc(s) {
      return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }

    function fmtUtc(iso) {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return iso;
      return d.toISOString().slice(0, 10) + " " + String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0") + " UTC";
    }

    function buildHeadline(verdicts) {
      let t = 0, f = 0, m = 0, u = 0;
      for (const v of verdicts) {
        if (v.verdict === "TRUE") t++;
        else if (v.verdict === "FALSE") f++;
        else if (v.verdict === "MISLEADING") m++;
        else u++;
      }
      const bad = f + m, n = verdicts.length;
      if (n === 0) return { t, f, m, u, bad, text: "No verifiable claims found" };
      if (bad > 0) return { t, f, m, u, bad, text: bad + " of " + n + (n === 1 ? " claim" : " claims") + (bad === 1 ? " doesn't" : " don't") + " match the data" };
      if (t > 0 && u === 0) return { t, f, m, u, bad, text: "All " + t + (t === 1 ? " claim matches" : " claims match") + " the data" };
      if (t > 0) return { t, f, m, u, bad, text: t + " of " + n + (n === 1 ? " claim matches" : " claims match") + " the data" };
      return { t, f, m, u, bad, text: n + (n === 1 ? " claim" : " claims") + " can't be checked on-chain" };
    }

    function renderError(msg) {
      statusArea.innerHTML = '<div class="status-box error" role="alert">' + esc(msg) + '</div>';
    }

    function renderBundle(b) {
      const verdicts = b.verdicts || [];
      const sum = buildHeadline(verdicts);
      const cls = sum.bad > 0 ? "has-false" : (sum.t > 0 ? "all-true" : "");
      const tally =
        '<span class="badge badge-TRUE">' + sum.t + ' True</span> ' +
        '<span class="badge badge-FALSE">' + sum.f + ' False</span>' +
        (sum.m > 0 ? ' <span class="badge badge-MISLEADING">' + sum.m + ' Misleading</span>' : '') +
        (sum.u > 0 ? ' <span class="badge badge-UNVERIFIABLE">' + sum.u + ' Can\\'t check</span>' : '');
      const resNote = b.token && b.token.resolutionNote ? '<p class="sub">' + esc(b.token.resolutionNote) + '</p>' : '';

      const cards = verdicts.map((v) => {
        const badgeText = v.verdict === "UNVERIFIABLE" ? "Can't check" : v.verdict;
        return '<div class="claim-card">' +
          '<span class="badge badge-' + esc(v.verdict) + '">' + esc(badgeText) + '</span>' +
          '<p class="claim-quote">"' + esc(v.claim.rawText) + '"</p>' +
          '<div class="compare-grid">' +
            '<div class="compare-box"><div class="compare-kicker">Claimed</div><div class="compare-val">' + esc(v.claimedDisplay) + '</div></div>' +
            '<div class="compare-box actual-' + esc(v.verdict) + '"><div class="compare-kicker">Actually</div><div class="compare-val">' + esc(v.observedDisplay) + '</div></div>' +
          '</div>' +
          '<p style="margin:0;font-size:0.94rem;">' + esc(v.sentence || v.reason) + '</p>' +
          '<details><summary>See the data</summary><pre class="mono">Source: ' + esc(v.sourceUrl) + '\\nChecked: ' + esc(v.fetchedAt) + '</pre></details>' +
        '</div>';
      }).join("");

      const costLine = (b.costs && b.costs.dataCostUsd > 0)
        ? 'Data cost: $' + b.costs.dataCostUsd.toFixed(3) + ' · paid on Solana'
        : 'Data: CoinGecko API';
      const hasSig = Boolean(b.seal && b.seal.signature && b.seal.explorerUrl);
      const sealHeadline = hasSig
        ? 'This receipt is sealed on Solana (' + esc(b.seal.network) + '): anyone can check it hasn\\'t been changed.'
        : ${JSON.stringify(UNSEALED_NOTE)};
      const sigHtml = hasSig
        ? 'Solana transaction: <a href="' + esc(b.seal.explorerUrl) + '" target="_blank" rel="noreferrer">' + esc(b.seal.signature) + '</a>\\n'
        : 'Solana seal: not sent for this check\\n';

      const sym = String((b.token && b.token.symbol) || "").trim().toUpperCase();
      const nm = String((b.token && b.token.name) || "").trim();
      const tokenHeader = (!nm || nm.toLowerCase() === sym.toLowerCase())
        ? '<span class="token-pill">' + esc(sym) + '</span>'
        : '<span class="token-pill">' + esc(sym) + '</span><strong>' + esc(nm) + '</strong>';

      const shareUrl = window.location.origin + '/r/' + encodeURIComponent(b.id);
      const xIntent = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(sum.text + ' ($' + sym + ') ' + shareUrl);

      resultArea.innerHTML =
        '<div class="card hero-card ' + cls + '">' +
          '<div class="token-row">' + tokenHeader + '</div>' +
          '<div class="hero-headline">' + esc(sum.text) + '</div>' +
          '<div style="margin-bottom:8px;">' + tally + '</div>' +
          '<p class="sub">Checked ' + esc(fmtUtc(b.createdAt)) + ' · Data by CoinGecko API</p>' +
          resNote +
          '<div class="actions">' +
            '<a class="btn-link" href="/r/' + encodeURIComponent(b.id) + '">Open shareable receipt</a>' +
            '<a class="btn-link secondary" href="' + esc(xIntent) + '" target="_blank" rel="noreferrer">Share on X</a>' +
            '<button type="button" class="secondary" onclick="navigator.clipboard && navigator.clipboard.writeText(\\'' + esc(shareUrl) + '\\');this.textContent=\\'Copied!\\';">Copy link</button>' +
          '</div>' +
        '</div>' +
        (cards || '<div class="card"><p>No verifiable claims found in that post.</p></div>') +
        '<div class="card">' +
          '<p class="sub" style="margin:0 0 8px;">' + sealHeadline + '</p>' +
          '<details id="proof-section"><summary>Proof' + ((b.costs && b.costs.dataCostUsd > 0) ? ' · ' + esc(costLine) : '') + '</summary>' +
            '<pre class="mono">Token address (mint): ' + esc(b.token.address) + '\\n' +
            'Bundle SHA-256: ' + esc(b.bundleSha256) + '\\n' +
            'Memo text: ' + esc(b.seal.memo) + '\\n' +
            sigHtml + '</pre>' +
            '<p><a href="/r/' + encodeURIComponent(b.id) + '.json">Download raw JSON</a></p>' +
          '</details>' +
        '</div>';
    }

    async function runCheck(post) {
      resultArea.innerHTML = "";
      if (!post) {
        renderError("Paste a crypto post or Solana token address first.");
        return;
      }

      submitBtn.disabled = true;
      document.querySelectorAll(".ex-btn").forEach((b) => (b.disabled = true));
      const steps = [];
      const slowTimer = setTimeout(() => {
        statusArea.innerHTML = '<div class="status-box">Still fetching CoinGecko data (slow network)...<ul class="steps">' + steps.map(s => '<li>' + esc(s) + '</li>').join("") + '</ul></div>';
      }, 3000);
      statusArea.innerHTML = '<div class="status-box">Checking claims...</div>';

      try {
        const res = await fetch("/api/check/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ post }),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          renderError(errData.error || "Unable to verify claims right now.");
          return;
        }
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        let finalBundle = null;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const lines = buf.split("\\n");
          buf = lines.pop() || "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const ev = JSON.parse(line);
            if (ev.step === "error") {
              renderError(ev.error || "Check failed.");
              return;
            }
            if (ev.message) {
              steps.push(ev.message);
              statusArea.innerHTML = '<div class="status-box">Working...<ul class="steps">' + steps.map(s => '<li>' + esc(s) + '</li>').join("") + '</ul></div>';
            }
            if (ev.step === "done" && ev.bundle) {
              finalBundle = ev.bundle;
            }
          }
        }
        if (finalBundle) {
          statusArea.innerHTML = "";
          renderBundle(finalBundle);
          refreshLatest();
        }
      } catch (_err) {
        renderError("Network error while reaching Receipts API. Please retry.");
      } finally {
        clearTimeout(slowTimer);
        submitBtn.disabled = false;
        document.querySelectorAll(".ex-btn").forEach((b) => (b.disabled = false));
      }
    }

    // Put the new receipt at the top of the recent list without a reload, using the
    // server-rendered list so the wording matches the rest of the site.
    async function refreshLatest() {
      try {
        const res = await fetch("/", { cache: "no-store" });
        if (!res.ok) return;
        const doc = new DOMParser().parseFromString(await res.text(), "text/html");
        const fresh = doc.querySelector('section[aria-labelledby="latest-h"]');
        const current = document.querySelector('section[aria-labelledby="latest-h"]');
        if (fresh && current) current.replaceWith(fresh);
        else if (fresh && resultArea) resultArea.after(fresh);
      } catch (err) {
        console.warn("Could not refresh latest receipts", err);
      }
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      await runCheck(input.value.trim());
    });

    document.querySelectorAll(".ex-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const text = btn.getAttribute("data-post") || "";
        input.value = text;
        await runCheck(text.trim());
      });
    });

    // /?post=<text or X link> (the bookmarklet and shared links): fill the box and check it once.
    // The query is dropped from the address bar first, so a reload does not run it again.
    (function checkFromLink() {
      const params = new URLSearchParams(location.search);
      const linked = (params.get("post") || "").trim();
      if (!linked) return;
      history.replaceState(null, "", location.pathname);
      if (linked.length > ${MAX_LINKED_POST_CHARS}) return;
      input.value = linked;
      runCheck(linked);
    })();
  </script>
</body>
</html>`;
}

/** Receipts the channel watch made start with the post's t.me link: show where the post came from. */
export function renderWatchSourceLine(bundle: EvidenceBundle): string {
  const m = bundle.inputPost.match(/^https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)\s/);
  if (!m) return "";
  const url = `https://t.me/${m[1]}/${m[2]}`;
  const link = (u: string, label: string) => `<a href="${escapeHtml(u)}" target="_blank" rel="noreferrer">${escapeHtml(label)}</a>`;
  const brag = bundle.inputPost.match(/Call audit of (https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)):/);
  if (brag) {
    return `<p class="sub">Audited on its own: the call-tracker post ${link(brag[1], `t.me/${brag[2]}/${brag[3]}`)} credits this call · caller's post ${link(url, `t.me/${m[1]}/${m[2]}`)}</p>`;
  }
  return `<p class="sub">Found and checked on its own by the channel watch · ${link(url, `t.me/${m[1]}/${m[2]}`)}</p>`;
}

/**
 * A published correction for a receipt whose verdicts turned out wrong. It is shown on the page
 * only: the sealed bundle, its hash and its Solana memo stay exactly as they were.
 */
export function renderCorrectionHtml(correction: string | null | undefined): string {
  if (!correction) return "";
  return `<section class="card" role="note" aria-label="Correction" style="border:2px solid #b45309;background:#fffbeb;">
        <p style="margin:0 0 6px;font-weight:700;color:#92400e;">Correction</p>
        <p style="margin:0;">${escapeHtml(correction)}</p>
        <p class="sub" style="margin:8px 0 0;">The sealed receipt below is unchanged, so its fingerprint still matches the Solana memo.</p>
      </section>`;
}

export function renderSharePage(bundle: EvidenceBundle, origin: string, correction: string | null = null): string {
  const { counts, mismatchCount, headline } = summarizeVerdictCounts(bundle);
  const heroClass = mismatchCount > 0 ? "has-false" : counts.TRUE > 0 ? "all-true" : "";
  const title = `$${displaySymbol(bundle.token.symbol)}: ${headline}`;
  const hasSeal = Boolean(bundle.seal.signature && bundle.seal.explorerUrl);
  const desc = `${bundle.verdicts.length} ${bundle.verdicts.length === 1 ? "claim" : "claims"} checked for ${bundle.token.name} against CoinGecko market data${hasSeal ? " and sealed on Solana" : ""}.`;
  const pngOgUrl = `${origin}/r/${encodeURIComponent(bundle.id)}/card.png`;
  const shareUrl = `${origin}/r/${encodeURIComponent(bundle.id)}`;
  const xIntentUrl = `https://twitter.com/intent/tweet?text=${encodeURIComponent(`${title} ${shareUrl}`)}`;
  const checkedUtc = formatUtcTime(bundle.createdAt);

  const claimsHtml = bundle.verdicts
    .map(
      (v) => `<article class="claim-card">
        <span class="badge badge-${escapeHtml(v.verdict)}">${escapeHtml(verdictDisplayLabel(v.verdict))}</span>
        <p class="claim-quote">"${escapeHtml(v.claim.rawText)}"</p>
        <div class="compare-grid">
          <div class="compare-box">
            <div class="compare-kicker">Claimed</div>
            <div class="compare-val">${escapeHtml(v.claimedDisplay)}</div>
          </div>
          <div class="compare-box actual-${escapeHtml(v.verdict)}">
            <div class="compare-kicker">Actually</div>
            <div class="compare-val">${escapeHtml(v.observedDisplay)}</div>
          </div>
        </div>
        <p style="margin:0;font-size:0.95rem;">${escapeHtml(v.sentence || v.reason)}</p>
        <details>
          <summary>See the data</summary>
          <pre class="mono">Source URL: ${escapeHtml(v.sourceUrl)}\nChecked: ${escapeHtml(v.fetchedAt)}</pre>
        </details>
      </article>`
    )
    .join("");

  const x402TxLines = (bundle.costs.paymentTxs || [])
    .map(
      (sig: string) =>
        `x402 payment: <a href="https://solscan.io/tx/${escapeHtml(sig)}" target="_blank" rel="noreferrer">${escapeHtml(sig)}</a>`
    )
    .join("\n");

  const bundleJsonEscaped = JSON.stringify(bundle).replace(/</g, "\\u003c");
  const paidByLine = (() => {
    if (!bundle.paidBy) return "";
    const tx = bundle.paidBy.settlementTx;
    if (bundle.paidBy.status === "unpaid" || !tx) {
      return `<p class="sub">Requested by an agent · $${bundle.paidBy.amountUsd.toFixed(2)} USDC on Solana (unpaid)</p>`;
    }
    const shortTx = tx.length > 14 ? `${tx.slice(0, 6)}…${tx.slice(-4)}` : tx;
    return `<p class="sub">Requested and paid by an agent · $${bundle.paidBy.amountUsd.toFixed(2)} USDC on Solana · <a href="https://solscan.io/tx/${escapeHtml(tx)}" target="_blank" rel="noreferrer">${escapeHtml(shortTx)}</a></p>`;
  })();

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Receipts</title>
  <meta name="description" content="${escapeHtml(desc)}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(desc)}" />
  <meta property="og:image" content="${escapeHtml(pngOgUrl)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(title)}" />
  <meta name="twitter:description" content="${escapeHtml(desc)}" />
  <meta name="twitter:image" content="${escapeHtml(pngOgUrl)}" />
  ${FAVICON_LINK}
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div class="wrap">
    ${topbar("")}

    <main>
      ${renderCorrectionHtml(correction)}
      <section class="card hero-card ${heroClass}" aria-label="Verdict summary">
        <div class="token-row">
          ${renderTokenHeaderHtml(bundle.token.symbol, bundle.token.name)}
        </div>
        <h1 class="hero-headline">${escapeHtml(headline)}</h1>
        ${paidByLine}
        <div style="margin-bottom:8px;">${renderTallyPillsHtml(counts)}</div>
        <p class="sub">Checked ${escapeHtml(checkedUtc)}${hasPaidData(bundle) ? ` · ${escapeHtml(renderCostSummary(bundle))}` : ""} · Data by CoinGecko API</p>
        ${bundle.token.resolutionNote ? `<p class="sub">${escapeHtml(bundle.token.resolutionNote)}</p>` : ""}
        ${renderWatchSourceLine(bundle)}
        <div class="actions">
          <a class="btn-link" href="${escapeHtml(xIntentUrl)}" target="_blank" rel="noreferrer">Share on X</a>
          <button id="copy-link-btn" type="button" class="secondary">Copy link</button>
          <a class="btn-link secondary" href="${escapeHtml(pngOgUrl)}" target="_blank" rel="noreferrer">Share card PNG</a>
        </div>
      </section>

      <section aria-label="Checked claims">
        ${claimsHtml}
      </section>

      <section class="card" aria-label="Cryptographic proof" id="verify-card">
        <p class="sub" style="margin:0 0 8px;">${
          hasSeal
            ? `This receipt is sealed on Solana (${escapeHtml(bundle.seal.network)}): anyone can check it hasn't been changed.`
            : escapeHtml(UNSEALED_NOTE)
        }</p>
        <details id="proof-section">
        <summary>Proof: check it yourself, step by step${hasPaidData(bundle) ? ` · ${escapeHtml(renderCostSummary(bundle))}` : ""}</summary>
        <p class="sub" style="margin:8px 0;">Your browser recomputes the fingerprint; the seal is read back from Solana.</p>
        <ol class="vsteps" id="vsteps">
          <li data-step="content"><span class="vicon">1</span><div><b>Receipt content</b><div class="vdetail">The post, the token, every claim, every data point and its source, in a fixed order.</div></div></li>
          <li data-step="hash"><span class="vicon">2</span><div><b>SHA-256 fingerprint</b><div class="vdetail mono">Stored: ${escapeHtml(bundle.bundleSha256.slice(0, 16))}…</div></div></li>
          <li data-step="chain"><span class="vicon">3</span><div><b>Memo in the Solana transaction</b><div class="vdetail">${
            hasSeal
              ? `<a href="${escapeHtml(bundle.seal.explorerUrl!)}" target="_blank" rel="noreferrer">${escapeHtml(bundle.seal.signature!.slice(0, 12))}… ↗</a>`
              : "Not sealed"
          }</div></div></li>
          <li data-step="match"><span class="vicon">4</span><div><b>Match</b><div class="vdetail">The memo must name this receipt and carry the same fingerprint.</div></div></li>
        </ol>
        <div class="actions">
          <button id="verify-btn" type="button">Verify hash &amp; on-chain memo</button>
          <a class="btn-link secondary" href="/r/${encodeURIComponent(bundle.id)}.json">Download raw JSON</a>
        </div>
        <div id="verify-out" aria-live="polite" style="margin-top:10px;"></div>
        <details style="margin-top:10px;">
          <summary>Raw proof</summary>
          <pre class="mono">Token mint address: ${escapeHtml(bundle.token.address)}
Bundle SHA-256: ${escapeHtml(bundle.bundleSha256)}
Memo text: ${escapeHtml(bundle.seal.memo)}
${
  hasSeal
    ? `Solana seal signature: <a href="${escapeHtml(bundle.seal.explorerUrl!)}" target="_blank" rel="noreferrer">${escapeHtml(bundle.seal.signature!)}</a>`
    : `Solana seal: not sent for this check`
}
${x402TxLines ? `\n${x402TxLines}` : ""}</pre>
        </details>
        </details>
      </section>
    </main>

    <footer>
      <span>Data by CoinGecko API</span>
      <span class="mono">${escapeHtml(formatUtcTime(bundle.createdAt))}</span>
    </footer>
  </div>

  <script>
    const BUNDLE = ${bundleJsonEscaped};
    const SHARE_URL = ${JSON.stringify(shareUrl)};
    document.getElementById("copy-link-btn").addEventListener("click", async function() {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(SHARE_URL);
      }
      this.textContent = "Copied!";
    });

    function canonicalize(v) {
      if (Array.isArray(v)) return v.map(canonicalize);
      if (v !== null && typeof v === "object") {
        const out = {};
        for (const k of Object.keys(v).sort()) {
          if (v[k] !== undefined) out[k] = canonicalize(v[k]);
        }
        return out;
      }
      return v;
    }

    function setStep(name, state, detail) {
      const li = document.querySelector('#vsteps li[data-step="' + name + '"]');
      if (!li) return;
      li.className = state;
      const icon = li.querySelector(".vicon");
      icon.textContent = state === "ok" ? "✓" : state === "bad" ? "✗" : state === "skip" ? "–" : "…";
      if (detail !== undefined) li.querySelector(".vdetail").textContent = detail;
    }
    document.getElementById("verify-btn").addEventListener("click", async () => {
      const out = document.getElementById("verify-out");
      out.innerHTML = "";
      ["content", "hash", "chain", "match"].forEach((n) => setStep(n, "run"));
      const core = {
        version: BUNDLE.version,
        id: BUNDLE.id,
        createdAt: BUNDLE.createdAt,
        inputPost: BUNDLE.inputPost,
        token: BUNDLE.token,
        verdicts: BUNDLE.verdicts,
        sources: BUNDLE.sources,
        costs: BUNDLE.costs,
      };
      const bytes = new TextEncoder().encode(JSON.stringify(canonicalize(core)));
      setStep("content", "ok", bytes.length + " bytes of canonical JSON, " + BUNDLE.verdicts.length + (BUNDLE.verdicts.length === 1 ? " claim, " : " claims, ") + BUNDLE.sources.length + (BUNDLE.sources.length === 1 ? " data source." : " data sources."));
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hex = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2,"0")).join("");
      const hashOk = hex === BUNDLE.bundleSha256;
      setStep("hash", hashOk ? "ok" : "bad", (hashOk ? "Your browser got " : "Your browser got a different value: ") + hex);
      if (!BUNDLE.seal.signature) {
        setStep("chain", "skip", "This receipt was not sealed on Solana.");
        setStep("match", hashOk ? "skip" : "bad", hashOk ? "Only the fingerprint can be checked." : "The content was changed after it was hashed.");
        return;
      }
      let j = null;
      try {
        const r = await fetch("/api/r/" + encodeURIComponent(BUNDLE.id) + "/verify");
        if (r.ok) j = await r.json();
      } catch (_e) {}
      if (!j || !j.onChainMemo) {
        const why = j && j.memoStatus === "not_found" ? "The transaction was not found on " + BUNDLE.seal.network + "." : "Solana could not be read right now; open the transaction link and compare its memo by hand.";
        setStep("chain", "bad", why);
        setStep("match", "skip", "Waiting for the on-chain memo.");
        return;
      }
      setStep("chain", "ok", j.onChainMemo);
      const expected = "receipts:v1:" + BUNDLE.id + ":" + hex;
      const matchOk = hashOk && j.onChainMemo === expected;
      setStep("match", matchOk ? "ok" : "bad", matchOk ? "The chain holds this exact receipt. Changing one character would change the fingerprint." : "The memo on chain does not match this content.");
      out.innerHTML = matchOk
        ? '<div class="status-box"><span class="badge badge-TRUE">VERIFIED</span> Content, fingerprint and Solana memo agree.</div>'
        : '<div class="status-box error">Not verified: see the step marked ✗.</div>';
    });
    function escHex(s) { return String(s).replace(/[^0-9a-fA-F]/g, ""); }
  </script>
</body>
</html>`;
}

/** Reader-facing names for claim types in the weekly report. */
const CLAIM_TYPE_NAMES: Record<string, string> = {
  price_change: "Price move",
  price: "Price",
  market_cap: "Market cap",
  fdv: "Fully diluted value",
  liquidity_usd: "Liquidity",
  volume_24h: "24h volume",
  holder_concentration: "Top-wallet share",
  holders_count: "Holder count",
  mint_authority: "Can still mint",
  freeze_authority: "Can still freeze",
  token_age: "Token age",
  pool_count: "Pool count",
  cex_listing: "Exchange listing",
  ath: "All-time high",
  trending: "Trending",
  lp_locked_or_burned: "LP locked or burned",
  unverifiable: "Can't check",
  call_entry_mcap: "Call entry",
  call_peak_mcap: "Call peak",
};

/**
 * Code points the card's bundled Inter subset (src/assets/inter-400.ttf and inter-700.ttf,
 * same cmap) can draw. tests/web.test.ts reads both fonts' cmap and checks this list.
 */
export const CARD_GLYPH_RANGES: ReadonlyArray<readonly [number, number]> = [
  [32, 126], [160, 172], [174, 255], [305, 305], [338, 339], [699, 700], [710, 710], [730, 730],
  [732, 732], [768, 769], [771, 772], [776, 777], [803, 803], [8194, 8194], [8201, 8201],
  [8203, 8203], [8211, 8212], [8216, 8218], [8220, 8222], [8226, 8226], [8230, 8230],
  [8242, 8243], [8249, 8250], [8260, 8260], [8364, 8364], [8482, 8482], [8593, 8593],
  [8595, 8595], [8722, 8722],
];

function cardCanDraw(cp: number): boolean {
  return CARD_GLYPH_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
}

const CARD_SPELLED: Record<string, string> = { "≥": ">=", "≤": "<=", "→": "->", "←": "<-", "⇒": "=>" };

/**
 * Text the card font can draw. Anything else rendered as an empty box in the PNG: 11 Dec, the
 * token パンチ ($PUNCH) showed "PUNCH (▯▯▯)". Known symbols are spelled out, accented Latin
 * letters lose only the accent (ş -> s), other characters (CJK, emoji, Cyrillic...) are dropped,
 * and brackets left empty go with them.
 */
export function cardSafe(text: string): string {
  let out = "";
  for (const ch of text) {
    const spelled = CARD_SPELLED[ch];
    if (spelled !== undefined) {
      out += spelled;
      continue;
    }
    if (cardCanDraw(ch.codePointAt(0)!)) {
      out += ch;
      continue;
    }
    const base = ch.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    if (base && [...base].every((c) => cardCanDraw(c.codePointAt(0)!))) out += base;
  }
  return out
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/ {2,}$/g, "")
    .trim();
}

/** "SYMBOL (Name)" as the card can draw it; a name or symbol with no drawable letters is left out. */
export function cardTokenLabel(token: { symbol: string; name: string; address?: string }): string {
  const sym = cardSafe(displaySymbol(token.symbol));
  const name = cardSafe(token.name.trim());
  const hasText = (t: string) => /[A-Za-z0-9]/.test(t);
  const shortAddr = token.address ? `${token.address.slice(0, 4)}…${token.address.slice(-4)}` : "";
  if (!hasText(sym)) return hasText(name) ? name : shortAddr || "TOKEN";
  if (!hasText(name) || name.toLowerCase() === sym.toLowerCase()) return sym;
  return `${sym} (${name})`;
}

/** Average Inter advance per character, in em, measured on the card's own lines (mixed digits and text). */
const CARD_EM_PER_CHAR = 0.5;

/**
 * One card line that must stay inside its box: long call-audit wording is shortened first
 * ("5-minute candle of the call" -> "5-min candle"), and only then is the end cut
 * with an ellipsis. Text runs past the card's edge otherwise (9 Dec, a MEH call audit).
 */
export function fitCardLine(text: string, maxPx: number, fontPx: number): string {
  const max = Math.floor(maxPx / (fontPx * CARD_EM_PER_CHAR));
  let out = cardSafe(text);
  if (out.length <= max) return out;
  out = out
    .replace("5-minute candle of the call", "5-min candle")
    .replace("1-minute candle of the call", "1-min candle")
    .replace("last trade before the call", "last trade before call")
    .replace(/ \(x(\d+(?:\.\d+)?) from the call\)/, " (x$1)")
    .replace("market cap, ", "mcap, ");
  if (out.length <= max) return out;
  return out.slice(0, max - 1).trimEnd() + "…";
}

const HOME_TITLE = "Is that coin post true?";
const HOME_DESC = "Paste a Solana token post or an X link. Every number is checked against live CoinGecko data, and the receipt is sealed on Solana.";

function homeShareMeta(origin?: string): string {
  if (!origin) return "";
  const img = `${origin}/og.png`;
  return `<meta property="og:type" content="website" />
  <meta property="og:url" content="${escapeHtml(origin)}/" />
  <meta property="og:title" content="${escapeHtml(HOME_TITLE)}" />
  <meta property="og:description" content="${escapeHtml(HOME_DESC)}" />
  <meta property="og:image" content="${escapeHtml(img)}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${escapeHtml(HOME_TITLE)}" />
  <meta name="twitter:description" content="${escapeHtml(HOME_DESC)}" />
  <meta name="twitter:image" content="${escapeHtml(img)}" />`;
}

/**
 * Share card for the home page. It shows a real claim from the most recent
 * receipt that caught a wrong number, so the card never carries made-up figures;
 * with no such receipt it shows the headline alone.
 */
export function renderHomeOgSvg(latest?: EvidenceBundle): string {
  const wrong = latest?.verdicts.find((v) => v.verdict === "FALSE");
  let example = "";
  if (latest && wrong) {
    const raw = cardSafe(wrong.claim.rawText);
    const snippet = raw.length > 44 ? `${raw.slice(0, 41)}...` : raw;
    example = `
    <rect x="64" y="300" width="1072" height="196" rx="16" fill="#ffffff" stroke="#ddd7ca" stroke-width="2" />
    <text x="96" y="348" font-family="Inter, sans-serif" font-size="20" font-weight="700" fill="#525b68">$${escapeHtml(cardTokenLabel({ symbol: latest.token.symbol, name: latest.token.symbol, address: latest.token.address }))} · checked ${escapeHtml(formatUtcTime(latest.createdAt))}</text>
    <rect x="964" y="322" width="140" height="40" rx="20" fill="#b42318" />
    <text x="1034" y="349" text-anchor="middle" font-family="Inter, sans-serif" font-size="18" font-weight="700" fill="#ffffff">FALSE</text>
    <text x="96" y="400" font-family="Inter, sans-serif" font-size="30" font-weight="700" fill="#14181f">"${escapeHtml(snippet)}"</text>
    <text x="96" y="458" font-family="Inter, sans-serif" font-size="26" fill="#525b68">${escapeHtml(fitCardLine(`Claimed ${wrong.claimedDisplay}   ·   Actually ${wrong.observedDisplay}`, 1012, 26))}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
    <rect width="1200" height="630" fill="#f7f5f0" />
    <rect x="64" y="64" width="56" height="56" rx="12" fill="#14181f" />
    <path d="M80 76h24v30l-6-3.5-6 3.5-6-3.5-6 3.5z" fill="#ffffff" />
    <path d="M85.5 89l5 5 8.5-10" stroke="#126b3d" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round" />
    <text x="140" y="104" font-family="Inter, sans-serif" font-size="30" font-weight="700" fill="#14181f">Receipts</text>
    <text x="64" y="206" font-family="Inter, sans-serif" font-size="64" font-weight="700" fill="#14181f">${escapeHtml(HOME_TITLE)}</text>
    <text x="64" y="260" font-family="Inter, sans-serif" font-size="26" fill="#525b68">Every number checked against live CoinGecko data. Every receipt sealed on Solana.</text>
    ${example}
    <text x="64" y="572" font-family="Inter, sans-serif" font-size="22" font-weight="700" fill="#14181f">receipts-check.vercel.app</text>
    <text x="1136" y="572" text-anchor="end" font-family="Inter, sans-serif" font-size="20" font-weight="700" fill="#525b68">Data by CoinGecko API</text>
  </svg>`;
}

export function renderOgSvg(bundle: EvidenceBundle): string {
  const { counts, headline } = summarizeVerdictCounts(bundle);
  const topClaims = bundle.verdicts.slice(0, 2);
  const claimRows = topClaims
    .map((v, idx) => {
      const y = 310 + idx * 102;
      const badgeBg =
        v.verdict === "TRUE"
          ? "#126b3d"
          : v.verdict === "FALSE"
            ? "#b42318"
            : v.verdict === "MISLEADING"
              ? "#8a5300"
              : "#3e4756";
      const raw = cardSafe(v.claim.rawText);
      const snippet = raw.length > 52 ? `${raw.slice(0, 49)}...` : raw;
      return `
        <rect x="64" y="${y}" width="1072" height="84" rx="10" fill="#ffffff" stroke="#ddd7ca" stroke-width="2" />
        <rect x="82" y="${y + 22}" width="132" height="36" rx="18" fill="${badgeBg}" />
        <text x="148" y="${y + 46}" text-anchor="middle" font-family="Inter, sans-serif" font-size="16" font-weight="700" fill="#ffffff">${escapeHtml(verdictDisplayLabel(v.verdict))}</text>
        <text x="234" y="${y + 34}" font-family="Inter, sans-serif" font-size="20" font-weight="700" fill="#14181f">"${escapeHtml(snippet)}"</text>
        <text x="234" y="${y + 66}" font-family="Inter, sans-serif" font-size="19" fill="#525b68">${escapeHtml(fitCardLine(`Claimed: ${v.claimedDisplay}  ->  Actually: ${v.observedDisplay}`, 880, 19))}</text>
      `;
    })
    .join("");

  const tokenLabel = cardTokenLabel(bundle.token);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
    <rect width="1200" height="630" fill="#f7f5f0" />
    <rect x="34" y="30" width="1132" height="570" rx="18" fill="#f7f5f0" stroke="#14181f" stroke-width="3" />
    <text x="64" y="84" font-family="Inter, sans-serif" font-size="20" font-weight="700" fill="#525b68">RECEIPTS · ${escapeHtml(tokenLabel)}</text>
    <text x="1136" y="84" text-anchor="end" font-family="Inter, sans-serif" font-size="18" fill="#525b68">${escapeHtml(formatUtcTime(bundle.createdAt))}</text>
    <text x="64" y="142" font-family="Inter, sans-serif" font-size="40" font-weight="700" fill="#14181f">${escapeHtml(headline)}</text>

    <rect x="64" y="176" width="170" height="52" rx="26" fill="#e7f5ee" />
    <text x="149" y="210" text-anchor="middle" font-family="Inter, sans-serif" font-size="24" font-weight="700" fill="#126b3d">${counts.TRUE} True</text>

    <rect x="250" y="176" width="170" height="52" rx="26" fill="#fdecec" />
    <text x="335" y="210" text-anchor="middle" font-family="Inter, sans-serif" font-size="24" font-weight="700" fill="#b42318">${counts.FALSE} False</text>

    <rect x="436" y="176" width="220" height="52" rx="26" fill="#fef6e0" />
    <text x="546" y="210" text-anchor="middle" font-family="Inter, sans-serif" font-size="24" font-weight="700" fill="#8a5300">${counts.MISLEADING} Misleading</text>

    <rect x="672" y="176" width="240" height="52" rx="26" fill="#eef0f4" />
    <text x="792" y="210" text-anchor="middle" font-family="Inter, sans-serif" font-size="24" font-weight="700" fill="#3e4756">${counts.UNVERIFIABLE} Can't check</text>

    ${claimRows}
    <text x="64" y="576" font-family="Inter, sans-serif" font-size="17" fill="#525b68">${bundle.seal.signature ? `Sealed on Solana (${escapeHtml(bundle.seal.network)})` : `SHA-256 receipt`} · /r/${escapeHtml(bundle.id)}</text>
    <text x="1136" y="576" text-anchor="end" font-family="Inter, sans-serif" font-size="17" font-weight="700" fill="#525b68">Data by CoinGecko API</text>
  </svg>`;
}

function sealLinkHtml(b: EvidenceBundle): string {
  if (!b.seal.signature || !b.seal.explorerUrl) return `<span class="sub" style="margin:0;">Not sealed</span>`;
  const label = b.seal.network === "mainnet-beta" ? "Sealed on Solana mainnet" : "Sealed on Solana devnet";
  return `<a href="${escapeHtml(b.seal.explorerUrl)}" target="_blank" rel="noreferrer">${label} ↗</a>`;
}

export function renderRecentPage(bundles: EvidenceBundle[], nowMs = Date.now()): string {
  const report = buildWeeklyReport(bundles, nowMs);
  const latestByToken = new Map<string, EvidenceBundle>();
  for (const b of bundles) if (!latestByToken.has(b.token.address)) latestByToken.set(b.token.address, b);
  const wrongTokens = [...report.topTokens]
    .filter((t) => t.falseOrMisleadingClaims > 0)
    .sort((a, b) => b.falseOrMisleadingClaims - a.falseOrMisleadingClaims || b.checks - a.checks)
    .slice(0, 5);
  const wrong = report.verdictBreakdown.FALSE + report.verdictBreakdown.MISLEADING;
  const windowStart = nowMs - 7 * 86_400_000;
  const sealedMainnet = bundles.filter(
    (b) => Date.parse(b.createdAt) >= windowStart && b.seal.signature && b.seal.network === "mainnet-beta"
  ).length;
  const agentPaidChecks = bundles.filter(
    (b) =>
      b.paidBy &&
      b.paidBy.status !== "unpaid" &&
      (Number.isNaN(Date.parse(b.createdAt)) || Date.parse(b.createdAt) >= windowStart)
  ).length;
  const wrongRows = wrongTokens
    .map((t) => {
      const latest = latestByToken.get(t.address);
      return `<tr><td><span class="token-pill">${escapeHtml(displaySymbol(t.symbol))}</span></td><td class="mono">${t.falseOrMisleadingClaims}</td><td class="mono">${t.checks}</td><td>${latest ? `<a href="/r/${encodeURIComponent(latest.id)}">latest receipt</a>` : ""}</td></tr>`;
    })
    .join("");
  const summary = `<section class="card">
        <p style="margin:0 0 10px;"><b>Last 7 days</b> (up to the latest ${bundles.length} checks): ${report.totalChecks} checks, ${wrong} of ${report.totalClaims} claims did not match the data, ${sealedMainnet} of the ${report.totalChecks} checks sealed on Solana mainnet, ${agentPaidChecks} ${agentPaidChecks === 1 ? "check" : "checks"} paid by agents.</p>
        ${
          wrongRows
            ? `<h2 style="font-size:1.05rem;margin:6px 0;">Tokens with the most wrong claims</h2>
        <table class="mini"><thead><tr><th>Token</th><th>Wrong claims</th><th>Checks</th><th></th></tr></thead><tbody>${wrongRows}</tbody></table>`
            : ""
        }
      </section>`;
  const rows = bundles
    .slice(0, 25)
    .map((b) => {
      const { counts, headline } = summarizeVerdictCounts(b);
      const costText = renderCostSummary(b);
      const firstWrong = b.verdicts.find((v) => v.verdict === "FALSE" || v.verdict === "MISLEADING") ?? b.verdicts[0];
      const claimLine = firstWrong
        ? `<p style="margin:0 0 8px;font-size:0.92rem;">${escapeHtml(firstWrong.verdict)}: claimed <b>${escapeHtml(firstWrong.claimedDisplay)}</b>, data shows <b>${escapeHtml(firstWrong.observedDisplay)}</b></p>`
        : "";
      return `<article class="card">
        <div class="token-row" style="justify-content:space-between;">
          <div>
            ${renderTokenHeaderHtml(b.token.symbol, b.token.name)}
          </div>
          <span class="sub" style="margin:0;">${escapeHtml(formatUtcTime(b.createdAt))}</span>
        </div>
        <h2 style="font-size:1.12rem;margin:10px 0 6px;">${escapeHtml(headline)}</h2>
        <div style="margin-bottom:8px;">${renderTallyPillsHtml(counts)}</div>
        ${claimLine}
        <p class="sub" style="margin:0 0 10px;">${sealLinkHtml(b)} · ${hasPaidData(b) ? `${escapeHtml(costText)} · ` : ""}Data by CoinGecko API</p>
        <a class="btn-link secondary" href="/r/${encodeURIComponent(b.id)}">Open receipt</a>
      </article>`;
    })
    .join("");

  const empty = `<div class="card"><p style="margin:0;">No public checks recorded yet in this store. Run any check on the <a href="/">home page</a> or via Telegram <code>/check</code> to populate recent receipts.</p></div>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Recent Receipts — Receipts</title>
  ${FAVICON_LINK}
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div class="wrap">
    ${topbar("/recent")}
    <main>
      <h1 class="hero-title">Recent Receipts</h1>
      <p class="hero-lead">Every public check, newest first, each sealed receipt linked to its Solana transaction. No usernames stored.</p>
      ${bundles.length ? summary : ""}
      ${rows || empty}
    </main>
    <footer>
      <span>Anonymized public checks · Data by CoinGecko API</span>
      <a href="/api/recent">JSON feed</a>
    </footer>
  </div>
</body>
</html>`;
}

export function renderWeeklyReportPage(report: {
  generatedAt: string;
  windowDays: number;
  totalChecks: number;
  totalClaims: number;
  verdictBreakdown: { TRUE: number; FALSE: number; MISLEADING: number; UNVERIFIABLE: number };
  topTokens: Array<{ symbol: string; address: string; checks: number; falseOrMisleadingClaims: number }>;
  commonFalseClaimTypes: Array<{ type: string; count: number; exampleClaim: string }>;
}): string {
  const tokenRows = report.topTokens
    .map(
      (t) =>
        `<tr><td><strong>${escapeHtml(displaySymbol(t.symbol))}</strong></td><td>${t.checks}</td><td>${t.falseOrMisleadingClaims}</td></tr>`
    )
    .join("");
  const claimRows = report.commonFalseClaimTypes
    .map(
      (c) =>
        `<tr><td><strong>${escapeHtml(CLAIM_TYPE_NAMES[c.type] || c.type)}</strong></td><td>${c.count}</td><td>${escapeHtml(c.exampleClaim)}</td></tr>`
    )
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Weekly Receipts Report — Receipts</title>
  ${FAVICON_LINK}
  <style>
    ${SHARED_CSS}
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--border); font-size: 0.92rem; }
    th { font-size: 0.8rem; text-transform: uppercase; color: var(--muted); }
  </style>
</head>
<body>
  <div class="wrap">
    ${topbar("/report")}
    <main>
      <section class="card hero-card">
        <h1 class="hero-headline" style="margin-top:0;">Weekly Receipts Report</h1>
        <p class="sub">Grounded strictly in stored receipt bundles from the last ${report.windowDays} days.</p>
        <p class="sub">Based on <strong>${report.totalChecks}</strong> stored checks covering <strong>${report.totalClaims}</strong> extracted claims (generated ${escapeHtml(report.generatedAt.slice(0, 16).replace("T", " "))} UTC).</p>
        <div>${renderTallyPillsHtml(report.verdictBreakdown)}</div>
      </section>

      <section class="card">
        <h2 style="margin-top:0;font-size:1.1rem;">Most Checked Tokens</h2>
        ${
          tokenRows
            ? `<table><thead><tr><th>Token</th><th>Checks</th><th>False / Misleading Claims</th></tr></thead><tbody>${tokenRows}</tbody></table>`
            : `<p class="sub">No token checks stored in this window yet.</p>`
        }
      </section>

      <section class="card">
        <h2 style="margin-top:0;font-size:1.1rem;">Most Common False or Misleading Claim Types</h2>
        ${
          claimRows
            ? `<table><thead><tr><th>Claim Type</th><th>Count</th><th>Latest Example</th></tr></thead><tbody>${claimRows}</tbody></table>`
            : `<p class="sub">No false or misleading claims recorded in this window yet.</p>`
        }
      </section>
    </main>
    <footer>
      <span>100% grounded in stored receipts · Data by CoinGecko API</span>
      <a href="/api/report">JSON report</a>
    </footer>
  </div>
</body>
</html>`;
}

export function renderVerifyPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Verify Receipt — Receipts</title>
  ${FAVICON_LINK}
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div class="wrap">
    ${topbar("/verify")}
    <main>
      <h1 class="hero-title">Verify a receipt</h1>
      <p class="hero-lead">Check that a receipt was not edited after it was made. Everything runs in your browser.</p>
      <section class="card">
        <label for="verify-input">Paste a receipt ID (<code>rcpt_...</code>), a receipt link, or the raw <code>.json</code> bundle</label>
        <textarea id="verify-input" placeholder="rcpt_... or { &quot;version&quot;: &quot;receipts:v1&quot;, ... }"></textarea>
        <div class="actions">
          <button id="run-verify" type="button">Verify receipt</button>
        </div>
        <div id="verify-status" aria-live="polite" style="margin-top:12px;"></div>
      </section>
      <section class="card" aria-labelledby="verify-how-h">
        <h2 id="verify-how-h" class="section-h">What is checked</h2>
        <ol class="how-steps">
          <li>Your browser rebuilds the receipt in canonical JSON (keys sorted, no spaces) and computes its SHA-256. Nothing is sent to a server for this step.</li>
          <li>The result must equal the <code>bundleSha256</code> stored in the receipt, and the memo text must be <code>receipts:v1:&lt;id&gt;:&lt;sha256&gt;</code>.</li>
          <li>If the receipt was sealed, the memo is read back from the Solana transaction and compared character by character.</li>
        </ol>
        <p class="sub" style="margin:10px 0 0;">The format is open: see <code>docs/RECEIPT-SPEC.md</code> in the source repository.</p>
      </section>
    </main>
    <footer>
      <span>Verification runs in your browser · Data by CoinGecko API</span>
      <a href="/recent">Recent receipts</a>
    </footer>
  </div>
  <script>
    function esc(s) {
      return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }
    function canon(v) {
      if (Array.isArray(v)) return v.map(canon);
      if (v && typeof v === "object") {
        const out = {};
        for (const k of Object.keys(v).sort()) {
          if (v[k] !== undefined) out[k] = canon(v[k]);
        }
        return out;
      }
      return v;
    }
    const btn = document.getElementById("run-verify");
    btn.addEventListener("click", async () => {
      const raw = document.getElementById("verify-input").value.trim();
      const out = document.getElementById("verify-status");
      if (!raw) { out.innerHTML = '<div class="status-box error" role="alert">Paste a receipt ID, link, or JSON first.</div>'; return; }
      btn.disabled = true;
      out.innerHTML = '<div class="status-box">Checking...</div>';
      try {
        let bundle;
        if (raw.startsWith("{")) {
          bundle = JSON.parse(raw);
        } else {
          const m = raw.match(/(rcpt_[A-Za-z0-9_-]+)/);
          const url = /^https?:\\/\\//i.test(raw) ? (raw.endsWith(".json") ? raw : raw.replace(/\\/+$/, "") + ".json") : "/r/" + encodeURIComponent(m ? m[1] : raw) + ".json";
          const res = await fetch(url);
          if (!res.ok) throw new Error(res.status === 404 ? "No receipt with that ID was found here." : "Could not load the receipt (HTTP " + res.status + ").");
          bundle = await res.json();
        }
        if (!bundle || bundle.version !== "receipts:v1") throw new Error("That is not a receipts:v1 bundle.");
        const core = {
          version: bundle.version, id: bundle.id, createdAt: bundle.createdAt, inputPost: bundle.inputPost,
          token: bundle.token, verdicts: bundle.verdicts, sources: bundle.sources, costs: bundle.costs
        };
        const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(canon(core))));
        const hex = Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
        const hashOk = hex === bundle.bundleSha256;
        const memoOk = Boolean(bundle.seal) && bundle.seal.memo === "receipts:v1:" + bundle.id + ":" + bundle.bundleSha256;
        const lines = [];
        lines.push(hashOk
          ? '<li><span class="badge badge-TRUE">MATCH</span> SHA-256 recomputed in your browser: <span class="mono">' + esc(hex.slice(0, 16)) + '...</span></li>'
          : '<li><span class="badge badge-FALSE">MISMATCH</span> Stored <span class="mono">' + esc(String(bundle.bundleSha256 || "").slice(0, 16)) + '...</span>, computed <span class="mono">' + esc(hex.slice(0, 16)) + '...</span>. The receipt was changed.</li>');
        lines.push(memoOk
          ? '<li><span class="badge badge-TRUE">MATCH</span> Memo text commits to this ID and hash.</li>'
          : '<li><span class="badge badge-FALSE">MISMATCH</span> Memo text does not match the ID and hash.</li>');
        const sig = bundle.seal && bundle.seal.signature;
        if (!sig) {
          lines.push('<li><span class="badge badge-UNVERIFIABLE">NOT SEALED</span> No Solana transaction was recorded for this receipt.</li>');
        } else {
          let chain = null;
          try {
            const r = await fetch("/api/r/" + encodeURIComponent(bundle.id) + "/verify");
            if (r.ok) chain = await r.json();
          } catch (_e) { chain = null; }
          const link = bundle.seal.explorerUrl ? ' <a href="' + esc(bundle.seal.explorerUrl) + '" target="_blank" rel="noreferrer">View transaction</a>' : '';
          if (chain && chain.memoStatus === "matched") lines.push('<li><span class="badge badge-TRUE">ON SOLANA</span> The memo in the seal transaction matches.' + link + '</li>');
          else if (chain && chain.memoStatus === "mismatch") lines.push('<li><span class="badge badge-FALSE">MISMATCH</span> The seal transaction carries a different memo.' + link + '</li>');
          else lines.push('<li><span class="badge badge-UNVERIFIABLE">CHECK BY HAND</span> The transaction could not be read from here right now. Open it on the explorer and compare the memo.' + link + '</li>');
        }
        const allOk = hashOk && memoOk;
        out.innerHTML = '<div class="status-box' + (allOk ? '' : ' error') + '"><strong>' + (allOk ? 'Receipt ' + esc(bundle.id) + ' is intact.' : 'Receipt ' + esc(bundle.id) + ' failed verification.') + '</strong><ul class="mini-list" style="margin-top:8px;">' + lines.join("") + '</ul></div>';
      } catch (e) {
        out.innerHTML = '<div class="status-box error" role="alert">' + esc(e && e.message ? e.message : "Invalid receipt") + '</div>';
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

export function renderNotFoundPage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Not found — Receipts</title>
  <meta name="robots" content="noindex" />
  ${FAVICON_LINK}
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div class="wrap">
    ${topbar("")}
    <main>
      <section class="card">
        <h1 class="hero-headline" style="margin-top:0;">Nothing here</h1>
        <p style="margin:0 0 12px;">This page or receipt does not exist. Receipt links look like <code>/r/rcpt_…</code>.</p>
        <div class="actions" style="margin-top:0;"><a class="btn-link" href="/">Check a post</a><a class="btn-link secondary" href="/recent">Recent receipts</a></div>
      </section>
    </main>
  </div>
</body>
</html>`;
}

function agoText(iso: string, nowMs: number): string {
  const mins = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 60_000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

/** One line above the hero: the latest post the watch checked on its own, with a link to the report card. */
export function renderLiveWatchHtml(bundle: EvidenceBundle | null, nowMs: number): string {
  if (!bundle) return "";
  const m = bundle.inputPost.match(/^https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)\s/);
  if (!m) return "";
  const settled = bundle.verdicts.filter((v) => v.verdict !== "UNVERIFIABLE");
  const wrong = settled.filter((v) => v.verdict === "FALSE" || v.verdict === "MISLEADING").length;
  const verdictText = wrong
    ? `${wrong} of ${settled.length} claim${settled.length === 1 ? "" : "s"} did not hold up`
    : `${settled.length} claim${settled.length === 1 ? "" : "s"} held up`;
  return `<p class="live-watch"><span class="live-dot" aria-hidden="true"></span><strong>Checked on its own ${escapeHtml(agoText(bundle.createdAt, nowMs))}:</strong> a ${escapeHtml(displaySymbol(bundle.token.symbol))} post in <a href="https://t.me/${escapeHtml(m[1])}/${escapeHtml(m[2])}" target="_blank" rel="noreferrer">t.me/${escapeHtml(m[1])}</a>, ${escapeHtml(verdictText)}. <a href="/r/${encodeURIComponent(bundle.id)}">Receipt</a> · <a href="/channels">Channel report card</a></p>`;
}

/**
 * Autonomous watch summary band shown above the form on the home page:
 * up to 3 latest self-triggered checks plus cached /channels totals.
 */
export function renderAutonomousBandHtml(opts: {
  recentWatch?: EvidenceBundle[];
  latestWatch?: EvidenceBundle | null;
  channelTotals?: HomeChannelTotals | null;
  callSummary?: CallSummary | null;
  nowMs: number;
}): string {
  const candidates = (opts.recentWatch && opts.recentWatch.length > 0 ? opts.recentWatch : opts.latestWatch ? [opts.latestWatch] : []).slice(0, 3);
  const rows = candidates
    .map((bundle) => {
      const m = bundle.inputPost.match(/^https:\/\/t\.me\/([A-Za-z0-9_]+)\/(\d+)\s/);
      if (!m) return "";
      const settled = bundle.verdicts.filter((v) => v.verdict !== "UNVERIFIABLE");
      const wrong = settled.filter((v) => v.verdict === "FALSE" || v.verdict === "MISLEADING").length;
      const verdictText = wrong
        ? `${wrong} of ${settled.length} claim${settled.length === 1 ? "" : "s"} did not hold up`
        : `${settled.length} claim${settled.length === 1 ? "" : "s"} held up`;
      const net = networkOfBundle(bundle);
      const netBadge = `<span class="net-pill${net === "solana" ? " net-solana" : ""}">${escapeHtml(formatNetworkLabel(net))}</span>`;
      return `<li><span class="token-pill">${escapeHtml(displaySymbol(bundle.token.symbol))}</span>${netBadge}<span><a href="https://t.me/${escapeHtml(m[1])}/${escapeHtml(m[2])}" target="_blank" rel="noreferrer">t.me/${escapeHtml(m[1])}</a> · ${escapeHtml(verdictText)} · <a href="/r/${encodeURIComponent(bundle.id)}">Receipt</a></span><span class="when">${escapeHtml(agoText(bundle.createdAt, opts.nowMs))}</span></li>`;
    })
    .filter(Boolean);

  const totals = opts.channelTotals;
  const cs = opts.callSummary;
  const audits = totals?.totalAudits ?? cs?.audits ?? 0;
  const callers = totals?.callers ?? cs?.callers ?? 0;
  const checks = totals?.totalChecks ?? 0;
  const copies = totals?.copyGroups ?? 0;
  const stats: string[] = [];
  if (audits > 0) stats.push(`${audits.toLocaleString("en-US")} call brags audited`);
  if (callers > 0) stats.push(`${callers.toLocaleString("en-US")} callers`);
  if (checks > 0) stats.push(`${checks.toLocaleString("en-US")} channel posts checked`);
  if (copies > 0) stats.push(`${copies.toLocaleString("en-US")} duplicate-post groups`);

  if (rows.length === 0 && stats.length === 0) return "";

  const statsHtml = stats.length
    ? `<div class="auto-stats">${stats.map((s) => `<span class="auto-stat">${escapeHtml(s)}</span>`).join("")}</div>`
    : "";
  const listHtml = rows.length ? `<ul class="auto-list">${rows.join("")}</ul>` : "";

  return `<section class="auto-band" aria-label="Latest autonomous checks">
        <div class="auto-band-head">
          <span class="auto-band-title"><span class="live-dot" aria-hidden="true"></span>Running on its own every 15 minutes</span>
          <a href="/channels">Channel &amp; caller report card</a>
        </div>
        ${statsHtml}
        ${listHtml}
      </section>`;
}

export function renderChannelsPage(card: {
  generatedAt: string;
  since: string | null;
  totalChecks: number;
  channels: Array<{
    channel: string;
    checks: number;
    claims: { TRUE: number; MISLEADING: number; FALSE: number; UNVERIFIABLE: number };
    settled: number;
    heldUpPct: number | null;
    lastCheckedAt: string | null;
    receipts: Array<{ id: string; createdAt: string; symbol: string; postUrl: string; verdicts: string[] }>;
  }>;
  withdrawn: Array<{ id: string; createdAt: string; symbol: string; postUrl: string }>;
  callers?: Array<{
    caller: string;
    audits: number;
    entryHeld: number;
    entrySettled: number;
    peakHeld: number;
    peakSettled: number;
    medianClaimedMultiple: number | null;
    medianHoldMultiple: number | null;
    holdersDown: number;
    networks?: string[];
    solana?: CallerNetworkSlice;
    receipts: Array<{ id: string; createdAt: string; symbol: string; callUrl: string; claimedMultiple: number | null; entry: string; peak: string; holdMultiple: number | null; network?: string }>;
  }>;
  totalAudits?: number;
  callSummary?: CallSummary;
  copyGroups?: CopyGroup[];
}): string {
  const callers = card.callers ?? [];
  const xs = (n: number | null) => (n === null ? "–" : `x${n >= 10 ? n.toFixed(0) : n.toFixed(2)}`);
  const frac = (a: number, b: number) => (b ? `${a}/${b}` : "–");
  const mark = (v: string) => (v === "TRUE" ? "held up" : v === "FALSE" ? "did not hold" : "can't check");
  const netBadges = (nets: string[] | undefined) => {
    if (!nets || !nets.length) return "";
    return nets
      .slice(0, 3)
      .map((net) => `<span class="net-pill${net === "solana" ? " net-solana" : ""}">${escapeHtml(formatNetworkLabel(net))}</span>`)
      .join(" ");
  };
  const callerRows = callers
    .map((c) => {
      const s = c.solana;
      const hasSol = Boolean(s && s.audits > 0);
      const solAttrs = hasSol && s
        ? ` data-has-solana="1" data-sol-audits="${s.audits}" data-sol-entry="${escapeHtml(frac(s.entryHeld, s.entrySettled))}" data-sol-peak="${escapeHtml(frac(s.peakHeld, s.peakSettled))}" data-sol-claimed="${escapeHtml(xs(s.medianClaimedMultiple))}" data-sol-hold="${escapeHtml(xs(s.medianHoldMultiple))}" data-sol-down="${s.holdersDown}"`
        : ` data-has-solana="0"`;
      return `<tr class="caller-row"${solAttrs}><td><a href="https://t.me/${escapeHtml(c.caller)}" target="_blank" rel="noreferrer"><strong>t.me/${escapeHtml(c.caller)}</strong></a></td><td>${netBadges(c.networks)}</td><td data-col="audits" data-all="${c.audits}">${c.audits}</td><td data-col="entry" data-all="${escapeHtml(frac(c.entryHeld, c.entrySettled))}">${frac(c.entryHeld, c.entrySettled)}</td><td data-col="peak" data-all="${escapeHtml(frac(c.peakHeld, c.peakSettled))}">${frac(c.peakHeld, c.peakSettled)}</td><td data-col="claimed" data-all="${escapeHtml(xs(c.medianClaimedMultiple))}">${xs(c.medianClaimedMultiple)}</td><td data-col="hold" data-all="${escapeHtml(xs(c.medianHoldMultiple))}"><strong>${xs(c.medianHoldMultiple)}</strong></td><td data-col="down" data-all="${c.holdersDown}">${c.holdersDown}</td></tr>`;
    })
    .join("");
  // Lists for the callers with the most audits; every receipt is in /api/channels.
  const listed = callers.filter((c) => c.audits >= 3).slice(0, 25);
  const callerLists = listed
    .map((c) => {
      const items = c.receipts
        .slice(0, 12)
        .map(
          (r) =>
            `<li><span class="token-pill">${escapeHtml(displaySymbol(r.symbol))}</span><a href="/r/${encodeURIComponent(r.id)}">claimed ${xs(r.claimedMultiple)} · entry ${mark(r.entry)} · peak ${mark(r.peak)} · holding now ${xs(r.holdMultiple)}</a><span class="when">${escapeHtml(formatUtcTime(r.createdAt))} · <a href="${escapeHtml(r.callUrl)}" target="_blank" rel="noreferrer">call</a></span></li>`
        )
        .join("");
      const more = c.receipts.length > 12 ? `<p class="sub">${c.receipts.length - 12} older audits in <a href="/api/channels">the data</a>.</p>` : "";
      return `<section class="card" id="caller-${escapeHtml(c.caller.toLowerCase())}"><h2 class="section-h">t.me/${escapeHtml(c.caller)} · calls</h2><ul class="mini-list">${items}</ul>${more}</section>`;
    })
    .join("");
  const cs = card.callSummary;
  const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "–");
  const xm = (v: number | null | undefined) => (v === null || v === undefined ? "–" : `x${v}`);
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const day = (iso: string | null) => (iso ? escapeHtml(`${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`) : "–");
  const n = (v: number) => v.toLocaleString("en-US");
  const findings =
    cs && cs.audits > 0
      ? `<section class="card hero-card" id="findings">
        <h1 class="hero-headline" style="margin-top:0;">What a brag is worth</h1>
        <p class="sub"><strong>${n(cs.audits)}</strong> "x17 call" brags by <strong>${n(cs.callers)}</strong> callers${cs.firstBragAt ? `, posted by the call tracker from ${day(cs.firstBragAt)} to ${day(cs.lastBragAt ?? null)}` : ""}, each checked against CoinGecko's price history and sealed on Solana. The calls behind them were posted from ${day(cs.firstCallAt)} to ${day(cs.lastCallAt)}; one receipt per caller and token.</p>
        <div class="stat-grid">
          <div class="stat"><div class="stat-n">${xm(cs.medianClaimedMultiple)}</div><div class="stat-l">median multiple the brags claim</div></div>
          <div class="stat"><div class="stat-n">${xm(cs.medianMeasuredPeakMultiple)}</div><div class="stat-l">median peak measured from the call</div></div>
          <div class="stat"><div class="stat-n">${xm(cs.medianHoldMultiple)}</div><div class="stat-l">median for a follower still holding at the audit</div></div>
          <div class="stat"><div class="stat-n">${pct(cs.holdersDown, cs.holdKnown)}</div><div class="stat-l">of followers holding are below their entry (${n(cs.holdersDown)} of ${n(cs.holdKnown)})</div></div>
        </div>
        <ul class="findings">
          <li>The peak in the brag held up in <strong>${n(cs.peakHeld)} of ${n(cs.peakSettled)}</strong> (${pct(cs.peakHeld, cs.peakSettled)}): the token really got there.</li>
          <li>The entry held up in <strong>${n(cs.entryHeld)} of ${n(cs.entrySettled)}</strong> (${pct(cs.entryHeld, cs.entrySettled)}). In <strong>${cs.entryClaimedTooLow}</strong> the token already traded higher than the brag says when the call went out, so the multiple was inflated.</li>
          <li><strong>${cs.entryUnverifiable}</strong> calls came before any pool CoinGecko tracks had traded; their entry cannot be checked and never counts against the caller.</li>
        </ul>
        <p class="sub">The brags come from a call-tracker channel that only posts winners, so this is a sample of the calls that are advertised, not of every call. "Holding" uses the market cap at the moment of each audit.</p>
      </section>`
      : "";
  const copies = card.copyGroups ?? [];
  // Callers that post the same text together more than once.
  const together = new Map<string, { callers: string[]; times: number }>();
  for (const g of copies) {
    const names = [...new Set(g.callers.map((c) => c.toLowerCase()))].sort();
    const k = names.join("|");
    const cur = together.get(k) ?? { callers: [...g.callers].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())), times: 0 };
    cur.times += 1;
    together.set(k, cur);
  }
  const repeat = [...together.values()].filter((t) => t.times >= 2).sort((a, b) => b.times - a.times);
  const repeatHtml = repeat.length
    ? `<p class="sub"><strong>Posting together again and again:</strong> ${repeat
        .map((t) => `${t.callers.map((c) => `t.me/${escapeHtml(c)}`).join(" + ")} (${t.times} times)`)
        .join(" · ")}</p>`
    : "";
  const copySection = copies.length
    ? `<section class="card" id="same-post"><h2 class="section-h">Same post, different callers</h2><p class="sub">Calls whose text matches word for word, posted by different callers within two minutes. A copy is not proof of one owner; the posts are linked so you can compare them.</p>${repeatHtml}<ul class="copy-list">${copies
        .map(
          (g) =>
            `<li class="copy-item"><div><span class="when">${escapeHtml(formatUtcTime(g.postedAt))}</span> · ${g.receipts
              .map((r) => `<a href="${escapeHtml(r.callUrl)}" target="_blank" rel="noreferrer">t.me/${escapeHtml(r.caller)}</a>&nbsp;(<a href="/r/${encodeURIComponent(r.id)}">receipt</a>)`)
              .join(" · ")}</div><div class="copy-text">"${escapeHtml(g.snippet)}"</div></li>`
        )
        .join("")}</ul></section>`
    : "";
  const totalAuditsNum = card.totalAudits ?? cs?.audits ?? 0;
  const solanaAuditsNum = cs?.solanaAudits ?? callers.reduce((sum, c) => sum + (c.solana?.audits ?? 0), 0);
  // The share and the filter appear only once every audit carries its network (older records are
  // rebuilt in batches); a partial count would understate Solana.
  const networksComplete =
    cs?.solanaAudits !== undefined &&
    callers.length > 0 &&
    callers.every((c) => Array.isArray(c.networks) && c.networks.length > 0 && !c.networks.includes("unknown"));
  const solanaShareLine = totalAuditsNum > 0 && networksComplete
    ? ` · <strong>${n(solanaAuditsNum)} of ${n(totalAuditsNum)} audits are Solana tokens</strong>.`
    : ".";
  const callerCard = `<section class="card hero-card">
        <h1 class="hero-headline" style="margin-top:0;">Caller report card</h1>
        <p class="sub">Call trackers post brags such as "x17 call: $9.3K ➡️ $160K". Receipts opens the caller's original post and checks both numbers against CoinGecko's price history: was the token really at the claimed market cap when the call went out, and did it really reach the claimed peak? Then it shows what holding from the call gives today, because a peak is not what a follower takes home.</p>
        <p class="sub"><strong>${n(totalAuditsNum)}</strong> calls audited on their own · every row links to its sealed receipt${solanaShareLine}</p>
        ${networksComplete ? `<div class="net-filter" role="group" aria-label="Filter callers by network">
          <button type="button" data-net-filter="all" aria-pressed="true">All networks</button>
          <button type="button" data-net-filter="solana" aria-pressed="false">Solana only</button>
        </div>` : ""}
        <div class="tbl-wrap"><table id="caller-table">
          <tr><th>Caller</th><th>Networks</th><th>Calls audited</th><th>Entry held up</th><th>Peak held up</th><th>Claimed (median)</th><th>Holding from the call, now (median)</th><th>Holders now below entry</th></tr>
          ${callerRows || `<tr><td colspan="8">No call audits yet.</td></tr>`}
        </table></div>
        <p class="sub" style="margin-top:10px;">Entry: the claimed market cap is inside the price range of the 1-minute candle that holds the call (25% margin; the 5-minute candle when no minute traded around the call). Peak: the highest market cap after the call reached the claim (15% margin). "Can't check" means no pool traded yet when the call went out; it never counts against the caller. Market cap / FDV history = price history x today's market cap (or FDV) / price, so historical values can drift for tokens whose supply changed.</p>
      </section>`;
  const rows = card.channels
    .map(
      (c) => `<tr><td><a href="https://t.me/${escapeHtml(c.channel)}" target="_blank" rel="noreferrer"><strong>t.me/${escapeHtml(c.channel)}</strong></a></td><td>${c.checks}</td><td>${c.settled}</td><td>${c.claims.TRUE}</td><td>${c.claims.MISLEADING}</td><td>${c.claims.FALSE}</td><td><strong>${c.heldUpPct === null ? "–" : `${c.heldUpPct}%`}</strong></td><td>${c.claims.UNVERIFIABLE}</td></tr>`
    )
    .join("");
  const lists = card.channels
    .map((c) => {
      const items = c.receipts
        .map((r) => {
          const t = r.verdicts.filter((v) => v === "TRUE").length;
          const bad = r.verdicts.filter((v) => v === "FALSE" || v === "MISLEADING").length;
          const settled = r.verdicts.filter((v) => v !== "UNVERIFIABLE").length;
          return `<li><span class="token-pill">${escapeHtml(displaySymbol(r.symbol))}</span><a href="/r/${encodeURIComponent(r.id)}">${t} held up, ${bad} did not (${settled} checkable)</a><span class="when">${escapeHtml(formatUtcTime(r.createdAt))} · <a href="${escapeHtml(r.postUrl)}" target="_blank" rel="noreferrer">post</a></span></li>`;
        })
        .join("");
      return `<section class="card"><h2 class="section-h">t.me/${escapeHtml(c.channel)}</h2><ul class="mini-list">${items}</ul></section>`;
    })
    .join("");
  const withdrawn = card.withdrawn.length
    ? `<section class="card"><h2 class="section-h">Withdrawn by us</h2><p class="sub">Checks where Receipts misread the post. Each one carries a published correction on its receipt page and is left out of the counts above; the sealed receipt itself is unchanged.</p><ul class="mini-list">${card.withdrawn
        .map(
          (r) =>
            `<li><span class="token-pill">${escapeHtml(displaySymbol(r.symbol))}</span><a href="/r/${encodeURIComponent(r.id)}">receipt with correction</a><span class="when">${escapeHtml(formatUtcTime(r.createdAt))} · <a href="${escapeHtml(r.postUrl)}" target="_blank" rel="noreferrer">post</a></span></li>`
        )
        .join("")}</ul></section>`
    : "";
  const sinceText = card.since ? escapeHtml(formatUtcTime(card.since)) : "–";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Channel report card — Receipts</title>
  ${FAVICON_LINK}
  <style>
    ${SHARED_CSS}
    .tbl-wrap { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { text-align: left; padding: 8px 8px; border-bottom: 1px solid var(--border); font-size: 0.92rem; }
    td { white-space: nowrap; }
    th { font-size: 0.74rem; text-transform: uppercase; color: var(--muted); vertical-align: bottom; }
    .stat-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin: 14px 0; }
    .stat { border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; background: #fff; }
    .stat-n { font-size: 1.7rem; font-weight: 800; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
    .stat-l { font-size: 0.84rem; color: var(--muted); margin-top: 2px; }
    .findings { margin: 6px 0 8px; padding-left: 1.2rem; line-height: 1.6; }
    .copy-list { list-style: none; margin: 10px 0 0; padding: 0; }
    .copy-item { display: block; padding: 10px 0; border-top: 1px solid var(--border); font-size: 0.92rem; line-height: 1.55; }
    .copy-text { margin-top: 4px; color: var(--muted); overflow-wrap: anywhere; }
    @media (max-width: 720px) { .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  </style>
</head>
<body>
  <div class="wrap">
    ${topbar("/channels")}
    <main>
      ${findings}
      ${callerCard}
      ${copySection}
      <section class="card hero-card">
        <h1 class="hero-headline" style="margin-top:0;">Channel report card</h1>
        <p class="sub">Receipts reads public Telegram call channels on its own and checks the claims in their posts against CoinGecko. This page adds up every one of those checks, per channel. A claim "held up" when CoinGecko's number matched it within the fixed tolerances; claims CoinGecko cannot settle are counted apart and never against the channel.</p>
        <p class="sub"><strong>${card.totalChecks}</strong> posts checked on their own since ${sinceText} · every row links to its sealed receipt.</p>
        <div class="tbl-wrap"><table>
          <tr><th>Channel</th><th>Posts checked</th><th>Checkable claims</th><th>Held up</th><th>Misleading</th><th>False</th><th>Held up %</th><th>Can't check</th></tr>
          ${rows || `<tr><td colspan="8">No checks yet.</td></tr>`}
        </table></div>
        <p class="sub" style="margin-top:10px;">Small samples move a lot: read the percentage together with the number of claims behind it.</p>
      </section>
      ${lists}
      ${callerLists}
      ${withdrawn}
    </main>
    <footer>
      <span>Data by CoinGecko API · sealed on Solana</span>
      <a href="/api/channels">JSON</a>
    </footer>
  </div>
  <script>
    (function () {
      const buttons = document.querySelectorAll('[data-net-filter]');
      const rows = document.querySelectorAll('#caller-table tr.caller-row');
      if (!buttons.length || !rows.length) return;
      function apply(mode) {
        buttons.forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-net-filter') === mode)));
        rows.forEach((tr) => {
          const solOnly = mode === 'solana';
          const hasSol = tr.getAttribute('data-has-solana') === '1';
          tr.hidden = solOnly && !hasSol;
          const setCol = (name, bold) => {
            const td = tr.querySelector('td[data-col="' + name + '"]');
            if (!td) return;
            const val = solOnly && hasSol ? tr.getAttribute('data-sol-' + name) : td.getAttribute('data-all');
            if (val == null) return;
            if (bold) td.innerHTML = '<strong>' + val.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</strong>';
            else td.textContent = val;
          };
          setCol('audits', false);
          setCol('entry', false);
          setCol('peak', false);
          setCol('claimed', false);
          setCol('hold', true);
          setCol('down', false);
        });
      }
      buttons.forEach((b) => b.addEventListener('click', () => apply(b.getAttribute('data-net-filter') || 'all')));
    })();
  </script>
</body>
</html>`;
}
