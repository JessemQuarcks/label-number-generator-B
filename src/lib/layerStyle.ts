/**
 * Blending options and layer styles — Photoshop's Layer Style dialog.
 *
 * The blend mode becomes CSS `mix-blend-mode` (so it really composites with
 * the layers beneath). Everything else — fill opacity, Blend If, Dissolve
 * and the ten styles — compiles into one SVG filter per layer, applied after
 * the layer's own effect stack.
 */
import type {
  BevelStyle,
  BlendIf,
  BlendMode,
  ColorOverlayStyle,
  GlowStyle,
  GradientOverlayStyle,
  InnerGlowStyle,
  LabelElement,
  LayerStyle,
  PatternOverlayStyle,
  SatinStyle,
  ShadowStyle,
  StrokeStyle,
} from "../types";
import { clamp, FilterGraph, filterMarkup, hexToRgb, num } from "./filterGraph";
import { DEFAULT_PATTERN, gradientPreset, gradientSvg, patternSvg } from "./gradients";
import { PX_PER_MM } from "./units";

/* -------------------------------------------------------------------------
 * Blend modes
 * ---------------------------------------------------------------------- */

/** Photoshop's menu, grouped by the separators it uses. */
export const BLEND_MODE_GROUPS: { mode: BlendMode; label: string }[][] = [
  [
    { mode: "normal", label: "Normal" },
    { mode: "dissolve", label: "Dissolve" },
  ],
  [
    { mode: "darken", label: "Darken" },
    { mode: "multiply", label: "Multiply" },
    { mode: "color-burn", label: "Color Burn" },
  ],
  [
    { mode: "lighten", label: "Lighten" },
    { mode: "screen", label: "Screen" },
    { mode: "color-dodge", label: "Color Dodge" },
    { mode: "plus-lighter", label: "Linear Dodge (Add)" },
  ],
  [
    { mode: "overlay", label: "Overlay" },
    { mode: "soft-light", label: "Soft Light" },
    { mode: "hard-light", label: "Hard Light" },
  ],
  [
    { mode: "difference", label: "Difference" },
    { mode: "exclusion", label: "Exclusion" },
  ],
  [
    { mode: "hue", label: "Hue" },
    { mode: "saturation", label: "Saturation" },
    { mode: "color", label: "Color" },
    { mode: "luminosity", label: "Luminosity" },
  ],
];

export const BLEND_MODES: BlendMode[] = BLEND_MODE_GROUPS.flat().map((m) => m.mode);

export const blendModeLabel = (mode: BlendMode): string =>
  BLEND_MODE_GROUPS.flat().find((m) => m.mode === mode)?.label ?? "Normal";

/** Modes an SVG feBlend can do, for effects blending onto their layer. */
const FE_BLEND = new Set<BlendMode>([
  "normal",
  "darken",
  "multiply",
  "color-burn",
  "lighten",
  "screen",
  "color-dodge",
  "overlay",
  "soft-light",
  "hard-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
]);

/** Modes offered for effects inside a style (they blend onto the layer). */
export const EFFECT_BLEND_MODES = BLEND_MODE_GROUPS.flat().filter((m) => FE_BLEND.has(m.mode));

/** The CSS mix-blend-mode for a layer, or undefined for normal. */
export const cssBlendMode = (mode: BlendMode | undefined): string | undefined =>
  !mode || mode === "normal" || mode === "dissolve" ? undefined : mode;

/* -------------------------------------------------------------------------
 * Defaults — Photoshop's own
 * ---------------------------------------------------------------------- */

export type StyleKey =
  | "dropShadow"
  | "innerShadow"
  | "outerGlow"
  | "innerGlow"
  | "bevel"
  | "satin"
  | "colorOverlay"
  | "gradientOverlay"
  | "patternOverlay"
  | "stroke";

/** In the Layer Style dialog's order. */
export const STYLE_DEFS: { key: StyleKey; label: string }[] = [
  { key: "bevel", label: "Bevel & Emboss" },
  { key: "stroke", label: "Stroke" },
  { key: "innerShadow", label: "Inner Shadow" },
  { key: "innerGlow", label: "Inner Glow" },
  { key: "satin", label: "Satin" },
  { key: "colorOverlay", label: "Color Overlay" },
  { key: "gradientOverlay", label: "Gradient Overlay" },
  { key: "patternOverlay", label: "Pattern Overlay" },
  { key: "outerGlow", label: "Outer Glow" },
  { key: "dropShadow", label: "Drop Shadow" },
];

export const styleLabel = (key: StyleKey): string => STYLE_DEFS.find((d) => d.key === key)?.label ?? key;

type StyleOf<K extends StyleKey> = NonNullable<LayerStyle[K]>;

export const defaultStyle = <K extends StyleKey>(key: K): StyleOf<K> => {
  const defaults: { [P in StyleKey]: StyleOf<P> } = {
    dropShadow: { enabled: true, color: "#000000", opacity: 75, blendMode: "multiply", angle: 120, distance: 1, spread: 0, size: 1 },
    innerShadow: { enabled: true, color: "#000000", opacity: 75, blendMode: "multiply", angle: 120, distance: 1, spread: 0, size: 1 },
    outerGlow: { enabled: true, color: "#ffffbe", opacity: 75, blendMode: "screen", spread: 0, size: 1.5 },
    innerGlow: { enabled: true, color: "#ffffbe", opacity: 75, blendMode: "screen", spread: 0, size: 1.5, source: "edge" },
    bevel: {
      enabled: true,
      style: "inner",
      depth: 100,
      direction: "up",
      size: 1.5,
      soften: 0,
      angle: 120,
      altitude: 30,
      highlightColor: "#ffffff",
      highlightOpacity: 75,
      highlightMode: "screen",
      shadowColor: "#000000",
      shadowOpacity: 75,
      shadowMode: "multiply",
    },
    satin: { enabled: true, color: "#000000", opacity: 50, blendMode: "multiply", angle: 19, distance: 3, size: 4, invert: true },
    colorOverlay: { enabled: true, color: "#ff0000", opacity: 100, blendMode: "normal" },
    gradientOverlay: {
      enabled: true,
      gradient: gradientPreset("bw"),
      style: "linear",
      angle: 90,
      scale: 100,
      reverse: false,
      opacity: 100,
      blendMode: "normal",
    },
    patternOverlay: { enabled: true, pattern: { ...DEFAULT_PATTERN }, opacity: 100, blendMode: "normal" },
    stroke: { enabled: true, size: 0.8, position: "outside", color: "#000000", opacity: 100, blendMode: "normal" },
  };
  return defaults[key] as StyleOf<K>;
};

export const DEFAULT_BLEND_IF: BlendIf = { black: [0, 0], white: [255, 255] };

const blendIfActive = (b: BlendIf | undefined): b is BlendIf =>
  !!b && (b.black[0] > 0 || b.black[1] > 0 || b.white[0] < 255 || b.white[1] < 255);

/** The styles that are switched on. */
export const enabledStyles = (s: LayerStyle | undefined): StyleKey[] =>
  s ? STYLE_DEFS.map((d) => d.key).filter((k) => s[k]?.enabled) : [];

/** Anything for the filter to do (blend mode alone needs no filter). */
export const needsStyleFilter = (s: LayerStyle | undefined): boolean =>
  !!s &&
  ((s.fillOpacity !== undefined && s.fillOpacity < 100) ||
    blendIfActive(s.blendIf) ||
    s.blendMode === "dissolve" ||
    enabledStyles(s).length > 0);

/** Drop empty parts so an untouched style is stored as nothing. */
export const tidyStyle = (s: LayerStyle): LayerStyle | undefined => {
  const out: LayerStyle = { ...s };
  if (out.blendMode === "normal") delete out.blendMode;
  if (out.fillOpacity === 100) delete out.fillOpacity;
  if (out.blendIf && !blendIfActive(out.blendIf)) delete out.blendIf;
  return Object.keys(out).length ? out : undefined;
};

/* -------------------------------------------------------------------------
 * Compiling
 * ---------------------------------------------------------------------- */

const px = (mm: number) => mm * PX_PER_MM;

/** Photoshop angles: 0° = light from the right, counter-clockwise. */
const lightOffset = (angle: number, distance: number): [number, number] => {
  const rad = (angle * Math.PI) / 180;
  return [-Math.cos(rad) * px(distance), Math.sin(rad) * px(distance)];
};

const blendOnto = (fg: FilterGraph, top: string, bottom: string, mode: BlendMode): string =>
  mode === "normal" || !FE_BLEND.has(mode) ? fg.composite(top, bottom, "over") : fg.blend(top, bottom, mode);

/** A soft, spread or choked copy of an alpha. */
const softAlpha = (fg: FilterGraph, alpha: string, sizeMm: number, spread: number): string => {
  const size = px(sizeMm);
  const s = clamp(spread / 100);
  let a = alpha;
  if (s > 0) a = fg.morph(a, "dilate", size * s);
  const std = (size * (1 - s)) / 2;
  return std > 0.01 ? fg.blur(a, std) : a;
};

const colored = (fg: FilterGraph, alpha: string, color: string, opacity: number): string =>
  fg.composite(fg.flood(color, opacity / 100), alpha, "in");

const invertAlpha = (fg: FilterGraph, input: string): string => fg.transfer(input, { a: { type: "table", values: "1 0" } });

const shadowOut = (fg: FilterGraph, shape: string, s: ShadowStyle): string => {
  const [dx, dy] = lightOffset(s.angle, s.distance);
  const soft = softAlpha(fg, shape, s.size, s.spread);
  return colored(fg, dx || dy ? fg.offset(soft, dx, dy) : soft, s.color, s.opacity);
};

const glowOut = (fg: FilterGraph, shape: string, g: GlowStyle): string =>
  colored(fg, softAlpha(fg, shape, g.size, g.spread), g.color, g.opacity);

const shadowIn = (fg: FilterGraph, shape: string, s: ShadowStyle): string => {
  const [dx, dy] = lightOffset(s.angle, s.distance);
  const soft = softAlpha(fg, invertAlpha(fg, shape), s.size, s.spread);
  const shifted = dx || dy ? fg.offset(soft, dx, dy) : soft;
  return fg.composite(colored(fg, shifted, s.color, s.opacity), shape, "in");
};

const glowIn = (fg: FilterGraph, shape: string, g: InnerGlowStyle): string => {
  const source =
    g.source === "center"
      ? softAlpha(fg, fg.morph(shape, "erode", px(g.size) / 2), g.size, g.spread)
      : softAlpha(fg, invertAlpha(fg, shape), g.size, g.spread);
  return fg.composite(colored(fg, source, g.color, g.opacity), shape, "in");
};

const satin = (fg: FilterGraph, shape: string, s: SatinStyle): string => {
  const [dx, dy] = lightOffset(s.angle, s.distance);
  const a = fg.offset(shape, dx, dy);
  const b = fg.offset(shape, -dx, -dy);
  let x = fg.blur(fg.composite(a, b, "xor"), px(s.size) / 2);
  if (s.invert) x = invertAlpha(fg, x);
  return fg.composite(colored(fg, x, s.color, s.opacity), shape, "in");
};

const colorOverlay = (fg: FilterGraph, shape: string, c: ColorOverlayStyle): string =>
  colored(fg, shape, c.color, c.opacity);

const imageOverlay = (fg: FilterGraph, shape: string, href: string, w: number, h: number, opacity: number): string => {
  const img = fg.image(href, 0, 0, w, h);
  const faded = opacity < 100 ? fg.transfer(img, { a: { type: "linear", slope: opacity / 100, intercept: 0 } }) : img;
  return fg.composite(faded, shape, "in");
};

const gradientOverlay = (fg: FilterGraph, shape: string, g: GradientOverlayStyle, w: number, h: number): string =>
  imageOverlay(fg, shape, gradientSvg(g.gradient, g.style, g.angle, g.scale, g.reverse, w, h), w, h, g.opacity);

const patternOverlay = (fg: FilterGraph, shape: string, p: PatternOverlayStyle, w: number, h: number): string =>
  imageOverlay(fg, shape, patternSvg(p.pattern, w, h, px(p.pattern.scale)), w, h, p.opacity);

const strokeRing = (fg: FilterGraph, shape: string, s: StrokeStyle): string => {
  const size = px(s.size);
  if (s.position === "inside") return fg.composite(shape, fg.morph(shape, "erode", size), "out");
  if (s.position === "center") return fg.composite(fg.morph(shape, "dilate", size / 2), fg.morph(shape, "erode", size / 2), "out");
  return fg.composite(fg.morph(shape, "dilate", size), shape, "out");
};

/** Highlight and shadow layers of a bevel, already clipped to its region. */
const bevel = (fg: FilterGraph, shape: string, b: BevelStyle, onto: string): string => {
  const size = Math.max(px(b.size), 0.5);
  const bump = fg.blur(shape, size / 2 + px(b.soften) / 2);
  const surfaceScale = (b.depth / 100) * 4;
  const altitude = Math.min(Math.max(b.altitude, 0), 89);
  const flat = Math.sin((altitude * Math.PI) / 180);
  const light = (azimuth: number, scale: number) =>
    fg.raw(
      "feDiffuseLighting",
      { in: bump, surfaceScale: scale, diffuseConstant: 1, "lighting-color": "#ffffff" },
      `<feDistantLight azimuth="${num(azimuth)}" elevation="${num(altitude)}"/>`
    );
  // SVG azimuth runs clockwise in y-down space; Photoshop's angle runs
  // counter-clockwise, so negate it. "Down" flips the light.
  const azimuth = -b.angle + (b.direction === "down" ? 180 : 0);
  const paint = (lit: string, region: string): string => {
    const [hr, hg, hb] = hexToRgb(b.highlightColor);
    const [sr, sg, sb] = hexToRgb(b.shadowColor);
    const kh = ((b.highlightOpacity / 100) * 0.9) / Math.max(1 - flat, 0.05);
    const ks = ((b.shadowOpacity / 100) * 0.9) / Math.max(flat, 0.05);
    const hi = fg.matrix(lit, [0, 0, 0, 0, hr, 0, 0, 0, 0, hg, 0, 0, 0, 0, hb, kh, 0, 0, 0, -kh * flat]);
    const sh = fg.matrix(lit, [0, 0, 0, 0, sr, 0, 0, 0, 0, sg, 0, 0, 0, 0, sb, -ks, 0, 0, 0, ks * flat]);
    let out = blendOnto(fg, fg.composite(sh, region, "in"), onto, b.shadowMode);
    out = blendOnto(fg, fg.composite(hi, region, "in"), out, b.highlightMode);
    return out;
  };
  const outside = fg.composite(fg.morph(shape, "dilate", size), shape, "out");
  switch (b.style) {
    case "inner":
      return paint(light(azimuth, surfaceScale), shape);
    case "outer":
      return paint(light(azimuth, surfaceScale), outside);
    case "emboss":
      return paint(light(azimuth, surfaceScale), fg.morph(shape, "dilate", size));
    case "pillow": {
      // In like an inner bevel, and the outside pressed back down.
      const first = paint(light(azimuth, surfaceScale), shape);
      const lit = light(azimuth + 180, surfaceScale);
      const [hr, hg, hb] = hexToRgb(b.highlightColor);
      const [sr, sg, sb] = hexToRgb(b.shadowColor);
      const kh = ((b.highlightOpacity / 100) * 0.9) / Math.max(1 - flat, 0.05);
      const ks = ((b.shadowOpacity / 100) * 0.9) / Math.max(flat, 0.05);
      const hi = fg.matrix(lit, [0, 0, 0, 0, hr, 0, 0, 0, 0, hg, 0, 0, 0, 0, hb, kh, 0, 0, 0, -kh * flat]);
      const sh = fg.matrix(lit, [0, 0, 0, 0, sr, 0, 0, 0, 0, sg, 0, 0, 0, 0, sb, -ks, 0, 0, 0, ks * flat]);
      // The outside is under the layer, so it goes beneath with "over".
      const outer = fg.merge([fg.composite(sh, outside, "in"), fg.composite(hi, outside, "in")]);
      return fg.composite(first, outer, "over");
    }
  }
};

/** How far outside its box a layer's styles can paint, in px. */
const reach = (s: LayerStyle): number => {
  let r = 0;
  const on = <K extends StyleKey>(k: K) => (s[k]?.enabled ? (s[k] as StyleOf<K>) : null);
  const ds = on("dropShadow");
  if (ds) r = Math.max(r, px(ds.distance + ds.size * 1.5));
  const og = on("outerGlow");
  if (og) r = Math.max(r, px(og.size * 1.5));
  const st = on("stroke");
  if (st) r = Math.max(r, px(st.size));
  const bv = on("bevel");
  if (bv && bv.style !== "inner") r = Math.max(r, px(bv.size * 1.5));
  return r + 4;
};

/**
 * The layer-style filter for one layer, sized to its box (mm), or null when
 * the style needs none.
 */
export const layerStyleFilter = (id: string, el: Pick<LabelElement, "width" | "height" | "layerStyle">): string | null => {
  const s = el.layerStyle;
  if (!s || !needsStyleFilter(s)) return null;
  const w = px(el.width);
  const h = px(el.height);
  const fg = new FilterGraph();
  let src = "SourceGraphic";

  // Blend If (this layer): its own grey decides where it shows.
  if (blendIfActive(s.blendIf)) {
    const [b0, b1] = s.blendIf.black;
    const [w0, w1] = s.blendIf.white;
    const lumaAlpha = fg.matrix(src, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.299, 0.587, 0.114, 0, 0]);
    const values: string[] = [];
    for (let i = 0; i < 64; i++) {
      const v = (i / 63) * 255;
      const lo = b1 > b0 ? clamp((v - b0) / (b1 - b0)) : v >= b0 ? 1 : 0;
      const hi = w1 > w0 ? clamp((w1 - v) / (w1 - w0)) : v <= w1 ? 1 : 0;
      values.push(num(Math.min(lo, hi)));
    }
    const weight = fg.transfer(lumaAlpha, { a: { type: "table", values: values.join(" ") } });
    src = fg.composite(src, weight, "in");
  }

  // Dissolve: a pixel shows fully, or not at all, by chance weighted by alpha.
  if (s.blendMode === "dissolve") {
    const noise = fg.raw("feTurbulence", { type: "fractalNoise", baseFrequency: 0.85, numOctaves: 1, seed: 7 });
    const noiseA = fg.matrix(noise, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1.6, 0, 0, 0, -0.3]);
    const a = fg.matrix(src, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0]);
    const diff = fg.arithmetic(a, noiseA, 0, 1, -1, 0);
    const hard = fg.transfer(diff, { a: { type: "linear", slope: 1000, intercept: 0 } });
    const solid = fg.matrix(src, [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1]);
    src = fg.composite(solid, hard, "in");
  }

  const shape = src;
  const fill = s.fillOpacity ?? 100;
  let inner = fill < 100 ? fg.transfer(src, { a: { type: "linear", slope: clamp(fill / 100), intercept: 0 } }) : src;

  const on = <K extends StyleKey>(k: K) => (s[k]?.enabled ? (s[k] as StyleOf<K>) : null);
  const po = on("patternOverlay");
  if (po) inner = blendOnto(fg, patternOverlay(fg, shape, po, w, h), inner, po.blendMode);
  const go = on("gradientOverlay");
  if (go) inner = blendOnto(fg, gradientOverlay(fg, shape, go, w, h), inner, go.blendMode);
  const co = on("colorOverlay");
  if (co) inner = blendOnto(fg, colorOverlay(fg, shape, co), inner, co.blendMode);
  const sa = on("satin");
  if (sa) inner = blendOnto(fg, satin(fg, shape, sa), inner, sa.blendMode);
  const ig = on("innerGlow");
  if (ig) inner = blendOnto(fg, glowIn(fg, shape, ig), inner, ig.blendMode);
  const is = on("innerShadow");
  if (is) inner = blendOnto(fg, shadowIn(fg, shape, is), inner, is.blendMode);
  const st = on("stroke");
  if (st) inner = blendOnto(fg, colored(fg, strokeRing(fg, shape, st), st.color, st.opacity), inner, st.blendMode);
  const bv = on("bevel");
  if (bv) inner = bevel(fg, shape, bv, inner);

  const under: string[] = [];
  const ds = on("dropShadow");
  if (ds) under.push(shadowOut(fg, shape, ds));
  const og = on("outerGlow");
  if (og) under.push(glowOut(fg, shape, og));
  if (under.length) fg.merge([...under, inner]);

  const pad = reach(s);
  return filterMarkup(id, fg, { x: -pad, y: -pad, width: w + pad * 2, height: h + pad * 2 });
};
