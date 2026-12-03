import type { ClaimVerdict } from "./verdict.js";

const NUMBER_RE = /[-+]?\d[\d,]*(?:\.\d+)?/g;

export function numbersInText(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const val = Number(m[0].replace(/,/g, ""));
    if (Number.isFinite(val)) out.push(val);
  }
  return out;
}

export function isSentenceGrounded(sentence: string, verdict: ClaimVerdict): boolean {
  const allowedPool = [
    ...numbersInText(verdict.claimedDisplay),
    ...numbersInText(verdict.observedDisplay),
    ...numbersInText(verdict.reason),
    ...(typeof verdict.observedValue === "number" ? [verdict.observedValue] : []),
  ];
  const nums = numbersInText(sentence);
  return nums.every((n) =>
    allowedPool.some((ref) => Math.abs(n - ref) <= Math.max(1e-6, Math.abs(ref) * 0.015))
  );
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
              "Write one plain sentence stating only the observed evidence without repeating the verdict word (like TRUE or FALSE). Always name the period ('now' or '24h'/'1h'/etc.) and reuse only numbers from the provided evidence fields.",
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
    if (!candidate || !isSentenceGrounded(candidate, verdict)) {
      return fallback;
    }
    return candidate;
  } catch {
    return fallback;
  }
}
