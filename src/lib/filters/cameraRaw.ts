/**
 * Filter ▸ Camera Raw Filter, on plain RGBA pixels.
 *
 * This file is the public face of Camera Raw: defaults, limits, the
 * catalogue of profiles and presets, helpers to make masks and pins, and
 * the render entry point. The image processing itself lives in
 * ./cameraRawEngine.ts. Pure — no DOM — so it runs in the filter worker.
 *
 * Coordinates: everything placed on the picture (masks, healing, red eye,
 * guides, lens-blur focus) is in 0–1 fractions of the layer box *after*
 * Geometry, sizes are fractions of the box's longer side — so pins follow
 * the layer through any transform, and the full-size render matches the
 * preview.
 */
import type {
  CameraRawBands,
  CameraRawCurvePoint,
  CameraRawEye,
  CameraRawHealSpot,
  CameraRawHue,
  CameraRawLocal,
  CameraRawMask,
  CameraRawMaskComponent,
  CameraRawMaskKind,
  CameraRawSettings,
  CameraRawUpright,
  GalleryPoint,
} from "../../types";
import type { Pixels } from "./noise";
import * as engine from "./cameraRawEngine";

/* -------------------------------------------------------------------------
 * Catalogue
 * ---------------------------------------------------------------------- */

export const CAMERA_RAW_HUES: { key: CameraRawHue; label: string; /** Centre hue, degrees. */ hue: number; swatch: string }[] = [
  { key: "red", label: "Red", hue: 0, swatch: "#e5484d" },
  { key: "orange", label: "Orange", hue: 30, swatch: "#f2912c" },
  { key: "yellow", label: "Yellow", hue: 60, swatch: "#ecd339" },
  { key: "green", label: "Green", hue: 120, swatch: "#46a758" },
  { key: "aqua", label: "Aqua", hue: 180, swatch: "#3db9cf" },
  { key: "blue", label: "Blue", hue: 225, swatch: "#3e63dd" },
  { key: "purple", label: "Purple", hue: 270, swatch: "#8e4ec6" },
  { key: "magenta", label: "Magenta", hue: 315, swatch: "#d6409f" },
];

export type CameraRawProfileGroup = "basic" | "artistic" | "bw" | "modern" | "vintage";

export interface CameraRawProfileDef {
  id: string;
  label: string;
  group: CameraRawProfileGroup;
  /** Monochrome profiles switch the treatment to Black & White. */
  mono?: boolean;
  description: string;
}

export const CAMERA_RAW_PROFILE_GROUPS: { group: CameraRawProfileGroup; label: string }[] = [
  { group: "basic", label: "Basic" },
  { group: "artistic", label: "Artistic" },
  { group: "bw", label: "B&W" },
  { group: "modern", label: "Modern" },
  { group: "vintage", label: "Vintage" },
];

/**
 * Profiles: a starting rendition the sliders work on top of. Basic ones
 * shape tone and colour; creative ones (Artistic, B&W, Modern, Vintage)
 * are looks with an Amount. Each id's look is defined in the engine.
 */
export const CAMERA_RAW_PROFILES: CameraRawProfileDef[] = [
  { id: "color", label: "Color", group: "basic", description: "Balanced colour and tone — a good start for any image." },
  { id: "monochrome", label: "Monochrome", group: "basic", mono: true, description: "A neutral starting point for black and white." },
  { id: "landscape", label: "Landscape", group: "basic", description: "Richer skies and greens, a little more contrast." },
  { id: "neutral", label: "Neutral", group: "basic", description: "Low contrast, gentle colour: the most room to edit." },
  { id: "portrait", label: "Portrait", group: "basic", description: "Softer contrast and kinder skin tones." },
  { id: "standard", label: "Standard", group: "basic", description: "Contrast and saturation like a camera's own JPEG." },
  { id: "vivid", label: "Vivid", group: "basic", description: "Punchy, saturated colour." },
  { id: "artistic01", label: "Artistic 01", group: "artistic", description: "Warm highlights, cool shadows, rich colour." },
  { id: "artistic02", label: "Artistic 02", group: "artistic", description: "Teal and orange, strong contrast." },
  { id: "artistic03", label: "Artistic 03", group: "artistic", description: "Shifted hues for a painted look." },
  { id: "artistic04", label: "Artistic 04", group: "artistic", description: "Muted greens, glowing skin and skies." },
  { id: "bw01", label: "B&W 01", group: "bw", mono: true, description: "Neutral black and white." },
  { id: "bw02", label: "B&W 02", group: "bw", mono: true, description: "High contrast, darker skies." },
  { id: "bw03", label: "B&W 03", group: "bw", mono: true, description: "Soft, bright and low in contrast." },
  { id: "bw04", label: "B&W 04", group: "bw", mono: true, description: "Dark and dramatic, deep blacks." },
  { id: "bw05", label: "B&W 05", group: "bw", mono: true, description: "Infrared-like: bright greens, dark blues." },
  { id: "modern01", label: "Modern 01", group: "modern", description: "Clean and cool, with lifted blacks." },
  { id: "modern02", label: "Modern 02", group: "modern", description: "Desaturated with a gentle warm cast." },
  { id: "modern03", label: "Modern 03", group: "modern", description: "Crisp contrast, vivid blues." },
  { id: "vintage01", label: "Vintage 01", group: "vintage", description: "Faded film: lifted blacks, warm highlights." },
  { id: "vintage02", label: "Vintage 02", group: "vintage", description: "Yellowed prints, low saturation." },
  { id: "vintage03", label: "Vintage 03", group: "vintage", description: "Cross-processed: green shadows, magenta highlights." },
];

export const cameraRawProfile = (id: string): CameraRawProfileDef => CAMERA_RAW_PROFILES.find((p) => p.id === id) ?? CAMERA_RAW_PROFILES[0];

export const CAMERA_RAW_MASK_KINDS: { kind: CameraRawMaskKind; label: string; ai: boolean; description: string }[] = [
  { kind: "subject", label: "Subject", ai: true, description: "The main subject, found by the AI server." },
  { kind: "sky", label: "Sky", ai: true, description: "The sky, found by the AI server." },
  { kind: "background", label: "Background", ai: true, description: "Everything but the subject, found by the AI server." },
  { kind: "objects", label: "Objects", ai: true, description: "Drag a box round an object; the AI server finds its outline." },
  { kind: "people", label: "People", ai: true, description: "People in the picture, found by the AI server." },
  { kind: "brush", label: "Brush", ai: false, description: "Paint the mask; hold Alt to erase." },
  { kind: "linear", label: "Linear Gradient", ai: false, description: "Drag across the picture: full effect at the start, fading to none at the end." },
  { kind: "radial", label: "Radial Gradient", ai: false, description: "Drag out an ellipse: the effect sits inside it, fading out at the edge." },
  { kind: "color", label: "Color Range", ai: false, description: "Click colours to pick them (Shift-click adds more); Refine widens the range." },
  { kind: "luminance", label: "Luminance Range", ai: false, description: "Pick a band of brightness, with a falloff either side." },
];

/** Numeric limits of every control, as in Photoshop's Camera Raw Filter. */
export const CAMERA_RAW_LIMITS = {
  temperature: { min: -100, max: 100 },
  tint: { min: -100, max: 100 },
  exposure: { min: -5, max: 5, step: 0.05 },
  basic: { min: -100, max: 100 },
  profileAmount: { min: 0, max: 200 },
  refineSaturation: { min: 0, max: 100 },
  band: { min: -100, max: 100 },
  hue360: { min: 0, max: 359 },
  percent: { min: 0, max: 100 },
  signed: { min: -100, max: 100 },
  sharpenAmount: { min: 0, max: 150 },
  sharpenRadius: { min: 0.5, max: 3, step: 0.1 },
  defringeAmount: { min: 0, max: 20 },
  rotate: { min: -10, max: 10, step: 0.1 },
  scale: { min: 50, max: 150 },
  maskAmount: { min: 0, max: 200 },
  localExposure: { min: -4, max: 4, step: 0.05 },
  localHue: { min: -180, max: 180 },
  /** Most of each kind on one filter. */
  masks: 24,
  components: 16,
  strokes: 200,
  strokePoints: 400,
  healing: 64,
  eyes: 16,
  pointColors: 8,
  colorSamples: 5,
  guides: 4,
  /** Longest side of a stored raster (AI masks, depth). */
  raster: 256,
} as const;

/* -------------------------------------------------------------------------
 * Defaults
 * ---------------------------------------------------------------------- */

export const CURVE_LINEAR: CameraRawCurvePoint[] = [
  { x: 0, y: 0 },
  { x: 255, y: 255 },
];

const bands = (v = 0): CameraRawBands => ({ red: v, orange: v, yellow: v, green: v, aqua: v, blue: v, purple: v, magenta: v });

/** Photoshop's default B&W Mix (Auto off): how light each colour turns in black and white. */
export const BW_MIX_DEFAULT: CameraRawBands = { red: 0, orange: 0, yellow: 0, green: 0, aqua: 0, blue: 0, purple: 0, magenta: 0 };

export const defaultLocal = (): CameraRawLocal => ({
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
  hue: 0,
  saturation: 0,
  sharpness: 0,
  noise: 0,
  moire: 0,
  defringe: 0,
  color: { hue: 0, saturation: 0 },
});

/** The local sliders in panel order, with their limits. */
export const LOCAL_SLIDERS: { key: Exclude<keyof CameraRawLocal, "color">; label: string; group: "color" | "light" | "presence" | "curve" | "detail"; min: number; max: number; step?: number }[] = [
  { key: "temperature", label: "Temperature", group: "color", min: -100, max: 100 },
  { key: "tint", label: "Tint", group: "color", min: -100, max: 100 },
  { key: "hue", label: "Hue", group: "color", min: -180, max: 180 },
  { key: "saturation", label: "Saturation", group: "color", min: -100, max: 100 },
  { key: "exposure", label: "Exposure", group: "light", min: -4, max: 4, step: 0.05 },
  { key: "contrast", label: "Contrast", group: "light", min: -100, max: 100 },
  { key: "highlights", label: "Highlights", group: "light", min: -100, max: 100 },
  { key: "shadows", label: "Shadows", group: "light", min: -100, max: 100 },
  { key: "whites", label: "Whites", group: "light", min: -100, max: 100 },
  { key: "blacks", label: "Blacks", group: "light", min: -100, max: 100 },
  { key: "texture", label: "Texture", group: "presence", min: -100, max: 100 },
  { key: "clarity", label: "Clarity", group: "presence", min: -100, max: 100 },
  { key: "dehaze", label: "Dehaze", group: "presence", min: -100, max: 100 },
  { key: "sharpness", label: "Sharpness", group: "detail", min: -100, max: 100 },
  { key: "noise", label: "Noise", group: "detail", min: -100, max: 100 },
  { key: "moire", label: "Moiré", group: "detail", min: -100, max: 100 },
  { key: "defringe", label: "Defringe", group: "detail", min: -100, max: 100 },
];

export const defaultCameraRaw = (seed = 1): CameraRawSettings => ({
  kind: "cameraRaw",
  profile: { id: "color", amount: 100 },
  treatment: "color",
  basic: {
    whiteBalance: "asShot",
    temperature: 0,
    tint: 0,
    exposure: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    texture: 0,
    clarity: 0,
    dehaze: 0,
    vibrance: 0,
    saturation: 0,
  },
  curve: {
    parametric: { highlights: 0, lights: 0, darks: 0, shadows: 0, splits: [25, 50, 75] },
    rgb: CURVE_LINEAR,
    red: CURVE_LINEAR,
    green: CURVE_LINEAR,
    blue: CURVE_LINEAR,
    refineSaturation: 100,
  },
  mixer: { mode: "hsl", hue: bands(), saturation: bands(), luminance: bands(), bw: { ...BW_MIX_DEFAULT } },
  pointColor: [],
  grading: {
    shadows: { hue: 0, saturation: 0, luminance: 0 },
    midtones: { hue: 0, saturation: 0, luminance: 0 },
    highlights: { hue: 0, saturation: 0, luminance: 0 },
    global: { hue: 0, saturation: 0, luminance: 0 },
    blending: 50,
    balance: 0,
  },
  detail: {
    sharpening: { amount: 0, radius: 1, detail: 25, masking: 0 },
    noise: { luminance: 0, detail: 50, contrast: 0 },
    color: { amount: 0, detail: 50, smoothness: 50 },
  },
  optics: {
    removeChromaticAberration: false,
    distortion: 0,
    vignette: { amount: 0, midpoint: 50 },
    defringe: { purpleAmount: 0, purpleHue: [30, 70], greenAmount: 0, greenHue: [40, 60] },
  },
  geometry: {
    upright: "off",
    guides: [],
    uprightMatrix: null,
    vertical: 0,
    horizontal: 0,
    rotate: 0,
    aspect: 0,
    scale: 100,
    offsetX: 0,
    offsetY: 0,
    constrainCrop: false,
  },
  effects: {
    grain: { amount: 0, size: 25, roughness: 50 },
    vignette: { style: "highlightPriority", amount: 0, midpoint: 50, roundness: 0, feather: 50, highlights: 0 },
  },
  calibration: {
    shadowsTint: 0,
    red: { hue: 0, saturation: 0 },
    green: { hue: 0, saturation: 0 },
    blue: { hue: 0, saturation: 0 },
  },
  masks: [],
  healing: [],
  redEye: [],
  lensBlur: { enabled: false, amount: 50, bokeh: "circle", boost: 50, focalRange: [0, 20], focus: null, depth: null },
  seed,
});

/* -------------------------------------------------------------------------
 * Making things
 * ---------------------------------------------------------------------- */

let idCounter = 0;
export const crId = (prefix = "c") => `${prefix}${Date.now().toString(36)}${(idCounter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** A new mask component of a kind (AI kinds need their raster, given separately). */
export const newMaskComponent = (kind: Exclude<CameraRawMaskKind, "subject" | "sky" | "background" | "people" | "objects">, mode: CameraRawMaskComponent["mode"] = "add"): CameraRawMaskComponent => {
  const id = crId("m");
  switch (kind) {
    case "brush":
      return { id, kind, mode, invert: false, strokes: [] };
    case "linear":
      return { id, kind, mode, invert: false, x0: 0.5, y0: 0.25, x1: 0.5, y1: 0.75 };
    case "radial":
      return { id, kind, mode, invert: false, x: 0.5, y: 0.5, rx: 0.25, ry: 0.18, rotation: 0, feather: 50 };
    case "color":
      return { id, kind, mode, invert: false, samples: [], refine: 50 };
    case "luminance":
      return { id, kind, mode, invert: false, low: 50, high: 100, lowFeather: 20, highFeather: 0 };
  }
};

const MASK_NAMES: Record<CameraRawMaskKind, string> = {
  brush: "Brush",
  linear: "Linear Gradient",
  radial: "Radial Gradient",
  color: "Color Range",
  luminance: "Luminance Range",
  subject: "Subject",
  sky: "Sky",
  background: "Background",
  people: "People",
  objects: "Object",
};

export const maskKindLabel = (kind: CameraRawMaskKind) => MASK_NAMES[kind];

/** A new mask holding one component. */
export const newMask = (component: CameraRawMaskComponent, index: number): CameraRawMask => ({
  id: crId("k"),
  name: `Mask ${index + 1}`,
  visible: true,
  amount: 100,
  invert: false,
  components: [component],
  adjust: defaultLocal(),
});

export const newHealSpot = (at: GalleryPoint, mode: CameraRawHealSpot["mode"], size = 0.03): CameraRawHealSpot => ({
  id: crId("h"),
  mode,
  points: [at],
  size,
  feather: mode === "clone" ? 0 : 50,
  opacity: 100,
  // Off to the side; Remove (and the engine, for Heal) refines this with findHealSource.
  dx: size * 2.5,
  dy: 0,
});

export const newEye = (at: GalleryPoint, type: CameraRawEye["type"], rx = 0.02, ry = 0.02): CameraRawEye => ({
  id: crId("e"),
  type,
  x: at.x,
  y: at.y,
  rx,
  ry,
  pupilSize: 50,
  darken: 50,
  catchlight: false,
});

/* -------------------------------------------------------------------------
 * Rasters (AI masks, depth): 8-bit coverage stored as base64 bytes
 * ---------------------------------------------------------------------- */

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export const encodeRaster = (data: Uint8Array | Uint8ClampedArray): string => {
  let out = "";
  let i = 0;
  for (; i + 2 < data.length; i += 3) {
    const n = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
  }
  const rest = data.length - i;
  if (rest === 1) {
    const n = data[i] << 16;
    out += `${B64[(n >> 18) & 63]}${B64[(n >> 12) & 63]}==`;
  } else if (rest === 2) {
    const n = (data[i] << 16) | (data[i + 1] << 8);
    out += `${B64[(n >> 18) & 63]}${B64[(n >> 12) & 63]}${B64[(n >> 6) & 63]}=`;
  }
  return out;
};

const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < 64; i += 1) t[B64.charCodeAt(i)] = i;
  return t;
})();

export const decodeRaster = (s: string, length: number): Uint8Array => {
  const out = new Uint8Array(length);
  let o = 0;
  let acc = 0;
  let bits = 0;
  for (let i = 0; i < s.length && o < length; i += 1) {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64_INDEX[c] : -1;
    if (v < 0) continue;
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (acc >> bits) & 255;
    }
  }
  return out;
};

/** Shrink a coverage mask (one byte per pixel) to a stored raster at most CAMERA_RAW_LIMITS.raster on its longer side. */
export const rasterFromMask = (mask: ArrayLike<number>, width: number, height: number): { width: number; height: number; data: string } => {
  const f = Math.min(1, CAMERA_RAW_LIMITS.raster / Math.max(width, height));
  const w = Math.max(1, Math.round(width * f));
  const h = Math.max(1, Math.round(height * f));
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const y0 = Math.floor((y * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x += 1) {
      const x0 = Math.floor((x * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
      let sum = 0;
      for (let yy = y0; yy < y1; yy += 1) for (let xx = x0; xx < x1; xx += 1) sum += mask[yy * width + xx];
      out[y * w + x] = Math.round(sum / ((y1 - y0) * (x1 - x0)));
    }
  }
  return { width: w, height: h, data: encodeRaster(out) };
};

/* -------------------------------------------------------------------------
 * Questions about settings
 * ---------------------------------------------------------------------- */

const DEFAULTS = defaultCameraRaw();

/** The Edit panels, in order, for "has this panel been changed?" dots and per-panel reset. */
export type CameraRawPanel = "profile" | "basic" | "curve" | "mixer" | "pointColor" | "grading" | "detail" | "optics" | "geometry" | "effects" | "calibration";

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const panelChanged = (s: CameraRawSettings, panel: CameraRawPanel): boolean => {
  switch (panel) {
    case "profile":
      return !same(s.profile, DEFAULTS.profile) || s.treatment !== DEFAULTS.treatment;
    case "basic":
      return !same(s.basic, DEFAULTS.basic);
    case "curve":
      return !same(s.curve, DEFAULTS.curve);
    case "mixer":
      return !same({ ...s.mixer, mode: "hsl" }, DEFAULTS.mixer);
    case "pointColor":
      return s.pointColor.length > 0;
    case "grading":
      return !same(s.grading, DEFAULTS.grading);
    case "detail":
      return !same(s.detail, DEFAULTS.detail);
    case "optics":
      return !same(s.optics, DEFAULTS.optics);
    case "geometry":
      return !same({ ...s.geometry, guides: [] }, { ...DEFAULTS.geometry, guides: [] }) || s.geometry.guides.length > 0;
    case "effects":
      return !same(s.effects, DEFAULTS.effects);
    case "calibration":
      return !same(s.calibration, DEFAULTS.calibration);
  }
};

/** A panel back to its defaults (Basic keeps nothing; Profile resets the treatment too). */
export const resetPanel = (s: CameraRawSettings, panel: CameraRawPanel): CameraRawSettings => {
  const d = defaultCameraRaw(s.seed);
  switch (panel) {
    case "profile":
      return { ...s, profile: d.profile, treatment: d.treatment };
    case "pointColor":
      return { ...s, pointColor: [] };
    default:
      return { ...s, [panel]: d[panel] };
  }
};

/** Does the filter change anything at all? */
export const isIdentity = (s: CameraRawSettings): boolean => same({ ...s, seed: 0 }, { ...DEFAULTS, seed: 0 });

/** "Exposure +0.5 · Contrast +20 · 2 masks" for tooltips and the Layers panel. */
export const cameraRawLabel = (s: CameraRawSettings): string => {
  const parts: string[] = [];
  const sign = (v: number) => (v > 0 ? `+${v}` : `${v}`);
  if (s.profile.id !== "color") parts.push(cameraRawProfile(s.profile.id).label);
  if (s.treatment === "bw" && !cameraRawProfile(s.profile.id).mono) parts.push("B&W");
  const b = s.basic;
  if (b.temperature || b.tint) parts.push("White balance");
  if (b.exposure) parts.push(`Exposure ${sign(b.exposure)}`);
  if (b.contrast) parts.push(`Contrast ${sign(b.contrast)}`);
  const changed = (["curve", "mixer", "grading", "detail", "optics", "geometry", "effects", "calibration"] as CameraRawPanel[]).filter((p) => panelChanged(s, p)).length;
  if (changed) parts.push(`${changed} panel${changed > 1 ? "s" : ""}`);
  if (s.masks.length) parts.push(`${s.masks.length} mask${s.masks.length > 1 ? "s" : ""}`);
  if (s.healing.length) parts.push(`${s.healing.length} spot${s.healing.length > 1 ? "s" : ""}`);
  if (s.redEye.length) parts.push(`${s.redEye.length} eye${s.redEye.length > 1 ? "s" : ""}`);
  if (s.lensBlur.enabled) parts.push("Lens Blur");
  return parts.length ? parts.join(" · ") : "No changes";
};

/* -------------------------------------------------------------------------
 * Presets
 * ---------------------------------------------------------------------- */

export interface CameraRawPresetPatch {
  profile?: CameraRawSettings["profile"];
  treatment?: CameraRawSettings["treatment"];
  basic?: Partial<CameraRawSettings["basic"]>;
  curve?: Partial<CameraRawSettings["curve"]>;
  mixer?: Partial<CameraRawSettings["mixer"]>;
  grading?: Partial<CameraRawSettings["grading"]>;
  detail?: Partial<CameraRawSettings["detail"]>;
  optics?: Partial<CameraRawSettings["optics"]>;
  effects?: { grain?: Partial<CameraRawSettings["effects"]["grain"]>; vignette?: Partial<CameraRawSettings["effects"]["vignette"]> };
  calibration?: Partial<CameraRawSettings["calibration"]>;
}

export interface CameraRawPreset {
  id: string;
  name: string;
  group: string;
  patch: CameraRawPresetPatch;
}

/** Built-in presets: original looks, grouped as Photoshop groups its own. */
export const CAMERA_RAW_PRESETS: CameraRawPreset[] = [
  { id: "p-auto-bright", name: "Bright & Airy", group: "Style", patch: { basic: { exposure: 0.35, contrast: -15, highlights: -30, shadows: 35, whites: 10, vibrance: 15 } } },
  { id: "p-moody", name: "Moody", group: "Style", patch: { basic: { exposure: -0.3, contrast: 25, highlights: -40, shadows: -10, clarity: 15, vibrance: -10 }, effects: { vignette: { amount: -30 } } } },
  { id: "p-matte", name: "Matte", group: "Style", patch: { curve: { rgb: [{ x: 0, y: 30 }, { x: 64, y: 70 }, { x: 192, y: 190 }, { x: 255, y: 240 }] }, basic: { saturation: -10 } } },
  { id: "p-crisp", name: "Crisp", group: "Style", patch: { basic: { texture: 25, clarity: 20, dehaze: 8, vibrance: 15 }, detail: { sharpening: { amount: 40, radius: 1, detail: 25, masking: 20 } } } },
  { id: "p-warm", name: "Warm Glow", group: "Color", patch: { basic: { temperature: 18, tint: 4, vibrance: 10 }, grading: { highlights: { hue: 45, saturation: 15, luminance: 0 } } } },
  { id: "p-cool", name: "Cool Tones", group: "Color", patch: { basic: { temperature: -18, vibrance: 8 }, grading: { shadows: { hue: 215, saturation: 15, luminance: 0 } } } },
  { id: "p-teal-orange", name: "Teal & Orange", group: "Color", patch: { grading: { shadows: { hue: 195, saturation: 30, luminance: 0 }, highlights: { hue: 35, saturation: 25, luminance: 0 }, balance: 10 } } },
  { id: "p-pastel", name: "Pastel", group: "Color", patch: { basic: { contrast: -25, highlights: -20, shadows: 30, saturation: -20, vibrance: 20 } } },
  { id: "p-faded", name: "Faded Film", group: "Vintage", patch: { curve: { rgb: [{ x: 0, y: 40 }, { x: 255, y: 235 }] }, grading: { highlights: { hue: 50, saturation: 12, luminance: 0 } }, effects: { grain: { amount: 25, size: 30, roughness: 55 } } } },
  { id: "p-sepia", name: "Sepia", group: "Vintage", patch: { treatment: "bw", grading: { global: { hue: 38, saturation: 25, luminance: 0 } }, effects: { grain: { amount: 15 } } } },
  { id: "p-bw-contrast", name: "B&W High Contrast", group: "Black & White", patch: { treatment: "bw", basic: { contrast: 40, whites: 15, blacks: -20, clarity: 15 } } },
  { id: "p-bw-soft", name: "B&W Soft", group: "Black & White", patch: { treatment: "bw", basic: { contrast: -20, highlights: -20, shadows: 30 } } },
  { id: "p-bw-sky", name: "B&W Dark Sky", group: "Black & White", patch: { treatment: "bw", mixer: { bw: { red: 20, orange: 15, yellow: 10, green: 0, aqua: -30, blue: -45, purple: -10, magenta: 0 } } } },
  { id: "p-portrait-skin", name: "Smooth Skin", group: "Portrait", patch: { basic: { texture: -20, clarity: -10 }, mixer: { saturation: { red: 0, orange: -8, yellow: 0, green: 0, aqua: 0, blue: 0, purple: 0, magenta: 0 }, luminance: { red: 0, orange: 10, yellow: 0, green: 0, aqua: 0, blue: 0, purple: 0, magenta: 0 } } } },
  { id: "p-landscape-pop", name: "Landscape Pop", group: "Landscape", patch: { basic: { dehaze: 15, clarity: 15, vibrance: 25, highlights: -25, shadows: 20 }, mixer: { saturation: { red: 0, orange: 0, yellow: 0, green: 10, aqua: 10, blue: 15, purple: 0, magenta: 0 } } } },
  { id: "p-sharpen", name: "Sharpen — Medium", group: "Detail", patch: { detail: { sharpening: { amount: 60, radius: 1, detail: 30, masking: 25 } } } },
  { id: "p-denoise", name: "Reduce Noise — Medium", group: "Detail", patch: { detail: { noise: { luminance: 40, detail: 50, contrast: 0 }, color: { amount: 25, detail: 50, smoothness: 50 } } } },
];

/** Apply a preset on top of settings (with Amount 0–200 %, as Photoshop's preset amount slider: it scales the preset's numeric changes). */
export const applyPreset = (s: CameraRawSettings, patch: CameraRawPresetPatch, amount = 100): CameraRawSettings => {
  const k = amount / 100;
  const d = defaultCameraRaw(s.seed);
  /** Scale a number from its default towards (or past) the preset's value. */
  const mix = (base: unknown, target: unknown, def: unknown): unknown => {
    if (typeof target === "number" && typeof def === "number") return def + (target - def) * k;
    if (Array.isArray(target) || typeof target !== "object" || target === null) return target;
    const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
    for (const [key, v] of Object.entries(target)) out[key] = mix((base as Record<string, unknown>)?.[key], v, (def as Record<string, unknown>)?.[key]);
    return out;
  };
  const next = { ...s } as unknown as Record<string, unknown>;
  for (const [key, v] of Object.entries(patch)) next[key] = mix(next[key], v, (d as unknown as Record<string, unknown>)[key]);
  return next as unknown as CameraRawSettings;
};

/** The parts of settings a user preset saves (Photoshop's "Create Preset" with everything but local edits ticked). */
export const presetFromSettings = (s: CameraRawSettings): CameraRawPresetPatch => ({
  profile: s.profile,
  treatment: s.treatment,
  basic: s.basic,
  curve: s.curve,
  mixer: s.mixer,
  grading: s.grading,
  detail: s.detail,
  optics: s.optics,
  effects: s.effects,
  calibration: s.calibration,
});

/* -------------------------------------------------------------------------
 * The render, and analysis for the workspace (implemented in the engine)
 * ---------------------------------------------------------------------- */

/**
 * Run Camera Raw. `pxScale` is buffer pixels per document pixel (radii in
 * the Detail panel are document pixels); `pad` is the transparent margin
 * already added round the layer — the layer box is the buffer less `pad`
 * on each side, and it is what every 0–1 coordinate refers to.
 */
export const cameraRaw = (img: Pixels, s: CameraRawSettings, pxScale = 1, pad = 0): Pixels => engine.renderCameraRaw(img, s, pxScale, pad);

/** Basic ▸ Auto: the tone (and vibrance/saturation) Photoshop's Auto would set for this picture. */
export const autoTone = (img: Pixels): Partial<CameraRawSettings["basic"]> => engine.autoTone(img);

/** White Balance ▸ Auto: temperature and tint that neutralise the picture's cast. */
export const autoWhiteBalance = (img: Pixels): { temperature: number; tint: number } => engine.autoWhiteBalance(img);

/** The White Balance tool: temperature and tint that make this colour (0–255) neutral grey. */
export const whiteBalanceFrom = (r: number, g: number, b: number): { temperature: number; tint: number } => engine.whiteBalanceFrom(r, g, b);

/**
 * Upright: the perspective (3×3, row-major, output box 0–1 → source box 0–1)
 * that levels and straightens this picture, or null if it finds nothing to
 * correct. Guided uses `guides` instead of looking for lines.
 */
export const computeUpright = (img: Pixels, mode: CameraRawUpright, guides: CameraRawSettings["geometry"]["guides"] = []): number[] | null =>
  engine.computeUpright(img, mode, guides);

/** How much of each pixel (0–1) a mask covers, on the picture as the masks see it (after Geometry). W × H of `img`, box less `pad`. */
export const maskCoverage = (img: Pixels, mask: CameraRawMask, pad = 0): Float32Array => engine.maskCoverage(img, mask, pad);

/** Remove: the best place to take a spot's pixels from (dx, dy in box fractions). */
export const findHealSource = (img: Pixels, spot: CameraRawHealSpot, pad = 0): { dx: number; dy: number } => engine.findHealSource(img, spot, pad);

/** Lens Blur's depth, estimated from the picture (0 = near, 255 = far), as a stored raster. Pass an AI subject mask to keep the subject near. */
export const estimateDepth = (img: Pixels, subject?: { width: number; height: number; data: Uint8Array } | null) => engine.estimateDepth(img, subject ?? null);

/** Depth (0–100) at a point, for picking the focus. */
export const depthAt = (depth: CameraRawSettings["lensBlur"]["depth"], at: GalleryPoint): number => engine.depthAt(depth, at);

/** The picture with Geometry (upright, manual transform, lens distortion) only — what pins are placed on. */
export const geometryOnly = (img: Pixels, s: CameraRawSettings, pad = 0): Pixels => engine.applyGeometry(img, s, pad);

/** Red/green/blue/luminance histograms (256 bins each) and the share of clipped pixels. */
export const cameraRawHistogram = (img: Pixels) => engine.histogram(img);

export type { CameraRawHistogram } from "./cameraRawEngine";

/** Guided Upright: where a point on the corrected picture lies on the uncorrected one (box 0–1; W × H gives the box's shape). */
export const sourcePoint = (s: CameraRawSettings, W: number, H: number, at: GalleryPoint): GalleryPoint => engine.sourcePoint(s, W, H, at);

/** The inverse of sourcePoint: where a point of the uncorrected picture shows on the corrected one. */
export const outputPoint = (s: CameraRawSettings, W: number, H: number, at: GalleryPoint): GalleryPoint => engine.outputPoint(s, W, H, at);

/** Defringe's 0–100 hue sliders span these arcs of the colour wheel, in degrees. */
export const DEFRINGE_ARCS = engine.DEFRINGE_ARCS;

/**
 * What the workspace asks the AI server for. `box` (Objects) is in 0–1 of
 * the picture it sends. The answer is coverage, one byte per pixel, the
 * size of that picture — or null when nothing was found.
 */
export interface CameraRawAiRequest {
  kind: "subject" | "sky" | "background" | "people" | "objects";
  box?: [number, number, number, number];
}

export interface CameraRawAi {
  /** Whether the AI server can find masks right now. */
  available: boolean;
  mask: (req: CameraRawAiRequest, img: Pixels) => Promise<Uint8ClampedArray | null>;
}
