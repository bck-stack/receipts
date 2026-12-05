import { Resvg, initWasm } from "@resvg/resvg-wasm";
import resvgWasm from "@resvg/resvg-wasm/index_bg.wasm";
import inter400 from "../assets/inter-400.ttf";
import inter700 from "../assets/inter-700.ttf";

let wasmInitPromise: Promise<void> | null = null;

function toUint8Array(data: WebAssembly.Module | ArrayBuffer | Uint8Array): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new Error("Expected binary buffer");
}

async function ensureResvgInitialized(): Promise<void> {
  if (!wasmInitPromise) {
    wasmInitPromise = initWasm(resvgWasm as WebAssembly.Module | Uint8Array);
  }
  await wasmInitPromise;
}

export async function renderReceiptSvgToPng(svg: string, width = 1200): Promise<Uint8Array> {
  await ensureResvgInitialized();
  const fontBuffers = [
    toUint8Array(inter400 as ArrayBuffer | Uint8Array),
    toUint8Array(inter700 as ArrayBuffer | Uint8Array),
  ];

  const normalizedSvg = svg
    .replace(/ui-monospace,\s*monospace/g, "Inter")
    .replace(/monospace/g, "Inter")
    .replace(/system-ui,\s*sans-serif/g, "Inter");

  const resvg = new Resvg(normalizedSvg, {
    fitTo: { mode: "width", value: width },
    font: {
      fontBuffers,
      defaultFontFamily: "Inter",
      sansSerifFamily: "Inter",
      monospaceFamily: "Inter",
    },
  });
  const rendered = resvg.render();
  const png = rendered.asPng();
  rendered.free();
  resvg.free();
  return png;
}
