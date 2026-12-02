import { readFileSync } from "node:fs";
import { defineConfig, type Plugin } from "vitest/config";

function binaryAssetPlugin(): Plugin {
  return {
    name: "vitest-binary-assets",
    enforce: "pre",
    load(id) {
      if (id.endsWith(".wasm") || id.endsWith(".ttf")) {
        const cleanId = id.split("?")[0];
        const b64 = readFileSync(cleanId).toString("base64");
        return `export default Uint8Array.from(Buffer.from("${b64}", "base64"));`;
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [binaryAssetPlugin()],
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    server: {
      deps: {
        inline: [/@resvg\/resvg-wasm/],
      },
    },
  },
});
