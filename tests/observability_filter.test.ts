import { describe, expect, it } from "vitest";
import { isRuntimeNotice } from "../src/observability.js";

describe("Sentry runtime-notice filter", () => {
  it("drops only Node.js ExperimentalWarning notices", () => {
    expect(isRuntimeNotice({ message: "(node:8) ExperimentalWarning: vm.USE_MAIN_CONTEXT_DEFAULT_LOADER is an experimental feature" })).toBe(true);
    expect(isRuntimeNotice({ logentry: { message: "(node:12) ExperimentalWarning: Type Stripping is an experimental feature" } })).toBe(true);
  });

  it("keeps deprecation warnings, which can announce a future break", () => {
    expect(isRuntimeNotice({ message: "(node:12) DeprecationWarning: The `punycode` module is deprecated." })).toBe(false);
  });

  it("keeps the app's own warnings and errors", () => {
    expect(isRuntimeNotice({ message: "Solana seal failed: blockhash not found" })).toBe(false);
    expect(isRuntimeNotice({ message: "D1_ERROR: too many writes (node:8) ExperimentalWarning" })).toBe(false);
    expect(isRuntimeNotice({ message: "Error: (node:8) ExperimentalWarning: wrapped in a real error" })).toBe(false);
    expect(isRuntimeNotice({})).toBe(false);
  });
});
