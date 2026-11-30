import { describe, expect, it } from "vitest";
import type { BlendIfRange, LabelElement, LayerStyle } from "../types";
import {
  bevelShadeTable,
  CONTOURS,
  contourValue,
  backdropBlendFilter,
  blendIfRange,
  DEFAULT_BLEND_IF_RANGE,
  defaultStyle,
  innerShadowAngle,
  knockoutShapeStyle,
  layerStyleFilter,
  moveBlendIfStop,
  needsBackdrop,
  needsStyleFilter,
  tidyStyle,
  withBlendIfRange,
} from "./layerStyle";
import type { StyleOf } from "./layerStyle";
import { normalizeGlobalLight, normalizeLayerStyle } from "./styleStorage";
import { PX_PER_MM } from "./units";

const full = DEFAULT_BLEND_IF_RANGE;
const range = (black: [number, number], white: [number, number]): BlendIfRange => ({ black, white });

describe("Blend If stops", () => {
  it("drags a whole stop, both halves together", () => {
    expect(moveBlendIfStop(full, "black0", 40, false)).toEqual(range([40, 40], [255, 255]));
    expect(moveBlendIfStop(full, "white1", 200, false)).toEqual(range([0, 0], [200, 200]));
  });

  it("splits a stop when only one half is dragged", () => {
    const split = moveBlendIfStop(range([40, 40], [255, 255]), "black1", 90, true);
    expect(split).toEqual(range([40, 90], [255, 255]));
    expect(moveBlendIfStop(full, "white0", 180, true)).toEqual(range([0, 0], [180, 255]));
  });

  it("keeps the halves in order and the stops from crossing", () => {
    const r = range([40, 90], [180, 220]);
    expect(moveBlendIfStop(r, "black0", 200, true).black).toEqual([90, 90]); // rejoined, not crossed
    expect(moveBlendIfStop(r, "black1", 250, true).black).toEqual([40, 180]);
    expect(moveBlendIfStop(r, "white0", 0, true).white).toEqual([90, 220]);
    expect(moveBlendIfStop(r, "white1", 100, true).white).toEqual([180, 180]);
    // A whole stop stops at the other one.
    expect(moveBlendIfStop(range([0, 0], [100, 100]), "black0", 300, false).black).toEqual([100, 100]);
    expect(moveBlendIfStop(range([50, 50], [100, 100]), "white0", -5, false).white).toEqual([50, 50]);
  });

  it("stores only sliders that are off their defaults", () => {
    const one = withBlendIfRange(undefined, "red", "underlying", range([10, 20], [255, 255]));
    expect(one).toEqual({ red: { underlying: range([10, 20], [255, 255]) } });
    expect(blendIfRange(one, "red", "underlying").black).toEqual([10, 20]);
    expect(blendIfRange(one, "red", "layer")).toEqual(full);
    expect(withBlendIfRange(one, "red", "underlying", full)).toBeUndefined();
  });
});

describe("Advanced blending", () => {
  it("tidies defaults away", () => {
    expect(tidyStyle({ channels: { r: true, g: true, b: true }, knockout: "none", blendIf: { gray: { layer: full } } })).toBeUndefined();
    expect(tidyStyle({ knockout: "deep", channels: { r: true, g: false, b: true } })).toEqual({
      knockout: "deep",
      channels: { r: true, g: false, b: true },
    });
  });

  it("knows when a layer needs the pixels beneath it", () => {
    expect(needsBackdrop(undefined)).toBe(false);
    expect(needsBackdrop({ blendMode: "multiply", fillOpacity: 40 })).toBe(false);
    expect(needsBackdrop({ blendIf: { gray: { layer: range([50, 50], [255, 255]) } } })).toBe(false);
    expect(needsBackdrop({ blendIf: { green: { underlying: range([50, 50], [255, 255]) } } })).toBe(true);
    expect(needsBackdrop({ channels: { r: false, g: true, b: true } })).toBe(true);
    expect(needsBackdrop({ knockout: "shallow" })).toBe(true);
  });

  it("this layer's Blend If reads the chosen channel in the style filter", () => {
    const el: Pick<LabelElement, "width" | "height" | "layerStyle"> = {
      width: 20,
      height: 10,
      layerStyle: { blendIf: { red: { layer: range([100, 100], [255, 255]) } } },
    };
    expect(needsStyleFilter(el.layerStyle)).toBe(true);
    const f = layerStyleFilter("f", el)!;
    // Alpha row reads red only; the table hides everything below 100.
    expect(f).toContain('values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0"');
    const table = /tableValues="([^"]+)"/.exec(f)![1].split(" ");
    expect(table).toHaveLength(256);
    expect(table[99]).toBe("1");
    expect(table[100]).toBe("0");
  });

  it("a split stop fades across its gap", () => {
    const f = layerStyleFilter("f", { width: 20, height: 10, layerStyle: { blendIf: { gray: { layer: range([100, 200], [255, 255]) } } } })!;
    const table = /tableValues="([^"]+)"/.exec(f)![1].split(" ").map(Number);
    expect(table[100]).toBe(1);
    expect(table[150]).toBeCloseTo(0.5, 2);
    expect(table[200]).toBe(0);
  });

  it("composites against the backdrop panel", () => {
    const style: LayerStyle = {
      blendMode: "multiply",
      channels: { r: true, g: false, b: false },
      blendIf: { gray: { underlying: range([0, 0], [128, 128]) } },
    };
    const f = backdropBlendFilter("bb", style, { width: 100, height: 50, stride: 116 });
    expect(f).toContain('dx="-116"');
    expect(f).toContain('mode="multiply"');
    // Two panels wide; nothing but panel 0 leaves the filter.
    expect(f).toContain('width="216"');
    expect(f).toMatch(/<feOffset in="r\d+" dx="0" dy="0" x="0" y="0" width="100" height="50" result="r\d+"\/><\/filter>$/);
    // Red comes from the blend, green and blue from the backdrop.
    expect(f).toContain('values="1 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0"');
    expect(f).toContain('values="0 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0"');
    expect(f).not.toMatch(/NaN|undefined/);
  });

  it("a knockout brings in the shape and base panels", () => {
    const f = backdropBlendFilter("ko", { knockout: "deep", fillOpacity: 0 }, { width: 100, height: 50, stride: 116, shape: 2, base: 3 });
    expect(f).toContain('dx="-232"');
    expect(f).toContain('dx="-348"');
    expect(f).toContain('operator="out"');
    expect(f).toContain('width="448"');
    // Every panel is merged (invisibly) under the result — see the filter's notes.
    expect((/<feMerge[^>]*>(.*?)<\/feMerge>/.exec(f)![1].match(/feMergeNode/g) ?? []).length).toBe(4);
  });

  it("the knockout shape ignores fill opacity and effects", () => {
    const shape = knockoutShapeStyle({
      knockout: "deep",
      fillOpacity: 0,
      strokes: [defaultStyle("stroke")],
      blendIf: { gray: { layer: range([10, 10], [255, 255]), underlying: range([20, 20], [255, 255]) } },
    });
    expect(shape).toEqual({ blendIf: { gray: { layer: range([10, 10], [255, 255]) } } });
    expect(knockoutShapeStyle({ knockout: "deep", fillOpacity: 0 })).toBeUndefined();
  });
});

describe("Saved blending options", () => {
  it("reads saves from before channels and the underlying layer", () => {
    const s = normalizeLayerStyle({ blendIf: { black: [20, 60], white: [200, 255] } })!;
    expect(s.blendIf).toEqual({ gray: { layer: range([20, 60], [200, 255]) } });
  });

  it("coerces channels, knockout and out-of-order stops", () => {
    const s = normalizeLayerStyle({
      channels: { r: false, g: "yes", b: true },
      knockout: "sideways",
      blendIf: { blue: { underlying: { black: [200, 100], white: [50, 999] } }, bogus: { layer: { black: [1, 1], white: [2, 2] } } },
    })!;
    expect(s.channels).toEqual({ r: false, g: true, b: true });
    expect(s.knockout).toBeUndefined();
    expect(s.blendIf).toEqual({ blue: { underlying: range([200, 200], [200, 255]) } });
    expect(normalizeLayerStyle({ knockout: "shallow" })).toEqual({ knockout: "shallow" });
  });
});

describe("Bevel & Emboss", () => {
  const base = defaultStyle("bevel");
  const el = (bevel: Partial<typeof base>): Pick<LabelElement, "width" | "height" | "layerStyle"> => ({
    width: 20,
    height: 10,
    layerStyle: { bevel: { ...base, ...bevel } },
  });
  const tables = (f: string) => Array.from(f.matchAll(/tableValues="([^"]+)"/g), (m) => m[1].split(" ").map(Number)).filter((t) => t.length === 256);
  const offsets = (f: string) => Array.from(f.matchAll(/<feOffset in="r\d+" dx="([-\d.]+)" dy="([-\d.]+)"/g), (m) => [Number(m[1]), Number(m[2])]);

  it("has twelve contours, each staying within 0–1", () => {
    expect(CONTOURS).toHaveLength(12);
    expect(new Set(CONTOURS.map((c) => c.kind)).size).toBe(12);
    for (const c of CONTOURS) {
      for (let i = 0; i <= 100; i++) {
        const v = contourValue(c.kind, i / 100);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
    expect(contourValue("linear", 0.3)).toBeCloseTo(0.3);
    expect(contourValue("cone", 0.5)).toBe(1);
    expect(contourValue("coneInverted", 0.5)).toBe(0);
  });

  it("lights slopes facing the light and shades those facing away; flat stays bare", () => {
    const hi = bevelShadeTable(base, 30, true);
    const sh = bevelShadeTable(base, 30, false);
    expect(hi).toHaveLength(256);
    expect([hi[127], hi[128], sh[127], sh[128]]).toEqual([0, 0, 0, 0]);
    expect(hi[255]).toBeGreaterThan(0.6);
    expect(hi[0]).toBe(0);
    expect(sh[0]).toBeCloseTo(0.75);
    expect(sh[255]).toBe(0);
  });

  it("opacity, range, contour and altitude all shape the shading", () => {
    const hi = (b: Partial<typeof base>, altitude = 30) => bevelShadeTable({ ...base, ...b }, altitude, true);
    expect(hi({ highlightOpacity: 20 })[255]).toBeCloseTo(hi({})[255] * (20 / 75), 5);
    // A narrow range reaches full strength on a gentler slope.
    expect(hi({ range: 30 })[160]).toBeGreaterThan(hi({})[160]);
    // Cone turns flat areas fully bright.
    expect(hi({ glossContour: "cone" })[127]).toBeCloseTo(0.75);
    // Light from straight above casts no highlight at all, only shade.
    expect(Math.max(...hi({}, 90))).toBe(0);
    expect(bevelShadeTable(base, 90, false)[255]).toBeGreaterThan(0);
  });

  it("samples the surface towards the light, from its own angle or the global one", () => {
    const own = layerStyleFilter("f", el({ useGlobalLight: false, angle: 0, size: 8 / PX_PER_MM }), { angle: 90, altitude: 30 })!;
    // Light from the right: the two samples sit left and right, not above and below.
    const [a, b] = offsets(own);
    expect(a[0]).toBeCloseTo(2, 3);
    expect(a[1]).toBeCloseTo(0, 3);
    expect(b[0]).toBeCloseTo(-2, 3);
    const global = layerStyleFilter("f", el({ useGlobalLight: true, angle: 0, size: 8 / PX_PER_MM }), { angle: 90, altitude: 30 })!;
    const [g] = offsets(global);
    expect(g[0]).toBeCloseTo(0, 3);
    expect(g[1]).toBeCloseTo(-2, 3);
    // Altitude follows the same switch.
    expect(tables(layerStyleFilter("f", el({ useGlobalLight: true }), { angle: 120, altitude: 80 })!)).not.toEqual(tables(layerStyleFilter("f", el({ useGlobalLight: true }))!));
  });

  it("every setting reaches the filter", () => {
    const f = (b: Partial<typeof base>) => layerStyleFilter("f", el(b))!;
    const plain = f({});
    for (const change of [
      { style: "outer" },
      { style: "emboss" },
      { style: "pillow" },
      { depth: 300 },
      { direction: "down" },
      { size: 12 / PX_PER_MM },
      { soften: 3 / PX_PER_MM },
      { glossContour: "ring" },
      { antiAliased: true },
      { range: 50 },
      { highlightColor: "#ff0000" },
      { highlightOpacity: 10 },
      { highlightMode: "overlay" },
      { shadowColor: "#0000ff" },
      { shadowOpacity: 10 },
      { shadowMode: "normal" },
    ] as Partial<typeof base>[]) {
      const changed = f(change);
      expect(changed, JSON.stringify(change)).not.toBe(plain);
      expect(changed).not.toMatch(/NaN|Infinity|undefined/);
    }
    // Down is the same bevel lit the other way round.
    const gain = (s: string) => Number(/operator="arithmetic" k1="0" k2="([-\d.]+)"/.exec(s)![1]);
    expect(gain(f({ direction: "down" }))).toBeCloseTo(-gain(plain), 6);
    // Outer bevels paint outside the box, so the filter region grows.
    expect(Number(/ x="(-[\d.]+)"/.exec(f({ style: "outer", size: 20 / PX_PER_MM }))![1])).toBeLessThan(-30);
  });

  it("reads old and unsafe saves", () => {
    // From before global light and contours: keeps its own angle, linear contour.
    const old = normalizeLayerStyle({ bevel: { enabled: true, style: "emboss", depth: 100, size: 1.5, angle: 45, altitude: 30 } })!.bevel!;
    expect(old).toMatchObject({ useGlobalLight: false, angle: 45, glossContour: "linear", antiAliased: false, range: 100 });
    const bad = normalizeLayerStyle({ bevel: { enabled: true, glossContour: "</filter>", range: 0, size: 1e9, useGlobalLight: "yes" } })!.bevel!;
    expect(bad).toMatchObject({ glossContour: "linear", range: 1, useGlobalLight: false });
    expect(bad.size).toBe(67);
    expect(normalizeGlobalLight({ angle: 999, altitude: -5 })).toEqual({ angle: 360, altitude: 0 });
    expect(normalizeGlobalLight({ angle: 120, altitude: 30 })).toBeUndefined();
    expect(normalizeGlobalLight("x")).toBeUndefined();
  });
});

describe("Inner Shadow and Inner Glow", () => {
  const el = (style: LayerStyle): Pick<LabelElement, "width" | "height" | "layerStyle"> => ({ width: 20, height: 10, layerStyle: style });
  const shadow = (p: Partial<StyleOf<"innerShadow">> = {}) => el({ innerShadow: { ...defaultStyle("innerShadow"), ...p } });
  const glow = (p: Partial<StyleOf<"innerGlow">> = {}) => el({ innerGlow: { ...defaultStyle("innerGlow"), ...p } });
  const offset = (f: string) => {
    const m = /<feOffset in="r\d+" dx="([-\d.]+)" dy="([-\d.]+)"/.exec(f)!;
    return [Number(m[1]), Number(m[2])];
  };

  it("every inner shadow setting reaches the filter", () => {
    const plain = layerStyleFilter("f", shadow())!;
    for (const change of [
      { color: "#ff0000" },
      { opacity: 20 },
      { blendMode: "screen" },
      { useGlobalLight: false, angle: 10 },
      { distance: 3 },
      { spread: 50 },
      { size: 4 },
      { contour: "ring" },
      { contour: "sawtooth", antiAliased: true },
      { noise: 40 },
    ] as Partial<StyleOf<"innerShadow">>[]) {
      const changed = layerStyleFilter("f", shadow(change))!;
      expect(changed, JSON.stringify(change)).not.toBe(plain);
      expect(changed).not.toMatch(/NaN|Infinity|undefined/);
    }
    // Anti-aliasing smooths a contour's steps; a stepped contour without it stays hard.
    expect(layerStyleFilter("f", shadow({ contour: "sawtooth", antiAliased: true }))).not.toBe(layerStyleFilter("f", shadow({ contour: "sawtooth" })));
    expect(layerStyleFilter("f", shadow({ noise: 40 }))).toContain("feTurbulence");
  });

  it("casts the shadow from the global light, or its own angle", () => {
    const px = PX_PER_MM;
    // Light from the right pushes the shadow in from the right edge: the outside moves left.
    const [dx, dy] = offset(layerStyleFilter("f", shadow({ useGlobalLight: true, distance: 2 / px }), { angle: 0, altitude: 30 })!);
    expect(dx).toBeCloseTo(-2, 3);
    expect(dy).toBeCloseTo(0, 3);
    const [ox, oy] = offset(layerStyleFilter("f", shadow({ useGlobalLight: false, angle: 90, distance: 2 / px }), { angle: 0, altitude: 30 })!);
    expect(ox).toBeCloseTo(0, 3);
    expect(oy).toBeCloseTo(2, 3);
    expect(innerShadowAngle({ ...defaultStyle("innerShadow"), useGlobalLight: true }, { angle: 33, altitude: 30 })).toBe(33);
  });

  it("grows the filter region so a large shadow is not cut off at the edge", () => {
    const region = (f: string) => Number(/ x="(-[\d.]+)"/.exec(f)![1]);
    expect(region(layerStyleFilter("f", shadow({ distance: 10, size: 10 }))!)).toBeLessThan(-PX_PER_MM * 20);
  });

  it("every inner glow setting reaches the filter; Precise follows the edge by erosion", () => {
    const plain = layerStyleFilter("f", glow())!;
    for (const change of [
      { color: "#00ff00" },
      { opacity: 30 },
      { blendMode: "multiply" },
      { noise: 50 },
      { technique: "precise" },
      { source: "center" },
      { spread: 40 },
      { size: 3 },
      { contour: "cone" },
      { contour: "ringDouble", antiAliased: true },
    ] as Partial<StyleOf<"innerGlow">>[]) {
      const changed = layerStyleFilter("f", glow(change))!;
      expect(changed, JSON.stringify(change)).not.toBe(plain);
      expect(changed).not.toMatch(/NaN|Infinity|undefined/);
    }
    const precise = layerStyleFilter("f", glow({ technique: "precise" }))!;
    expect(precise.match(/operator="erode"/g)!.length).toBeGreaterThanOrEqual(6);
    expect(layerStyleFilter("f", glow({ technique: "precise", source: "center" }))).not.toBe(precise);
    expect(layerStyleFilter("f", glow({ technique: "precise", spread: 60 }))).not.toBe(precise);
  });

  it("reads old and unsafe saves", () => {
    // From before these settings: the shadow keeps its own angle; quality starts plain.
    const old = normalizeLayerStyle({
      innerShadow: { enabled: true, color: "#000000", opacity: 75, blendMode: "multiply", angle: 45, distance: 1, spread: 0, size: 1 },
      innerGlow: { enabled: true, color: "#ffffbe", opacity: 75, blendMode: "screen", spread: 0, size: 1.5, source: "center" },
    })!;
    expect(old.innerShadow).toMatchObject({ useGlobalLight: false, angle: 45, contour: "linear", antiAliased: false, noise: 0 });
    expect(old.innerGlow).toMatchObject({ technique: "softer", source: "center", contour: "linear", noise: 0, size: 1.5 });
    const bad = normalizeLayerStyle({
      innerShadow: { enabled: true, contour: "</filter>", noise: 900, distance: 1e9 },
      innerGlow: { enabled: true, technique: "x", noise: -4, size: 1e9 },
    })!;
    expect(bad.innerShadow).toMatchObject({ contour: "linear", noise: 100, distance: 67 });
    expect(bad.innerGlow).toMatchObject({ technique: "softer", noise: 0, size: 67 });
  });
});
