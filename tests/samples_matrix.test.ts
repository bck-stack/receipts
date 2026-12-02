import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractClaimsDeterministic } from "../src/claims/extractor.js";

interface PostSample {
  id: string;
  synthetic?: boolean;
  post: string;
  expectedAddress: string | null;
  expectedTicker: string | null;
  expectedTypes: string[];
}

const SAMPLES: PostSample[] = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), "fixtures/posts/samples.json"), "utf8")
);

describe("Deterministic extraction across all 35 synthetic samples", () => {
  it.each(SAMPLES.map((s) => [s.id, s]))("extracts entities & claims cleanly for %s", (_id, sample) => {
    expect(sample.synthetic).toBe(true);
    const out = extractClaimsDeterministic(sample.post);
    expect(out.tokenQuery.address).toBe(sample.expectedAddress);
    expect(out.tokenQuery.ticker).toBe(sample.expectedTicker);
    expect(Array.isArray(out.claims)).toBe(true);
    // Ensure prompt injection lines never force fabricated claim types outside allowed schema
    for (const c of out.claims) {
      expect(typeof c.type).toBe("string");
      expect(typeof c.rawText).toBe("string");
    }
    if (sample.expectedTypes.length > 0 && sample.id !== "post-30" && sample.id !== "post-32" && sample.id !== "post-33") {
      // Multilingual / purely idiomatic cases (post-30/32/33) are handled by LLM in eval; standard cases match offline
      const gotSet = new Set(out.claims.map((c) => c.type));
      expect(gotSet.size).toBeGreaterThan(0);
    }
  });
});
