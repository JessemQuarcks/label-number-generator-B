/**
 * Camera Raw's image processing: Filter ▸ Camera Raw Filter on plain RGBA
 * pixels. The public API (defaults, catalogue, helpers) is in ./cameraRaw.ts,
 * which re-exports what is here.
 *
 * Pure functions of their input — no DOM — so the render runs in the filter
 * worker, many times over as sliders move. The order things happen in is
 * Camera Raw's own, as near as a filter on an already-rendered picture can
 * follow it:
 *
 *  1. Geometry — Upright, the manual Transform sliders, lens Distortion and
 *     Constrain Crop, as one output → source mapping sampled bilinearly on
 *     premultiplied colour. Everything placed on the picture afterwards
 *     (masks, spots, eyes, focus) sits on the corrected picture.
 *  2. Optics — lateral chromatic aberration (red and blue re-scaled about
 *     the centre to line up with green), Defringe, lens vignetting.
 *  3. Healing / Remove spots, then Red Eye.
 *  4. Global colour and tone: profile, white balance, exposure, the
 *     local-adaptive Highlights / Shadows, Contrast, Whites, Blacks,
 *     Texture, Clarity, Dehaze, curves, Color Mixer or B&W Mix, Point
 *     Color, Vibrance / Saturation, Color Grading and Calibration.
 *  5. Masks — each one's local sliders, blended in by its coverage.
 *  6. Detail — noise reduction on luminance and colour, then sharpening.
 *  7. Lens Blur — blur by depth, with shaped bokeh.
 *  8. Effects — post-crop vignetting and grain.
 *
 * Every stage whose sliders are at their defaults is skipped, so the
 * default settings give back the input byte for byte — and, as importantly,
 * a few sliders cost only the stages they need.
 *
 * Working space: colour is kept as straight (not premultiplied) float
 * planes in sRGB-encoded 0–1 values, which is where tone and colour
 * controls feel right; white balance, exposure, calibration, lens
 * vignetting and Lens Blur's bokeh are done in linear light, where light
 * adds up as it does in a camera. Anything that blurs weights its samples
 * by alpha, so see-through pixels (stored as black) never darken an edge.
 *
 * Big blurs — the base layers Shadows, Highlights, Clarity and Dehaze
 * measure the picture against — run at reduced size: a base that wide holds
 * no fine detail, and an edge-aware guided filter, solved small and applied
 * at full size, keeps its edges where the picture's are, so the local tone
 * controls don't leave halos round high-contrast edges.
 */
import type {
  CameraRawBands,
  CameraRawBokeh,
  CameraRawBrushStroke,
  CameraRawCurvePoint,
  CameraRawEye,
  CameraRawHealSpot,
  CameraRawHue,
  CameraRawLocal,
  CameraRawMask,
  CameraRawMaskComponent,
  CameraRawRaster,
  CameraRawSettings,
  CameraRawUpright,
  GalleryPoint,
} from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import type { Inside, PlaneOp } from "./blur";
import { fitPixels, gaussianPlane, irisInside, kernelOp } from "./blur";
import { lensLevels } from "./blurGallery";
import { progressSpan, reportProgress } from "../jobs/progress";
// A cycle (cameraRaw.ts re-exports this file), so these are only ever used inside functions, never while the modules load.
import { CAMERA_RAW_LIMITS, cameraRawProfile, decodeRaster, encodeRaster } from "./cameraRaw";

export interface CameraRawHistogram {
  r: Uint32Array;
  g: Uint32Array;
  b: Uint32Array;
  l: Uint32Array;
  /** Share (0–1) of drawn pixels with any channel at 0 / at 255. */
  shadowClip: number;
  highlightClip: number;
  /** Drawn pixels counted. */
  count: number;
}

/* -------------------------------------------------------------------------
 * Small helpers
 * ---------------------------------------------------------------------- */

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
/** Smoothstep from a to b (a < b); a step at a when they meet. */
const smooth = (a: number, b: number, x: number) => {
  if (b <= a) return x < a ? 0 : 1;
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a);
  return t * t * (3 - 2 * t);
};
const RAD = Math.PI / 180;
/** Luma of sRGB-encoded values (Rec. 601 weights, as the rest of the app uses). */
const LR = 0.299;
const LG = 0.587;
const LB = 0.114;
const luma = (r: number, g: number, b: number) => LR * r + LG * g + LB * b;
/** Luminance weights of linear light (Rec. 709). */
const YR = 0.2126;
const YG = 0.7152;
const YB = 0.0722;

/** Squared distance from (px, py) to the segment (ax, ay)–(bx, by). */
const segDist2 = (px: number, py: number, ax: number, ay: number, bx: number, by: number) => {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = ax + t * dx - px;
  const ey = ay + t * dy - py;
  return ex * ex + ey * ey;
};

/** Percentile (0–1) of a sample array, by sorting a copy. */
const percentile = (v: Float32Array | number[], q: number) => {
  if (!v.length) return 0;
  const s = Float32Array.from(v).sort();
  return s[clamp(Math.round(q * (s.length - 1)), 0, s.length - 1)];
};

/* ---------- 3 × 3 matrices (row-major) ---------- */

type M3 = number[];
const M_ID: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const mul3 = (a: M3, b: M3): M3 => {
  const o = new Array<number>(9);
  for (let i = 0; i < 3; i += 1)
    for (let j = 0; j < 3; j += 1) o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return o;
};
const inv3 = (m: M3): M3 | null => {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const k = 1 / det;
  return [A * k, -(b * i - c * h) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, -(a * f - c * d) * k, C * k, -(a * h - b * g) * k, (a * e - b * d) * k];
};
/** A point through a homography. */
const hmap = (m: M3, x: number, y: number): [number, number] => {
  const w = m[6] * x + m[7] * y + m[8];
  const k = Math.abs(w) < 1e-9 ? 1e9 : 1 / w;
  return [(m[0] * x + m[1] * y + m[2]) * k, (m[3] * x + m[4] * y + m[5]) * k];
};

/* -------------------------------------------------------------------------
 * The frame: the layer's box inside the (padded) buffer
 * ---------------------------------------------------------------------- */

interface Frame {
  W: number;
  H: number;
  /** Buffer px of the box's top-left corner, and its size. */
  ox: number;
  oy: number;
  w: number;
  h: number;
  /** The box's longer side, px: the unit of every size. */
  L: number;
  /** Buffer px per document pixel. */
  px: number;
}

const frameOf = (W: number, H: number, pad: number, pxScale: number): Frame => {
  const p = Math.max(0, Math.min(pad, Math.floor((Math.min(W, H) - 1) / 2)));
  const w = Math.max(1, W - 2 * p);
  const h = Math.max(1, H - 2 * p);
  return { W, H, ox: p, oy: p, w, h, L: Math.max(w, h), px: pxScale > 0 ? pxScale : 1 };
};

/** A box point (0–1) in buffer px, on the pixel-centre grid (pixel i's centre is at i). */
const bx = (f: Frame, x: number) => f.ox + x * f.w - 0.5;
const by = (f: Frame, y: number) => f.oy + y * f.h - 0.5;

/* -------------------------------------------------------------------------
 * Planes: straight colour, sRGB-encoded 0–1, plus alpha 0–1
 * ---------------------------------------------------------------------- */

interface Planes {
  W: number;
  H: number;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  a: Float32Array;
  /** Every pixel fully opaque: blurs needn't weight by alpha. */
  opaque: boolean;
}

const toPlanes = (img: Pixels): Planes => {
  const n = img.width * img.height;
  const d = img.data;
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);
  const a = new Float32Array(n);
  let opaque = true;
  const k = 1 / 255;
  for (let i = 0, j = 0; i < n; i += 1, j += 4) {
    r[i] = d[j] * k;
    g[i] = d[j + 1] * k;
    b[i] = d[j + 2] * k;
    a[i] = d[j + 3] * k;
    if (d[j + 3] !== 255) opaque = false;
  }
  return { W: img.width, H: img.height, r, g, b, a, opaque };
};

const fromPlanes = (p: Planes): Pixels => {
  const n = p.W * p.H;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0, j = 0; i < n; i += 1, j += 4) {
    // A clamped array clips and rounds as it stores.
    out[j] = p.r[i] * 255;
    out[j + 1] = p.g[i] * 255;
    out[j + 2] = p.b[i] * 255;
    out[j + 3] = p.a[i] * 255;
  }
  return { width: p.W, height: p.H, data: out };
};

const copyPlanes = (p: Planes): Planes => ({ ...p, r: p.r.slice(), g: p.g.slice(), b: p.b.slice(), a: p.a.slice() });

const lumaPlane = (p: Planes): Float32Array => {
  const n = p.W * p.H;
  const y = new Float32Array(n);
  for (let i = 0; i < n; i += 1) y[i] = LR * p.r[i] + LG * p.g[i] + LB * p.b[i];
  return y;
};

/* ---------- sRGB ⇄ linear, by table ---------- */

const LIN_N = 4096;
const GAM_MAX = 16;
const GAM_SQRT = Math.sqrt(GAM_MAX);
let linLut: Float32Array | null = null;
let gamLut: Float32Array | null = null;
const srgbToLinExact = (v: number) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const linToSrgbExact = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
const luts = () => {
  if (!linLut || !gamLut) {
    linLut = new Float32Array(LIN_N + 2);
    gamLut = new Float32Array(LIN_N + 2);
    for (let i = 0; i <= LIN_N + 1; i += 1) {
      linLut[i] = srgbToLinExact(i / LIN_N);
      // Indexed by the square root of linear light (even steps where the curve bends most), up to
      // GAM_MAX: exposure and white balance push highlights past white before tone brings them back.
      const s = (i / LIN_N) * GAM_SQRT;
      gamLut[i] = linToSrgbExact(s * s);
    }
  }
  return { lin: linLut, gam: gamLut };
};
/** sRGB-encoded → linear light. Negative values mirror; above 1 is worked out exactly. */
const toLin = (v: number, lut: Float32Array): number => {
  if (v <= 0) return v < 0 ? -srgbToLinExact(-v) : 0;
  if (v >= 1) return v === 1 ? 1 : srgbToLinExact(v);
  const x = v * LIN_N;
  const i = x | 0;
  return lut[i] + (lut[i + 1] - lut[i]) * (x - i);
};
/** Linear light → sRGB-encoded. */
const toGam = (v: number, lut: Float32Array): number => {
  if (v <= 0) return v < 0 ? -linToSrgbExact(-v) : 0;
  if (v >= GAM_MAX) return linToSrgbExact(v);
  const x = Math.sqrt(v) * (LIN_N / GAM_SQRT);
  const i = x | 0;
  return lut[i] + (lut[i + 1] - lut[i]) * (x - i);
};

/* ---------- HSV ---------- */

/** Hue (degrees, 0–360) of an RGB colour; 0 for greys. */
const hueOf = (r: number, g: number, b: number) => {
  const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
  const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
  const d = mx - mn;
  if (d <= 1e-9) return 0;
  let h: number;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
};

/** Fill `out` with the RGB of HSV (h degrees, s and v 0–1). */
const hsvInto = (h: number, s: number, v: number, out: Float64Array) => {
  let hh = h % 360;
  if (hh < 0) hh += 360;
  hh /= 60;
  const i = Math.floor(hh);
  const f = hh - i;
  const p = v * (1 - s);
  const q = v * (1 - s * f);
  const t = v * (1 - s * (1 - f));
  switch (i) {
    case 0:
      out[0] = v;
      out[1] = t;
      out[2] = p;
      break;
    case 1:
      out[0] = q;
      out[1] = v;
      out[2] = p;
      break;
    case 2:
      out[0] = p;
      out[1] = v;
      out[2] = t;
      break;
    case 3:
      out[0] = p;
      out[1] = q;
      out[2] = v;
      break;
    case 4:
      out[0] = t;
      out[1] = p;
      out[2] = v;
      break;
    default:
      out[0] = v;
      out[1] = p;
      out[2] = q;
  }
};

/** A hue's colour at full saturation, less its own luma: a tint to add that leaves brightness alone. */
const tintVector = (hue: number): [number, number, number] => {
  const c = new Float64Array(3);
  hsvInto(hue, 1, 1, c);
  const y = luma(c[0], c[1], c[2]);
  return [c[0] - y, c[1] - y, c[2] - y];
};

/* -------------------------------------------------------------------------
 * Blurs and base layers
 * ---------------------------------------------------------------------- */

/** A Gaussian of a straight-colour plane weighted by alpha, so see-through pixels never pull an edge towards black. */
const gaussA = (p: Float32Array, P: Planes, sigma: number): Float32Array => gaussW(p, P.opaque ? null : P.a, P.W, P.H, sigma);

/** The same with the weights given (null: all opaque). */
const gaussW = (p: Float32Array, al: Float32Array | null, W: number, H: number, sigma: number): Float32Array => {
  if (!al) return gauss(p, W, H, sigma);
  const n = p.length;
  const pa = new Float32Array(n);
  for (let i = 0; i < n; i += 1) pa[i] = p[i] * al[i];
  const num = gauss(pa, W, H, sigma);
  const den = gauss(al, W, H, sigma);
  for (let i = 0; i < n; i += 1) num[i] = den[i] > 1e-4 ? num[i] / den[i] : p[i];
  return num;
};

/**
 * A plane with its see-through pixels filled from what is drawn nearby
 * (normalised convolution), so a base layer measured on it doesn't see
 * transparent black as dark picture.
 */
const filled = (p: Float32Array, P: Planes, sigma: number): Float32Array => {
  if (P.opaque) return p;
  const s = gaussA(p, P, sigma);
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 1) out[i] = p[i] * P.a[i] + s[i] * (1 - P.a[i]);
  return out;
};

/** One horizontal pass of a (2r+1) box mean, the window cut at the row's ends (and its count with it). */
const boxRows = (src: Float32Array, dst: Float32Array, W: number, H: number, r: number) => {
  const inv = new Float64Array(2 * r + 2);
  for (let k = 1; k < inv.length; k += 1) inv[k] = 1 / k;
  for (let y = 0; y < H; y += 1) {
    const row = y * W;
    let sum = 0;
    let cnt = 0;
    const first = Math.min(r, W - 1);
    for (let x = 0; x <= first; x += 1) sum += src[row + x];
    cnt = first + 1;
    for (let x = 0; x < W; x += 1) {
      dst[row + x] = sum * inv[cnt];
      const add = x + r + 1;
      const sub = x - r;
      if (add < W) {
        sum += src[row + add];
        cnt += 1;
      }
      if (sub >= 0) {
        sum -= src[row + sub];
        cnt -= 1;
      }
    }
  }
};

/** The same, down the columns — a row of running sums at a time, so memory is read in order. */
const boxCols = (src: Float32Array, dst: Float32Array, W: number, H: number, r: number) => {
  const sums = new Float64Array(W);
  let cnt = 0;
  for (let y = 0; y <= Math.min(r, H - 1); y += 1) {
    const row = y * W;
    for (let x = 0; x < W; x += 1) sums[x] += src[row + x];
    cnt += 1;
  }
  for (let y = 0; y < H; y += 1) {
    const row = y * W;
    const k = 1 / cnt;
    for (let x = 0; x < W; x += 1) dst[row + x] = sums[x] * k;
    const add = y + r + 1;
    const sub = y - r;
    if (add < H) {
      const ar = add * W;
      for (let x = 0; x < W; x += 1) sums[x] += src[ar + x];
      cnt += 1;
    }
    if (sub >= 0) {
      const sr = sub * W;
      for (let x = 0; x < W; x += 1) sums[x] -= src[sr + x];
      cnt -= 1;
    }
  }
};

/** Mean over a (2r+1)² box, the window cut at the edges (and the count with it). */
const boxMean = (p: Float32Array, W: number, H: number, r: number): Float32Array => {
  if (r < 1) return p.slice();
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  boxRows(p, tmp, W, H, r);
  boxCols(tmp, out, W, H, r);
  return out;
};

/** A normalised bell-curve kernel reaching 2.5σ (at most 3 px: wider blurs use box passes). */
const gaussKernel = (sigma: number): Float32Array => {
  const r = Math.min(3, Math.max(1, Math.ceil(sigma * 2.5)));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i += 1) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + r] = v;
    sum += v;
  }
  for (let i = 0; i < k.length; i += 1) k[i] /= sum;
  return k;
};

/**
 * Separable convolution with a small symmetric kernel (reach ≤ 3 px),
 * edges repeated. Written out tap by tap: a fixed seven-tap sum in the
 * interior runs several times faster than a loop over the kernel.
 */
const convSep = (p: Float32Array, W: number, H: number, kernel: Float32Array): Float32Array => {
  const r = (kernel.length - 1) >> 1;
  const k0 = kernel[r];
  const k1 = r >= 1 ? kernel[r + 1] : 0;
  const k2 = r >= 2 ? kernel[r + 2] : 0;
  const k3 = r >= 3 ? kernel[r + 3] : 0;
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  const at = (row: number, x: number) => p[row + (x < 0 ? 0 : x >= W ? W - 1 : x)];
  for (let y = 0; y < H; y += 1) {
    const row = y * W;
    for (let x = 0; x < W; x += 1) {
      if (x >= 3 && x < W - 3) {
        const q = row + x;
        tmp[q] = k0 * p[q] + k1 * (p[q - 1] + p[q + 1]) + k2 * (p[q - 2] + p[q + 2]) + k3 * (p[q - 3] + p[q + 3]);
      } else {
        tmp[row + x] = k0 * at(row, x) + k1 * (at(row, x - 1) + at(row, x + 1)) + k2 * (at(row, x - 2) + at(row, x + 2)) + k3 * (at(row, x - 3) + at(row, x + 3));
      }
    }
  }
  const rowOf = (y: number) => (y < 0 ? 0 : y >= H ? H - 1 : y) * W;
  for (let y = 0; y < H; y += 1) {
    const o = y * W;
    const m1 = rowOf(y - 1);
    const p1 = rowOf(y + 1);
    const m2 = rowOf(y - 2);
    const p2 = rowOf(y + 2);
    const m3 = rowOf(y - 3);
    const p3 = rowOf(y + 3);
    for (let x = 0; x < W; x += 1) out[o + x] = k0 * tmp[o + x] + k1 * (tmp[m1 + x] + tmp[p1 + x]) + k2 * (tmp[m2 + x] + tmp[p2 + x]) + k3 * (tmp[m3 + x] + tmp[p3 + x]);
  }
  return out;
};

/**
 * A Gaussian of a plane, never changing the one it is given. Small ones are
 * true kernels; from σ = 1.2 px three box passes stand in (sized so their
 * spread matches σ exactly — within a couple of per cent of the true bell
 * curve), whose cost doesn't grow with the radius.
 */
const gauss = (p: Float32Array, W: number, H: number, sigma: number): Float32Array => {
  if (sigma < 0.05) return p.slice();
  if (sigma >= 24) return gaussianPlane(p.slice(), W, H, sigma);
  if (sigma < 1.2) return convSep(p, W, H, gaussKernel(sigma));
  const n = 3;
  const ideal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let wl = Math.floor(ideal);
  if (wl % 2 === 0) wl -= 1;
  const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - n * wl * wl - 4 * n * wl - 3 * n) / (-4 * wl - 4));
  let a = p.slice();
  let b = new Float32Array(p.length);
  for (let k = 0; k < n; k += 1) {
    const r = ((k < m ? wl : wu) - 1) / 2;
    boxRows(a, b, W, H, r);
    [a, b] = [b, a];
  }
  for (let k = 0; k < n; k += 1) {
    const r = ((k < m ? wl : wu) - 1) / 2;
    boxCols(a, b, W, H, r);
    [a, b] = [b, a];
  }
  return a;
};

/** A plane at 1/f of its size, each reduced pixel the mean of its f × f block. */
const shrink = (p: Float32Array, W: number, H: number, f: number) => {
  const w = Math.ceil(W / f);
  const h = Math.ceil(H / f);
  const sum = new Float32Array(w * h);
  const col = new Int32Array(W);
  for (let x = 0; x < W; x += 1) col[x] = (x / f) | 0;
  for (let y = 0; y < H; y += 1) {
    const ry = ((y / f) | 0) * w;
    const row = y * W;
    for (let x = 0; x < W; x += 1) sum[ry + col[x]] += p[row + x];
  }
  // Every block holds f × f pixels but the last row and column of blocks, which may hold fewer.
  const lastW = W - (w - 1) * f;
  const lastH = H - (h - 1) * f;
  for (let y = 0; y < h; y += 1) {
    const bh = y === h - 1 ? lastH : f;
    for (let x = 0; x < w; x += 1) sum[y * w + x] /= bh * (x === w - 1 ? lastW : f);
  }
  return { p: sum, w, h };
};

/** A reduced plane (see shrink) back at W × H, bilinearly between the reduced pixels' centres. */
const grow = (p: Float32Array, w: number, h: number, W: number, H: number, f: number): Float32Array => {
  const out = new Float32Array(W * H);
  const x0 = new Int32Array(W);
  const x1 = new Int32Array(W);
  const tx = new Float32Array(W);
  for (let x = 0; x < W; x += 1) {
    const u = clamp((x + 0.5) / f - 0.5, 0, w - 1);
    x0[x] = Math.floor(u);
    x1[x] = Math.min(w - 1, x0[x] + 1);
    tx[x] = u - x0[x];
  }
  for (let y = 0; y < H; y += 1) {
    const v = clamp((y + 0.5) / f - 0.5, 0, h - 1);
    const y0 = Math.floor(v);
    const y1 = Math.min(h - 1, y0 + 1);
    const ty = v - y0;
    const r0 = y0 * w;
    const r1 = y1 * w;
    const row = y * W;
    for (let x = 0; x < W; x += 1) {
      const a = p[r0 + x0[x]] + (p[r0 + x1[x]] - p[r0 + x0[x]]) * tx[x];
      const b = p[r1 + x0[x]] + (p[r1 + x1[x]] - p[r1 + x0[x]]) * tx[x];
      out[row + x] = a + (b - a) * ty;
    }
  }
  return out;
};

/**
 * The guided filter (He, Sun & Tang): `p` smoothed over radius `r` while
 * following the edges of the guide `I` — where the guide changes by much
 * more than √eps, so does the result. Solved on a reduced copy when the
 * radius is big (its coefficients are smooth anyway) and applied to the
 * full-size guide, so edges stay sharp: the "fast guided filter".
 */
const guidedMany = (I: Float32Array, ps: Float32Array[], W: number, H: number, r: number, eps: number): Float32Array[] => {
  const f = Math.max(1, Math.floor(r / 4));
  const Is = f > 1 ? shrink(I, W, H, f) : { p: I, w: W, h: H };
  const w = Is.w;
  const h = Is.h;
  const rs = Math.max(1, Math.round(r / f));
  const n = w * h;
  const ii = new Float32Array(n);
  for (let i = 0; i < n; i += 1) ii[i] = Is.p[i] * Is.p[i];
  // The guide's own statistics are shared by every plane it guides.
  const mI = boxMean(Is.p, w, h, rs);
  const mII = boxMean(ii, w, h, rs);
  return ps.map((p) => {
    const self = p === I;
    const ps2 = self ? Is : f > 1 ? shrink(p, W, H, f) : { p, w: W, h: H };
    let mP = mI;
    let mIP = mII;
    if (!self) {
      const ip = new Float32Array(n);
      for (let i = 0; i < n; i += 1) ip[i] = Is.p[i] * ps2.p[i];
      mP = boxMean(ps2.p, w, h, rs);
      mIP = boxMean(ip, w, h, rs);
    }
    const a = new Float32Array(n);
    const b = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const v = mII[i] - mI[i] * mI[i];
      const c = mIP[i] - mI[i] * mP[i];
      a[i] = c / (v + eps);
      b[i] = mP[i] - a[i] * mI[i];
    }
    let mA = boxMean(a, w, h, rs);
    let mB = boxMean(b, w, h, rs);
    if (f > 1) {
      mA = grow(mA, w, h, W, H, f);
      mB = grow(mB, w, h, W, H, f);
    }
    const out = mA;
    for (let i = 0; i < W * H; i += 1) out[i] = mA[i] * I[i] + mB[i];
    return out;
  });
};

const guided = (I: Float32Array, p: Float32Array, W: number, H: number, r: number, eps: number): Float32Array => guidedMany(I, [p], W, H, r, eps)[0];

/** Minimum over a (2r+1)² square (separable: rows, then columns). */
const minFilter = (p: Float32Array, W: number, H: number, r: number): Float32Array => {
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let m = Infinity;
      for (let k = Math.max(0, x - r); k <= Math.min(W - 1, x + r); k += 1) if (p[y * W + k] < m) m = p[y * W + k];
      tmp[y * W + x] = m;
    }
  }
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let m = Infinity;
      for (let k = Math.max(0, y - r); k <= Math.min(H - 1, y + r); k += 1) if (tmp[k * W + x] < m) m = tmp[k * W + x];
      out[y * W + x] = m;
    }
  }
  return out;
};

/** Maximum over a (2r+1)² square. */
const maxFilter = (p: Float32Array, W: number, H: number, r: number): Float32Array => {
  const neg = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 1) neg[i] = -p[i];
  const m = minFilter(neg, W, H, r);
  for (let i = 0; i < m.length; i += 1) m[i] = -m[i];
  return m;
};

/** Gradient magnitude (Sobel, scaled so a hard 0 → 1 step reads about 1). */
const gradient = (p: Float32Array, W: number, H: number): Float32Array => {
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    const ym = (y > 0 ? y - 1 : 0) * W;
    const y0 = y * W;
    const yp = (y < H - 1 ? y + 1 : y) * W;
    for (let x = 0; x < W; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < W - 1 ? x + 1 : x;
      const gx = p[ym + xp] + 2 * p[y0 + xp] + p[yp + xp] - p[ym + xm] - 2 * p[y0 + xm] - p[yp + xm];
      const gy = p[yp + xm] + 2 * p[yp + x] + p[yp + xp] - p[ym + xm] - 2 * p[ym + x] - p[ym + xp];
      out[y0 + x] = Math.sqrt(gx * gx + gy * gy) / 4;
    }
  }
  return out;
};

/** Bilinear sample of a plane at (x, y) on the pixel-centre grid, edges repeated. */
const sampleClamped = (p: Float32Array, W: number, H: number, x: number, y: number) => {
  const xc = x < 0 ? 0 : x > W - 1 ? W - 1 : x;
  const yc = y < 0 ? 0 : y > H - 1 ? H - 1 : y;
  const x0 = xc | 0;
  const y0 = yc | 0;
  const x1 = x0 + 1 < W ? x0 + 1 : x0;
  const y1 = y0 + 1 < H ? y0 + 1 : y0;
  const tx = xc - x0;
  const ty = yc - y0;
  const a = p[y0 * W + x0] + (p[y0 * W + x1] - p[y0 * W + x0]) * tx;
  const b = p[y1 * W + x0] + (p[y1 * W + x1] - p[y1 * W + x0]) * tx;
  return a + (b - a) * ty;
};

/** A stored raster (coverage over the box) sampled at every buffer pixel: 0–1, zero outside the box. */
const rasterPlane = (r: CameraRawRaster | { width: number; height: number; data: Uint8Array }, f: Frame): Float32Array => {
  const rw = Math.max(1, r.width);
  const rh = Math.max(1, r.height);
  const bytes = typeof r.data === "string" ? decodeRaster(r.data, rw * rh) : r.data;
  const src = new Float32Array(rw * rh);
  for (let i = 0; i < src.length; i += 1) src[i] = (bytes[i] ?? 0) / 255;
  const out = new Float32Array(f.W * f.H);
  for (let y = 0; y < f.H; y += 1) {
    const v = ((y + 0.5 - f.oy) / f.h) * rh - 0.5;
    if (y < f.oy || y >= f.oy + f.h) continue;
    for (let x = f.ox; x < f.ox + f.w; x += 1) {
      const u = ((x + 0.5 - f.ox) / f.w) * rw - 0.5;
      out[y * f.W + x] = sampleClamped(src, rw, rh, u, v);
    }
  }
  return out;
};

/* -------------------------------------------------------------------------
 * 1. Geometry
 * ---------------------------------------------------------------------- */

/*
 * Geometry is worked in "centred" coordinates: the box's centre at 0, its
 * longer side spanning −0.5…0.5, y down. Every transform is a homography
 * there except lens Distortion, which is radial. The chain, source to
 * output, is Camera Raw's: lens correction, then Upright, then the manual
 * Transform sliders (perspective, rotate, aspect, scale, offset). Rendering
 * runs it backwards: each output pixel asks where it came from.
 */

type Geometry = CameraRawSettings["geometry"];

/** Box (0–1) → centred, as a matrix. */
const boxToCentred = (f: Frame): M3 => [f.w / f.L, 0, -0.5 * (f.w / f.L), 0, f.h / f.L, -0.5 * (f.h / f.L), 0, 0, 1];

const uprightOn = (g: Geometry) => g.upright !== "off" && Array.isArray(g.uprightMatrix) && g.uprightMatrix.length === 9 && g.uprightMatrix.every(Number.isFinite);

const manualOn = (g: Geometry) => !!(g.vertical || g.horizontal || g.rotate || g.aspect || (g.scale !== 100 && g.scale > 0) || g.offsetX || g.offsetY);

const geometryOn = (s: CameraRawSettings) => uprightOn(s.geometry) || manualOn(s.geometry) || !!s.optics.distortion;

/**
 * The manual Transform, source → output, in centred coordinates.
 *  - Vertical: − widens the top (buildings shot looking up stand straight), + the bottom.
 *  - Horizontal: − widens the left side, + the right.
 *  - Rotate: degrees clockwise. Aspect: + stretches across, − up and down.
 *  - Scale: about the centre. Offset X: + moves the picture right; Offset Y: + moves it up.
 */
const manualForward = (g: Geometry, f: Frame): M3 => {
  const kv = (clamp(g.vertical, -100, 100) / 100) * 0.8;
  const kh = (clamp(g.horizontal, -100, 100) / 100) * 0.8;
  const P: M3 = [1, 0, 0, 0, 1, 0, -kh, -kv, 1];
  const t = clamp(g.rotate, -45, 45) * RAD;
  const R: M3 = [Math.cos(t), -Math.sin(t), 0, Math.sin(t), Math.cos(t), 0, 0, 0, 1];
  const a = clamp(g.aspect, -100, 100);
  const A: M3 = [1 + Math.max(0, a) / 200, 0, 0, 0, 1 + Math.max(0, -a) / 200, 0, 0, 0, 1];
  const k = clamp(g.scale > 0 ? g.scale : 100, 10, 400) / 100;
  const S: M3 = [k, 0, 0, 0, k, 0, 0, 0, 1];
  const T: M3 = [1, 0, (clamp(g.offsetX, -100, 100) / 100) * 0.5 * (f.w / f.L), 0, 1, (-clamp(g.offsetY, -100, 100) / 100) * 0.5 * (f.h / f.L), 0, 0, 1];
  return mul3(T, mul3(S, mul3(A, mul3(R, P))));
};

interface GeoMap {
  /** Output centred → (undistorted) source centred. */
  G: M3;
  /** Distortion: a source radius is r · (1 − kd · (r / rMax)²). */
  kd: number;
  rMax: number;
}

/** The output → source mapping for these settings at zoom 1 (before Constrain Crop). */
const baseMap = (s: CameraRawSettings, f: Frame): { G0: M3; kd: number; rMax: number } => {
  const g = s.geometry;
  let G0 = M_ID;
  if (manualOn(g)) G0 = inv3(manualForward(g, f)) ?? M_ID;
  if (uprightOn(g)) {
    const C = boxToCentred(f);
    const Ci = inv3(C) ?? M_ID;
    G0 = mul3(mul3(C, mul3(g.uprightMatrix as number[], Ci)), G0);
  }
  const rMax = 0.5 * Math.sqrt((f.w / f.L) ** 2 + (f.h / f.L) ** 2);
  return { G0, kd: (clamp(s.optics.distortion, -100, 100) / 100) * 0.25, rMax };
};

const mapPoint = (m: GeoMap, u: number, v: number): [number, number] => {
  let [x, y] = hmap(m.G, u, v);
  if (m.kd) {
    const q = (x * x + y * y) / (m.rMax * m.rMax);
    const k = 1 - m.kd * q;
    x *= k;
    y *= k;
  }
  return [x, y];
};

/**
 * Constrain Crop: the least zoom (≥ 1) at which every point of the output
 * box's edge comes from inside the picture, so no empty corners show.
 */
const cropZoom = (G0: M3, kd: number, rMax: number, f: Frame): number => {
  // The outermost pixel centres: a bilinear sample beyond them would mix in the empty outside.
  const hw = f.w / f.L / 2 - 0.5 / f.L;
  const hh = f.h / f.L / 2 - 0.5 / f.L;
  const N = 48;
  const ok = (z: number) => {
    const m: GeoMap = { G: mul3(G0, [1 / z, 0, 0, 0, 1 / z, 0, 0, 0, 1]), kd, rMax };
    for (let i = 0; i <= N; i += 1) {
      const t = -1 + (2 * i) / N;
      for (const [u, v] of [
        [t * hw, -hh],
        [t * hw, hh],
        [-hw, t * hh],
        [hw, t * hh],
      ]) {
        const [x, y] = mapPoint(m, u, v);
        if (!(Math.abs(x) <= hw - 1e-7 && Math.abs(y) <= hh - 1e-7)) return false;
      }
    }
    return true;
  };
  if (ok(1)) return 1;
  let hi = 1.25;
  while (!ok(hi) && hi < 16) hi *= 1.25;
  if (hi >= 16) return 16;
  let lo = hi / 1.25;
  for (let k = 0; k < 30; k += 1) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
};

const geoMapFor = (s: CameraRawSettings, f: Frame): GeoMap => {
  const { G0, kd, rMax } = baseMap(s, f);
  const z = s.geometry.constrainCrop ? cropZoom(G0, kd, rMax, f) : 1;
  return { G: z === 1 ? G0 : mul3(G0, [1 / z, 0, 0, 0, 1 / z, 0, 0, 0, 1]), kd, rMax };
};

/** Resample the planes through the geometry: bilinear on premultiplied colour, transparent beyond the buffer. */
const applyGeometryPlanes = (P: Planes, s: CameraRawSettings, f: Frame): Planes => {
  const m = geoMapFor(s, f);
  const G = Float64Array.from(m.G);
  const kd = m.kd;
  const ir2 = 1 / (m.rMax * m.rMax);
  const { W, H } = P;
  const n = W * H;
  const pr = new Float32Array(n);
  const pg = new Float32Array(n);
  const pb = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    pr[i] = P.r[i] * P.a[i];
    pg[i] = P.g[i] * P.a[i];
    pb[i] = P.b[i] * P.a[i];
  }
  const out: Planes = { W, H, r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n), a: new Float32Array(n), opaque: false };
  const cx = f.ox + f.w / 2 - 0.5;
  const cy = f.oy + f.h / 2 - 0.5;
  let opaque = true;
  for (let y = 0; y < H; y += 1) {
    const v = (y - cy) / f.L;
    for (let x = 0; x < W; x += 1) {
      const u = (x - cx) / f.L;
      const hw = G[6] * u + G[7] * v + G[8];
      const hk = Math.abs(hw) < 1e-9 ? 1e9 : 1 / hw;
      let su = (G[0] * u + G[1] * v + G[2]) * hk;
      let sv = (G[3] * u + G[4] * v + G[5]) * hk;
      if (kd) {
        const q = 1 - kd * ((su * su + sv * sv) * ir2);
        su *= q;
        sv *= q;
      }
      const sx = cx + su * f.L;
      const sy = cy + sv * f.L;
      const i = y * W + x;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const tx = sx - x0;
      const ty = sy - y0;
      let ar = 0;
      let ag = 0;
      let ab = 0;
      let aa = 0;
      for (let k = 0; k < 4; k += 1) {
        const xx = x0 + (k & 1);
        const yy = y0 + (k >> 1);
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const wgt = (k & 1 ? tx : 1 - tx) * (k >> 1 ? ty : 1 - ty);
        if (wgt <= 0) continue;
        const j = yy * W + xx;
        ar += pr[j] * wgt;
        ag += pg[j] * wgt;
        ab += pb[j] * wgt;
        aa += P.a[j] * wgt;
      }
      if (aa > 1e-6) {
        out.r[i] = ar / aa;
        out.g[i] = ag / aa;
        out.b[i] = ab / aa;
        out.a[i] = aa > 0.99999 ? 1 : aa;
      }
      if (out.a[i] < 1) opaque = false;
    }
  }
  out.opaque = opaque;
  return out;
};

/* ---------- Upright: finding lines and solving for the correction ---------- */

/** A line in centred coordinates, by two points on it, and how strongly the picture shows it. */
interface Seg {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  w: number;
  vertical: boolean;
}

/**
 * Straight lines near vertical or near horizontal (within 30°), found with
 * a Hough transform on a reduced copy. Each edge pixel votes only for the
 * few angles its own gradient allows, so the transform is cheap and lines
 * come out with sub-degree angles.
 */
const findLines = (img: Pixels): Seg[] => {
  const { img: small } = fitPixels(img, 400);
  const W = small.width;
  const H = small.height;
  if (W < 8 || H < 8) return [];
  const n = W * H;
  const g0 = new Float32Array(n);
  const d = small.data;
  for (let i = 0; i < n; i += 1) g0[i] = d[i * 4 + 3] < 128 ? 0 : luma(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) / 255;
  // A little blur first: the gradient of a hard, aliased edge points along the pixel grid, not across the edge.
  const g = gauss(g0, W, H, 1.2);
  // Only where the picture is solid well round the pixel: the edge of a see-through area (a rotated
  // picture's empty corners, say) is a strong straight line that says nothing about the scene.
  const al = new Float32Array(n);
  for (let i = 0; i < n; i += 1) al[i] = d[i * 4 + 3] === 255 ? 1 : 0;
  const solid = minFilter(al, W, H, 4);
  const L = Math.max(W, H);
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const mag = new Float32Array(n);
  const mags: number[] = [];
  for (let y = 2; y < H - 2; y += 1) {
    for (let x = 2; x < W - 2; x += 1) {
      const i = y * W + x;
      if (solid[i] < 1) continue;
      const a = g[i - W - 1];
      const b = g[i - W];
      const c = g[i - W + 1];
      const e = g[i - 1];
      const ff = g[i + 1];
      const h = g[i + W - 1];
      const k = g[i + W];
      const l = g[i + W + 1];
      gx[i] = (c + 2 * ff + l - a - 2 * e - h) / 4;
      gy[i] = (h + 2 * k + l - a - 2 * b - c) / 4;
      mag[i] = Math.sqrt(gx[i] * gx[i] + gy[i] * gy[i]);
      if (mag[i] > 0.02) mags.push(mag[i]);
    }
  }
  if (mags.length < 20) return [];
  const thr = Math.max(0.06, percentile(mags, 0.7));
  // Normal angle φ in [0°, 180°) at STEP°, ρ in px (offset by D). Each pixel votes evenly over ±5° of its
  // gradient's angle: locally an aliased edge runs along the pixel grid, and only the line as a whole,
  // its votes piling into one ρ, shows its true angle.
  const STEP = 0.25;
  const NA = Math.round(180 / STEP);
  const D = Math.ceil(Math.sqrt(W * W + H * H)) + 1;
  const NR = 2 * D + 1;
  const acc = new Float32Array(NA * NR);
  const cx = (W - 1) / 2;
  const cy = (H - 1) / 2;
  const cosT = new Float32Array(NA);
  const sinT = new Float32Array(NA);
  for (let k = 0; k < NA; k += 1) {
    cosT[k] = Math.cos(k * STEP * RAD);
    sinT[k] = Math.sin(k * STEP * RAD);
  }
  const SPREAD = Math.round(5 / STEP);
  for (let y = 2; y < H - 2; y += 1) {
    for (let x = 2; x < W - 2; x += 1) {
      const i = y * W + x;
      if (mag[i] < thr) continue;
      let phi = Math.atan2(gy[i], gx[i]) / RAD;
      if (phi < 0) phi += 180;
      if (phi >= 180) phi -= 180;
      // Only lines within 30° of vertical (normal near 0° / 180°) or horizontal (near 90°).
      const nearV = phi < 30 || phi > 150;
      const nearH = Math.abs(phi - 90) < 30;
      if (!nearV && !nearH) continue;
      const k0 = Math.round(phi / STEP);
      for (let dk = -SPREAD; dk <= SPREAD; dk += 1) {
        let k = k0 + dk;
        // Past 0° or 180° the same line is described by the other end of the range (with ρ negated, which cos and sin do).
        if (k < 0) k += NA;
        else if (k >= NA) k -= NA;
        const rho = (x - cx) * cosT[k] + (y - cy) * sinT[k];
        const ri = Math.round(rho) + D;
        if (ri >= 0 && ri < NR) acc[k * NR + ri] += mag[i];
      }
    }
  }
  // Peaks: local maxima with votes worth a line a fifth of the short side long.
  const minVotes = 0.2 * Math.min(W, H) * thr * 1.5;
  const peaks: { k: number; ri: number; v: number }[] = [];
  for (let k = 0; k < NA; k += 1) {
    for (let ri = 1; ri < NR - 1; ri += 1) {
      const v = acc[k * NR + ri];
      if (v < minVotes) continue;
      let isMax = true;
      for (let dk = -3; dk <= 3 && isMax; dk += 1) {
        const kk = (k + dk + NA) % NA;
        for (let dr = -2; dr <= 2; dr += 1) {
          if (!dk && !dr) continue;
          const rr = ri + dr;
          if (rr < 0 || rr >= NR) continue;
          const o = acc[kk * NR + rr];
          if (o > v || (o === v && (dk < 0 || (dk === 0 && dr < 0)))) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) peaks.push({ k, ri, v });
    }
  }
  peaks.sort((a, b) => b.v - a.v);
  const kept: typeof peaks = [];
  for (const p of peaks) {
    if (kept.length >= 40) break;
    if (kept.some((q) => Math.abs(q.k - p.k) * STEP < 2 && Math.abs(q.ri - p.ri) < 6)) continue;
    kept.push(p);
  }
  // Each peak refitted to the edge pixels lying along it (total least squares, twice), which gives
  // its angle far finer than the accumulator's bins — and drops "ghost" peaks, where the votes of a
  // real line's pixels merely cross at a nearby angle but few pixels actually lie on it.
  const edges: number[] = [];
  for (let y = 2; y < H - 2; y += 1) for (let x = 2; x < W - 2; x += 1) if (mag[y * W + x] >= thr) edges.push(x - cx, y - cy, mag[y * W + x]);
  const minSupport = 0.25 * Math.min(W, H);
  const fitted: { nx: number; ny: number; rho: number; w: number }[] = [];
  for (const p of kept) {
    let phi = p.k * STEP * RAD;
    let nx = Math.cos(phi);
    let ny = Math.sin(phi);
    let rho = p.ri - D;
    let w = 0;
    let count = 0;
    for (let pass = 0; pass < 2; pass += 1) {
      let sx = 0;
      let sy = 0;
      let sw = 0;
      count = 0;
      for (let e = 0; e < edges.length; e += 3) {
        if (Math.abs(edges[e] * nx + edges[e + 1] * ny - rho) > 1.5) continue;
        const m = edges[e + 2];
        sx += edges[e] * m;
        sy += edges[e + 1] * m;
        sw += m;
        count += 1;
      }
      if (count < minSupport || sw <= 0) break;
      const mx = sx / sw;
      const my = sy / sw;
      let cxx = 0;
      let cyy = 0;
      let cxy = 0;
      for (let e = 0; e < edges.length; e += 3) {
        if (Math.abs(edges[e] * nx + edges[e + 1] * ny - rho) > 1.5) continue;
        const m = edges[e + 2];
        const dx = edges[e] - mx;
        const dy = edges[e + 1] - my;
        cxx += dx * dx * m;
        cyy += dy * dy * m;
        cxy += dx * dy * m;
      }
      // The line's direction is the covariance's major axis; its normal is perpendicular.
      const dir = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
      phi = dir + Math.PI / 2;
      nx = Math.cos(phi);
      ny = Math.sin(phi);
      rho = mx * nx + my * ny;
      w = sw;
    }
    if (count < minSupport || w <= 0) continue;
    if (fitted.some((q) => Math.abs(q.nx * nx + q.ny * ny) > Math.cos(0.75 * RAD) && Math.abs(Math.abs(q.rho) - Math.abs(rho)) < 4)) continue;
    fitted.push({ nx, ny, rho, w });
  }
  const segs: Seg[] = [];
  for (const q of fitted) {
    const deg = ((Math.atan2(q.ny, q.nx) / RAD) % 180 + 180) % 180;
    const vertical = deg < 30 || deg > 150;
    if (!vertical && Math.abs(deg - 90) >= 30) continue;
    // Two points on the line, far apart along its direction.
    const px = q.rho * q.nx;
    const py = q.rho * q.ny;
    const t = L;
    segs.push({ x0: (px - q.ny * t) / L, y0: (py + q.nx * t) / L, x1: (px + q.ny * t) / L, y1: (py - q.nx * t) / L, w: q.w, vertical });
  }
  return segs;
};

/** The correction source → output for (rotation, vertical keystone, horizontal keystone): un-roll, then straighten. */
const uprightForward = (theta: number, kv: number, kh: number): M3 => {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const R: M3 = [c, -s, 0, s, c, 0, 0, 0, 1];
  const P: M3 = [1, 0, 0, 0, 1, 0, kh, kv, 1];
  return mul3(P, R);
};

/** How far the segments are, after the correction, from plumb and level (radians², weighted). */
const uprightCost = (segs: Seg[], theta: number, kv: number, kh: number, useV: boolean, useH: boolean, r: number) => {
  const F = uprightForward(theta, kv, kh);
  let cost = 0;
  let wsum = 0;
  for (const sg of segs) {
    if (sg.vertical ? !useV : !useH) continue;
    const [ax, ay] = hmap(F, sg.x0, sg.y0);
    const [bx2, by2] = hmap(F, sg.x1, sg.y1);
    const dx = bx2 - ax;
    const dy = by2 - ay;
    const e = sg.vertical ? Math.atan2(dx, Math.abs(dy) < 1e-12 ? 1e-12 : dy) : Math.atan2(dy, Math.abs(dx) < 1e-12 ? 1e-12 : dx);
    // Folded so a line pointing either way along its axis counts the same.
    const ef = Math.atan(Math.tan(e));
    // Robust (Geman–McClure): a line further than about r off is probably not one that should be straight.
    cost += sg.w * ((ef * ef) / (1 + (ef * ef) / (r * r)));
    wsum += sg.w;
  }
  return wsum > 0 ? cost / wsum : 0;
};

/** Pattern search for the parameters that make the lines plumb and level. */
/**
 * Pattern search for the parameters that make the lines plumb and level.
 * The robust cost's scale is tightened in stages (6°, 2°, 0.7°): first
 * every candidate line has its say, then only those that agree — so stray
 * lines, and lines that were never meant to be straight, stop pulling.
 */
const solveUpright = (segs: Seg[], free: { theta: boolean; kv: boolean; kh: boolean }, useV: boolean, useH: boolean, reg: number) => {
  const p = [0, 0, 0];
  const on = [free.theta, free.kv, free.kh];
  let scale = 0.1;
  // The keystones' small pull towards none shrinks with the scale, so it never outweighs lines that agree.
  const cost = (q: number[]) => uprightCost(segs, q[0], q[1], q[2], useV, useH, scale) + reg * (scale / 0.1) ** 2 * (q[1] * q[1] + q[2] * q[2]);
  // A coarse scan of the rotation first, so the search starts in the right valley.
  if (free.theta) {
    let best = Infinity;
    for (let t = -15; t <= 15; t += 0.25) {
      const c = cost([t * RAD, 0, 0]);
      if (c < best) {
        best = c;
        p[0] = t * RAD;
      }
    }
  }
  for (const sc of [0.1, 0.035, 0.012]) {
    scale = sc;
    const steps = [0.5 * RAD, 0.05, 0.05];
    let cur = cost(p);
    for (let iter = 0; iter < 400; iter += 1) {
      let improved = false;
      for (let k = 0; k < 3; k += 1) {
        if (!on[k]) continue;
        for (const dir of [1, -1]) {
          const q = p.slice();
          q[k] += dir * steps[k];
          if (k > 0) q[k] = clamp(q[k], -1.2, 1.2);
          const c = cost(q);
          if (c < cur - 1e-15) {
            p[k] = q[k];
            cur = c;
            improved = true;
            break;
          }
        }
      }
      if (!improved) {
        steps[0] /= 2;
        steps[1] /= 2;
        steps[2] /= 2;
        if (steps[0] < 1e-4 * RAD && steps[1] < 1e-6) break;
      }
    }
  }
  return { theta: p[0], kv: p[1], kh: p[2] };
};

const computeUprightImpl = (img: Pixels, mode: CameraRawUpright, guides: Geometry["guides"]): number[] | null => {
  if (mode === "off") return null;
  const W = img.width;
  const H = img.height;
  const f = frameOf(W, H, 0, 1);
  let segs: Seg[];
  if (mode === "guided") {
    const C = boxToCentred(f);
    segs = guides
      .filter((g) => Number.isFinite(g.x0 + g.y0 + g.x1 + g.y1) && (g.x1 - g.x0) ** 2 + (g.y1 - g.y0) ** 2 > 1e-6)
      .slice(0, 4)
      .map((g) => {
        const [x0, y0] = hmap(C, g.x0, g.y0);
        const [x1, y1] = hmap(C, g.x1, g.y1);
        return { x0, y0, x1, y1, w: 1, vertical: Math.abs(x1 - x0) < Math.abs(y1 - y0) };
      });
  } else segs = findLines(img);
  if (!segs.length) return null;
  const hasV = segs.some((s) => s.vertical);
  const hasH = segs.some((s) => !s.vertical);
  let sol: { theta: number; kv: number; kh: number };
  switch (mode) {
    case "level":
      sol = solveUpright(segs, { theta: true, kv: false, kh: false }, true, true, 0);
      break;
    case "vertical":
      sol = solveUpright(segs, { theta: true, kv: hasV, kh: false }, true, true, 0.002);
      break;
    case "full":
      sol = solveUpright(segs, { theta: true, kv: hasV, kh: hasH }, true, true, 0.002);
      break;
    case "auto": {
      // Balanced: the full solution, but keystones only part-corrected so the picture keeps some of its perspective.
      const full = solveUpright(segs, { theta: true, kv: hasV, kh: hasH }, true, true, 0.01);
      sol = { theta: full.theta, kv: full.kv * 0.6, kh: full.kh * 0.6 };
      break;
    }
    case "guided": {
      const nV = segs.filter((s) => s.vertical).length;
      const nH = segs.length - nV;
      sol = solveUpright(segs, { theta: true, kv: nV >= 2 || (nV >= 1 && nH >= 1 && segs.length >= 3), kh: nH >= 2 || (nH >= 1 && nV >= 1 && segs.length >= 3) }, true, true, 1e-4);
      break;
    }
    default:
      return null;
  }
  // Below what the line finder can resolve, there is nothing to correct.
  if (Math.abs(sol.theta) < 0.06 * RAD && Math.abs(sol.kv) < 1e-3 && Math.abs(sol.kh) < 1e-3) return null;
  // Output box → centred → back through the correction → source box.
  const C = boxToCentred(f);
  const Ci = inv3(C);
  const Fi = inv3(uprightForward(sol.theta, sol.kv, sol.kh));
  if (!Ci || !Fi) return null;
  const M = mul3(Ci, mul3(Fi, C));
  const k = M[8];
  return M.map((v) => v / k);
};

/* -------------------------------------------------------------------------
 * 2. Optics
 * ---------------------------------------------------------------------- */

/**
 * Remove Chromatic Aberration (lateral): a lens bends red and blue light by
 * slightly different amounts, so those channels are a fraction too big or
 * too small about the centre, fringing every edge towards the corners. On
 * strong edges away from the centre, try red and blue at a ladder of
 * scales against green (high-passed, so the channels' differing colours
 * don't matter, only where their edges sit) and resample each at the
 * scale that lines it up best.
 */
const removeCA = (P: Planes, f: Frame) => {
  const { W, H } = P;
  const n = W * H;
  const hp = (c: Float32Array) => {
    const b = gaussA(c, P, 2);
    const o = new Float32Array(n);
    for (let i = 0; i < n; i += 1) o[i] = c[i] - b[i];
    return o;
  };
  const hG = hp(P.g);
  const cx = f.ox + f.w / 2 - 0.5;
  const cy = f.oy + f.h / 2 - 0.5;
  const rMax = 0.5 * Math.sqrt(f.w * f.w + f.h * f.h);
  const step = Math.max(1, Math.floor(Math.sqrt(n / 60000)));
  const cand: number[] = [];
  const mags: number[] = [];
  for (let y = 2; y < H - 2; y += step) {
    for (let x = 2; x < W - 2; x += step) {
      const i = y * W + x;
      if (P.a[i] < 0.999) continue;
      const rr = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) / rMax;
      if (rr < 0.2) continue;
      const gx = P.g[i + 1] - P.g[i - 1];
      const gy = P.g[i + W] - P.g[i - W];
      const m = Math.abs(gx * (x - cx) + gy * (y - cy)) / (rr * rMax);
      if (m < 0.02) continue;
      cand.push(i);
      mags.push(m);
    }
  }
  if (cand.length < 50) return;
  const thr = percentile(mags, 0.6);
  const pts = cand.filter((_, k) => mags[k] >= thr);
  const N = 24;
  const DS = 0.0003;
  for (const ch of [P.r, P.b]) {
    const hC = hp(ch);
    const costs: number[] = [];
    for (let k = -N; k <= N; k += 1) {
      const sc = 1 + k * DS;
      let c = 0;
      for (const i of pts) {
        const x = i % W;
        const y = (i / W) | 0;
        const v = sampleClamped(hC, W, H, cx + (x - cx) * sc, cy + (y - cy) * sc) - hG[i];
        c += v * v;
      }
      costs.push(c);
    }
    let best = N;
    for (let k = 0; k < costs.length; k += 1) if (costs[k] < costs[best]) best = k;
    let off = best - N;
    if (best > 0 && best < costs.length - 1) {
      const a = costs[best - 1];
      const b = costs[best];
      const c = costs[best + 1];
      const den = a - 2 * b + c;
      if (den > 0) off += clamp((0.5 * (a - c)) / den, -0.5, 0.5);
    }
    const sc = 1 + off * DS;
    if (Math.abs(sc - 1) < 2e-5) continue;
    const src = ch.slice();
    for (let y = 0; y < H; y += 1)
      for (let x = 0; x < W; x += 1) {
        const i = y * W + x;
        if (P.a[i] > 0) ch[i] = sampleClamped(src, W, H, cx + (x - cx) * sc, cy + (y - cy) * sc);
      }
  }
};

/** Inside a hue arc (degrees, lo < hi, may run past 360), with an 8° soft edge. */
const inArc = (h: number, lo: number, hi: number) => {
  let x = h;
  if (x < lo - 8) x += 360;
  return smooth(lo - 8, lo, x) * (1 - smooth(hi, hi + 8, x));
};

/** Defringe's hue ranges (0–100) on the purple and green arcs of the colour wheel, degrees. */
const onArc = ([a0, a1]: [number, number], r: [number, number]): [number, number] => {
  const k = (a1 - a0) / 100;
  return [a0 + Math.min(r[0], r[1]) * k, a0 + Math.max(r[0], r[1]) * k];
};
const purpleArc = (r: [number, number]) => onArc(DEFRINGE_ARCS.purple, r);
const greenArc = (r: [number, number]) => onArc(DEFRINGE_ARCS.green, r);

/** How near each pixel is to a high-contrast edge (0–1), where fringes live. */
const edgeNearness = (P: Planes, f: Frame): Float32Array => {
  const Y = lumaPlane(P);
  const g = gradient(Y, P.W, P.H);
  const m = maxFilter(g, P.W, P.H, Math.max(1, Math.round(2 * f.px)));
  for (let i = 0; i < m.length; i += 1) m[i] = smooth(0.04, 0.16, m[i]);
  return m;
};

/**
 * Defringe: purple and green fringes hug high-contrast edges. Colours in
 * the chosen hue ranges, near such an edge, lose their colour — by Amount
 * (0–20) — while everything else, and the same hues in flat areas, stay.
 * `strength` (0–1 per pixel, optional) scales it, for the local slider.
 */
const defringe = (P: Planes, purple: number, pHue: [number, number], green: number, gHue: [number, number], near: Float32Array, strength?: Float32Array) => {
  const pa = purpleArc(pHue);
  const ga = greenArc(gHue);
  const kp = clamp(purple, 0, 20) / 20;
  const kg = clamp(green, 0, 20) / 20;
  for (let i = 0; i < P.W * P.H; i += 1) {
    if (P.a[i] <= 0 || near[i] <= 0) continue;
    const s = strength ? strength[i] : 1;
    if (s <= 0) continue;
    const r = P.r[i];
    const g = P.g[i];
    const b = P.b[i];
    const mx = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    if (mx - mn < 0.02) continue;
    const h = hueOf(r, g, b);
    const w = Math.max(kp * inArc(h, pa[0], pa[1]), kg * inArc(h, ga[0], ga[1]));
    if (w <= 0) continue;
    const k = clamp01(w * near[i] * smooth(0.02, 0.1, mx - mn) * s);
    const y = luma(r, g, b);
    P.r[i] = y + (r - y) * (1 - k);
    P.g[i] = y + (g - y) * (1 - k);
    P.b[i] = y + (b - y) * (1 - k);
  }
};

/**
 * Lens vignetting: lenses darken towards the corners. Amount + brightens
 * the corners (correcting it), − darkens them; Midpoint moves where the
 * falloff starts. Done in linear light, as the lens did it.
 */
const lensVignette = (P: Planes, f: Frame, amount: number, midpoint: number) => {
  const A = clamp(amount, -100, 100) / 100;
  const r0 = (clamp(midpoint, 0, 100) / 100) * 0.85;
  const { lin, gam } = luts();
  const cx = f.ox + f.w / 2 - 0.5;
  const cy = f.oy + f.h / 2 - 0.5;
  const rMax = 0.5 * Math.sqrt(f.w * f.w + f.h * f.h);
  for (let y = 0; y < P.H; y += 1)
    for (let x = 0; x < P.W; x += 1) {
      const i = y * P.W + x;
      if (P.a[i] <= 0) continue;
      const r = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) / rMax;
      if (r <= r0) continue;
      const t = clamp01((r - r0) / (1 - r0));
      const gain = Math.pow(2, A * 1.6 * t * t);
      P.r[i] = toGam(toLin(P.r[i], lin) * gain, gam);
      P.g[i] = toGam(toLin(P.g[i], lin) * gain, gam);
      P.b[i] = toGam(toLin(P.b[i], lin) * gain, gam);
    }
};

/* -------------------------------------------------------------------------
 * 3. Healing / Remove, Red Eye
 * ---------------------------------------------------------------------- */

/** A spot's points in buffer px, its radius and its bounding box. */
const spotShape = (spot: { points: GalleryPoint[]; size: number }, f: Frame) => {
  const pts = (spot.points.length ? spot.points : [{ x: 0.5, y: 0.5 }]).map((p) => ({ x: bx(f, p.x), y: by(f, p.y) }));
  const R = Math.max(1, Math.abs(spot.size) * f.L);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x);
    y1 = Math.max(y1, p.y);
  }
  /** Distance from (x, y) to the spot's centre line. */
  const dist = (x: number, y: number) => {
    let m = Infinity;
    if (pts.length === 1) return Math.sqrt((x - pts[0].x) ** 2 + (y - pts[0].y) ** 2);
    for (let k = 1; k < pts.length; k += 1) {
      const d = segDist2(x, y, pts[k - 1].x, pts[k - 1].y, pts[k].x, pts[k].y);
      if (d < m) m = d;
    }
    return Math.sqrt(m);
  };
  return { pts, R, x0, y0, x1, y1, dist };
};

/**
 * Remove's source: the place round the spot whose surroundings best match
 * the spot's own. Rings of candidate offsets are scored on a band just
 * outside the spot (that is what must join up seamlessly), with
 * candidates that fall off the picture, onto see-through pixels or onto
 * the spot itself ruled out; the best is refined with smaller steps.
 */
const findHealSourceImpl = (img: Pixels, spot: CameraRawHealSpot, pad: number): { dx: number; dy: number } => {
  const f = frameOf(img.width, img.height, pad, 1);
  const P = toPlanes(img);
  const sh = spotShape(spot, f);
  const { R } = sh;
  const ring: number[] = [];
  const inner: number[] = [];
  const x0 = Math.max(0, Math.floor(sh.x0 - 1.6 * R));
  const x1 = Math.min(P.W - 1, Math.ceil(sh.x1 + 1.6 * R));
  const y0 = Math.max(0, Math.floor(sh.y0 - 1.6 * R));
  const y1 = Math.min(P.H - 1, Math.ceil(sh.y1 + 1.6 * R));
  const area = (x1 - x0 + 1) * (y1 - y0 + 1);
  const step = Math.max(1, Math.floor(Math.sqrt(area / 1500)));
  for (let y = y0; y <= y1; y += step)
    for (let x = x0; x <= x1; x += step) {
      const d = sh.dist(x, y);
      if (d >= R && d <= 1.6 * R && P.a[y * P.W + x] > 0) ring.push(x, y);
      else if (d < R) inner.push(x, y);
    }
  const inBox = (x: number, y: number) => x >= f.ox && y >= f.oy && x <= f.ox + f.w - 1 && y <= f.oy + f.h - 1;
  const score = (ox: number, oy: number) => {
    let c = 0;
    let cnt = 0;
    for (let k = 0; k < ring.length; k += 2) {
      const x = ring[k];
      const y = ring[k + 1];
      const sx = x + ox;
      const sy = y + oy;
      if (!inBox(sx, sy)) return Infinity;
      if (sh.dist(sx, sy) < R) continue;
      const i = y * P.W + x;
      const sa = sampleClamped(P.a, P.W, P.H, sx, sy);
      if (sa < 0.5) return Infinity;
      const dr = P.r[i] - sampleClamped(P.r, P.W, P.H, sx, sy);
      const dg = P.g[i] - sampleClamped(P.g, P.W, P.H, sx, sy);
      const db = P.b[i] - sampleClamped(P.b, P.W, P.H, sx, sy);
      c += dr * dr + dg * dg + db * db;
      cnt += 1;
    }
    for (let k = 0; k < inner.length; k += 2) {
      const sx = inner[k] + ox;
      const sy = inner[k + 1] + oy;
      if (!inBox(sx, sy)) return Infinity;
      if (sh.dist(sx, sy) < R * 1.05) return Infinity;
      if (sampleClamped(P.a, P.W, P.H, sx, sy) < 0.5) return Infinity;
    }
    // A slight preference for near sources, which are likelier to match in light and texture.
    return cnt ? (c / cnt) * (1 + 0.02 * (Math.sqrt(ox * ox + oy * oy) / R)) : Infinity;
  };
  let best = { ox: spot.dx * f.w, oy: spot.dy * f.h, c: score(spot.dx * f.w, spot.dy * f.h) };
  for (const k of [2.2, 3, 4, 5.5, 7.5]) {
    for (let a = 0; a < 24; a += 1) {
      const t = (a / 24) * 2 * Math.PI;
      const ox = Math.cos(t) * k * R;
      const oy = Math.sin(t) * k * R;
      const c = score(ox, oy);
      if (c < best.c) best = { ox, oy, c };
    }
  }
  let st = R / 3;
  while (st >= 0.5 && Number.isFinite(best.c)) {
    let moved = false;
    for (const [ex, ey] of [
      [st, 0],
      [-st, 0],
      [0, st],
      [0, -st],
    ]) {
      const c = score(best.ox + ex, best.oy + ey);
      if (c < best.c) {
        best = { ox: best.ox + ex, oy: best.oy + ey, c };
        moved = true;
      }
    }
    if (!moved) st /= 2;
  }
  if (!Number.isFinite(best.c)) return { dx: spot.dx, dy: spot.dy };
  return { dx: best.ox / f.w, dy: best.oy / f.h };
};

/**
 * One healing spot.
 *  - Clone copies the source as it is.
 *  - Heal (and Remove) copy the source's texture but take their light and
 *    colour from round the spot: the low frequencies of both the
 *    destination and the (shifted) source are measured only *outside* the
 *    spot (normalised convolution with the spot cut out — in effect a
 *    smooth membrane stretched over the hole), and the difference added to
 *    the source. The blemish itself never leaks into the fix.
 * Feather softens the edge; Opacity mixes the result in.
 */
const healSpot = (P: Planes, f: Frame, spot: CameraRawHealSpot) => {
  const sh = spotShape(spot, f);
  const { R } = sh;
  const op = clamp(spot.opacity, 0, 100) / 100;
  if (op <= 0) return;
  const fe = clamp(spot.feather, 0, 100) / 100;
  let { dx, dy } = spot;
  if (spot.mode === "remove" && !dx && !dy) ({ dx, dy } = findHealSourceImpl(fromPlanes(P), spot, f.ox));
  const offX = dx * f.w;
  const offY = dy * f.h;
  const sigma = Math.max(1, 0.6 * R);
  const m = spot.mode === "clone" ? 2 : Math.ceil(3 * sigma) + 2;
  const x0 = Math.max(0, Math.floor(sh.x0 - R - m));
  const x1 = Math.min(P.W - 1, Math.ceil(sh.x1 + R + m));
  const y0 = Math.max(0, Math.floor(sh.y0 - R - m));
  const y1 = Math.min(P.H - 1, Math.ceil(sh.y1 + R + m));
  if (x1 < x0 || y1 < y0) return;
  const cw = x1 - x0 + 1;
  const ch = y1 - y0 + 1;
  const cn = cw * ch;
  const cov = new Float32Array(cn);
  const hole = new Float32Array(cn);
  const S = [new Float32Array(cn), new Float32Array(cn), new Float32Array(cn)];
  const Sa = new Float32Array(cn);
  const D = [P.r, P.g, P.b];
  const inner = R * (1 - fe);
  for (let y = 0; y < ch; y += 1)
    for (let x = 0; x < cw; x += 1) {
      const j = y * cw + x;
      const X = x + x0;
      const Y = y + y0;
      const d = sh.dist(X, Y);
      cov[j] = 1 - smooth(Math.min(inner, R - 0.5), R + 0.5, d);
      hole[j] = d < R + 1 ? 1 : 0;
      const sx = X + offX;
      const sy = Y + offY;
      Sa[j] = sx < -0.5 || sy < -0.5 || sx > P.W - 0.5 || sy > P.H - 0.5 ? 0 : sampleClamped(P.a, P.W, P.H, sx, sy);
      for (let c = 0; c < 3; c += 1) S[c][j] = sampleClamped(D[c], P.W, P.H, sx, sy);
    }
  const fix = [new Float32Array(cn), new Float32Array(cn), new Float32Array(cn)];
  if (spot.mode === "clone") {
    for (let c = 0; c < 3; c += 1) fix[c].set(S[c]);
  } else {
    // Weights: outside the spot, where both destination and source are drawn.
    const wgt = new Float32Array(cn);
    for (let y = 0; y < ch; y += 1)
      for (let x = 0; x < cw; x += 1) {
        const j = y * cw + x;
        wgt[j] = (1 - hole[j]) * P.a[(y + y0) * P.W + x + x0] * Sa[j];
      }
    const wb = gaussianPlane(wgt.slice(), cw, ch, sigma);
    for (let c = 0; c < 3; c += 1) {
      const dd = new Float32Array(cn);
      const ss = new Float32Array(cn);
      for (let y = 0; y < ch; y += 1)
        for (let x = 0; x < cw; x += 1) {
          const j = y * cw + x;
          dd[j] = D[c][(y + y0) * P.W + x + x0] * wgt[j];
          ss[j] = S[c][j] * wgt[j];
        }
      const db = gaussianPlane(dd, cw, ch, sigma);
      const sb = gaussianPlane(ss, cw, ch, sigma);
      for (let j = 0; j < cn; j += 1) fix[c][j] = S[c][j] + (wb[j] > 1e-5 ? (db[j] - sb[j]) / wb[j] : 0);
    }
  }
  for (let y = 0; y < ch; y += 1)
    for (let x = 0; x < cw; x += 1) {
      const j = y * cw + x;
      const i = (y + y0) * P.W + x + x0;
      const k = cov[j] * op * (Sa[j] > 0 ? 1 : 0);
      if (k <= 0 || P.a[i] <= 0) continue;
      for (let c = 0; c < 3; c += 1) D[c][i] += (fix[c][j] - D[c][i]) * k;
    }
};

/**
 * Red Eye. Inside the eye's ellipse, the pupil (Pupil Size: how much of the
 * ellipse it can fill) is found by colour — red for people; for pets,
 * the bright green, yellow or white glow of a tapetum — and replaced with a
 * dark, neutral pupil (Darken: how dark). Pet Eye can put a catchlight
 * back, a small soft highlight up and to the left, as the flash left one.
 */
const redEyeFix = (P: Planes, f: Frame, eye: CameraRawEye) => {
  const cx = bx(f, eye.x);
  const cy = by(f, eye.y);
  const rx = Math.max(1, Math.abs(eye.rx) * f.L);
  const ry = Math.max(1, Math.abs(eye.ry) * f.L);
  const ps = 0.35 + 0.65 * (clamp(eye.pupilSize, 0, 100) / 100);
  const dark = clamp(eye.darken, 0, 100) / 100;
  const keep = 1 - 0.85 * dark;
  const x0 = Math.max(0, Math.floor(cx - rx - 1));
  const x1 = Math.min(P.W - 1, Math.ceil(cx + rx + 1));
  const y0 = Math.max(0, Math.floor(cy - ry - 1));
  const y1 = Math.min(P.H - 1, Math.ceil(cy + ry + 1));
  for (let y = y0; y <= y1; y += 1)
    for (let x = x0; x <= x1; x += 1) {
      const i = y * P.W + x;
      if (P.a[i] <= 0) continue;
      const e = Math.sqrt(((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2);
      const radial = 1 - smooth(ps * 0.8, ps, e);
      if (radial <= 0) continue;
      const r = P.r[i];
      const g = P.g[i];
      const b = P.b[i];
      if (eye.type === "red") {
        const share = r / (r + g + b + 1e-3);
        const score = smooth(0.4, 0.52, share) * smooth(0.1, 0.25, r - Math.max(g, b)) * radial;
        if (score <= 0) continue;
        const nr = ((g + b) / 2) * keep;
        const ng = g * keep;
        const nb = b * keep;
        P.r[i] = r + (nr - r) * score;
        P.g[i] = g + (ng - g) * score;
        P.b[i] = b + (nb - b) * score;
      } else {
        const y = luma(r, g, b);
        const score = smooth(0.3, 0.55, y) * radial;
        if (score <= 0) continue;
        const v = Math.min(y, 0.35) * keep * 0.5;
        P.r[i] = r + (v - r) * score;
        P.g[i] = g + (v - g) * score;
        P.b[i] = b + (v - b) * score;
      }
    }
  if (eye.type === "pet" && eye.catchlight) {
    const lx = cx - 0.3 * rx * ps;
    const ly = cy - 0.3 * ry * ps;
    const lr = Math.max(0.75, 0.14 * Math.min(rx, ry));
    for (let y = Math.max(0, Math.floor(ly - lr - 1)); y <= Math.min(P.H - 1, Math.ceil(ly + lr + 1)); y += 1)
      for (let x = Math.max(0, Math.floor(lx - lr - 1)); x <= Math.min(P.W - 1, Math.ceil(lx + lr + 1)); x += 1) {
        const i = y * P.W + x;
        if (P.a[i] <= 0) continue;
        const k = 1 - smooth(lr * 0.5, lr + 0.5, Math.sqrt((x - lx) ** 2 + (y - ly) ** 2));
        if (k <= 0) continue;
        P.r[i] += (0.95 - P.r[i]) * k;
        P.g[i] += (0.95 - P.g[i]) * k;
        P.b[i] += (0.95 - P.b[i]) * k;
      }
  }
};

/* -------------------------------------------------------------------------
 * 4. Global colour and tone
 * ---------------------------------------------------------------------- */

/** The eight bands in slider order, and their centre hues (degrees). */
const BANDS: CameraRawHue[] = ["red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta"];
const BAND_HUES = [0, 30, 60, 120, 180, 225, 270, 315];

/**
 * A band slider's value at every hue (one entry per degree, 0–360): between
 * two neighbouring band centres it eases from one band's value to the
 * other's, so a band's slider reaches as far as its neighbours' centres and
 * no further — Red never touches Yellow, let alone Blue.
 */
const bandLut = (vals: number[]): Float32Array | null => {
  if (vals.every((v) => !v)) return null;
  const out = new Float32Array(362);
  for (let d = 0; d <= 361; d += 1) {
    const h = d % 360;
    let i = BAND_HUES.length - 1;
    for (let k = 0; k < BAND_HUES.length - 1; k += 1)
      if (h >= BAND_HUES[k] && h < BAND_HUES[k + 1]) {
        i = k;
        break;
      }
    const c0 = BAND_HUES[i];
    const c1 = i === BAND_HUES.length - 1 ? 360 : BAND_HUES[i + 1];
    const w = smooth(0, 1, (h - c0) / (c1 - c0));
    out[d] = vals[i] * (1 - w) + vals[(i + 1) % BANDS.length] * w;
  }
  return out;
};
const atHue = (lut: Float32Array, h: number) => {
  const i = h | 0;
  return lut[i] + (lut[i + 1] - lut[i]) * (h - i);
};

/* ---------- Profiles ---------- */

type BasicKey = Exclude<keyof CameraRawSettings["basic"], "whiteBalance">;

/**
 * What a profile does, in the sliders' own units: added on top of the
 * user's sliders, times the profile's Amount (100 % = as designed). A
 * profile is a starting point the sliders work from, so expressing it
 * through the same controls keeps every look editable and lets Amount
 * scale it smoothly from none (0 %) to double (200 %).
 */
interface Look {
  basic?: Partial<Record<BasicKey, number>>;
  hue?: Partial<CameraRawBands>;
  sat?: Partial<CameraRawBands>;
  lum?: Partial<CameraRawBands>;
  bw?: Partial<CameraRawBands>;
  /** Grading wheels: [hue°, saturation 0–100]. */
  grade?: Partial<Record<"shadows" | "midtones" | "highlights" | "global", [number, number]>>;
  parametric?: Partial<Record<"highlights" | "lights" | "darks" | "shadows", number>>;
  /** Lifted blacks (matte), 0–1 of black raised. */
  fade?: number;
}

const LOOKS: Record<string, Look> = {
  color: {},
  monochrome: {},
  landscape: { basic: { contrast: 10, vibrance: 12, dehaze: 4 }, sat: { green: 10, aqua: 10, blue: 14 }, lum: { blue: -8 }, hue: { green: 6 } },
  neutral: { basic: { contrast: -22, saturation: -12 }, parametric: { highlights: -8, shadows: 8 } },
  portrait: { basic: { contrast: -8, clarity: -4 }, sat: { orange: -8, red: -5 }, lum: { orange: 6, red: 3 } },
  standard: { basic: { contrast: 12, saturation: 6 } },
  vivid: { basic: { contrast: 16, saturation: 18, vibrance: 15 } },
  artistic01: { basic: { contrast: 10, saturation: 8 }, grade: { highlights: [45, 25], shadows: [220, 25] } },
  artistic02: { basic: { contrast: 22 }, grade: { highlights: [35, 35], shadows: [190, 40] }, sat: { orange: 10, aqua: 12, blue: 10 } },
  artistic03: { hue: { red: 30, orange: -20, yellow: -30, green: 40, aqua: -30, blue: -30, purple: 30 }, basic: { saturation: 10 } },
  artistic04: { sat: { green: -40, yellow: -20, blue: 15 }, lum: { orange: 15, blue: 12 }, hue: { green: 20 }, basic: { highlights: 15, clarity: -8 } },
  bw01: {},
  bw02: { basic: { contrast: 25 }, bw: { red: 15, orange: 10, yellow: 5, aqua: -30, blue: -40, purple: -10 } },
  bw03: { basic: { contrast: -25, shadows: 25, whites: 10 }, fade: 0.04 },
  bw04: { basic: { contrast: 35, blacks: -30, shadows: -15 }, bw: { blue: -20 } },
  bw05: { bw: { red: -10, yellow: 50, green: 80, aqua: -20, blue: -70, purple: -30 }, basic: { contrast: 15 } },
  modern01: { basic: { temperature: -10, contrast: 5, saturation: -5 }, fade: 0.06 },
  modern02: { basic: { saturation: -25, temperature: 8, contrast: -5 } },
  modern03: { basic: { contrast: 25, clarity: 8 }, sat: { blue: 25, aqua: 10 }, lum: { blue: -10 } },
  vintage01: { basic: { contrast: -10, saturation: -10 }, grade: { highlights: [45, 20] }, fade: 0.1 },
  vintage02: { basic: { saturation: -30, contrast: -5 }, grade: { global: [50, 20] }, fade: 0.05 },
  vintage03: { basic: { contrast: 10 }, grade: { shadows: [120, 30], highlights: [320, 25] }, fade: 0.04 },
};

interface Wheel {
  hue: number;
  /** 0–1 */
  sat: number;
  /** −1…1 */
  lum: number;
}

/** Everything the global stage needs, sliders scaled to −1…1 (exposure in stops), with the profile folded in. */
interface Params {
  temperature: number;
  tint: number;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  texture: number;
  clarity: number;
  dehaze: number;
  vibrance: number;
  saturation: number;
  mono: boolean;
  hue: number[];
  sat: number[];
  lum: number[];
  bw: number[];
  parametric: { highlights: number; lights: number; darks: number; shadows: number; splits: [number, number, number] };
  fade: number;
  grading: { shadows: Wheel; midtones: Wheel; highlights: Wheel; global: Wheel; blending: number; balance: number };
}

const BASIC_KEYS: BasicKey[] = ["temperature", "tint", "exposure", "contrast", "highlights", "shadows", "whites", "blacks", "texture", "clarity", "dehaze", "vibrance", "saturation"];

const paramsOf = (s: CameraRawSettings): Params => {
  const look = LOOKS[s.profile.id] ?? {};
  const k = clamp(Number.isFinite(s.profile.amount) ? s.profile.amount : 100, 0, 200) / 100;
  const basic = {} as Record<BasicKey, number>;
  for (const key of BASIC_KEYS) {
    const v = (Number(s.basic[key]) || 0) + (look.basic?.[key] ?? 0) * k;
    basic[key] = key === "exposure" ? clamp(v, -5, 5) : clamp(v, -200, 200) / 100;
  }
  const bandVals = (user: CameraRawBands, add: Partial<CameraRawBands> | undefined) =>
    BANDS.map((b) => clamp((Number(user?.[b]) || 0) + (add?.[b] ?? 0) * k, -200, 200) / 100);
  const wheel = (w: CameraRawSettings["grading"]["shadows"], add: [number, number] | undefined): Wheel => {
    let x = Math.cos((w.hue || 0) * RAD) * clamp(w.saturation || 0, 0, 100);
    let y = Math.sin((w.hue || 0) * RAD) * clamp(w.saturation || 0, 0, 100);
    if (add) {
      x += Math.cos(add[0] * RAD) * add[1] * k;
      y += Math.sin(add[0] * RAD) * add[1] * k;
    }
    const sat = Math.sqrt(x * x + y * y);
    let hue = sat > 1e-9 ? Math.atan2(y, x) / RAD : w.hue || 0;
    if (hue < 0) hue += 360;
    return { hue, sat: clamp(sat, 0, 200) / 100, lum: clamp(w.luminance || 0, -100, 100) / 100 };
  };
  const g = s.grading;
  const pc = s.curve.parametric;
  const lp = look.parametric ?? {};
  const sp = [...(pc.splits ?? [25, 50, 75])].map((v) => clamp(Number(v) || 0, 0, 100) / 100).sort((a, b) => a - b) as [number, number, number];
  return {
    ...basic,
    mono: s.treatment === "bw" || !!cameraRawProfile(s.profile.id).mono,
    hue: bandVals(s.mixer.hue, look.hue),
    sat: bandVals(s.mixer.saturation, look.sat),
    lum: bandVals(s.mixer.luminance, look.lum),
    bw: bandVals(s.mixer.bw, look.bw),
    parametric: {
      highlights: clamp((pc.highlights || 0) + (lp.highlights ?? 0) * k, -200, 200) / 100,
      lights: clamp((pc.lights || 0) + (lp.lights ?? 0) * k, -200, 200) / 100,
      darks: clamp((pc.darks || 0) + (lp.darks ?? 0) * k, -200, 200) / 100,
      shadows: clamp((pc.shadows || 0) + (lp.shadows ?? 0) * k, -200, 200) / 100,
      splits: sp,
    },
    fade: clamp((look.fade ?? 0) * k, 0, 0.4),
    grading: {
      shadows: wheel(g.shadows, look.grade?.shadows),
      midtones: wheel(g.midtones, look.grade?.midtones),
      highlights: wheel(g.highlights, look.grade?.highlights),
      global: wheel(g.global, look.grade?.global),
      blending: clamp(g.blending ?? 50, 0, 100) / 100,
      balance: clamp(g.balance ?? 0, -100, 100) / 100,
    },
  };
};

/* ---------- White balance ---------- */

/*
 * White balance on a rendered picture: Temperature and Tint are relative
 * shifts (−100…100), applied as channel gains in linear light. In log
 * space Temperature tips red against blue and Tint green against magenta;
 * the gains are normalised so the picture's brightness stays put. Being
 * linear in log space, the model can be solved exactly backwards — which is
 * what the White Balance tool (whiteBalanceFrom) does.
 */
const WB_T = 0.7;
const WB_M_RB = 0.2;
const WB_M_G = 0.4;

const wbGains = (temperature: number, tint: number): [number, number, number] => {
  const T = temperature;
  const M = tint;
  const lr = WB_T * T + WB_M_RB * M;
  const lg = -WB_M_G * M;
  const lb = -WB_T * T + WB_M_RB * M;
  const norm = YR * lr + YG * lg + YB * lb;
  return [Math.exp(lr - norm), Math.exp(lg - norm), Math.exp(lb - norm)];
};

const whiteBalanceFromImpl = (r: number, g: number, b: number): { temperature: number; tint: number } => {
  const u = Math.log(Math.max(1e-4, srgbToLinExact(clamp(r, 0, 255) / 255)));
  const v = Math.log(Math.max(1e-4, srgbToLinExact(clamp(g, 0, 255) / 255)));
  const w = Math.log(Math.max(1e-4, srgbToLinExact(clamp(b, 0, 255) / 255)));
  const T = (w - u) / (2 * WB_T);
  const Tc = clamp(T, -1, 1);
  const M = (v - u - WB_T * Tc) / (WB_M_RB + WB_M_G);
  return { temperature: Math.round(Tc * 100), tint: Math.round(clamp(M, -1, 1) * 100) };
};

/* ---------- Calibration ---------- */

/**
 * Calibration's primaries, as a 3 × 3 matrix in linear light: each primary
 * (pure red, green, blue) is turned round the grey axis by its Hue slider
 * and pushed from or towards grey by its Saturation slider, and the rows
 * are scaled so white stays white.
 */
const calibrationMatrix = (c: CameraRawSettings["calibration"]): M3 | null => {
  const prim = [c.red, c.green, c.blue];
  if (prim.every((p) => !p.hue && !p.saturation)) return null;
  const k = 1 / Math.sqrt(3);
  const cols: number[][] = [];
  for (let j = 0; j < 3; j += 1) {
    const e = [0, 0, 0];
    e[j] = 1;
    const t = (clamp(prim[j].hue, -100, 100) / 100) * 25 * RAD;
    const ct = Math.cos(t);
    const st = Math.sin(t);
    const kd = k * (e[0] + e[1] + e[2]);
    // Rodrigues: v cosθ + (k × v) sinθ + k (k·v)(1 − cosθ).
    const cross = [k * e[2] - k * e[1], k * e[0] - k * e[2], k * e[1] - k * e[0]];
    const v = [0, 1, 2].map((i) => e[i] * ct + cross[i] * st + k * kd * (1 - ct));
    const y = YR * v[0] + YG * v[1] + YB * v[2];
    const sat = 1 + (clamp(prim[j].saturation, -100, 100) / 100) * 0.6;
    cols.push(v.map((x) => y + (x - y) * sat));
  }
  const M: M3 = [cols[0][0], cols[1][0], cols[2][0], cols[0][1], cols[1][1], cols[2][1], cols[0][2], cols[1][2], cols[2][2]];
  for (let i = 0; i < 3; i += 1) {
    const sum = M[i * 3] + M[i * 3 + 1] + M[i * 3 + 2];
    if (Math.abs(sum) > 1e-6) for (let j = 0; j < 3; j += 1) M[i * 3 + j] /= sum;
  }
  return M;
};

/* ---------- Tone ---------- */

/*
 * Tone functions, all on sRGB-encoded values, amounts −1…1. Shadows and
 * Highlights act on the *base layer* — the picture's local average
 * brightness — and every pixel is scaled by what happened to its base, so
 * a dark area is lifted as a whole while its texture keeps its contrast:
 * Camera Raw's local-adaptive tone mapping rather than a plain curve.
 */
const shadowsFn = (b: number, S: number) => (S ? b * Math.pow(2, (S > 0 ? 1.4 : 1) * S * (1 - smooth(0, 0.6, b))) : b);
const highlightsFn = (b: number, Hh: number) => (Hh ? b * Math.pow(2, 0.6 * Hh * (b >= 1 ? 1 : smooth(0.4, 1, b))) : b);
/** An S-curve about a pivot just below mid-grey; beyond 0–1 it carries on at its end slopes. */
const contrastFn = (y: number, C: number) => {
  if (!C) return y;
  const p = 0.45;
  const a = 1.5 * C;
  if (y <= 0) return y * (1 - a * p);
  if (y >= 1) return 1 + (y - 1) * (1 - a * (1 - p));
  return y + a * y * (1 - y) * (y - p);
};
const whitesFn = (y: number, Wv: number) => (Wv ? y + Wv * 0.25 * (y >= 1 ? 1 : smooth(0.4, 1, y)) : y);
const blacksFn = (y: number, B: number) => (B ? y + B * 0.12 * (1 - smooth(0, 0.5, y)) : y);
/** Positive exposure rolls highlights off rather than clipping them hard. */
const rolloffFn = (y: number, ev: number) => {
  if (ev <= 0) return y;
  const knee = 1 - 0.3 * Math.min(1, ev / 2);
  if (y <= knee) return y;
  return knee + (1 - knee) * Math.tanh((y - knee) / (1 - knee));
};

const TONE_MAX = 4;
const TONE_N = 4096;
/** A table over 0…TONE_MAX of a tone function. */
const toneLut = (fn: (y: number) => number): Float32Array => {
  const out = new Float32Array(TONE_N + 2);
  for (let i = 0; i <= TONE_N + 1; i += 1) out[i] = fn((i / TONE_N) * TONE_MAX);
  return out;
};
const atTone = (lut: Float32Array, v: number) => {
  if (v <= 0) return lut[0] + v;
  const x = (v >= TONE_MAX ? TONE_MAX : v) * (TONE_N / TONE_MAX);
  const i = x | 0;
  return lut[i] + (lut[i + 1] - lut[i]) * (x - i);
};

/* ---------- Curves ---------- */

const isLinearCurve = (pts: CameraRawCurvePoint[] | undefined) => !pts || pts.length < 2 || pts.every((p) => Math.abs(p.x - p.y) < 1e-9);

/** A monotone cubic (Fritsch–Carlson) through the points: no overshoot between them, flat beyond the ends. */
const monotoneCurve = (points: CameraRawCurvePoint[]): ((x: number) => number) => {
  const pts = points
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({ x: clamp(p.x, 0, 255) / 255, y: clamp(p.y, 0, 255) / 255 }))
    .sort((a, b) => a.x - b.x)
    .filter((p, i, all) => i === 0 || p.x > all[i - 1].x + 1e-9);
  if (pts.length < 2) return (x) => x;
  const n = pts.length;
  const d: number[] = [];
  for (let k = 0; k < n - 1; k += 1) d.push((pts[k + 1].y - pts[k].y) / (pts[k + 1].x - pts[k].x));
  const m = new Array<number>(n).fill(0);
  m[0] = d[0];
  m[n - 1] = d[n - 2];
  for (let k = 1; k < n - 1; k += 1) m[k] = d[k - 1] * d[k] <= 0 ? 0 : (d[k - 1] + d[k]) / 2;
  for (let k = 0; k < n - 1; k += 1) {
    if (d[k] === 0) {
      m[k] = 0;
      m[k + 1] = 0;
      continue;
    }
    const a = m[k] / d[k];
    const b = m[k + 1] / d[k];
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[k] = t * a * d[k];
      m[k + 1] = t * b * d[k];
    }
  }
  return (x: number) => {
    if (x <= pts[0].x) return pts[0].y;
    if (x >= pts[n - 1].x) return pts[n - 1].y;
    let k = 0;
    while (k < n - 2 && x > pts[k + 1].x) k += 1;
    const h = pts[k + 1].x - pts[k].x;
    const t = (x - pts[k].x) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const y = (2 * t3 - 3 * t2 + 1) * pts[k].y + (t3 - 2 * t2 + t) * h * m[k] + (-2 * t3 + 3 * t2) * pts[k + 1].y + (t3 - t2) * h * m[k + 1];
    return clamp01(y);
  };
};

/**
 * The parametric curve: four regions split at the three dividers; each
 * slider raises or lowers a smooth bump centred on its region, reaching
 * half a region into its neighbours so the curve stays smooth.
 */
const parametricFn = (p: Params["parametric"]) => {
  const [s1, s2, s3] = p.splits;
  const regions: [number, number, number][] = [
    [0, s1, p.shadows],
    [s1, s2, p.darks],
    [s2, s3, p.lights],
    [s3, 1, p.highlights],
  ];
  return (x: number) => {
    let y = x;
    for (const [lo, hi, a] of regions) {
      if (!a) continue;
      const w = Math.max(0.02, hi - lo);
      const c = (lo + hi) / 2;
      const t = (x - c) / w;
      if (Math.abs(t) >= 1) continue;
      const bump = Math.cos((Math.PI / 2) * t) ** 2;
      y += a * 0.5 * w * bump;
    }
    return y;
  };
};

const CURVE_N = 1024;
/** A curve as a table over 0–1, made monotone and kept within 0–1. */
const curveLut = (fn: (x: number) => number): Float32Array => {
  const out = new Float32Array(CURVE_N + 2);
  let prev = -Infinity;
  for (let i = 0; i <= CURVE_N + 1; i += 1) {
    const v = Math.max(prev, clamp01(fn(Math.min(1, i / CURVE_N))));
    out[i] = v;
    prev = v;
  }
  return out;
};
const atCurve = (lut: Float32Array, v: number) => {
  const x = (v <= 0 ? 0 : v >= 1 ? 1 : v) * CURVE_N;
  const i = x | 0;
  return lut[i] + (lut[i + 1] - lut[i]) * (x - i);
};

/* ---------- Dehaze ---------- */

/**
 * The dark channel prior (He, Sun & Tang): in a haze-free picture almost
 * every small patch has some pixel that is nearly black in some channel;
 * haze lifts that floor towards the colour of the air. So the darkest
 * channel over a patch, divided by the air's colour, measures the haze,
 * and 1 minus it is how much of the scene's own light gets through (the
 * transmission). Worked on a reduced copy — haze is smooth — and refined
 * with a guided filter on the full-size picture so it follows edges.
 */
const hazeMap = (P: Planes): { t: Float32Array; A: [number, number, number] } => {
  const { W, H } = P;
  const f = Math.max(1, Math.round(Math.max(W, H) / 320));
  const R = shrink(P.r, W, H, f);
  const G = shrink(P.g, W, H, f);
  const B = shrink(P.b, W, H, f);
  const Al = shrink(P.a, W, H, f);
  const w = R.w;
  const h = R.h;
  const n = w * h;
  const pr = Math.max(2, Math.round(Math.max(w, h) * 0.015));
  const d0 = new Float32Array(n);
  for (let i = 0; i < n; i += 1) d0[i] = Al.p[i] < 0.5 ? 1 : Math.min(R.p[i], G.p[i], B.p[i]);
  const dark = minFilter(d0, w, h, pr);
  // The air: the brightest 0.2 % of the dark channel, averaged.
  const order = Array.from({ length: n }, (_, i) => i)
    .filter((i) => Al.p[i] >= 0.5)
    .sort((a, b) => dark[b] - dark[a]);
  const top = order.slice(0, Math.max(1, Math.round(order.length * 0.002)));
  let ar = 0;
  let ag = 0;
  let ab = 0;
  for (const i of top) {
    ar += R.p[i];
    ag += G.p[i];
    ab += B.p[i];
  }
  const cnt = Math.max(1, top.length);
  const A: [number, number, number] = [clamp(ar / cnt, 0.3, 1), clamp(ag / cnt, 0.3, 1), clamp(ab / cnt, 0.3, 1)];
  for (let i = 0; i < n; i += 1) d0[i] = Al.p[i] < 0.5 ? 1 : clamp01(Math.min(R.p[i] / A[0], G.p[i] / A[1], B.p[i] / A[2]));
  const dn = minFilter(d0, w, h, pr);
  for (let i = 0; i < n; i += 1) dn[i] = 1 - dn[i];
  const coarse = f > 1 ? grow(dn, w, h, W, H, f) : dn;
  const Y = filled(lumaPlane(P), P, 4);
  const t = guided(Y, coarse, W, H, Math.max(2, pr * f * 2), 1e-3);
  for (let i = 0; i < t.length; i += 1) t[i] = clamp01(t[i]);
  return { t, A };
};

/** Dehaze one pixel's colour (in place in `c`) by `D` (−1…1) given its transmission. */
const dehazePixel = (c: Float64Array, t: number, A: [number, number, number], D: number) => {
  if (D > 0) {
    const tt = Math.max(0.1, 1 - 0.95 * D * (1 - t));
    for (let k = 0; k < 3; k += 1) c[k] = (c[k] - A[k]) / tt + A[k];
  } else if (D < 0) {
    const al = Math.max(0.7, luma(A[0], A[1], A[2]));
    const hz = -D * 0.7 * (0.35 + 0.65 * (1 - t));
    for (let k = 0; k < 3; k += 1) c[k] = c[k] * (1 - hz) + ((A[k] + al) / 2) * hz;
  }
};

/* ---------- Texture and clarity ---------- */

/** Texture: fine detail (a couple of px at preview size), boosted where it is low in amplitude so edges don't ring. */
const textureDelta = (dt: number, T: number) => (T > 0 ? T * 1.4 * (dt / (1 + (dt / 0.06) ** 2)) : T * 0.85 * dt);
/** Clarity: local contrast at a wider radius, strongest in the midtones, halo-limited. */
const clarityDelta = (dc: number, C: number, y: number) => {
  const yc = clamp01(y);
  const mid = 4 * yc * (1 - yc);
  return C > 0 ? C * 1.1 * mid * (dc / (1 + Math.abs(dc) * 3)) : C * 0.8 * (0.5 + 0.5 * mid) * dc;
};

/** The radii of the base layers, from the box's longer side. */
const toneBaseRadius = (L: number) => Math.max(2, Math.round(0.025 * L));
const clarityRadius = (L: number) => Math.max(2, Math.round(0.012 * L));
const textureSigma = (L: number) => Math.max(0.8, 0.0022 * L);

/* ---------- Colour ---------- */

/** HSV saturation of a colour. */
const satOf = (r: number, g: number, b: number) => {
  const mx = Math.max(r, g, b);
  return mx > 1e-6 ? (mx - Math.min(r, g, b)) / mx : 0;
};

/** Is a hue skin-like (the oranges people's skin falls in)? 0–1. */
const skinWeight = (h: number) => 1 - smooth(10, 25, Math.abs(h - 27));

interface PointColorPre {
  h0: number;
  s0: number;
  v0: number;
  dh: number;
  ds: number;
  dl: number;
  vari: number;
  hw: number;
  sw: number;
  lw: number;
}

const pointColorPre = (list: CameraRawSettings["pointColor"]): PointColorPre[] =>
  list
    .filter((p) => p.hueShift || p.satShift || p.lumShift)
    .map((p) => {
      const r = clamp(p.r, 0, 255) / 255;
      const g = clamp(p.g, 0, 255) / 255;
      const b = clamp(p.b, 0, 255) / 255;
      return {
        h0: hueOf(r, g, b),
        s0: satOf(r, g, b),
        v0: Math.max(r, g, b),
        dh: (clamp(p.hueShift, -100, 100) / 100) * 30,
        ds: clamp(p.satShift, -100, 100) / 100,
        dl: clamp(p.lumShift, -100, 100) / 100,
        vari: clamp(p.variance, -100, 100) / 100,
        hw: 8 + (clamp(p.hueRange, 0, 100) / 100) * 52,
        sw: 0.1 + (clamp(p.satRange, 0, 100) / 100) * 0.7,
        lw: 0.1 + (clamp(p.lumRange, 0, 100) / 100) * 0.7,
      };
    });

/** How fully a distance (in range units) counts: whole within half the range, easing to none at its edge. */
const reach = (t: number) => 1 - smooth(0.5, 1, t);

/** Signed hue difference a − b, in −180…180. */
const hueDiff = (a: number, b: number) => {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
};

interface GlobalFlags {
  linear: boolean;
  dehaze: boolean;
  localTone: boolean;
  detail: boolean;
  tone: boolean;
  curves: boolean;
  any: boolean;
}

const globalFlags = (s: CameraRawSettings, p: Params): GlobalFlags => {
  const cv = s.curve;
  const par = p.parametric;
  const linear = !!(p.temperature || p.tint || p.exposure || calibrationMatrix(s.calibration));
  const dehaze = !!p.dehaze;
  const localTone = !!(p.shadows || p.highlights);
  const detail = !!(p.texture || p.clarity);
  const tone = !!(p.contrast || p.whites || p.blacks || p.exposure > 0);
  const curves = !!(par.highlights || par.lights || par.darks || par.shadows) || !isLinearCurve(cv.rgb) || !isLinearCurve(cv.red) || !isLinearCurve(cv.green) || !isLinearCurve(cv.blue);
  const mixer = p.mono || [p.hue, p.sat, p.lum].some((v) => v.some((x) => x));
  const g = p.grading;
  const grading = [g.shadows, g.midtones, g.highlights, g.global].some((w) => w.sat || w.lum);
  const colour = mixer || pointColorPre(s.pointColor).length > 0 || !!p.vibrance || !!p.saturation || grading || !!s.calibration.shadowsTint || p.fade > 0;
  return { linear, dehaze, localTone, detail, tone, curves, any: linear || dehaze || localTone || detail || tone || curves || colour };
};

/**
 * The global stage: everything in Basic, Tone Curve, Color Mixer / B&W,
 * Point Color, Color Grading and Calibration, plus the profile.
 */
const globalStage = (P: Planes, s: CameraRawSettings, f: Frame, p: Params, fl: GlobalFlags) => {
  const n = P.W * P.H;
  const { lin, gam } = luts();
  const c = new Float64Array(3);
  const { r: R, g: G, b: B, a: Al } = P;

  // Linear light: white balance, exposure, calibration primaries.
  if (fl.linear) {
    const [gr, gg, gb] = wbGains(p.temperature, p.tint);
    const ev = Math.pow(2, p.exposure);
    const M = calibrationMatrix(s.calibration) ?? M_ID;
    const k0 = gr * ev;
    const k1 = gg * ev;
    const k2 = gb * ev;
    for (let i = 0; i < n; i += 1) {
      if (Al[i] <= 0) continue;
      const r = toLin(R[i], lin) * k0;
      const g = toLin(G[i], lin) * k1;
      const b = toLin(B[i], lin) * k2;
      R[i] = toGam(M[0] * r + M[1] * g + M[2] * b, gam);
      G[i] = toGam(M[3] * r + M[4] * g + M[5] * b, gam);
      B[i] = toGam(M[6] * r + M[7] * g + M[8] * b, gam);
    }
  }

  if (fl.dehaze) {
    const { t, A } = hazeMap(P);
    for (let i = 0; i < n; i += 1) {
      if (Al[i] <= 0) continue;
      c[0] = R[i];
      c[1] = G[i];
      c[2] = B[i];
      dehazePixel(c, t[i], A, p.dehaze);
      R[i] = Math.max(0, c[0]);
      G[i] = Math.max(0, c[1]);
      B[i] = Math.max(0, c[2]);
    }
  }

  // Base layers, measured once on the picture as it now is.
  let Y0: Float32Array | null = null;
  let base: Float32Array | null = null;
  let cBase: Float32Array | null = null;
  let tBlur: Float32Array | null = null;
  if (fl.localTone || fl.detail) {
    Y0 = filled(lumaPlane(P), P, Math.max(2, 0.01 * f.L));
    // Values above 1 (from exposure) would dominate the base's averages; the base sees them clipped a little above white.
    const Yc = Y0.map((v) => Math.min(v, 1.5));
    if (fl.localTone) base = guided(Yc, Yc, P.W, P.H, toneBaseRadius(f.L), 0.012);
    if (p.clarity) cBase = guided(Yc, Yc, P.W, P.H, clarityRadius(f.L), 0.03);
    if (p.texture) tBlur = gauss(Yc, P.W, P.H, textureSigma(f.L));
  }

  // Shadows / Highlights depend only on the base's value: a table of the gain each base gets.
  const RN = 2048;
  const RMAX = 1.5;
  let ratioL: Float32Array | null = null;
  if (base) {
    ratioL = new Float32Array(RN + 2);
    for (let k = 0; k <= RN + 1; k += 1) {
      const bb = Math.max(1e-3, (k / RN) * RMAX);
      ratioL[k] = highlightsFn(shadowsFn(bb, p.shadows), p.highlights) / bb;
    }
  }
  const tone = fl.tone ? toneLut((y) => rolloffFn(blacksFn(whitesFn(contrastFn(y, p.contrast), p.whites), p.blacks), p.exposure)) : null;

  let curveRgb: Float32Array | null = null;
  const chan: (Float32Array | null)[] = [null, null, null];
  if (fl.curves) {
    const par = p.parametric;
    const paramOn = !!(par.highlights || par.lights || par.darks || par.shadows);
    const pf = paramOn ? parametricFn(par) : (x: number) => x;
    const rgbOn = !isLinearCurve(s.curve.rgb);
    const pc = rgbOn ? monotoneCurve(s.curve.rgb) : (x: number) => x;
    if (paramOn || rgbOn) curveRgb = curveLut((x) => pc(pf(x)));
    const cs = [s.curve.red, s.curve.green, s.curve.blue];
    for (let k = 0; k < 3; k += 1) if (!isLinearCurve(cs[k])) chan[k] = curveLut(monotoneCurve(cs[k]));
  }
  const refine = clamp(s.curve.refineSaturation ?? 100, 0, 100) / 100;
  // Without Refine Saturation the tone table and the curves are all per channel, so they fold into one table each.
  const fused =
    (tone || curveRgb || chan.some((c) => c)) && refine >= 1
      ? [0, 1, 2].map((k) =>
          toneLut((v) => {
            let x = clamp01(tone ? atTone(tone, v) : v);
            if (curveRgb) x = atCurve(curveRgb, x);
            const ck = chan[k];
            return ck ? atCurve(ck, x) : x;
          })
        )
      : null;

  const hueL = p.mono ? null : bandLut(p.hue);
  const satL = p.mono ? null : bandLut(p.sat);
  const lumL = p.mono ? null : bandLut(p.lum);
  const bwL = p.mono ? bandLut(p.bw) : null;
  const pcs = p.mono ? [] : pointColorPre(s.pointColor);
  const gr = p.grading;
  const wheels = [gr.shadows, gr.midtones, gr.highlights, gr.global].map((w) => ({ tint: w.sat ? tintVector(w.hue).map((x) => x * w.sat * 0.25) : [0, 0, 0], lum: w.lum * 0.2 }));
  const grading = [gr.shadows, gr.midtones, gr.highlights, gr.global].some((w) => w.sat || w.lum);

  // Each step is its own small pass over the planes: a few extra trips through memory, but every loop
  // stays small enough for the JIT to inline everything it calls, which is far the bigger win.
  if (Y0) passLocalTone(P, Y0, base, ratioL, tBlur, cBase, p.texture, p.clarity);
  if (fused) passTables(P, fused[0], fused[1], fused[2]);
  else {
    if (tone) passTables(P, tone, tone, tone);
    else passClip(P);
    if (curveRgb) passRefineCurve(P, curveRgb, refine);
    if (chan[0] || chan[1] || chan[2]) passChannelCurves(P, chan[0], chan[1], chan[2]);
  }
  if (p.mono) passBW(P, bwL);
  else {
    if (hueL || satL || lumL || pcs.length) passMixer(P, hueL, satL, lumL, pcs);
    if (p.saturation || p.vibrance) passSaturation(P, p.saturation, p.vibrance);
  }
  if (grading) passGrading(P, wheels, gr.balance, gr.blending);
  const shTint = clamp(s.calibration.shadowsTint, -100, 100) / 100;
  if (shTint || p.fade > 0) passFinish(P, shTint, p.fade);
};

/* ---------- The global stage's passes ---------- */

/** Shadows / Highlights (gain by the base's value, from a table), Texture and Clarity (detail against their bases). */
const passLocalTone = (P: Planes, Y0: Float32Array, base: Float32Array | null, ratioL: Float32Array | null, tBlur: Float32Array | null, cBase: Float32Array | null, T: number, C: number) => {
  const { r: R, g: G, b: B, a: Al } = P;
  const RN = ratioL ? ratioL.length - 2 : 0;
  const RMAX = 1.5;
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    let ratio = 1;
    if (ratioL && base) {
      const v = base[i];
      const x = (v <= 0 ? 0 : v >= RMAX ? RMAX : v) * (RN / RMAX);
      const k = x | 0;
      ratio = ratioL[k] + (ratioL[k + 1] - ratioL[k]) * (x - k);
    }
    const y0 = Y0[i] < 1.5 ? Y0[i] : 1.5;
    let delta = 0;
    if (tBlur) delta += textureDelta(y0 - tBlur[i], T) * ratio;
    if (cBase) delta += clarityDelta(y0 - cBase[i], C, Y0[i] * ratio) * ratio;
    R[i] = R[i] * ratio + delta;
    G[i] = G[i] * ratio + delta;
    B[i] = B[i] * ratio + delta;
  }
};

/** A table per channel (over 0…TONE_MAX), the result clipped to 0–1. */
const passTables = (P: Planes, tr: Float32Array, tg: Float32Array, tb: Float32Array) => {
  const { r: R, g: G, b: B, a: Al } = P;
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    const S = TONE_N / TONE_MAX;
    let x = R[i] * S;
    x = x < 0 ? 0 : x > TONE_N ? TONE_N : x;
    let k = x | 0;
    let v = tr[k] + (tr[k + 1] - tr[k]) * (x - k);
    R[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    x = G[i] * S;
    x = x < 0 ? 0 : x > TONE_N ? TONE_N : x;
    k = x | 0;
    v = tg[k] + (tg[k + 1] - tg[k]) * (x - k);
    G[i] = v < 0 ? 0 : v > 1 ? 1 : v;
    x = B[i] * S;
    x = x < 0 ? 0 : x > TONE_N ? TONE_N : x;
    k = x | 0;
    v = tb[k] + (tb[k + 1] - tb[k]) * (x - k);
    B[i] = v < 0 ? 0 : v > 1 ? 1 : v;
  }
};

const passClip = (P: Planes) => {
  const { r: R, g: G, b: B } = P;
  for (let i = 0; i < R.length; i += 1) {
    R[i] = clamp01(R[i]);
    G[i] = clamp01(G[i]);
    B[i] = clamp01(B[i]);
  }
};

/** The RGB curve with Refine Saturation below 100: its change of brightness, with less of the saturation per-channel curves add. */
const passRefineCurve = (P: Planes, lut: Float32Array, refine: number) => {
  const { r: R, g: G, b: B, a: Al } = P;
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    const r = R[i];
    const g = G[i];
    const b = B[i];
    const pr = atCurve(lut, r);
    const pg = atCurve(lut, g);
    const pb = atCurve(lut, b);
    const y = luma(r, g, b);
    const k = y > 1e-5 ? luma(pr, pg, pb) / y : 1;
    R[i] = clamp01(r * k + (pr - r * k) * refine);
    G[i] = clamp01(g * k + (pg - g * k) * refine);
    B[i] = clamp01(b * k + (pb - b * k) * refine);
  }
};

const passChannelCurves = (P: Planes, cr: Float32Array | null, cg: Float32Array | null, cb: Float32Array | null) => {
  const { r: R, g: G, b: B, a: Al } = P;
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    if (cr) R[i] = atCurve(cr, R[i]);
    if (cg) G[i] = atCurve(cg, G[i]);
    if (cb) B[i] = atCurve(cb, B[i]);
  }
};

/** Black & White: luma, each colour lightened or darkened by its band of B&W Mix, as strongly as it is coloured. */
const passBW = (P: Planes, bwL: Float32Array | null) => {
  const { r: R, g: G, b: B, a: Al } = P;
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    const r = R[i];
    const g = G[i];
    const b = B[i];
    let y = luma(r, g, b);
    if (bwL) {
      const sat = satOf(r, g, b);
      if (sat > 0) y *= Math.max(0, 1 + 0.9 * atHue(bwL, hueOf(r, g, b)) * sat);
    }
    y = clamp01(y);
    R[i] = y;
    G[i] = y;
    B[i] = y;
  }
};

/**
 * Color Mixer (HSL by band) and Point Color, in HSV: hue turned (±30° at
 * ±100), saturation scaled, and luminance darkened towards black or lifted
 * towards white — the latter only as strongly as the colour is saturated,
 * so greys stay put.
 */
const passMixer = (P: Planes, hueL: Float32Array | null, satL: Float32Array | null, lumL: Float32Array | null, pcs: PointColorPre[]) => {
  const { r: R, g: G, b: B, a: Al } = P;
  const hsv = new Float64Array(3);
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    let r = R[i];
    let g = G[i];
    let b = B[i];
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (mx - mn <= 1e-6) continue;
    const h = hueOf(r, g, b);
    const sv = (mx - mn) / mx;
    const dh = hueL ? atHue(hueL, h) : 0;
    const ds = satL ? atHue(satL, h) : 0;
    const dl = lumL ? atHue(lumL, h) : 0;
    if (!dh && !ds && !dl && !pcs.length) continue;
    let hh = h + dh * 30;
    let ss = sv * Math.max(0, 1 + ds);
    let lumK = dl * smooth(0, 0.25, sv);
    for (const q of pcs) {
      const d = hueDiff(h, q.h0);
      const wgt = reach(Math.abs(d) / q.hw) * reach(Math.abs(sv - q.s0) / q.sw) * reach(Math.abs(mx - q.v0) / q.lw) * smooth(0.02, 0.1, sv);
      if (wgt <= 0) continue;
      hh += wgt * (q.dh + q.vari * 0.5 * d);
      ss *= Math.max(0, 1 + wgt * q.ds);
      lumK += wgt * q.dl * 0.6;
    }
    hsvInto(hh, clamp01(ss), mx, hsv);
    r = hsv[0];
    g = hsv[1];
    b = hsv[2];
    if (lumK < 0) {
      const k = Math.max(0, 1 + lumK * 0.6);
      r *= k;
      g *= k;
      b *= k;
    } else if (lumK > 0) {
      const k = Math.min(1, lumK * 0.5);
      r += (1 - r) * k;
      g += (1 - g) * k;
      b += (1 - b) * k;
    }
    R[i] = clamp01(r);
    G[i] = clamp01(g);
    B[i] = clamp01(b);
  }
};

/** Saturation scales all colour alike; Vibrance most where colour is weak, and least on skin tones. */
const passSaturation = (P: Planes, S: number, V: number) => {
  const { r: R, g: G, b: B, a: Al } = P;
  const k0 = 1 + (S < 0 ? Math.max(-1, S) : S);
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    const r = R[i];
    const g = G[i];
    const b = B[i];
    const y = luma(r, g, b);
    let k = k0;
    if (V) {
      const sat = satOf(r, g, b);
      if (V > 0) k *= 1 + V * (1 - sat) * (1 - sat) * (1 - 0.6 * skinWeight(hueOf(r, g, b)));
      else k *= Math.max(0, 1 + V * (1 - 0.5 * sat));
    }
    if (k < 0) k = 0;
    R[i] = clamp01(y + (r - y) * k);
    G[i] = clamp01(y + (g - y) * k);
    B[i] = clamp01(y + (b - y) * k);
  }
};

/**
 * Color Grading: shadows, midtones and highlights weighted by luma
 * (Balance moves the split, Blending widens the overlap), then Global —
 * each a tint that leaves brightness alone, plus its luminance lift.
 */
const passGrading = (P: Planes, wheels: { tint: number[]; lum: number }[], balance: number, blending: number) => {
  const { r: R, g: G, b: B, a: Al } = P;
  const balP = Math.pow(2, -balance);
  const gk = 1 + (1 - blending) * 3;
  const GN = 1024;
  const gW = new Float32Array((GN + 1) * 4);
  for (let k = 0; k <= GN; k += 1) {
    const y = k / GN;
    const yb = Math.pow(y, balP);
    gW[k * 4] = Math.pow(1 - yb, gk);
    gW[k * 4 + 1] = Math.pow(4 * yb * (1 - yb), gk * 0.5);
    gW[k * 4 + 2] = Math.pow(yb, gk);
    gW[k * 4 + 3] = 0.3 + 0.7 * Math.sqrt(y);
  }
  // Per luma step, the summed tint and lift.
  const add = new Float32Array((GN + 1) * 3);
  for (let k = 0; k <= GN; k += 1) {
    const sc = gW[k * 4 + 3];
    for (let c = 0; c < 3; c += 1) {
      let v = 0;
      for (let w = 0; w < 4; w += 1) {
        const m = w < 3 ? gW[k * 4 + w] : 1;
        v += (wheels[w].tint[c] * sc + wheels[w].lum) * m;
      }
      add[k * 3 + c] = v;
    }
  }
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    const y = luma(R[i], G[i], B[i]);
    const gi = ((y <= 0 ? 0 : y >= 1 ? 1 : y) * GN + 0.5) | 0;
    R[i] = clamp01(R[i] + add[gi * 3]);
    G[i] = clamp01(G[i] + add[gi * 3 + 1]);
    B[i] = clamp01(B[i] + add[gi * 3 + 2]);
  }
};

/** Calibration ▸ Shadows (+ magenta, − green, fading out by the midtones) and the profile's matte fade. */
const passFinish = (P: Planes, shTint: number, fade: number) => {
  const { r: R, g: G, b: B, a: Al } = P;
  for (let i = 0; i < Al.length; i += 1) {
    if (Al[i] <= 0) continue;
    let r = R[i];
    let g = G[i];
    let b = B[i];
    if (shTint) {
      const y = clamp01(luma(r, g, b));
      const w = (1 - y) * (1 - y) * shTint * 0.08;
      r += w * 0.5;
      g -= w;
      b += w * 0.5;
    }
    if (fade > 0) {
      r = fade + r * (1 - fade);
      g = fade + g * (1 - fade);
      b = fade + b * (1 - fade);
    }
    R[i] = clamp01(r);
    G[i] = clamp01(g);
    B[i] = clamp01(b);
  }
};

/* -------------------------------------------------------------------------
 * 5. Masks
 * ---------------------------------------------------------------------- */

/** CIE L*a*b* (D65) of an sRGB-encoded colour, 0–1 each. */
const labOf = (r: number, g: number, b: number, lut: Float32Array, out: Float64Array) => {
  const R = toLin(r, lut);
  const G = toLin(g, lut);
  const B = toLin(b, lut);
  const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const fx = X > 0.008856 ? Math.cbrt(X) : 7.787 * X + 16 / 116;
  const fy = Y > 0.008856 ? Math.cbrt(Y) : 7.787 * Y + 16 / 116;
  const fz = Z > 0.008856 ? Math.cbrt(Z) : 7.787 * Z + 16 / 116;
  out[0] = 116 * fy - 16;
  out[1] = 500 * (fx - fy);
  out[2] = 200 * (fy - fz);
};

/** Lightness L* (0–100) of an sRGB-encoded colour. */
const lightnessOf = (r: number, g: number, b: number, lut: Float32Array) => {
  const Y = 0.2126 * toLin(r, lut) + 0.7152 * toLin(g, lut) + 0.0722 * toLin(b, lut);
  return Y > 0.008856 ? 116 * Math.cbrt(Y) - 16 : 903.3 * Y;
};

/**
 * A brush mask: each stroke is a chain of round dabs, its edge softened by
 * Feather; Flow is how much one stroke lays down and Density the most the
 * mask can build up to. The eraser takes away the same way.
 */
const brushCoverage = (strokes: CameraRawBrushStroke[], f: Frame): Float32Array => {
  const m = new Float32Array(f.W * f.H);
  for (const st of strokes) {
    if (!st.points.length) continue;
    const sh = spotShape(st, f);
    const R = Math.max(0.5, Math.abs(st.size) * f.L);
    const inner = Math.min(R * (1 - clamp(st.feather, 0, 100) / 100), R - 0.5);
    const flow = clamp(st.flow, 0, 100) / 100;
    const dens = clamp(st.density, 0, 100) / 100;
    if (flow <= 0 || dens <= 0) continue;
    const x0 = Math.max(0, Math.floor(sh.x0 - R - 1));
    const x1 = Math.min(f.W - 1, Math.ceil(sh.x1 + R + 1));
    const y0 = Math.max(0, Math.floor(sh.y0 - R - 1));
    const y1 = Math.min(f.H - 1, Math.ceil(sh.y1 + R + 1));
    for (let y = y0; y <= y1; y += 1)
      for (let x = x0; x <= x1; x += 1) {
        const d = sh.dist(x, y);
        if (d >= R + 0.5) continue;
        const v = (1 - smooth(inner, R + 0.5, d)) * flow;
        if (v <= 0) continue;
        const i = y * f.W + x;
        if (st.erase) m[i] *= 1 - v * dens;
        else if (m[i] < dens) m[i] += (dens - m[i]) * v;
      }
  }
  return m;
};

/** One component's coverage, 0–1 per buffer pixel (before its Invert). `src` is the picture range masks measure. */
const componentCoverage = (c: CameraRawMaskComponent, f: Frame, src: Planes | null): Float32Array => {
  const { W, H } = f;
  const out = new Float32Array(W * H);
  switch (c.kind) {
    case "brush":
      return brushCoverage(c.strokes, f);
    case "linear": {
      const ax = bx(f, c.x0);
      const ay = by(f, c.y0);
      const dx = bx(f, c.x1) - ax;
      const dy = by(f, c.y1) - ay;
      const l2 = dx * dx + dy * dy;
      for (let y = 0; y < H; y += 1)
        for (let x = 0; x < W; x += 1) {
          const t = l2 > 1e-9 ? ((x - ax) * dx + (y - ay) * dy) / l2 : x - ax < 0 ? 0 : 1;
          out[y * W + x] = 1 - smooth(0, 1, t);
        }
      return out;
    }
    case "radial": {
      const cx = bx(f, c.x);
      const cy = by(f, c.y);
      const rx = Math.max(0.5, Math.abs(c.rx) * f.L);
      const ry = Math.max(0.5, Math.abs(c.ry) * f.L);
      const t = (c.rotation || 0) * RAD;
      const ct = Math.cos(t);
      const st = Math.sin(t);
      const fe = Math.max(clamp(c.feather, 0, 100) / 100, 1 / Math.min(rx, ry));
      for (let y = 0; y < H; y += 1)
        for (let x = 0; x < W; x += 1) {
          // Into the ellipse's own axes; anticlockwise on screen, where y points down.
          const ex = x - cx;
          const ey = cy - y;
          const u = ex * ct + ey * st;
          const v = -ex * st + ey * ct;
          const d = Math.sqrt((u / rx) ** 2 + (v / ry) ** 2);
          out[y * W + x] = 1 - smooth(1 - fe, 1, d);
        }
      return out;
    }
    case "color": {
      if (!src || !c.samples.length) return out;
      const { lin } = luts();
      const lab = new Float64Array(3);
      const samples = c.samples.slice(0, 5).map((p) => {
        labOf(clamp(p.r, 0, 255) / 255, clamp(p.g, 0, 255) / 255, clamp(p.b, 0, 255) / 255, lin, lab);
        return [lab[0], lab[1], lab[2]];
      });
      // Refine: the tolerance, in ΔE (lightness counting half, so a colour stays picked in light and shade).
      const tol = 6 + (clamp(c.refine, 0, 100) / 100) * 40;
      for (let i = 0; i < W * H; i += 1) {
        if (src.a[i] <= 0) continue;
        labOf(src.r[i], src.g[i], src.b[i], lin, lab);
        let best = Infinity;
        for (const sm of samples) {
          const d = ((lab[0] - sm[0]) * 0.5) ** 2 + (lab[1] - sm[1]) ** 2 + (lab[2] - sm[2]) ** 2;
          if (d < best) best = d;
        }
        out[i] = 1 - smooth(tol * 0.5, tol, Math.sqrt(best));
      }
      return out;
    }
    case "luminance": {
      if (!src) return out;
      const { lin } = luts();
      const lo = clamp(Math.min(c.low, c.high), 0, 100);
      const hi = clamp(Math.max(c.low, c.high), 0, 100);
      const lf = clamp(c.lowFeather, 0, 100);
      const hf = clamp(c.highFeather, 0, 100);
      for (let i = 0; i < W * H; i += 1) {
        if (src.a[i] <= 0) continue;
        const l = lightnessOf(src.r[i], src.g[i], src.b[i], lin);
        const below = lf > 0 ? smooth(lo - lf, lo, l) : l >= lo - 1e-6 ? 1 : 0;
        const above = hf > 0 ? 1 - smooth(hi, hi + hf, l) : l <= hi + 1e-6 ? 1 : 0;
        out[i] = below * above;
      }
      return out;
    }
    default:
      return c.raster ? rasterPlane(c.raster, f) : out;
  }
};

/** A mask's coverage: its components combined (add = union, subtract = a × (1 − b), intersect = min), each and the whole optionally inverted. */
const maskCoverageImpl = (mask: CameraRawMask, f: Frame, src: Planes | null): Float32Array => {
  let m: Float32Array | null = null;
  for (const comp of mask.components) {
    const c = componentCoverage(comp, f, src);
    if (comp.invert) for (let i = 0; i < c.length; i += 1) c[i] = 1 - c[i];
    if (!m) {
      m = comp.mode === "subtract" ? new Float32Array(c.length) : c;
      continue;
    }
    if (comp.mode === "subtract") for (let i = 0; i < c.length; i += 1) m[i] *= 1 - c[i];
    else if (comp.mode === "intersect") for (let i = 0; i < c.length; i += 1) m[i] = Math.min(m[i], c[i]);
    else for (let i = 0; i < c.length; i += 1) m[i] = Math.max(m[i], c[i]);
  }
  if (!m) m = new Float32Array(f.W * f.H);
  if (mask.invert) for (let i = 0; i < m.length; i += 1) m[i] = 1 - m[i];
  return m;
};

const localActive = (a: CameraRawLocal) =>
  !!(a.temperature || a.tint || a.exposure || a.contrast || a.highlights || a.shadows || a.whites || a.blacks || a.texture || a.clarity || a.dehaze || a.hue || a.saturation || a.sharpness || a.noise || a.moire || a.defringe || (a.color && a.color.saturation > 0));

const masksActive = (s: CameraRawSettings) => s.masks.filter((m) => m.visible && m.amount > 0 && m.components.length && m.adjust && localActive(m.adjust));

/**
 * The planes local sliders measure the picture against — base layers,
 * blurs, the haze map — each worked out only when a mask first needs it,
 * on the picture as it enters the Masks stage.
 */
class LocalPlanes {
  private cache = new Map<string, unknown>();
  constructor(
    private P: Planes,
    private f: Frame,
  ) {}
  private get<T>(key: string, make: () => T): T {
    if (!this.cache.has(key)) this.cache.set(key, make());
    return this.cache.get(key) as T;
  }
  Y() {
    return this.get("Y", () => filled(lumaPlane(this.P), this.P, Math.max(2, 0.01 * this.f.L)));
  }
  base() {
    return this.get("base", () => guided(this.Y(), this.Y(), this.P.W, this.P.H, toneBaseRadius(this.f.L), 0.012));
  }
  clarity() {
    return this.get("clarity", () => guided(this.Y(), this.Y(), this.P.W, this.P.H, clarityRadius(this.f.L), 0.03));
  }
  texture() {
    return this.get("texture", () => gauss(this.Y(), this.P.W, this.P.H, textureSigma(this.f.L)));
  }
  fine() {
    return this.get("fine", () => gauss(this.Y(), this.P.W, this.P.H, Math.max(0.6, this.f.px)));
  }
  soft() {
    return this.get("soft", () => [this.P.r, this.P.g, this.P.b].map((c) => gaussA(c, this.P, Math.max(0.8, 2.5 * this.f.px))));
  }
  nr() {
    return this.get("nr", () => guided(this.Y(), this.Y(), this.P.W, this.P.H, Math.max(1, Math.round(2 * this.f.px)), 0.004));
  }
  chroma() {
    return this.get("chroma", () => {
      const Y = this.Y();
      const n = Y.length;
      const cr = new Float32Array(n);
      const cb = new Float32Array(n);
      for (let i = 0; i < n; i += 1) {
        cr[i] = this.P.r[i] - Y[i];
        cb[i] = this.P.b[i] - Y[i];
      }
      const sig = Math.max(1.5, 4 * this.f.px);
      return { cr: gaussA(cr, this.P, sig), cb: gaussA(cb, this.P, sig) };
    });
  }
  haze() {
    return this.get("haze", () => hazeMap(this.P));
  }
  near() {
    return this.get("near", () => edgeNearness(this.P, this.f));
  }
}

/**
 * Apply one mask: every pixel it covers gets the mask's local sliders,
 * scaled by coverage × Amount. They work as their global namesakes do,
 * just per pixel.
 */
const applyMask = (P: Planes, mask: CameraRawMask, cov: Float32Array, lp: LocalPlanes, fringeK: Float32Array | null) => {
  const a = mask.adjust;
  const amt = clamp(mask.amount, 0, 200) / 100;
  const { lin, gam } = luts();
  const T = clamp(a.temperature, -100, 100) / 100;
  const M = clamp(a.tint, -100, 100) / 100;
  const ev = clamp(a.exposure, -4, 4);
  const C = clamp(a.contrast, -100, 100) / 100;
  const HL = clamp(a.highlights, -100, 100) / 100;
  const SH = clamp(a.shadows, -100, 100) / 100;
  const WH = clamp(a.whites, -100, 100) / 100;
  const BL = clamp(a.blacks, -100, 100) / 100;
  const TX = clamp(a.texture, -100, 100) / 100;
  const CL = clamp(a.clarity, -100, 100) / 100;
  const DH = clamp(a.dehaze, -100, 100) / 100;
  const HU = clamp(a.hue, -180, 180);
  const SA = clamp(a.saturation, -100, 100) / 100;
  const SP = clamp(a.sharpness, -100, 100) / 100;
  const NZ = clamp(a.noise, -100, 100) / 100;
  const MO = clamp(a.moire, -100, 100) / 100;
  const DF = clamp(a.defringe, -100, 100) / 100;
  const tint = a.color && a.color.saturation > 0 ? tintVector(a.color.hue).map((x) => x * (clamp(a.color.saturation, 0, 100) / 100) * 0.35) : null;
  const Y = TX || CL || SP || NZ || MO ? lp.Y() : null;
  const base = SH || HL ? lp.base() : null;
  const cBase = CL ? lp.clarity() : null;
  const tBlur = TX ? lp.texture() : null;
  const fine = SP > 0 || NZ < 0 ? lp.fine() : null;
  const soft = SP < 0 ? lp.soft() : null;
  const nr = NZ > 0 ? lp.nr() : null;
  const chroma = MO > 0 ? lp.chroma() : null;
  const haze = DH ? lp.haze() : null;
  const near = DF > 0 ? lp.near() : null;
  const pa = purpleArc([30, 70]);
  const ga = greenArc([40, 60]);
  // White balance in log gains, so a partly covered pixel gets the matching fraction of the shift.
  const g1 = wbGains(T, M).map(Math.log);
  // …as a table over coverage × Amount (0–2), with exposure folded in.
  const KN = 512;
  const gainL = new Float32Array((KN + 1) * 3);
  if (T || M || ev)
    for (let q = 0; q <= KN; q += 1) {
      const k = (q / KN) * 2;
      const e = Math.pow(2, ev * k);
      for (let ch = 0; ch < 3; ch += 1) gainL[q * 3 + ch] = Math.exp(g1[ch] * k) * e;
    }
  const c = new Float64Array(3);
  const hsv = new Float64Array(3);
  for (let i = 0; i < cov.length; i += 1) {
    const k = cov[i] * amt;
    if (k <= 1e-4 || P.a[i] <= 0) continue;
    c[0] = P.r[i];
    c[1] = P.g[i];
    c[2] = P.b[i];
    if (T || M || ev) {
      const q = Math.round(Math.min(k, 2) * (KN / 2)) * 3;
      for (let ch = 0; ch < 3; ch += 1) c[ch] = toGam(toLin(c[ch], lin) * gainL[q + ch], gam);
    }
    if (haze) dehazePixel(c, haze.t[i], haze.A, clamp(DH * k, -1, 1));
    if (base) {
      const bb = Math.max(1e-3, base[i]);
      const ratio = highlightsFn(shadowsFn(bb, SH * k), HL * k) / bb;
      c[0] *= ratio;
      c[1] *= ratio;
      c[2] *= ratio;
    }
    if (C || WH || BL) for (let ch = 0; ch < 3; ch += 1) c[ch] = blacksFn(whitesFn(contrastFn(c[ch], C * k), WH * k), BL * k);
    let delta = 0;
    if (Y) {
      const y = Y[i];
      if (tBlur) delta += textureDelta(y - tBlur[i], TX * k);
      if (cBase) delta += clarityDelta(y - cBase[i], CL * k, luma(c[0], c[1], c[2]));
      if (fine && SP > 0) delta += SP * k * 1.5 * (y - fine[i]);
      if (nr) delta += Math.min(1, NZ * k * 1.5) * (nr[i] - y);
      if (fine && NZ < 0) delta += -NZ * k * 0.6 * (y - fine[i]);
    }
    c[0] += delta;
    c[1] += delta;
    c[2] += delta;
    if (soft) {
      const q = Math.min(1, -SP * k);
      for (let ch = 0; ch < 3; ch += 1) c[ch] += (soft[ch][i] - c[ch]) * q;
    }
    if (chroma && Y) {
      // Moiré: smooth the colour (not the detail) at mid frequencies.
      const q = Math.min(1, MO * k);
      const y = luma(c[0], c[1], c[2]);
      const cr = c[0] - y + (chroma.cr[i] - (c[0] - y)) * q;
      const cb = c[2] - y + (chroma.cb[i] - (c[2] - y)) * q;
      c[0] = y + cr;
      c[2] = y + cb;
      c[1] = (y - LR * c[0] - LB * c[2]) / LG;
    }
    if (near && near[i] > 0) {
      const h = hueOf(c[0], c[1], c[2]);
      const w = Math.max(inArc(h, pa[0], pa[1]), inArc(h, ga[0], ga[1])) * near[i] * Math.min(1, DF * k);
      if (w > 0) {
        const y = luma(c[0], c[1], c[2]);
        for (let ch = 0; ch < 3; ch += 1) c[ch] = y + (c[ch] - y) * (1 - w);
      }
    } else if (DF < 0 && fringeK && fringeK[i] > 0) {
      // Negative Defringe protects an area from the global Defringe: the colour it took is given back.
      const q = Math.min(1, -DF * k);
      const y = luma(c[0], c[1], c[2]);
      const back = 1 / Math.max(0.05, 1 - fringeK[i] * q);
      for (let ch = 0; ch < 3; ch += 1) c[ch] = y + (c[ch] - y) * back;
    }
    if (HU || SA) {
      c[0] = clamp01(c[0]);
      c[1] = clamp01(c[1]);
      c[2] = clamp01(c[2]);
      const mx = Math.max(c[0], c[1], c[2]);
      const mn = Math.min(c[0], c[1], c[2]);
      if (mx - mn > 1e-6) {
        const s = clamp01(((mx - mn) / mx) * Math.max(0, 1 + SA * k));
        hsvInto(hueOf(c[0], c[1], c[2]) + HU * k, s, mx, hsv);
        c[0] = hsv[0];
        c[1] = hsv[1];
        c[2] = hsv[2];
      }
    }
    if (tint) {
      const y = clamp01(luma(c[0], c[1], c[2]));
      const sc = k * (0.3 + 0.7 * Math.sqrt(y));
      c[0] += tint[0] * sc;
      c[1] += tint[1] * sc;
      c[2] += tint[2] * sc;
    }
    P.r[i] = clamp01(c[0]);
    P.g[i] = clamp01(c[1]);
    P.b[i] = clamp01(c[2]);
  }
};

/* -------------------------------------------------------------------------
 * 6. Detail
 * ---------------------------------------------------------------------- */

const detailActive = (s: CameraRawSettings) => s.detail.sharpening.amount > 0 || s.detail.noise.luminance > 0 || s.detail.color.amount > 0;

/**
 * Detail: noise reduction and sharpening, on luminance and colour apart —
 * the eye forgives soft colour far more than soft detail, so colour noise
 * can be smoothed hard while luminance keeps its edges.
 *  - Luminance NR: an edge-preserving guided filter; Detail keeps more
 *    fine structure (a tighter edge threshold), Contrast restores some of
 *    the local contrast smoothing takes away.
 *  - Color NR: colour difference planes blurred; Detail keeps colour edges
 *    (a guided filter that follows luminance), Smoothness evens out the
 *    wider, blotchy colour mottling as well.
 *  - Sharpening: an unsharp mask on luminance. Radius sets the blur;
 *    Detail caps the boost of large differences so edges don't halo;
 *    Masking limits it to edges (0 = everywhere), keeping smooth areas
 *    such as skies and skin unsharpened.
 * Radii are document pixels × pxScale, so the preview and the full-size
 * render agree.
 */
const detailStage = (P: Planes, s: CameraRawSettings, f: Frame) => {
  const { W, H } = P;
  const n = W * H;
  const sh = s.detail.sharpening;
  const nz = s.detail.noise;
  const cn = s.detail.color;
  const Y = filled(lumaPlane(P), P, Math.max(2, 3 * f.px));
  let Yn = Y;
  if (nz.luminance > 0) {
    const L = clamp(nz.luminance, 0, 100) / 100;
    const rr = Math.max(1, Math.round((1 + 3 * L) * f.px));
    const eps = (0.0004 + L * L * 0.01) * (1.4 - clamp(nz.detail, 0, 100) / 100);
    const S = guided(Y, Y, W, H, rr, eps);
    const con = clamp(nz.contrast, 0, 100) / 100;
    if (con > 0) {
      const S2 = gauss(S, W, H, rr * 2);
      for (let i = 0; i < n; i += 1) S[i] += con * 0.6 * (S[i] - S2[i]);
    }
    const k = Math.min(1, L * 1.6);
    Yn = new Float32Array(n);
    for (let i = 0; i < n; i += 1) Yn[i] = Y[i] + (S[i] - Y[i]) * k;
  }
  let dcr: Float32Array | null = null;
  let dcb: Float32Array | null = null;
  if (cn.amount > 0) {
    const A = clamp(cn.amount, 0, 100) / 100;
    const sig = (0.75 + A * 3.5) * f.px;
    const cr = new Float32Array(n);
    const cb = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      cr[i] = P.r[i] - Y[i];
      cb[i] = P.b[i] - Y[i];
    }
    // Colour noise is coarse and so is its fix: worked at half size (or less) when the blur is wide enough.
    const fct = Math.min(W, H) >= 32 ? Math.max(2, Math.floor(sig / 1.5)) : 1;
    const sm = (q: Float32Array) => (fct > 1 ? shrink(q, W, H, fct).p : q);
    const w = fct > 1 ? Math.ceil(W / fct) : W;
    const h = fct > 1 ? Math.ceil(H / fct) : H;
    const al = P.opaque ? null : sm(P.a);
    const Ys = sm(Y);
    const crs = sm(cr);
    const cbs = sm(cb);
    const ss = sig / fct;
    const det = (clamp(cn.detail, 0, 100) / 100) * 0.8;
    const smo = (clamp(cn.smoothness, 0, 100) / 100) * 0.6;
    const k = Math.min(1, A * 2.5);
    const blurred = [gaussW(crs, al, w, h, ss), gaussW(cbs, al, w, h, ss)];
    if (det > 0) {
      // Detail: along luminance edges, where colour edges belong, the colour keeps more of its own detail.
      const edge = gradient(Ys, w, h);
      for (let i = 0; i < w * h; i += 1) {
        const k = det * smooth(0.02, 0.12, edge[i]);
        if (k <= 0) continue;
        blurred[0][i] += (crs[i] - blurred[0][i]) * k;
        blurred[1][i] += (cbs[i] - blurred[1][i]) * k;
      }
    }
    const deltas = blurred.map((b0, c) => {
      const src = c === 0 ? crs : cbs;
      let b1 = b0;
      if (smo > 0) {
        const wide = gaussW(b0, al, w, h, ss * 2.5);
        b1 = b0.map((v, i) => v + (wide[i] - v) * smo);
      }
      const d = new Float32Array(w * h);
      for (let i = 0; i < w * h; i += 1) d[i] = (b1[i] - src[i]) * k;
      if (fct === 1) return d;
      // Back at full size, the full-size chroma's own detail re-measured against the smoothed result.
      const full = grow(b1, w, h, W, H, fct);
      const orig = c === 0 ? cr : cb;
      for (let i = 0; i < n; i += 1) full[i] = (full[i] - orig[i]) * k;
      return full;
    });
    dcr = deltas[0];
    dcb = deltas[1];
  }
  if (sh.amount > 0) {
    const sig = clamp(sh.radius, 0.5, 3) * f.px * 0.7;
    const blur = gauss(Yn, W, H, sig);
    const t = 0.01 + 0.25 * Math.pow(clamp(sh.detail, 0, 100) / 100, 1.5);
    const A = (clamp(sh.amount, 0, 150) / 100) * 1.6;
    const mk = clamp(sh.masking, 0, 100) / 100;
    let edge: Float32Array | null = null;
    if (mk > 0) edge = gradient(gauss(Yn, W, H, Math.max(0.7, f.px)), W, H);
    const th = mk * 0.15;
    const out = Yn === Y ? new Float32Array(n) : Yn;
    for (let i = 0; i < n; i += 1) {
      const hp = Yn[i] - blur[i];
      const lim = hp / Math.sqrt(1 + (hp / t) ** 2);
      const m = edge ? smooth(th * 0.5, th * 1.5, edge[i]) : 1;
      out[i] = Yn[i] + A * lim * m;
    }
    Yn = out;
  }
  for (let i = 0; i < n; i += 1) {
    if (P.a[i] <= 0) continue;
    const dy = Yn[i] - Y[i];
    const r = dcr ? dcr[i] : 0;
    const b = dcb ? dcb[i] : 0;
    const g = -(LR * r + LB * b) / LG;
    P.r[i] = clamp01(P.r[i] + dy + r);
    P.g[i] = clamp01(P.g[i] + dy + g);
    P.b[i] = clamp01(P.b[i] + dy + b);
  }
};

/* -------------------------------------------------------------------------
 * 7. Lens Blur
 * ---------------------------------------------------------------------- */

const DISC: Inside = (u, v) => u * u + v * v <= 1;
const ringInside =
  (inner: number): Inside =>
  (u, v) => {
    const q = u * u + v * v;
    return q <= 1 && q >= inner * inner;
  };
/** Cat's eye: the disc clipped by the lens barrel — two offset discs' overlap, squeezed along `theta` (radially). */
const catEyeInside = (theta: number): Inside => {
  const ox = 0.4 * Math.cos(theta);
  const oy = 0.4 * Math.sin(theta);
  return (u, v) => (u - ox) ** 2 + (v - oy) ** 2 <= 1 && (u + ox) ** 2 + (v + oy) ** 2 <= 1;
};

/** The box (no margin) as its own picture: what depth is estimated on. */
const boxPixels = (P: Planes, f: Frame): Pixels => {
  const out = new Uint8ClampedArray(f.w * f.h * 4);
  for (let y = 0; y < f.h; y += 1)
    for (let x = 0; x < f.w; x += 1) {
      const i = (y + f.oy) * P.W + x + f.ox;
      const o = (y * f.w + x) * 4;
      out[o] = Math.round(clamp01(P.r[i]) * 255);
      out[o + 1] = Math.round(clamp01(P.g[i]) * 255);
      out[o + 2] = Math.round(clamp01(P.b[i]) * 255);
      out[o + 3] = Math.round(P.a[i] * 255);
    }
  return { width: f.w, height: f.h, data: out };
};

/**
 * Lens Blur: each pixel blurs by how far its depth lies outside the Focal
 * Range, to Amount's widest at a third of the depth range beyond it. The
 * picture is blurred, in linear light so bright points bloom as they do
 * through a lens, with the bokeh's shape at a ladder of radii, and each
 * pixel mixes the two rungs either side of its own radius (the Blur
 * Gallery's method, so cost doesn't grow with the picture's depth
 * complexity). Boost brightens highlights before the blur so they spread
 * into bright discs instead of grey smudges.
 *  - circle: a plain disc; blade: a hexagon (a six-bladed iris);
 *  - ring: a doughnut, like a mirror lens; bubble: a disc with a bright rim
 *    (an over-corrected lens), as a disc and a thin ring together;
 *  - catEye: discs clipped towards the edges of the frame, squeezed
 *    radially, as the lens barrel cuts off oblique light.
 * Depth is from the stored raster, else estimated from the picture.
 */
const lensBlurStage = (P: Planes, s: CameraRawSettings, f: Frame) => {
  const lb = s.lensBlur;
  const { W, H } = P;
  const n = W * H;
  const depth = lb.depth && lb.depth.width > 0 && lb.depth.height > 0 ? lb.depth : estimateDepthImpl(boxPixels(P, f), null);
  const D = rasterPlane(depth, f);
  const lo = clamp(Math.min(lb.focalRange[0], lb.focalRange[1]), 0, 100) / 100;
  const hi = clamp(Math.max(lb.focalRange[0], lb.focalRange[1]), 0, 100) / 100;
  const maxR = (clamp(lb.amount, 0, 100) / 100) * 0.035 * f.L;
  const rad = new Float32Array(n);
  let max = 0;
  for (let i = 0; i < n; i += 1) {
    const d = D[i];
    const dist = d < lo ? lo - d : d > hi ? d - hi : 0;
    rad[i] = maxR * smooth(0, 0.35, dist);
    if (rad[i] > max) max = rad[i];
  }
  if (max < 0.5) return;
  const levels = lensLevels(max, false);
  if (levels.length < 2) return;
  const { lin, gam } = luts();
  const boost = (clamp(lb.boost, 0, 100) / 100) * 4;
  const planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), P.a];
  for (let i = 0; i < n; i += 1) {
    const a = P.a[i];
    if (a <= 0) continue;
    const r = toLin(P.r[i], lin);
    const g = toLin(P.g[i], lin);
    const b = toLin(P.b[i], lin);
    let gain = 1;
    if (boost > 0) gain += boost * smooth(0.55, 0.9, YR * r + YG * g + YB * b) * Math.min(1, rad[i] / 2);
    planes[0][i] = r * a * gain;
    planes[1][i] = g * a * gain;
    planes[2][i] = b * a * gain;
  }
  // The shape, as kernels mixed by weights (constant, or per pixel for the cat's eye).
  const bokeh: CameraRawBokeh = lb.bokeh;
  type Term = { inside: Inside; w: number | Float32Array };
  let terms: Term[];
  if (bokeh === "blade") terms = [{ inside: irisInside(6, 0.15, 0), w: 1 }];
  else if (bokeh === "ring") terms = [{ inside: ringInside(0.55), w: 1 }];
  else if (bokeh === "bubble")
    terms = [
      { inside: DISC, w: 0.5 },
      { inside: ringInside(0.78), w: 0.5 },
    ];
  else if (bokeh === "catEye") {
    const cx = f.ox + f.w / 2 - 0.5;
    const cy = f.oy + f.h / 2 - 0.5;
    const rMax = 0.5 * Math.sqrt(f.w * f.w + f.h * f.h);
    const wd = new Float32Array(n);
    const wo = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    for (let y = 0; y < H; y += 1)
      for (let x = 0; x < W; x += 1) {
        const i = y * W + x;
        const cw = smooth(0.25, 0.9, Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) / rMax);
        let ang = Math.atan2(y - cy, x - cx) / RAD;
        ang = ((ang % 180) + 180) % 180;
        const q = ang / 45;
        const i0 = Math.floor(q) % 4;
        const t = q - Math.floor(q);
        wd[i] = 1 - cw;
        wo[i0][i] += cw * (1 - t);
        wo[(i0 + 1) % 4][i] += cw * t;
      }
    terms = [{ inside: DISC, w: wd }, ...wo.map((w, k) => ({ inside: catEyeInside(k * 45 * RAD), w }))];
  } else terms = [{ inside: DISC, w: 1 }];

  const pos = new Float32Array(n);
  const used = new Uint8Array(levels.length);
  const rowLo = new Int32Array(levels.length).fill(H);
  const rowHi = new Int32Array(levels.length).fill(-1);
  for (let i = 0; i < n; i += 1) {
    const r = rad[i];
    let k = 0;
    while (k < levels.length - 2 && levels[k + 1] < r) k += 1;
    const span = levels[k + 1] - levels[k];
    const t = span > 0 ? clamp((r - levels[k]) / span, 0, 1) : 0;
    pos[i] = k + t;
    const y = (i / W) | 0;
    used[k] = 1;
    rowLo[k] = Math.min(rowLo[k], y);
    rowHi[k] = Math.max(rowHi[k], y);
    if (t > 0) {
      used[k + 1] = 1;
      rowLo[k + 1] = Math.min(rowLo[k + 1], y);
      rowHi[k + 1] = Math.max(rowHi[k + 1], y);
    }
  }
  const ops = levels.map((r, k) => {
    if (k === 0 || !used[k]) return null;
    const shaped = r >= 3;
    const tops: PlaneOp[] = shaped ? terms.map((t) => kernelOp(r, t.inside, 6)) : [];
    const reachPx = Math.ceil(shaped ? r : r * 1.5) + 2 + Math.ceil(r / 6) * 2;
    return (plane: Float32Array, y0: number, y1: number) => {
      const a = Math.max(0, y0 - reachPx);
      const b = Math.min(H - 1, y1 + reachPx);
      const band = plane.subarray(a * W, (b + 1) * W);
      const bh = b - a + 1;
      if (!shaped) return { res: gauss(new Float32Array(band), W, bh, (r + 0.5) / 2), from: a };
      if (terms.length === 1) return { res: tops[0](new Float32Array(band), W, bh), from: a };
      const res = new Float32Array(band.length);
      terms.forEach((t, j) => {
        const part = tops[j](new Float32Array(band), W, bh);
        if (typeof t.w === "number") for (let q = 0; q < res.length; q += 1) res[q] += part[q] * (t.w as number);
        else {
          const w = t.w as Float32Array;
          const off = a * W;
          for (let q = 0; q < res.length; q += 1) res[q] += part[q] * w[q + off];
        }
      });
      return { res, from: a };
    };
  });
  const out = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  const chans = P.opaque ? 3 : 4;
  for (let ch = 0; ch < chans; ch += 1) {
    const base = planes[ch];
    const o = out[ch];
    for (let k = 0; k < levels.length; k += 1) {
      if (!used[k]) continue;
      const op = ops[k];
      const y0 = rowLo[k];
      const y1 = rowHi[k];
      const { res, from } = op ? op(base, y0, y1) : { res: base, from: 0 };
      const shift = from * W;
      for (let i = y0 * W, end = (y1 + 1) * W; i < end; i += 1) {
        const w = 1 - Math.abs(pos[i] - k);
        if (w > 0) o[i] += w * res[i - shift];
      }
    }
  }
  for (let i = 0; i < n; i += 1) {
    if (P.a[i] <= 0 || rad[i] <= 0) continue;
    const a = P.opaque ? 1 : out[3][i];
    if (a <= 1e-5) continue;
    P.r[i] = clamp01(toGam(out[0][i] / a, gam));
    P.g[i] = clamp01(toGam(out[1][i] / a, gam));
    P.b[i] = clamp01(toGam(out[2][i] / a, gam));
  }
};

/**
 * Depth from a single picture, the way the eye guesses it: lower in the
 * frame is usually nearer (the ground comes towards us), what is sharp is
 * usually what the photographer focused on — near — and blurred areas lie
 * behind; an AI subject mask, when there is one, is kept nearest. The cues
 * are mixed, smoothed with an edge-aware filter so depth changes where the
 * picture does, and stretched to fill 0–255 (0 = near).
 */
const estimateDepthImpl = (img: Pixels, subject: { width: number; height: number; data: Uint8Array } | null): CameraRawRaster => {
  const { img: small } = fitPixels(img, CAMERA_RAW_LIMITS.raster);
  const w = small.width;
  const h = small.height;
  const n = w * h;
  if (n <= 0) return { width: 1, height: 1, data: encodeRaster(new Uint8Array(1)) };
  const P = toPlanes(small);
  const Y = filled(lumaPlane(P), P, 2);
  const L = Math.max(w, h);
  const lap = new Float32Array(n);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const l = Y[y * w + Math.max(0, x - 1)] + Y[y * w + Math.min(w - 1, x + 1)] + Y[Math.max(0, y - 1) * w + x] + Y[Math.min(h - 1, y + 1) * w + x];
      lap[i] = Math.abs(4 * Y[i] - l);
    }
  const energy = boxMean(lap, w, h, Math.max(2, Math.round(L / 40)));
  const top = Math.max(1e-4, percentile(energy, 0.95));
  const d = new Float32Array(n);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      const sharp = clamp01(energy[i] / top);
      const far = 1 - (h > 1 ? y / (h - 1) : 0.5);
      d[i] = 0.6 * far + 0.4 * (1 - sharp);
    }
  let dd = guided(Y, d, w, h, Math.max(2, Math.round(L / 16)), 0.004);
  if (subject && subject.width > 0 && subject.height > 0) {
    const sp = new Float32Array(subject.width * subject.height);
    for (let i = 0; i < sp.length; i += 1) sp[i] = (subject.data[i] ?? 0) / 255;
    const sm = new Float32Array(n);
    for (let y = 0; y < h; y += 1)
      for (let x = 0; x < w; x += 1) sm[y * w + x] = sampleClamped(sp, subject.width, subject.height, ((x + 0.5) / w) * subject.width - 0.5, ((y + 0.5) / h) * subject.height - 0.5);
    dd = dd.map((v, i) => v * (1 - sm[i]) + 0.02 * sm[i]);
  }
  const plo = percentile(dd, 0.02);
  const phi = percentile(dd, 0.98);
  const bytes = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) bytes[i] = Math.round(clamp01(phi - plo > 1e-4 ? (dd[i] - plo) / (phi - plo) : 0.5) * 255);
  return { width: w, height: h, data: encodeRaster(bytes) };
};

/* -------------------------------------------------------------------------
 * 8. Effects
 * ---------------------------------------------------------------------- */

/**
 * Post-crop vignetting, on the layer's box (what the crop leaves):
 *  - Highlight Priority darkens as an exposure change would, in linear
 *    light, easing off on bright tones so highlights keep their sparkle;
 *  - Color Priority darkens keeping hues and saturation exactly;
 *  - Paint Overlay mixes in black (or white), flattening contrast at the
 *    edges, the old-fashioned way.
 * Midpoint sets how far in it starts, Roundness goes from the box's shape
 * (−) to a circle (+), Feather is how soft its edge is, Highlights
 * protects bright areas from a darkening vignette.
 */
const postCropVignette = (P: Planes, f: Frame, v: CameraRawSettings["effects"]["vignette"]) => {
  const A = clamp(v.amount, -100, 100) / 100;
  const mid = clamp(v.midpoint, 0, 100) / 100;
  const round = clamp(v.roundness, -100, 100) / 100;
  const fe = clamp(v.feather, 0, 100) / 100;
  const hl = clamp(v.highlights, 0, 100) / 100;
  const cx = f.ox + f.w / 2 - 0.5;
  const cy = f.oy + f.h / 2 - 0.5;
  const hw = f.w / 2;
  const hh = f.h / 2;
  const r0 = (hw + hh) / 2;
  const sx = hw + (r0 - hw) * Math.max(0, round);
  const sy = hh + (r0 - hh) * Math.max(0, round);
  const p = 2 + Math.max(0, -round) * 6;
  const c0 = 0.35 + 0.9 * mid;
  const powL = new Float32Array(1026);
  for (let q = 0; q < powL.length; q += 1) powL[q] = Math.pow(Math.max(0, 1 - Math.min(1, q / 1024) * 0.95), 1 / 2.2);
  const hwid = 0.05 + 0.6 * fe;
  for (let y = 0; y < P.H; y += 1) {
    const vv = Math.abs(y - cy) / sy;
    for (let x = 0; x < P.W; x += 1) {
      const i = y * P.W + x;
      if (P.a[i] <= 0) continue;
      const u = Math.abs(x - cx) / sx;
      const d = p === 2 ? Math.sqrt(u * u + vv * vv) : Math.pow(Math.pow(u, p) + Math.pow(vv, p), 1 / p);
      const fall = smooth(c0 - hwid, c0 + hwid, d);
      if (fall <= 0) continue;
      let k = A * fall;
      const r = P.r[i];
      const g = P.g[i];
      const b = P.b[i];
      if (v.style === "paintOverlay") {
        const t = k < 0 ? 0 : 1;
        const q = Math.abs(k) * 0.85;
        P.r[i] = r + (t - r) * q;
        P.g[i] = g + (t - g) * q;
        P.b[i] = b + (t - b) * q;
        continue;
      }
      if (k > 0) {
        const q = k * 0.9;
        P.r[i] = 1 - (1 - r) * (1 - q);
        P.g[i] = 1 - (1 - g) * (1 - q);
        P.b[i] = 1 - (1 - b) * (1 - q);
        continue;
      }
      const y0 = luma(r, g, b);
      k *= 1 - hl * smooth(0.5, 1, y0);
      if (v.style === "highlightPriority") {
        k *= 1 - 0.5 * smooth(0.7, 1, y0);
        // A gain in linear light is, near enough, a gain of its 1/2.2 power on sRGB-encoded values.
        const x = (k < -1 ? 1 : -k) * 1024;
        const q = x | 0;
        const m = powL[q] + (powL[q + 1] - powL[q]) * (x - q);
        P.r[i] = r * m;
        P.g[i] = g * m;
        P.b[i] = b * m;
      } else {
        const m = 1 + k * 0.9;
        P.r[i] = r * m;
        P.g[i] = g * m;
        P.b[i] = b * m;
      }
    }
  }
};

/** Zero-mean, unit-variance noise (triangular: the grain is blurred into a bell curve anyway, and this is far cheaper than Box–Muller). */
const gaussNoise = (rand: () => number, n: number): Float32Array => {
  const out = new Float32Array(n);
  const k = Math.sqrt(6);
  for (let i = 0; i < n; i += 1) out[i] = (rand() + rand() - 1) * k;
  return out;
};

const normalise = (p: Float32Array) => {
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < p.length; i += 1) {
    sum += p[i];
    sq += p[i] * p[i];
  }
  const mean = sum / Math.max(1, p.length);
  const sd = Math.sqrt(Math.max(1e-12, sq / Math.max(1, p.length) - mean * mean));
  for (let i = 0; i < p.length; i += 1) p[i] = (p[i] - mean) / sd;
  return p;
};

/**
 * Grain, like film's: Size is the grain's size in document pixels (so at a
 * reduced preview, where grains are smaller than a pixel, they average out
 * and the grain is fainter, just as the full-size picture looks when
 * shrunk); Roughness mixes in clumps a few grains wide, so the texture
 * goes from even to irregular. Strongest in the midtones, as silver grain
 * shows most there; monochrome. Fixed per filter by its seed.
 */
const grainStage = (P: Planes, s: CameraRawSettings, f: Frame) => {
  const gr = s.effects.grain;
  const amt = clamp(gr.amount, 0, 100) / 100;
  const n = P.W * P.H;
  const rand = prng(s.seed);
  const sigma = (0.4 + (clamp(gr.size, 0, 100) / 100) * 2.6) * f.px;
  const rough = clamp(gr.roughness, 0, 100) / 100;
  let g = gaussNoise(rand, n);
  let ampScale = 1;
  if (sigma >= 0.5) g = normalise(gauss(g, P.W, P.H, sigma));
  else ampScale = Math.max(0.05, sigma / 0.5);
  if (rough > 0) {
    // The clumps are smooth, so they are made small and enlarged.
    const sc = Math.max(0.8, sigma * 2.5);
    const fc = Math.max(1, Math.floor(sc / 1.5));
    const cw = Math.ceil(P.W / fc);
    const ch = Math.ceil(P.H / fc);
    const small = gauss(gaussNoise(rand, cw * ch), cw, ch, sc / fc);
    const coarse = normalise(fc > 1 ? grow(small, cw, ch, P.W, P.H, fc) : small);
    for (let i = 0; i < n; i += 1) g[i] = g[i] * (1 - rough * 0.6) + coarse[i] * rough * 0.6;
    g = normalise(g);
  }
  const k = amt * 0.11 * ampScale;
  for (let i = 0; i < n; i += 1) {
    if (P.a[i] <= 0) continue;
    const y = clamp01(luma(P.r[i], P.g[i], P.b[i]));
    const d = g[i] * k * (0.25 + 3 * y * (1 - y));
    P.r[i] = clamp01(P.r[i] + d);
    P.g[i] = clamp01(P.g[i] + d);
    P.b[i] = clamp01(P.b[i] + d);
  }
};

/* -------------------------------------------------------------------------
 * The render
 * ---------------------------------------------------------------------- */

const opticsActive = (s: CameraRawSettings) => {
  const o = s.optics;
  return o.removeChromaticAberration || o.defringe.purpleAmount > 0 || o.defringe.greenAmount > 0 || !!o.vignette.amount;
};

const healActive = (s: CameraRawSettings) => s.healing.filter((h) => h.opacity > 0 && h.size > 0 && h.points.length);

/**
 * Run Camera Raw on `img` (straight RGBA). `pxScale` is buffer px per
 * document pixel; `pad` the transparent margin round the layer's box.
 */
export const renderCameraRaw = (img: Pixels, s: CameraRawSettings, pxScale: number, pad: number): Pixels => {
  const f = frameOf(img.width, img.height, pad, pxScale);
  const p = paramsOf(s);
  const gfl = globalFlags(s, p);
  const geo = geometryOn(s);
  const optics = opticsActive(s);
  const spots = healActive(s);
  const eyes = s.redEye.filter((e) => e.rx > 0 && e.ry > 0);
  const masks = masksActive(s);
  const detail = detailActive(s);
  const lens = s.lensBlur.enabled && s.lensBlur.amount > 0;
  const vignette = !!s.effects.vignette.amount;
  const grain = s.effects.grain.amount > 0;
  if (!geo && !optics && !spots.length && !eyes.length && !gfl.any && !masks.length && !detail && !lens && !vignette && !grain) return { ...img, data: new Uint8ClampedArray(img.data) };

  // Progress, a stage at a time: each stage's share is roughly what it costs.
  const cost = { geo: geo ? 3 : 0, optics: optics ? 2 : 0, spots: spots.length + eyes.length, global: gfl.any ? 3 : 0, masks: masks.length * 2, detail: detail ? 4 : 0, lens: lens ? 6 : 0, finish: (vignette ? 1 : 0) + (grain ? 1 : 0) + 1 };
  const total = Object.values(cost).reduce((a, b) => a + b, 0);
  let spent = 0;
  const stage = (share: number) => {
    spent += share;
    reportProgress(spent / total);
  };

  let P = toPlanes(img);
  if (geo) P = applyGeometryPlanes(P, s, f);
  stage(cost.geo);
  // Range masks measure the picture as it comes out of Geometry — what the workspace shows them on.
  const needsSrc = masks.some((m) => m.components.some((c) => c.kind === "color" || c.kind === "luminance"));
  const rangeSrc = needsSrc ? copyPlanes(P) : null;

  let fringeK: Float32Array | null = null;
  if (optics) {
    const o = s.optics;
    if (o.removeChromaticAberration) removeCA(P, f);
    if (o.defringe.purpleAmount > 0 || o.defringe.greenAmount > 0) {
      const keep = masks.some((m) => m.adjust.defringe < 0);
      const before = keep ? P.r.slice() : null;
      const beforeB = keep ? P.b.slice() : null;
      defringe(P, o.defringe.purpleAmount, o.defringe.purpleHue, o.defringe.greenAmount, o.defringe.greenHue, edgeNearness(P, f));
      if (before && beforeB) {
        // How much colour each pixel lost, for masks with negative Defringe to give back.
        fringeK = new Float32Array(P.W * P.H);
        for (let i = 0; i < fringeK.length; i += 1) {
          const y = luma(P.r[i], P.g[i], P.b[i]);
          const was = Math.abs(before[i] - y) + Math.abs(beforeB[i] - y);
          const now = Math.abs(P.r[i] - y) + Math.abs(P.b[i] - y);
          fringeK[i] = was > 1e-4 ? clamp01(1 - now / was) : 0;
        }
      }
    }
    if (o.vignette.amount) lensVignette(P, f, o.vignette.amount, o.vignette.midpoint);
  }
  stage(cost.optics);
  for (const spot of spots) healSpot(P, f, spot);
  for (const eye of eyes) redEyeFix(P, f, eye);
  stage(cost.spots);
  if (gfl.any) globalStage(P, s, f, p, gfl);
  stage(cost.global);
  if (masks.length) {
    const lp = new LocalPlanes(copyPlanes(P), f);
    for (const m of masks) {
      applyMask(P, m, maskCoverageImpl(m, f, rangeSrc), lp, fringeK);
      stage(2);
    }
  }
  if (detail) detailStage(P, s, f);
  stage(cost.detail);
  if (lens) progressSpan(spent / total, (spent + cost.lens) / total, () => lensBlurStage(P, s, f));
  spent += cost.lens;
  if (vignette) postCropVignette(P, f, s.effects.vignette);
  if (grain) grainStage(P, s, f);
  return fromPlanes(P);
};

/** Geometry only (Upright, Transform, Distortion, Constrain Crop): the picture every pin is placed on. Same size as the input. */
export const applyGeometry = (img: Pixels, s: CameraRawSettings, pad: number): Pixels => {
  if (!geometryOn(s)) return { ...img, data: new Uint8ClampedArray(img.data) };
  return fromPlanes(applyGeometryPlanes(toPlanes(img), s, frameOf(img.width, img.height, pad, 1)));
};

/* -------------------------------------------------------------------------
 * Analysis for the workspace
 * ---------------------------------------------------------------------- */

/** Luma (0–1) of drawn pixels, sampled to at most ~250 000. */
const lumaSamples = (img: Pixels): { y: Float32Array; sat: number } => {
  const n = img.width * img.height;
  const step = Math.max(1, Math.floor(n / 250000));
  const d = img.data;
  const out: number[] = [];
  let sat = 0;
  for (let i = 0; i < n; i += step) {
    if (d[i * 4 + 3] === 0) continue;
    const r = d[i * 4] / 255;
    const g = d[i * 4 + 1] / 255;
    const b = d[i * 4 + 2] / 255;
    out.push(luma(r, g, b));
    sat += satOf(r, g, b);
  }
  return { y: Float32Array.from(out), sat: out.length ? sat / out.length : 0 };
};

/**
 * Basic ▸ Auto, from the luminance histogram: Exposure brings the median
 * to a mid-tone; Contrast widens or narrows the 5–95 % spread towards a
 * pleasing one; Highlights pulls back bright tones near clipping and
 * Shadows opens dark ones; Whites and Blacks set the end points just short
 * of clipping. Dull pictures get a little Vibrance and Saturation. Values
 * are rounded as the sliders are.
 */
export const autoTone = (img: Pixels): Partial<CameraRawSettings["basic"]> => {
  const { y, sat } = lumaSamples(img);
  if (y.length < 16) return {};
  const s = Float32Array.from(y).sort();
  const q = (t: number) => s[clamp(Math.round(t * (s.length - 1)), 0, s.length - 1)];
  const med = Math.max(0.01, q(0.5));
  let ev = Math.log2(srgbToLinExact(0.45) / srgbToLinExact(med)) * 0.75;
  ev = clamp(Math.round(ev * 20) / 20, -2.5, 2.5);
  const k = Math.pow(2, ev);
  const after = (v: number) => clamp01(linToSrgbExact(srgbToLinExact(v) * k));
  const p01 = after(q(0.005));
  const p05 = after(q(0.05));
  const p95 = after(q(0.95));
  const p995 = after(q(0.995));
  const spread = p95 - p05;
  const round = (v: number, lo: number, hi: number) => clamp(Math.round(v), lo, hi) || 0;
  return {
    exposure: ev || 0,
    contrast: round((0.7 - spread) * 80, -30, 40),
    highlights: p995 > 0.9 ? -round((p995 - 0.85) * 300, 0, 70) || 0 : 0,
    shadows: p05 < 0.12 ? round((0.15 - p05) * 250, 0, 60) : 0,
    whites: round((0.97 - p995) * 120, -40, 40),
    blacks: round((0.02 - p01) * 200, -40, 30),
    vibrance: round((0.35 - sat) * 60, 0, 25),
    saturation: round((0.3 - sat) * 15, 0, 6),
  };
};

/**
 * White Balance ▸ Auto: a blend of grey world (the average colour should be
 * grey) and white patch (the brightest areas should be white), in linear
 * light and ignoring clipped and near-black pixels; whiteBalanceFrom then
 * finds the Temperature and Tint that neutralise it.
 */
export const autoWhiteBalance = (img: Pixels): { temperature: number; tint: number } => {
  const n = img.width * img.height;
  const d = img.data;
  const step = Math.max(1, Math.floor(n / 200000));
  const { lin } = luts();
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let cnt = 0;
  const bright: { y: number; r: number; g: number; b: number }[] = [];
  for (let i = 0; i < n; i += step) {
    if (d[i * 4 + 3] < 128) continue;
    const r8 = d[i * 4];
    const g8 = d[i * 4 + 1];
    const b8 = d[i * 4 + 2];
    if (r8 >= 250 || g8 >= 250 || b8 >= 250) continue;
    const r = toLin(r8 / 255, lin);
    const g = toLin(g8 / 255, lin);
    const b = toLin(b8 / 255, lin);
    const y = YR * r + YG * g + YB * b;
    if (y < 0.003) continue;
    sr += r;
    sg += g;
    sb += b;
    cnt += 1;
    bright.push({ y, r, g, b });
  }
  if (cnt < 8) return { temperature: 0, tint: 0 };
  bright.sort((a, b) => b.y - a.y);
  const top = bright.slice(0, Math.max(1, Math.round(bright.length * 0.03)));
  let wr = 0;
  let wg = 0;
  let wb = 0;
  for (const t of top) {
    wr += t.r;
    wg += t.g;
    wb += t.b;
  }
  const norm = (r: number, g: number, b: number) => {
    const y = YR * r + YG * g + YB * b || 1;
    return [r / y, g / y, b / y];
  };
  const gw = norm(sr, sg, sb);
  const wp = norm(wr, wg, wb);
  const mix = [0, 1, 2].map((k) => (0.6 * gw[k] + 0.4 * wp[k]) * 0.2);
  return whiteBalanceFromImpl(linToSrgbExact(mix[0]) * 255, linToSrgbExact(mix[1]) * 255, linToSrgbExact(mix[2]) * 255);
};

/** The White Balance tool: Temperature and Tint that turn this colour (0–255) neutral grey under this engine's white balance. */
export const whiteBalanceFrom = (r: number, g: number, b: number): { temperature: number; tint: number } => whiteBalanceFromImpl(r, g, b);

/**
 * Upright. Level only rotates; Vertical levels and straightens converging
 * verticals; Full also straightens converging horizontals; Auto is Full,
 * half-way-ish (keystones 60 % corrected) for a natural look; Guided
 * solves from the 2–4 guides drawn on the picture (each one is meant to
 * be plumb if it is nearer vertical than level, else level). Returns the
 * 3 × 3 matrix mapping output 0–1 box coordinates to source ones, or null
 * when there is nothing to correct.
 */
export const computeUpright = (img: Pixels, mode: CameraRawUpright, guides: CameraRawSettings["geometry"]["guides"]): number[] | null => computeUprightImpl(img, mode, guides);

/** How much of each pixel (0–1) a mask covers, on the picture as masks see it (after Geometry). */
export const maskCoverage = (img: Pixels, mask: CameraRawMask, pad: number): Float32Array => {
  const f = frameOf(img.width, img.height, pad, 1);
  const needsSrc = mask.components.some((c) => c.kind === "color" || c.kind === "luminance");
  return maskCoverageImpl(mask, f, needsSrc ? toPlanes(img) : null);
};

/** Remove: the best place to take a spot's pixels from (dx, dy in box fractions). */
export const findHealSource = (img: Pixels, spot: CameraRawHealSpot, pad: number): { dx: number; dy: number } => findHealSourceImpl(img, spot, pad);

/** Lens Blur's depth estimated from the picture (0 = near, 255 = far), as a stored raster. */
export const estimateDepth = (img: Pixels, subject: { width: number; height: number; data: Uint8Array } | null): CameraRawRaster => estimateDepthImpl(img, subject);

/** Depth (0–100) at a point of the box, for picking the focus; 0 when there is no depth map yet. */
export const depthAt = (depth: CameraRawRaster | null, at: GalleryPoint): number => {
  if (!depth || depth.width <= 0 || depth.height <= 0) return 0;
  const bytes = decodeRaster(depth.data, depth.width * depth.height);
  const p = new Float32Array(bytes.length);
  for (let i = 0; i < p.length; i += 1) p[i] = bytes[i];
  const v = sampleClamped(p, depth.width, depth.height, clamp01(at.x) * depth.width - 0.5, clamp01(at.y) * depth.height - 0.5);
  return Math.round((v / 255) * 1000) / 10;
};

/** Red, green, blue and luminance histograms of drawn pixels, and how many are clipped. */
export const histogram = (img: Pixels): CameraRawHistogram => {
  const r = new Uint32Array(256);
  const g = new Uint32Array(256);
  const b = new Uint32Array(256);
  const l = new Uint32Array(256);
  const d = img.data;
  let count = 0;
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    const R = d[i];
    const G = d[i + 1];
    const B = d[i + 2];
    r[R] += 1;
    g[G] += 1;
    b[B] += 1;
    l[Math.round(luma(R, G, B))] += 1;
    if (R === 0 || G === 0 || B === 0) lo += 1;
    if (R === 255 || G === 255 || B === 255) hi += 1;
    count += 1;
  }
  return { r, g, b, l, shadowClip: count ? lo / count : 0, highlightClip: count ? hi / count : 0, count };
};

/**
 * Where a point on the corrected picture (0–1 of the box) comes from on the
 * uncorrected one — for Guided Upright, whose guides are drawn on what the
 * workspace shows but describe lines of the picture as it was taken.
 * `W` × `H` is the box's size in pixels (only its shape matters).
 */
export const sourcePoint = (s: CameraRawSettings, W: number, H: number, at: GalleryPoint): GalleryPoint => {
  const f = frameOf(Math.max(1, W), Math.max(1, H), 0, 1);
  const [su, sv] = mapPoint(geoMapFor(s, f), ((at.x - 0.5) * f.w) / f.L, ((at.y - 0.5) * f.h) / f.L);
  return { x: (su * f.L) / f.w + 0.5, y: (sv * f.L) / f.h + 0.5 };
};

/** Defringe's hue sliders (0–100) as hue arcs in degrees, as the engine reads them. */
export const DEFRINGE_ARCS = { purple: [230, 340] as [number, number], green: [50, 170] as [number, number] };

/**
 * The other way round from sourcePoint: where a point of the uncorrected
 * picture shows on the corrected one. The mapping has no closed-form
 * inverse once Distortion is in it, so this solves for it with a few
 * Newton steps (it converges in three or four for any sensible setting).
 */
export const outputPoint = (s: CameraRawSettings, W: number, H: number, at: GalleryPoint): GalleryPoint => {
  const f = frameOf(Math.max(1, W), Math.max(1, H), 0, 1);
  const m = geoMapFor(s, f);
  const tu = ((at.x - 0.5) * f.w) / f.L;
  const tv = ((at.y - 0.5) * f.h) / f.L;
  let u = tu;
  let v = tv;
  const e = 1e-5;
  for (let k = 0; k < 20; k += 1) {
    const [x, y] = mapPoint(m, u, v);
    const rx = x - tu;
    const ry = y - tv;
    if (rx * rx + ry * ry < 1e-14) break;
    const [xu, yu] = mapPoint(m, u + e, v);
    const [xv, yv] = mapPoint(m, u, v + e);
    const a = (xu - x) / e;
    const b = (xv - x) / e;
    const c = (yu - y) / e;
    const d = (yv - y) / e;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-12) break;
    u -= (d * rx - b * ry) / det;
    v -= (a * ry - c * rx) / det;
  }
  return { x: (u * f.L) / f.w + 0.5, y: (v * f.L) / f.h + 0.5 };
};
