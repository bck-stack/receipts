import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/index.js";

describe("Worker health", () => {
  it("returns ok on /api/health", async () => {
    const res = await handleRequest(new Request("http://localhost/api/health"), {});
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ ok: true, service: "receipts", mode: "public" });
  });
});
