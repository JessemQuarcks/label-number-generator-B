/**
 * Fill settings, shared by Edit ▸ Fill…, the quick-fill keys, Fill Path and
 * the Paint Bucket tool. They live in the workspace's tool defaults, so the
 * dialog opens with what was used last and a change in one place (the
 * bucket's options bar, say) is what the dialog shows next time.
 */
import type { PatternKind, PatternSpec } from "../../types";
import type { BlendMode } from "../brush";
import { BLEND_MODES } from "../brush";
import { DEFAULT_PATTERN, PATTERNS } from "../gradients";

/** What fills the area — Photoshop's Contents list. */
export type FillContents =
  | "foreground"
  | "background"
  | "color"
  | "content-aware"
  | "pattern"
  | "black"
  | "gray"
  | "white";

export const FILL_CONTENTS: { value: FillContents; label: string }[] = [
  { value: "foreground", label: "Foreground colour" },
  { value: "background", label: "Background colour" },
  { value: "color", label: "Colour…" },
  { value: "content-aware", label: "Content-Aware" },
  { value: "pattern", label: "Pattern" },
  { value: "black", label: "Black" },
  { value: "gray", label: "50% Grey" },
  { value: "white", label: "White" },
];

/**
 * The brush blend modes plus Photoshop's two fill-only modes: Behind paints
 * only where the layer is transparent, Clear erases.
 */
export type FillBlendMode = BlendMode | "behind" | "clear";

export const FILL_BLEND_MODES: { value: FillBlendMode; label: string }[] = [
  BLEND_MODES[0],
  { value: "behind", label: "Behind" },
  { value: "clear", label: "Clear" },
  ...BLEND_MODES.slice(1),
];

/** How a pattern is laid out — Photoshop's Scripted Patterns. */
export type PatternScript = "none" | "brick" | "cross-weave" | "symmetry" | "random" | "spiral";

export const PATTERN_SCRIPTS: { value: PatternScript; label: string; hint: string }[] = [
  { value: "none", label: "Tiled", hint: "Repeat the tile edge to edge" },
  { value: "brick", label: "Brick fill", hint: "Every other row shifted by half a tile" },
  { value: "cross-weave", label: "Cross weave", hint: "Alternate tiles turned 90°, like a weave" },
  { value: "symmetry", label: "Symmetry fill", hint: "Tiles mirrored in alternate rows and columns" },
  { value: "random", label: "Random fill", hint: "Tiles scattered at random positions, sizes and angles" },
  { value: "spiral", label: "Spiral", hint: "Tiles laid along a spiral from the middle of the area" },
];

/** A pattern from the presets (drawn in two colours) or one defined from the picture. */
export type FillPatternRef = { type: "preset"; spec: PatternSpec } | { type: "custom"; id: string };

export interface FillPatternSettings {
  pattern: FillPatternRef;
  script: PatternScript;
  /** %, applied to the tile size (10–1000). */
  scale: number;
  /** degrees, -180–180 */
  angle: number;
  /** Random fill: how many tiles, % (1–200). */
  density: number;
  /** Random fill: how much tile size and angle vary, % (0–100). */
  variation: number;
  /** Random fill: changes the layout. */
  seed: number;
}

export type RotationAdaptation = "none" | "low" | "medium" | "high" | "full";

export const ROTATION_ADAPTATIONS: { value: RotationAdaptation; label: string; degrees: number }[] = [
  { value: "none", label: "None", degrees: 0 },
  { value: "low", label: "Low", degrees: 15 },
  { value: "medium", label: "Medium", degrees: 45 },
  { value: "high", label: "High", degrees: 90 },
  { value: "full", label: "Full", degrees: 180 },
];

export interface ContentAwareSettings {
  /** Let patches shift in brightness and colour to blend in. */
  colorAdaptation: boolean;
  rotationAdaptation: RotationAdaptation;
  /** Let patches be scaled up or down to match. */
  scale: boolean;
  /** Let patches be mirrored. */
  mirror: boolean;
  /** Sample every visible layer; off, only the target layer's own pixels. */
  sampleAll: boolean;
  /** Where source patches may come from. */
  sampling: "auto" | "whole";
  /** mm: how far around the area "auto" looks for source patches. */
  samplingMargin: number;
  /** Built-in patch synthesis, or the local AI server's removal model. */
  engine: "builtin" | "ai";
  /** Higher is slower and cleaner. */
  quality: "fast" | "normal" | "best";
}

export interface BucketSettings {
  /** The Paint Bucket fills with the foreground colour or the pattern. */
  source: "foreground" | "pattern";
  /** 0–255 */
  tolerance: number;
  antiAlias: boolean;
  contiguous: boolean;
  /** Read colours from every visible layer, not just the target. */
  sampleAll: boolean;
}

export interface FillSettings {
  contents: FillContents;
  /** For contents "color". */
  color: string;
  blendMode: FillBlendMode;
  /** 0–100 */
  opacity: number;
  /** Only change pixels that already have paint; their transparency stays. */
  preserveTransparency: boolean;
  /** Put the fill on a new pixel layer instead of the target layer. */
  newLayer: boolean;
  pattern: FillPatternSettings;
  contentAware: ContentAwareSettings;
  bucket: BucketSettings;
}

export const DEFAULT_FILL: FillSettings = {
  contents: "foreground",
  color: "#808080",
  blendMode: "normal",
  opacity: 100,
  preserveTransparency: false,
  newLayer: false,
  pattern: {
    pattern: { type: "preset", spec: { ...DEFAULT_PATTERN } },
    script: "none",
    scale: 100,
    angle: 0,
    density: 60,
    variation: 50,
    seed: 1,
  },
  contentAware: {
    colorAdaptation: true,
    rotationAdaptation: "none",
    scale: false,
    mirror: false,
    sampleAll: true,
    sampling: "auto",
    samplingMargin: 10,
    engine: "builtin",
    quality: "normal",
  },
  bucket: {
    source: "foreground",
    tolerance: 32,
    antiAlias: true,
    contiguous: true,
    sampleAll: false,
  },
};

/* ---------- normalising stored settings ---------- */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const oneOf = <T extends string>(v: unknown, values: readonly T[], fallback: T): T =>
  typeof v === "string" && (values as readonly string[]).includes(v) ? (v as T) : fallback;
const hex = (v: unknown, fallback: string) => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);

const PATTERN_KINDS = PATTERNS.map((p) => p.kind) as PatternKind[];

export const normalizePatternSpec = (v: unknown): PatternSpec => {
  const d = DEFAULT_PATTERN;
  if (!isRecord(v)) return { ...d };
  return {
    kind: oneOf(v.kind, PATTERN_KINDS, d.kind),
    foreground: hex(v.foreground, d.foreground),
    background: v.background === "none" ? "none" : hex(v.background, d.background),
    scale: num(v.scale, d.scale, 0.2, 100),
    angle: num(v.angle, d.angle, -180, 180),
  };
};

const normalizePatternRef = (v: unknown): FillPatternRef => {
  if (isRecord(v) && v.type === "custom" && typeof v.id === "string" && v.id.length > 0 && v.id.length < 80) {
    return { type: "custom", id: v.id };
  }
  return { type: "preset", spec: normalizePatternSpec(isRecord(v) ? v.spec : undefined) };
};

export const normalizeFill = (value: unknown): FillSettings => {
  const d = DEFAULT_FILL;
  if (!isRecord(value)) return JSON.parse(JSON.stringify(d)) as FillSettings;
  const p = isRecord(value.pattern) ? value.pattern : {};
  const c = isRecord(value.contentAware) ? value.contentAware : {};
  const b = isRecord(value.bucket) ? value.bucket : {};
  return {
    contents: oneOf(value.contents, FILL_CONTENTS.map((x) => x.value), d.contents),
    color: hex(value.color, d.color),
    blendMode: oneOf(value.blendMode, FILL_BLEND_MODES.map((x) => x.value), d.blendMode),
    opacity: Math.round(num(value.opacity, d.opacity, 1, 100)),
    preserveTransparency: bool(value.preserveTransparency, d.preserveTransparency),
    newLayer: bool(value.newLayer, d.newLayer),
    pattern: {
      pattern: normalizePatternRef(p.pattern),
      script: oneOf(p.script, PATTERN_SCRIPTS.map((x) => x.value), d.pattern.script),
      scale: num(p.scale, d.pattern.scale, 10, 1000),
      angle: num(p.angle, d.pattern.angle, -180, 180),
      density: num(p.density, d.pattern.density, 1, 200),
      variation: num(p.variation, d.pattern.variation, 0, 100),
      seed: Math.round(num(p.seed, d.pattern.seed, 0, 1e9)),
    },
    contentAware: {
      colorAdaptation: bool(c.colorAdaptation, d.contentAware.colorAdaptation),
      rotationAdaptation: oneOf(c.rotationAdaptation, ROTATION_ADAPTATIONS.map((x) => x.value), d.contentAware.rotationAdaptation),
      scale: bool(c.scale, d.contentAware.scale),
      mirror: bool(c.mirror, d.contentAware.mirror),
      sampleAll: bool(c.sampleAll, d.contentAware.sampleAll),
      sampling: oneOf(c.sampling, ["auto", "whole"] as const, d.contentAware.sampling),
      samplingMargin: num(c.samplingMargin, d.contentAware.samplingMargin, 1, 200),
      engine: oneOf(c.engine, ["builtin", "ai"] as const, d.contentAware.engine),
      quality: oneOf(c.quality, ["fast", "normal", "best"] as const, d.contentAware.quality),
    },
    bucket: {
      source: oneOf(b.source, ["foreground", "pattern"] as const, d.bucket.source),
      tolerance: Math.round(num(b.tolerance, d.bucket.tolerance, 0, 255)),
      antiAlias: bool(b.antiAlias, d.bucket.antiAlias),
      contiguous: bool(b.contiguous, d.bucket.contiguous),
      sampleAll: bool(b.sampleAll, d.bucket.sampleAll),
    },
  };
};

/** The solid colour for a contents choice, or null for pattern / content-aware. */
export const solidColorOf = (contents: FillContents, colors: { foreground: string; background: string; color: string }): string | null => {
  switch (contents) {
    case "foreground":
      return colors.foreground;
    case "background":
      return colors.background;
    case "color":
      return colors.color;
    case "black":
      return "#000000";
    case "gray":
      return "#808080";
    case "white":
      return "#ffffff";
    default:
      return null;
  }
};
