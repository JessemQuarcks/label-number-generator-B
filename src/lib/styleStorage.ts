/**
 * Validation for layer styles and fill/adjustment layers read from storage
 * or an imported file. Everything here ends up inside SVG filter markup or
 * CSS, so every field is coerced to a safe value of the right type.
 */
import type {
  Adjustment,
  AdjustmentKind,
  BlendIf,
  BlendIfRange,
  BlendMode,
  ColorBalanceTone,
  CurvePoint,
  CustomLook,
  GlobalLight,
  Gradient,
  HslShift,
  HueRange,
  GradientStyle,
  LayerStyle,
  LevelsChannel,
  MixerRow,
  PatternKind,
  PatternSpec,
  SelectiveRange,
} from "../types";
import { ADJUSTMENT_DEFS, createAdjustment, HUE_RANGES, LOOKS, SELECTIVE_RANGES } from "./adjustments";
import { DEFAULT_PATTERN, PATTERNS } from "./gradients";
import { BLEND_IF_CHANNELS, BLEND_MODES, CONTOUR_KINDS, DEFAULT_GLOBAL_LIGHT, defaultStyle, MAX_STROKES, STYLE_DEFS, tidyStyle } from "./layerStyle";
import type { StyleKey, StyleOf } from "./layerStyle";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

const n = (v: unknown, fallback: number, lo: number, hi: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : fallback;
const b = (v: unknown, fallback: boolean): boolean => (typeof v === "boolean" ? v : fallback);
const pick = <T extends string>(v: unknown, options: readonly T[], fallback: T): T =>
  typeof v === "string" && (options as readonly string[]).includes(v) ? (v as T) : fallback;
const HEX = /^#[0-9a-f]{6}$/i;
const color = (v: unknown, fallback: string): string => (typeof v === "string" && HEX.test(v) ? v.toLowerCase() : fallback);

const blendMode = (v: unknown, fallback: BlendMode = "normal"): BlendMode => pick(v, BLEND_MODES, fallback);

export const normalizeGradient = (v: unknown, fallback: Gradient): Gradient => {
  if (!isRec(v) || !Array.isArray(v.stops)) return fallback;
  const stops = v.stops
    .slice(0, 32)
    .filter(isRec)
    .map((s) => {
      const opacity = n(s.opacity, 100, 0, 100);
      return { offset: n(s.offset, 0, 0, 1), color: color(s.color, "#000000"), ...(opacity !== 100 ? { opacity } : {}) };
    });
  return stops.length >= 2 ? { stops } : fallback;
};

const GRADIENT_STYLES: GradientStyle[] = ["linear", "radial", "angle", "reflected", "diamond"];

const PATTERN_KINDS = PATTERNS.map((p) => p.kind) as PatternKind[];

export const normalizePattern = (v: unknown): PatternSpec => {
  if (!isRec(v)) return { ...DEFAULT_PATTERN };
  return {
    kind: pick(v.kind, PATTERN_KINDS, DEFAULT_PATTERN.kind),
    foreground: color(v.foreground, DEFAULT_PATTERN.foreground),
    background: v.background === "none" ? "none" : color(v.background, DEFAULT_PATTERN.background),
    scale: n(v.scale, DEFAULT_PATTERN.scale, 0.2, 100),
    angle: n(v.angle, 0, -360, 360),
  };
};

/* -------------------------------------------------------------------------
 * Layer style
 * ---------------------------------------------------------------------- */

export const normalizeOne = <K extends StyleKey>(key: K, v: unknown): StyleOf<K> | undefined => {
  if (!isRec(v)) return undefined;
  const d = defaultStyle(key) as unknown as Rec;
  const out: Rec = {};
  for (const [field, def] of Object.entries(d)) {
    const value = v[field];
    // Saves from before global light keep the angle they were made with.
    if (field === "useGlobalLight") out[field] = b(value, false);
    else if (field === "glossContour" || field === "contour") out[field] = pick(value, CONTOUR_KINDS, "linear");
    else if (typeof def === "boolean") out[field] = b(value, def);
    else if (field === "blendMode" || field === "highlightMode" || field === "shadowMode") out[field] = blendMode(value, def as BlendMode);
    else if (field === "gradient") out[field] = normalizeGradient(value, def as Gradient);
    else if (field === "pattern") out[field] = normalizePattern(value);
    else if (typeof def === "string" && HEX.test(def)) out[field] = color(value, def);
    else if (field === "style" && key === "bevel") out[field] = pick(value, ["inner", "outer", "emboss", "pillow"] as const, "inner");
    else if (field === "style" && key === "gradientOverlay") out[field] = pick(value, GRADIENT_STYLES, "linear");
    else if (field === "style") out[field] = pick(value, ["linear", "radial", "reflected"] as const, "linear");
    else if (field === "direction") out[field] = pick(value, ["up", "down"] as const, "up");
    else if (field === "technique") out[field] = pick(value, ["softer", "precise"] as const, "softer");
    else if (field === "source") out[field] = pick(value, ["edge", "center"] as const, "edge");
    else if (field === "position") out[field] = pick(value, ["outside", "inside", "center"] as const, "outside");
    else if (field === "fill") out[field] = pick(value, ["color", "gradient"] as const, "color");
    else if (typeof def === "number") {
      const range: Record<string, [number, number]> = {
        opacity: [0, 100],
        highlightOpacity: [0, 100],
        shadowOpacity: [0, 100],
        spread: [0, 100],
        angle: [-360, 360],
        altitude: [0, 90],
        depth: [1, 1000],
        scale: [10, 150],
        range: [1, 100],
        noise: [0, 100],
        jitter: [0, 100],
      };
      // A bevel, shadow, glow or satin can be 250 px (about 66 mm) wide, and as far away.
      const wide =
        (key !== "stroke" && field === "size") || ((key === "innerShadow" || key === "dropShadow" || key === "satin") && field === "distance");
      const own: Partial<Record<StyleKey, Record<string, [number, number]>>> = {
        gradientOverlay: { offsetX: [-150, 150], offsetY: [-150, 150] },
        // A pattern can be shrunk to 1% or grown to 1000%, and moved freely.
        patternOverlay: { scale: [1, 1000], offsetX: [-1000, 1000], offsetY: [-1000, 1000] },
      };
      const [lo, hi] = wide ? [0, 67] : own[key]?.[field] ?? range[field] ?? [0, 50];
      out[field] = n(value, def, lo, hi);
    }
  }
  return out as unknown as StyleOf<K>;
};

const normalizeRange = (v: unknown): BlendIfRange | undefined => {
  if (!isRec(v) || !Array.isArray(v.black) || !Array.isArray(v.white)) return undefined;
  // Kept in order: shadows left of highlights, each stop's halves in order.
  const b0 = Math.round(n(v.black[0], 0, 0, 255));
  const b1 = Math.round(n(v.black[1], b0, b0, 255));
  const w1 = Math.round(n(v.white[1], 255, b1, 255));
  const w0 = Math.round(n(v.white[0], w1, b1, w1));
  return { black: [b0, b1], white: [w0, w1] };
};

const normalizeBlendIf = (v: unknown): BlendIf | undefined => {
  if (!isRec(v)) return undefined;
  // Saves from before channels and "Underlying Layer": one grey range.
  if (Array.isArray(v.black)) {
    const layer = normalizeRange(v);
    return layer ? { gray: { layer } } : undefined;
  }
  const out: BlendIf = {};
  for (const { channel } of BLEND_IF_CHANNELS) {
    const pair = v[channel];
    if (!isRec(pair)) continue;
    const layer = normalizeRange(pair.layer);
    const underlying = normalizeRange(pair.underlying);
    if (layer || underlying) out[channel] = { ...(layer ? { layer } : {}), ...(underlying ? { underlying } : {}) };
  }
  return Object.keys(out).length ? out : undefined;
};

/** The design's global light, or undefined when unset or at its default. */
export const normalizeGlobalLight = (v: unknown): GlobalLight | undefined => {
  if (!isRec(v)) return undefined;
  const light = { angle: n(v.angle, DEFAULT_GLOBAL_LIGHT.angle, -360, 360), altitude: n(v.altitude, DEFAULT_GLOBAL_LIGHT.altitude, 0, 90) };
  return light.angle === DEFAULT_GLOBAL_LIGHT.angle && light.altitude === DEFAULT_GLOBAL_LIGHT.altitude ? undefined : light;
};

export const normalizeLayerStyle = (v: unknown): LayerStyle | undefined => {
  if (!isRec(v)) return undefined;
  const out: LayerStyle = {};
  if (v.blendMode !== undefined) out.blendMode = blendMode(v.blendMode);
  if (v.fillOpacity !== undefined) out.fillOpacity = n(v.fillOpacity, 100, 0, 100);
  if (isRec(v.channels)) out.channels = { r: b(v.channels.r, true), g: b(v.channels.g, true), b: b(v.channels.b, true) };
  if (v.knockout !== undefined) out.knockout = pick(v.knockout, ["none", "shallow", "deep"] as const, "none");
  const blendIf = normalizeBlendIf(v.blendIf);
  if (blendIf) out.blendIf = blendIf;
  for (const { key } of STYLE_DEFS) {
    if (key === "stroke") continue;
    const one = normalizeOne(key, v[key]);
    if (one) (out as Rec)[key] = one;
  }
  // Saves from before several strokes kept one, as `stroke`.
  const strokes = (Array.isArray(v.strokes) ? v.strokes : v.stroke !== undefined ? [v.stroke] : [])
    .slice(0, MAX_STROKES)
    .map((st) => normalizeOne("stroke", st))
    .filter((st): st is StyleOf<"stroke"> => !!st);
  if (strokes.length) out.strokes = strokes;
  return tidyStyle(out);
};

/* -------------------------------------------------------------------------
 * Adjustments
 * ---------------------------------------------------------------------- */

const KINDS = ADJUSTMENT_DEFS.map((d) => d.kind) as AdjustmentKind[];

const levels = (v: unknown): LevelsChannel => {
  const r = isRec(v) ? v : {};
  const inBlack = n(r.inBlack, 0, 0, 253);
  const outBlack = n(r.outBlack, 0, 0, 255);
  return {
    inBlack,
    inWhite: n(r.inWhite, 255, inBlack + 2, 255),
    gamma: n(r.gamma, 1, 0.1, 9.99),
    outBlack,
    outWhite: n(r.outWhite, 255, 0, 255),
  };
};

const curve = (v: unknown): CurvePoint[] => {
  if (!Array.isArray(v)) return [[0, 0], [255, 255]];
  const pts = v
    .slice(0, 16)
    .filter((p): p is unknown[] => Array.isArray(p))
    .map((p) => [n(p[0], 0, 0, 255), n(p[1], 0, 0, 255)] as CurvePoint);
  return pts.length >= 2 ? pts : [[0, 0], [255, 255]];
};

const tone = (v: unknown): ColorBalanceTone =>
  Array.isArray(v) ? [n(v[0], 0, -100, 100), n(v[1], 0, -100, 100), n(v[2], 0, -100, 100)] : [0, 0, 0];

const mixer = (v: unknown, fallback: MixerRow): MixerRow =>
  Array.isArray(v)
    ? [n(v[0], fallback[0], -200, 200), n(v[1], fallback[1], -200, 200), n(v[2], fallback[2], -200, 200), n(v[3], 0, -200, 200)]
    : fallback;


export const normalizeAdjustment = (v: unknown): Adjustment | null => {
  if (!isRec(v)) return null;
  const kind = pick(v.kind, KINDS, "solidColor");
  if (v.kind !== kind) return null;
  const d = createAdjustment(kind);
  switch (d.kind) {
    case "solidColor":
      return { kind: d.kind, color: color(v.color, d.color) };
    case "gradientFill":
      return {
        kind: d.kind,
        gradient: normalizeGradient(v.gradient, d.gradient),
        style: pick(v.style, GRADIENT_STYLES, "linear"),
        angle: n(v.angle, d.angle, -360, 360),
        scale: n(v.scale, 100, 10, 150),
        reverse: b(v.reverse, false),
      };
    case "patternFill":
      return { kind: d.kind, pattern: normalizePattern(v.pattern) };
    case "brightnessContrast":
      return {
        kind: d.kind,
        brightness: n(v.brightness, 0, -150, 150),
        contrast: n(v.contrast, 0, -50, 100),
        legacy: b(v.legacy, false),
      };
    case "levels":
      return { kind: d.kind, rgb: levels(v.rgb), red: levels(v.red), green: levels(v.green), blue: levels(v.blue) };
    case "curves":
      return { kind: d.kind, rgb: curve(v.rgb), red: curve(v.red), green: curve(v.green), blue: curve(v.blue) };
    case "exposure":
      return { kind: d.kind, exposure: n(v.exposure, 0, -20, 20), offset: n(v.offset, 0, -0.5, 0.5), gamma: n(v.gamma, 1, 0.01, 9.99) };
    case "vibrance":
      return { kind: d.kind, vibrance: n(v.vibrance, 0, -100, 100), saturation: n(v.saturation, 0, -100, 100) };
    case "hueSaturation": {
      const src = isRec(v.ranges) ? v.ranges : {};
      const ranges: Partial<Record<HueRange, HslShift>> = {};
      for (const { key } of HUE_RANGES) {
        const r = src[key];
        if (isRec(r)) ranges[key] = { hue: n(r.hue, 0, -180, 180), saturation: n(r.saturation, 0, -100, 100), lightness: n(r.lightness, 0, -100, 100) };
      }
      return {
        ...(Object.keys(ranges).length ? { ranges } : {}),
        kind: d.kind,
        // Colorize uses an absolute hue, 0–360.
        hue: n(v.hue, 0, -180, 360),
        saturation: n(v.saturation, 0, -100, 100),
        lightness: n(v.lightness, 0, -100, 100),
        colorize: b(v.colorize, false),
      };
    }
    case "colorBalance":
      return {
        kind: d.kind,
        shadows: tone(v.shadows),
        midtones: tone(v.midtones),
        highlights: tone(v.highlights),
        preserveLuminosity: b(v.preserveLuminosity, true),
      };
    case "blackWhite":
      return {
        kind: d.kind,
        reds: n(v.reds, d.reds, -200, 300),
        yellows: n(v.yellows, d.yellows, -200, 300),
        greens: n(v.greens, d.greens, -200, 300),
        cyans: n(v.cyans, d.cyans, -200, 300),
        blues: n(v.blues, d.blues, -200, 300),
        magentas: n(v.magentas, d.magentas, -200, 300),
        tint: b(v.tint, false),
        tintColor: color(v.tintColor, d.tintColor),
      };
    case "photoFilter":
      return {
        kind: d.kind,
        color: color(v.color, d.color),
        density: n(v.density, d.density, 0, 100),
        preserveLuminosity: b(v.preserveLuminosity, true),
      };
    case "channelMixer":
      return {
        kind: d.kind,
        red: mixer(v.red, d.red),
        green: mixer(v.green, d.green),
        blue: mixer(v.blue, d.blue),
        monochrome: b(v.monochrome, false),
      };
    case "colorLookup":
    {
      const custom = normalizeCustomLook(v.custom);
      const look = pick(v.look, [...LOOKS.map((l) => l.key), ...(custom ? ["custom"] : [])], d.look);
      return { kind: d.kind, look, strength: n(v.strength, 100, 0, 100), ...(custom ? { custom } : {}) };
    }
    case "invert":
      return { kind: d.kind };
    case "posterize":
      return { kind: d.kind, levels: Math.round(n(v.levels, 4, 2, 255)) };
    case "threshold":
      return { kind: d.kind, level: Math.round(n(v.level, 128, 1, 255)) };
    case "gradientMap":
      return { kind: d.kind, gradient: normalizeGradient(v.gradient, d.gradient), reverse: b(v.reverse, false) };
    case "selectiveColor": {
      const src = isRec(v.ranges) ? v.ranges : {};
      const ranges = { ...d.ranges };
      for (const { key } of SELECTIVE_RANGES) {
        const r = src[key];
        if (Array.isArray(r)) {
          ranges[key as SelectiveRange] = [n(r[0], 0, -100, 100), n(r[1], 0, -100, 100), n(r[2], 0, -100, 100), n(r[3], 0, -100, 100)];
        }
      }
      return { kind: d.kind, ranges, relative: b(v.relative, true) };
    }
    case "shadowsHighlights":
      return {
        kind: d.kind,
        shadows: n(v.shadows, d.shadows, 0, 100),
        highlights: n(v.highlights, 0, 0, 100),
        shadowTone: n(v.shadowTone, d.shadowTone ?? 50, 1, 100),
        highlightTone: n(v.highlightTone, d.highlightTone ?? 50, 1, 100),
        shadowRadius: n(v.shadowRadius, d.shadowRadius ?? 8, 0, 100),
        highlightRadius: n(v.highlightRadius, d.highlightRadius ?? 8, 0, 100),
        colorCorrection: n(v.colorCorrection, d.colorCorrection ?? 20, -100, 100),
        midtoneContrast: n(v.midtoneContrast, 0, -100, 100),
      };
    case "desaturate":
      return { kind: d.kind };
    case "replaceColor":
      return {
        kind: d.kind,
        color: color(v.color, d.color),
        fuzziness: n(v.fuzziness, d.fuzziness, 0, 200),
        hue: n(v.hue, 0, -180, 180),
        saturation: n(v.saturation, 0, -100, 100),
        lightness: n(v.lightness, 0, -100, 100),
      };
    case "equalize": {
      const lut = Array.isArray(v.lut) ? v.lut.slice(0, 256).map((x) => n(x, 0, 0, 255)) : [];
      return { kind: d.kind, lut: lut.length >= 2 ? lut : d.lut };
    }
    case "hdrToning":
      return {
        kind: d.kind,
        detail: n(v.detail, d.detail, 0, 100),
        radius: n(v.radius, d.radius, 0, 50),
        exposure: n(v.exposure, 0, -5, 5),
        gamma: n(v.gamma, 1, 0.1, 2),
        shadow: n(v.shadow, 0, -100, 100),
        highlight: n(v.highlight, 0, -100, 100),
        vibrance: n(v.vibrance, 0, -100, 100),
        saturation: n(v.saturation, d.saturation, -100, 100),
      };
  }
};

const normalizeCustomLook = (v: unknown): CustomLook | undefined => {
  if (!isRec(v) || !Array.isArray(v.matrix) || v.matrix.length !== 12 || !Array.isArray(v.curves) || v.curves.length !== 3) return undefined;
  const curves = v.curves.map((c) => (Array.isArray(c) ? c.slice(0, 256).map((x) => n(x, 0, 0, 1)) : []));
  if (curves.some((c) => c.length < 2)) return undefined;
  return {
    name: typeof v.name === "string" ? v.name.slice(0, 120) : "Custom look",
    matrix: v.matrix.map((x) => n(x, 0, -8, 8)),
    curves: curves as [number[], number[], number[]],
  };
};
