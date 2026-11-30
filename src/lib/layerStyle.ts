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
  BlendChannels,
  BlendIf,
  BlendIfChannel,
  BlendIfRange,
  BlendMode,
  ColorOverlayStyle,
  ContourKind,
  GlobalLight,
  GlowStyle,
  GradientOverlayStyle,
  InnerEffectQuality,
  InnerGlowStyle,
  InnerShadowStyle,
  Knockout,
  LabelElement,
  LayerStyle,
  PatternOverlayStyle,
  SatinStyle,
  ShadowStyle,
  StrokeStyle,
} from "../types";
import { clamp, FilterGraph, filterMarkup, num } from "./filterGraph";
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

/** Each style's settings. Stroke is the one a layer can have several of. */
export interface StyleSettings {
  dropShadow: ShadowStyle;
  innerShadow: InnerShadowStyle;
  outerGlow: GlowStyle;
  innerGlow: InnerGlowStyle;
  bevel: BevelStyle;
  satin: SatinStyle;
  colorOverlay: ColorOverlayStyle;
  gradientOverlay: GradientOverlayStyle;
  patternOverlay: PatternOverlayStyle;
  stroke: StrokeStyle;
}

export type StyleOf<K extends StyleKey> = StyleSettings[K];

/** How many strokes one layer can have, as in Photoshop. */
export const MAX_STROKES = 10;

/** The styles a layer has one of — every style but Stroke. */
export type SingleStyleKey = Exclude<StyleKey, "stroke">;

export const defaultStyle = <K extends StyleKey>(key: K): StyleOf<K> => {
  const defaults: { [P in StyleKey]: StyleOf<P> } = {
    dropShadow: { enabled: true, color: "#000000", opacity: 75, blendMode: "multiply", angle: 120, distance: 1, spread: 0, size: 1 },
    innerShadow: {
      enabled: true,
      color: "#000000",
      opacity: 75,
      blendMode: "multiply",
      angle: 120,
      useGlobalLight: true,
      distance: 5 / PX_PER_MM,
      spread: 0,
      size: 5 / PX_PER_MM,
      contour: "linear",
      antiAliased: false,
      noise: 0,
    },
    outerGlow: { enabled: true, color: "#ffffbe", opacity: 75, blendMode: "screen", spread: 0, size: 1.5 },
    innerGlow: {
      enabled: true,
      color: "#ffffbe",
      opacity: 75,
      blendMode: "screen",
      noise: 0,
      technique: "softer",
      source: "edge",
      spread: 0,
      size: 5 / PX_PER_MM,
      contour: "linear",
      antiAliased: false,
    },
    bevel: {
      enabled: true,
      style: "inner",
      depth: 100,
      direction: "up",
      size: 5 / PX_PER_MM,
      soften: 0,
      angle: 120,
      altitude: 30,
      useGlobalLight: true,
      glossContour: "linear",
      antiAliased: false,
      range: 100,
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
    stroke: {
      enabled: true,
      size: 3 / PX_PER_MM,
      position: "outside",
      opacity: 100,
      blendMode: "normal",
      fill: "color",
      color: "#000000",
      gradient: gradientPreset("bw"),
      style: "linear",
      angle: 90,
      scale: 100,
      reverse: false,
    },
  };
  return defaults[key] as StyleOf<K>;
};

/* -------------------------------------------------------------------------
 * Advanced blending: channels, knockout, Blend If
 * ---------------------------------------------------------------------- */

export const DEFAULT_BLEND_IF_RANGE: BlendIfRange = { black: [0, 0], white: [255, 255] };

export const BLEND_IF_CHANNELS: { channel: BlendIfChannel; label: string }[] = [
  { channel: "gray", label: "Gray" },
  { channel: "red", label: "Red" },
  { channel: "green", label: "Green" },
  { channel: "blue", label: "Blue" },
];

export const KNOCKOUTS: { value: Knockout; label: string }[] = [
  { value: "none", label: "None" },
  { value: "shallow", label: "Shallow" },
  { value: "deep", label: "Deep" },
];

export const ALL_CHANNELS: BlendChannels = { r: true, g: true, b: true };

const rangeActive = (r: BlendIfRange | undefined): r is BlendIfRange =>
  !!r && (r.black[0] > 0 || r.black[1] > 0 || r.white[0] < 255 || r.white[1] < 255);

type BlendIfSide = "layer" | "underlying";

/** The channels whose slider on one side actually hides something. */
const activeRanges = (b: BlendIf | undefined, side: BlendIfSide): [BlendIfChannel, BlendIfRange][] =>
  b
    ? BLEND_IF_CHANNELS.flatMap(({ channel }): [BlendIfChannel, BlendIfRange][] => {
        const r = b[channel]?.[side];
        return rangeActive(r) ? [[channel, r]] : [];
      })
    : [];

const channelsLimited = (c: BlendChannels | undefined): c is BlendChannels => !!c && !(c.r && c.g && c.b);

/**
 * Whether the layer needs the pixels beneath it to composite: limited
 * channels, a knockout, or an "Underlying Layer" Blend If. CSS blending
 * cannot reach those, so the label renders such a layer through
 * `backdropBlendFilter` instead of `mix-blend-mode`.
 */
export const needsBackdrop = (s: LayerStyle | undefined): boolean =>
  !!s &&
  (channelsLimited(s.channels) ||
    (s.knockout !== undefined && s.knockout !== "none") ||
    activeRanges(s.blendIf, "underlying").length > 0);

/** The one slider's range for a channel and side, defaulted. */
export const blendIfRange = (b: BlendIf | undefined, channel: BlendIfChannel, side: BlendIfSide): BlendIfRange =>
  b?.[channel]?.[side] ?? DEFAULT_BLEND_IF_RANGE;

/** Set one slider, dropping it again when it is back at its default. */
export const withBlendIfRange = (
  b: BlendIf | undefined,
  channel: BlendIfChannel,
  side: BlendIfSide,
  range: BlendIfRange
): BlendIf | undefined => {
  const pair = { ...(b?.[channel] ?? {}) };
  if (rangeActive(range)) pair[side] = range;
  else delete pair[side];
  const out: BlendIf = { ...(b ?? {}) };
  if (Object.keys(pair).length) out[channel] = pair;
  else delete out[channel];
  return Object.keys(out).length ? out : undefined;
};

/** The four draggable halves of a Blend If slider. */
export type BlendIfHandle = "black0" | "black1" | "white0" | "white1";

/**
 * Drag one half of a stop to `value`. With `split` false the two halves of
 * that stop travel together (and a split stop keeps its width); with it
 * true only the dragged half moves. Halves never cross: shadows stay left
 * of highlights, and each stop's halves stay in order.
 */
export const moveBlendIfStop = (range: BlendIfRange, handle: BlendIfHandle, value: number, split: boolean): BlendIfRange => {
  const v = Math.round(Math.min(Math.max(Number.isFinite(value) ? value : 0, 0), 255));
  const [b0, b1] = range.black;
  const [w0, w1] = range.white;
  const fit = (x: number, lo: number, hi: number) => Math.min(Math.max(x, lo), hi);
  if (split) {
    switch (handle) {
      case "black0":
        return { black: [fit(v, 0, b1), b1], white: [w0, w1] };
      case "black1":
        return { black: [b0, fit(v, b0, w0)], white: [w0, w1] };
      case "white0":
        return { black: [b0, b1], white: [fit(v, b1, w1), w1] };
      case "white1":
        return { black: [b0, b1], white: [w0, fit(v, w0, 255)] };
    }
  }
  if (handle === "black0" || handle === "black1") {
    const width = b1 - b0;
    const start = handle === "black0" ? fit(v, 0, w0 - width) : fit(v, width, w0) - width;
    return { black: [start, start + width], white: [w0, w1] };
  }
  const width = w1 - w0;
  const start = handle === "white0" ? fit(v, b1, 255 - width) : fit(v, b1 + width, 255) - width;
  return { black: [b0, b1], white: [start, start + width] };
};

/** Whether a style is on: for Stroke, whether any of the strokes is. */
export const styleEnabled = (s: LayerStyle | undefined, key: StyleKey): boolean =>
  !!s && (key === "stroke" ? !!s.strokes?.some((st) => st.enabled) : !!s[key]?.enabled);

/** The styles that are switched on. */
export const enabledStyles = (s: LayerStyle | undefined): StyleKey[] =>
  s ? STYLE_DEFS.map((d) => d.key).filter((k) => styleEnabled(s, k)) : [];

/** The strokes that are switched on, top first. */
export const enabledStrokes = (s: LayerStyle | undefined): StrokeStyle[] => s?.strokes?.filter((st) => st.enabled) ?? [];

/** Anything for the filter to do (blend mode alone needs no filter). */
export const needsStyleFilter = (s: LayerStyle | undefined): boolean =>
  !!s &&
  ((s.fillOpacity !== undefined && s.fillOpacity < 100) ||
    activeRanges(s.blendIf, "layer").length > 0 ||
    s.blendMode === "dissolve" ||
    enabledStyles(s).length > 0);

/** Drop empty parts so an untouched style is stored as nothing. */
export const tidyStyle = (s: LayerStyle): LayerStyle | undefined => {
  const out: LayerStyle = { ...s };
  if (out.blendMode === undefined || out.blendMode === "normal") delete out.blendMode;
  if (out.fillOpacity === undefined || out.fillOpacity === 100) delete out.fillOpacity;
  if (!channelsLimited(out.channels)) delete out.channels;
  if (out.knockout === undefined || out.knockout === "none") delete out.knockout;
  if (!out.strokes?.length) delete out.strokes;
  if (out.blendIf) {
    let blendIf: BlendIf | undefined;
    for (const side of ["layer", "underlying"] as const) {
      for (const [channel, range] of activeRanges(out.blendIf, side)) blendIf = withBlendIfRange(blendIf, channel, side, range);
    }
    if (blendIf) out.blendIf = blendIf;
    else delete out.blendIf;
  } else delete out.blendIf;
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

/** A contour's 256 samples, as a transfer table. */
const contourTable = (kind: ContourKind): string => {
  const values: string[] = [];
  for (let i = 0; i < 256; i++) values.push(num(contourValue(kind, i / 255), 3));
  return values.join(" ");
};

/**
 * Grain: each pixel of `alpha` keeps a random share of itself, the more
 * `noise` (0–100) the less on average — Photoshop's Noise in an effect.
 */
const grain = (fg: FilterGraph, alpha: string, noise: number): string => {
  const amount = clamp(noise / 100);
  const turbulence = fg.raw("feTurbulence", { type: "fractalNoise", baseFrequency: 0.9, numOctaves: 2, seed: 3 });
  // Fractal noise sits around 0.5; stretched so 100% leaves roughly a third.
  const keep = fg.matrix(turbulence, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -2.4 * amount, 0, 0, 0, 1 + 0.6 * amount]);
  return fg.composite(alpha, keep, "in");
};

/** The contour, anti-aliasing and noise of an inner effect, applied to its alpha. */
const quality = (fg: FilterGraph, alpha: string, q: InnerEffectQuality): string => {
  let a = alpha;
  if (q.contour !== "linear") {
    a = fg.transfer(a, { a: { type: "table", values: contourTable(q.contour) } });
    // A stepped contour leaves hard bands; anti-aliasing takes their edge off.
    if (q.antiAliased) a = fg.blur(a, 0.6);
  }
  return q.noise > 0 ? grain(fg, a, q.noise) : a;
};

/** The angle an inner shadow is cast from. */
export const innerShadowAngle = (s: InnerShadowStyle, light: GlobalLight = DEFAULT_GLOBAL_LIGHT): number =>
  s.useGlobalLight ? light.angle : s.angle;

const shadowIn = (fg: FilterGraph, shape: string, s: InnerShadowStyle, light: GlobalLight | undefined): string => {
  const [dx, dy] = lightOffset(innerShadowAngle(s, light), s.distance);
  const soft = softAlpha(fg, invertAlpha(fg, shape), s.size, s.spread);
  const shifted = dx || dy ? fg.offset(soft, dx, dy) : soft;
  return fg.composite(colored(fg, quality(fg, shifted, s), s.color, s.opacity), shape, "in");
};

/** How many erosions build a Precise glow's falloff. */
const PRECISE_STEPS = 6;

/**
 * A Precise glow's alpha: measured as true distance from the edge (by
 * eroding the shape in steps) rather than blurred, so it keeps the shape's
 * corners. Choke makes the first part of the size solid. From the edge it
 * is 1 at the edge, falling to 0 at `size` inside; from the centre, the reverse.
 */
const preciseGlow = (fg: FilterGraph, shape: string, g: InnerGlowStyle): string => {
  const size = px(g.size);
  const solid = clamp(g.spread / 100);
  let acc = "";
  for (let k = 1; k <= PRECISE_STEPS; k++) {
    const r = size * (solid + ((1 - solid) * k) / PRECISE_STEPS);
    const eroded = fg.morph(shape, "erode", r);
    // From the edge, each band covers everything but the eroded core — outside
    // included, so smoothing the steps does not dim the glow at the edge.
    const band = g.source === "center" ? eroded : invertAlpha(fg, eroded);
    acc = acc ? fg.arithmetic(acc, band, 0, 1, 1 / PRECISE_STEPS, 0) : fg.arithmetic(band, band, 0, 1 / PRECISE_STEPS, 0, 0);
  }
  // Smooths the steps between erosions without rounding the corners.
  const step = size / PRECISE_STEPS / 2;
  return step > 0.3 ? fg.blur(acc, Math.min(step, 2)) : acc;
};

const glowIn = (fg: FilterGraph, shape: string, g: InnerGlowStyle): string => {
  const source =
    g.technique === "precise"
      ? preciseGlow(fg, shape, g)
      : g.source === "center"
        ? softAlpha(fg, fg.morph(shape, "erode", px(g.size) / 2), g.size, g.spread)
        : softAlpha(fg, invertAlpha(fg, shape), g.size, g.spread);
  return fg.composite(colored(fg, quality(fg, source, g), g.color, g.opacity), shape, "in");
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

/** How far a stroke reaches outside the layer's edge, in px. */
const strokeReach = (s: StrokeStyle): number => (s.position === "outside" ? px(s.size) : s.position === "center" ? px(s.size) / 2 : 0);

/**
 * One stroke, painted: its ring filled with a colour, or with a gradient
 * that spans the stroke's own bounds (so an outside stroke is not cut off
 * at the layer's box).
 */
const strokePaint = (fg: FilterGraph, shape: string, s: StrokeStyle, w: number, h: number): string => {
  const ring = strokeRing(fg, shape, s);
  if (s.fill !== "gradient") return colored(fg, ring, s.color, s.opacity);
  const r = strokeReach(s);
  const href = gradientSvg(s.gradient, s.style, s.angle, s.scale, s.reverse, w + r * 2, h + r * 2);
  const img = fg.image(href, -r, -r, w + r * 2, h + r * 2);
  const faded = s.opacity < 100 ? fg.transfer(img, { a: { type: "linear", slope: s.opacity / 100, intercept: 0 } }) : img;
  return fg.composite(faded, ring, "in");
};

/* -------------------------------------------------------------------------
 * Bevel & Emboss
 * ---------------------------------------------------------------------- */

export const DEFAULT_GLOBAL_LIGHT: GlobalLight = { angle: 120, altitude: 30 };

const frac = (x: number) => x - Math.floor(x);

/**
 * The gloss contours: each maps a lighting value (0 = darkest, 1 = brightest,
 * 0.5 = a flat surface) to a new one. Linear leaves the lighting alone.
 */
export const CONTOURS: { kind: ContourKind; label: string; fn: (x: number) => number }[] = [
  { kind: "linear", label: "Linear", fn: (x) => x },
  { kind: "cone", label: "Cone", fn: (x) => 1 - Math.abs(2 * x - 1) },
  { kind: "coneInverted", label: "Cone - Inverted", fn: (x) => Math.abs(2 * x - 1) },
  { kind: "coveDeep", label: "Cove - Deep", fn: (x) => 1 - Math.sqrt(Math.max(0, 1 - x * x)) },
  { kind: "coveShallow", label: "Cove - Shallow", fn: (x) => Math.pow(x, 1.7) },
  { kind: "gaussian", label: "Gaussian", fn: (x) => 0.5 - 0.5 * Math.cos(Math.PI * x) },
  { kind: "halfRound", label: "Half Round", fn: (x) => Math.sqrt(Math.max(0, 1 - (1 - x) * (1 - x))) },
  { kind: "ring", label: "Ring", fn: (x) => Math.abs(Math.sin(1.5 * Math.PI * x)) },
  { kind: "ringDouble", label: "Ring - Double", fn: (x) => Math.abs(Math.sin(2.5 * Math.PI * x)) },
  { kind: "rollingSlope", label: "Rolling Slope - Descending", fn: (x) => 1 - x + 0.22 * Math.sin(3 * Math.PI * x) },
  {
    kind: "roundedSteps",
    label: "Rounded Steps",
    fn: (x) => (x >= 1 ? 1 : (Math.floor(x * 3) + Math.sqrt(1 - (1 - frac(x * 3)) ** 2)) / 3),
  },
  { kind: "sawtooth", label: "Sawtooth 1", fn: (x) => (x >= 1 ? 1 : frac(x * 3)) },
];

export const CONTOUR_KINDS: ContourKind[] = CONTOURS.map((c) => c.kind);

/** A contour's value at `x` (both 0–1). */
export const contourValue = (kind: ContourKind, x: number): number =>
  clamp((CONTOURS.find((c) => c.kind === kind) ?? CONTOURS[0]).fn(clamp(x)));

/** The angle and altitude a bevel is lit from. */
export const bevelLight = (b: BevelStyle, light: GlobalLight = DEFAULT_GLOBAL_LIGHT): GlobalLight =>
  b.useGlobalLight ? light : { angle: b.angle, altitude: b.altitude };

/** Abramowitz–Stegun erf, plenty for normalising a blurred edge. */
const erf = (x: number): number => {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x < 0 ? -y : y;
};

/**
 * The steepest slope the bevel's encoded slope map can hold. A depth of
 * 100% tops out at a 45° facet (slope 1), so that is the least it needs.
 */
const bevelMaxSlope = (depth: number) => Math.min(Math.max(depth / 100, 1), 4);

/**
 * How strongly a bevel's highlight (`highlight` true) or shadow shows for
 * each encoded slope, as 256 alpha values. Entry 127/128 is a flat surface,
 * 255 the steepest slope facing the light, 0 the steepest facing away. This
 * one table carries the lighting model (altitude), the range, the gloss
 * contour and the opacity.
 */
export const bevelShadeTable = (b: BevelStyle, altitude: number, highlight: boolean): number[] => {
  const alt = (clamp(altitude, 0, 90) * Math.PI) / 180;
  const flat = Math.sin(alt);
  const maxSlope = bevelMaxSlope(b.depth);
  const range = clamp(b.range, 1, 100) / 100;
  const opacity = clamp((highlight ? b.highlightOpacity : b.shadowOpacity) / 100);
  const out: number[] = [];
  for (let i = 0; i < 256; i++) {
    // 127 and 128 are both "flat", whichever way the renderer rounds 0.5.
    const m = ((i <= 127 ? i - 127 : i - 128) / 127) * maxSlope;
    // A surface tilted by slope m towards the light, lit from `alt` above it.
    const lit = Math.max(0, (flat + Math.cos(alt) * m) / Math.sqrt(1 + m * m));
    // 0.5 = as bright as a flat surface; 1 = fully lit; 0 = fully dark.
    let t = 0.5;
    if (lit > flat && flat < 1) t = 0.5 + (0.5 * (lit - flat)) / (1 - flat);
    else if (lit < flat && flat > 0) t = 0.5 - (0.5 * (flat - lit)) / flat;
    const c = contourValue(b.glossContour, clamp(0.5 + (t - 0.5) / range));
    out.push(clamp(highlight ? 2 * c - 1 : 1 - 2 * c) * opacity);
  }
  return out;
};

/**
 * Bevel & Emboss, blended onto `onto`.
 *
 * The layer's blurred alpha is the height of the surface. Its slope towards
 * the light is the difference between two copies of that height, shifted
 * towards and away from the light — measured in the label's own units, so
 * the bevel looks the same at any zoom and on paper. `bevelShadeTable` turns
 * that slope into highlight and shadow.
 */
const bevel = (fg: FilterGraph, shape: string, b: BevelStyle, onto: string, global: GlobalLight | undefined): string => {
  const { angle, altitude } = bevelLight(b, global);
  const size = Math.max(px(b.size), 1);
  const sigma = size / 2;
  const blurred = fg.blur(shape, sigma);

  // The height map: where the surface ramps, for each style.
  const ramp = (values: string) => fg.transfer(blurred, { a: { type: "table", values } });
  const height =
    b.style === "inner"
      ? ramp("0 0 1") // rises across the inside edge
      : b.style === "outer"
        ? ramp("0 1 1") // rises across the outside edge
        : b.style === "pillow"
          ? ramp("1 0 1") // pressed in along the edge, rising on both sides
          : blurred; // emboss: one ramp straddling the edge
  // Halving the ramp's width doubles its slope.
  const steepness = b.style === "emboss" ? 1 : 2;

  // Slope towards the light, encoded in alpha: 0.5 flat, 1 facing the light.
  const rad = (angle * Math.PI) / 180;
  const reach = Math.max(sigma / steepness, 0.75);
  const lx = Math.cos(rad) * reach;
  const ly = -Math.sin(rad) * reach;
  const near = fg.offset(height, lx, ly); // the height a step away from the light
  const far = fg.offset(height, -lx, -ly); // …and a step towards it
  // The most two such samples can differ across a blurred edge.
  const peak = Math.max(steepness * erf(reach / (sigma * Math.SQRT2)), 0.05);
  const gain = ((b.direction === "down" ? -1 : 1) * (b.depth / 100)) / (peak * 2 * bevelMaxSlope(b.depth));
  const slope = fg.arithmetic(near, far, 0, gain, -gain, 0.5);

  const outside = fg.composite(fg.morph(shape, "dilate", size), shape, "out");
  const region = b.style === "inner" ? shape : b.style === "outer" ? outside : fg.morph(shape, "dilate", size);
  // Soften blurs the shading; anti-aliasing takes the edge off contour steps.
  const smooth = px(b.soften) / 2 + (b.antiAliased ? 0.6 : 0);
  const shade = (highlight: boolean): string => {
    const values = bevelShadeTable(b, altitude, highlight)
      .map((v) => num(v, 3))
      .join(" ");
    let a = fg.transfer(slope, { a: { type: "table", values } });
    if (smooth > 0.01) a = fg.blur(a, smooth);
    const tinted = fg.composite(fg.flood(highlight ? b.highlightColor : b.shadowColor, 1), a, "in");
    return fg.composite(tinted, region, "in");
  };
  const out = blendOnto(fg, shade(false), onto, b.shadowMode);
  return blendOnto(fg, shade(true), out, b.highlightMode);
};

/** Alpha rows that read one Blend If channel of the (unpremultiplied) colour. */
const CHANNEL_ALPHA: Record<BlendIfChannel, [number, number, number]> = {
  gray: [0.299, 0.587, 0.114],
  red: [1, 0, 0],
  green: [0, 1, 0],
  blue: [0, 0, 1],
};

/** How much of a pixel is hidden for each value 0–255, as a transfer table. */
const rangeTable = (r: BlendIfRange): string => {
  const [b0, b1] = r.black;
  const [w0, w1] = r.white;
  const values: string[] = [];
  for (let v = 0; v < 256; v++) {
    const lo = b1 > b0 ? clamp((v - b0) / (b1 - b0)) : v >= b0 ? 1 : 0;
    const hi = w1 > w0 ? clamp((w1 - v) / (w1 - w0)) : v <= w1 ? 1 : 0;
    values.push(num(1 - Math.min(lo, hi), 3));
  }
  return values.join(" ");
};

/**
 * `target` faded by Blend If: each range reads its channel of `reader`
 * (the layer itself, or what lies beneath it) and scales the alpha.
 */
const blendIfWeighted = (fg: FilterGraph, target: string, reader: string, ranges: [BlendIfChannel, BlendIfRange][]): string => {
  let out = target;
  for (const [channel, range] of ranges) {
    const [r, g, b] = CHANNEL_ALPHA[channel];
    const value = fg.matrix(reader, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, r, g, b, 0, 0]);
    const hidden = fg.transfer(value, { a: { type: "table", values: rangeTable(range) } });
    out = fg.composite(out, hidden, "out");
  }
  return out;
};

/** How far outside its box a layer's styles can paint, in px. */
const reach = (s: LayerStyle): number => {
  let r = 0;
  const on = <K extends SingleStyleKey>(k: K) => (s[k]?.enabled ? (s[k] as StyleOf<K>) : null);
  const ds = on("dropShadow");
  if (ds) r = Math.max(r, px(ds.distance + ds.size * 1.5));
  const og = on("outerGlow");
  if (og) r = Math.max(r, px(og.size * 1.5));
  for (const st of enabledStrokes(s)) r = Math.max(r, strokeReach(st));
  const bv = on("bevel");
  if (bv && bv.style !== "inner") r = Math.max(r, px(bv.size * 1.5 + bv.soften));
  // Inner effects paint inside, but read the outside of the shape: past the
  // filter's edge that would be empty, and show as a gap in the effect.
  const is = on("innerShadow");
  if (is) r = Math.max(r, px(is.distance + is.size * 1.5));
  const ig = on("innerGlow");
  if (ig && ig.source === "edge" && ig.technique === "softer") r = Math.max(r, px(ig.size * 1.5));
  return r + 4;
};

/**
 * The layer-style filter for one layer, sized to its box (mm), or null when
 * the style needs none. `globalLight` is the design's, for styles that use it.
 */
export const layerStyleFilter = (
  id: string,
  el: Pick<LabelElement, "width" | "height" | "layerStyle">,
  globalLight?: GlobalLight
): string | null => {
  const s = el.layerStyle;
  if (!s || !needsStyleFilter(s)) return null;
  const w = px(el.width);
  const h = px(el.height);
  const fg = new FilterGraph();
  let src = "SourceGraphic";

  // Blend If (this layer): its own grey, red, green or blue decides where it shows.
  src = blendIfWeighted(fg, src, src, activeRanges(s.blendIf, "layer"));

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

  const on = <K extends SingleStyleKey>(k: K) => (s[k]?.enabled ? (s[k] as StyleOf<K>) : null);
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
  if (is) inner = blendOnto(fg, shadowIn(fg, shape, is, globalLight), inner, is.blendMode);
  // The bottom stroke first, so the top of the list is painted over the rest.
  for (const st of [...enabledStrokes(s)].reverse()) inner = blendOnto(fg, strokePaint(fg, shape, st, w, h), inner, st.blendMode);
  const bv = on("bevel");
  if (bv) inner = bevel(fg, shape, bv, inner, globalLight);

  const under: string[] = [];
  const ds = on("dropShadow");
  if (ds) under.push(shadowOut(fg, shape, ds));
  const og = on("outerGlow");
  if (og) under.push(glowOut(fg, shape, og));
  if (under.length) fg.merge([...under, inner]);

  const pad = reach(s);
  return filterMarkup(id, fg, { x: -pad, y: -pad, width: w + pad * 2, height: h + pad * 2 });
};

/* -------------------------------------------------------------------------
 * Blending against the backdrop
 * ---------------------------------------------------------------------- */

/**
 * What only the layer's *shape* needs: the style a knockout's punch is
 * drawn with. Fill opacity and effects are left out — a layer whose fill is
 * faded to nothing still knocks out its whole shape.
 */
export const knockoutShapeStyle = (s: LayerStyle): LayerStyle | undefined => {
  let blendIf: BlendIf | undefined;
  for (const [channel, range] of activeRanges(s.blendIf, "layer")) blendIf = withBlendIfRange(blendIf, channel, "layer", range);
  return tidyStyle({ ...(s.blendMode === "dissolve" ? { blendMode: "dissolve" as const } : {}), ...(blendIf ? { blendIf } : {}) });
};

export interface BackdropPanels {
  /** One panel's size in CSS px (the label box). */
  width: number;
  height: number;
  /** Distance between panel origins, in CSS px. */
  stride: number;
  /** Panel index holding the layer's bare shape, for knockout. */
  shape?: number;
  /** Panel index holding what a knockout reveals. */
  base?: number;
}

/**
 * The filter that composites a layer onto what lies beneath it, for the
 * blending options CSS cannot express. An SVG filter has one input, so the
 * label lays the pieces out side by side inside the filtered element —
 * panel 0 the backdrop, panel 1 the styled layer, then (for a knockout) the
 * layer's shape and the base it reveals — and this slides them back over
 * each other, blends them, and outputs panel 0 only.
 */
export const backdropBlendFilter = (id: string, s: LayerStyle, panels: BackdropPanels): string => {
  const { width, height, stride } = panels;
  const fg = new FilterGraph();
  const used: string[] = [];
  const panel = (i: number) => {
    const p = fg.raw("feOffset", { in: "SourceGraphic", dx: -i * stride, dy: 0, x: 0, y: 0, width, height });
    used.push(p);
    return p;
  };
  const backdrop = panel(0);
  let layer = panel(1);
  let shape = panels.shape !== undefined ? panel(panels.shape) : layer;

  // Blend If (underlying layer): what is beneath decides where the layer shows.
  const underlying = activeRanges(s.blendIf, "underlying");
  if (underlying.length) {
    shape = panels.shape !== undefined ? blendIfWeighted(fg, shape, backdrop, underlying) : "";
    layer = blendIfWeighted(fg, layer, backdrop, underlying);
    shape = shape || layer;
  }

  // Knockout: inside the layer's shape, the base replaces the layers between.
  let under = backdrop;
  if (panels.base !== undefined && s.knockout && s.knockout !== "none") under = fg.composite(fg.composite(backdrop, shape, "out"), panel(panels.base), "over");

  const mode = s.blendMode ?? "normal";
  let out =
    mode === "plus-lighter"
      ? fg.add(layer, under)
      : mode === "normal" || !FE_BLEND.has(mode)
        ? fg.composite(layer, under, "over")
        : fg.blend(layer, under, mode);

  // Channels: the ones switched off keep the backdrop's values.
  if (channelsLimited(s.channels)) {
    const pick = (input: string, r: boolean, g: boolean, b: boolean) =>
      fg.matrix(input, [r ? 1 : 0, 0, 0, 0, 0, 0, g ? 1 : 0, 0, 0, 0, 0, 0, b ? 1 : 0, 0, 0, 0, 0, 0, 1, 0]);
    const { r, g, b } = s.channels;
    out = fg.add(pick(out, r, g, b), pick(backdrop, !r, !g, !b));
  }

  // Chromium only rasterises the parts of the source its bounds analysis
  // says the output needs, and for "in"/"out" composites that analysis
  // forgets the masking input — a panel used only as a mask would arrive
  // empty. Laying an invisible merge of every panel under the result makes
  // each one count.
  const anchor = fg.transfer(fg.merge(used), { a: { type: "linear", slope: 0, intercept: 0 } });
  out = fg.composite(out, anchor, "over");

  // Only panel 0 leaves the filter.
  fg.raw("feOffset", { in: out, dx: 0, dy: 0, x: 0, y: 0, width, height });
  const count = Math.max(1, panels.shape ?? 0, panels.base ?? 0) + 1;
  return filterMarkup(id, fg, { x: 0, y: 0, width: stride * (count - 1) + width, height });
};
