import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildEvidenceBundle } from "../src/bundle/canonical.js";
import { buildWeeklyReport } from "../src/bundle/report.js";
import { MemoryBundleStore } from "../src/bundle/store.js";
import { resolveTokenEvidence } from "../src/checker/resolver.js";
import { evaluateAllClaims } from "../src/checker/verdict.js";
import { extractClaimsDeterministic } from "../src/claims/extractor.js";
import { CoinGeckoClient } from "../src/coingecko/client.js";
import { createAppHandler } from "../src/index.js";
import { createGroupBotState } from "../src/telegram/bot.js";
import { verifyBundleObject } from "../scripts/verify.js";

const FIXTURES_DIR = path.resolve(process.cwd(), "fixtures");
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

function loadBody(name: string) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, name), "utf8")).body;
}

function makeFixtureFetch(): typeof fetch {
  return async (input) => {
    const url = String(input);
    if (url.includes(`/tokens/${JUP}/info`)) return new Response(JSON.stringify(loadBody("pro_jup_info.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/top_holders`)) return new Response(JSON.stringify(loadBody("pro_jup_holders.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}/pools`)) return new Response(JSON.stringify(loadBody("gecko_large_jup_pools.json")), { status: 200 });
    if (url.includes(`/tokens/${JUP}`)) return new Response(JSON.stringify(loadBody("pro_jup_token.json")), { status: 200 });
    if (url.includes("/coins/jupiter-exchange-solana")) return new Response(JSON.stringify(loadBody("pro_jup_coin.json")), { status: 200 });
    return new Response("not found", { status: 404 });
  };
}

describe("Receipts spec, Telegram and weekly report features", () => {
  it("surfaces prominent Solana x402 data bill and standalone /verify + CLI verify helper", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: makeFixtureFetch() });
    const post = `$JUP ${JUP} up 300% today, liquidity $3.5M`;
    const extracted = extractClaimsDeterministic(post);
    const snap = await resolveTokenEvidence(client, extracted.tokenQuery);
    // Simulate 3 paid x402 calls on snapshot for data bill check
    snap.evidenceList[0].paidUsd = 0.005;
    snap.evidenceList[1].paidUsd = 0.005;
    snap.evidenceList[2].paidUsd = 0.005;
    snap.totalPaidUsd = 0.015;
    const verdicts = evaluateAllClaims(extracted.claims, snap);

    const bundle = await buildEvidenceBundle({ id: "rcpt_x402_bill", inputPost: post, snapshot: snap, verdicts });
    const store = new MemoryBundleStore();
    await store.put(bundle);

    const app = createAppHandler({ store });
    const html = await (await app(new Request("http://localhost/r/rcpt_x402_bill"), {})).text();
    expect(html).toContain("This check bought 3 data points from CoinGecko for $0.015 on Solana");

    // Verify no SHA-256/mint/memo leaked above Proof section
    const aboveProof = html.split('id="proof-section"')[0];
    expect(aboveProof).not.toMatch(/SHA-256|\bmint\b|\bmemo\b/i);

    const verifyPageRes = await app(new Request("http://localhost/verify"), {});
    expect(verifyPageRes.status).toBe(200);
    expect(await verifyPageRes.text()).toContain("Verify SHA-256");

    const cliCheck = await verifyBundleObject(bundle);
    expect(cliCheck.hashValid).toBe(true);
    expect(cliCheck.memoMatchesBundle).toBe(true);
    expect(cliCheck.paidCount).toBe(3);
  });

  it("Telegram /check on reply sends compact PNG card & /recent exposes anonymized checks", async () => {
    const store = new MemoryBundleStore();
    const botState = createGroupBotState();
    const tgCalls: Array<{ url: string; body: Record<string, unknown> }> = [];

    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("api.telegram.org")) {
        tgCalls.push({ url, body: JSON.parse(String(init?.body || "{}")) });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 9 } }), { status: 200 });
      }
      return makeFixtureFetch()(input, init);
    };

    const app = createAppHandler({ store, botState, fetchFn });
    const res = await app(
      new Request("http://localhost/api/telegram/webhook", {
        method: "POST",
        body: JSON.stringify({
          update_id: 99,
          message: {
            message_id: 50,
            chat: { id: -200, type: "supergroup" },
            from: { id: 77, username: "alice_private" },
            text: "/check",
            reply_to_message: {
              message_id: 49,
              text: `$JUP ${JUP} liquidity $3.5M`,
            },
          },
        }),
      }),
      { COINGECKO_API_KEY: "k", COINGECKO_API_MODE: "pro", TELEGRAM_BOT_TOKEN: "tg-tok" }
    );
    expect(res.status).toBe(200);
    expect(tgCalls[0].url).toContain("/sendPhoto");
    expect(String(tgCalls[0].body.photo)).toContain("/card.png");

    const recentHtml = await (await app(new Request("http://localhost/recent"), {})).text();
    expect(recentHtml).toContain("Recent Receipts");
    expect(recentHtml).toContain("JUP");
    expect(recentHtml).not.toContain("alice_private");

    const recentApi = (await (await app(new Request("http://localhost/api/recent"), {})).json()) as { count: number };
    expect(recentApi.count).toBe(1);
  });

  it("builds grounded Weekly Receipts Report from stored checks and serves /report + /api/report", async () => {
    const client = new CoinGeckoClient({ mode: "pro", apiKey: "k", fetchFn: makeFixtureFetch() });
    const post = `$JUP ${JUP} up 300% today, liquidity $3.5M`;
    const extracted = extractClaimsDeterministic(post);
    const snap = await resolveTokenEvidence(client, extracted.tokenQuery);
    const verdicts = evaluateAllClaims(extracted.claims, snap);
    const bundle = await buildEvidenceBundle({ id: "rcpt_rep_1", inputPost: post, snapshot: snap, verdicts });

    const store = new MemoryBundleStore();
    await store.put(bundle);

    const report = buildWeeklyReport(await store.listRecent(50));
    expect(report.totalChecks).toBe(1);
    expect(report.totalClaims).toBe(2);
    expect(report.verdictBreakdown.FALSE).toBe(1);
    expect(report.verdictBreakdown.TRUE).toBe(1);
    expect(report.topTokens[0].symbol).toBe("JUP");
    expect(report.commonFalseClaimTypes[0].type).toBe("price_change");

    const app = createAppHandler({ store });
    const html = await (await app(new Request("http://localhost/report"), {})).text();
    expect(html).toContain("Weekly Receipts Report");
    expect(html).toContain("Most Common False or Misleading Claim Types");

    const apiJson = (await (await app(new Request("http://localhost/api/report"), {})).json()) as { totalChecks: number };
    expect(apiJson.totalChecks).toBe(1);
  });
});
