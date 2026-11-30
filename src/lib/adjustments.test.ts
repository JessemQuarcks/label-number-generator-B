import { describe, expect, it } from "vitest";
import type { AdjustmentElement, AdjustmentKind, LabelElement, ShapeElement } from "../types";
import {
  ADJUSTMENT_DEFS,
  adjustmentFilter,
  blackWhiteWeights,
  brightnessContrastFn,
  compileAdjustment,
  createAdjustment,
  curveFn,
  exposureFn,
  fillLayerStyle,
  isAdjustmentLayer,
  isFillLayer,
  levelsFn,
} from "./adjustments";
import { FilterGraph, LUMA } from "./filterGraph";
import { gradientFillCss, sampleGradient } from "./gradients";
import { layerStyleFilter, needsStyleFilter, tidyStyle, defaultStyle, underEffectFilter } from "./layerStyle";
import { normalizeAdjustment, normalizeLayerStyle } from "./styleStorage";
import { normalizeState } from "./storage";
import { createBlankDesign } from "./defaults";

const adj = (kind: AdjustmentKind, patch: Record<string, unknown> = {}, extra: Partial<AdjustmentElement> = {}): AdjustmentElement => ({
  id: "a1",
  name: kind,
  type: "adjustment",
  x: 0,
  y: 0,
  width: 50,
  height: 30,
  rotation: 0,
  visible: true,
  adjustment: { ...createAdjustment(kind), ...patch } as AdjustmentElement["adjustment"],
  ...extra,
});

describe("tone maths", () => {
  it("levels maps input black/white and gamma like Photoshop", () => {
    const f = levelsFn({ inBlack: 50, inWhite: 200, gamma: 1, outBlack: 0, outWhite: 255 });
    expect(f(50 / 255)).toBeCloseTo(0);
    expect(f(200 / 255)).toBeCloseTo(1);
    expect(f(125 / 255)).toBeCloseTo(0.5, 2);
    // Gamma above 1 brightens midtones.
    expect(levelsFn({ inBlack: 0, inWhite: 255, gamma: 2, outBlack: 0, outWhite: 255 })(0.25)).toBeCloseTo(0.5);
    // Output levels compress the range.
    expect(levelsFn({ inBlack: 0, inWhite: 255, gamma: 1, outBlack: 51, outWhite: 204 })(0)).toBeCloseTo(0.2);
  });

  it("curves pass through their points and are identity by default", () => {
    const id = curveFn([[0, 0], [255, 255]]);
    for (const x of [0, 0.3, 0.7, 1]) expect(id(x)).toBeCloseTo(x);
    const s = curveFn([[0, 0], [64, 40], [192, 220], [255, 255]]);
    expect(s(64 / 255)).toBeCloseTo(40 / 255, 3);
    expect(s(192 / 255)).toBeCloseTo(220 / 255, 3);
    // Inverted curve.
    expect(curveFn([[0, 255], [255, 0]])(0.25)).toBeCloseTo(0.75);
  });

  it("exposure doubles linear light per stop", () => {
    expect(exposureFn(0, 0, 1)(0.5)).toBeCloseTo(0.5, 3);
    expect(exposureFn(1, 0, 1)(0.5)).toBeGreaterThan(0.65);
    expect(exposureFn(-1, 0, 1)(0.5)).toBeLessThan(0.4);
  });

  it("modern brightness/contrast keeps black and white anchored", () => {
    const f = brightnessContrastFn(60, 40, false);
    expect(f(0)).toBeCloseTo(0);
    expect(f(1)).toBeCloseTo(1);
    expect(f(0.4)).toBeGreaterThan(0.4);
    // Legacy shifts everything, clipping.
    expect(brightnessContrastFn(50, 0, true)(1)).toBe(1);
    expect(brightnessContrastFn(50, 0, true)(0)).toBeCloseTo(50 / 255);
  });

  it("black & white defaults reproduce ordinary luminance closely", () => {
    const [r, g, b] = blackWhiteWeights([40, 60, 40, 60, 20, 80]);
    expect(r).toBeCloseTo(LUMA[0], 1);
    expect(g).toBeCloseTo(LUMA[1], 1);
    expect(b).toBeCloseTo(LUMA[2], 1);
    // Raising reds raises the red weight.
    expect(blackWhiteWeights([120, 60, 40, 60, 20, 80])[0]).toBeGreaterThan(r);
  });

  it("samples gradients between stops", () => {
    const g = { stops: [{ offset: 0, color: "#000000" }, { offset: 1, color: "#ffffff" }] };
    expect(sampleGradient(g, 0.5)[0]).toBeCloseTo(0.5);
    expect(sampleGradient(g, 0)[3]).toBe(1);
  });
});

describe("compiling adjustments", () => {
  const kinds = ADJUSTMENT_DEFS.map((d) => d.kind).filter((k) => !["solidColor", "gradientFill", "patternFill"].includes(k));

  it.each(kinds)("%s compiles to filter primitives when it changes something", (kind) => {
    const changed: Record<string, Record<string, unknown>> = {
      brightnessContrast: { brightness: 40 },
      vibrance: { vibrance: 50 },
      replaceColor: { hue: 90 },
      hueSaturation: { hue: 30 },
      colorBalance: { midtones: [20, 0, -10] },
      selectiveColor: { ranges: { ...(createAdjustment("selectiveColor") as { ranges: object }).ranges, reds: [-40, 10, 0, 0] } },
    };
    const fg = new FilterGraph();
    const out = compileAdjustment(fg, "SourceGraphic", { ...createAdjustment(kind), ...(changed[kind] ?? {}) } as never);
    expect(out).not.toBe("SourceGraphic");
    expect(fg.count).toBeGreaterThan(0);
    expect(fg.body).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("neutral settings produce no filter", () => {
    expect(adjustmentFilter("f", adj("brightnessContrast"), 50, 30)).toBeNull();
    expect(adjustmentFilter("f", adj("hueSaturation"), 50, 30)).toBeNull();
  });

  it("wraps opacity, blend mode and the mask into the filter", () => {
    const plain = adjustmentFilter("f", adj("invert"), 50, 30)!;
    expect(plain).toContain('id="f"');
    expect(plain).toContain('color-interpolation-filters="sRGB"');
    const faded = adjustmentFilter("f", adj("invert", {}, { opacity: 40 }), 50, 30)!;
    expect(faded).toContain('k2="0.4"');
    const blended = adjustmentFilter("f", adj("invert", {}, { layerStyle: { blendMode: "multiply" } }), 50, 30)!;
    expect(blended).toContain('mode="multiply"');
    const masked = adjustmentFilter(
      "f",
      adj("invert", {}, { mask: { src: "data:image/png;base64,AAAA", pxWidth: 2, pxHeight: 2, enabled: true } }),
      50,
      30
    )!;
    expect(masked).toContain("<feImage");
  });

  it("threshold compiles to a hard 256-step table at the level", () => {
    const f = adjustmentFilter("f", adj("threshold", { level: 100 }), 10, 10)!;
    const values = /type="discrete" tableValues="([^"]+)"/.exec(f)![1].split(" ");
    expect(values).toHaveLength(256);
    expect(values[99]).toBe("0");
    expect(values[100]).toBe("1");
  });

  it("identifies fill and adjustment layers", () => {
    expect(isFillLayer(adj("solidColor"))).toBe(true);
    expect(isAdjustmentLayer(adj("solidColor"))).toBe(false);
    expect(isAdjustmentLayer(adj("curves"))).toBe(true);
  });

  it("fill layers paint with CSS", () => {
    expect(fillLayerStyle(adj("solidColor", { color: "#ff0000" }))).toEqual({ backgroundColor: "#ff0000" });
    expect(String(fillLayerStyle(adj("gradientFill"))?.backgroundImage)).toContain("linear-gradient(0deg");
    expect(String(fillLayerStyle(adj("patternFill"))?.backgroundImage)).toContain("data:image/svg+xml");
    const diamond = gradientFillCss({ stops: [{ offset: 0, color: "#000000" }, { offset: 1, color: "#ffffff" }] }, "diamond", 0, 100, false);
    expect(diamond.backgroundImage).toContain("data:image/svg+xml");
  });
});

describe("layer styles", () => {
  const shape: ShapeElement = {
    id: "s1",
    name: "Box",
    type: "shape",
    x: 0,
    y: 0,
    width: 20,
    height: 10,
    rotation: 0,
    visible: true,
    fill: "#ff0000",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
  };

  it("needs no filter for blend mode alone", () => {
    expect(needsStyleFilter({ blendMode: "multiply" })).toBe(false);
    expect(layerStyleFilter("x", { ...shape, layerStyle: { blendMode: "multiply" } })).toBeNull();
  });

  it("builds every style on the layer into one filter", () => {
    const all = {
      fillOpacity: 50,
      blendIf: { gray: { layer: { black: [20, 60] as [number, number], white: [200, 255] as [number, number] } } },
      dropShadow: defaultStyle("dropShadow"),
      innerShadow: defaultStyle("innerShadow"),
      outerGlow: defaultStyle("outerGlow"),
      innerGlow: defaultStyle("innerGlow"),
      bevel: defaultStyle("bevel"),
      satin: defaultStyle("satin"),
      colorOverlay: defaultStyle("colorOverlay"),
      gradientOverlay: defaultStyle("gradientOverlay"),
      patternOverlay: defaultStyle("patternOverlay"),
      strokes: [defaultStyle("stroke"), { ...defaultStyle("stroke"), fill: "gradient" as const, position: "center" as const }],
    };
    const f = layerStyleFilter("ls", { ...shape, layerStyle: all })!;
    for (const tag of ["feGaussianBlur", "feOffset", "feMorphology", "feComponentTransfer", "feImage", "feFlood"]) {
      expect(f).toContain(tag);
    }
    expect(f).not.toMatch(/NaN|Infinity|undefined/);
    // The region grows to fit what is painted outside the box.
    expect(Number(/ x="(-[\d.]+)"/.exec(f)![1])).toBeLessThan(-4);
    // The drop shadow and outer glow lie beneath the layer, each with a filter of its own.
    for (const key of ["dropShadow", "outerGlow"] as const) {
      const under = underEffectFilter("fx", { ...shape, layerStyle: all }, key)!;
      expect(under).toContain("feFlood");
      expect(under).not.toMatch(/NaN|Infinity|undefined/);
      expect(Number(/ x="(-[\d.]+)"/.exec(under)![1])).toBeLessThan(-4);
    }
  });

  it("disabled styles are ignored", () => {
    expect(needsStyleFilter({ dropShadow: { ...defaultStyle("dropShadow"), enabled: false } })).toBe(false);
  });

  it("dissolve uses noise", () => {
    expect(layerStyleFilter("d", { ...shape, layerStyle: { blendMode: "dissolve" } })).toContain("feTurbulence");
  });

  it("tidies away defaults", () => {
    expect(tidyStyle({ blendMode: "normal", fillOpacity: 100 })).toBeUndefined();
  });
});

describe("storage", () => {
  it("validates adjustments and drops unknown kinds", () => {
    expect(normalizeAdjustment({ kind: "nope" })).toBeNull();
    const a = normalizeAdjustment({ kind: "posterize", levels: 9999 });
    expect(a).toEqual({ kind: "posterize", levels: 255 });
    const c = normalizeAdjustment({ kind: "solidColor", color: 'red" onload="x' });
    expect(c).toEqual({ kind: "solidColor", color: "#3b82f6" });
  });

  it("validates layer styles, rejecting unsafe colours and modes", () => {
    const s = normalizeLayerStyle({
      blendMode: "evil",
      dropShadow: { enabled: true, color: "url(javascript:1)", distance: 1e9 },
      stroke: { enabled: true, position: "sideways" },
    })!;
    expect(s.blendMode).toBeUndefined();
    expect(s.dropShadow!.color).toBe("#000000");
    expect(s.dropShadow!.distance).toBe(67);
    // A save from before several strokes: its one stroke becomes the list.
    expect(s.strokes![0].position).toBe("outside");
  });

  it("round-trips fill/adjustment layers and layer styles through a save", () => {
    const design = createBlankDesign();
    const el = adj("curves", { rgb: [[0, 0], [128, 160], [255, 255]] }, { clip: true, layerStyle: { blendMode: "screen" } });
    const styled: LabelElement = {
      ...design.elements[0],
      layerStyle: { blendMode: "multiply", strokes: [defaultStyle("stroke")] },
    } as LabelElement;
    const state = normalizeState(
      JSON.parse(JSON.stringify({ version: 1, designs: [{ ...design, elements: [styled, el] }], activeId: design.id, print: { startNumber: 1, count: 1, gap: 2 } }))
    );
    const [a, b] = state!.designs[0].elements;
    expect(a.layerStyle?.blendMode).toBe("multiply");
    expect(a.layerStyle?.strokes?.[0]?.enabled).toBe(true);
    expect(b.type).toBe("adjustment");
    expect(b.type === "adjustment" && b.clip).toBe(true);
    expect(b.type === "adjustment" && b.adjustment.kind === "curves" && b.adjustment.rgb[1]).toEqual([128, 160]);
  });
});
