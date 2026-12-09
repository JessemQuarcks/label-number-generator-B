/**
 * Photoshop's Filter ▸ Noise filters, on plain RGBA pixels.
 *
 * Pure functions of their input — no DOM, no canvas — so they run in a Web
 * Worker and are unit tested directly. Lengths are in pixels of the buffer.
 *
 * Transparency is respected the way Photoshop does on a layer: noise is only
 * added where there is something, and the smoothing filters weight every
 * sample by its alpha so see-through pixels (stored as black) never darken
 * the edges of what is drawn.
 */
import type { NoiseDistribution, ReduceNoiseChannel } from "../../types";
import { reportProgress } from "../jobs/progress";

export interface Pixels {
  width: number;
  height: number;
  /** Row-major RGBA, as in ImageData. */
  data: Uint8ClampedArray;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** A small, fast, seedable PRNG (mulberry32): the same seed always gives the same grain. */
export const prng = (seed: number) => {
  let a = seed >>> 0 || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/* -------------------------------------------------------------------------
 * Add Noise
 * ---------------------------------------------------------------------- */

export interface AddNoiseOptions {
  /** 0.1–400 % */
  amount: number;
  distribution: NoiseDistribution;
  monochromatic: boolean;
  seed: number;
}

/**
 * The spread of the noise, in levels, for an amount: 100 % lets a mid grey
 * swing across the whole 0–255 range (Uniform), 400 % is close to pure noise.
 */
export const noiseSpread = (amount: number) => (clamp(amount, 0, 400) / 100) * 127.5;

/**
 * Filter ▸ Noise ▸ Add Noise. Uniform spreads each offset evenly over
 * ±spread; Gaussian draws it from a bell curve with that spread as its
 * standard deviation, so a few pixels go much further — the speckled look.
 * Monochromatic adds the same offset to R, G and B, changing only tone.
 */
export const addNoise = (img: Pixels, opts: AddNoiseOptions): Pixels => {
  const out = new Uint8ClampedArray(img.data);
  const spread = noiseSpread(opts.amount);
  if (spread <= 0) return { ...img, data: out };
  const rand = prng(opts.seed);
  const gaussian = opts.distribution === "gaussian";
  let spare: number | null = null;
  const sample = () => {
    if (!gaussian) return (rand() * 2 - 1) * spread;
    // Box–Muller, using both values it makes.
    if (spare !== null) {
      const s = spare;
      spare = null;
      return s * spread;
    }
    const u = Math.max(rand(), 1e-12);
    const v = rand();
    const m = Math.sqrt(-2 * Math.log(u));
    spare = m * Math.sin(2 * Math.PI * v);
    return m * Math.cos(2 * Math.PI * v) * spread;
  };
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    // Draw for every pixel, drawn or not, so the grain doesn't shift when the
    // contents change shape.
    if (opts.monochromatic) {
      // Whole levels, so every channel moves by exactly the same amount.
      const n = Math.round(sample());
      if (d[i + 3] === 0) continue;
      out[i] = d[i] + n;
      out[i + 1] = d[i + 1] + n;
      out[i + 2] = d[i + 2] + n;
    } else {
      const r = sample();
      const g = sample();
      const b = sample();
      if (d[i + 3] === 0) continue;
      out[i] = d[i] + r;
      out[i + 1] = d[i + 1] + g;
      out[i + 2] = d[i + 2] + b;
    }
  }
  return { ...img, data: out };
};

/* -------------------------------------------------------------------------
 * Median (and Dust & Scratches, Despeckle)
 * ---------------------------------------------------------------------- */

/** Half-widths of a round window, row by row (dy = -r … r). */
const discExtents = (r: number): Int32Array => {
  const ext = new Int32Array(2 * r + 1);
  const rr = (r + 0.5) * (r + 0.5);
  for (let dy = -r; dy <= r; dy += 1) ext[dy + r] = Math.floor(Math.sqrt(Math.max(0, rr - dy * dy)));
  return ext;
};

/**
 * The median of every channel over a round window of `radius` px, clipped
 * at the edges of the image. Colour medians only count pixels that are
 * drawn (alpha > 0); alpha's median counts them all.
 *
 * A sliding histogram (Huang's algorithm) with a 16-bin coarse level on top
 * of the 256-bin one, so each step costs O(radius) to update and about 32
 * operations per channel to find the median, whatever the radius.
 */
export const medianFilter = (img: Pixels, radius: number): Pixels => {
  const { width: W, height: H, data: d } = img;
  const r = Math.max(1, Math.round(radius));
  const out = new Uint8ClampedArray(d.length);
  const ext = discExtents(r);
  const fine = new Uint32Array(4 * 256);
  const coarse = new Uint32Array(4 * 16);
  let nColor = 0;
  let nAlpha = 0;

  const add = (i: number, sign: 1 | -1) => {
    const a = d[i + 3];
    fine[768 + a] += sign;
    coarse[48 + (a >> 4)] += sign;
    nAlpha += sign;
    if (a === 0) return;
    nColor += sign;
    for (let c = 0; c < 3; c += 1) {
      const v = d[i + c];
      fine[c * 256 + v] += sign;
      coarse[c * 16 + (v >> 4)] += sign;
    }
  };

  const median = (c: number, n: number): number => {
    const k = (n - 1) >> 1;
    let acc = 0;
    const cb = c * 16;
    for (let b = 0; b < 16; b += 1) {
      const cnt = coarse[cb + b];
      if (acc + cnt > k) {
        const fb = c * 256 + b * 16;
        for (let v = 0; v < 16; v += 1) {
          acc += fine[fb + v];
          if (acc > k) return b * 16 + v;
        }
      }
      acc += cnt;
    }
    return 255;
  };

  for (let y = 0; y < H; y += 1) {
    reportProgress(y / H);
    fine.fill(0);
    coarse.fill(0);
    nColor = 0;
    nAlpha = 0;
    const y0 = Math.max(0, y - r);
    const y1 = Math.min(H - 1, y + r);
    for (let yy = y0; yy <= y1; yy += 1) {
      const e = ext[yy - y + r];
      const x1 = Math.min(W - 1, e);
      for (let xx = 0; xx <= x1; xx += 1) add((yy * W + xx) * 4, 1);
    }
    for (let x = 0; x < W; x += 1) {
      if (x > 0) {
        for (let yy = y0; yy <= y1; yy += 1) {
          const e = ext[yy - y + r];
          const leave = x - 1 - e;
          const enter = x + e;
          if (leave >= 0) add((yy * W + leave) * 4, -1);
          if (enter < W) add((yy * W + enter) * 4, 1);
        }
      }
      const o = (y * W + x) * 4;
      if (nColor > 0) {
        out[o] = median(0, nColor);
        out[o + 1] = median(1, nColor);
        out[o + 2] = median(2, nColor);
      } else {
        out[o] = d[o];
        out[o + 1] = d[o + 1];
        out[o + 2] = d[o + 2];
      }
      out[o + 3] = nAlpha > 0 ? median(3, nAlpha) : d[o + 3];
    }
  }
  return { width: W, height: H, data: out };
};

/**
 * Filter ▸ Noise ▸ Dust & Scratches: each channel takes the median of its
 * neighbourhood, but only where it differs from that median by more than
 * `threshold` levels — so specks and scratches go, and texture within the
 * threshold stays. Threshold 0 is the same as Median.
 */
export const dustAndScratches = (img: Pixels, radius: number, threshold: number): Pixels => {
  const med = medianFilter(img, radius).data;
  const d = img.data;
  const t = clamp(Math.round(threshold), 0, 255);
  const out = new Uint8ClampedArray(d.length);
  for (let i = 0; i < d.length; i += 1) out[i] = Math.abs(d[i] - med[i]) > t ? med[i] : d[i];
  return { ...img, data: out };
};

/* -------------------------------------------------------------------------
 * Smoothing helpers (alpha-weighted)
 * ---------------------------------------------------------------------- */

const gaussianKernel = (sigma: number): Float32Array => {
  const r = Math.max(1, Math.ceil(sigma * 3));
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

/** Separable blur of one plane, each sample weighted by `weight` (alpha), edges clamped. */
export const blurPlane = (plane: Float32Array, weight: Float32Array, W: number, H: number, sigma: number): Float32Array => {
  if (sigma <= 0) return plane.slice();
  const k = gaussianKernel(sigma);
  const r = (k.length - 1) >> 1;
  const tmpV = new Float32Array(W * H);
  const tmpW = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    const row = y * W;
    for (let x = 0; x < W; x += 1) {
      let sv = 0;
      let sw = 0;
      for (let i = -r; i <= r; i += 1) {
        const xx = x + i < 0 ? 0 : x + i >= W ? W - 1 : x + i;
        const w = k[i + r] * weight[row + xx];
        sv += plane[row + xx] * w;
        sw += w;
      }
      tmpV[row + x] = sv;
      tmpW[row + x] = sw;
    }
  }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let sv = 0;
      let sw = 0;
      for (let i = -r; i <= r; i += 1) {
        const yy = y + i < 0 ? 0 : y + i >= H ? H - 1 : y + i;
        const at = yy * W + x;
        sv += tmpV[at] * k[i + r];
        sw += tmpW[at] * k[i + r];
      }
      out[y * W + x] = sw > 1e-6 ? sv / sw : plane[y * W + x];
    }
  }
  return out;
};

/**
 * Edge-preserving smoothing (a bilateral filter): neighbours count less the
 * further they are and the more their value differs, so flat areas smooth
 * while edges stay. `sigmaR` is in levels.
 */
export const bilateralPlane = (
  plane: Float32Array,
  weight: Float32Array,
  W: number,
  H: number,
  sigmaS: number,
  sigmaR: number
): Float32Array => {
  const r = Math.max(1, Math.ceil(sigmaS * 2));
  const spatial = new Float32Array((2 * r + 1) * (2 * r + 1));
  for (let dy = -r; dy <= r; dy += 1)
    for (let dx = -r; dx <= r; dx += 1)
      spatial[(dy + r) * (2 * r + 1) + dx + r] = Math.exp(-(dx * dx + dy * dy) / (2 * sigmaS * sigmaS));
  const range = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) range[i] = Math.exp(-(i * i) / (2 * sigmaR * sigmaR));
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const at = y * W + x;
      const c = plane[at];
      let sv = 0;
      let sw = 0;
      for (let dy = -r; dy <= r; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= H) continue;
        const srow = (dy + r) * (2 * r + 1) + r;
        for (let dx = -r; dx <= r; dx += 1) {
          const xx = x + dx;
          if (xx < 0 || xx >= W) continue;
          const j = yy * W + xx;
          const diff = Math.min(255, Math.abs(plane[j] - c) | 0);
          const w = spatial[srow + dx] * range[diff] * weight[j];
          sv += plane[j] * w;
          sw += w;
        }
      }
      out[at] = sw > 1e-6 ? sv / sw : c;
    }
  }
  return out;
};

const planes = (img: Pixels) => {
  const n = img.width * img.height;
  const r = new Float32Array(n);
  const g = new Float32Array(n);
  const b = new Float32Array(n);
  const a = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    r[i] = img.data[i * 4];
    g[i] = img.data[i * 4 + 1];
    b[i] = img.data[i * 4 + 2];
    a[i] = img.data[i * 4 + 3] / 255;
  }
  return { r, g, b, a };
};

/* -------------------------------------------------------------------------
 * Despeckle
 * ---------------------------------------------------------------------- */

/**
 * Filter ▸ Noise ▸ Despeckle (no settings). Finds the edges — places where
 * colour changes significantly — and blurs everything else. Edges are found
 * on a 3 × 3 median of the image, so the specks themselves don't count as
 * edges and get smoothed away.
 */
export const despeckle = (img: Pixels): Pixels => {
  const { width: W, height: H } = img;
  const med = medianFilter(img, 1);
  const { r, g, b, a } = planes(img);
  const sigma = 0.85; // about a 3 × 3 [1 2 1] kernel
  const br = blurPlane(r, a, W, H, sigma);
  const bg = blurPlane(g, a, W, H, sigma);
  const bb = blurPlane(b, a, W, H, sigma);
  const lum = new Float32Array(W * H);
  for (let i = 0; i < W * H; i += 1) lum[i] = 0.299 * med.data[i * 4] + 0.587 * med.data[i * 4 + 1] + 0.114 * med.data[i * 4 + 2];
  const out = new Uint8ClampedArray(img.data);
  const L = (x: number, y: number) => lum[clamp(y, 0, H - 1) * W + clamp(x, 0, W - 1)];
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      if (img.data[i * 4 + 3] === 0) continue;
      // Sobel gradient magnitude, in levels.
      const gx = L(x + 1, y - 1) + 2 * L(x + 1, y) + L(x + 1, y + 1) - L(x - 1, y - 1) - 2 * L(x - 1, y) - L(x - 1, y + 1);
      const gy = L(x - 1, y + 1) + 2 * L(x, y + 1) + L(x + 1, y + 1) - L(x - 1, y - 1) - 2 * L(x, y - 1) - L(x + 1, y - 1);
      const edge = Math.hypot(gx, gy) / 4;
      // Below ~8 levels of change: fully smoothed; above ~24: left alone.
      const keep = clamp((edge - 8) / 16, 0, 1);
      out[i * 4] = br[i] + (r[i] - br[i]) * keep;
      out[i * 4 + 1] = bg[i] + (g[i] - bg[i]) * keep;
      out[i * 4 + 2] = bb[i] + (b[i] - bb[i]) * keep;
    }
  }
  return { ...img, data: out };
};

/* -------------------------------------------------------------------------
 * Reduce Noise
 * ---------------------------------------------------------------------- */

export interface ReduceNoiseOptions {
  strength: number;
  preserveDetails: number;
  reduceColorNoise: number;
  sharpenDetails: number;
  removeJpegArtifact: boolean;
  perChannel?: { red: ReduceNoiseChannel; green: ReduceNoiseChannel; blue: ReduceNoiseChannel };
  /** Buffer pixels per document pixel: smoothing distances scale with it. Default 1. */
  scale?: number;
}

/** Bilateral settings for a Strength (0–10) and Preserve Details (0–100 %). */
export const smoothingFor = (strength: number, preserve: number) => {
  const s = clamp(strength, 0, 10);
  const p = clamp(preserve, 0, 100) / 100;
  return { sigmaS: 0.6 + s * 0.25, sigmaR: 2 + s * 6 * (1 - 0.85 * p) };
};

const smooth = (plane: Float32Array, a: Float32Array, W: number, H: number, strength: number, preserve: number, scale = 1) => {
  if (strength <= 0) return plane;
  const { sigmaS, sigmaR } = smoothingFor(strength, preserve);
  return bilateralPlane(plane, a, W, H, Math.max(0.5, sigmaS * scale), sigmaR);
};

/** Soften the steps at 8 × 8 block edges that JPEG compression leaves, where they are small. */
const deblock = (plane: Float32Array, W: number, H: number, limit = 20) => {
  const fix = (p1: number, p0: number, q0: number, q1: number) => {
    const d = plane[q0] - plane[p0];
    if (Math.abs(d) >= limit) return; // a real edge
    plane[p0] += d / 3;
    plane[q0] -= d / 3;
    if (p1 >= 0) plane[p1] += d / 6;
    if (q1 >= 0) plane[q1] -= d / 6;
  };
  for (let y = 0; y < H; y += 1) {
    for (let x = 8; x < W; x += 8) {
      const row = y * W;
      fix(x >= 2 ? row + x - 2 : -1, row + x - 1, row + x, x + 1 < W ? row + x + 1 : -1);
    }
  }
  for (let y = 8; y < H; y += 8) {
    for (let x = 0; x < W; x += 1) {
      fix(y >= 2 ? (y - 2) * W + x : -1, (y - 1) * W + x, y * W + x, y + 1 < H ? (y + 1) * W + x : -1);
    }
  }
};

/**
 * Filter ▸ Noise ▸ Reduce Noise.
 *  - Strength / Preserve Details: edge-preserving smoothing of luminance
 *    noise; more detail kept as Preserve Details rises.
 *  - Reduce Color Noise: blurs the colour (chroma) only, removing random
 *    coloured pixels without softening the picture.
 *  - Sharpen Details: unsharp mask on luminance, putting back crispness the
 *    smoothing took.
 *  - Remove JPEG Artifact: smooths the 8 × 8 block edges of JPEG compression.
 *  - Advanced ▸ Per Channel: Red, Green and Blue each smoothed on their own
 *    first, for noise that lives in one channel (often blue).
 */
export const reduceNoise = (img: Pixels, opts: ReduceNoiseOptions): Pixels => {
  const { width: W, height: H } = img;
  const n = W * H;
  let { r, g, b } = planes(img);
  const { a } = planes(img);

  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  const pc = opts.perChannel;
  if (pc) {
    r = smooth(r, a, W, H, pc.red.strength, pc.red.preserveDetails, scale);
    g = smooth(g, a, W, H, pc.green.strength, pc.green.preserveDetails, scale);
    b = smooth(b, a, W, H, pc.blue.strength, pc.blue.preserveDetails, scale);
  }

  // Into luma + chroma (JPEG's YCbCr), so tone and colour noise are treated apart.
  let Y = new Float32Array(n);
  let Cb = new Float32Array(n);
  let Cr = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    Y[i] = 0.299 * r[i] + 0.587 * g[i] + 0.114 * b[i];
    Cb[i] = 128 - 0.168736 * r[i] - 0.331264 * g[i] + 0.5 * b[i];
    Cr[i] = 128 + 0.5 * r[i] - 0.418688 * g[i] - 0.081312 * b[i];
  }

  if (opts.removeJpegArtifact) {
    deblock(Y, W, H);
    deblock(Cb, W, H, 32);
    deblock(Cr, W, H, 32);
  }

  Y = smooth(Y, a, W, H, opts.strength, opts.preserveDetails, scale);

  const colour = clamp(opts.reduceColorNoise, 0, 100) / 100;
  if (colour > 0) {
    const sigma = (0.5 + colour * 3.5) * scale;
    Cb = blurPlane(Cb, a, W, H, sigma);
    Cr = blurPlane(Cr, a, W, H, sigma);
  }

  const sharpen = clamp(opts.sharpenDetails, 0, 100) / 100;
  if (sharpen > 0) {
    const soft = blurPlane(Y, a, W, H, scale);
    const k = sharpen * 1.5;
    const sharp = new Float32Array(n);
    for (let i = 0; i < n; i += 1) sharp[i] = Y[i] + k * (Y[i] - soft[i]);
    Y = sharp;
  }

  const out = new Uint8ClampedArray(img.data);
  for (let i = 0; i < n; i += 1) {
    if (img.data[i * 4 + 3] === 0) continue;
    const cb = Cb[i] - 128;
    const cr = Cr[i] - 128;
    out[i * 4] = Y[i] + 1.402 * cr;
    out[i * 4 + 1] = Y[i] - 0.344136 * cb - 0.714136 * cr;
    out[i * 4 + 2] = Y[i] + 1.772 * cb;
  }
  return { ...img, data: out };
};
