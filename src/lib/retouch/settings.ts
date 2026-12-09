/**
 * Options for the retouching tools: the Clone Stamp and the Spot Healing
 * Brush. Both paint with the Brush tool's tip (size, hardness, spacing,
 * flow, opacity, smoothing and the shape dynamics), so only what is their
 * own lives here.
 */
import type { BlendMode } from "../brush";
import { BLEND_MODES } from "../brush";

/** Which pixels a retouching tool reads. */
export type RetouchSample = "current" | "below" | "all";

export const RETOUCH_SAMPLES: { value: RetouchSample; label: string }[] = [
  { value: "current", label: "Current layer" },
  { value: "below", label: "Current & below" },
  { value: "all", label: "All layers" },
];

export interface CloneSettings {
  /** How the cloned pixels combine with the layer. */
  mode: BlendMode;
  /**
   * On: source and destination keep their distance from one stroke to the
   * next. Off: every stroke starts again from the source point.
   */
  aligned: boolean;
  sample: RetouchSample;
  /** When sampling more than the current layer, leave adjustment layers out. */
  ignoreAdjustments: boolean;

  // Clone Source: how the sample is laid down.
  /** Width, % (negative values are not used; flip instead). */
  scaleX: number;
  /** Height, %. */
  scaleY: number;
  /** Width and height change together. */
  linkScale: boolean;
  /** Degrees, -180–180. */
  angle: number;
  flipX: boolean;
  flipY: boolean;

  // The overlay: a preview of the source under the brush.
  showOverlay: boolean;
  /** 1–100 */
  overlayOpacity: number;
  /** Only inside the brush; off, over the whole label. */
  overlayClipped: boolean;
  /** Hide the overlay while a stroke is being painted. */
  overlayAutoHide: boolean;
  overlayInvert: boolean;
}

export const DEFAULT_CLONE: CloneSettings = {
  mode: "normal",
  aligned: true,
  sample: "current",
  ignoreAdjustments: true,
  scaleX: 100,
  scaleY: 100,
  linkScale: true,
  angle: 0,
  flipX: false,
  flipY: false,
  showOverlay: true,
  overlayOpacity: 50,
  overlayClipped: true,
  overlayAutoHide: false,
  overlayInvert: false,
};

/**
 * How the Spot Healing Brush finds the pixels it puts in:
 * - content-aware: rebuilds the area from patches of what surrounds it;
 * - texture: weaves a texture out of the pixels around the area;
 * - proximity: copies the nearby patch whose edges best match the area's.
 */
export type HealType = "content-aware" | "texture" | "proximity";

export const HEAL_TYPES: { value: HealType; label: string; hint: string }[] = [
  { value: "content-aware", label: "Content-aware", hint: "Rebuilds the area from nearby detail, keeping edges and texture running through it" },
  { value: "texture", label: "Create texture", hint: "Weaves a texture from the pixels around the area" },
  { value: "proximity", label: "Proximity match", hint: "Copies the nearby patch whose surroundings best match the area's" },
];

/** Spot Healing modes. Replace keeps the source's grain and noise whatever the Diffusion. */
export type HealMode = "normal" | "replace" | "multiply" | "screen" | "darken" | "lighten" | "color" | "luminosity";

const blendLabel = (v: BlendMode) => BLEND_MODES.find((b) => b.value === v)?.label ?? v;

export const HEAL_MODES: { value: HealMode; label: string }[] = [
  { value: "normal", label: "Normal" },
  { value: "replace", label: "Replace" },
  ...(["multiply", "screen", "darken", "lighten", "color", "luminosity"] as const).map((value) => ({ value, label: blendLabel(value) })),
];

export const DIFFUSION_MIN = 1;
export const DIFFUSION_MAX = 7;

export interface HealSettings {
  mode: HealMode;
  type: HealType;
  /** Read every visible layer: heal onto an empty layer above the picture. */
  sampleAll: boolean;
  /**
   * 1–7: how readily the healed area takes on its surroundings. Low keeps
   * the grain and fine detail of what is copied in; high smooths it.
   */
  diffusion: number;
}

export const DEFAULT_HEAL: HealSettings = {
  mode: "normal",
  type: "content-aware",
  sampleAll: false,
  diffusion: 5,
};

/* ---------- normalising stored settings ---------- */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number, min: number, max: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
const oneOf = <T extends string>(v: unknown, values: readonly T[], fallback: T): T =>
  typeof v === "string" && (values as readonly string[]).includes(v) ? (v as T) : fallback;

export const SCALE_MIN = 10;
export const SCALE_MAX = 400;

export const normalizeClone = (value: unknown): CloneSettings => {
  const d = DEFAULT_CLONE;
  if (!isRecord(value)) return { ...d };
  return {
    mode: oneOf(value.mode, BLEND_MODES.map((b) => b.value), d.mode),
    aligned: bool(value.aligned, d.aligned),
    sample: oneOf(value.sample, RETOUCH_SAMPLES.map((s) => s.value), d.sample),
    ignoreAdjustments: bool(value.ignoreAdjustments, d.ignoreAdjustments),
    scaleX: num(value.scaleX, d.scaleX, SCALE_MIN, SCALE_MAX),
    scaleY: num(value.scaleY, d.scaleY, SCALE_MIN, SCALE_MAX),
    linkScale: bool(value.linkScale, d.linkScale),
    angle: num(value.angle, d.angle, -180, 180),
    flipX: bool(value.flipX, d.flipX),
    flipY: bool(value.flipY, d.flipY),
    showOverlay: bool(value.showOverlay, d.showOverlay),
    overlayOpacity: num(value.overlayOpacity, d.overlayOpacity, 1, 100),
    overlayClipped: bool(value.overlayClipped, d.overlayClipped),
    overlayAutoHide: bool(value.overlayAutoHide, d.overlayAutoHide),
    overlayInvert: bool(value.overlayInvert, d.overlayInvert),
  };
};

export const normalizeHeal = (value: unknown): HealSettings => {
  const d = DEFAULT_HEAL;
  if (!isRecord(value)) return { ...d };
  return {
    mode: oneOf(value.mode, HEAL_MODES.map((m) => m.value), d.mode),
    type: oneOf(value.type, HEAL_TYPES.map((t) => t.value), d.type),
    sampleAll: bool(value.sampleAll, d.sampleAll),
    diffusion: Math.round(num(value.diffusion, d.diffusion, DIFFUSION_MIN, DIFFUSION_MAX)),
  };
};
