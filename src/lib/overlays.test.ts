import { describe, expect, it } from "vitest";
import type { LayerStyle } from "../types";
import { defaultStyle, glowRange, layerStyleFilter } from "./layerStyle";
import type { StyleOf, StyleTarget } from "./layerStyle";
import { gradientImage, gradientPreset } from "./gradients";
import { normalizeLayerStyle } from "./styleStorage";
import { PX_PER_MM } from "./units";

/** The SVG inside the first (or `n`th) feImage of a filter. */
const imageSvg = (filter: string, n = 0): string => {
  const hrefs = [...filter.matchAll(/<feImage[^>]* href="data:image\/svg\+xml,([^"]+)"/g)].map((m) => decodeURIComponent(m[1]));
  return hrefs[n];
};
const decode = (url: string) => decodeURIComponent(url.replace(/^data:image\/svg\+xml,/, ""));
const attrNum = (svg: string, name: string) => Number(new RegExp(` ${name}="([-\\d.]+)"`).exec(svg)![1]);

const el = (style: LayerStyle, extra: Partial<StyleTarget> = {}): StyleTarget => ({ width: 20, height: 10, layerStyle: style, ...extra });
const LABEL = { width: 100, height: 50 };

describe("Color Overlay", () => {
  const co = (p: Partial<StyleOf<"colorOverlay">> = {}) => el({ colorOverlay: { ...defaultStyle("colorOverlay"), ...p } });

  it("floods the shape with the colour at its opacity and blend mode", () => {
    const f = layerStyleFilter("f", co({ color: "#00aa33", opacity: 40 }))!;
    expect(f).toMatch(/<feFlood[^>]*flood-color="#00aa33"[^>]*flood-opacity="0.4"/);
    expect(f).toContain('operator="in"');
    expect(layerStyleFilter("f", co({ blendMode: "multiply" }))).toContain('mode="multiply"');
    expect(layerStyleFilter("f", co({ enabled: false }))).toBeNull();
  });
});

describe("Gradient Overlay", () => {
  const go = (p: Partial<StyleOf<"gradientOverlay">> = {}, extra: Partial<StyleTarget> = {}) =>
    el({ gradientOverlay: { ...defaultStyle("gradientOverlay"), ...p } }, extra);

  it("every setting reaches the filter", () => {
    const plain = layerStyleFilter("f", go())!;
    for (const change of [
      { style: "radial" },
      { style: "angle" },
      { style: "reflected" },
      { style: "diamond" },
      { angle: 30 },
      { scale: 50 },
      { reverse: true },
      { opacity: 30 },
      { blendMode: "overlay" },
      { dither: true },
      { offsetX: 25 },
      { offsetY: -25 },
      { gradient: gradientPreset("sunset") },
    ] as Partial<StyleOf<"gradientOverlay">>[]) {
      const changed = layerStyleFilter("f", go(change))!;
      expect(changed, JSON.stringify(change)).not.toBe(plain);
      expect(changed).not.toMatch(/NaN|Infinity|undefined/);
    }
    expect(layerStyleFilter("f", go({ dither: true }))).toContain("feTurbulence");
  });

  it("uses a true angle: a 45° linear gradient spans a wide box corner to corner", () => {
    const w = 200;
    const h = 100;
    const svg = decode(gradientImage(gradientPreset("bw"), "linear", 45, 100, false, { width: w, height: h, box: { x: 0, y: 0, width: w, height: h } }));
    const c = Math.SQRT1_2;
    const half = (w * c + h * c) / 2;
    expect(attrNum(svg, "x1")).toBeCloseTo(w / 2 - c * half, 2);
    expect(attrNum(svg, "y1")).toBeCloseTo(h / 2 + c * half, 2);
    expect(attrNum(svg, "x2")).toBeCloseTo(w / 2 + c * half, 2);
    expect(attrNum(svg, "y2")).toBeCloseTo(h / 2 - c * half, 2);
    // The far corners sit exactly at the gradient's two ends.
    const along = (x: number, y: number) => ((x - w / 2) * c - (y - h / 2) * c) / half;
    expect(along(0, h)).toBeCloseTo(-1, 6);
    expect(along(w, 0)).toBeCloseTo(1, 6);
  });

  it("90° runs bottom to top; scale shortens it; offset moves its centre", () => {
    const frame = { width: 40, height: 20, box: { x: 0, y: 0, width: 40, height: 20 } };
    const svg = decode(gradientImage(gradientPreset("bw"), "linear", 90, 100, false, frame));
    expect(attrNum(svg, "y1")).toBeCloseTo(20, 4);
    expect(attrNum(svg, "y2")).toBeCloseTo(0, 4);
    const half = decode(gradientImage(gradientPreset("bw"), "linear", 90, 50, false, frame));
    expect(attrNum(half, "y1")).toBeCloseTo(15, 4);
    const moved = decode(gradientImage(gradientPreset("bw"), "linear", 90, 100, false, frame, [0.25, 0.5]));
    expect(attrNum(moved, "x1")).toBeCloseTo(30, 4);
    expect(attrNum(moved, "y1")).toBeCloseTo(30, 4);
  });

  it("reflected mirrors the stops about the centre; radial reaches the corners", () => {
    const frame = { width: 30, height: 40, box: { x: 0, y: 0, width: 30, height: 40 } };
    const refl = decode(gradientImage(gradientPreset("bw"), "reflected", 90, 100, false, frame));
    const offsets = [...refl.matchAll(/<stop offset="([\d.]+)" stop-color="(#\w+)"/g)].map((m) => [Number(m[1]), m[2]]);
    expect(offsets).toEqual([
      [0, "#ffffff"],
      [0.5, "#000000"],
      [0.5, "#000000"],
      [1, "#ffffff"],
    ]);
    const radial = decode(gradientImage(gradientPreset("bw"), "radial", 0, 100, false, frame));
    expect(attrNum(radial, "r")).toBeCloseTo(25, 4); // half of the 30×40 diagonal
  });

  it("draws angle and diamond gradients as crisp bands, sampling the stops", () => {
    const frame = { width: 30, height: 30, box: { x: 0, y: 0, width: 30, height: 30 } };
    for (const style of ["angle", "diamond"] as const) {
      const svg = decode(gradientImage(gradientPreset("spectrum"), style, 30, 100, false, frame));
      expect(svg).toContain('shape-rendering="crispEdges"');
      expect(svg.match(/<path /g)!.length).toBeGreaterThan(50);
      expect(svg).toMatch(/rgb\(255,\d,0\)/);
      expect(svg).not.toMatch(/NaN|Infinity/);
    }
    // Translucent stops keep their opacity, painted once (rings, not stacked squares).
    const fade = decode(gradientImage(gradientPreset("fade"), "diamond", 90, 100, false, frame));
    expect(fade).toContain('fill-rule="evenodd"');
    expect(fade).toContain("fill-opacity");
  });

  it("Align with Layer off spans the label, so layers share one gradient", () => {
    const at = (x: number, align: boolean) => imageSvg(layerStyleFilter("f", go({ alignWithLayer: align }, { x, y: 5 }), undefined, LABEL)!);
    // Aligned: each layer has the same gradient of its own.
    expect(at(0, true)).toBe(at(40, true));
    // Not aligned: fitted to the 100×50 mm label, seen from where each layer sits.
    const left = at(0, false);
    expect(left).not.toBe(at(40, false));
    expect(left).toContain(`translate(${Number((-(10 * PX_PER_MM)).toFixed(4))} ${Number((-(10 * PX_PER_MM)).toFixed(4))})`);
    expect(attrNum(left, "y1")).toBeCloseTo(50 * PX_PER_MM, 2);
    // A rotated layer turns the gradient back, so it lines up with the label.
    expect(imageSvg(layerStyleFilter("f", go({ alignWithLayer: false }, { x: 0, y: 0, rotation: 30 }), undefined, LABEL)!)).toContain("rotate(-30)");
    // Without the label's size, it falls back to the layer.
    expect(imageSvg(layerStyleFilter("f", go({ alignWithLayer: false }, { x: 0, y: 5 }))!)).toBe(at(0, true));
  });
});

describe("Pattern Overlay", () => {
  const po = (p: Partial<StyleOf<"patternOverlay">> = {}, extra: Partial<StyleTarget> = {}) =>
    el({ patternOverlay: { ...defaultStyle("patternOverlay"), ...p } }, extra);
  const tile = (svg: string) => Number(/<pattern[^>]* width="([\d.]+)"/.exec(svg)![1]);

  it("every setting reaches the filter", () => {
    const plain = layerStyleFilter("f", po())!;
    for (const change of [
      { scale: 250 },
      { opacity: 50 },
      { blendMode: "multiply" },
      { offsetX: 1 },
      { offsetY: 2 },
      { pattern: { ...defaultStyle("patternOverlay").pattern, kind: "dots" } },
      { pattern: { ...defaultStyle("patternOverlay").pattern, angle: 45 } },
      { pattern: { ...defaultStyle("patternOverlay").pattern, background: "none" } },
    ] as Partial<StyleOf<"patternOverlay">>[]) {
      const changed = layerStyleFilter("f", po(change))!;
      expect(changed, JSON.stringify(change)).not.toBe(plain);
      expect(changed).not.toMatch(/NaN|Infinity|undefined/);
    }
  });

  it("scales the tile by a percentage of its own size", () => {
    const base = tile(imageSvg(layerStyleFilter("f", po())!));
    expect(base).toBeCloseTo(4 * PX_PER_MM, 3);
    expect(tile(imageSvg(layerStyleFilter("f", po({ scale: 200 }))!))).toBeCloseTo(base * 2, 3);
    expect(tile(imageSvg(layerStyleFilter("f", po({ scale: 25 }))!))).toBeCloseTo(base / 4, 3);
  });

  it("offsets the pattern's origin; Link with Layer off anchors it to the label", () => {
    const moved = imageSvg(layerStyleFilter("f", po({ offsetX: 1, offsetY: 2 }))!);
    expect(moved).toContain(`translate(${Number(PX_PER_MM.toFixed(4))} ${Number((2 * PX_PER_MM).toFixed(4))}) rotate(0)`);
    const at = (x: number, link: boolean) => imageSvg(layerStyleFilter("f", po({ linkWithLayer: link }, { x, y: 0 }), undefined, LABEL)!);
    expect(at(0, true)).toBe(at(13, true));
    expect(at(0, false)).not.toBe(at(13, false));
    expect(at(13, false)).toContain("<g transform=");
  });
});

describe("Inner Glow fill, range and jitter", () => {
  const glow = (p: Partial<StyleOf<"innerGlow">> = {}) => el({ innerGlow: { ...defaultStyle("innerGlow"), ...p } });

  it("defaults leave the glow as before: one colour, range 50, no jitter", () => {
    const f = layerStyleFilter("f", glow())!;
    expect(f).toContain('flood-color="#ffffbe"');
    expect(f).not.toContain("feFuncR");
    expect(f).not.toContain("feTurbulence");
  });

  it("a gradient fill maps the glow's strength through the gradient's colours and opacity", () => {
    const gradient = { stops: [{ offset: 0, color: "#ff0000" }, { offset: 1, color: "#0000ff", opacity: 0 }] };
    const f = layerStyleFilter("f", glow({ fill: "gradient", gradient }))!;
    const r = /<feFuncR type="table" tableValues="([^"]+)"/.exec(f)![1].split(" ").map(Number);
    const b = /<feFuncB type="table" tableValues="([^"]+)"/.exec(f)![1].split(" ").map(Number);
    // Strength 0 (faded) is the right end, strength 1 (strongest) the left.
    expect(r[0]).toBe(0);
    expect(r[255]).toBe(1);
    expect(b[0]).toBe(1);
    expect(b[255]).toBe(0);
    const a = [...f.matchAll(/<feFuncA type="table" tableValues="([^"]+)"/g)].map((m) => m[1].split(" ").map(Number)).at(-1)!;
    expect(a[0]).toBe(0);
    expect(a[255]).toBe(1);
    expect(f).not.toContain('flood-color="#ffffbe"');
    // Jitter scatters it; it changes nothing without a gradient.
    expect(layerStyleFilter("f", glow({ fill: "gradient", gradient, jitter: 40 }))).toContain("feTurbulence");
    expect(layerStyleFilter("f", glow({ jitter: 40 }))).toBe(layerStyleFilter("f", glow()));
  });

  it("range squeezes or stretches the falloff before the contour", () => {
    expect(glowRange(0.3, 50)).toBeCloseTo(0.3, 6);
    expect(glowRange(0.3, 25)).toBeCloseTo(0.6, 6);
    expect(glowRange(0.8, 25)).toBe(1);
    expect(glowRange(0.8, 100)).toBeCloseTo(0.4, 6);
    const plain = layerStyleFilter("f", glow())!;
    expect(layerStyleFilter("f", glow({ range: 20 }))).not.toBe(plain);
    expect(layerStyleFilter("f", glow({ range: 20 }))).toContain("feFuncA");
  });
});

describe("Saving the overlays", () => {
  it("older saves get the new settings' defaults", () => {
    const old = normalizeLayerStyle({
      gradientOverlay: { enabled: true, gradient: gradientPreset("bw"), style: "radial", angle: 10, scale: 80, reverse: true, opacity: 90, blendMode: "screen" },
      patternOverlay: { enabled: true, pattern: { kind: "dots", foreground: "#112233", background: "none", scale: 3, angle: 0 }, opacity: 70, blendMode: "normal" },
      innerGlow: { enabled: true, color: "#ffffbe", opacity: 75, blendMode: "screen", spread: 0, size: 1.5, source: "edge" },
    })!;
    expect(old.gradientOverlay).toMatchObject({ style: "radial", scale: 80, alignWithLayer: true, dither: false, offsetX: 0, offsetY: 0 });
    expect(old.patternOverlay).toMatchObject({ scale: 100, linkWithLayer: true, offsetX: 0, offsetY: 0, pattern: { kind: "dots", background: "none" } });
    expect(old.innerGlow).toMatchObject({ fill: "color", range: 50, jitter: 0 });
  });

  it("keeps every gradient style for the overlay, and clamps the rest", () => {
    const s = normalizeLayerStyle({
      gradientOverlay: { enabled: true, style: "diamond", offsetX: 900, offsetY: -900, alignWithLayer: false, dither: "yes" },
      patternOverlay: { enabled: true, scale: 5000, offsetX: -1e9, linkWithLayer: false },
      innerGlow: { enabled: true, fill: "<script>", range: 0, jitter: 400, gradient: { stops: [{ offset: 0, color: "red" }] } },
      strokes: [{ enabled: true, style: "diamond" }],
    })!;
    expect(s.gradientOverlay).toMatchObject({ style: "diamond", offsetX: 150, offsetY: -150, alignWithLayer: false, dither: false });
    expect(s.patternOverlay).toMatchObject({ scale: 1000, offsetX: -1000, linkWithLayer: false });
    expect(s.innerGlow).toMatchObject({ fill: "color", range: 1, jitter: 100, gradient: defaultStyle("innerGlow").gradient });
    // Strokes still offer only linear, radial and reflected.
    expect(s.strokes![0].style).toBe("linear");
    expect(normalizeLayerStyle({ gradientOverlay: { enabled: true, style: "angle" } })!.gradientOverlay!.style).toBe("angle");
  });
});
