import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CARD_GLYPH_RANGES, cardSafe, cardTokenLabel } from "../src/web/ui.js";

/** Code points in a TrueType font's format-4 cmap subtable (the card fonts carry only format 4). */
function cmapCodePoints(file: string): Set<number> {
  const buf = fs.readFileSync(file);
  const numTables = buf.readUInt16BE(4);
  let cmapOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (buf.toString("ascii", rec, rec + 4) === "cmap") cmapOffset = buf.readUInt32BE(rec + 8);
  }
  if (cmapOffset < 0) throw new Error(`${file}: no cmap`);
  const sub = cmapOffset + buf.readUInt32BE(cmapOffset + 4 + 4); // first encoding record
  if (buf.readUInt16BE(sub) !== 4) throw new Error(`${file}: cmap is not format 4`);
  const segX2 = buf.readUInt16BE(sub + 6);
  const ends = sub + 14;
  const starts = ends + segX2 + 2;
  const deltas = starts + segX2;
  const rangeOffsets = deltas + segX2;
  const out = new Set<number>();
  for (let i = 0; i < segX2 / 2; i++) {
    const end = buf.readUInt16BE(ends + i * 2);
    const start = buf.readUInt16BE(starts + i * 2);
    const delta = buf.readInt16BE(deltas + i * 2);
    const ro = buf.readUInt16BE(rangeOffsets + i * 2);
    for (let c = start; c <= end && c !== 0xffff; c++) {
      let glyph: number;
      if (ro === 0) glyph = (c + delta) & 0xffff;
      else {
        const g = buf.readUInt16BE(rangeOffsets + i * 2 + ro + (c - start) * 2);
        glyph = g === 0 ? 0 : (g + delta) & 0xffff;
      }
      if (glyph !== 0) out.add(c);
    }
  }
  return out;
}

describe("card text only uses glyphs the bundled font has", () => {
  it("CARD_GLYPH_RANGES matches both card fonts (U+FEFF, the byte-order mark, left out on purpose)", () => {
    const listed = new Set<number>();
    for (const [lo, hi] of CARD_GLYPH_RANGES) for (let c = lo; c <= hi; c++) listed.add(c);
    for (const weight of ["400", "700"]) {
      const font = cmapCodePoints(path.join(__dirname, "..", "src", "assets", `inter-${weight}.ttf`));
      font.delete(0);
      font.delete(0xfeff);
      expect([...font].sort((a, b) => a - b)).toEqual([...listed].sort((a, b) => a - b));
    }
  });

  it("11 Dec: the token パンチ ($PUNCH) printed empty boxes; its card label is now PUNCH", () => {
    expect(cardTokenLabel({ symbol: "Punch", name: "パンチ", address: "6SjiDjxx1qu8" })).toBe("PUNCH");
    expect(cardTokenLabel({ symbol: "BITPE", name: "Bitpe Coin" })).toBe("BITPE (Bitpe Coin)");
    expect(cardTokenLabel({ symbol: "au79", name: "AU79" })).toBe("AU79");
    // A symbol with no drawable letter falls back to the name, then to the short address.
    expect(cardTokenLabel({ symbol: "猫", name: "Neko" })).toBe("Neko");
    expect(cardTokenLabel({ symbol: "猫", name: "猫猫", address: "AT13ip0000Yo3o" })).toBe("AT13…Yo3o");
  });

  it("spells symbols out, keeps Latin letters without their accent, drops the rest", () => {
    expect(cardSafe("holders ≥ 500")).toBe("holders >= 500");
    expect(cardSafe("$64K → $144K")).toBe("$64K -> $144K");
    expect(cardSafe("Şahin coin")).toBe("Sahin coin");
    expect(cardSafe("MOON 🚀 (月)")).toBe("MOON");
    expect(cardSafe("Café crème")).toBe("Café crème");
    for (const ch of cardSafe("パンチ 🚀 Ωmega ŞĞ € → ≥")) {
      const cp = ch.codePointAt(0)!;
      expect(CARD_GLYPH_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)).toBe(true);
    }
  });
});
