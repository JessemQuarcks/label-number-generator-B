/**
 * The Spot Healing Brush, without a server.
 *
 * A healed spot is made in two steps, as healing is in Photoshop:
 *
 * 1. Find pixels to put in (the "candidate"): rebuilt from patches around
 *    the spot (Content-Aware, the same patch synthesis as Edit ▸ Fill),
 *    woven from the pixels around it (Create Texture), or copied from the
 *    nearby patch whose surroundings best match the spot's (Proximity Match).
 * 2. Heal it in: the difference between the picture and the candidate along
 *    the spot's edge is spread smoothly across the spot (a membrane — the
 *    solution of Laplace's equation, which is what Poisson image editing
 *    does). The candidate keeps its texture and takes on the tone and
 *    colour of where it lands. Diffusion decides how much of the
 *    candidate's fine detail survives.
 *
 * Everything works on a small region around the spot, in plain JavaScript,
 * so it runs the same in tests and every browser.
 */
import type { Rgba } from "../fill/blend";
import type { ContentAwareSettings } from "../fill/settings";
import type { Bounds, Grid } from "../fill/engine";
import { contentAwareToFill, planContentAware } from "../fill/engine";
import type { ContentAwareInput } from "../fill/contentAware";
// The runner is small; it loads the synthesis engine itself, in a worker where there is one.
import { runContentAware as runInWorker } from "../fill/contentAwareRunner";
import type { HealType } from "./settings";
import { DIFFUSION_MAX, DIFFUSION_MIN } from "./settings";
import { IDENTITY } from "./clone";

/* ---------- masks ---------- */

/** 1 where coverage is above `threshold`. */
export const holeOf = (cov: Uint8ClampedArray, threshold = 0): Uint8Array => Uint8Array.from(cov, (v) => (v > threshold ? 1 : 0));

/** Grow a 0/1 mask by `r` pixels (a square neighbourhood, done as two 1-D passes). */
export const dilate = (mask: Uint8Array, w: number, h: number, r: number): Uint8Array => {
  if (r <= 0) return Uint8Array.from(mask);
  const tmp = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    // Distance to the last set pixel, left to right and back.
    let last = -Infinity;
    for (let x = 0; x < w; x += 1) {
      if (mask[y * w + x]) last = x;
      if (x - last <= r) tmp[y * w + x] = 1;
    }
    last = Infinity;
    for (let x = w - 1; x >= 0; x -= 1) {
      if (mask[y * w + x]) last = x;
      if (last - x <= r) tmp[y * w + x] = 1;
    }
  }
  const out = new Uint8Array(w * h);
  for (let x = 0; x < w; x += 1) {
    let last = -Infinity;
    for (let y = 0; y < h; y += 1) {
      if (tmp[y * w + x]) last = y;
      if (y - last <= r) out[y * w + x] = 1;
    }
    last = Infinity;
    for (let y = h - 1; y >= 0; y -= 1) {
      if (tmp[y * w + x]) last = y;
      if (last - y <= r) out[y * w + x] = 1;
    }
  }
  return out;
};

/** The box around every set pixel (x1/y1 exclusive), or null. */
export const maskBounds = (mask: ArrayLike<number>, w: number, h: number): Bounds | null => {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!mask[y * w + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
};

/* ---------- the membrane ---------- */

/**
 * Solve Laplace's equation inside `hole`, with `g` (4 channels per pixel)
 * as the fixed value everywhere else. Returns u: g outside the hole, the
 * smoothest surface meeting it inside. The picture's border is a free edge.
 *
 * Coarse to fine: a half-size solution starts the full-size one off, so
 * large spots converge in a few dozen sweeps rather than thousands.
 */
export const membrane = (g: Float32Array, hole: Uint8Array, w: number, h: number, depth = 0): Float32Array => {
  const u = Float32Array.from(g);
  const idx: number[] = [];
  for (let i = 0; i < hole.length; i += 1) if (hole[i]) idx.push(i);
  if (idx.length === 0) return u;

  let coarse = false;
  if (idx.length > 256 && w >= 8 && h >= 8 && depth < 10) {
    const w2 = Math.ceil(w / 2);
    const h2 = Math.ceil(h / 2);
    const g2 = new Float32Array(w2 * h2 * 4);
    const hole2 = new Uint8Array(w2 * h2);
    for (let y2 = 0; y2 < h2; y2 += 1) {
      for (let x2 = 0; x2 < w2; x2 += 1) {
        let n = 0;
        let all = true;
        const acc = [0, 0, 0, 0];
        for (let dy = 0; dy < 2; dy += 1) {
          for (let dx = 0; dx < 2; dx += 1) {
            const x = x2 * 2 + dx;
            const y = y2 * 2 + dy;
            if (x >= w || y >= h) continue;
            const i = y * w + x;
            if (hole[i]) continue;
            all = false;
            for (let c = 0; c < 4; c += 1) acc[c] += g[i * 4 + c];
            n += 1;
          }
        }
        const o = y2 * w2 + x2;
        if (all) hole2[o] = 1;
        else for (let c = 0; c < 4; c += 1) g2[o * 4 + c] = acc[c] / n;
      }
    }
    const u2 = membrane(g2, hole2, w2, h2, depth + 1);
    for (const i of idx) {
      const x = i % w;
      const y = (i - x) / w;
      // Bilinear from the half-size solution.
      const fx = Math.min(w2 - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
      const fy = Math.min(h2 - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const ax = Math.floor(fx);
      const ay = Math.floor(fy);
      const bx = Math.min(w2 - 1, ax + 1);
      const by = Math.min(h2 - 1, ay + 1);
      const tx = fx - ax;
      const ty = fy - ay;
      for (let c = 0; c < 4; c += 1) {
        u[i * 4 + c] =
          u2[(ay * w2 + ax) * 4 + c] * (1 - tx) * (1 - ty) +
          u2[(ay * w2 + bx) * 4 + c] * tx * (1 - ty) +
          u2[(by * w2 + ax) * 4 + c] * (1 - tx) * ty +
          u2[(by * w2 + bx) * 4 + c] * tx * ty;
      }
    }
    coarse = true;
  } else {
    // Start from the mean of the edge.
    const acc = [0, 0, 0, 0];
    let n = 0;
    for (const i of idx) {
      const x = i % w;
      const y = (i - x) / w;
      const near = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of near) {
        if (j < 0 || hole[j]) continue;
        for (let c = 0; c < 4; c += 1) acc[c] += g[j * 4 + c];
        n += 1;
      }
    }
    if (n) for (const i of idx) for (let c = 0; c < 4; c += 1) u[i * 4 + c] = acc[c] / n;
  }

  // Successive over-relaxation.
  const omega = 1.85;
  const sweeps = coarse ? 60 : Math.min(2000, 40 + idx.length * 2);
  const sum = [0, 0, 0, 0];
  for (let s = 0; s < sweeps; s += 1) {
    let change = 0;
    for (const i of idx) {
      const x = i % w;
      const y = (i - x) / w;
      let n = 0;
      sum[0] = sum[1] = sum[2] = sum[3] = 0;
      if (x > 0) {
        const j = (i - 1) * 4;
        sum[0] += u[j];
        sum[1] += u[j + 1];
        sum[2] += u[j + 2];
        sum[3] += u[j + 3];
        n += 1;
      }
      if (x < w - 1) {
        const j = (i + 1) * 4;
        sum[0] += u[j];
        sum[1] += u[j + 1];
        sum[2] += u[j + 2];
        sum[3] += u[j + 3];
        n += 1;
      }
      if (y > 0) {
        const j = (i - w) * 4;
        sum[0] += u[j];
        sum[1] += u[j + 1];
        sum[2] += u[j + 2];
        sum[3] += u[j + 3];
        n += 1;
      }
      if (y < h - 1) {
        const j = (i + w) * 4;
        sum[0] += u[j];
        sum[1] += u[j + 1];
        sum[2] += u[j + 2];
        sum[3] += u[j + 3];
        n += 1;
      }
      if (!n) continue;
      for (let c = 0; c < 4; c += 1) {
        const k = i * 4 + c;
        const next = u[k] + omega * (sum[c] / n - u[k]);
        change = Math.max(change, Math.abs(next - u[k]));
        u[k] = next;
      }
    }
    if (change < 0.02) break;
  }
  return u;
};

/* ---------- finding pixels to put in ---------- */

/** Pixels to heal in: RGBA floats where `defined` is set. */
export interface Candidate {
  px: Float32Array;
  defined: Uint8Array;
}

const toFloat = (img: Rgba) => Float32Array.from(img.data);

/**
 * Proximity Match: the shift (dx, dy) to the nearby patch whose
 * surroundings best match the spot's own surroundings. Null when no shifted
 * copy of the spot fits in the picture clear of it.
 */
export const proximityOffset = (img: Rgba, hole: Uint8Array): { dx: number; dy: number } | null => {
  const { width: w, height: h, data } = img;
  const b = maskBounds(hole, w, h);
  if (!b) return null;
  const extent = Math.max(b.x1 - b.x0, b.y1 - b.y0);
  const RING = 3;
  const band = dilate(hole, w, h, RING);
  const bandIdx: number[] = [];
  const ringIdx: number[] = [];
  for (let i = 0; i < band.length; i += 1) {
    if (!band[i]) continue;
    bandIdx.push(i);
    if (!hole[i]) ringIdx.push(i);
  }
  // Long edges are sampled: a few thousand pixels say enough.
  const ringStep = Math.max(1, Math.floor(ringIdx.length / 3000));
  const bandStep = Math.max(1, Math.floor(bandIdx.length / 20000));
  const bb = maskBounds(band, w, h) as Bounds;

  let best: { dx: number; dy: number } | null = null;
  let bestScore = Infinity;
  const distances = [0.7, 1, 1.3, 1.7, 2.2].map((k) => Math.max(RING + 2, Math.round(extent * k + RING)));
  const ANGLES = 24;
  for (const dist of distances) {
    for (let a = 0; a < ANGLES; a += 1) {
      const t = (a / ANGLES) * Math.PI * 2;
      const dx = Math.round(Math.cos(t) * dist);
      const dy = Math.round(Math.sin(t) * dist);
      // The shifted band must lie inside the picture…
      if (bb.x0 + dx < 0 || bb.y0 + dy < 0 || bb.x1 + dx > w || bb.y1 + dy > h) continue;
      // …and clear of the spot.
      let clear = true;
      for (let k = 0; k < bandIdx.length; k += bandStep) {
        if (hole[bandIdx[k] + dy * w + dx]) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
      let ssd = 0;
      let n = 0;
      for (let k = 0; k < ringIdx.length; k += ringStep) {
        const i = ringIdx[k] * 4;
        const j = (ringIdx[k] + dy * w + dx) * 4;
        for (let c = 0; c < 4; c += 1) {
          const d = data[i + c] - data[j + c];
          ssd += d * d;
        }
        n += 1;
      }
      // Nearer patches win ties: what is close by is usually most alike.
      const score = (n ? ssd / n : 0) * (1 + (0.08 * dist) / Math.max(1, extent)) + dist * 1e-3;
      if (score < bestScore) {
        bestScore = score;
        best = { dx, dy };
      }
    }
  }
  return best;
};

/** Proximity Match: the best nearby patch, shifted over the spot and its edge. */
export const proximityCandidate = (img: Rgba, hole: Uint8Array): Candidate | null => {
  const off = proximityOffset(img, hole);
  if (!off) return null;
  const { width: w, height: h, data } = img;
  const band = dilate(hole, w, h, 2);
  const px = new Float32Array(w * h * 4);
  const shift = (off.dy * w + off.dx) * 4;
  for (let i = 0; i < band.length; i += 1) {
    if (!band[i]) continue;
    for (let c = 0; c < 4; c += 1) px[i * 4 + c] = data[i * 4 + c + shift];
  }
  return { px, defined: band };
};

const xorshift = (seed: number) => {
  let s = seed >>> 0 || 0x2545f491;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
};

/**
 * Create Texture: the spot is tiled with small blocks taken from around it,
 * each chosen to agree with the blocks already laid and with the picture at
 * the spot's edge, and blended into its neighbours where they overlap
 * (image quilting). The result has the surroundings' grain, not their shapes.
 */
export const textureCandidate = (img: Rgba, hole: Uint8Array, seed = 1): Candidate | null => {
  const { width: w, height: h, data } = img;
  const hb = maskBounds(hole, w, h);
  if (!hb) return null;
  const extent = Math.max(hb.x1 - hb.x0, hb.y1 - hb.y0);
  const B = Math.min(16, Math.max(4, Math.round(extent / 3)));
  const O = Math.max(1, Math.round(B / 3));
  const band = dilate(hole, w, h, 2);
  const bb = maskBounds(band, w, h) as Bounds;

  // Summed-area table of the hole, to find blocks clear of it quickly.
  const sat = new Int32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let row = 0;
    for (let x = 0; x < w; x += 1) {
      row += hole[y * w + x];
      sat[(y + 1) * (w + 1) + x + 1] = sat[y * (w + 1) + x + 1] + row;
    }
  }
  const holeIn = (x: number, y: number, s: number) =>
    sat[(y + s) * (w + 1) + x + s] - sat[y * (w + 1) + x + s] - sat[(y + s) * (w + 1) + x] + sat[y * (w + 1) + x];
  const sources: number[] = [];
  const step = Math.max(1, Math.floor(B / 3));
  for (let y = 0; y + B <= h; y += step) for (let x = 0; x + B <= w; x += step) if (holeIn(x, y, B) === 0) sources.push(y * w + x);
  if (sources.length === 0) return null;

  const rand = xorshift(seed);
  const px = new Float32Array(w * h * 4);
  const written = new Uint8Array(w * h);
  const TRIES = Math.min(40, sources.length);
  const stride = B - O;
  for (let by = bb.y0; by < bb.y1; by += stride) {
    for (let bx = bb.x0; bx < bb.x1; bx += stride) {
      // Pick the source block that best agrees with what is already there.
      let best = sources[0];
      let bestCost = Infinity;
      for (let t = 0; t < TRIES; t += 1) {
        const s = sources[Math.floor(rand() * sources.length)];
        const sx = s % w;
        const sy = (s - sx) / w;
        let cost = 0;
        let n = 0;
        for (let ly = 0; ly < B; ly += 1) {
          const y = by + ly;
          if (y >= h) break;
          for (let lx = 0; lx < B; lx += 1) {
            const x = bx + lx;
            if (x >= w) break;
            const i = y * w + x;
            const known = written[i] ? 1 : !hole[i] ? 0.5 : 0;
            if (!known) continue;
            const j = ((sy + ly) * w + sx + lx) * 4;
            for (let c = 0; c < 3; c += 1) {
              const ref = written[i] ? px[i * 4 + c] : data[i * 4 + c];
              const d = ref - data[j + c];
              cost += d * d * known;
            }
            n += known;
          }
        }
        const mean = n ? cost / n : rand();
        if (mean < bestCost) {
          bestCost = mean;
          best = s;
        }
      }
      const sx = best % w;
      const sy = (best - sx) / w;
      for (let ly = 0; ly < B; ly += 1) {
        const y = by + ly;
        if (y >= h) break;
        for (let lx = 0; lx < B; lx += 1) {
          const x = bx + lx;
          if (x >= w) break;
          const i = y * w + x;
          if (!band[i]) continue;
          const j = ((sy + ly) * w + sx + lx) * 4;
          if (!written[i]) {
            for (let c = 0; c < 4; c += 1) px[i * 4 + c] = data[j + c];
            written[i] = 1;
            continue;
          }
          // Feather into the blocks to the left and above.
          const tx = bx > bb.x0 ? Math.min(1, (lx + 1) / (O + 1)) : 1;
          const ty = by > bb.y0 ? Math.min(1, (ly + 1) / (O + 1)) : 1;
          const t = Math.min(tx, ty);
          for (let c = 0; c < 4; c += 1) px[i * 4 + c] += (data[j + c] - px[i * 4 + c]) * t;
        }
      }
    }
  }
  return { px, defined: written };
};

/* ---------- healing it in ---------- */

/** Box blur of RGBA floats, counting only pixels where `mask` is set. */
const maskedBlur = (src: Float32Array, mask: Uint8Array, w: number, h: number, r: number): Float32Array => {
  const tmp = new Float32Array(src.length);
  const tmpN = new Float32Array(w * h);
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let n = 0;
      const acc = [0, 0, 0, 0];
      for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k += 1) {
        const i = y * w + k;
        if (!mask[i]) continue;
        for (let c = 0; c < 4; c += 1) acc[c] += src[i * 4 + c];
        n += 1;
      }
      const o = y * w + x;
      tmpN[o] = n;
      for (let c = 0; c < 4; c += 1) tmp[o * 4 + c] = acc[c];
    }
  }
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let n = 0;
      const acc = [0, 0, 0, 0];
      for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k += 1) {
        const i = k * w + x;
        n += tmpN[i];
        for (let c = 0; c < 4; c += 1) acc[c] += tmp[i * 4 + c];
      }
      const o = y * w + x;
      for (let c = 0; c < 4; c += 1) out[o * 4 + c] = n ? acc[c] / n : src[o * 4 + c];
    }
  }
  return out;
};

/** How much of the candidate's fine detail survives at a Diffusion (1 keeps it all). */
export const detailKept = (diffusion: number) => {
  const d = Math.min(DIFFUSION_MAX, Math.max(DIFFUSION_MIN, diffusion));
  return 1 - ((d - DIFFUSION_MIN) / (DIFFUSION_MAX - DIFFUSION_MIN)) * 0.65;
};

/**
 * Heal a candidate into the picture over `hole`: its tone is matched to the
 * spot's edge by a membrane, and its fine detail kept as Diffusion says
 * (`keepDetail` keeps all of it, for Replace). Pixels outside the hole are
 * the picture's own.
 */
export const healIn = (img: Rgba, cand: Candidate, hole: Uint8Array, diffusion: number, keepDetail = false): Rgba => {
  const { width: w, height: h, data } = img;
  const n = w * h;
  const g = new Float32Array(n * 4);
  for (let i = 0; i < n; i += 1) {
    if (hole[i]) continue;
    // Where there is no candidate the edge is the picture itself (a smooth fill).
    const defined = cand.defined[i];
    for (let c = 0; c < 4; c += 1) g[i * 4 + c] = data[i * 4 + c] - (defined ? cand.px[i * 4 + c] : 0);
  }
  const correction = membrane(g, hole, w, h);

  const keep = keepDetail ? 1 : detailKept(diffusion);
  let low: Float32Array | null = null;
  if (keep < 1) {
    // What the candidate looks like without its finest detail.
    const r = 1 + Math.round(diffusion / 2);
    low = maskedBlur(cand.px, cand.defined, w, h, r);
  }
  const out = new Uint8ClampedArray(data);
  for (let i = 0; i < n; i += 1) {
    if (!hole[i]) continue;
    for (let c = 0; c < 4; c += 1) {
      const k = i * 4 + c;
      const v = cand.defined[i] ? cand.px[k] : 0;
      const base = low && cand.defined[i] ? low[k] + keep * (v - low[k]) : v;
      out[k] = Math.round(base + correction[k]);
    }
  }
  return { width: w, height: h, data: out };
};

/** No source to copy from: fill smoothly from the spot's edge. */
export const smoothCandidate = (img: Rgba): Candidate => ({
  px: new Float32Array(img.width * img.height * 4),
  defined: new Uint8Array(img.width * img.height),
});

const CONTENT_AWARE: ContentAwareSettings = {
  colorAdaptation: true,
  rotationAdaptation: "none",
  scale: false,
  mirror: false,
  sampleAll: false,
  sampling: "auto",
  samplingMargin: 0,
  engine: "builtin",
  quality: "normal",
};

/** Content-Aware: the spot rebuilt by patch synthesis from the region around it. */
export const contentAwareCandidate = async (
  img: Rgba,
  hole: Uint8Array,
  run: (input: ContentAwareInput) => Promise<Rgba>,
  seed = 1
): Promise<Candidate | null> => {
  const { width: w, height: h } = img;
  const cov = Uint8ClampedArray.from(hole, (v) => (v ? 255 : 0));
  const grid: Grid = { width: w, height: h, toPx: IDENTITY, toLabel: IDENTITY };
  const plan = planContentAware(img, IDENTITY, { x0: 0, y0: 0, x1: w, y1: h }, grid, cov, CONTENT_AWARE, seed);
  if (!plan) return null;
  const result = await run(plan.input);
  const fill = contentAwareToFill(result, plan, grid, cov);
  const px = toFloat(img);
  for (let i = 0; i < hole.length; i += 1) {
    if (!hole[i]) continue;
    for (let c = 0; c < 4; c += 1) px[i * 4 + c] = fill.data[i * 4 + c];
  }
  return { px, defined: new Uint8Array(w * h).fill(1) };
};

export interface SpotHealInput {
  /** The picture around the spot: what healing reads. */
  img: Rgba;
  /** 0–255 per pixel: where the brush went. */
  cov: Uint8ClampedArray;
  type: HealType;
  diffusion: number;
  /** Replace mode: keep all of the source's grain. */
  keepDetail?: boolean;
  seed?: number;
  /** Runs Content-Aware synthesis (in a worker in the app). */
  runContentAware?: (input: ContentAwareInput) => Promise<Rgba>;
}

/**
 * Heal a spot: the picture over the region with the brushed area made anew.
 * Outside the brushed area it is the input; compositing with the brush's
 * soft edge and opacity is the caller's.
 */
export const spotHeal = async ({ img, cov, type, diffusion, keepDetail = false, seed = 1, runContentAware }: SpotHealInput): Promise<Rgba> => {
  const { width: w, height: h } = img;
  // One pixel more than the brush touched, so its faint edge is rebuilt too.
  const hole = dilate(holeOf(cov), w, h, 1);
  // A spot with no surroundings at all has nothing to heal from.
  if (hole.every((v) => v)) return { width: w, height: h, data: new Uint8ClampedArray(img.data) };
  let cand: Candidate | null = null;
  if (type === "proximity") cand = proximityCandidate(img, hole);
  else if (type === "texture") cand = textureCandidate(img, hole, seed);
  else {
    cand = await contentAwareCandidate(img, hole, runContentAware ?? runInWorker, seed);
  }
  // Nothing fitted (a spot as big as its surroundings): Proximity, then a smooth fill.
  if (!cand && type !== "proximity") cand = proximityCandidate(img, hole);
  return healIn(img, cand ?? smoothCandidate(img), hole, diffusion, keepDetail);
};

/** How much picture around a spot healing reads, in px: room for Proximity Match's search. */
export const healMargin = (spot: Bounds) => Math.ceil(Math.max(spot.x1 - spot.x0, spot.y1 - spot.y0) * 2.8) + 8;
