import type { ClaimVerdict } from "./verdict.js";
import { captureError } from "../observability.js";

const NUMBER_RE = /[-+]?\d[\d,]*(?:\.\d+)?/g;

export function numbersInText(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const val = Number(m[0].replace(/,/g, ""));
    if (Number.isFinite(val)) out.push(val);
  }
  return out;
}

export function isDirectionConsistent(sentence: string, verdict: ClaimVerdict): boolean {
  const s = sentence.toLowerCase();
  const r = verdict.reason.toLowerCase();

  // Reject vague "within" / "matches" wording when the reason establishes an above/below/shortfall direction or mismatch
  const reasonIsBelow = r.includes(", below ") || r.includes("not found") || r.includes("not in ");
  const reasonIsAbove = r.includes(", above ");
  const reasonHasWithin = r.includes("within ");
  if ((reasonIsBelow || reasonIsAbove) && !reasonHasWithin && /\b(within|matches)\b/i.test(s)) {
    return false;
  }
  if (reasonIsBelow && !reasonIsAbove && /\b(above|higher than|exceeds|exceeding|at least|older than)\b/i.test(s)) {
    return false;
  }
  if (reasonIsAbove && !reasonIsBelow && /\b(below|under|lower than|less than|younger than)\b/i.test(s)) {
    return false;
  }
  if (reasonHasWithin && /\b(more than|away from)\b/i.test(s)) {
    return false;
  }

  // Authority & boolean state consistency
  if (r.includes("is renounced") && !r.includes("not renounced") && /\bis active\b/i.test(s)) {
    return false;
  }
  if (r.includes("is active") && !r.includes("not active") && /\bis renounced\b/i.test(s)) {
    return false;
  }
  if (verdict.verdict === "FALSE" && /\b(appears in|was found on|matches|accurate)\b/i.test(s)) {
    return false;
  }
  if (verdict.verdict === "TRUE" && /\b(not found|was not found|is not in)\b/i.test(s)) {
    return false;
  }
  return true;
}

export function isSentenceGrounded(sentence: string, verdict: ClaimVerdict): boolean {
  const allowedPool = [
    ...numbersInText(verdict.claimedDisplay),
    ...numbersInText(verdict.observedDisplay),
    ...numbersInText(verdict.reason),
    ...(typeof verdict.observedValue === "number" ? [verdict.observedValue] : []),
  ];
  const nums = numbersInText(sentence);
  const numbersOk = nums.every((n) =>
    allowedPool.some((ref) => Math.abs(n - ref) <= Math.max(1e-6, Math.abs(ref) * 0.015))
  );
  return numbersOk && isDirectionConsistent(sentence, verdict);
}

function hasNear(pool: number[], n: number): boolean {
  return pool.some((ref) => Math.abs(n - ref) <= Math.max(1e-6, Math.abs(ref) * 0.015));
}

/**
 * The sentence must keep the comparison: it names a number that only the claim has and a number
 * that only the observation has (when each side has one). "The price change was -3.31%" for a
 * "+400%" claim is dropped in favour of the template, which always states both.
 */
export function keepsComparison(sentence: string, verdict: ClaimVerdict): boolean {
  const claimed = numbersInText(verdict.claimedDisplay);
  const observed = numbersInText(verdict.observedDisplay);
  const claimedOnly = claimed.filter((n) => !hasNear(observed, n));
  const observedOnly = observed.filter((n) => !hasNear(claimed, n));
  const nums = numbersInText(sentence);
  if (claimedOnly.length && !nums.some((n) => hasNear(claimedOnly, n))) return false;
  if (observedOnly.length && !nums.some((n) => hasNear(observedOnly, n))) return false;
  return true;
}

export function buildTemplateSentence(verdict: ClaimVerdict): string {
  const clean = verdict.reason.replace(/^(TRUE|FALSE|MOSTLY TRUE|MISLEADING|UNVERIFIABLE)\s*:\s*/i, "").trim();
  return clean || `Observed ${verdict.observedDisplay} (claimed ${verdict.claimedDisplay}).`;
}

export async function summarizeVerdict(
  verdict: ClaimVerdict,
  options: { openRouterApiKey?: string; openRouterModel?: string; fetchFn?: typeof fetch } = {}
): Promise<string> {
  const fallback = buildTemplateSentence(verdict);
  if (verdict.verdict === "UNVERIFIABLE") return fallback;
  // Yes/no claims (listings, authorities, trending) already have a plain deterministic sentence.
  if (numbersInText(verdict.claimedDisplay).length === 0) return fallback;
  const apiKey = (options.openRouterApiKey || "").trim();
  if (!apiKey) return fallback;

  const fetchFn = options.fetchFn ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  try {
    const res = await fetchFn("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: options.openRouterModel || "google/gemini-2.5-flash-lite",
        temperature: 0,
        messages: [
          {
            role: "system",
            content:
              "Write one plain sentence that states the observed value and how it compares with the claimed value, for example 'The 24h price change is -3.31%, far below the claimed 400%.' Do not repeat the verdict word (like TRUE or FALSE). Always name the period ('now' or '24h'/'1h'/etc.) and reuse only numbers from the provided evidence fields.",
          },
          {
            role: "user",
            content: JSON.stringify({
              verdict: verdict.verdict,
              claimed: verdict.claimedDisplay,
              observed: verdict.observedDisplay,
              reason: verdict.reason,
            }),
          },
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return fallback;
    const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const candidate = (data.choices?.[0]?.message?.content || "").trim();
    if (!candidate || !isSentenceGrounded(candidate, verdict) || !keepsComparison(candidate, verdict)) {
      return fallback;
    }
    return candidate;
  } catch (caught) {
    captureError(caught, "checker/summarizer.ts:116", "warning");
    return fallback;
  }
}
