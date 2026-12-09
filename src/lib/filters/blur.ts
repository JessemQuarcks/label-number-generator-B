/**
 * Photoshop's Filter ▸ Blur filters, on plain RGBA pixels.
 *
 * Pure functions of their input — no DOM, no canvas — so they run in a Web
 * Worker and are unit tested directly. Lengths are in pixels of the buffer.
 *
 * Transparency: the averaging blurs work on premultiplied colour, so a
 * see-through pixel (stored as black) never darkens what is drawn, and the
 * shape's edge softens with its colour — as a blurred layer does in
 * Photoshop. Beyond the buffer the edge pixels repeat, as at the edge of a
 * Photoshop canvas; callers that want the blur to spread outwards pad the
 * buffer with transparency first (see padPixels).
 *
 * Speed: none of the big-radius filters cost more for a bigger radius.
 * Box keeps running sums; Gaussian, Shape and Lens work on a reduced copy
 * once the radius is large (nothing finer survives such a blur anyway);
 * Motion slides a sum along sheared rows; Shape and Lens add up kernel
 * rows from prefix sums; Surface and Smart weigh a sliding histogram.
 */
import type {
  LensBlurDepthSource,
  NoiseDistribution,
  RadialBlurMethod,
  RadialBlurQuality,
  ShapeBlurShape,
  SmartBlurMode,
  SmartBlurQuality,
} from "../../types";
import type { Pixels } from "./noise";
import { addNoise } from "./noise";
import { progressSpan, reportProgress } from "../jobs/progress";

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/* -------------------------------------------------------------------------
 * Geometry helpers
 * ---------------------------------------------------------------------- */

/** The image with `pad` transparent pixels added on every side. */
export const padPixels = (img: Pixels, pad: number): Pixels => {
  const p = Math.max(0, Math.round(pad));
  if (!p) return img;
  const W = img.width + 2 * p;
  const H = img.height + 2 * p;
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < img.height; y += 1) {
    data.set(img.data.subarray(y * img.width * 4, (y + 1) * img.width * 4), ((y + p) * W + p) * 4);
  }
  return { width: W, height: H, data };
};

/** A one-channel plane grown by `pad` on every side, its edge values repeated outwards. */
export const padGray = (plane: Uint8ClampedArray, width: number, height: number, pad: number): Uint8ClampedArray => {
  const p = Math.max(0, Math.round(pad));
  if (!p) return plane;
  const W = width + 2 * p;
  const H = height + 2 * p;
  const out = new Uint8ClampedArray(W * H);
  for (let y = 0; y < H; y += 1) {
    const sy = clamp(y - p, 0, height - 1);
    for (let x = 0; x < W; x += 1) out[y * W + x] = plane[sy * width + clamp(x - p, 0, width - 1)];
  }
  return out;
};

/** True when anything is drawn within `reach` px of the image's edge — a blur would spill past it. */
export const touchesEdge = (img: Pixels, reach: number): boolean => {
  const { width: W, height: H, data: d } = img;
  const r = Math.max(1, Math.ceil(reach));
  for (let y = 0; y < H; y += 1) {
    const inner = y >= r && y < H - r;
    for (let x = 0; x < W; x += 1) {
      if (inner && x === r && W - r > r) x = W - r;
      if (x < W && d[(y * W + x) * 4 + 3] !== 0) return true;
    }
  }
  return false;
};

/**
 * The whole image shrunk (by a whole factor, averaging) to fit in `max` px
 * — what the blur dialogs preview on. `scale` is new pixels per old pixel.
 */
export const fitPixels = (img: Pixels, max: number): { img: Pixels; scale: number } => {
  const f = Math.ceil(Math.max(img.width, img.height) / Math.max(1, max));
  if (f <= 1) return { img, scale: 1 };
  const { width: W, height: H, data: d } = img;
  const w = Math.ceil(W / f);
  const h = Math.ceil(H / f);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let yy = y * f; yy < Math.min(H, (y + 1) * f); yy += 1) {
        for (let xx = x * f; xx < Math.min(W, (x + 1) * f); xx += 1) {
          const i = (yy * W + xx) * 4;
          const al = d[i + 3];
          r += d[i] * al;
          g += d[i + 1] * al;
          b += d[i + 2] * al;
          a += al;
          n += 1;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        data[o] = r / a;
        data[o + 1] = g / a;
        data[o + 2] = b / a;
        data[o + 3] = a / n;
      }
    }
  }
  return { img: { width: w, height: h, data }, scale: 1 / f };
};

/* -------------------------------------------------------------------------
 * Running a blur over every channel, premultiplied
 * ---------------------------------------------------------------------- */

/** Blurs one plane. Returns the plane it was given (changed) or a new one — never a shared buffer. */
export type PlaneOp = (plane: Float32Array, W: number, H: number) => Float32Array;

/**
 * Apply `op` to alpha and to each colour channel multiplied by alpha, then
 * divide the colour back out. `gain`, if given, multiplies the colour of
 * each pixel first (Lens Blur's specular highlights).
 */
const linear = (img: Pixels, op: PlaneOp, gain?: Float32Array | null): Pixels => {
  const { width: W, height: H, data: d } = img;
  const n = W * H;
  const out = new Uint8ClampedArray(d.length);
  let opaque = true;
  for (let i = 3; i < d.length; i += 4) {
    if (d[i] !== 255) {
      opaque = false;
      break;
    }
  }
  let alpha: Float32Array | null = null;
  if (!opaque) {
    const a = new Float32Array(n);
    for (let i = 0; i < n; i += 1) a[i] = d[i * 4 + 3];
    alpha = progressSpan(0, 0.25, () => op(a, W, H));
  }
  // Each plane is a share of the filter's progress.
  const first = alpha ? 0.25 : 0;
  for (let c = 0; c < 3; c += 1) {
    const plane = new Float32Array(n);
    if (opaque) for (let i = 0; i < n; i += 1) plane[i] = d[i * 4 + c];
    else for (let i = 0; i < n; i += 1) plane[i] = (d[i * 4 + c] * d[i * 4 + 3]) / 255;
    if (gain) for (let i = 0; i < n; i += 1) plane[i] *= gain[i];
    const res = progressSpan(first + ((1 - first) * c) / 3, first + ((1 - first) * (c + 1)) / 3, () => op(plane, W, H));
    if (!alpha) {
      for (let i = 0; i < n; i += 1) out[i * 4 + c] = res[i];
    } else {
      for (let i = 0; i < n; i += 1) {
        const a = alpha[i];
        out[i * 4 + c] = a >= 0.5 ? (res[i] * 255) / a : 0;
      }
    }
  }
  if (!alpha) for (let i = 0; i < n; i += 1) out[i * 4 + 3] = 255;
  else for (let i = 0; i < n; i += 1) out[i * 4 + 3] = alpha[i];
  return { width: W, height: H, data: out };
};

/* -------------------------------------------------------------------------
 * Box blur (running sums)
 * ---------------------------------------------------------------------- */

/**
 * One horizontal pass of a box of half-width `m`, plus weight `frac` on the
 * next sample out each side — an "extended" box, so its width can be any
 * real number. Edges repeat.
 */
const boxH = (src: Float32Array, dst: Float32Array, W: number, H: number, m: number, frac: number) => {
  const norm = 1 / (2 * m + 1 + 2 * frac);
  const last = W - 1;
  for (let y = 0; y < H; y += 1) {
    const row = y * W;
    let sum = 0;
    for (let i = -m; i <= m; i += 1) sum += src[row + (i < 0 ? 0 : i > last ? last : i)];
    for (let x = 0; x < W; x += 1) {
      let v = sum;
      if (frac > 0) {
        const l = x - m - 1;
        const r = x + m + 1;
        v += frac * (src[row + (l < 0 ? 0 : l)] + src[row + (r > last ? last : r)]);
      }
      dst[row + x] = v * norm;
      const add = x + m + 1;
      const sub = x - m;
      sum += src[row + (add > last ? last : add)] - src[row + (sub < 0 ? 0 : sub)];
    }
  }
};

/** The same, vertically — a row of running sums at a time, so memory is read in order. */
const boxV = (src: Float32Array, dst: Float32Array, W: number, H: number, m: number, frac: number) => {
  const norm = 1 / (2 * m + 1 + 2 * frac);
  const last = H - 1;
  const sums = new Float64Array(W);
  for (let i = -m; i <= m; i += 1) {
    const row = (i < 0 ? 0 : i > last ? last : i) * W;
    for (let x = 0; x < W; x += 1) sums[x] += src[row + x];
  }
  for (let y = 0; y < H; y += 1) {
    const out = y * W;
    if (frac > 0) {
      const l = (y - m - 1 < 0 ? 0 : y - m - 1) * W;
      const r = (y + m + 1 > last ? last : y + m + 1) * W;
      for (let x = 0; x < W; x += 1) dst[out + x] = (sums[x] + frac * (src[l + x] + src[r + x])) * norm;
    } else {
      for (let x = 0; x < W; x += 1) dst[out + x] = sums[x] * norm;
    }
    const add = (y + m + 1 > last ? last : y + m + 1) * W;
    const sub = (y - m < 0 ? 0 : y - m) * W;
    for (let x = 0; x < W; x += 1) sums[x] += src[add + x] - src[sub + x];
  }
};

/** Filter ▸ Blur ▸ Box Blur: the plain average of the (2r+1) × (2r+1) square around each pixel. */
export const boxBlur = (img: Pixels, radius: number): Pixels => {
  const r = Math.max(0, Math.round(radius));
  if (!r) return { ...img, data: new Uint8ClampedArray(img.data) };
  return linear(img, (p, W, H) => {
    const tmp = new Float32Array(p.length);
    boxH(p, tmp, W, H, r, 0);
    boxV(tmp, p, W, H, r, 0);
    return p;
  });
};

/* -------------------------------------------------------------------------
 * Gaussian blur
 * ---------------------------------------------------------------------- */

/** Small odd kernels, applied across then down, edges repeated. */
const convSeparable = (p: Float32Array, W: number, H: number, k: Float32Array | number[]): Float32Array => {
  const r = (k.length - 1) >> 1;
  const tmp = new Float32Array(p.length);
  const n = k.length;
  for (let y = 0; y < H; y += 1) {
    const row = y * W;
    for (let x = 0; x < W; x += 1) {
      let s = 0;
      if (x >= r && x < W - r) {
        // Clear of both edges: straight through.
        const from = row + x - r;
        for (let i = 0; i < n; i += 1) s += p[from + i] * k[i];
      } else {
        for (let i = -r; i <= r; i += 1) {
          const xx = x + i;
          s += p[row + (xx < 0 ? 0 : xx >= W ? W - 1 : xx)] * k[i + r];
        }
      }
      tmp[row + x] = s;
    }
  }
  // Down: one output row at a time, so the rows it reads stay in the cache.
  const acc = new Float32Array(W);
  for (let y = 0; y < H; y += 1) {
    acc.fill(0);
    for (let i = -r; i <= r; i += 1) {
      const w = k[i + r];
      const yy = y + i;
      const from = (yy < 0 ? 0 : yy >= H ? H - 1 : yy) * W;
      for (let x = 0; x < W; x += 1) acc[x] += tmp[from + x] * w;
    }
    p.set(acc, y * W);
  }
  return p;
};

const gaussianKernel = (sigma: number): Float32Array => {
  const r = Math.max(1, Math.ceil(sigma * 3.5));
  const k = new Float32Array(2 * r + 1);
  let sum = 0;
  for (let i = -r; i <= r; i += 1) {
    k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma));
    sum += k[i + r];
  }
  for (let i = 0; i < k.length; i += 1) k[i] /= sum;
  return k;
};

/**
 * Where each of N full-size samples falls on a grid of n reduced ones: the
 * three reduced samples around it and a weight for each (a quadratic
 * B-spline). These weights keep both the position and the spread of
 * whatever passes through them exactly the same wherever it falls on the
 * coarse grid — so a reduced blur is as even as a full-size one.
 */
const reducedAxis = (N: number, n: number, f: number) => {
  const at = new Int32Array(N * 3);
  const w = new Float32Array(N * 3);
  for (let i = 0; i < N; i += 1) {
    const u = (i + 0.5) / f - 0.5;
    const c = Math.round(u);
    const d = u - c;
    for (let k = 0; k < 3; k += 1) at[i * 3 + k] = clamp(c - 1 + k, 0, n - 1);
    w[i * 3] = ((0.5 - d) * (0.5 - d)) / 2;
    w[i * 3 + 1] = 0.75 - d * d;
    w[i * 3 + 2] = ((0.5 + d) * (0.5 + d)) / 2;
  }
  return { at, w };
};

/** A plane at 1/f of its size: every sample shared among the reduced samples around it. */
const shrinkPlane = (p: Float32Array, W: number, H: number, f: number) => {
  const w = Math.max(1, Math.ceil(W / f));
  const h = Math.max(1, Math.ceil(H / f));
  const ax = reducedAxis(W, w, f);
  const ay = reducedAxis(H, h, f);
  const totalX = new Float64Array(w);
  const totalY = new Float64Array(h);
  for (let i = 0; i < W * 3; i += 1) totalX[ax.at[i]] += ax.w[i];
  for (let i = 0; i < H * 3; i += 1) totalY[ay.at[i]] += ay.w[i];
  const rows = new Float64Array(w * H);
  for (let y = 0; y < H; y += 1) {
    const from = y * W;
    const to = y * w;
    for (let x = 0; x < W; x += 1) {
      const v = p[from + x];
      const k = x * 3;
      rows[to + ax.at[k]] += v * ax.w[k];
      rows[to + ax.at[k + 1]] += v * ax.w[k + 1];
      rows[to + ax.at[k + 2]] += v * ax.w[k + 2];
    }
  }
  const sums = new Float64Array(w * h);
  for (let y = 0; y < H; y += 1) {
    const from = y * w;
    for (let k = 0; k < 3; k += 1) {
      const to = ay.at[y * 3 + k] * w;
      const wt = ay.w[y * 3 + k];
      for (let x = 0; x < w; x += 1) sums[to + x] += rows[from + x] * wt;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) out[y * w + x] = sums[y * w + x] / (totalX[x] * totalY[y]);
  return { plane: out, w, h };
};

/** A plane reduced by `f` (see shrinkPlane) back at W × H, through the same weights. */
const growPlane = (p: Float32Array, w: number, h: number, W: number, H: number, f: number): Float32Array => {
  const ax = reducedAxis(W, w, f);
  const ay = reducedAxis(H, h, f);
  const out = new Float32Array(W * H);
  const row = new Float32Array(w);
  for (let y = 0; y < H; y += 1) {
    const k = y * 3;
    const r0 = ay.at[k] * w;
    const r1 = ay.at[k + 1] * w;
    const r2 = ay.at[k + 2] * w;
    const w0 = ay.w[k];
    const w1 = ay.w[k + 1];
    const w2 = ay.w[k + 2];
    for (let x = 0; x < w; x += 1) row[x] = p[r0 + x] * w0 + p[r1 + x] * w1 + p[r2 + x] * w2;
    const to = y * W;
    for (let x = 0; x < W; x += 1) {
      const j = x * 3;
      out[to + x] = row[ax.at[j]] * ax.w[j] + row[ax.at[j + 1]] * ax.w[j + 1] + row[ax.at[j + 2]] * ax.w[j + 2];
    }
  }
  return out;
};

/**
 * Up to this radius the true bell-curve kernel runs at full size. Beyond
 * it the plane is reduced until the radius is between half this and this,
 * blurred there with the true kernel, and enlarged again: a blur that wide
 * has no detail the reduced plane can't hold, the result stays within
 * about 1 % of the exact one, and big radii get faster, not slower.
 */
const GAUSSIAN_FULL = 6;

/** A Gaussian blur of one plane (changed in place or returned new). `sigma` is the standard deviation, px. */
export const gaussianPlane = (p: Float32Array, W: number, H: number, sigma: number): Float32Array => {
  if (sigma < 0.05) return p;
  const f = Math.floor(sigma / (GAUSSIAN_FULL / 2));
  if (sigma < GAUSSIAN_FULL || f < 2 || Math.min(W, H) < f * 4) return convSeparable(p, W, H, gaussianKernel(sigma));
  const small = shrinkPlane(p, W, H, f);
  // Reducing and enlarging each spread things by exactly a quarter of a reduced pixel (variance): the kernel does the rest.
  const rest = Math.sqrt((sigma * sigma) / (f * f) - 0.5);
  return growPlane(convSeparable(small.plane, small.w, small.h, gaussianKernel(rest)), small.w, small.h, W, H, f);
};

/** Filter ▸ Blur ▸ Gaussian Blur. `radius` is the bell curve's standard deviation, as in Photoshop. */
export const gaussianBlur = (img: Pixels, radius: number): Pixels => linear(img, (p, W, H) => gaussianPlane(p, W, H, radius));

/** Filter ▸ Blur ▸ Blur: a light 3 × 3 softening of hard edges. */
export const blurLight = (img: Pixels): Pixels => linear(img, (p, W, H) => convSeparable(p, W, H, [0.25, 0.5, 0.25]));

/** Filter ▸ Blur ▸ Blur More: the same over 5 × 5, about three times as strong. */
export const blurMore = (img: Pixels): Pixels =>
  linear(img, (p, W, H) => convSeparable(p, W, H, [1 / 9, 2 / 9, 3 / 9, 2 / 9, 1 / 9]));

/* -------------------------------------------------------------------------
 * Average
 * ---------------------------------------------------------------------- */

/**
 * Filter ▸ Blur ▸ Average: everything drawn takes the average colour of
 * the layer — or of the selected part, when `mask` (the selection) is
 * given. The layer keeps its shape.
 */
export const averageBlur = (img: Pixels, mask?: Uint8ClampedArray | null): Pixels => {
  const d = img.data;
  const n = img.width * img.height;
  const useMask = mask && mask.length === n ? mask : null;
  let r = 0;
  let g = 0;
  let b = 0;
  let w = 0;
  for (let i = 0; i < n; i += 1) {
    const a = d[i * 4 + 3] * (useMask ? useMask[i] : 255);
    if (!a) continue;
    r += d[i * 4] * a;
    g += d[i * 4 + 1] * a;
    b += d[i * 4 + 2] * a;
    w += a;
  }
  const out = new Uint8ClampedArray(d);
  if (w <= 0) return { ...img, data: out };
  const [ar, ag, ab] = [Math.round(r / w), Math.round(g / w), Math.round(b / w)];
  for (let i = 0; i < n; i += 1) {
    if (d[i * 4 + 3] === 0) continue;
    out[i * 4] = ar;
    out[i * 4 + 1] = ag;
    out[i * 4 + 2] = ab;
  }
  return { ...img, data: out };
};

/* -------------------------------------------------------------------------
 * Motion blur
 * ---------------------------------------------------------------------- */

const transpose = (p: Float32Array, W: number, H: number): Float32Array => {
  const out = new Float32Array(p.length);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) out[x * H + y] = p[y * W + x];
  return out;
};

/** Below this many samples the line is summed directly; above, along sheared rows. */
const MOTION_DIRECT = 16;

/** A line blur whose direction (ux, uy) is closer to horizontal than vertical. */
const motionAcross = (p: Float32Array, W: number, H: number, ux: number, uy: number, length: number): Float32Array => {
  const slope = uy / ux;
  // Stepping one pixel across at a time, the line covers this many steps.
  const steps = length * Math.abs(ux);
  if (steps <= 1) return p;
  const half = (steps - 1) / 2;
  const m = Math.floor(half);
  const frac = half - m;
  const out = new Float32Array(p.length);
  if (Math.abs(slope) < 1e-4) {
    boxH(p, out, W, H, m, frac);
    return out;
  }
  if (steps <= MOTION_DIRECT) {
    const norm = 1 / (2 * half + 1);
    const k0 = frac > 0 ? -m - 1 : -m;
    const count = -2 * k0 + 1;
    // Each step along the line: how many rows down (whole and part), and its weight.
    const down = new Int32Array(count);
    const part = new Float32Array(count);
    const weight = new Float32Array(count);
    for (let j = 0; j < count; j += 1) {
      const k = k0 + j;
      down[j] = Math.floor(slope * k);
      part[j] = slope * k - down[j];
      weight[j] = (k < -m || k > m ? frac : 1) * norm;
    }
    const maxY = H - 1;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        let s = 0;
        for (let j = 0; j < count; j += 1) {
          const xk = x + k0 + j;
          const xx = xk < 0 ? 0 : xk >= W ? W - 1 : xk;
          const ya = y + down[j];
          const y0 = ya < 0 ? 0 : ya > maxY ? maxY : ya;
          const y1 = ya + 1 < 0 ? 0 : ya + 1 > maxY ? maxY : ya + 1;
          const f = part[j];
          s += (p[y0 * W + xx] * (1 - f) + p[y1 * W + xx] * f) * weight[j];
        }
        out[y * W + x] = s;
      }
    }
    return out;
  }
  // Shear the columns so every line of the blur becomes a row, box-blur the
  // rows with a running sum, and shear back.
  const cx = (W - 1) / 2;
  const pad = Math.ceil(Math.abs(slope) * cx) + 1;
  const Hs = H + 2 * pad;
  const whole = new Int32Array(W);
  const part = new Float32Array(W);
  for (let x = 0; x < W; x += 1) {
    const off = slope * (x - cx);
    whole[x] = Math.floor(off);
    part[x] = off - whole[x];
  }
  const sheared = new Float32Array(W * Hs);
  for (let j = 0; j < Hs; j += 1) {
    for (let x = 0; x < W; x += 1) {
      const y0 = j - pad + whole[x];
      const a = y0 < 0 ? 0 : y0 > H - 1 ? H - 1 : y0;
      const b = y0 + 1 < 0 ? 0 : y0 + 1 > H - 1 ? H - 1 : y0 + 1;
      sheared[j * W + x] = p[a * W + x] * (1 - part[x]) + p[b * W + x] * part[x];
    }
  }
  const blurred = new Float32Array(W * Hs);
  boxH(sheared, blurred, W, Hs, m, frac);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      // Row y + pad − off, between two sheared rows.
      const f = part[x];
      const j1 = y + pad - whole[x];
      const j0 = f > 0 ? j1 - 1 : j1;
      out[y * W + x] = f > 0 ? blurred[j0 * W + x] * f + blurred[j1 * W + x] * (1 - f) : blurred[j1 * W + x];
    }
  }
  return out;
};

/** A straight-line blur of one plane: `length` px along `angle` degrees (anticlockwise from horizontal). */
export const motionPlane = (p: Float32Array, W: number, H: number, angle: number, length: number): Float32Array => {
  const t = (angle * Math.PI) / 180;
  const ux = Math.cos(t);
  const uy = -Math.sin(t); // y runs down the screen
  if (Math.abs(uy) > Math.abs(ux)) return transpose(motionAcross(transpose(p, W, H), H, W, uy, ux, length), H, W);
  return motionAcross(p, W, H, ux, uy, length);
};

/**
 * Filter ▸ Blur ▸ Motion Blur: blurs along a straight line of `distance`
 * px at `angle`, like a photograph taken with a fixed exposure of something
 * moving.
 */
export const motionBlur = (img: Pixels, angle: number, distance: number): Pixels =>
  distance <= 1 ? { ...img, data: new Uint8ClampedArray(img.data) } : linear(img, (p, W, H) => motionPlane(p, W, H, angle, distance));

/* -------------------------------------------------------------------------
 * Radial blur
 * ---------------------------------------------------------------------- */

export interface RadialBlurOptions {
  /** 1–100: degrees of rotation (Spin), or how far along the radius, in percent (Zoom). */
  amount: number;
  method: RadialBlurMethod;
  quality: RadialBlurQuality;
  /** The blur centre, in buffer pixels. */
  cx: number;
  cy: number;
}

/** The most samples a polar copy of a plane may have. */
const POLAR_MAX = 16e6;

/**
 * Radial blur of one plane by way of polar coordinates: the plane is
 * redrawn with the angle across and the radius down, where Spin is a
 * running-sum blur along the rows' direction and Zoom an average over a
 * stretch of each row — both the same cost whatever the amount — and drawn
 * back. Where the blur is shorter than a pixel (around the centre) the
 * original shows, untouched.
 */
const polarBlurPlane = (p: Float32Array, W: number, H: number, o: RadialBlurOptions, coarse: boolean): Float32Array => {
  const { cx, cy } = o;
  const spin = o.method === "spin";
  const theta = (clamp(o.amount, 0, 100) * Math.PI) / 180;
  const zoom = clamp(o.amount, 0, 100) / 100;
  const maxX = W - 1;
  const maxY = H - 1;
  const far = Math.max(Math.hypot(cx, cy), Math.hypot(maxX - cx, cy), Math.hypot(cx, maxY - cy), Math.hypot(maxX - cx, maxY - cy), 1);
  const q = coarse ? 2 : 1;
  let nr = Math.max(2, Math.ceil(far / q) + 1);
  let nt = Math.max(16, Math.ceil((2 * Math.PI * far) / q));
  if (nr * nt > POLAR_MAX) {
    const k = Math.sqrt(POLAR_MAX / (nr * nt));
    nr = Math.max(2, Math.floor(nr * k));
    nt = Math.max(16, Math.floor(nt * k));
  }
  const dr = far / (nr - 1);

  // To polar: row t is one angle, column i one radius.
  let polar = new Float32Array(nt * nr);
  for (let t = 0; t < nt; t += 1) {
    const a = (2 * Math.PI * t) / nt;
    const c = Math.cos(a);
    const sn = Math.sin(a);
    const row = t * nr;
    for (let i = 0; i < nr; i += 1) {
      const r = i * dr;
      const sx = clamp(cx + r * c, 0, maxX);
      const sy = clamp(cy + r * sn, 0, maxY);
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;
      const i00 = y0 * W + x0;
      const i10 = x0 < maxX ? i00 + 1 : i00;
      const i01 = y0 < maxY ? i00 + W : i00;
      const i11 = i01 + (i10 - i00);
      polar[row + i] = (p[i00] * (1 - fx) + p[i10] * fx) * (1 - fy) + (p[i01] * (1 - fx) + p[i11] * fx) * fy;
    }
  }

  const blurred = new Float32Array(nt * nr);
  if (spin) {
    // A box along the angle, wrapping round the circle.
    const width = (theta / (2 * Math.PI)) * nt;
    if (width <= 1) blurred.set(polar);
    else {
      const half = (width - 1) / 2;
      const m = Math.floor(half);
      const frac = half - m;
      const norm = 1 / (2 * half + 1);
      const wrap = (t: number) => (((t % nt) + nt) % nt) * nr;
      const sums = new Float64Array(nr);
      for (let k = -m; k <= m; k += 1) {
        const row = wrap(k);
        for (let i = 0; i < nr; i += 1) sums[i] += polar[row + i];
      }
      for (let t = 0; t < nt; t += 1) {
        const out = t * nr;
        const l = wrap(t - m - 1);
        const r = wrap(t + m + 1);
        for (let i = 0; i < nr; i += 1) blurred[out + i] = (sums[i] + frac * (polar[l + i] + polar[r + i])) * norm;
        const sub = wrap(t - m);
        for (let i = 0; i < nr; i += 1) sums[i] += polar[r + i] - polar[sub + i];
      }
    }
  } else {
    // The average of each row from radius × (1 − zoom/2) to radius × (1 + zoom/2), from its running total.
    const total = new Float64Array(nr + 1);
    // The row's integral from 0 to x (columns are one wide, centred on whole numbers; the last carries on outwards).
    const upTo = (row: number, x: number) => {
      const at = x + 0.5;
      if (at <= 0) return 0;
      if (at >= nr) return total[nr] + (at - nr) * polar[row + nr - 1];
      const i = Math.floor(at);
      return total[i] + (at - i) * polar[row + i];
    };
    for (let t = 0; t < nt; t += 1) {
      const row = t * nr;
      for (let i = 0; i < nr; i += 1) total[i + 1] = total[i] + polar[row + i];
      for (let i = 0; i < nr; i += 1) {
        const span = i * zoom;
        blurred[row + i] = span < 1 ? polar[row + i] : (upTo(row, i + span / 2) - upTo(row, i - span / 2)) / span;
      }
    }
  }
  polar = blurred;

  // And back.
  const out = new Float32Array(W * H);
  const perTurn = nt / (2 * Math.PI);
  for (let y = 0; y < H; y += 1) {
    const dy = y - cy;
    for (let x = 0; x < W; x += 1) {
      const dx = x - cx;
      const rho = Math.sqrt(dx * dx + dy * dy);
      const at = y * W + x;
      const length = rho * (spin ? theta : zoom);
      if (length < 0.5) {
        out[at] = p[at];
        continue;
      }
      let t = Math.atan2(dy, dx) * perTurn;
      if (t < 0) t += nt;
      const t0 = Math.floor(t);
      const ft = t - t0;
      const ra = (t0 % nt) * nr;
      const rb = ((t0 + 1) % nt) * nr;
      const ri = Math.min(rho / dr, nr - 1);
      const i0 = Math.min(Math.floor(ri), nr - 2);
      const fi = ri - i0;
      const v = (polar[ra + i0] * (1 - fi) + polar[ra + i0 + 1] * fi) * (1 - ft) + (polar[rb + i0] * (1 - fi) + polar[rb + i0 + 1] * fi) * ft;
      // Ease in from the sharp centre.
      const mix = length >= 2 ? 1 : (length - 0.5) / 1.5;
      out[at] = p[at] + (v - p[at]) * mix;
    }
  }
  return out;
};

/** Best quality: the spacing of samples along each pixel's arc or ray (px), and the most taken. */
const RADIAL_BEST = { step: 1, cap: 256 };

/**
 * Filter ▸ Blur ▸ Radial Blur. Spin blurs along circles around the centre,
 * as a rotating camera would; Zoom blurs along lines out from it, as
 * zooming during the exposure would.
 *
 * Quality, as in Photoshop, trades time for smoothness: Good works in
 * polar coordinates (fast at any amount); Draft does so at half
 * resolution, quicker and a little softer; Best samples every pixel's own
 * arc or ray directly — the most exact, and the slowest.
 */
export const radialBlur = (img: Pixels, o: RadialBlurOptions): Pixels => {
  const { width: W, height: H, data: d } = img;
  const n = W * H;
  const amount = clamp(o.amount, 0, 100);
  const out = new Uint8ClampedArray(d);
  if (amount <= 0) return { ...img, data: out };
  if (o.quality !== "best") return linear(img, (p, w, h) => polarBlurPlane(p, w, h, o, o.quality === "draft"));
  const src = new Float32Array(n * 4);
  for (let i = 0; i < n * 4; i += 4) {
    const a = d[i + 3];
    const k = a / 255;
    src[i] = d[i] * k;
    src[i + 1] = d[i + 1] * k;
    src[i + 2] = d[i + 2] * k;
    src[i + 3] = a;
  }
  const q = RADIAL_BEST;
  const spin = o.method === "spin";
  const theta = (amount * Math.PI) / 180;
  const zoom = amount / 100;
  const maxX = W - 1;
  const maxY = H - 1;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const dx = x - o.cx;
      const dy = y - o.cy;
      const rho = Math.sqrt(dx * dx + dy * dy);
      const count = clamp(Math.ceil((rho * (spin ? theta : zoom)) / q.step), 1, q.cap);
      if (count === 1) continue;
      let px: number;
      let py: number;
      let cs = 1;
      let sn = 0;
      let ax = 0;
      let ay = 0;
      if (spin) {
        const a0 = -theta / 2 + theta / (2 * count);
        const c0 = Math.cos(a0);
        const s0 = Math.sin(a0);
        px = dx * c0 - dy * s0;
        py = dx * s0 + dy * c0;
        cs = Math.cos(theta / count);
        sn = Math.sin(theta / count);
      } else {
        const s0 = 1 - zoom / 2 + zoom / (2 * count);
        px = dx * s0;
        py = dy * s0;
        ax = (dx * zoom) / count;
        ay = (dy * zoom) / count;
      }
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < count; k += 1) {
        const sx = clamp(o.cx + px, 0, maxX);
        const sy = clamp(o.cy + py, 0, maxY);
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const fx = sx - x0;
        const fy = sy - y0;
        const i00 = (y0 * W + x0) * 4;
        const i10 = x0 < maxX ? i00 + 4 : i00;
        const i01 = y0 < maxY ? i00 + W * 4 : i00;
        const i11 = i01 + (i10 - i00);
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        r += src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
        g += src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
        b += src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
        a += src[i00 + 3] * w00 + src[i10 + 3] * w10 + src[i01 + 3] * w01 + src[i11 + 3] * w11;
        if (spin) {
          const nx = px * cs - py * sn;
          py = px * sn + py * cs;
          px = nx;
        } else {
          px += ax;
          py += ay;
        }
      }
      const o4 = (y * W + x) * 4;
      a /= count;
      if (a < 0.5) {
        out[o4] = 0;
        out[o4 + 1] = 0;
        out[o4 + 2] = 0;
        out[o4 + 3] = 0;
      } else {
        const k = 255 / (a * count);
        out[o4] = r * k;
        out[o4 + 1] = g * k;
        out[o4 + 2] = b * k;
        out[o4 + 3] = a;
      }
    }
  }
  return { width: W, height: H, data: out };
};

/* -------------------------------------------------------------------------
 * Kernels of any shape (Shape Blur, Lens Blur)
 * ---------------------------------------------------------------------- */

/** Is the point (u, v), each in −1…1 with v pointing down, inside the shape? */
export type Inside = (u: number, v: number) => boolean;

interface KernelRow {
  dy: number;
  /** Fully covered spans, as [from, to] pairs of dx — summed from prefix sums. */
  runs: number[];
  /** Partly covered pixels at the shape's edge, as [dx, weight] pairs. */
  taps: number[];
}

export interface Kernel {
  /** Reach in whole pixels: the kernel spans −r…r. */
  r: number;
  rows: KernelRow[];
  /** Total weight. */
  sum: number;
}

/** Supersampled coverage of the shape on a (2r+1)² pixel grid, row-major, 0–1. */
export const kernelCoverage = (radius: number, inside: Inside, samples = 4): { r: number; cov: Float32Array } => {
  const r = Math.max(1, Math.ceil(radius - 1e-6));
  const size = 2 * r + 1;
  const cov = new Float32Array(size * size);
  // A radius-r kernel covers 2r+1 pixels across, like a box of radius r.
  const scale = 1 / (Math.max(radius, 0.5) + 0.5);
  for (let j = 0; j < size; j += 1) {
    for (let i = 0; i < size; i += 1) {
      let hit = 0;
      for (let sj = 0; sj < samples; sj += 1) {
        const v = (j - r - 0.5 + (sj + 0.5) / samples) * scale;
        for (let si = 0; si < samples; si += 1) {
          const u = (i - r - 0.5 + (si + 0.5) / samples) * scale;
          if (Math.abs(u) <= 1 && Math.abs(v) <= 1 && inside(u, v)) hit += 1;
        }
      }
      cov[j * size + i] = hit / (samples * samples);
    }
  }
  return { r, cov };
};

export const makeKernel = (radius: number, inside: Inside): Kernel => {
  const { r, cov } = kernelCoverage(radius, inside);
  const size = 2 * r + 1;
  const rows: KernelRow[] = [];
  let sum = 0;
  for (let j = 0; j < size; j += 1) {
    // Offsets are mirrored (a true convolution), so a point of light spreads
    // into the shape the right way up rather than its reflection.
    const row: KernelRow = { dy: r - j, runs: [], taps: [] };
    let start = -1;
    for (let i = 0; i <= size; i += 1) {
      const c = i < size ? cov[j * size + i] : 0;
      sum += c;
      if (c >= 0.999) {
        if (start < 0) start = i;
        continue;
      }
      if (start >= 0) {
        // A lone full pixel is cheaper as a tap.
        if (i - start === 1) row.taps.push(r - start, 1);
        else row.runs.push(r - (i - 1), r - start);
        start = -1;
      }
      if (c > 0) row.taps.push(r - i, c);
    }
    if (row.runs.length || row.taps.length) rows.push(row);
  }
  if (sum <= 0) return { r: 0, rows: [{ dy: 0, runs: [], taps: [0, 1] }], sum: 1 };
  return { r, rows, sum };
};

/** Convolve a plane with a kernel: full spans from per-row prefix sums, edge pixels one by one. Edges repeat. */
const convolveKernel = (p: Float32Array, W: number, H: number, K: Kernel): Float32Array => {
  const R = K.r;
  // Each row extended R px either side (edges repeated), and its running totals:
  // prefix[i] = sum of the extended row's first i samples.
  const EW = W + 2 * R;
  const PW = EW + 1;
  const ext = new Float32Array(H * EW);
  const prefix = new Float64Array(H * PW);
  for (let y = 0; y < H; y += 1) {
    const row = y * W;
    const e = y * EW;
    const base = y * PW;
    let s = 0;
    for (let i = 0; i < EW; i += 1) {
      const x = i - R;
      const v = p[row + (x < 0 ? 0 : x >= W ? W - 1 : x)];
      ext[e + i] = v;
      s += v;
      prefix[base + i + 1] = s;
    }
  }
  const out = new Float32Array(p.length);
  const acc = new Float64Array(W);
  const norm = 1 / K.sum;
  for (let y = 0; y < H; y += 1) {
    reportProgress(y / H);
    acc.fill(0);
    for (const kr of K.rows) {
      const yy = clamp(y + kr.dy, 0, H - 1);
      const base = yy * PW + R;
      for (let i = 0; i < kr.runs.length; i += 2) {
        const hi = base + kr.runs[i + 1] + 1;
        const lo = base + kr.runs[i];
        for (let x = 0; x < W; x += 1) acc[x] += prefix[hi + x] - prefix[lo + x];
      }
      const e = yy * EW + R;
      for (let i = 0; i < kr.taps.length; i += 2) {
        const from = e + kr.taps[i];
        const w = kr.taps[i + 1];
        for (let x = 0; x < W; x += 1) acc[x] += w * ext[from + x];
      }
    }
    const to = y * W;
    for (let x = 0; x < W; x += 1) out[to + x] = acc[x] * norm;
  }
  return out;
};

/**
 * The largest kernel convolved at full resolution. Bigger blurs work on a
 * shrunken copy with a kernel this size and are scaled back up — the
 * result has no detail finer than that anyway — so cost stops growing
 * with the radius.
 */
const KERNEL_MAX = 12;

/**
 * A plane blurred by the shape at `radius` px. Never changes the plane it
 * is given. `maxKernel` is the largest kernel convolved at full resolution.
 */
export const kernelOp = (radius: number, inside: Inside, maxKernel = KERNEL_MAX): PlaneOp => {
  const f = Math.max(1, Math.ceil(radius / Math.max(1, maxKernel)));
  const K = makeKernel(radius / f, inside);
  return (p, W, H) => {
    if (f === 1) return convolveKernel(p, W, H, K);
    const small = shrinkPlane(p, W, H, f);
    return growPlane(convolveKernel(small.plane, small.w, small.h, K), small.w, small.h, W, H, f);
  };
};

/* ---------- Shape Blur ---------- */

const insidePolygon = (pts: number[]): Inside => (u, v) => {
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i];
    const yi = pts[i + 1];
    const xj = pts[j];
    const yj = pts[j + 1];
    if (yi > v !== yj > v && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

/** A regular polygon or star: `n` outer points, the first straight up; `inner` < 1 pulls every other point in. */
const starPoints = (n: number, inner = 1): number[] => {
  const pts: number[] = [];
  const count = inner < 1 ? n * 2 : n;
  for (let i = 0; i < count; i += 1) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / count;
    const r = inner < 1 && i % 2 ? inner : 1;
    pts.push(Math.cos(a) * r, Math.sin(a) * r);
  }
  return pts;
};

/** The shapes Shape Blur offers, each as a test over the −1…1 square. */
export const BLUR_SHAPES: { shape: ShapeBlurShape; label: string; inside: Inside }[] = [
  { shape: "circle", label: "Circle", inside: (u, v) => u * u + v * v <= 1 },
  { shape: "ring", label: "Ring", inside: (u, v) => u * u + v * v <= 1 && u * u + v * v >= 0.36 },
  { shape: "square", label: "Square", inside: () => true },
  { shape: "frame", label: "Frame", inside: (u, v) => Math.max(Math.abs(u), Math.abs(v)) >= 0.62 },
  { shape: "diamond", label: "Diamond", inside: (u, v) => Math.abs(u) + Math.abs(v) <= 1 },
  { shape: "triangle", label: "Triangle", inside: insidePolygon([0, -1, 1, 0.8, -1, 0.8]) },
  { shape: "hexagon", label: "Hexagon", inside: insidePolygon(starPoints(6)) },
  { shape: "star", label: "Star", inside: insidePolygon(starPoints(5, 0.42)) },
  { shape: "burst", label: "Starburst", inside: insidePolygon(starPoints(12, 0.6)) },
  { shape: "cross", label: "Cross", inside: (u, v) => Math.abs(u) <= 0.3 || Math.abs(v) <= 0.3 },
  {
    shape: "heart",
    label: "Heart",
    inside: (u, v) => {
      const x = u * 1.25;
      const y = -v * 1.25 + 0.2;
      const k = x * x + y * y - 1;
      return k * k * k - x * x * y * y * y <= 0;
    },
  },
  {
    shape: "crescent",
    label: "Crescent",
    inside: (u, v) => u * u + v * v <= 1 && (u - 0.4) * (u - 0.4) + v * v > 0.72,
  },
];

const shapeInside = (shape: ShapeBlurShape): Inside => (BLUR_SHAPES.find((s) => s.shape === shape) ?? BLUR_SHAPES[0]).inside;

/**
 * Filter ▸ Blur ▸ Shape Blur: blurs with a kernel in the form of a shape,
 * so every point of light spreads into that shape at `radius` px.
 */
export const shapeBlur = (img: Pixels, radius: number, shape: ShapeBlurShape): Pixels =>
  radius < 0.5 ? { ...img, data: new Uint8ClampedArray(img.data) } : linear(img, kernelOp(radius, shapeInside(shape)));

/* ---------- Lens Blur ---------- */

export interface LensBlurOptions {
  /** What says how far each pixel is from the lens. */
  depthSource: LensBlurDepthSource;
  /** 0–255: the depth that stays in focus. */
  focalDistance: number;
  invertDepth: boolean;
  /** Iris blades: 3 (triangle) – 8 (octagon). */
  blades: number;
  /** px */
  radius: number;
  /** 0–100: how round the blades are. */
  bladeCurvature: number;
  /** 0–360° */
  rotation: number;
  /** 0–100: how much brighter the highlights become. */
  brightness: number;
  /** 0–255: pixels brighter than this are highlights. */
  threshold: number;
  /** 0–100 % */
  noiseAmount: number;
  noiseDistribution: NoiseDistribution;
  noiseMonochromatic: boolean;
  seed: number;
}

/** The opening of an iris with `blades` blades, rounded by `curvature` (0–1) and turned by `rotation` degrees. */
export const irisInside = (blades: number, curvature: number, rotation: number): Inside => {
  const n = clamp(Math.round(blades), 3, 8);
  const seg = (2 * Math.PI) / n;
  const rot = (rotation * Math.PI) / 180 - Math.PI / 2;
  const c = clamp(curvature, 0, 1);
  const apothem = Math.cos(Math.PI / n);
  return (u, v) => {
    const rho = Math.sqrt(u * u + v * v);
    if (rho <= apothem) return true;
    if (rho > 1) return false;
    let a = (Math.atan2(v, u) - rot) % seg;
    if (a < 0) a += seg;
    const edge = apothem / Math.cos(a - seg / 2);
    return rho <= edge + c * (1 - edge);
  };
};

/** How much brighter highlights get at Brightness 100 — enough to burn out into discs, like a real lens. */
const SPECULAR_GAIN = 7;

/**
 * Filter ▸ Blur ▸ Lens Blur: an out-of-focus look with the shape of a
 * camera's iris.
 *  - Iris: every point spreads into a polygon of `blades` sides at
 *    `radius`, rounded by Blade Curvature, turned by Rotation.
 *  - Specular Highlights: pixels brighter than Threshold are brightened
 *    before the blur, so they stay bright discs instead of going grey.
 *  - Depth Map: with Transparency as the source, each pixel blurs by how
 *    far its depth is from the Focal Distance; with None, evenly.
 *  - Noise: puts back the grain the blur removed.
 */
export const lensBlur = (img: Pixels, o: LensBlurOptions): Pixels => {
  const { width: W, height: H, data: d } = img;
  const n = W * H;
  let res: Pixels = { ...img, data: new Uint8ClampedArray(d) };
  if (o.radius >= 0.5) {
    let gain: Float32Array | null = null;
    const boost = (clamp(o.brightness, 0, 100) / 100) * SPECULAR_GAIN;
    if (boost > 0 && o.threshold < 255) {
      gain = new Float32Array(n);
      for (let i = 0; i < n; i += 1) {
        const luma = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
        gain[i] = 1 + boost * clamp((luma - o.threshold) / 16, 0, 1);
      }
    }
    const inside = irisInside(o.blades, o.bladeCurvature / 100, o.rotation);
    let op: PlaneOp;
    if (o.depthSource === "none") {
      op = kernelOp(o.radius, inside);
    } else {
      // Blur at a few radii and, per pixel, mix the two nearest its own.
      const levels = clamp(Math.ceil(o.radius / 3) + 1, 2, 6);
      const ops = Array.from({ length: levels - 1 }, (_, i) => kernelOp((o.radius * (i + 1)) / (levels - 1), inside));
      const focal = clamp(o.focalDistance, 0, 255);
      const at = new Float32Array(n);
      for (let i = 0; i < n; i += 1) {
        const depth = o.invertDepth ? 255 - d[i * 4 + 3] : d[i * 4 + 3];
        at[i] = (Math.abs(depth - focal) / 255) * (levels - 1);
      }
      op = (p, w, h) => {
        const stack = [p, ...ops.map((f) => f(p, w, h))];
        const out = new Float32Array(p.length);
        for (let i = 0; i < out.length; i += 1) {
          const lo = Math.min(Math.floor(at[i]), levels - 2);
          const t = at[i] - lo;
          out[i] = stack[lo][i] * (1 - t) + stack[lo + 1][i] * t;
        }
        return out;
      };
    }
    res = linear(img, op, gain);
  }
  if (o.noiseAmount > 0) {
    res = addNoise(res, { amount: o.noiseAmount, distribution: o.noiseDistribution, monochromatic: o.noiseMonochromatic, seed: o.seed });
  }
  return res;
};

/* -------------------------------------------------------------------------
 * Edge-preserving blurs (Surface Blur, Smart Blur)
 * ---------------------------------------------------------------------- */

/**
 * Each channel of each pixel becomes the average of the values in the
 * (2r+1)² square around it, each weighted by `weight[how far its value is
 * from the pixel's own]` — so values across an edge count little or not at
 * all. `reach` is the largest difference with any weight.
 *
 * The square's values are kept in a sliding histogram, so the cost per
 * pixel is O(r) to slide plus the `reach` values to weigh, not O(r²).
 * See-through pixels are left out; alpha is not changed.
 */
const rangeBlur = (img: Pixels, radius: number, weight: Float32Array, reach: number): Pixels => {
  const { width: W, height: H, data: d } = img;
  const r = Math.max(1, Math.round(radius));
  const out = new Uint8ClampedArray(d);
  const hist = new Int32Array(768);
  const add = (i: number, sign: number) => {
    if (d[i + 3] === 0) return;
    hist[d[i]] += sign;
    hist[256 + d[i + 1]] += sign;
    hist[512 + d[i + 2]] += sign;
  };
  for (let y = 0; y < H; y += 1) {
    reportProgress(y / H);
    hist.fill(0);
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(H - 1, y + r);
    const x1 = Math.min(W - 1, r);
    for (let yy = y0; yy <= y1; yy += 1) for (let xx = 0; xx <= x1; xx += 1) add((yy * W + xx) * 4, 1);
    for (let x = 0; x < W; x += 1) {
      if (x > 0) {
        const leave = x - 1 - r;
        const enter = x + r;
        if (leave >= 0) for (let yy = y0; yy <= y1; yy += 1) add((yy * W + leave) * 4, -1);
        if (enter < W) for (let yy = y0; yy <= y1; yy += 1) add((yy * W + enter) * 4, 1);
      }
      const o = (y * W + x) * 4;
      if (d[o + 3] === 0) continue;
      for (let c = 0; c < 3; c += 1) {
        const v0 = d[o + c];
        const lo = v0 - reach < 0 ? 0 : v0 - reach;
        const hi = v0 + reach > 255 ? 255 : v0 + reach;
        const base = c * 256;
        let sv = 0;
        let sw = 0;
        for (let v = lo; v <= hi; v += 1) {
          const h = hist[base + v];
          if (!h) continue;
          const w = h * weight[v < v0 ? v0 - v : v - v0];
          sv += w * v;
          sw += w;
        }
        if (sw > 0) out[o + c] = sv / sw;
      }
    }
  }
  return { width: W, height: H, data: out };
};

/** Weights by difference in levels, 0…255, and the last difference that has any. */
const weights = (fn: (diff: number) => number) => {
  const w = new Float32Array(256);
  let reach = 0;
  for (let i = 0; i < 256; i += 1) {
    w[i] = Math.max(0, fn(i));
    if (w[i] > 0) reach = i;
  }
  return { w, reach };
};

/**
 * Filter ▸ Blur ▸ Surface Blur: blurs while keeping edges. A neighbour
 * counts in full when its value equals the pixel's and fades to nothing as
 * the difference reaches 2.5 × Threshold — so tone that varies by less
 * than the threshold is smoothed, and anything sharper is left as an edge.
 */
export const surfaceBlur = (img: Pixels, radius: number, threshold: number): Pixels => {
  const t = clamp(threshold, 1, 255) * 2.5;
  const { w, reach } = weights((diff) => 1 - diff / t);
  return rangeBlur(img, radius, w, reach);
};

export interface SmartBlurOptions {
  /** px: how far to look for similar pixels. */
  radius: number;
  /** 0.1–100 levels: how different a pixel may be and still be blurred in. */
  threshold: number;
  quality: SmartBlurQuality;
  mode: SmartBlurMode;
}

/**
 * Filter ▸ Blur ▸ Smart Blur: averages each pixel with the neighbours
 * within Radius that differ from it by less than Threshold, flattening
 * areas of similar tone and leaving edges exact.
 *  - Quality: Low cuts off sharply at the threshold; Medium fades around
 *    it, which avoids hard steps; High does that twice, for the smoothest
 *    flats.
 *  - Mode: Normal shows the result; Edge Only draws the edges it kept in
 *    white on black; Overlay Edge draws them in white over the result.
 */
export const smartBlur = (img: Pixels, o: SmartBlurOptions): Pixels => {
  const t = clamp(o.threshold, 0.1, 255);
  const { w, reach } =
    o.quality === "low" ? weights((diff) => (diff <= t ? 1 : 0)) : weights((diff) => clamp((1.25 * t - diff) / (0.5 * t), 0, 1));
  let res = rangeBlur(img, o.radius, w, reach);
  if (o.quality === "high") res = rangeBlur(res, o.radius, w, reach);
  if (o.mode === "normal") return res;

  const { width: W, height: H, data: d } = res;
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i += 1) lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  const L = (x: number, y: number) => lum[clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1)];
  const out = new Uint8ClampedArray(d);
  const edgeOnly = o.mode === "edgeOnly";
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4;
      if (d[i + 3] === 0) continue;
      const gx = L(x + 1, y - 1) + 2 * L(x + 1, y) + L(x + 1, y + 1) - L(x - 1, y - 1) - 2 * L(x - 1, y) - L(x - 1, y + 1);
      const gy = L(x - 1, y + 1) + 2 * L(x, y + 1) + L(x + 1, y + 1) - L(x - 1, y - 1) - 2 * L(x, y - 1) - L(x + 1, y - 1);
      // A step of s levels between two flats measures s here.
      const edge = Math.hypot(gx, gy) / 4 > t;
      if (edge) out[i] = out[i + 1] = out[i + 2] = 255;
      else if (edgeOnly) out[i] = out[i + 1] = out[i + 2] = 0;
    }
  }
  return { width: W, height: H, data: out };
};
