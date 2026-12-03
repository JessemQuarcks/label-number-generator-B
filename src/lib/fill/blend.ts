/**
 * Laying a fill over a layer's pixels, in plain JavaScript so it runs the
 * same in a worker, in tests and in every browser: the W3C compositing
 * model (the one canvas and CSS use) with all the brush blend modes, plus
 * Photoshop's fill-only Behind and Clear, and Preserve Transparency.
 */
import type { FillBlendMode } from "./settings";

export interface Rgba {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

type Vec = [number, number, number];

const separable: Partial<Record<FillBlendMode, (b: number, s: number) => number>> = {
  normal: (_b, s) => s,
  behind: (_b, s) => s,
  clear: (_b, s) => s,
  multiply: (b, s) => b * s,
  screen: (b, s) => b + s - b * s,
  overlay: (b, s) => hardLight(s, b),
  darken: (b, s) => Math.min(b, s),
  lighten: (b, s) => Math.max(b, s),
  "color-dodge": (b, s) => (b === 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  "color-burn": (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  "hard-light": (b, s) => hardLight(b, s),
  "soft-light": (b, s) => {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
  },
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
};

function hardLight(b: number, s: number) {
  return s <= 0.5 ? b * 2 * s : b + (2 * s - 1) - b * (2 * s - 1);
}

/* ---------- the non-separable modes (hue, saturation, colour, luminosity) ---------- */

const lum = (c: Vec) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];

const clipColor = (c: Vec): Vec => {
  const l = lum(c);
  const n = Math.min(c[0], c[1], c[2]);
  const x = Math.max(c[0], c[1], c[2]);
  let out: Vec = [c[0], c[1], c[2]];
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n || 1)) as Vec;
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l || 1)) as Vec;
  return out;
};

const setLum = (c: Vec, l: number): Vec => {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
};

const sat = (c: Vec) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);

const setSat = (c: Vec, s: number): Vec => {
  const order = [0, 1, 2].sort((a, b) => c[a] - c[b]);
  const [lo, mid, hi] = order;
  const out: Vec = [0, 0, 0];
  if (c[hi] > c[lo]) {
    out[mid] = ((c[mid] - c[lo]) * s) / (c[hi] - c[lo]);
    out[hi] = s;
  }
  return out;
};

const nonSeparable: Partial<Record<FillBlendMode, (b: Vec, s: Vec) => Vec>> = {
  hue: (b, s) => setLum(setSat(s, sat(b)), lum(b)),
  saturation: (b, s) => setLum(setSat(b, sat(s)), lum(b)),
  color: (b, s) => setLum(s, lum(b)),
  luminosity: (b, s) => setLum(b, lum(s)),
};

/** Blend one colour (0–1 channels) onto another with `mode`, ignoring alpha. */
export const blendColor = (mode: FillBlendMode, b: Vec, s: Vec): Vec => {
  const ns = nonSeparable[mode];
  if (ns) return ns(b, s);
  const f = separable[mode] ?? separable.normal!;
  return [f(b[0], s[0]), f(b[1], s[1]), f(b[2], s[2])];
};

export interface CompositeOptions {
  mode: FillBlendMode;
  /** 0–100 */
  opacity: number;
  preserveTransparency: boolean;
}

/**
 * Lay `fill` (RGBA, same size) over `base`, limited to `coverage` (0–255 per
 * pixel). Returns new pixels; neither input is changed.
 */
export const compositeFill = (base: Rgba, fill: Rgba, coverage: Uint8ClampedArray, o: CompositeOptions): Rgba => {
  const out = new Uint8ClampedArray(base.data);
  const bd = base.data;
  const fd = fill.data;
  const opacity = Math.min(1, Math.max(0, o.opacity / 100));
  const mode = o.mode;
  const simple = mode === "normal" || mode === "behind" || mode === "clear";
  const b: Vec = [0, 0, 0];
  const s: Vec = [0, 0, 0];
  for (let p = 0; p < coverage.length; p += 1) {
    const cov = coverage[p];
    if (cov === 0) continue;
    const i = p * 4;
    const as = ((fd[i + 3] / 255) * cov * opacity) / 255;
    if (as <= 0) continue;
    const ab = bd[i + 3] / 255;

    if (mode === "clear") {
      out[i + 3] = Math.round(bd[i + 3] * (1 - as));
      continue;
    }
    if (mode === "behind") {
      if (o.preserveTransparency) continue; // nothing is both transparent and kept transparent
      const ao = ab + as * (1 - ab);
      if (ao <= 0) continue;
      for (let c = 0; c < 3; c += 1) out[i + c] = Math.round((ab * bd[i + c] + as * fd[i + c] * (1 - ab)) / ao);
      out[i + 3] = Math.round(ao * 255);
      continue;
    }

    b[0] = bd[i] / 255;
    b[1] = bd[i + 1] / 255;
    b[2] = bd[i + 2] / 255;
    s[0] = fd[i] / 255;
    s[1] = fd[i + 1] / 255;
    s[2] = fd[i + 2] / 255;
    // Where the backdrop is transparent the fill shows unblended (W3C: Cs' = (1-αb)Cs + αb·B).
    const mixed: Vec = simple ? s : blendColor(mode, b, s);
    const cs0 = (1 - ab) * s[0] + ab * mixed[0];
    const cs1 = (1 - ab) * s[1] + ab * mixed[1];
    const cs2 = (1 - ab) * s[2] + ab * mixed[2];

    if (o.preserveTransparency) {
      if (ab <= 0) continue;
      out[i] = Math.round((as * cs0 + (1 - as) * b[0]) * 255);
      out[i + 1] = Math.round((as * cs1 + (1 - as) * b[1]) * 255);
      out[i + 2] = Math.round((as * cs2 + (1 - as) * b[2]) * 255);
      continue;
    }
    const ao = as + ab * (1 - as);
    out[i] = Math.round(((as * cs0 + ab * b[0] * (1 - as)) / ao) * 255);
    out[i + 1] = Math.round(((as * cs1 + ab * b[1] * (1 - as)) / ao) * 255);
    out[i + 2] = Math.round(((as * cs2 + ab * b[2] * (1 - as)) / ao) * 255);
    out[i + 3] = Math.round(ao * 255);
  }
  return { width: base.width, height: base.height, data: out };
};

/** #rrggbb → [r, g, b], 0–255. */
export const hexRgb = (hex: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** A solid colour over a w×h area. */
export const solidRgba = (width: number, height: number, hex: string): Rgba => {
  const [r, g, bl] = hexRgb(hex);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = bl;
    data[i + 3] = 255;
  }
  return { width, height, data };
};

/** Greyscale for painting on a layer mask (Rec. 601 luma, as `toGrey`). */
export const greyRgba = (img: Rgba): Rgba => {
  const data = new Uint8ClampedArray(img.data);
  for (let i = 0; i < data.length; i += 4) {
    const y = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    data[i] = y;
    data[i + 1] = y;
    data[i + 2] = y;
  }
  return { width: img.width, height: img.height, data };
};
