/**
 * Filter ▸ Filter Gallery: the 47 filters, on pixels. Pure — the filter
 * worker runs it as it is.
 *
 * Every size here — a brush, a tile, a crack spacing, a texture — is in
 * document pixels, and every pattern (grain, fibres, cells, textures) is
 * laid out in the layer's own coordinates. So the shrunk picture the
 * workspace previews on, and the full-size one the result is made from,
 * look the same; and a pattern stays put when the layer has a margin added
 * around it for other filters to spread into.
 */
import type { GalleryFilterId, GalleryParams } from "../../types";
import type { Pixels } from "./noise";
import { gaussianPlane, motionPlane } from "./blur";
import { bool, num, str } from "./galleryCatalog";

export type Rgb = [number, number, number];

/** Colour planes, 0–255. */
export interface Img {
  W: number;
  H: number;
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  a: Float32Array;
}

export interface Env {
  /** Buffer pixels per document pixel. */
  k: number;
  /** Margin (buffer px per side) around the layer. */
  pad: number;
  seed: number;
  /** Foreground and background colours, 0–255. */
  fg: Rgb;
  bg: Rgb;
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const clamp255 = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0 || 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/* -------------------------------------------------------------------------
 * Planes
 * ---------------------------------------------------------------------- */

export const fromPixels = (px: Pixels): Img => {
  const { width: W, height: H, data: d } = px;
  const n = W * H;
  const img: Img = { W, H, r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n), a: new Float32Array(n) };
  let transparent = false;
  for (let i = 0; i < n; i += 1) {
    img.r[i] = d[i * 4];
    img.g[i] = d[i * 4 + 1];
    img.b[i] = d[i * 4 + 2];
    img.a[i] = d[i * 4 + 3];
    if (d[i * 4 + 3] < 255) transparent = true;
  }
  if (transparent) fillClear(img);
  return img;
};

/**
 * Give nearly transparent pixels the colour of what is near them, so blurs
 * and strokes near a layer's edge don't pull in black from pixels nobody
 * sees. The alpha is untouched.
 */
const fillClear = (img: Img) => {
  const { W, H, a } = img;
  const n = W * H;
  const w = gaussianPlane(Float32Array.from(a), W, H, 3);
  for (const p of [img.r, img.g, img.b]) {
    const pm = new Float32Array(n);
    for (let i = 0; i < n; i += 1) pm[i] = p[i] * a[i];
    const bl = gaussianPlane(pm, W, H, 3);
    for (let i = 0; i < n; i += 1) {
      if (a[i] < 250 && w[i] > 0.5) p[i] = mix(bl[i] / w[i], p[i], a[i] / 255);
    }
  }
};

export const toPixels = (img: Img): Pixels => {
  const n = img.W * img.H;
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i += 1) {
    data[i * 4] = img.r[i];
    data[i * 4 + 1] = img.g[i];
    data[i * 4 + 2] = img.b[i];
    data[i * 4 + 3] = img.a[i];
  }
  return { width: img.W, height: img.H, data };
};

const like = (img: Img, a = img.a): Img => {
  const n = img.W * img.H;
  return { W: img.W, H: img.H, r: new Float32Array(n), g: new Float32Array(n), b: new Float32Array(n), a };
};
const chans = (img: Img) => [img.r, img.g, img.b];

export const lumOf = (img: Img): Float32Array => {
  const n = img.W * img.H;
  const L = new Float32Array(n);
  for (let i = 0; i < n; i += 1) L[i] = 0.299 * img.r[i] + 0.587 * img.g[i] + 0.114 * img.b[i];
  return L;
};

const blur = (p: Float32Array, W: number, H: number, sigma: number): Float32Array =>
  sigma < 0.1 ? Float32Array.from(p) : gaussianPlane(Float32Array.from(p), W, H, sigma);

const blurImg = (img: Img, sigma: number): Img => ({ ...img, r: blur(img.r, img.W, img.H, sigma), g: blur(img.g, img.W, img.H, sigma), b: blur(img.b, img.W, img.H, sigma) });

const motion = (p: Float32Array, W: number, H: number, angle: number, length: number): Float32Array =>
  length < 1 ? Float32Array.from(p) : motionPlane(Float32Array.from(p), W, H, angle, length);

const motionImg = (img: Img, angle: number, length: number): Img => ({
  ...img,
  r: motion(img.r, img.W, img.H, angle, length),
  g: motion(img.g, img.W, img.H, angle, length),
  b: motion(img.b, img.W, img.H, angle, length),
});

/** Sobel gradients (per pixel, 0–255 scale for a hard black-to-white edge) and their magnitude. */
const sobel = (p: Float32Array, W: number, H: number) => {
  const n = W * H;
  const gx = new Float32Array(n);
  const gy = new Float32Array(n);
  const mag = new Float32Array(n);
  for (let y = 0; y < H; y += 1) {
    const ym = (y > 0 ? y - 1 : y) * W;
    const y0 = y * W;
    const yp = (y < H - 1 ? y + 1 : y) * W;
    for (let x = 0; x < W; x += 1) {
      const xm = x > 0 ? x - 1 : x;
      const xp = x < W - 1 ? x + 1 : x;
      const sx = p[ym + xp] + 2 * p[y0 + xp] + p[yp + xp] - p[ym + xm] - 2 * p[y0 + xm] - p[yp + xm];
      const sy = p[yp + xm] + 2 * p[yp + x] + p[yp + xp] - p[ym + xm] - 2 * p[ym + x] - p[ym + xp];
      const i = y0 + x;
      gx[i] = sx / 4;
      gy[i] = sy / 4;
      mag[i] = Math.hypot(sx, sy) / 4;
    }
  }
  return { gx, gy, mag };
};

/** Mean and standard deviation of a plane. */
const stats = (p: Float32Array) => {
  let s = 0;
  let s2 = 0;
  for (let i = 0; i < p.length; i += 1) {
    s += p[i];
    s2 += p[i] * p[i];
  }
  const m = s / (p.length || 1);
  return { mean: m, sd: Math.sqrt(Math.max(1e-12, s2 / (p.length || 1) - m * m)) };
};

/** A plane rescaled to mean 0.5, with ±`spread` at one standard deviation. */
const standardize = (p: Float32Array, spread = 0.25): Float32Array => {
  const { mean, sd } = stats(p);
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 1) out[i] = 0.5 + ((p[i] - mean) / sd) * spread;
  return out;
};

/* -------------------------------------------------------------------------
 * Noise, laid out in the layer's coordinates
 * ---------------------------------------------------------------------- */

/** An integer hash of a lattice point: 0–1, the same for the same point and seed. */
export const hash2 = (x: number, y: number, seed: number) => {
  let h = Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1) ^ Math.imul(seed | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** Smooth value noise at (u, v), lattice spacing 1. */
const vnoise = (u: number, v: number, seed: number) => {
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const fx = u - x0;
  const fy = v - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2(x0, y0, seed);
  const b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed);
  const d = hash2(x0 + 1, y0 + 1, seed);
  return mix(mix(a, b, sx), mix(c, d, sx), sy);
};

const fbm = (u: number, v: number, seed: number, octaves: number) => {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let f = 1;
  for (let o = 0; o < octaves; o += 1) {
    sum += vnoise(u * f, v * f, seed + o * 1013) * amp;
    norm += amp;
    amp *= 0.5;
    f *= 2;
  }
  return sum / norm;
};

/** Document coordinates of buffer pixel (x, y). */
const docU = (x: number, env: Env) => (x - env.pad) / env.k;

/** Smooth noise over the layer: features about `cell` document px across. */
const noiseField = (W: number, H: number, env: Env, cell: number, seed: number, octaves = 1): Float32Array => {
  const out = new Float32Array(W * H);
  const c = Math.max(0.25, cell);
  for (let y = 0; y < H; y += 1) {
    const v = docU(y, env) / c;
    for (let x = 0; x < W; x += 1) out[y * W + x] = octaves > 1 ? fbm(docU(x, env) / c, v, seed, octaves) : vnoise(docU(x, env) / c, v, seed);
  }
  return out;
};

/**
 * Grain: one value per document pixel — or per buffer pixel where the
 * buffer is smaller (the preview), averaging what it covers less, which
 * keeps grain looking like grain at every size.
 */
const grainField = (W: number, H: number, env: Env, seed: number): Float32Array => {
  const out = new Float32Array(W * H);
  if (env.k >= 1) {
    for (let y = 0; y < H; y += 1) {
      const v = Math.floor(docU(y, env));
      for (let x = 0; x < W; x += 1) out[y * W + x] = hash2(Math.floor(docU(x, env)), v, seed);
    }
  } else {
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) out[y * W + x] = hash2(x - env.pad, y - env.pad, seed + 7);
  }
  return out;
};

/** Streaks of grain drawn `length` document px along `angle` — the texture of pencil, chalk and brush strokes. */
const strokeField = (W: number, H: number, env: Env, angle: number, length: number, seed: number, width = 1): Float32Array => {
  let g = grainField(W, H, env, seed);
  if (width > 1) g = blur(g, W, H, (width - 1) * 0.35 * env.k);
  return standardize(motion(g, W, H, angle, Math.max(1, length * env.k)), 0.22);
};

/* -------------------------------------------------------------------------
 * Painting: Kuwahara
 * ---------------------------------------------------------------------- */

const integral = (p: ArrayLike<number>, W: number, H: number, square = false): Float64Array => {
  const W1 = W + 1;
  const I = new Float64Array(W1 * (H + 1));
  for (let y = 0; y < H; y += 1) {
    let row = 0;
    for (let x = 0; x < W; x += 1) {
      const v = p[y * W + x];
      row += square ? v * v : v;
      I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row;
    }
  }
  return I;
};

/**
 * The Kuwahara filter: each pixel takes the mean colour of whichever of the
 * four squares meeting at it is most even. Flat areas flatten, edges stay
 * crisp — the look of paint. `radius` in buffer pixels.
 */
export const kuwahara = (img: Img, radius: number): Img => {
  const R = Math.max(1, Math.round(radius));
  const { W, H } = img;
  const W1 = W + 1;
  const L = lumOf(img);
  const IL = integral(L, W, H);
  const IL2 = integral(L, W, H, true);
  const IC = chans(img).map((p) => integral(p, W, H));
  const out = like(img);
  const oc = chans(out);
  const sum = (I: Float64Array, x0: number, y0: number, x1: number, y1: number) =>
    I[(y1 + 1) * W1 + x1 + 1] - I[y0 * W1 + x1 + 1] - I[(y1 + 1) * W1 + x0] + I[y0 * W1 + x0];
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      let best = Infinity;
      let bx0 = x;
      let by0 = y;
      let bx1 = x;
      let by1 = y;
      for (let q = 0; q < 4; q += 1) {
        const x0 = q & 1 ? x : Math.max(0, x - R);
        const x1 = q & 1 ? Math.min(W - 1, x + R) : x;
        const y0 = q & 2 ? y : Math.max(0, y - R);
        const y1 = q & 2 ? Math.min(H - 1, y + R) : y;
        const n = (x1 - x0 + 1) * (y1 - y0 + 1);
        const m = sum(IL, x0, y0, x1, y1) / n;
        const v = sum(IL2, x0, y0, x1, y1) / n - m * m;
        if (v < best) {
          best = v;
          bx0 = x0;
          by0 = y0;
          bx1 = x1;
          by1 = y1;
        }
      }
      const n = (bx1 - bx0 + 1) * (by1 - by0 + 1);
      const i = y * W + x;
      for (let c = 0; c < 3; c += 1) oc[c][i] = sum(IC[c], bx0, by0, bx1, by1) / n;
    }
  }
  return out;
};

/** Paint, then soften the square corners Kuwahara leaves. */
const paint = (img: Img, radius: number, k: number) => {
  const kw = kuwahara(img, radius);
  return radius > 2 ? blurImg(kw, Math.min(radius * 0.18, 2.5 * k)) : kw;
};

/* -------------------------------------------------------------------------
 * Light and texture
 * ---------------------------------------------------------------------- */

/** Toward the light, on screen (y down). */
const LIGHT: Record<string, [number, number]> = {
  top: [0, -1],
  bottom: [0, 1],
  left: [-1, 0],
  right: [1, 0],
  topLeft: [-Math.SQRT1_2, -Math.SQRT1_2],
  topRight: [Math.SQRT1_2, -Math.SQRT1_2],
  bottomLeft: [-Math.SQRT1_2, Math.SQRT1_2],
  bottomRight: [Math.SQRT1_2, Math.SQRT1_2],
};

/**
 * How much a height field faces the light: + lit, − in shade. Slopes are
 * measured per document pixel, so relief looks the same at every size.
 */
const shade = (h: Float32Array, W: number, H: number, k: number, light: string, gain: number): Float32Array => {
  const [lx, ly] = LIGHT[light] ?? LIGHT.top;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    const ym = (y > 0 ? y - 1 : y) * W;
    const yp = (y < H - 1 ? y + 1 : y) * W;
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      const gx = ((h[y * W + (x < W - 1 ? x + 1 : x)] - h[y * W + (x > 0 ? x - 1 : x)]) / 2) * k;
      const gy = ((h[yp + x] - h[ym + x]) / 2) * k;
      out[i] = -(gx * lx + gy * ly) * gain;
    }
  }
  return out;
};

const frac = (v: number) => v - Math.floor(v);

/** Height 0–1 of one of the textures at document point (u, v). */
const textureAt = (kind: string, u: number, v: number, seed: number): number => {
  switch (kind) {
    case "brick": {
      const bw = 44;
      const bh = 20;
      const row = Math.floor(v / bh);
      const fu = frac((u + (row & 1 ? bw / 2 : 0)) / bw) * bw;
      const fv = frac(v / bh) * bh;
      const edge = Math.min(fu, bw - fu, fv, bh - fv);
      return smooth(0.5, 3, edge) * 0.8 + fbm(u / 5, v / 5, seed, 2) * 0.2;
    }
    case "burlap":
    case "canvas": {
      const P = kind === "burlap" ? 6 : 3.2;
      const cx = Math.floor(u / P);
      const cy = Math.floor(v / P);
      const over = (cx + cy) & 1;
      // A thread running along u bulges across v, and the other way round.
      const across = Math.sin(Math.PI * frac(v / P));
      const along = Math.sin(Math.PI * frac(u / P));
      const t = over ? across * (0.75 + 0.25 * along) : along * (0.75 + 0.25 * across);
      const rough = kind === "burlap" ? 0.35 : 0.15;
      return t * (1 - rough) + fbm(u / 2.5, v / 2.5, seed, 2) * rough;
    }
    case "sandstone":
      return fbm(u / 9, v / 9, seed, 4) * 0.55 + vnoise(u / 1.3, v / 1.3, seed + 99) * 0.45;
    case "blocks": {
      const B = 14;
      const fu = frac(u / B) * B;
      const fv = frac(v / B) * B;
      return Math.min(fu, B - fu, fv, B - fv) / (B / 2);
    }
    case "frosted":
      return fbm(u / 2.2, v / 2.2, seed, 3);
    case "tinyLens": {
      const P = 9;
      const dx = frac(u / P) - 0.5;
      const dy = frac(v / P) - 0.5;
      return Math.sqrt(Math.max(0, 0.25 - dx * dx - dy * dy)) * 2;
    }
    default:
      return 0.5;
  }
};

/** A texture over the layer, 0–1. `scaling` in % (100 = as designed). */
const textureField = (W: number, H: number, env: Env, kind: string, scaling: number, invert: boolean): Float32Array => {
  const s = 100 / clamp(scaling, 10, 400);
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y += 1) {
    const v = docU(y, env) * s;
    for (let x = 0; x < W; x += 1) {
      const t = textureAt(kind, docU(x, env) * s, v, env.seed + 31);
      out[y * W + x] = invert ? 1 - t : t;
    }
  }
  return out;
};

/** Light a picture with a texture's relief, as Texturizer does. `relief` 0–50. */
const texturize = (img: Img, env: Env, p: GalleryParams, reliefScale = 1): Img => {
  const relief = num(p, "relief", 4) * reliefScale;
  if (relief <= 0) return img;
  const { W, H } = img;
  const h = textureField(W, H, env, str(p, "texture", "canvas"), num(p, "scaling", 100), bool(p, "invert"));
  const sh = shade(h, W, H, env.k, str(p, "light", "top"), relief * 0.16);
  const out = like(img);
  const ic = chans(img);
  const oc = chans(out);
  for (let i = 0; i < W * H; i += 1) {
    const s = sh[i];
    for (let c = 0; c < 3; c += 1) oc[c][i] = clamp255(ic[c][i] + s * (s > 0 ? 255 - ic[c][i] * 0.5 : ic[c][i] * 0.6 + 40));
  }
  return out;
};

/* -------------------------------------------------------------------------
 * Cells (Voronoi)
 * ---------------------------------------------------------------------- */

interface Cells {
  /** Which cell each pixel is in. */
  id: Int32Array;
  /** Distance (document px) to the nearest and second-nearest centre. */
  d1: Float32Array;
  d2: Float32Array;
  /** Cell centres, document px — by id, x then y. */
  cx: Float32Array;
  cy: Float32Array;
}

/** Cells about `size` document px across, with jittered centres. */
const voronoi = (W: number, H: number, env: Env, size: number, seed: number, jitter = 0.9): Cells => {
  const s = Math.max(1, size);
  const gx0 = Math.floor(docU(0, env) / s) - 2;
  const gy0 = Math.floor(docU(0, env) / s) - 2;
  const cols = Math.ceil(docU(W, env) / s) - gx0 + 3;
  const rows = Math.ceil(docU(H, env) / s) - gy0 + 3;
  const cx = new Float32Array(cols * rows);
  const cy = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < cols; i += 1) {
      const gi = gx0 + i;
      const gj = gy0 + j;
      cx[j * cols + i] = (gi + 0.5 + (hash2(gi, gj, seed) - 0.5) * jitter) * s;
      cy[j * cols + i] = (gj + 0.5 + (hash2(gi, gj, seed + 1) - 0.5) * jitter) * s;
    }
  }
  const n = W * H;
  const id = new Int32Array(n);
  const d1 = new Float32Array(n);
  const d2 = new Float32Array(n);
  for (let y = 0; y < H; y += 1) {
    const v = docU(y, env);
    const cj = Math.floor(v / s) - gy0;
    for (let x = 0; x < W; x += 1) {
      const u = docU(x, env);
      const ci = Math.floor(u / s) - gx0;
      let b1 = Infinity;
      let b2 = Infinity;
      let bid = 0;
      for (let dj = -1; dj <= 1; dj += 1) {
        const j = cj + dj;
        if (j < 0 || j >= rows) continue;
        for (let di = -1; di <= 1; di += 1) {
          const i = ci + di;
          if (i < 0 || i >= cols) continue;
          const c = j * cols + i;
          const d = (cx[c] - u) ** 2 + (cy[c] - v) ** 2;
          if (d < b1) {
            b2 = b1;
            b1 = d;
            bid = c;
          } else if (d < b2) b2 = d;
        }
      }
      const i = y * W + x;
      id[i] = bid;
      d1[i] = Math.sqrt(b1);
      d2[i] = Math.sqrt(b2);
    }
  }
  return { id, d1, d2, cx, cy };
};

/** The mean colour of each cell, painted over it. */
const cellMeans = (img: Img, id: Int32Array, count: number): Img => {
  const sr = new Float64Array(count);
  const sg = new Float64Array(count);
  const sb = new Float64Array(count);
  const sn = new Float64Array(count);
  for (let i = 0; i < id.length; i += 1) {
    const w = img.a[i] / 255 + 1e-3;
    sr[id[i]] += img.r[i] * w;
    sg[id[i]] += img.g[i] * w;
    sb[id[i]] += img.b[i] * w;
    sn[id[i]] += w;
  }
  const out = like(img);
  for (let i = 0; i < id.length; i += 1) {
    const c = id[i];
    out.r[i] = sr[c] / sn[c];
    out.g[i] = sg[c] / sn[c];
    out.b[i] = sb[c] / sn[c];
  }
  return out;
};

/* -------------------------------------------------------------------------
 * Helpers for the filters
 * ---------------------------------------------------------------------- */

/** Each pixel through `fn(r, g, b, i)`, which writes into `o`. */
const perPixel = (img: Img, fn: (r: number, g: number, b: number, i: number, o: Rgb) => void, alpha = img.a): Img => {
  const out = like(img, alpha);
  const o: Rgb = [0, 0, 0];
  for (let i = 0; i < img.W * img.H; i += 1) {
    fn(img.r[i], img.g[i], img.b[i], i, o);
    out.r[i] = clamp255(o[0]);
    out.g[i] = clamp255(o[1]);
    out.b[i] = clamp255(o[2]);
  }
  return out;
};

/** Ink (`t` = 0) to paper (`t` = 1): the foreground and background colours. */
const duo = (img: Img, env: Env, tone: (i: number) => number): Img =>
  perPixel(img, (_r, _g, _b, i, o) => {
    const t = clamp(tone(i), 0, 1);
    o[0] = mix(env.fg[0], env.bg[0], t);
    o[1] = mix(env.fg[1], env.bg[1], t);
    o[2] = mix(env.fg[2], env.bg[2], t);
  });

/** Unsharp mask, `amount` 0–… */
const sharpen = (img: Img, sigma: number, amount: number): Img => {
  if (amount <= 0) return img;
  const b = blurImg(img, sigma);
  return perPixel(img, (r, g, bb, i, o) => {
    o[0] = r + (r - b.r[i]) * amount;
    o[1] = g + (g - b.g[i]) * amount;
    o[2] = bb + (bb - b.b[i]) * amount;
  });
};

/** Bilinear sample of every channel, alpha too — for the filters that move pixels. */
const displace = (img: Img, dx: Float32Array, dy: Float32Array): Img => {
  const { W, H } = img;
  const out: Img = { ...like(img), a: new Float32Array(W * H) };
  const src = [img.r, img.g, img.b, img.a];
  const dst = [out.r, out.g, out.b, out.a];
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      const sx = clamp(x + dx[i], 0, W - 1);
      const sy = clamp(y + dy[i], 0, H - 1);
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(W - 1, x0 + 1);
      const y1 = Math.min(H - 1, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      for (let c = 0; c < 4; c += 1) {
        const p = src[c];
        dst[c][i] = mix(mix(p[y0 * W + x0], p[y0 * W + x1], fx), mix(p[y1 * W + x0], p[y1 * W + x1], fx), fy);
      }
    }
  }
  return out;
};

const DIRECTION_ANGLE: Record<string, number> = { rightDiagonal: 45, horizontal: 0, leftDiagonal: 135, vertical: 90 };

const saturate = (r: number, g: number, b: number, amount: number, o: Rgb) => {
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  o[0] = l + (r - l) * amount;
  o[1] = l + (g - l) * amount;
  o[2] = l + (b - l) * amount;
};

/** Brighten the highlights into a soft glow, as Film Grain and Smudge Stick do. */
const highlightGlow = (img: Img, L: Float32Array, area: number, intensity: number): Img => {
  if (area <= 0 || intensity <= 0) return img;
  const lo = 255 - area * 11;
  const s = intensity / 10;
  return perPixel(img, (r, g, b, i, o) => {
    const h = smooth(lo, 255, L[i]) * s;
    o[0] = r + (255 - r) * h;
    o[1] = g + (255 - g) * h;
    o[2] = b + (255 - b) * h;
  });
};

/** Paper-like noise (Dry Brush, Fresco, Watercolor's "Texture" 1–3). */
const paperNoise = (img: Img, env: Env, texture: number, cell: number, amp: number): Img => {
  if (texture <= 1 && amp <= 0) return img;
  const n = noiseField(img.W, img.H, env, cell, env.seed + 5, 2);
  const a = (texture - 1) * amp;
  return perPixel(img, (r, g, b, i, o) => {
    const d = (n[i] - 0.5) * a;
    o[0] = r + d;
    o[1] = g + d;
    o[2] = b + d;
  });
};

/** Index of the palette colour (r, g, b triples) nearest to (r, g, b). */
const nearest = (pal: Float32Array, r: number, g: number, b: number) => {
  let best = 0;
  let bd = Infinity;
  for (let c = 0; c < pal.length / 3; c += 1) {
    const d = (pal[c * 3] - r) ** 2 + (pal[c * 3 + 1] - g) ** 2 + (pal[c * 3 + 2] - b) ** 2;
    if (d < bd) {
      bd = d;
      best = c;
    }
  }
  return best;
};

/** `K` colours that fit the picture: k-means on a sample of its pixels, started from its tonal range. */
const kmeans = (img: Img, K: number, seed: number): Float32Array => {
  const n = img.W * img.H;
  const step = Math.max(1, Math.floor(n / 12000));
  const idx: number[] = [];
  for (let i = 0; i < n; i += step) if (img.a[i] > 16) idx.push(i);
  if (!idx.length) idx.push(0);
  const L = lumOf(img);
  const sorted = [...idx].sort((a, b) => L[a] - L[b]);
  const pal = new Float32Array(K * 3);
  for (let c = 0; c < K; c += 1) {
    const i = sorted[Math.min(sorted.length - 1, Math.floor(((c + 0.5) / K) * sorted.length + (hash2(c, 0, seed) - 0.5)))];
    pal[c * 3] = img.r[i];
    pal[c * 3 + 1] = img.g[i];
    pal[c * 3 + 2] = img.b[i];
  }
  const sum = new Float64Array(K * 4);
  for (let it = 0; it < 8; it += 1) {
    sum.fill(0);
    for (const i of idx) {
      const c = nearest(pal, img.r[i], img.g[i], img.b[i]);
      sum[c * 4] += img.r[i];
      sum[c * 4 + 1] += img.g[i];
      sum[c * 4 + 2] += img.b[i];
      sum[c * 4 + 3] += 1;
    }
    for (let c = 0; c < K; c += 1) {
      if (!sum[c * 4 + 3]) continue;
      pal[c * 3] = sum[c * 4] / sum[c * 4 + 3];
      pal[c * 3 + 1] = sum[c * 4 + 1] / sum[c * 4 + 3];
      pal[c * 3 + 2] = sum[c * 4 + 2] / sum[c * 4 + 3];
    }
  }
  return pal;
};

/* -------------------------------------------------------------------------
 * The filters
 * ---------------------------------------------------------------------- */

type FilterFn = (img: Img, p: GalleryParams, env: Env) => Img;

const ARTISTIC: Partial<Record<GalleryFilterId, FilterFn>> = {
  coloredPencil: (img, p, env) => {
    const { W, H } = img;
    const width = num(p, "pencilWidth", 4);
    const pressure = num(p, "strokePressure", 8) / 15;
    const paper = (num(p, "paperBrightness", 25) / 50) * 255;
    const L = lumOf(img);
    const edges = sobel(blur(L, W, H, 0.6 * env.k), W, H).mag;
    const hatchA = strokeField(W, H, env, 45, 4 + width * 2.5, env.seed, width);
    const hatchB = strokeField(W, H, env, -45, 4 + width * 2.5, env.seed + 3, width);
    return perPixel(img, (r, g, b, i, o) => {
      const dark = 1 - L[i] / 255;
      const hatch = Math.max(hatchA[i], dark > 0.55 ? hatchB[i] : 0);
      const ink = clamp(dark * (0.5 + pressure * 0.9) + (edges[i] / 255) * 1.6 + (hatch - 0.5) * 1.8 - 0.25, 0, 1);
      o[0] = mix(paper, r * 0.82, ink);
      o[1] = mix(paper, g * 0.82, ink);
      o[2] = mix(paper, b * 0.82, ink);
    });
  },

  cutout: (img, p, env) => {
    const levels = num(p, "levels", 4);
    const simplicity = num(p, "simplicity", 4);
    const fidelity = num(p, "fidelity", 2);
    let sm = simplicity > 0 ? kuwahara(img, (1 + simplicity * 0.9) * env.k) : img;
    sm = blurImg(sm, (0.4 + simplicity * 0.35 + (3 - fidelity) * 0.7) * env.k);
    // A few flat colours, picked to fit the picture (k-means), like cut paper.
    const palette = kmeans(sm, levels + 1, env.seed);
    return perPixel(sm, (r, g, b, _i, o) => {
      const c = nearest(palette, r, g, b) * 3;
      o[0] = palette[c];
      o[1] = palette[c + 1];
      o[2] = palette[c + 2];
    });
  },

  dryBrush: (img, p, env) => {
    const size = num(p, "brushSize", 2);
    const detail = num(p, "brushDetail", 8) / 10;
    const r = (1.5 + size * 0.9) * env.k;
    const kw = kuwahara(img, r);
    const soft = blurImg(img, r);
    const out = perPixel(kw, (cr, cg, cb, i, o) => {
      o[0] = cr + (img.r[i] - soft.r[i]) * detail * 0.45;
      o[1] = cg + (img.g[i] - soft.g[i]) * detail * 0.45;
      o[2] = cb + (img.b[i] - soft.b[i]) * detail * 0.45;
    });
    return paperNoise(out, env, num(p, "texture", 1), 1.5, 22);
  },

  filmGrain: (img, p, env) => {
    const grain = num(p, "grain", 4);
    const L = lumOf(img);
    const g = grainField(img.W, img.H, env, env.seed);
    const amp = grain * 5.5;
    const grained = perPixel(img, (r, gg, b, i, o) => {
      // Even grain in the shadows and midtones, smoother in the highlights.
      const w = 1 - smooth(140, 255, L[i]) * 0.75;
      const d = (g[i] - 0.5) * amp * w;
      o[0] = r + d;
      o[1] = gg + d;
      o[2] = b + d;
    });
    return highlightGlow(grained, L, num(p, "highlightArea", 0), num(p, "intensity", 10));
  },

  fresco: (img, p, env) => {
    const size = num(p, "brushSize", 2);
    const detail = num(p, "brushDetail", 8) / 10;
    const kw = paint(img, (2 + size * 1.1) * env.k, env.k);
    const L = lumOf(kw);
    const e = sobel(blur(L, img.W, img.H, 0.8 * env.k), img.W, img.H).mag;
    const out = perPixel(kw, (r, g, b, i, o) => {
      // Contrasty, with the daubs' edges darkened.
      const dk = 1 - clamp((e[i] / 255) * (2.2 - detail), 0, 0.7);
      o[0] = ((r - 128) * 1.35 + 118) * dk;
      o[1] = ((g - 128) * 1.35 + 118) * dk;
      o[2] = ((b - 128) * 1.35 + 118) * dk;
    });
    return paperNoise(out, env, num(p, "texture", 1), 2.5, 26);
  },

  neonGlow: (img, p, env) => {
    const size = num(p, "glowSize", 5);
    const bright = num(p, "glowBrightness", 15) / 50;
    const gc = hexRgb(str(p, "glowColor", "#2f6bff"));
    const L = lumOf(img);
    const m = blur(L, img.W, img.H, (0.6 + Math.abs(size) * 0.7) * env.k);
    return perPixel(img, (_r, _g, _b, i, o) => {
      const t = L[i] / 255;
      const lit = m[i] / 255;
      const glow = Math.pow(size >= 0 ? lit : 1 - lit, 1.3) * bright * 3.2;
      for (let c = 0; c < 3; c += 1) {
        const base = mix(env.fg[c], env.bg[c], t * 0.7) / 255;
        o[c] = 255 * (1 - (1 - base) * (1 - clamp((gc[c] / 255) * glow, 0, 1)));
      }
    });
  },

  paintDaubs: (img, p, env) => {
    const size = num(p, "brushSize", 8);
    const sharp = num(p, "sharpness", 7) / 10;
    const type = str(p, "brushType", "simple");
    const wide = type === "wideSharp" || type === "wideBlurry";
    const r = Math.max(1, size * (wide ? 0.55 : 0.35) * env.k);
    let out = kuwahara(img, r);
    if (type === "wideBlurry") out = blurImg(out, r * 0.45);
    out = sharpen(out, Math.max(0.8 * env.k, r * 0.4), sharp * (type === "wideSharp" ? 1.4 : 0.8));
    if (type === "lightRough" || type === "darkRough" || type === "sparkle") {
      const n = strokeField(img.W, img.H, env, 60, Math.max(2, size * 0.6), env.seed + 11, 2);
      const g = grainField(img.W, img.H, env, env.seed + 12);
      out = perPixel(out, (cr, cg, cb, i, o) => {
        let d = 0;
        if (type === "lightRough") d = Math.max(0, n[i] - 0.5) * 120;
        else if (type === "darkRough") d = -Math.max(0, 0.5 - n[i]) * 140;
        else d = g[i] > 0.985 ? 160 : (n[i] - 0.5) * 40;
        o[0] = cr + d;
        o[1] = cg + d;
        o[2] = cb + d;
      });
    }
    return out;
  },

  paletteKnife: (img, p, env) => {
    const size = num(p, "strokeSize", 25);
    const detail = num(p, "strokeDetail", 3);
    const soft = num(p, "softness", 0);
    const r = Math.max(1, size * 0.22 * env.k);
    let out = kuwahara(img, r);
    if (detail < 3) out = kuwahara(out, r * (detail === 1 ? 1 : 0.6));
    out = soft > 0 ? blurImg(out, soft * 0.35 * env.k) : out;
    // The flat strokes leave a faint knife-scraped texture.
    const n = strokeField(img.W, img.H, env, 20, Math.max(3, size * 0.5), env.seed + 4, 3);
    return perPixel(out, (r0, g0, b0, i, o) => {
      const d = (n[i] - 0.5) * 18;
      o[0] = r0 + d;
      o[1] = g0 + d;
      o[2] = b0 + d;
    });
  },

  plasticWrap: (img, p, env) => {
    const strength = num(p, "highlightStrength", 15) / 20;
    const detail = num(p, "detail", 9);
    const smoothness = num(p, "smoothness", 7);
    const { W, H } = img;
    const L = lumOf(img);
    const h = blur(L, W, H, (0.8 + smoothness * 0.45 + (15 - detail) * 0.25) * env.k);
    // Shine on the ridges of the surface, and where it faces the light.
    const lap = new Float32Array(W * H);
    const hb = blur(h, W, H, (1.5 + smoothness * 0.3) * env.k);
    for (let i = 0; i < lap.length; i += 1) lap[i] = h[i] - hb[i];
    const lit = shade(h, W, H, env.k, "topLeft", 0.05 + detail * 0.012);
    const { sd } = stats(lap);
    return perPixel(img, (r, g, b, i, o) => {
      const ridge = smooth(0.6, 2.2, lap[i] / (sd + 1e-3));
      const spec = clamp(Math.max(ridge, smooth(0.25, 0.9, lit[i])) * strength * 1.2, 0, 1);
      o[0] = mix(r * 0.92, 255, spec);
      o[1] = mix(g * 0.92, 255, spec);
      o[2] = mix(b * 0.92, 255, spec);
    });
  },

  posterEdges: (img, p, env) => {
    const thick = num(p, "edgeThickness", 2);
    const intensity = num(p, "edgeIntensity", 1);
    const levels = 2 + num(p, "posterization", 2);
    const L = lumOf(img);
    const e = sobel(blur(L, img.W, img.H, (0.5 + thick * 0.3) * env.k), img.W, img.H).mag;
    const step = 255 / (levels - 1);
    const q = (v: number) => Math.round(v / step) * step;
    return perPixel(img, (r, g, b, i, o) => {
      const ink = clamp((e[i] / 255) * (1.2 + intensity * 0.9) * 2 - 0.12, 0, 1);
      o[0] = q(r) * (1 - ink);
      o[1] = q(g) * (1 - ink);
      o[2] = q(b) * (1 - ink);
    });
  },

  roughPastels: (img, p, env) => {
    const len = num(p, "strokeLength", 6);
    const detail = num(p, "strokeDetail", 4) / 20;
    const smear = len > 0 ? motionImg(img, 45, len * 1.4 * env.k) : img;
    const streak = strokeField(img.W, img.H, env, 45, Math.max(3, len * 1.2), env.seed + 2, 2);
    const L = lumOf(img);
    const out = perPixel(smear, (r, g, b, i, o) => {
      // Bright areas thick with chalk; in the dark, the chalk thins.
      const keep = detail * 0.7;
      const chalk = (streak[i] - 0.5) * (30 + (L[i] / 255) * 40);
      o[0] = mix(r, img.r[i], keep) + chalk;
      o[1] = mix(g, img.g[i], keep) + chalk;
      o[2] = mix(b, img.b[i], keep) + chalk;
    });
    return texturize(out, env, p, 0.12);
  },

  smudgeStick: (img, p, env) => {
    const len = num(p, "strokeLength", 2);
    const L = lumOf(img);
    const sm = motionImg(img, -45, (2 + len * 2) * env.k);
    const out = perPixel(img, (r, g, b, i, o) => {
      // The darker areas smear; the lighter keep more of themselves.
      const w = 0.35 + (1 - L[i] / 255) * 0.65;
      o[0] = mix(r, Math.min(r, sm.r[i] + 12), w);
      o[1] = mix(g, Math.min(g, sm.g[i] + 12), w);
      o[2] = mix(b, Math.min(b, sm.b[i] + 12), w);
    });
    return highlightGlow(out, L, num(p, "highlightArea", 0), num(p, "intensity", 0));
  },

  sponge: (img, p, env) => {
    const size = num(p, "brushSize", 2);
    const definition = num(p, "definition", 12) / 25;
    const smoothness = num(p, "smoothness", 5);
    const n = noiseField(img.W, img.H, env, 2 + size * 1.3, env.seed + 8, 2);
    const base = blurImg(img, (0.5 + size * 0.35) * env.k);
    const out = perPixel(base, (r, g, b, i, o) => {
      const t = (n[i] - 0.5) * 2;
      const c = 1 + t * definition * 0.8;
      o[0] = (r - 128) * c + 128 + t * definition * 70;
      o[1] = (g - 128) * c + 128 + t * definition * 70;
      o[2] = (b - 128) * c + 128 + t * definition * 70;
    });
    return blurImg(out, smoothness * 0.12 * env.k);
  },

  underpainting: (img, p, env) => {
    const size = num(p, "brushSize", 6);
    const coverage = num(p, "textureCoverage", 16) / 40;
    const painted = size > 0 ? paint(img, (1 + size * 0.35) * env.k, env.k) : img;
    const soft = blurImg(painted, (0.5 + size * 0.1) * env.k);
    return texturize(soft, env, p, 0.4 + coverage * 1.6);
  },

  watercolor: (img, p, env) => {
    const detail = num(p, "brushDetail", 9);
    const shadow = num(p, "shadowIntensity", 1);
    const kw = paint(img, (1.5 + (14 - detail) * 0.5) * env.k, env.k);
    const L = lumOf(kw);
    const e = sobel(blur(L, img.W, img.H, 0.7 * env.k), img.W, img.H).mag;
    const out = perPixel(kw, (r, g, b, i, o) => {
      saturate(r, g, b, 1.3, o);
      // Pigment pools where tones change, and the shadows deepen.
      const pool = 1 - clamp((e[i] / 255) * (0.8 + shadow * 0.35), 0, 0.6);
      const deep = 1 - shadow * 0.06 * (1 - L[i] / 255);
      o[0] *= pool * deep;
      o[1] *= pool * deep;
      o[2] *= pool * deep;
    });
    return paperNoise(out, env, num(p, "texture", 1), 1.8, 18);
  },
};

const BRUSH: Partial<Record<GalleryFilterId, FilterFn>> = {
  accentedEdges: (img, p, env) => {
    const width = num(p, "edgeWidth", 2);
    const bright = num(p, "edgeBrightness", 38);
    const smoothness = num(p, "smoothness", 5);
    const sm = blurImg(img, smoothness * 0.22 * env.k);
    const L = lumOf(sm);
    let e = sobel(L, img.W, img.H).mag;
    e = blur(e, img.W, img.H, width * 0.45 * env.k);
    const { mean, sd } = stats(e);
    const lightEdge = bright > 25;
    const amt = Math.abs(bright - 25) / 25;
    return perPixel(sm, (r, g, b, i, o) => {
      const t = smooth(mean, mean + sd * 2.2, e[i]) * (0.25 + amt * 0.85);
      if (lightEdge) {
        o[0] = r + (255 - r) * t;
        o[1] = g + (255 - g) * t;
        o[2] = b + (255 - b) * t;
      } else {
        o[0] = r * (1 - t);
        o[1] = g * (1 - t);
        o[2] = b * (1 - t);
      }
    });
  },

  angledStrokes: (img, p, env) => {
    const balance = (num(p, "directionBalance", 50) - 50) / 50;
    const len = num(p, "strokeLength", 15);
    const sharp = num(p, "sharpness", 3);
    const A = motionImg(img, 45, len * 0.7 * env.k);
    const B = motionImg(img, 135, len * 0.7 * env.k);
    const tA = strokeField(img.W, img.H, env, 45, len * 0.8, env.seed, 2);
    const tB = strokeField(img.W, img.H, env, 135, len * 0.8, env.seed + 1, 2);
    const L = lumOf(img);
    const out = perPixel(img, (_r, _g, _b, i, o) => {
      const w = clamp(smooth(60, 190, L[i]) + balance, 0, 1);
      const tex = (mix(tB[i], tA[i], w) - 0.5) * 50;
      o[0] = mix(B.r[i], A.r[i], w) + tex;
      o[1] = mix(B.g[i], A.g[i], w) + tex;
      o[2] = mix(B.b[i], A.b[i], w) + tex;
    });
    return sharpen(out, 1.2 * env.k, sharp * 0.25);
  },

  crosshatch: (img, p, env) => {
    const len = num(p, "strokeLength", 9);
    const sharp = num(p, "sharpness", 6);
    const strength = num(p, "strength", 1);
    const a = strokeField(img.W, img.H, env, 45, len, env.seed, 1);
    const b = strokeField(img.W, img.H, env, 135, len, env.seed + 1, 1);
    const out = perPixel(img, (r, g, bb, i, o) => {
      const t = ((a[i] + b[i]) / 2 - 0.5) * (30 + sharp * 3) * (0.7 + strength * 0.5);
      o[0] = r + t;
      o[1] = g + t;
      o[2] = bb + t;
    });
    return sharpen(out, 1 * env.k, sharp * 0.04);
  },

  darkStrokes: (img, p, env) => {
    const balance = num(p, "balance", 5);
    const black = num(p, "blackIntensity", 6) / 10;
    const white = num(p, "whiteIntensity", 2) / 10;
    const L = lumOf(img);
    const dark = motionImg(img, 45, 4 * env.k);
    const light = motionImg(img, 135, 11 * env.k);
    const t0 = 70 + balance * 12;
    const dc = chans(dark);
    const lc = chans(light);
    return perPixel(img, (_r, _g, _b, i, o) => {
      const m = smooth(t0 + 35, t0 - 35, L[i]);
      for (let c = 0; c < 3; c += 1) {
        const d = dc[c][i] * (1 - black * 0.75);
        const lv = lc[c][i];
        o[c] = mix(lv + (255 - lv) * white * 0.6, d, m);
      }
    });
  },

  inkOutlines: (img, p, env) => {
    const len = num(p, "strokeLength", 4);
    const darkI = num(p, "darkIntensity", 20) / 50;
    const lightI = num(p, "lightIntensity", 10) / 50;
    const sm = motionImg(img, 45, len * 0.8 * env.k);
    const L = lumOf(img);
    const e = sobel(blur(L, img.W, img.H, 0.5 * env.k), img.W, img.H).mag;
    const tex = strokeField(img.W, img.H, env, 45, Math.max(2, len * 1.5), env.seed, 1);
    return perPixel(sm, (r, g, b, i, o) => {
      const lum = L[i] / 255;
      const ink = clamp((e[i] / 255) * 2.5 * (0.3 + darkI) + (1 - lum) * darkI * 0.6 + (0.5 - tex[i]) * darkI * 0.6, 0, 0.95);
      const lift = lum * lum * lightI * 0.6;
      const vr = r * (1 - ink);
      const vg = g * (1 - ink);
      const vb = b * (1 - ink);
      o[0] = vr + (255 - vr) * lift;
      o[1] = vg + (255 - vg) * lift;
      o[2] = vb + (255 - vb) * lift;
    });
  },

  spatter: (img, p, env) => {
    const radius = num(p, "sprayRadius", 10);
    const smoothness = num(p, "smoothness", 5);
    const { dx, dy } = sprayOffsets(img.W, img.H, env, radius * 0.6, smoothness);
    return blurImg(displace(img, dx, dy), smoothness * 0.08 * env.k);
  },

  sprayedStrokes: (img, p, env) => {
    const len = num(p, "strokeLength", 12);
    const radius = num(p, "sprayRadius", 7);
    const angle = DIRECTION_ANGLE[str(p, "direction", "rightDiagonal")] ?? 45;
    const { dx, dy } = sprayOffsets(img.W, img.H, env, radius * 0.5, 3);
    const sprayed = displace(img, dx, dy);
    const out = motionImg(sprayed, angle, len * 0.9 * env.k);
    const tex = strokeField(img.W, img.H, env, angle, Math.max(2, len), env.seed + 6, 2);
    return perPixel(out, (r, g, b, i, o) => {
      const d = (tex[i] - 0.5) * 36;
      o[0] = r + d;
      o[1] = g + d;
      o[2] = b + d;
    }, sprayed.a);
  },

  sumiE: (img, p, env) => {
    const width = num(p, "strokeWidth", 10);
    const pressure = num(p, "strokePressure", 2) / 15;
    const contrast = num(p, "contrast", 16) / 40;
    const L = lumOf(img);
    const wet = blur(L, img.W, img.H, width * 0.35 * env.k);
    const sm = motionImg(img, 45, width * 0.5 * env.k);
    return perPixel(sm, (r, g, b, i, o) => {
      // Black ink soaks outwards from the dark areas.
      const darkness = 1 - Math.min(L[i], wet[i]) / 255;
      const ink = clamp((darkness - 0.5) * (1.2 + contrast * 2.4) + 0.15 + pressure * 0.3, 0, 1);
      o[0] = r * (1 - ink * 0.85);
      o[1] = g * (1 - ink * 0.85);
      o[2] = b * (1 - ink * 0.85);
    });
  },
};

/** Random offsets within `radius` document px, smoothed — the spray of Spatter and Sprayed Strokes. */
const sprayOffsets = (W: number, H: number, env: Env, radius: number, smoothness: number) => {
  let nx = grainField(W, H, env, env.seed + 21);
  let ny = grainField(W, H, env, env.seed + 22);
  const sigma = smoothness * 0.12 * env.k;
  if (sigma >= 0.1) {
    nx = standardize(blur(nx, W, H, sigma), 0.3);
    ny = standardize(blur(ny, W, H, sigma), 0.3);
  }
  const R = radius * env.k;
  const dx = new Float32Array(W * H);
  const dy = new Float32Array(W * H);
  for (let i = 0; i < dx.length; i += 1) {
    dx[i] = clamp((nx[i] - 0.5) * 2, -1, 1) * R;
    dy[i] = clamp((ny[i] - 0.5) * 2, -1, 1) * R;
  }
  return { dx, dy };
};

const DISTORT: Partial<Record<GalleryFilterId, FilterFn>> = {
  diffuseGlow: (img, p, env) => {
    const grain = num(p, "graininess", 6) / 10;
    const amount = num(p, "glowAmount", 10) / 20;
    const clear = num(p, "clearAmount", 15) / 20;
    const L = lumOf(img);
    const t = 255 * (0.25 + clear * 0.65);
    const gm = blur(
      L.map((v) => clamp((v - t) / Math.max(1, 255 - t), 0, 1)),
      img.W,
      img.H,
      3 * env.k
    );
    const g = grainField(img.W, img.H, env, env.seed);
    return perPixel(img, (r, gg, b, i, o) => {
      const glow = clamp(gm[i] * amount * 1.6, 0, 1);
      const speck = g[i] < grain * 0.25 * clamp(glow * 2.5 + 0.08, 0, 1) ? 1 : 0;
      const w = clamp(glow + speck * 0.6, 0, 1);
      o[0] = mix(r, env.bg[0], w);
      o[1] = mix(gg, env.bg[1], w);
      o[2] = mix(b, env.bg[2], w);
    });
  },

  glass: (img, p, env) => {
    const distortion = num(p, "distortion", 5);
    const smoothness = num(p, "smoothness", 3);
    const { W, H } = img;
    let h = textureField(W, H, env, str(p, "texture", "frosted"), num(p, "scaling", 100), bool(p, "invert"));
    h = blur(h, W, H, smoothness * 0.25 * env.k);
    const g = sobel(h, W, H);
    const amt = distortion * 2.2 * env.k * env.k;
    const dx = g.gx.map((v) => v * amt * 4);
    const dy = g.gy.map((v) => v * amt * 4);
    return displace(img, dx, dy);
  },

  oceanRipple: (img, p, env) => {
    const size = num(p, "rippleSize", 9);
    const mag = num(p, "rippleMagnitude", 9);
    const { W, H } = img;
    const cell = 1.5 + size * 1.1;
    const nx = noiseField(W, H, env, cell, env.seed + 41, 2);
    const ny = noiseField(W, H, env, cell, env.seed + 42, 2);
    const amt = mag * 0.9 * env.k;
    const dx = nx.map((v) => (v - 0.5) * 2 * amt);
    const dy = ny.map((v) => (v - 0.5) * 2 * amt);
    return displace(img, dx, dy);
  },
};

const SKETCH: Partial<Record<GalleryFilterId, FilterFn>> = {
  basRelief: (img, p, env) => {
    const detail = num(p, "detail", 13);
    const smoothness = num(p, "smoothness", 3);
    const L = lumOf(img);
    const h = blur(L, img.W, img.H, (0.5 + smoothness * 0.45 + (15 - detail) * 0.12) * env.k);
    const sh = shade(h, img.W, img.H, env.k, str(p, "light", "bottom"), 0.012 + detail * 0.0016);
    return duo(img, env, (i) => 0.3 + (h[i] / 255) * 0.4 + sh[i]);
  },

  chalkCharcoal: (img, p, env) => {
    const charcoal = num(p, "charcoalArea", 6) / 20;
    const chalk = num(p, "chalkArea", 6) / 20;
    const pressure = num(p, "strokePressure", 1) / 5;
    const L = lumOf(img);
    const sA = strokeField(img.W, img.H, env, 45, 7, env.seed, 1);
    const sB = strokeField(img.W, img.H, env, 135, 7, env.seed + 1, 1);
    const g = grainField(img.W, img.H, env, env.seed + 2);
    return duo(img, env, (i) => {
      const l = L[i] / 255;
      const coal = smooth(0.2 + charcoal * 0.5, 0.05 + charcoal * 0.3, l) * clamp(0.55 + pressure * 0.5 + (sA[i] - 0.5) * 2.2, 0, 1);
      const chk = smooth(0.8 - chalk * 0.5, 0.95 - chalk * 0.3, l) * clamp(0.5 + pressure * 0.5 + (sB[i] - 0.5) * 1.6 + (g[i] - 0.5) * 0.5, 0, 1);
      return 0.5 - coal * 0.5 + chk * 0.5;
    });
  },

  charcoal: (img, p, env) => {
    const thick = num(p, "thickness", 1);
    const detail = num(p, "detail", 5);
    const balance = (num(p, "balance", 50) - 50) / 100;
    const L = lumOf(img);
    let e = sobel(blur(L, img.W, img.H, (0.6 + (5 - detail) * 0.45) * env.k), img.W, img.H).mag;
    e = blur(e, img.W, img.H, thick * 0.5 * env.k);
    const s = strokeField(img.W, img.H, env, 45, 6 + thick * 2, env.seed, thick);
    return duo(img, env, (i) => {
      const d = clamp(1 - L[i] / 255 + balance, 0, 1);
      // Posterised: solid dark, stroked midtones, bare paper.
      const ink = clamp((e[i] / 255) * 2.8 + smooth(0.45, 0.75, d) * 0.85 + smooth(0.25, 0.5, d) * (s[i] - 0.3) * 1.2, 0, 1);
      return 1 - ink;
    });
  },

  chrome: (img, p, env) => {
    const detail = num(p, "detail", 4);
    const smoothness = num(p, "smoothness", 7);
    const L = lumOf(img);
    const h = blur(L, img.W, img.H, (0.8 + smoothness * 0.55 + (10 - detail) * 0.25) * env.k);
    const sh = shade(h, img.W, img.H, env.k, "topLeft", 0.02);
    const bands = 1.5 + detail * 0.25;
    return perPixel(img, (_r, _g, _b, i, o) => {
      const v = 127.5 - 127.5 * Math.cos((h[i] / 255) * Math.PI * 2 * bands) + sh[i] * 160;
      o[0] = v;
      o[1] = v;
      o[2] = v;
    });
  },

  conteCrayon: (img, p, env) => {
    const fgL = num(p, "foregroundLevel", 11) / 15;
    const bgL = num(p, "backgroundLevel", 7) / 15;
    const L = lumOf(img);
    const s = strokeField(img.W, img.H, env, 45, 6, env.seed, 2);
    const toned = duo(img, env, (i) => {
      const l = L[i] / 255;
      const dark = smooth(0.65, 0.15, l) * fgL * 1.1;
      const light = smooth(0.4, 0.9, l) * bgL * 1.2;
      return clamp(0.5 - dark * 0.5 + light * 0.5 + (s[i] - 0.5) * 0.35, 0, 1);
    });
    return texturize(toned, env, p, 1.2);
  },

  graphicPen: (img, p, env) => {
    const len = num(p, "strokeLength", 15);
    const balance = (num(p, "balance", 50) - 50) / 100;
    const angle = DIRECTION_ANGLE[str(p, "direction", "rightDiagonal")] ?? 45;
    const L = lumOf(img);
    const s = strokeField(img.W, img.H, env, angle, len * 1.1, env.seed, 1);
    return duo(img, env, (i) => {
      const d = 1 - L[i] / 255 + balance;
      const t = s[i] + (0.5 - d) * 0.9;
      return smooth(0.42, 0.58, t);
    });
  },

  halftonePattern: (img, p, env) => {
    const size = num(p, "size", 1);
    const contrast = num(p, "contrast", 5);
    const pattern = str(p, "pattern", "dot");
    const period = 3 + size * 1.6;
    const L = lumOf(img);
    const cx = (img.W - 2 * env.pad) / env.k / 2;
    const cy = (img.H - 2 * env.pad) / env.k / 2;
    const gain = 1 + contrast / 8;
    return duo(img, env, (i) => {
      const x = i % img.W;
      const y = (i - x) / img.W;
      const u = docU(x, env);
      const v = docU(y, env);
      const screen =
        pattern === "line"
          ? 0.5 + 0.5 * Math.cos((2 * Math.PI * v) / period)
          : pattern === "circle"
            ? 0.5 + 0.5 * Math.cos((2 * Math.PI * Math.hypot(u - cx, v - cy)) / period)
            : 0.5 + 0.25 * (Math.cos((2 * Math.PI * u) / period) + Math.cos((2 * Math.PI * v) / period));
      const l = clamp((L[i] / 255 - 0.5) * gain + 0.5, 0, 1);
      const aa = Math.max(0.04, 0.6 / (period * env.k));
      return smooth(screen - aa, screen + aa, l);
    });
  },

  notePaper: (img, p, env) => {
    const balance = (num(p, "imageBalance", 25) / 50) * 255;
    const graininess = num(p, "graininess", 10) / 20;
    const relief = num(p, "relief", 11) / 25;
    const { W, H } = img;
    const L = lumOf(img);
    const m = blur(
      L.map((v) => (v < balance ? 1 : 0)),
      W,
      H,
      0.8 * env.k
    );
    const g = noiseField(W, H, env, 1.2, env.seed + 3, 2);
    const h = new Float32Array(W * H);
    for (let i = 0; i < h.length; i += 1) h[i] = (1 - m[i]) * 0.8 + (g[i] - 0.5) * graininess * 0.6;
    const sh = shade(h, W, H, env.k, "topLeft", relief * 0.9);
    return duo(img, env, (i) => mix(0.82, 0.25, m[i]) + sh[i]);
  },

  photocopy: (img, p, env) => {
    const detail = num(p, "detail", 7);
    const darkness = num(p, "darkness", 8);
    const L = lumOf(img);
    const s1 = (0.5 + (24 - detail) * 0.06) * env.k;
    const b1 = blur(L, img.W, img.H, s1);
    const b2 = blur(L, img.W, img.H, s1 * 4 + 2 * env.k);
    return duo(img, env, (i) => {
      // Dark against its surroundings copies; flat areas wash out.
      const dog = (b2[i] - b1[i]) / 255;
      const ink = clamp(dog * (2 + darkness * 0.45) * 4, 0, 1);
      return 1 - Math.max(ink, smooth(40, 8, L[i]) * (darkness / 50));
    });
  },

  plaster: (img, p, env) => {
    const balance = (num(p, "imageBalance", 20) / 50) * 255;
    const smoothness = num(p, "smoothness", 2);
    const { W, H } = img;
    const L = blur(lumOf(img), W, H, smoothness * 0.45 * env.k);
    const m = L.map((v) => clamp((balance - v) / 30 + 0.5, 0, 1));
    const h = blur(m, W, H, (1.2 + smoothness * 0.4) * env.k);
    const sh = shade(h, W, H, env.k, str(p, "light", "top"), 2.2);
    return duo(img, env, (i) => 0.6 - h[i] * 0.3 + sh[i]);
  },

  reticulation: (img, p, env) => {
    const density = num(p, "density", 12) / 50;
    const fgL = num(p, "foregroundLevel", 40) / 50;
    const bgL = num(p, "backgroundLevel", 5) / 50;
    const L = lumOf(img);
    const n = standardize(blur(grainField(img.W, img.H, env, env.seed), img.W, img.H, 0.7 * env.k), 0.28);
    return duo(img, env, (i) => {
      const l = L[i] / 255;
      const t = l + (n[i] - 0.5) * (0.5 + density * 1.2);
      // Clumps of emulsion take the ink; between them the paper shows, lightly grained.
      const clump = smooth(0.56, 0.44, t);
      return mix(l + (1 - l) * bgL, l * (1 - fgL) * 0.5, clump);
    });
  },

  stamp: (img, p, env) => {
    const balance = (num(p, "balance", 25) / 50) * 255;
    const smoothness = num(p, "smoothness", 5);
    const L = blur(lumOf(img), img.W, img.H, smoothness * 0.3 * env.k);
    const edge = Math.max(2, 4 / Math.max(env.k, 0.25));
    return duo(img, env, (i) => clamp((L[i] - balance) / edge + 0.5, 0, 1));
  },

  tornEdges: (img, p, env) => {
    const balance = (num(p, "imageBalance", 25) / 50) * 255;
    const smoothness = num(p, "smoothness", 11);
    const contrast = num(p, "contrast", 17);
    const L = blur(lumOf(img), img.W, img.H, 0.6 * env.k);
    const n = noiseField(img.W, img.H, env, 2 + smoothness * 0.25, env.seed + 9, 3);
    const rag = (16 - smoothness) * 9 + 20;
    return duo(img, env, (i) => clamp(((L[i] + (n[i] - 0.5) * rag - balance) * contrast) / 120 + 0.5, 0, 1));
  },

  waterPaper: (img, p, env) => {
    const len = num(p, "fiberLength", 15);
    const brightness = num(p, "brightness", 60) / 60;
    const contrast = num(p, "contrast", 80) / 80;
    const { W, H } = img;
    const g = grainField(W, H, env, env.seed);
    const f1 = motion(g, W, H, 0, len * 0.5 * env.k);
    const f2 = motion(g, W, H, 90, len * 0.5 * env.k);
    const fibres = standardize(new Float32Array(f1.map((v, i) => Math.max(v, f2[i]))), 0.22);
    const dx = fibres.map((v) => (v - 0.5) * 3 * env.k);
    const dy = fibres.map((v, i) => (f2[i] - f1[i]) * 6 * env.k + (v - 0.5));
    const wet = blurImg(displace(img, dx, dy), 1.1 * env.k);
    return perPixel(wet, (r, gg, b, i, o) => {
      const fib = (fibres[i] - 0.5) * 34;
      o[0] = (r * brightness - 128) * contrast + 128 + fib;
      o[1] = (gg * brightness - 128) * contrast + 128 + fib;
      o[2] = (b * brightness - 128) * contrast + 128 + fib;
    });
  },
};

const STYLIZE: Partial<Record<GalleryFilterId, FilterFn>> = {
  glowingEdges: (img, p, env) => {
    const width = num(p, "edgeWidth", 2);
    const bright = num(p, "edgeBrightness", 6);
    const smoothness = num(p, "smoothness", 5);
    const sm = blurImg(img, smoothness * 0.18 * env.k);
    const out = like(img);
    const gain = 0.6 + bright * 0.35;
    const ic = chans(sm);
    const oc = chans(out);
    for (let c = 0; c < 3; c += 1) {
      let e = sobel(ic[c], img.W, img.H).mag;
      if (width > 1) e = blur(e, img.W, img.H, (width - 1) * 0.4 * env.k).map((v) => v * (1 + (width - 1) * 0.25));
      for (let i = 0; i < e.length; i += 1) oc[c][i] = clamp255(e[i] * gain * 1.4);
    }
    return out;
  },
};

const TEXTURE: Partial<Record<GalleryFilterId, FilterFn>> = {
  craquelure: (img, p, env) => {
    const spacing = num(p, "crackSpacing", 15);
    const depth = num(p, "crackDepth", 6);
    const bright = num(p, "crackBrightness", 9);
    const { W, H } = img;
    const cells = voronoi(W, H, env, spacing * 1.4, env.seed + 13);
    const crackW = 0.6 + depth * 0.12;
    const h = new Float32Array(W * H);
    for (let i = 0; i < h.length; i += 1) {
      const crack = smooth(crackW, 0, cells.d2[i] - cells.d1[i]);
      // Each plate domes a little towards its middle.
      h[i] = (1 - crack) * (0.75 + 0.25 * (1 - clamp(cells.d1[i] / (spacing * 0.9), 0, 1)));
    }
    const sh = shade(h, W, H, env.k, "topLeft", 0.25 + depth * 0.12);
    return perPixel(img, (r, g, b, i, o) => {
      const crack = 1 - h[i] / 0.75;
      const dk = clamp(crack, 0, 1) * (10 - bright) * 0.09;
      const lift = sh[i] * 140;
      o[0] = r * (1 - dk) + lift;
      o[1] = g * (1 - dk) + lift;
      o[2] = b * (1 - dk) + lift;
    });
  },

  grain: (img, p, env) => {
    const intensity = num(p, "intensity", 40) / 100;
    const contrast = num(p, "contrast", 50) / 50;
    const type = str(p, "grainType", "regular");
    const { W, H } = img;
    let n = grainField(W, H, env, env.seed);
    if (type === "soft") n = standardize(blur(n, W, H, 0.8 * env.k), 0.25);
    else if (type === "clumped") n = standardize(blur(n, W, H, 1.3 * env.k), 0.3);
    else if (type === "enlarged") n = noiseField(W, H, env, 2.5, env.seed, 1).map((v) => (v > 0.5 ? 0.5 + (v - 0.5) * 2 : 0.5 - (0.5 - v) * 2));
    else if (type === "horizontal") n = standardize(motion(n, W, H, 0, 16 * env.k), 0.3);
    else if (type === "vertical") n = standardize(motion(n, W, H, 90, 16 * env.k), 0.3);
    const L = lumOf(img);
    if (type === "stippled") return duo(img, env, (i) => (L[i] / 255 > mix(0.5, n[i], intensity) ? 1 : 0));
    return perPixel(img, (r, g, b, i, o) => {
      let rr = r;
      let gg = g;
      let bb = b;
      if (type === "sprinkles") {
        if (n[i] < intensity * 0.12) [rr, gg, bb] = env.bg;
      } else if (type === "speckle") {
        if (n[i] < intensity * 0.12) [rr, gg, bb] = [r * 0.2, g * 0.2, b * 0.2];
      } else {
        const d = (n[i] - 0.5) * intensity * (type === "contrasty" ? 360 : 200);
        rr += d;
        gg += d;
        bb += d;
      }
      const c = type === "contrasty" ? contrast * 1.6 : contrast;
      o[0] = (rr - 128) * c + 128;
      o[1] = (gg - 128) * c + 128;
      o[2] = (bb - 128) * c + 128;
    });
  },

  mosaicTiles: (img, p, env) => {
    const size = num(p, "tileSize", 12);
    const grout = num(p, "groutWidth", 3);
    const lighten = num(p, "lightenGrout", 9) / 10;
    const { W, H } = img;
    const wobble = size * 0.12;
    const h = new Float32Array(W * H);
    const isGrout = new Float32Array(W * H);
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const u0 = docU(x, env);
        const v0 = docU(y, env);
        // Hand-laid: the grid wanders a little.
        const u = u0 + (vnoise(u0 / (size * 2), v0 / (size * 2), env.seed) - 0.5) * wobble * 2;
        const v = v0 + (vnoise(u0 / (size * 2), v0 / (size * 2), env.seed + 1) - 0.5) * wobble * 2;
        const fu = frac(u / size) * size;
        const fv = frac(v / size) * size;
        const edge = Math.min(fu, size - fu, fv, size - fv);
        const i = y * W + x;
        isGrout[i] = smooth(grout * 0.5 + 0.4, grout * 0.5 - 0.4, edge);
        h[i] = (1 - isGrout[i]) * (0.6 + 0.4 * smooth(0, Math.max(1, size * 0.25), edge - grout * 0.5));
      }
    }
    const sh = shade(h, W, H, env.k, "topLeft", 0.9);
    const tile = (v: number, i: number) => mix(v + sh[i] * 120, v * 0.45 + (255 - v * 0.45) * lighten * 0.55, isGrout[i]);
    return perPixel(img, (r, g, b, i, o) => {
      o[0] = tile(r, i);
      o[1] = tile(g, i);
      o[2] = tile(b, i);
    });
  },

  patchwork: (img, p, env) => {
    const sq = 2 + num(p, "squareSize", 4) * 1.6;
    const relief = num(p, "relief", 8) / 25;
    const { W, H } = img;
    const id = new Int32Array(W * H);
    const h = new Float32Array(W * H);
    const gx0 = Math.floor(docU(0, env) / sq) - 1;
    const cols = Math.ceil(docU(W, env) / sq) - gx0 + 2;
    let count = 0;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W; x += 1) {
        const u = docU(x, env);
        const v = docU(y, env);
        const ci = Math.floor(u / sq);
        const cj = Math.floor(v / sq);
        const i = y * W + x;
        id[i] = (cj - gx0) * cols + (ci - gx0);
        count = Math.max(count, id[i] + 1);
        const fu = frac(u / sq) * sq;
        const fv = frac(v / sq) * sq;
        const edge = Math.min(fu, sq - fu, fv, sq - fv);
        // Each patch sits at its own height.
        h[i] = (0.3 + hash2(ci, cj, env.seed) * 0.7) * smooth(0, 1.2, edge);
      }
    }
    const flat = cellMeans(img, id, count);
    const sh = shade(h, W, H, env.k, "topLeft", relief * 1.4);
    return perPixel(flat, (r, g, b, i, o) => {
      o[0] = r + sh[i] * 180;
      o[1] = g + sh[i] * 180;
      o[2] = b + sh[i] * 180;
    });
  },

  stainedGlass: (img, p, env) => {
    const size = num(p, "cellSize", 10);
    const border = num(p, "borderThickness", 4);
    const light = num(p, "lightIntensity", 3) / 10;
    const { W, H } = img;
    const cells = voronoi(W, H, env, size * 1.6, env.seed + 17);
    const flat = cellMeans(img, cells.id, cells.cx.length);
    const cx = (W - 2 * env.pad) / 2 + env.pad;
    const cy = (H - 2 * env.pad) / 2 + env.pad;
    const R = Math.max(W, H) * 0.6;
    const lw = border * 0.35;
    return perPixel(flat, (r, g, b, i, o) => {
      const x = i % W;
      const y = (i - x) / W;
      const lead = smooth(lw + 0.5, lw - 0.5, cells.d2[i] - cells.d1[i]);
      // Lit from behind, brightest in the middle.
      const glow = light * Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (R * R)) * 0.9;
      o[0] = mix(r + (255 - r) * glow, env.fg[0], lead);
      o[1] = mix(g + (255 - g) * glow, env.fg[1], lead);
      o[2] = mix(b + (255 - b) * glow, env.fg[2], lead);
    });
  },

  texturizer: (img, p, env) => texturize(img, env, p, 1),
};

const FILTERS: Partial<Record<GalleryFilterId, FilterFn>> = { ...ARTISTIC, ...BRUSH, ...DISTORT, ...SKETCH, ...STYLIZE, ...TEXTURE };

export const hexRgb = (hex: string): Rgb => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return [0, 0, 0];
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};

/** Is there an implementation for this filter? (All 47 have one.) */
export const hasGalleryFilter = (id: GalleryFilterId) => !!FILTERS[id];

/**
 * Run one Filter Gallery filter. `env.k` is buffer pixels per document
 * pixel. Transparency is kept, except where a filter moves pixels (Glass,
 * Ocean Ripple, Spatter, …), which moves it with them.
 */
export const runGalleryFilter = (px: Pixels, id: GalleryFilterId, params: GalleryParams, env: Env): Pixels => {
  const fn = FILTERS[id];
  if (!fn || px.width === 0 || px.height === 0) return px;
  const safe: Env = { ...env, k: Math.max(0.05, env.k) };
  return toPixels(fn(fromPixels(px), params, safe));
};
