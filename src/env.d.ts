declare module "*.wasm" {
  const mod: WebAssembly.Module | ArrayBuffer | Uint8Array;
  export default mod;
}

declare module "*.ttf" {
  const buf: ArrayBuffer | Uint8Array;
  export default buf;
}
