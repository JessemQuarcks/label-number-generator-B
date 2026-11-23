/**
 * Fill and adjustment layers, as in Photoshop's Layer ▸ New Fill Layer and
 * New Adjustment Layer menus.
 *
 * Fill layers paint their box with a colour, gradient or pattern. Adjustment
 * layers compile to an SVG filter graph that Label applies to everything
 * stacked beneath them, so they stay non-destructive and print exactly as
 * they look.
 */
import type {
  Adjustment,
  AdjustmentElement,
  AdjustmentKind,
  ColorBalanceTone,
  CurvePoint,
  CustomLook,
  Gradient,
  LevelsChannel,
  HslShift,
  HueRange,
  MixerRow,
  SelectiveRange,
} from "../types";
import type { Matrix } from "./filterGraph";
import { clamp, FilterGraph, filterMarkup, hex, hexToRgb, LUMA } from "./filterGraph";
import { DEFAULT_PATTERN, gradientFillCss, gradientPreset, patternSvg, reverseGradient, sampleGradient } from "./gradients";
import { PX_PER_MM } from "./units";
import type { CSSProperties } from "react";

/* -------------------------------------------------------------------------
 * Catalogue
 * ---------------------------------------------------------------------- */

export interface AdjustmentDef {
  kind: AdjustmentKind;
  label: string;
  /** Fill layers paint; adjustments change what is beneath. */
  fill: boolean;
}

export const FILL_DEFS: AdjustmentDef[] = [
  { kind: "solidColor", label: "Solid Color", fill: true },
  { kind: "gradientFill", label: "Gradient", fill: true },
  { kind: "patternFill", label: "Pattern", fill: true },
];

/** In Photoshop's menu order, grouped the same way. */
export const ADJUSTMENT_GROUPS: AdjustmentDef[][] = [
  [
    { kind: "brightnessContrast", label: "Brightness/Contrast", fill: false },
    { kind: "levels", label: "Levels", fill: false },
    { kind: "curves", label: "Curves", fill: false },
    { kind: "exposure", label: "Exposure", fill: false },
  ],
  [
    { kind: "vibrance", label: "Vibrance", fill: false },
    { kind: "hueSaturation", label: "Hue/Saturation", fill: false },
    { kind: "colorBalance", label: "Color Balance", fill: false },
    { kind: "blackWhite", label: "Black & White", fill: false },
    { kind: "photoFilter", label: "Photo Filter", fill: false },
    { kind: "channelMixer", label: "Channel Mixer", fill: false },
    { kind: "colorLookup", label: "Color Lookup", fill: false },
  ],
  [
    { kind: "invert", label: "Invert", fill: false },
    { kind: "posterize", label: "Posterize", fill: false },
    { kind: "threshold", label: "Threshold", fill: false },
    { kind: "gradientMap", label: "Gradient Map", fill: false },
    { kind: "selectiveColor", label: "Selective Color", fill: false },
  ],
  [
    { kind: "shadowsHighlights", label: "Shadows/Highlights", fill: false },
    { kind: "hdrToning", label: "HDR Toning", fill: false },
    { kind: "desaturate", label: "Desaturate", fill: false },
    { kind: "replaceColor", label: "Replace Color", fill: false },
    { kind: "equalize", label: "Equalize", fill: false },
  ],
];

export const ADJUSTMENT_DEFS: AdjustmentDef[] = [...FILL_DEFS, ...ADJUSTMENT_GROUPS.flat()];

export const adjustmentDef = (kind: AdjustmentKind): AdjustmentDef =>
  ADJUSTMENT_DEFS.find((d) => d.kind === kind) ?? ADJUSTMENT_DEFS[0];

export const isFillKind = (kind: AdjustmentKind): boolean => adjustmentDef(kind).fill;

export const isFillLayer = (el: { type: string; adjustment?: Adjustment }): boolean =>
  el.type === "adjustment" && !!el.adjustment && isFillKind(el.adjustment.kind);

/** An adjustment layer (not a fill layer) — one that changes what is beneath. */
export const isAdjustmentLayer = (el: { type: string; adjustment?: Adjustment }): el is AdjustmentElement =>
  el.type === "adjustment" && !!el.adjustment && !isFillKind(el.adjustment.kind);

/* -------------------------------------------------------------------------
 * Defaults
 * ---------------------------------------------------------------------- */

export const LEVELS_IDENTITY: LevelsChannel = { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 };
export const CURVE_IDENTITY: CurvePoint[] = [
  [0, 0],
  [255, 255],
];
const ZERO_TONE: ColorBalanceTone = [0, 0, 0];

export const SELECTIVE_RANGES: { key: SelectiveRange; label: string }[] = [
  { key: "reds", label: "Reds" },
  { key: "yellows", label: "Yellows" },
  { key: "greens", label: "Greens" },
  { key: "cyans", label: "Cyans" },
  { key: "blues", label: "Blues" },
  { key: "magentas", label: "Magentas" },
  { key: "whites", label: "Whites" },
  { key: "neutrals", label: "Neutrals" },
  { key: "blacks", label: "Blacks" },
];

const zeroRanges = (): Record<SelectiveRange, [number, number, number, number]> =>
  Object.fromEntries(SELECTIVE_RANGES.map((r) => [r.key, [0, 0, 0, 0]])) as Record<
    SelectiveRange,
    [number, number, number, number]
  >;

export interface LookDef {
  key: string;
  label: string;
}

export const LOOKS: LookDef[] = [
  { key: "warm", label: "Warm afternoon" },
  { key: "cool", label: "Cool morning" },
  { key: "tealOrange", label: "Teal & orange" },
  { key: "faded", label: "Faded film" },
  { key: "bleach", label: "Bleach bypass" },
  { key: "crossProcess", label: "Cross process" },
  { key: "noir", label: "Film noir" },
  { key: "vintage", label: "Vintage print" },
];

export const PHOTO_FILTERS: { label: string; color: string }[] = [
  { label: "Warming (85)", color: "#ec8a00" },
  { label: "Warming (LBA)", color: "#fa9600" },
  { label: "Warming (81)", color: "#ebb113" },
  { label: "Cooling (80)", color: "#006dff" },
  { label: "Cooling (LBB)", color: "#005dff" },
  { label: "Cooling (82)", color: "#00b5ff" },
  { label: "Red", color: "#ea1a1a" },
  { label: "Orange", color: "#f28426" },
  { label: "Yellow", color: "#f9e31c" },
  { label: "Green", color: "#19c919" },
  { label: "Cyan", color: "#1dcbea" },
  { label: "Blue", color: "#1d35ea" },
  { label: "Violet", color: "#9b1dea" },
  { label: "Magenta", color: "#e31de3" },
  { label: "Sepia", color: "#ac7a33" },
  { label: "Underwater", color: "#00c1b1" },
];

/** Black & White presets: reds, yellows, greens, cyans, blues, magentas. */
export const BW_PRESETS: { label: string; values: [number, number, number, number, number, number] }[] = [
  { label: "Default", values: [40, 60, 40, 60, 20, 80] },
  { label: "Blue filter", values: [0, 0, 0, 100, 100, 100] },
  { label: "Green filter", values: [40, 100, 100, 70, 0, 40] },
  { label: "High contrast blue", values: [-20, -40, 0, 150, 150, 120] },
  { label: "High contrast red", values: [120, 120, -10, -50, -50, 120] },
  { label: "Infrared", values: [-40, 235, 144, -68, -3, -107] },
  { label: "Maximum black", values: [0, 0, 0, 0, 0, 0] },
  { label: "Maximum white", values: [100, 100, 100, 100, 100, 100] },
  { label: "Neutral density", values: [128, 128, 100, 100, 128, 100] },
  { label: "Red filter", values: [120, 110, -10, -50, -50, 120] },
  { label: "Yellow filter", values: [120, 110, 40, -30, 0, 70] },
];

export const createAdjustment = (kind: AdjustmentKind): Adjustment => {
  switch (kind) {
    case "solidColor":
      return { kind, color: "#3b82f6" };
    case "gradientFill":
      return { kind, gradient: gradientPreset("bw"), style: "linear", angle: 90, scale: 100, reverse: false };
    case "patternFill":
      return { kind, pattern: { ...DEFAULT_PATTERN } };
    case "brightnessContrast":
      return { kind, brightness: 0, contrast: 0, legacy: false };
    case "levels":
      return { kind, rgb: { ...LEVELS_IDENTITY }, red: { ...LEVELS_IDENTITY }, green: { ...LEVELS_IDENTITY }, blue: { ...LEVELS_IDENTITY } };
    case "curves":
      return {
        kind,
        rgb: CURVE_IDENTITY.map((p) => [...p] as CurvePoint),
        red: CURVE_IDENTITY.map((p) => [...p] as CurvePoint),
        green: CURVE_IDENTITY.map((p) => [...p] as CurvePoint),
        blue: CURVE_IDENTITY.map((p) => [...p] as CurvePoint),
      };
    case "exposure":
      return { kind, exposure: 0, offset: 0, gamma: 1 };
    case "vibrance":
      return { kind, vibrance: 0, saturation: 0 };
    case "hueSaturation":
      return { kind, hue: 0, saturation: 0, lightness: 0, colorize: false };
    case "colorBalance":
      return { kind, shadows: [...ZERO_TONE], midtones: [...ZERO_TONE], highlights: [...ZERO_TONE], preserveLuminosity: true };
    case "blackWhite":
      return { kind, reds: 40, yellows: 60, greens: 40, cyans: 60, blues: 20, magentas: 80, tint: false, tintColor: "#e1d3b3" };
    case "photoFilter":
      return { kind, color: "#ec8a00", density: 25, preserveLuminosity: true };
    case "channelMixer":
      return { kind, red: [100, 0, 0, 0], green: [0, 100, 0, 0], blue: [0, 0, 100, 0], monochrome: false };
    case "colorLookup":
      return { kind, look: "warm", strength: 100 };
    case "invert":
      return { kind };
    case "posterize":
      return { kind, levels: 4 };
    case "threshold":
      return { kind, level: 128 };
    case "gradientMap":
      return { kind, gradient: gradientPreset("bw"), reverse: false };
    case "selectiveColor":
      return { kind, ranges: zeroRanges(), relative: true };
    case "shadowsHighlights":
      return {
        kind,
        shadows: 35,
        highlights: 0,
        shadowTone: 50,
        highlightTone: 50,
        shadowRadius: 8,
        highlightRadius: 8,
        colorCorrection: 20,
        midtoneContrast: 0,
      };
    case "desaturate":
      return { kind };
    case "replaceColor":
      return { kind, color: "#e11d48", fuzziness: 40, hue: 0, saturation: 0, lightness: 0 };
    case "equalize":
      // Identity until sampled from the layers beneath.
      return { kind, lut: Array.from({ length: 64 }, (_, i) => Math.round((i / 63) * 255)) };
    case "hdrToning":
      return { kind, detail: 30, radius: 4, exposure: 0, gamma: 1, shadow: 0, highlight: 0, vibrance: 0, saturation: 20 };
  }
};

export const HUE_RANGES: { key: HueRange; label: string }[] = [
  { key: "reds", label: "Reds" },
  { key: "yellows", label: "Yellows" },
  { key: "greens", label: "Greens" },
  { key: "cyans", label: "Cyans" },
  { key: "blues", label: "Blues" },
  { key: "magentas", label: "Magentas" },
];

/** Photoshop's Hue/Saturation presets. */
export const HUE_SAT_PRESETS: { label: string; value: Partial<Extract<Adjustment, { kind: "hueSaturation" }>> }[] = [
  { label: "Default", value: { hue: 0, saturation: 0, lightness: 0, colorize: false, ranges: undefined } },
  { label: "Cyanotype", value: { hue: 200, saturation: 25, lightness: 0, colorize: true, ranges: undefined } },
  { label: "Increase saturation more", value: { hue: 0, saturation: 30, lightness: 0, colorize: false, ranges: undefined } },
  { label: "Increase saturation", value: { hue: 0, saturation: 15, lightness: 0, colorize: false, ranges: undefined } },
  { label: "Old style", value: { hue: 0, saturation: -40, lightness: 0, colorize: false, ranges: { yellows: { hue: 0, saturation: 20, lightness: 0 }, reds: { hue: 0, saturation: 15, lightness: 0 } } } },
  { label: "Red boost", value: { hue: 0, saturation: 0, lightness: 0, colorize: false, ranges: { reds: { hue: 0, saturation: 40, lightness: 0 } } } },
  { label: "Sepia", value: { hue: 35, saturation: 25, lightness: 0, colorize: true, ranges: undefined } },
  { label: "Strong saturation", value: { hue: 0, saturation: 50, lightness: 0, colorize: false, ranges: undefined } },
  { label: "Yellow boost", value: { hue: 0, saturation: 0, lightness: 0, colorize: false, ranges: { yellows: { hue: 0, saturation: 50, lightness: 0 } } } },
];

/* -------------------------------------------------------------------------
 * Tone maths (all 0–1 in, 0–1 out)
 * ---------------------------------------------------------------------- */

export const levelsFn = (l: LevelsChannel) => (x: number): number => {
  const span = Math.max(1, l.inWhite - l.inBlack);
  const v = clamp((x * 255 - l.inBlack) / span);
  const gamma = Math.min(Math.max(l.gamma, 0.1), 9.99);
  const g = Math.pow(v, 1 / gamma);
  return clamp((l.outBlack + g * (l.outWhite - l.outBlack)) / 255);
};

/**
 * A natural cubic spline through the curve points, like Photoshop's Curves,
 * flat beyond the end points and clamped to the range.
 */
export const curveFn = (points: CurvePoint[]) => {
  const pts = [...points]
    .filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .sort((a, b) => a[0] - b[0])
    .filter((p, i, all) => i === 0 || p[0] > all[i - 1][0]);
  if (pts.length < 2) return (x: number) => x;
  const xs = pts.map((p) => p[0] / 255);
  const ys = pts.map((p) => p[1] / 255);
  const n = xs.length;
  // Second derivatives (natural spline: zero at the ends).
  const m = new Array<number>(n).fill(0);
  if (n > 2) {
    const a: number[] = [];
    const b: number[] = [];
    const c: number[] = [];
    const d: number[] = [];
    for (let i = 1; i < n - 1; i++) {
      const h0 = xs[i] - xs[i - 1];
      const h1 = xs[i + 1] - xs[i];
      a.push(h0);
      b.push(2 * (h0 + h1));
      c.push(h1);
      d.push(6 * ((ys[i + 1] - ys[i]) / h1 - (ys[i] - ys[i - 1]) / h0));
    }
    // Thomas algorithm.
    for (let i = 1; i < b.length; i++) {
      const w = a[i] / b[i - 1];
      b[i] -= w * c[i - 1];
      d[i] -= w * d[i - 1];
    }
    const sol = new Array<number>(b.length).fill(0);
    for (let i = b.length - 1; i >= 0; i--) sol[i] = (d[i] - (i < b.length - 1 ? c[i] * sol[i + 1] : 0)) / b[i];
    for (let i = 0; i < sol.length; i++) m[i + 1] = sol[i];
  }
  return (x: number): number => {
    if (x <= xs[0]) return clamp(ys[0]);
    if (x >= xs[n - 1]) return clamp(ys[n - 1]);
    let i = 0;
    while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i];
    const t = (x - xs[i]) / h;
    const y =
      (1 - t) * ys[i] +
      t * ys[i + 1] +
      ((h * h) / 6) * ((Math.pow(1 - t, 3) - (1 - t)) * m[i] + (Math.pow(t, 3) - t) * m[i + 1]);
    return clamp(y);
  };
};

const srgbToLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const linearToSrgb = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);

/** Photoshop's Exposure works in linear light. */
export const exposureFn = (exposure: number, offset: number, gamma: number) => (x: number): number => {
  const lin = srgbToLinear(x) * Math.pow(2, exposure) + offset;
  const g = Math.min(Math.max(gamma, 0.01), 9.99);
  return clamp(linearToSrgb(Math.pow(clamp(lin), 1 / g)));
};

export const brightnessContrastFn = (brightness: number, contrast: number, legacy: boolean) => (x: number): number => {
  if (legacy) {
    const v = x + brightness / 255;
    return clamp((v - 0.5) * (1 + contrast / 100) + 0.5);
  }
  // Modern mode keeps black and white anchored, like Photoshop's.
  const b = Math.pow(clamp(x), Math.pow(2, -brightness / 100));
  const p = Math.max(0.05, 1 + (contrast / 100) * 1.2);
  return clamp(b < 0.5 ? 0.5 * Math.pow(2 * b, p) : 1 - 0.5 * Math.pow(2 * (1 - b), p));
};

/** Tonal weights used by Color Balance (as in GIMP's implementation). */
const toneWeights = (x: number): [number, number, number] => {
  const a = 0.25;
  const b = 0.333;
  const scale = 0.7;
  const shadows = clamp((x - b) / -a + 0.5) * scale;
  const midtones = clamp((x - b) / a + 0.5) * clamp((x + b - 1) / -a + 0.5) * scale;
  const highlights = clamp((x + b - 1) / a + 0.5) * scale;
  return [shadows, midtones, highlights];
};

export const colorBalanceFn = (sh: ColorBalanceTone, mid: ColorBalanceTone, hi: ColorBalanceTone, channel: 0 | 1 | 2) =>
  (x: number): number => {
    const [ws, wm, wh] = toneWeights(x);
    return clamp(x + (ws * sh[channel] + wm * mid[channel] + wh * hi[channel]) / 100);
  };

export const shadowsHighlightsFn = (shadows: number, highlights: number, midtoneContrast: number) => (x: number): number => {
  let y = x + (shadows / 100) * 2.7 * x * (1 - x) * (1 - x);
  y = y - (highlights / 100) * 2.7 * (1 - y) * y * y;
  const c = midtoneContrast / 100;
  y = y + c * (y - 0.5) * (1 - Math.abs(2 * y - 1)) * 1.2;
  return clamp(y);
};

const hslToRgb = (h: number, s: number, l: number): [number, number, number] => {
  const hue = (((h % 360) + 360) % 360) / 360;
  if (s <= 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [f(hue + 1 / 3), f(hue), f(hue - 1 / 3)];
};

const rgbToHsl = (r: number, g: number, b: number): [number, number, number] => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
};

const lightnessFn = (lightness: number) => (x: number) =>
  lightness >= 0 ? x + (1 - x) * (lightness / 100) : x * (1 + lightness / 100);

/**
 * Black & White's six hue sliders, fitted to one set of channel weights by
 * least squares over the six pure hues. Each slider still moves the grey of
 * its own hue, as in Photoshop.
 */
export const blackWhiteWeights = (v: [number, number, number, number, number, number]): [number, number, number] => {
  // Pure red, yellow, green, cyan, blue, magenta.
  const A = [
    [1, 0, 0],
    [1, 1, 0],
    [0, 1, 0],
    [0, 1, 1],
    [0, 0, 1],
    [1, 0, 1],
  ];
  // Target greys: the slider value scales that hue's own luminance.
  const lum = A.map((row) => row[0] * LUMA[0] + row[1] * LUMA[1] + row[2] * LUMA[2]);
  const defaults = [40, 60, 40, 60, 20, 80];
  const t = v.map((val, i) => (lum[i] * val) / defaults[i]);
  // Normal equations (AᵀA) w = Aᵀt for a 3×3 system.
  const AtA = [0, 1, 2].map((i) => [0, 1, 2].map((j) => A.reduce((s, row) => s + row[i] * row[j], 0)));
  const Atb = [0, 1, 2].map((i) => A.reduce((s, row, k) => s + row[i] * t[k], 0));
  const det = (m: number[][]) =>
    m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) -
    m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) +
    m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
  const D = det(AtA);
  const col = (k: number) => AtA.map((row, i) => row.map((val, j) => (j === k ? Atb[i] : val)));
  return [det(col(0)) / D, det(col(1)) / D, det(col(2)) / D];
};

const saturationMatrix = (s: number): Matrix => {
  const [lr, lg, lb] = [0.2126, 0.7152, 0.0722];
  return [
    lr + (1 - lr) * s, lg - lg * s, lb - lb * s, 0, 0,
    lr - lr * s, lg + (1 - lg) * s, lb - lb * s, 0, 0,
    lr - lr * s, lg - lg * s, lb + (1 - lb) * s, 0, 0,
    0, 0, 0, 1, 0,
  ];
};

const diag = (r: number, g: number, b: number, o: [number, number, number] = [0, 0, 0]): Matrix => [
  r, 0, 0, 0, o[0], 0, g, 0, 0, o[1], 0, 0, b, 0, o[2], 0, 0, 0, 1, 0,
];

/* -------------------------------------------------------------------------
 * Compiling an adjustment to filter primitives
 * ---------------------------------------------------------------------- */

/** max(r,g,b) − min(r,g,b), as an opaque grey image. */
const chroma = (fg: FilterGraph, src: string): string => {
  const r = fg.channel(src, 0);
  const g = fg.channel(src, 1);
  const b = fg.channel(src, 2);
  const max = fg.blend(fg.blend(r, g, "lighten"), b, "lighten");
  const min = fg.blend(fg.blend(r, g, "darken"), b, "darken");
  return fg.sub(max, min);
};

/** Per-pixel weight (opaque grey) of a Selective Color range. */
const rangeWeight = (fg: FilterGraph, src: string, range: SelectiveRange, ch: { r: string; g: string; b: string }): string => {
  const { r, g, b } = ch;
  const max = (a: string, c: string) => fg.blend(a, c, "lighten");
  const min = (a: string, c: string) => fg.blend(a, c, "darken");
  switch (range) {
    case "reds":
      return fg.sub(r, max(g, b));
    case "greens":
      return fg.sub(g, max(r, b));
    case "blues":
      return fg.sub(b, max(r, g));
    case "yellows":
      return fg.sub(min(r, g), b);
    case "cyans":
      return fg.sub(min(g, b), r);
    case "magentas":
      return fg.sub(min(r, b), g);
    case "whites": {
      // How far the darkest channel is above mid grey, doubled.
      const lo = min(min(r, g), b);
      return fg.transfer(lo, { r: { type: "linear", slope: 2, intercept: -1 }, g: { type: "linear", slope: 2, intercept: -1 }, b: { type: "linear", slope: 2, intercept: -1 } });
    }
    case "blacks": {
      const hi = max(max(r, g), b);
      return fg.transfer(hi, { r: { type: "linear", slope: -2, intercept: 1 }, g: { type: "linear", slope: -2, intercept: 1 }, b: { type: "linear", slope: -2, intercept: 1 } });
    }
    case "neutrals":
      // Low chroma reads as neutral.
      return fg.invert(chroma(fg, src));
  }
};

const selectiveColor = (fg: FilterGraph, src: string, adj: Extract<Adjustment, { kind: "selectiveColor" }>): string => {
  const active = SELECTIVE_RANGES.filter((r) => adj.ranges[r.key]?.some((v) => v !== 0));
  if (active.length === 0) return src;
  const ch = { r: fg.channel(src, 0), g: fg.channel(src, 1), b: fg.channel(src, 2) };
  // Collect the darkening (+cyan/magenta/yellow/black) and lightening parts
  // separately, since filter images cannot hold negative values.
  let darken: string | null = null;
  let lighten: string | null = null;
  for (const range of active) {
    const [c, m, y, k] = adj.ranges[range.key].map((v) => v / 100);
    const w = rangeWeight(fg, src, range.key, ch);
    const d = [c + k, m + k, y + k];
    const pos = d.map((v) => Math.max(0, v));
    const neg = d.map((v) => Math.max(0, -v));
    if (pos.some((v) => v > 0)) {
      const img = fg.matrix(w, [pos[0], 0, 0, 0, 0, 0, pos[1], 0, 0, 0, 0, 0, pos[2], 0, 0, 0, 0, 0, 0, 1]);
      darken = darken ? fg.add(darken, img) : img;
    }
    if (neg.some((v) => v > 0)) {
      const img = fg.matrix(w, [neg[0], 0, 0, 0, 0, 0, neg[1], 0, 0, 0, 0, 0, neg[2], 0, 0, 0, 0, 0, 0, 1]);
      lighten = lighten ? fg.add(lighten, img) : img;
    }
  }
  // Relative mode scales by the ink already there (1 − channel), as
  // Photoshop scales by the existing CMY amount.
  const inverse = adj.relative ? fg.invert(src) : null;
  const scaled = (img: string) => (inverse ? fg.arithmetic(img, inverse, 1, 0, 0, 0) : img);
  let out = src;
  if (darken) out = fg.sub(out, scaled(darken));
  if (lighten) out = fg.add(out, scaled(lighten));
  return out;
};

/** The colour matrices and curves behind each Color Lookup look. */
const lookup = (fg: FilterGraph, src: string, look: string): string => {
  switch (look) {
    case "warm":
      return fg.tones(fg.matrix(src, diag(1.06, 1.0, 0.88, [0.02, 0.01, 0])), (x) => x, (x) => x, (x) => x * 0.95 + 0.02);
    case "cool":
      return fg.tones(fg.matrix(src, diag(0.9, 1.0, 1.08, [0, 0.01, 0.03])), (x) => x * 0.96, (x) => x, (x) => x);
    case "tealOrange": {
      // Push shadows to teal, skin tones and highlights to orange.
      const s = fg.saturate(src, 1.15);
      return fg.tones(s, (x) => clamp(x + 0.12 * (x - 0.35)), (x) => x, (x) => clamp(x + 0.1 * (0.55 - x)));
    }
    case "faded":
      return fg.tone(fg.saturate(src, 0.75), (x) => 0.1 + x * 0.82);
    case "bleach": {
      const grey = fg.luma(src);
      const mixed = fg.mixConst(src, grey, 0.55);
      return fg.tone(mixed, brightnessContrastFn(0, 45, false));
    }
    case "crossProcess":
      return fg.tones(src, curveFn([[0, 0], [64, 40], [192, 225], [255, 255]]), curveFn([[0, 0], [64, 70], [192, 210], [255, 255]]), (x) => 0.12 + x * 0.76);
    case "noir":
      return fg.tone(fg.luma(src), brightnessContrastFn(-10, 70, false));
    case "vintage":
      return fg.tones(fg.saturate(src, 0.7), (x) => 0.08 + x * 0.9, (x) => 0.05 + x * 0.85, (x) => 0.12 + x * 0.65);
    default:
      return src;
  }
};

/**
 * Append the primitives for `adj` to `fg`, reading from `src`. Returns the
 * name of the adjusted result (or `src` itself when nothing changes).
 */
export const compileAdjustment = (fg: FilterGraph, src: string, adj: Adjustment): string => {
  switch (adj.kind) {
    case "solidColor":
    case "gradientFill":
    case "patternFill":
      return src;
    case "brightnessContrast":
      if (adj.brightness === 0 && adj.contrast === 0) return src;
      return fg.tone(src, brightnessContrastFn(adj.brightness, adj.contrast, adj.legacy));
    case "levels": {
      const master = levelsFn(adj.rgb);
      const per = (c: LevelsChannel) => {
        const f = levelsFn(c);
        return (x: number) => master(f(x));
      };
      return fg.tones(src, per(adj.red), per(adj.green), per(adj.blue));
    }
    case "curves": {
      const master = curveFn(adj.rgb);
      const per = (pts: CurvePoint[]) => {
        const f = curveFn(pts);
        return (x: number) => master(f(x));
      };
      return fg.tones(src, per(adj.red), per(adj.green), per(adj.blue));
    }
    case "exposure":
      return fg.tone(src, exposureFn(adj.exposure, adj.offset, adj.gamma));
    case "vibrance": {
      let out = src;
      if (adj.vibrance !== 0) {
        // Vibrance boosts muted colours most: mix in a saturated copy where
        // the pixel's own chroma is low.
        const boosted = fg.saturate(src, 1 + (adj.vibrance / 100) * 1.4);
        const c = chroma(fg, src);
        const weight = fg.matrix(c, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1.2, 0, 0, 0, 1]);
        out = fg.mix(boosted, src, weight);
      }
      if (adj.saturation !== 0) out = fg.matrix(out, saturationMatrix(1 + adj.saturation / 100));
      return out;
    }
    case "hueSaturation": {
      if (adj.colorize) {
        const grey = fg.luma(src);
        const sat = clamp(adj.saturation / 100 + (adj.saturation === 0 ? 0.25 : 0));
        const light = lightnessFn(adj.lightness);
        const at = (c: 0 | 1 | 2) => (x: number) => hslToRgb(adj.hue, sat, light(x))[c];
        const out = fg.tones(grey, at(0), at(1), at(2));
        return fg.composite(out, src, "in");
      }
      let out = hslShift(fg, src, adj);
      // Each colour range is edited on its own and blended in where the
      // pixel belongs to that range, fading through the neighbouring hues.
      const ranges = HUE_RANGES.filter((r) => {
        const v = adj.ranges?.[r.key];
        return v && (v.hue !== 0 || v.saturation !== 0 || v.lightness !== 0);
      });
      if (ranges.length) {
        // Judge the hue on a saturation-boosted copy, so a muted red still
        // counts as red — membership follows hue, not intensity.
        const boosted = fg.saturate(src, 2);
        const ch = { r: fg.channel(boosted, 0), g: fg.channel(boosted, 1), b: fg.channel(boosted, 2) };
        for (const r of ranges) {
          const v = adj.ranges![r.key]!;
          const member = hueMembership(fg, boosted, r.key, ch);
          // Partial members get a proportionally smaller shift, as in
          // Photoshop, built from steps at most 30° apart so blending two
          // neighbouring steps never muddies the colour.
          const steps = Math.min(Math.max(Math.ceil(Math.abs(v.hue) / 30), 1), 6);
          const base = out;
          for (let k = 1; k <= steps; k++) {
            const f = k / steps;
            const edited = hslShift(fg, base, { hue: v.hue * f, saturation: v.saturation * f, lightness: v.lightness * f });
            const band = fg.transfer(member, { a: { type: "linear", slope: steps, intercept: -(k - 1) } });
            out = fg.mix(edited, out, band);
          }
        }
      }
      return out;
    }
    case "colorBalance": {
      const { shadows: s, midtones: m, highlights: h } = adj;
      if ([...s, ...m, ...h].every((v) => v === 0)) return src;
      const out = fg.tones(src, colorBalanceFn(s, m, h, 0), colorBalanceFn(s, m, h, 1), colorBalanceFn(s, m, h, 2));
      return adj.preserveLuminosity ? fg.composite(fg.preserveLuminosity(src, out), src, "in") : out;
    }
    case "blackWhite": {
      const grey = blackWhite(fg, src, [adj.reds, adj.yellows, adj.greens, adj.cyans, adj.blues, adj.magentas]);
      if (!adj.tint) return grey;
      const [r, g, b] = hexToRgb(adj.tintColor);
      const [hue, sat] = rgbToHsl(r, g, b);
      const at = (c: 0 | 1 | 2) => (x: number) => hslToRgb(hue, sat, x)[c];
      return fg.tones(grey, at(0), at(1), at(2));
    }
    case "photoFilter": {
      const d = clamp(adj.density / 100);
      const [r, g, b] = hexToRgb(adj.color);
      const out = fg.matrix(src, diag(1 - d + d * r, 1 - d + d * g, 1 - d + d * b));
      return adj.preserveLuminosity ? fg.composite(fg.preserveLuminosity(src, out), src, "in") : out;
    }
    case "channelMixer": {
      const row = (r: MixerRow) => [r[0] / 100, r[1] / 100, r[2] / 100, 0, r[3] / 100];
      const rows = adj.monochrome ? [adj.red, adj.red, adj.red] : [adj.red, adj.green, adj.blue];
      return fg.matrix(src, [...row(rows[0]), ...row(rows[1]), ...row(rows[2]), 0, 0, 0, 1, 0]);
    }
    case "colorLookup": {
      const out = adj.look === "custom" && adj.custom ? customLook(fg, src, adj.custom) : lookup(fg, src, adj.look);
      const t = clamp(adj.strength / 100);
      return t >= 1 ? out : fg.mixConst(out, src, t);
    }
    case "invert":
      return fg.invert(src);
    case "posterize": {
      const n = Math.min(Math.max(Math.round(adj.levels), 2), 255);
      const values = Array.from({ length: n }, (_, i) => String(Math.round((i / (n - 1)) * 10000) / 10000)).join(" ");
      return fg.transfer(src, { r: { type: "discrete", values }, g: { type: "discrete", values }, b: { type: "discrete", values } });
    }
    case "threshold": {
      const level = Math.min(Math.max(Math.round(adj.level), 1), 255);
      const values = Array.from({ length: 256 }, (_, i) => (i < level ? "0" : "1")).join(" ");
      const grey = fg.grey(src);
      return fg.transfer(grey, { r: { type: "discrete", values }, g: { type: "discrete", values }, b: { type: "discrete", values } });
    }
    case "gradientMap": {
      const gr: Gradient = adj.reverse ? reverseGradient(adj.gradient) : adj.gradient;
      const grey = fg.grey(src);
      const at = (c: 0 | 1 | 2) => (x: number) => sampleGradient(gr, x)[c];
      return fg.tones(grey, at(0), at(1), at(2));
    }
    case "selectiveColor":
      return fg.composite(selectiveColor(fg, src, adj), src, "in");
    case "shadowsHighlights":
      return shadowsHighlights(fg, src, adj);
    case "desaturate":
      return fg.grey(src);
    case "replaceColor": {
      if (adj.hue === 0 && adj.saturation === 0 && adj.lightness === 0) return src;
      const edited = hslShift(fg, src, adj);
      // How close each pixel is to the chosen colour: summed channel
      // distance, faded out over the Fuzziness range.
      const target = fg.flood(adj.color, 1);
      const near = fg.composite(target, src, "in");
      const dist = fg.add(fg.sub(src, near), fg.sub(near, src));
      const sum = fg.matrix(dist, [1 / 3, 1 / 3, 1 / 3, 0, 0, 1 / 3, 1 / 3, 1 / 3, 0, 0, 1 / 3, 1 / 3, 1 / 3, 0, 0, 0, 0, 0, 0, 1]);
      const reach = Math.max(adj.fuzziness, 1) / 255;
      const mask = fg.greyToAlpha(sum, (x) => clamp(1 - x / reach));
      return fg.composite(fg.mix(edited, src, mask), src, "in");
    }
    case "equalize": {
      const lut = adj.lut.length >= 2 ? adj.lut : [0, 255];
      const fn = (x: number) => {
        const p = x * (lut.length - 1);
        const i = Math.min(Math.floor(p), lut.length - 2);
        return (lut[i] + (lut[i + 1] - lut[i]) * (p - i)) / 255;
      };
      return fg.tone(src, fn);
    }
    case "hdrToning": {
      let out = src;
      if (adj.detail > 0 && adj.radius > 0) {
        // Local contrast: push each pixel away from its blurred surroundings.
        const soft = fg.blur(src, adj.radius * PX_PER_MM, "duplicate");
        const k = adj.detail / 100;
        const up = fg.scale(fg.sub(src, soft), k);
        const down = fg.scale(fg.sub(soft, src), k);
        out = fg.sub(fg.add(src, up), down);
      }
      if (adj.exposure !== 0 || adj.gamma !== 1) out = fg.tone(out, exposureFn(adj.exposure, 0, adj.gamma));
      // Signed: positive lifts shadows / holds back highlights, negative the reverse.
      if (adj.shadow !== 0 || adj.highlight !== 0) out = fg.tone(out, shadowsHighlightsFn(adj.shadow, adj.highlight, 0));
      out = compileAdjustment(fg, out, { kind: "vibrance", vibrance: adj.vibrance, saturation: adj.saturation });
      return fg.composite(out, src, "in");
    }
  }
};

/**
 * Hue rotation about the grey axis with equal channel weights. Unlike the
 * browser's luminance-preserving hue-rotate (which turns red into a dark
 * green), this maps red → green → blue exactly at 120° steps, as
 * Photoshop's HSL-based Hue slider does.
 */
export const hueMatrix = (deg: number): Matrix => {
  const t = (deg * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t) / Math.sqrt(3);
  const k = (1 - c) / 3;
  return [
    c + k, k - s, k + s, 0, 0,
    k + s, c + k, k - s, 0, 0,
    k - s, k + s, c + k, 0, 0,
    0, 0, 0, 1, 0,
  ];
};

/** The two hue ranges either side of each one. */
const NEIGHBOURS: Record<HueRange, [HueRange, HueRange]> = {
  reds: ["magentas", "yellows"],
  yellows: ["reds", "greens"],
  greens: ["yellows", "cyans"],
  cyans: ["greens", "blues"],
  blues: ["cyans", "magentas"],
  magentas: ["blues", "reds"],
};

/**
 * How much a pixel belongs to a Hue/Saturation range, as an alpha mask.
 * Like Photoshop's default ranges, a fully saturated colour is fully in
 * within 15° of the range's centre, half in at 30° and out by 45°: the
 * range's own weight minus a third of its neighbours', times 1.5.
 */
const hueMembership = (fg: FilterGraph, boosted: string, range: HueRange, ch: { r: string; g: string; b: string }): string => {
  const src = boosted;
  const own = rangeWeight(fg, src, range, ch);
  const [a, b] = NEIGHBOURS[range];
  const side = fg.scale(fg.add(rangeWeight(fg, src, a, ch), rangeWeight(fg, src, b, ch)), 1 / 3);
  return fg.greyToAlpha(fg.sub(own, side), (x) => clamp(x * 1.5));
};

/** Hue, saturation and lightness shifts, in Photoshop's order. */
const hslShift = (fg: FilterGraph, src: string, v: HslShift): string => {
  let out = src;
  if (v.hue !== 0) out = fg.matrix(out, hueMatrix(v.hue));
  if (v.saturation !== 0) out = fg.matrix(out, saturationMatrix(1 + v.saturation / 100));
  if (v.lightness !== 0) out = fg.tone(out, lightnessFn(v.lightness));
  return out;
};

/**
 * Photoshop's Black & White formula. With the channels sorted
 * max ≥ mid ≥ min, grey = min + (mid − min)·secondary + (max − mid)·primary,
 * where "primary" is the slider for the largest channel's hue (Reds, Greens
 * or Blues) and "secondary" the slider for the two largest mixed (Yellows,
 * Cyans or Magentas). The six range weights below are exactly those
 * differences, zero outside their sector.
 */
const blackWhite = (fg: FilterGraph, src: string, v: [number, number, number, number, number, number]): string => {
  const ch = { r: fg.channel(src, 0), g: fg.channel(src, 1), b: fg.channel(src, 2) };
  const order: HueRange[] = ["reds", "yellows", "greens", "cyans", "blues", "magentas"];
  let out = fg.blend(fg.blend(ch.r, ch.g, "darken"), ch.b, "darken");
  const negatives: string[] = [];
  order.forEach((range, i) => {
    const w = v[i] / 100;
    if (w === 0) return;
    const weight = rangeWeight(fg, src, range, ch);
    const scaled = fg.scale(weight, Math.abs(w));
    if (w > 0) out = fg.add(out, scaled);
    else negatives.push(scaled);
  });
  for (const n of negatives) out = fg.sub(out, n);
  return fg.composite(out, src, "in");
};

/**
 * Local Shadows/Highlights: a blurred luminance decides which areas are in
 * shadow or highlight (the Radius), the Tone sets how far into the midtones
 * that reaches, and the Amount how strongly they are lifted or held back.
 */
const shadowsHighlights = (fg: FilterGraph, src: string, adj: Extract<Adjustment, { kind: "shadowsHighlights" }>): string => {
  let out = src;
  const lum = fg.luma(src);
  const cc = (adj.colorCorrection ?? 20) / 100;
  const area = (radiusMm: number) => (radiusMm > 0 ? fg.blur(lum, radiusMm * PX_PER_MM, "duplicate") : lum);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  if (adj.shadows > 0) {
    const tone = Math.max(adj.shadowTone ?? 50, 1) / 100;
    const amount = adj.shadows / 100;
    const mask = fg.greyToAlpha(area(adj.shadowRadius ?? 8), (x) => amount * smooth(clamp(1 - x / tone)));
    let lifted = fg.tone(out, (x) => Math.pow(x, 0.42));
    if (cc !== 0) lifted = fg.matrix(lifted, saturationMatrix(1 + cc));
    out = fg.mix(lifted, out, mask);
  }
  if (adj.highlights > 0) {
    const tone = Math.max(adj.highlightTone ?? 50, 1) / 100;
    const amount = adj.highlights / 100;
    const mask = fg.greyToAlpha(area(adj.highlightRadius ?? 8), (x) => amount * smooth(clamp((x - (1 - tone)) / tone)));
    let held = fg.tone(out, (x) => Math.pow(x, 2.2));
    if (cc !== 0) held = fg.matrix(held, saturationMatrix(1 + cc));
    out = fg.mix(held, out, mask);
  }
  if (adj.midtoneContrast !== 0) out = fg.tone(out, shadowsHighlightsFn(0, 0, adj.midtoneContrast));
  return out === src ? src : fg.composite(out, src, "in");
};

/** A loaded .cube look: its fitted matrix, then its per-channel curves. */
const customLook = (fg: FilterGraph, src: string, look: CustomLook): string => {
  const m = look.matrix;
  const matrixed = fg.matrix(src, [m[0], m[1], m[2], 0, m[3], m[4], m[5], m[6], 0, m[7], m[8], m[9], m[10], 0, m[11], 0, 0, 0, 1, 0]);
  const spec = (c: number[]) => ({ type: "table" as const, values: c.map((v) => String(Math.round(clamp(v) * 10000) / 10000)).join(" ") });
  return fg.transfer(matrixed, { r: spec(look.curves[0]), g: spec(look.curves[1]), b: spec(look.curves[2]) });
};

/* -------------------------------------------------------------------------
 * Whole filters
 * ---------------------------------------------------------------------- */

/**
 * The `<filter>` an adjustment layer applies to the layers beneath it.
 * `width`/`height` are the label's size in mm; the filter works in CSS px of
 * the label box. The layer's own opacity, blend mode and mask decide how
 * much of the adjusted result shows through.
 */
export const adjustmentFilter = (
  id: string,
  el: AdjustmentElement,
  width: number,
  height: number
): string | null => {
  const fg = new FilterGraph();
  let out = compileAdjustment(fg, "SourceGraphic", el.adjustment);
  if (out === "SourceGraphic") return null;
  const mode = el.layerStyle?.blendMode ?? "normal";
  if (mode !== "normal" && mode !== "dissolve" && mode !== "plus-lighter") {
    out = fg.blend(out, "SourceGraphic", mode);
  }
  const opacity = clamp((el.opacity ?? 100) / 100);
  const mask = el.mask?.enabled && el.mask.src ? el.mask : null;
  if (mask) {
    const img = fg.image(mask.src, el.x * PX_PER_MM, el.y * PX_PER_MM, el.width * PX_PER_MM, el.height * PX_PER_MM);
    // The mask's grey becomes how much adjustment shows, scaled by opacity.
    const alpha = fg.matrix(img, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, LUMA[0] * opacity, LUMA[1] * opacity, LUMA[2] * opacity, 0, 0]);
    out = fg.mix(out, "SourceGraphic", alpha);
  } else if (opacity < 1) {
    out = fg.mixConst(out, "SourceGraphic", opacity);
  }
  return filterMarkup(id, fg, { x: 0, y: 0, width: width * PX_PER_MM, height: height * PX_PER_MM });
};

/** How a fill layer paints its box. */
export const fillLayerStyle = (el: AdjustmentElement): CSSProperties | null => {
  const a = el.adjustment;
  switch (a.kind) {
    case "solidColor":
      return { backgroundColor: hex(a.color) };
    case "gradientFill":
      return gradientFillCss(a.gradient, a.style, a.angle, a.scale, a.reverse);
    case "patternFill":
      return {
        backgroundImage: `url("${patternSvg(a.pattern, el.width, el.height, a.pattern.scale)}")`,
        backgroundSize: "100% 100%",
      };
    default:
      return null;
  }
};

/** A short human summary for the Layers panel. */
export const adjustmentLabel = (adj: Adjustment): string => adjustmentDef(adj.kind).label;
