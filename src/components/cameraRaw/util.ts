/**
 * Camera Raw workspace: shared types and small pure helpers (colour maths,
 * curve display, screen ↔ box coordinates). No React here.
 */
import type { CameraRawCurvePoint, CameraRawHue, CameraRawMaskComponent, CameraRawSettings, GalleryPoint } from "../../types";
import type { Pixels } from "../../lib/filters/noise";
import { CAMERA_RAW_HUES } from "../../lib/filters/cameraRaw";
import { DEFRINGE_ARCS } from "../../lib/filters/cameraRawRender";

export type S = CameraRawSettings;

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
export const RAD = Math.PI / 180;
export const DEG = 180 / Math.PI;
/** Round to a slider's step. */
export const toStep = (v: number, step: number) => (step >= 1 ? Math.round(v) : Number((Math.round(v / step) * step).toFixed(4)));

/* ---------- tools ---------- */

export type Tool = "edit" | "masking" | "heal" | "redEye" | "lensBlur" | "presets" | "zoom" | "hand" | "sampler";

/** A click-on-the-picture mode some panel turned on (eyedroppers and the like). */
export type Picker =
  | { kind: "wb" }
  | { kind: "tat"; target: TatTarget }
  | { kind: "pointColor" }
  | { kind: "fringe" }
  | { kind: "guided" }
  | { kind: "focus" }
  | { kind: "objects" };

export type TatTarget = "parametric" | "hue" | "saturation" | "luminance" | "bw";

export type BeforeAfter = "single" | "sideBySide" | "topBottom" | "split";

/** Something that edits the settings: `fn` gets the newest settings. `mode`: "coalesce" (a slider), "step" (its own undo step), "live" (inside a drag that already made one). */
export type Edit = (fn: (cur: S) => S, mode?: "coalesce" | "step" | "live") => void;

/* ---------- screen ↔ box ---------- */

export interface View {
  /** Display size of the picture, CSS px. */
  dw: number;
  dh: number;
  /** Display px of one size unit (the longer side). */
  L: number;
}

export const toScreen = (v: View, p: GalleryPoint) => ({ x: p.x * v.dw, y: p.y * v.dh });
export const toBox = (v: View, x: number, y: number): GalleryPoint => ({ x: x / v.dw, y: y / v.dh });

/** An ellipse's own axes on screen (y down), rotation anticlockwise in degrees. */
export const axes = (rotation: number) => {
  const r = rotation * RAD;
  return { ex: { x: Math.cos(r), y: -Math.sin(r) }, ey: { x: Math.sin(r), y: Math.cos(r) } };
};
export const local = (c: { x: number; y: number }, rotation: number, u: number, w: number) => {
  const { ex, ey } = axes(rotation);
  return { x: c.x + ex.x * u + ey.x * w, y: c.y + ex.y * u + ey.y * w };
};
export const unlocal = (c: { x: number; y: number }, rotation: number, x: number, y: number) => {
  const { ex, ey } = axes(rotation);
  const dx = x - c.x;
  const dy = y - c.y;
  return { u: dx * ex.x + dy * ex.y, w: dx * ey.x + dy * ey.y };
};
export const angleOf = (dx: number, dy: number) => Math.atan2(-dy, dx) * DEG;
export const norm180 = (a: number) => Math.round((((a % 360) + 540) % 360) - 180);

/* ---------- pixels ---------- */

/** The colour at a 0–1 point of a picture, averaged over 3 × 3 pixels. */
export const pixelAt = (px: Pixels, at: GalleryPoint): { r: number; g: number; b: number } => {
  const cx = clamp(Math.floor(at.x * px.width), 0, px.width - 1);
  const cy = clamp(Math.floor(at.y * px.height), 0, px.height - 1);
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = Math.max(0, cy - 1); y <= Math.min(px.height - 1, cy + 1); y += 1)
    for (let x = Math.max(0, cx - 1); x <= Math.min(px.width - 1, cx + 1); x += 1) {
      const i = (y * px.width + x) * 4;
      r += px.data[i];
      g += px.data[i + 1];
      b += px.data[i + 2];
      n += 1;
    }
  return n ? { r: Math.round(r / n), g: Math.round(g / n), b: Math.round(b / n) } : { r: 0, g: 0, b: 0 };
};

/** The exact pixel under a point (for the RGB readout). */
export const pixelExact = (px: Pixels, at: GalleryPoint) => {
  const x = clamp(Math.floor(at.x * px.width), 0, px.width - 1);
  const y = clamp(Math.floor(at.y * px.height), 0, px.height - 1);
  const i = (y * px.width + x) * 4;
  return { r: px.data[i], g: px.data[i + 1], b: px.data[i + 2] };
};

/* ---------- colour ---------- */

export const luma = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** RGB 0–255 → hue 0–360, saturation and lightness 0–1. */
export const rgbToHsl = (r: number, g: number, b: number) => {
  const R = r / 255;
  const G = g / 255;
  const B = b / 255;
  const max = Math.max(R, G, B);
  const min = Math.min(R, G, B);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === R ? ((G - B) / d) % 6 : max === G ? (B - R) / d + 2 : (R - G) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return { h, s, l };
};

export const hsl = (h: number, s: number, l: number) => `hsl(${Math.round(h)} ${Math.round(s)}% ${Math.round(l)}%)`;
export const rgbCss = (c: { r: number; g: number; b: number }) => `rgb(${c.r} ${c.g} ${c.b})`;
export const hexToRgb = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as [number, number, number];
};

/** Hue distance, degrees (0–180). */
export const hueDist = (a: number, b: number) => {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
};

/**
 * How much each Color Mixer band owns a hue: the two band centres either
 * side share it linearly (as the Targeted Adjustment tool does it).
 */
export const bandWeights = (hue: number): Partial<Record<CameraRawHue, number>> => {
  const list = CAMERA_RAW_HUES;
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i];
    const b = list[(i + 1) % list.length];
    const from = a.hue;
    const to = b.hue <= a.hue ? b.hue + 360 : b.hue;
    const h = hue < from ? hue + 360 : hue;
    if (h >= from && h <= to) {
      const t = (h - from) / (to - from);
      return { [a.key]: 1 - t, [b.key]: t };
    }
  }
  return { red: 1 };
};

/** A coloured track for a hue band's Hue slider: from the neighbour below to the one above. */
export const hueTrack = (hue: number) => `linear-gradient(to right, ${hsl(hue - 30, 80, 50)}, ${hsl(hue, 80, 50)}, ${hsl(hue + 30, 80, 50)})`;
export const satTrack = (hue: number) => `linear-gradient(to right, ${hsl(hue, 0, 50)}, ${hsl(hue, 90, 50)})`;
export const lumTrack = (hue: number) => `linear-gradient(to right, ${hsl(hue, 70, 12)}, ${hsl(hue, 80, 50)}, ${hsl(hue, 70, 88)})`;
export const RAINBOW = "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)";
export const TEMP_TRACK = "linear-gradient(to right, #3f6fd8, #ddd, #e0b030)";
export const TINT_TRACK = "linear-gradient(to right, #3fb33f, #ddd, #c63fc6)";
export const GRAY_TRACK = "linear-gradient(to right, #111, #eee)";

/* ---------- curves (for display; the engine has its own) ---------- */

/** A smooth curve through points (monotone cubic), sampled 0–255. */
export const curveTable = (pts: CameraRawCurvePoint[]): number[] => {
  const p = [...pts].sort((a, b) => a.x - b.x);
  const out = new Array<number>(256);
  if (p.length < 2) {
    for (let i = 0; i < 256; i += 1) out[i] = i;
    return out;
  }
  const n = p.length;
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    dx.push(Math.max(1e-6, p[i + 1].x - p[i].x));
    m.push((p[i + 1].y - p[i].y) / dx[i]);
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i += 1) t.push(m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2);
  t.push(m[n - 2]);
  for (let i = 0; i < n - 1; i += 1) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const h = a * a + b * b;
    if (h > 9) {
      const k = 3 / Math.sqrt(h);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  let seg = 0;
  for (let x = 0; x < 256; x += 1) {
    if (x <= p[0].x) {
      out[x] = p[0].y;
      continue;
    }
    if (x >= p[n - 1].x) {
      out[x] = p[n - 1].y;
      continue;
    }
    while (seg < n - 2 && x > p[seg + 1].x) seg += 1;
    const h = dx[seg];
    const s = (x - p[seg].x) / h;
    const h00 = 2 * s ** 3 - 3 * s ** 2 + 1;
    const h10 = s ** 3 - 2 * s ** 2 + s;
    const h01 = -2 * s ** 3 + 3 * s ** 2;
    const h11 = s ** 3 - s ** 2;
    out[x] = clamp(h00 * p[seg].y + h10 * h * t[seg] + h01 * p[seg + 1].y + h11 * h * t[seg + 1], 0, 255);
  }
  return out;
};

/** The parametric curve, roughly as Camera Raw draws it: each region bends its stretch of the line. */
export const parametricTable = (c: S["curve"]["parametric"]): number[] => {
  const [s0, s1, s2] = c.splits.map((v) => v / 100);
  const regions: [number, number, number][] = [
    [0, s0, c.shadows],
    [s0, s1, c.darks],
    [s1, s2, c.lights],
    [s2, 1, c.highlights],
  ];
  const out = new Array<number>(256);
  for (let i = 0; i < 256; i += 1) {
    const x = i / 255;
    let y = x;
    for (const [a, b, amt] of regions) {
      const w = Math.max(0.02, b - a);
      const lo = a - w / 2;
      const hi = b + w / 2;
      if (x <= lo || x >= hi) continue;
      const t = (x - lo) / (hi - lo);
      y += (amt / 100) * 0.22 * Math.sin(Math.PI * t) ** 2 * Math.min(1, w * 3);
    }
    out[i] = clamp(y, 0, 1) * 255;
  }
  return out;
};

/** Which parametric region a tone (0–255) falls in. */
export const regionOf = (tone: number, splits: [number, number, number]): "shadows" | "darks" | "lights" | "highlights" => {
  const v = (tone / 255) * 100;
  return v < splits[0] ? "shadows" : v < splits[1] ? "darks" : v < splits[2] ? "lights" : "highlights";
};

/* ---------- defringe hue ranges ---------- */

/** Defringe's 0–100 hue scales, in degrees: purple runs blue → magenta, green yellow-green → aqua. */
export const PURPLE_HUES: [number, number] = DEFRINGE_ARCS.purple;
export const GREEN_HUES: [number, number] = DEFRINGE_ARCS.green;
export const hueToScale = (h: number, [a, b]: [number, number]) => clamp(((h - a) / (b - a)) * 100, 0, 100);

/* ---------- misc ---------- */

export const sizePct = (v: number) => Math.round(v * 1000) / 10;
export const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform ?? "");

/** Where a component's pin sits. */
export const componentCentre = (c: CameraRawMaskComponent): GalleryPoint | null => {
  if (c.kind === "radial") return { x: c.x, y: c.y };
  if (c.kind === "linear") return { x: (c.x0 + c.x1) / 2, y: (c.y0 + c.y1) / 2 };
  if (c.kind === "brush") {
    const p = c.strokes[0]?.points[0];
    return p ?? null;
  }
  return null;
};

