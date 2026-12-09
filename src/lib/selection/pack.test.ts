import { describe, expect, it } from "vitest";
import { isPacked, packSelection, peekPacked, storedBytes, unpackSelection } from "./pack";
import type { Selection } from "./mask";

const make = (w: number, h: number, f: (x: number, y: number) => number): Selection => {
  const data = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = f(x, y);
  return { width: w, height: h, pxPerMm: 11.8, data };
};

describe("packed selections", () => {
  it("round-trip exactly, soft edges included", () => {
    const s = make(300, 200, (x, y) => (x > 50 && x < 250 && y > 40 && y < 160 ? 255 : x === 50 ? 128 : (x * y) % 7 === 0 ? 3 : 0));
    const p = packSelection(s);
    expect(isPacked(p)).toBe(true);
    const back = unpackSelection(p);
    expect(back).toMatchObject({ width: 300, height: 200, pxPerMm: 11.8 });
    expect(Array.from(back.data)).toEqual(Array.from(s.data));
  });

  it("pack a hard-edged selection to a fraction of its size, once", () => {
    const s = make(2048, 1024, (x, y) => (x > 300 && x < 1700 && y > 200 && y < 900 ? 255 : 0));
    const p = packSelection(s);
    expect(storedBytes(p)).toBeLessThan(storedBytes(s) / 50);
    expect(packSelection(s)).toBe(p);
    expect(peekPacked(s)).toBe(p);
    expect(peekPacked(unpackSelection(p))).toBe(p);
  });

  it("handle empty and full selections", () => {
    for (const v of [0, 255]) {
      const s = make(10, 10, () => v);
      expect(Array.from(unpackSelection(packSelection(s)).data)).toEqual(Array.from(s.data));
    }
  });
});
