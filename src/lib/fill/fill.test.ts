import { describe, expect, it } from "vitest";
import { blendColor, compositeFill, solidRgba } from "./blend";
import type { Rgba } from "./blend";
import { contentAwareFill } from "./contentAware";
import { affineOf, applyAffine, invertAffine, presetTile, renderPattern, seeded } from "./patterns";
import { DEFAULT_FILL, normalizeFill, solidColorOf } from "./settings";
import { CONTENT_AWARE_MAX_PIXELS, contentAwareToFill, coverageBounds, intersectCoverage, planContentAware } from "./engine";
import type { Grid } from "./engine";

const px = (img: Rgba, x: number, y: number) => Array.from(img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 4));
const transparent = (w: number, h: number): Rgba => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) });
const full = (n: number) => new Uint8ClampedArray(n).fill(255);

describe("compositeFill", () => {
  it("paints a solid colour over transparency at full strength", () => {
    const out = compositeFill(transparent(2, 1), solidRgba(2, 1, "#ff0000"), full(2), { mode: "normal", opacity: 100, preserveTransparency: false });
    expect(px(out, 0, 0)).toEqual([255, 0, 0, 255]);
  });

  it("honours coverage and opacity", () => {
    const cov = new Uint8ClampedArray([255, 0]);
    const out = compositeFill(transparent(2, 1), solidRgba(2, 1, "#00ff00"), cov, { mode: "normal", opacity: 50, preserveTransparency: false });
    expect(px(out, 0, 0)[3]).toBe(128);
    expect(px(out, 1, 0)).toEqual([0, 0, 0, 0]);
  });

  it("keeps transparent pixels transparent with Preserve Transparency", () => {
    const base = solidRgba(2, 1, "#ffffff");
    base.data[7] = 0; // second pixel transparent
    const out = compositeFill(base, solidRgba(2, 1, "#000000"), full(2), { mode: "normal", opacity: 100, preserveTransparency: true });
    expect(px(out, 0, 0)).toEqual([0, 0, 0, 255]);
    expect(px(out, 1, 0)[3]).toBe(0);
  });

  it("Behind only paints where the layer is empty, Clear erases", () => {
    const base = solidRgba(2, 1, "#ffffff");
    base.data[7] = 0;
    const behind = compositeFill(base, solidRgba(2, 1, "#ff0000"), full(2), { mode: "behind", opacity: 100, preserveTransparency: false });
    expect(px(behind, 0, 0)).toEqual([255, 255, 255, 255]);
    expect(px(behind, 1, 0)).toEqual([255, 0, 0, 255]);
    const cleared = compositeFill(base, solidRgba(2, 1, "#ff0000"), full(2), { mode: "clear", opacity: 100, preserveTransparency: false });
    expect(px(cleared, 0, 0)[3]).toBe(0);
  });

  it("blends with the brush blend modes", () => {
    const base = solidRgba(1, 1, "#808080");
    const multiply = compositeFill(base, solidRgba(1, 1, "#808080"), full(1), { mode: "multiply", opacity: 100, preserveTransparency: false });
    expect(px(multiply, 0, 0)[0]).toBe(64);
    const screen = compositeFill(base, solidRgba(1, 1, "#000000"), full(1), { mode: "screen", opacity: 100, preserveTransparency: false });
    expect(px(screen, 0, 0)[0]).toBe(128);
    // Luminosity keeps the backdrop's hue: a grey stays grey.
    const lum = blendColor("luminosity", [0.5, 0.5, 0.5], [1, 0, 0]);
    expect(lum[0]).toBeCloseTo(lum[1]);
  });
});

describe("patterns", () => {
  it("draws preset tiles in their colours", () => {
    const tile = presetTile({ kind: "checker", foreground: "#000000", background: "#ffffff", scale: 4, angle: 0 }, 8);
    expect(px(tile, 1, 1)).toEqual([0, 0, 0, 255]);
    expect(px(tile, 6, 1)).toEqual([255, 255, 255, 255]);
    const dots = presetTile({ kind: "dots", foreground: "#ff0000", background: "none", scale: 4, angle: 0 }, 16);
    expect(px(dots, 0, 0)[3]).toBe(0);
    expect(px(dots, 8, 8)[3]).toBe(255);
  });

  it("inverts affine maps", () => {
    const m = affineOf((p) => ({ x: 2 * p.x + 3, y: 4 * p.y - 1 }));
    const back = applyAffine(invertAffine(m), 7, 7);
    expect(back.x).toBeCloseTo(2);
    expect(back.y).toBeCloseTo(2);
  });

  const stripes = presetTile({ kind: "stripes", foreground: "#000000", background: "#ffffff", scale: 2, angle: 0 }, 20);
  const grid = { a: 0.1, b: 0, c: 0, d: 0.1, e: 0, f: 0 }; // 10 px per mm
  const render = (script: "none" | "brick" | "cross-weave" | "symmetry" | "random" | "spiral") =>
    renderPattern({
      width: 40,
      height: 40,
      toLabel: grid,
      tile: { img: stripes, widthMm: 2, heightMm: 2 },
      settings: { ...DEFAULT_FILL.pattern, script, scale: 100, angle: 0 },
      bounds: { x0: 0, y0: 0, x1: 40, y1: 40 },
    });

  it("tiles from the label origin", () => {
    const out = render("none");
    // Tile = 2 mm = 20 px; left half dark.
    expect(px(out, 5, 5)[0]).toBe(0);
    expect(px(out, 15, 5)[0]).toBe(255);
    expect(px(out, 25, 5)[0]).toBe(0);
  });

  it("shifts alternate rows for Brick fill and mirrors for Symmetry", () => {
    const brick = render("brick");
    expect(px(brick, 5, 25)[0]).toBe(255); // second row, shifted by half a tile
    const sym = render("symmetry");
    expect(px(sym, 25, 5)[0]).toBe(255); // second column mirrored
  });

  it("scatters separate tiles for Random fill and Spiral, repeatably", () => {
    const a = render("random");
    const b = render("random");
    expect(Array.from(a.data)).toEqual(Array.from(b.data));
    expect(a.data.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
    const spiral = render("spiral");
    expect(spiral.data.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
    expect(seeded(1)()).toBe(seeded(1)());
  });
});

describe("content-aware fill", () => {
  /** Vertical stripes 4 px wide, black and white. */
  const striped = (w: number, h: number): Rgba => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const v = Math.floor(x / 4) % 2 ? 255 : 0;
        data.set([v, v, v, 255], (y * w + x) * 4);
      }
    }
    return { width: w, height: h, data };
  };

  it("continues a texture through the hole", () => {
    const w = 48;
    const h = 48;
    const img = striped(w, h);
    const hole = new Uint8Array(w * h);
    for (let y = 18; y < 30; y += 1) for (let x = 18; x < 30; x += 1) hole[y * w + x] = 1;
    // Scribble over the hole so nothing of the original survives.
    for (let i = 0; i < hole.length; i += 1) if (hole[i]) img.data.set([255, 0, 0, 255], i * 4);
    const out = contentAwareFill({ img, hole, options: { colorAdaptation: false, rotation: 0, scale: false, mirror: false, quality: "normal", seed: 3 } });
    let error = 0;
    let n = 0;
    const truth = striped(w, h);
    for (let i = 0; i < hole.length; i += 1) {
      if (!hole[i]) continue;
      error += Math.abs(out.data[i * 4] - truth.data[i * 4]);
      // No red left over.
      expect(out.data[i * 4 + 1]).toBe(out.data[i * 4]);
      n += 1;
    }
    // The stripes are rebuilt, not smeared grey: average error well under half the contrast.
    expect(error / n).toBeLessThan(60);
    // Pixels outside the hole are untouched.
    expect(px(out, 2, 2)).toEqual(px(truth, 2, 2));
  });

  it("fills a flat area flat, with every adaptation switched on", () => {
    const w = 32;
    const img = solidRgba(w, w, "#3366cc");
    const hole = new Uint8Array(w * w);
    for (let y = 10; y < 20; y += 1) for (let x = 10; x < 20; x += 1) hole[y * w + x] = 1;
    const out = contentAwareFill({ img, hole, options: { colorAdaptation: true, rotation: 180, scale: true, mirror: true, quality: "fast", seed: 1 } });
    const c = px(out, 15, 15);
    expect(Math.abs(c[0] - 0x33)).toBeLessThan(6);
    expect(Math.abs(c[2] - 0xcc)).toBeLessThan(6);
  });

  it("plans a work area and lays the result back on the target grid", () => {
    const w = 40;
    const grid: Grid = { width: w, height: w, toPx: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, toLabel: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } };
    const cov = new Uint8ClampedArray(w * w);
    for (let y = 15; y < 25; y += 1) for (let x = 15; x < 25; x += 1) cov[y * w + x] = 255;
    const img = solidRgba(w, w, "#00ff00");
    const plan = planContentAware(img, grid.toPx, { x0: 5, y0: 5, x1: 35, y1: 35 }, grid, cov, DEFAULT_FILL.contentAware);
    expect(plan).not.toBeNull();
    expect(plan!.input.img.width).toBe(30);
    expect(plan!.input.hole.reduce((a, v) => a + v, 0)).toBe(100);
    const result = contentAwareFill(plan!.input);
    const fill = contentAwareToFill(result, plan!, grid, cov);
    expect(px(fill, 20, 20)).toEqual([0, 255, 0, 255]);
    expect(px(fill, 2, 2)[3]).toBe(0);
    expect(CONTENT_AWARE_MAX_PIXELS).toBeGreaterThan(100_000);
  });
});

describe("fill settings", () => {
  it("normalises stored settings and falls back to defaults", () => {
    expect(normalizeFill(null)).toEqual(DEFAULT_FILL);
    const s = normalizeFill({ contents: "pattern", opacity: 500, blendMode: "nope", pattern: { script: "spiral", pattern: { type: "custom", id: "p1" } } });
    expect(s.contents).toBe("pattern");
    expect(s.opacity).toBe(100);
    expect(s.blendMode).toBe("normal");
    expect(s.pattern.script).toBe("spiral");
    expect(s.pattern.pattern).toEqual({ type: "custom", id: "p1" });
  });

  it("resolves the solid colours", () => {
    const colors = { foreground: "#111111", background: "#eeeeee", color: "#123456" };
    expect(solidColorOf("foreground", colors)).toBe("#111111");
    expect(solidColorOf("background", colors)).toBe("#eeeeee");
    expect(solidColorOf("black", colors)).toBe("#000000");
    expect(solidColorOf("gray", colors)).toBe("#808080");
    expect(solidColorOf("pattern", colors)).toBeNull();
  });

  it("intersects and bounds coverage", () => {
    const a = new Uint8ClampedArray([255, 255, 0, 0]);
    const b = new Uint8ClampedArray([255, 0, 255, 0]);
    expect(Array.from(intersectCoverage(a, b))).toEqual([255, 0, 0, 0]);
    expect(coverageBounds(a, 2, 2)).toEqual({ x0: 0, y0: 0, x1: 2, y1: 1 });
  });
});
