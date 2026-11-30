import { describe, expect, it } from "vitest";
import type { LabelElement, LayerStyle } from "../types";
import {
  defaultStyle,
  dropShadowAngle,
  enabledUnderEffects,
  layerStyleFilter,
  needsStyleFilter,
  underEffectBlendMode,
  underEffectFilter,
} from "./layerStyle";
import type { StyleOf, StyleTarget } from "./layerStyle";
import { normalizeLayerStyle } from "./styleStorage";
import { PX_PER_MM } from "./units";

const px = PX_PER_MM;
const el = (style: LayerStyle, extra: Partial<LabelElement> = {}): StyleTarget => ({ width: 20, height: 10, layerStyle: style, ...extra }) as StyleTarget;
const offsets = (f: string) => Array.from(f.matchAll(/<feOffset in="[^"]+" dx="([-\d.]+)" dy="([-\d.]+)"/g), (m) => [Number(m[1]), Number(m[2])]);
const region = (f: string) => Number(/ x="(-[\d.]+)"/.exec(f)![1]);

describe("Drop Shadow", () => {
  const shadow = (p: Partial<StyleOf<"dropShadow">> = {}, extra: Partial<LabelElement> = {}) => el({ dropShadow: { ...defaultStyle("dropShadow"), ...p } }, extra);
  const filter = (p: Partial<StyleOf<"dropShadow">> = {}, light = { angle: 120, altitude: 30 }, extra: Partial<LabelElement> = {}) =>
    underEffectFilter("f", shadow(p, extra), "dropShadow", light)!;

  it("starts from Photoshop's defaults", () => {
    const d = defaultStyle("dropShadow");
    expect(d).toMatchObject({ blendMode: "multiply", color: "#000000", opacity: 75, angle: 120, useGlobalLight: true, spread: 0, contour: "linear", noise: 0, layerKnocksOut: true });
    expect(d.distance * px).toBeCloseTo(5, 6);
    expect(d.size * px).toBeCloseTo(5, 6);
  });

  it("is drawn beneath the layer, not in the layer's own filter", () => {
    const s = shadow().layerStyle;
    expect(enabledUnderEffects(s)).toEqual(["dropShadow"]);
    expect(needsStyleFilter(s)).toBe(false);
    expect(layerStyleFilter("f", shadow())).toBeNull();
    expect(underEffectFilter("f", shadow({ enabled: false }), "dropShadow")).toBeNull();
    expect(underEffectFilter("f", shadow(), "outerGlow")).toBeNull();
  });

  it("blends with what is beneath in its own mode", () => {
    expect(underEffectBlendMode(shadow().layerStyle, "dropShadow")).toBe("multiply");
    expect(underEffectBlendMode(shadow({ blendMode: "screen" }).layerStyle, "dropShadow")).toBe("screen");
    expect(underEffectBlendMode(shadow({ blendMode: "normal" }).layerStyle, "dropShadow")).toBeUndefined();
  });

  it("every setting reaches the filter", () => {
    const plain = filter();
    for (const change of [
      { color: "#ff0000" },
      { opacity: 20 },
      { useGlobalLight: false, angle: 10 },
      { distance: 3 },
      { spread: 50 },
      { size: 4 },
      { contour: "ring" },
      { contour: "sawtooth", antiAliased: true },
      { noise: 40 },
      { layerKnocksOut: false },
    ] as Partial<StyleOf<"dropShadow">>[]) {
      const changed = filter(change);
      expect(changed, JSON.stringify(change)).not.toBe(plain);
      expect(changed).not.toMatch(/NaN|Infinity|undefined/);
    }
    expect(filter({ noise: 40 })).toContain("feTurbulence");
    expect(filter({ spread: 50, size: 20 / px })).toContain('operator="dilate"');
    // All spread: a hard-edged shadow, with no blur left.
    expect(filter({ spread: 100 })).not.toContain("feGaussianBlur");
  });

  it("falls away from the light: the global one, or its own", () => {
    // Light from the upper left (135°) throws the shadow down and to the right.
    const [[dx, dy]] = offsets(filter({ distance: 10 / px }, { angle: 135, altitude: 30 }));
    expect(dx).toBeCloseTo(7.071, 2);
    expect(dy).toBeCloseTo(7.071, 2);
    const [[ox, oy]] = offsets(filter({ useGlobalLight: false, angle: 0, distance: 4 / px }, { angle: 135, altitude: 30 }));
    expect(ox).toBeCloseTo(-4, 3);
    expect(oy).toBeCloseTo(0, 3);
    expect(dropShadowAngle({ useGlobalLight: true, angle: 5 }, { angle: 33, altitude: 30 })).toBe(33);
    // No distance: the shadow sits right behind the layer, unmoved.
    expect(offsets(filter({ distance: 0 }))).toEqual([]);
  });

  it("keeps its direction on the page when the layer is rotated or flipped", () => {
    const at = (extra: Partial<LabelElement>) => offsets(filter({ useGlobalLight: false, angle: 180, distance: 10 / px }, undefined, extra))[0];
    // Light from the left: the shadow goes right. Turn the layer a quarter turn
    // clockwise and "right on the page" is "up" for the layer.
    expect(at({})[0]).toBeCloseTo(10, 3);
    const [rx, ry] = at({ rotation: 90 });
    expect(rx).toBeCloseTo(0, 3);
    expect(ry).toBeCloseTo(-10, 3);
    expect(at({ flipX: true })[0]).toBeCloseTo(-10, 3);
    // An image mirrors its picture, not its frame.
    expect(at({ type: "image", flipX: true } as Partial<LabelElement>)[0]).toBeCloseTo(10, 3);
  });

  it("the layer knocks the shadow out, unless told not to", () => {
    expect(filter()).toMatch(/operator="out" result="r\d+"\/><\/filter>$/);
    expect(filter({ layerKnocksOut: false })).not.toContain('operator="out"');
  });

  it("makes room for a long, soft shadow", () => {
    expect(region(filter({ distance: 10, size: 10 }))).toBeLessThan(-px * 20);
  });

  it("reads old and unsafe saves", () => {
    const old = normalizeLayerStyle({ dropShadow: { enabled: true, color: "#112233", opacity: 60, blendMode: "multiply", angle: 45, distance: 1, spread: 10, size: 2 } })!;
    // From before these settings: its own angle, plain quality, hidden behind the layer.
    expect(old.dropShadow).toMatchObject({ angle: 45, useGlobalLight: false, contour: "linear", antiAliased: false, noise: 0, layerKnocksOut: true, distance: 1, size: 2 });
    const bad = normalizeLayerStyle({ dropShadow: { enabled: true, color: "red", blendMode: "x", contour: "<svg>", noise: 900, size: 1e9, layerKnocksOut: "no" } })!;
    expect(bad.dropShadow).toMatchObject({ color: "#000000", blendMode: "multiply", contour: "linear", noise: 100, size: 67, layerKnocksOut: true });
  });
});

describe("Outer Glow", () => {
  const glow = (p: Partial<StyleOf<"outerGlow">> = {}) => el({ outerGlow: { ...defaultStyle("outerGlow"), ...p } });
  const filter = (p: Partial<StyleOf<"outerGlow">> = {}) => underEffectFilter("f", glow(p), "outerGlow")!;
  const gradient = { stops: [{ offset: 0, color: "#ff0000" }, { offset: 1, color: "#0000ff", opacity: 0 }] };

  it("starts from Photoshop's defaults", () => {
    const d = defaultStyle("outerGlow");
    expect(d).toMatchObject({ blendMode: "screen", color: "#ffffbe", opacity: 75, noise: 0, technique: "softer", spread: 0, contour: "linear", fill: "color", range: 50, jitter: 0 });
    expect(d.size * px).toBeCloseTo(5, 6);
  });

  it("is drawn beneath the layer, above the drop shadow, in its own mode", () => {
    const s: LayerStyle = { outerGlow: defaultStyle("outerGlow"), dropShadow: defaultStyle("dropShadow") };
    expect(enabledUnderEffects(s)).toEqual(["dropShadow", "outerGlow"]);
    expect(underEffectBlendMode(s, "outerGlow")).toBe("screen");
    expect(needsStyleFilter(s)).toBe(false);
    // A halo: never seen through the layer itself.
    expect(filter()).toMatch(/operator="out" result="r\d+"\/><\/filter>$/);
  });

  it("every setting reaches the filter", () => {
    const plain = filter();
    for (const change of [
      { color: "#00ff00" },
      { opacity: 30 },
      { noise: 50 },
      { technique: "precise" },
      { spread: 40 },
      { size: 3 },
      { contour: "cone" },
      { contour: "ringDouble", antiAliased: true },
      { range: 20 },
      { fill: "gradient", gradient },
    ] as Partial<StyleOf<"outerGlow">>[]) {
      const changed = filter(change);
      expect(changed, JSON.stringify(change)).not.toBe(plain);
      expect(changed).not.toMatch(/NaN|Infinity|undefined/);
    }
    // Jitter scatters a gradient; it has nothing to scatter in a single colour.
    expect(filter({ jitter: 40 })).toBe(plain);
    expect(filter({ fill: "gradient", gradient, jitter: 40 })).not.toBe(filter({ fill: "gradient", gradient }));
  });

  it("Softer blurs; Precise measures outwards from the edge", () => {
    const softer = filter({ size: 12 / px });
    expect(softer).toContain("feGaussianBlur");
    expect(softer).not.toContain("feMorphology");
    const precise = filter({ size: 12 / px, technique: "precise" });
    expect(precise.match(/operator="dilate"/g)!.length).toBeGreaterThanOrEqual(6);
    // Full spread: one solid band the size of the glow.
    const solid = filter({ size: 12 / px, technique: "precise", spread: 100 });
    expect(solid.match(/operator="dilate"/g)!.length).toBeLessThan(6);
  });

  it("a gradient paints the glow from its left end outwards", () => {
    const f = filter({ fill: "gradient", gradient });
    const tables = Array.from(f.matchAll(/<feFuncR type="table" tableValues="([^"]+)"/g), (m) => m[1].split(" ").map(Number));
    const red = tables.at(-1)!;
    // Strongest (255) takes the left stop, red; faintest (0) the right, blue.
    expect(red[255]).toBeCloseTo(1, 2);
    expect(red[0]).toBeCloseTo(0, 2);
  });

  it("makes room for a wide glow, and reads old saves", () => {
    expect(region(filter({ size: 20 }))).toBeLessThan(-px * 20);
    const old = normalizeLayerStyle({ outerGlow: { enabled: true, color: "#ffffbe", opacity: 75, blendMode: "screen", spread: 0, size: 1.5 } })!;
    expect(old.outerGlow).toMatchObject({ technique: "softer", fill: "color", contour: "linear", range: 50, jitter: 0, noise: 0, size: 1.5 });
  });
});

describe("Satin", () => {
  const satin = (p: Partial<StyleOf<"satin">> = {}, extra: Partial<LabelElement> = {}) => el({ satin: { ...defaultStyle("satin"), ...p } }, extra);
  const filter = (p: Partial<StyleOf<"satin">> = {}, extra: Partial<LabelElement> = {}) => layerStyleFilter("f", satin(p, extra))!;

  it("starts from Photoshop's defaults", () => {
    const d = defaultStyle("satin");
    expect(d).toMatchObject({ blendMode: "multiply", color: "#000000", opacity: 50, angle: 19, contour: "gaussian", antiAliased: false, invert: true });
    expect(d.distance * px).toBeCloseTo(11, 6);
    expect(d.size * px).toBeCloseTo(14, 6);
  });

  it("every setting reaches the filter", () => {
    const plain = filter();
    for (const change of [
      { color: "#ff0000" },
      { opacity: 20 },
      { blendMode: "screen" },
      { angle: 80 },
      { distance: 3 },
      { size: 1 },
      { contour: "linear" },
      { contour: "ring", antiAliased: true },
      { invert: false },
    ] as Partial<StyleOf<"satin">>[]) {
      const changed = filter(change);
      expect(changed, JSON.stringify(change)).not.toBe(plain);
      expect(changed).not.toMatch(/NaN|Infinity|undefined/);
    }
    expect(filter({ contour: "ring", antiAliased: true })).not.toBe(filter({ contour: "ring" }));
  });

  it("slides two copies of the shape apart along the angle, and keeps the sheen inside", () => {
    const f = filter({ angle: 0, distance: 6 / px, size: 0, contour: "linear", invert: false });
    const [a, b] = offsets(f);
    expect(a[0]).toBeCloseTo(-6, 3);
    expect(b[0]).toBeCloseTo(6, 3);
    expect(a[1]).toBeCloseTo(0, 3);
    expect(f).toContain('operator="xor"');
    // No size, no blur; and the result is clipped to the layer.
    expect(f).not.toContain("feGaussianBlur");
    expect(f).toContain('in2="SourceGraphic" operator="in"');
    expect(filter()).toContain('mode="multiply"');
  });

  it("keeps its direction on the page when the layer is rotated", () => {
    const [a] = offsets(filter({ angle: 0, distance: 6 / px }, { rotation: 90 }));
    expect(a[0]).toBeCloseTo(0, 3);
    expect(Math.abs(a[1])).toBeCloseTo(6, 3);
  });

  it("reads past the layer's edge, so the sheen is whole there", () => {
    expect(region(filter({ distance: 10, size: 10 }))).toBeLessThan(-px * 20);
  });

  it("reads old saves as they looked", () => {
    const old = normalizeLayerStyle({ satin: { enabled: true, color: "#000000", opacity: 50, blendMode: "multiply", angle: 19, distance: 3, size: 4, invert: true } })!;
    expect(old.satin).toMatchObject({ contour: "linear", antiAliased: false, distance: 3, size: 4, invert: true });
  });
});
