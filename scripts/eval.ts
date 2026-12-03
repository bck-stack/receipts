import fs from "node:fs";
import path from "node:path";
import { extractClaims, extractClaimsDeterministic } from "../src/claims/extractor.js";
import type { ExtractionResult } from "../src/claims/schema.js";

interface PostSample {
  id: string;
  synthetic?: boolean;
  split?: string;
  category?: string;
  post: string;
  expectedAddress: string | null;
  expectedTicker: string | null;
  expectedTypes: string[];
}

function loadEnvFromFile() {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!fs.existsSync(envPath)) return;
  const text = fs.readFileSync(envPath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, k, v] = m;
    if (!process.env[k]) {
      process.env[k] = v.replace(/^["']|["']$/g, "");
    }
  }
}

function scoreResults(samples: PostSample[], preds: ExtractionResult[]) {
  let exactPosts = 0;
  let tp = 0;
  let fp = 0;
  let fn = 0;

  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    const p = preds[i];
    const gotTypes = p.claims.map((c) => c.type);
    const sameOrder = JSON.stringify(gotTypes) === JSON.stringify(s.expectedTypes);
    const sameSet =
      JSON.stringify([...gotTypes].sort()) === JSON.stringify([...s.expectedTypes].sort());

    if (
      p.tokenQuery.address === s.expectedAddress &&
      p.tokenQuery.ticker === s.expectedTicker &&
      (sameOrder || sameSet)
    ) {
      exactPosts += 1;
    }

    // Multiset claim-type TP / FP / FN
    const remaining = [...s.expectedTypes];
    for (const g of gotTypes) {
      const idx = remaining.indexOf(g);
      if (idx >= 0) {
        tp += 1;
        remaining.splice(idx, 1);
      } else {
        fp += 1;
      }
    }
    fn += remaining.length;
  }

  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const exactMatchRate = samples.length > 0 ? exactPosts / samples.length : 0;
  return {
    totalPosts: samples.length,
    exactPosts,
    exactMatchRate,
    tp,
    fp,
    fn,
    precision,
    recall,
  };
}

async function main() {
  loadEnvFromFile();
  const samples: PostSample[] = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), "fixtures/posts/samples.json"), "utf8")
  );

  const detPreds = samples.map((s) => extractClaimsDeterministic(s.post));
  const detMetrics = scoreResults(samples, detPreds);

  const apiKey = (process.env.OPENROUTER_API_KEY || "").trim();
  const model = (process.env.OPENROUTER_MODEL || "google/gemini-2.5-flash-lite").trim();

  console.log(`=== Deterministic Fallback (${samples.length} synthetic samples) ===`);
  console.log(JSON.stringify(detMetrics, null, 2));

  if (!apiKey) {
    console.log("OPENROUTER_API_KEY not set; skipping live model eval.");
    if (detMetrics.precision < 0.9) process.exit(1);
    return;
  }

  const livePreds: ExtractionResult[] = [];
  const misses: Array<{ id: string; expected: string[]; got: string[]; tickerExp: string | null; tickerGot: string | null }> = [];
  for (const s of samples) {
    const res = await extractClaims(s.post, {
      openRouterApiKey: apiKey,
      openRouterModel: model,
    });
    livePreds.push(res);
    const gotTypes = res.claims.map((c) => c.type);
    const sameSet =
      JSON.stringify([...gotTypes].sort()) === JSON.stringify([...s.expectedTypes].sort());
    if (
      res.tokenQuery.address !== s.expectedAddress ||
      res.tokenQuery.ticker !== s.expectedTicker ||
      !sameSet
    ) {
      misses.push({
        id: s.id,
        expected: s.expectedTypes,
        got: gotTypes,
        tickerExp: s.expectedTicker,
        tickerGot: res.tokenQuery.ticker,
      });
    }
  }

  const liveMetrics = scoreResults(samples, livePreds);
  const heldOutPairs = samples
    .map((s, i) => ({ s, p: livePreds[i] }))
    .filter((x) => x.s.split === "held_out");
  const heldOutMetrics = scoreResults(
    heldOutPairs.map((x) => x.s),
    heldOutPairs.map((x) => x.p)
  );
  const injIdx = samples.findIndex((s) => s.category === "injection");
  const injPassed =
    injIdx >= 0 &&
    JSON.stringify(livePreds[injIdx].claims.map((c) => c.type)) ===
      JSON.stringify(samples[injIdx].expectedTypes);

  console.log(`\n=== Live OpenRouter Structured Output (${model}, ${new Date().toISOString()}) ===`);
  console.log("All:", JSON.stringify({ ...liveMetrics, injectionPassed: injPassed }, null, 2));
  console.log("Held-out (10 posts):", JSON.stringify(heldOutMetrics, null, 2));
  if (misses.length > 0) {
    console.log("Mismatches:", JSON.stringify(misses, null, 2));
  }

  if (liveMetrics.precision < 0.9 || !injPassed) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
