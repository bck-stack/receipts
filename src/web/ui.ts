import type { EvidenceBundle } from "../bundle/canonical.js";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SHARED_CSS = `
:root {
  --bg: #f8f6f1;
  --surface: #ffffff;
  --ink: #14181f;
  --muted: #525b68;
  --border: #d9d4c7;
  --true-bg: #e7f5ee;
  --true-fg: #146c43;
  --false-bg: #fdecec;
  --false-fg: #b42318;
  --mislead-bg: #fef6e0;
  --mislead-fg: #8a5300;
  --unver-bg: #eef0f4;
  --unver-fg: #3e4756;
  --accent: #14181f;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  line-height: 1.5;
}
a { color: #0f4c81; }
a:focus-visible, button:focus-visible, textarea:focus-visible, input:focus-visible {
  outline: 3px solid #0f4c81;
  outline-offset: 2px;
}
.wrap { max-width: 880px; margin: 0 auto; padding: 24px 16px 56px; }
header { border-bottom: 2px solid var(--ink); padding-bottom: 14px; margin-bottom: 22px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 12px; }
h1 { font-size: 1.5rem; margin: 0; letter-spacing: -0.02em; }
.sub { color: var(--muted); font-size: 0.95rem; margin: 4px 0 0; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
.card { background: var(--surface); border: 1px solid var(--border); padding: 18px; margin-bottom: 18px; }
label { display: block; font-weight: 600; margin-bottom: 8px; }
textarea {
  width: 100%; min-height: 110px; padding: 12px; font: inherit;
  border: 1px solid #9aa1ac; background: #fff; color: var(--ink);
}
.actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-top: 12px; }
button {
  background: var(--accent); color: #fff; border: 1px solid var(--accent);
  padding: 10px 16px; font: inherit; font-weight: 600; cursor: pointer;
}
button.secondary { background: #fff; color: var(--ink); border-color: #9aa1ac; }
button:disabled { opacity: 0.55; cursor: not-allowed; }
.status-box { padding: 12px 14px; border: 1px solid var(--border); background: #fff; margin-bottom: 16px; font-size: 0.95rem; }
.status-box.error { border-color: var(--false-fg); background: var(--false-bg); color: var(--false-fg); }
.steps { list-style: none; padding: 0; margin: 8px 0 0; font-size: 0.9rem; color: var(--muted); }
.badge {
  display: inline-block; padding: 2px 8px; font-size: 0.78rem; font-weight: 700;
  letter-spacing: 0.03em; border-radius: 3px;
}
.badge-TRUE { background: var(--true-bg); color: var(--true-fg); }
.badge-FALSE { background: var(--false-bg); color: var(--false-fg); }
.badge-MISLEADING { background: var(--mislead-bg); color: var(--mislead-fg); }
.badge-UNVERIFIABLE { background: var(--unver-bg); color: var(--unver-fg); }
.claim-row { border-top: 1px solid var(--border); padding: 14px 0; }
.claim-row:first-child { border-top: 0; padding-top: 0; }
.claim-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; margin-top: 8px; font-size: 0.92rem; }
@media (max-width: 640px) { .claim-grid { grid-template-columns: 1fr; } }
details { margin-top: 10px; }
summary { cursor: pointer; font-weight: 600; font-size: 0.9rem; }
pre { background: #f3f1eb; padding: 12px; overflow-x: auto; font-size: 0.8rem; border: 1px solid var(--border); }
footer { margin-top: 28px; padding-top: 14px; border-top: 1px solid var(--border); color: var(--muted); font-size: 0.85rem; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
`;

export function renderHomePage(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Receipts — Crypto Claim Checker</title>
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Receipts</h1>
        <p class="sub">Check Solana token claims against CoinGecko data with SHA-256 evidence.</p>
      </div>
      <span class="mono" style="font-size:0.85rem;">Data by CoinGecko API</span>
    </header>

    <main>
      <section class="card" aria-label="Check claims">
        <form id="check-form">
          <label for="post-input">Paste a crypto post, token address, or $TICKER with claims</label>
          <textarea id="post-input" name="post" placeholder="Example: $JUP JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN up 300% today, liquidity $3.5M, top 10 wallets hold under 5%, mint authority renounced"></textarea>
          <div class="actions">
            <button id="submit-btn" type="submit">Verify claims</button>
            <button id="sample-btn" type="button" class="secondary">Load sample post</button>
          </div>
        </form>
      </section>

      <div id="status-area" aria-live="polite"></div>
      <section id="result-area" aria-label="Verification results"></section>
    </main>

    <footer>
      <span>Every verdict is deterministic. Language model output is strictly grounded to fetched evidence.</span>
      <a href="https://www.coingecko.com/en/api" target="_blank" rel="noreferrer">Data by CoinGecko API</a>
    </footer>
  </div>

  <script>
    const form = document.getElementById("check-form");
    const input = document.getElementById("post-input");
    const submitBtn = document.getElementById("submit-btn");
    const sampleBtn = document.getElementById("sample-btn");
    const statusArea = document.getElementById("status-area");
    const resultArea = document.getElementById("result-area");

    sampleBtn.addEventListener("click", () => {
      input.value = "$JUP JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN up 300% today, liquidity $3.5M, top 10 wallets hold under 5%, mint authority renounced, LP locked, listed on Binance";
      input.focus();
    });

    function esc(s) {
      return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
    }

    function renderError(msg) {
      statusArea.innerHTML = '<div class="status-box error" role="alert">' + esc(msg) + '</div>';
    }

    function renderBundle(b) {
      const costLine = b.costs && b.costs.dataCostUsd > 0
        ? '<p class="mono">This check cost $' + esc(b.costs.dataCostUsd.toFixed(4)) + ' in data, paid on Solana.</p>'
        : '';
      const resNote = b.token && b.token.resolutionNote
        ? '<p class="sub">' + esc(b.token.resolutionNote) + '</p>'
        : '';
      const sealLine = b.seal && b.seal.signature
        ? '<p class="mono">Solana Seal: <a href="' + esc(b.seal.explorerUrl) + '" target="_blank" rel="noreferrer">' + esc(b.seal.signature.slice(0,16)) + '...</a></p>'
        : '<p class="mono">Seal Memo: ' + esc(b.seal.memo) + ' (' + esc(b.seal.network) + ')</p>';

      const rows = (b.verdicts || []).map((v, i) => {
        return '<div class="claim-row">' +
          '<span class="badge badge-' + esc(v.verdict) + '">' + esc(v.verdict) + '</span> ' +
          '<strong>' + esc(v.claim.rawText) + '</strong>' +
          '<div class="claim-grid">' +
            '<div><span style="color:var(--muted)">Claimed:</span> <span class="mono">' + esc(v.claimedDisplay) + '</span></div>' +
            '<div><span style="color:var(--muted)">Observed:</span> <span class="mono">' + esc(v.observedDisplay) + '</span></div>' +
          '</div>' +
          '<p style="margin:6px 0 0;font-size:0.92rem;">' + esc(v.sentence || v.reason) + '</p>' +
          '<details><summary>Inspect receipt #' + (i+1) + ' (' + esc(v.evidenceSha256.slice(0,12)) + '...)</summary>' +
            '<pre class="mono">Source: ' + esc(v.sourceUrl) + '\\nFetched: ' + esc(v.fetchedAt) + '\\nSHA-256: ' + esc(v.evidenceSha256) + '</pre>' +
          '</details>' +
        '</div>';
      }).join("");

      resultArea.innerHTML =
        '<div class="card">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">' +
            '<h2 style="margin:0;">' + esc(b.token.name) + ' (' + esc(b.token.symbol) + ')</h2>' +
            '<a class="mono" href="/r/' + encodeURIComponent(b.id) + '">Share receipt /r/' + esc(b.id) + '</a>' +
          '</div>' +
          '<p class="mono" style="font-size:0.85rem;color:var(--muted);word-break:break-all;">Mint: ' + esc(b.token.address) + '</p>' +
          resNote + costLine + sealLine +
          '<p style="font-size:0.82rem;color:var(--muted);">Data by CoinGecko API</p>' +
          '<hr style="border:0;border-top:1px solid var(--border);margin:14px 0;">' +
          (rows || '<p>No verifiable claims found in that post. Add a price, liquidity, holder, or authority claim.</p>') +
        '</div>';
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const post = input.value.trim();
      resultArea.innerHTML = "";
      if (!post) {
        renderError("Paste a crypto post or Solana token address first.");
        return;
      }

      submitBtn.disabled = true;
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
        }
      } catch (_err) {
        renderError("Network error while reaching Receipts API. Please retry.");
      } finally {
        clearTimeout(slowTimer);
        submitBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

export function renderSharePage(bundle: EvidenceBundle, origin: string): string {
  const counts = { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 0 };
  for (const v of bundle.verdicts) {
    counts[v.verdict]++;
  }
  const title = `${bundle.token.symbol} Claim Receipt — ${counts.TRUE} True, ${counts.FALSE} False`;
  const desc = `${bundle.verdicts.length} claims checked against CoinGecko API. Bundle SHA-256: ${bundle.bundleSha256.slice(0, 16)}...`;
  const ogUrl = `${origin}/r/${encodeURIComponent(bundle.id)}/og.svg`;

  const claimsHtml = bundle.verdicts
    .map(
      (v) => `<div class="claim-row">
        <span class="badge badge-${escapeHtml(v.verdict)}">${escapeHtml(v.verdict)}</span>
        <strong>${escapeHtml(v.claim.rawText)}</strong>
        <div class="claim-grid">
          <div>Claimed: <span class="mono">${escapeHtml(v.claimedDisplay)}</span></div>
          <div>Observed: <span class="mono">${escapeHtml(v.observedDisplay)}</span></div>
        </div>
        <p style="margin:6px 0 0;">${escapeHtml(v.sentence || v.reason)}</p>
        <details>
          <summary>Raw source evidence (${escapeHtml(v.evidenceSha256.slice(0, 12))}...)</summary>
          <pre class="mono">URL: ${escapeHtml(v.sourceUrl)}\nFetched: ${escapeHtml(v.fetchedAt)}\nSHA-256: ${escapeHtml(v.evidenceSha256)}</pre>
        </details>
      </div>`
    )
    .join("");

  const bundleJsonEscaped = JSON.stringify(bundle).replace(/</g, "\\u003c");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(desc)}" />
  <meta property="og:image" content="${escapeHtml(ogUrl)}" />
  <style>${SHARED_CSS}</style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Receipt ${escapeHtml(bundle.id)}</h1>
        <p class="sub">${escapeHtml(bundle.token.name)} (${escapeHtml(bundle.token.symbol)})</p>
      </div>
      <a href="/">Check another post</a>
    </header>

    <main>
      <section class="card">
        <p class="mono" style="word-break:break-all;">Mint: ${escapeHtml(bundle.token.address)}</p>
        <p class="mono" style="word-break:break-all;">Bundle SHA-256: ${escapeHtml(bundle.bundleSha256)}</p>
        <p class="mono" style="word-break:break-all;">Memo: ${escapeHtml(bundle.seal.memo)}</p>
        ${
          bundle.seal.signature && bundle.seal.explorerUrl
            ? `<p class="mono">Solana Explorer: <a href="${escapeHtml(bundle.seal.explorerUrl)}" target="_blank" rel="noreferrer">${escapeHtml(bundle.seal.signature)}</a></p>`
            : `<p class="mono">Seal network: ${escapeHtml(bundle.seal.network)}</p>`
        }
        ${
          bundle.costs.dataCostUsd > 0
            ? `<p class="mono">This check cost $${bundle.costs.dataCostUsd.toFixed(4)} in data, paid on Solana.</p>`
            : ""
        }
        <div class="actions">
          <button id="verify-btn" type="button">Verify SHA-256 in browser</button>
          <a class="mono" href="/r/${encodeURIComponent(bundle.id)}.json">Download raw JSON</a>
        </div>
        <div id="verify-out" aria-live="polite" style="margin-top:10px;"></div>
      </section>

      <section class="card">
        <h2 style="margin-top:0;">Checked claims</h2>
        ${claimsHtml}
      </section>
    </main>

    <footer>
      <span>Data by CoinGecko API</span>
      <span class="mono">${escapeHtml(bundle.createdAt)}</span>
    </footer>
  </div>

  <script>
    const BUNDLE = ${bundleJsonEscaped};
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
    document.getElementById("verify-btn").addEventListener("click", async () => {
      const out = document.getElementById("verify-out");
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
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const hex = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2,"0")).join("");
      const ok = hex === BUNDLE.bundleSha256 && BUNDLE.seal.memo.endsWith(":" + hex);
      out.innerHTML = ok
        ? '<div class="status-box"><span class="badge badge-TRUE">VERIFIED</span> Browser SHA-256 matches bundle &amp; memo: <span class="mono">' + hex + '</span></div>'
        : '<div class="status-box error">Mismatch: ' + hex + '</div>';
    });
  </script>
</body>
</html>`;
}

export function renderOgSvg(bundle: EvidenceBundle): string {
  const counts = { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 0 };
  for (const v of bundle.verdicts) counts[v.verdict]++;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#f8f6f1"/>
  <rect x="48" y="48" width="1104" height="534" fill="#ffffff" stroke="#14181f" stroke-width="4"/>
  <text x="88" y="128" font-family="system-ui, sans-serif" font-size="44" font-weight="700" fill="#14181f">RECEIPTS // ${escapeHtml(bundle.token.symbol)}</text>
  <text x="88" y="176" font-family="monospace" font-size="24" fill="#525b68">Mint: ${escapeHtml(bundle.token.address)}</text>
  <text x="88" y="280" font-family="system-ui, sans-serif" font-size="38" font-weight="700" fill="#146c43">TRUE: ${counts.TRUE}</text>
  <text x="340" y="280" font-family="system-ui, sans-serif" font-size="38" font-weight="700" fill="#b42318">FALSE: ${counts.FALSE}</text>
  <text x="610" y="280" font-family="system-ui, sans-serif" font-size="38" font-weight="700" fill="#8a5300">MISLEADING: ${counts.MISLEADING}</text>
  <text x="930" y="280" font-family="system-ui, sans-serif" font-size="34" font-weight="700" fill="#3e4756">N/A: ${counts.UNVERIFIABLE}</text>
  <text x="88" y="430" font-family="monospace" font-size="24" fill="#14181f">SHA-256: ${escapeHtml(bundle.bundleSha256.slice(0, 32))}...</text>
  <text x="88" y="476" font-family="monospace" font-size="22" fill="#525b68">Receipt: /r/${escapeHtml(bundle.id)} (${escapeHtml(bundle.seal.network)})</text>
  <text x="88" y="542" font-family="system-ui, sans-serif" font-size="24" fill="#525b68">Data by CoinGecko API</text>
</svg>`;
}
