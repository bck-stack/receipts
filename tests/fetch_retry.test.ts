import { describe, expect, it } from "vitest";
import { fetchRetry } from "../src/net/fetchRetry.js";

const noSleep = async () => {};
const netError = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: { code } });

function scripted(steps: Array<number | Error>) {
  let calls = 0;
  const fn = (async () => {
    const step = steps[Math.min(calls, steps.length - 1)];
    calls++;
    if (step instanceof Error) throw step;
    return new Response("{}", { status: step });
  }) as unknown as typeof fetch;
  return { fn, calls: () => calls };
}

describe("fetchRetry", () => {
  it("rides out a short network break", async () => {
    const s = scripted([netError("ENETUNREACH"), netError("ECONNRESET"), 200]);
    const res = await fetchRetry(s.fn, "https://api.example.com/x", {}, { sleep: noSleep });
    expect(res.status).toBe(200);
    expect(s.calls()).toBe(3);
  });

  it("retries 429 and 5xx, then hands the last answer back", async () => {
    const s = scripted([503, 429, 502]);
    const res = await fetchRetry(s.fn, "https://api.example.com/x", {}, { sleep: noSleep });
    expect(res.status).toBe(502);
    expect(s.calls()).toBe(3);
  });

  it("does not retry a real answer such as 400 or 404", async () => {
    const s = scripted([404, 200]);
    const res = await fetchRetry(s.fn, "https://api.example.com/x", {}, { sleep: noSleep });
    expect(res.status).toBe(404);
    expect(s.calls()).toBe(1);
  });

  it("names the host and attempts when the network stays down", async () => {
    const s = scripted([netError("ENETUNREACH")]);
    await expect(fetchRetry(s.fn, "https://lite-api.jup.ag/q", {}, { sleep: noSleep })).rejects.toThrow(
      "lite-api.jup.ag unreachable after 3 attempts (ENETUNREACH)"
    );
  });

  it("connectOnly: retries only errors raised before the request left", async () => {
    const before = scripted([netError("ECONNREFUSED"), 200]);
    expect((await fetchRetry(before.fn, "https://a.b/x", {}, { connectOnly: true, sleep: noSleep })).status).toBe(200);
    const after = scripted([netError("ECONNRESET"), 200]);
    await expect(fetchRetry(after.fn, "https://a.b/x", {}, { connectOnly: true, sleep: noSleep })).rejects.toThrow(
      "after 1 attempt (ECONNRESET)"
    );
    expect(after.calls()).toBe(1);
    const busy = scripted([503, 200]);
    expect((await fetchRetry(busy.fn, "https://a.b/x", {}, { connectOnly: true, sleep: noSleep })).status).toBe(503);
  });
});
