/**
 * Content-Aware Fill without a server: image completion by patch synthesis
 * (Wexler, Shechtman & Irani's EM completion over Barnes et al.'s
 * PatchMatch), coarse to fine. Every pixel of the hole is rebuilt from
 * patches found elsewhere in the picture, so texture and structure carry on
 * through it rather than being smeared over.
 *
 * As in Photoshop's Content-Aware Fill, source patches may be rotated,
 * scaled and mirrored, and may shift in colour and brightness to blend in
 * (colour adaptation). Pure JavaScript, deterministic for a given seed, and
 * safe to run in a worker.
 */
import type { Rgba } from "./blend";
import { reportProgress } from "../jobs/progress";

export interface ContentAwareOptions {
  colorAdaptation: boolean;
  /** Largest patch rotation, degrees (0 = none, 180 = any). */
  rotation: number;
  scale: boolean;
  mirror: boolean;
  quality: "fast" | "normal" | "best";
  seed?: number;
}

export interface ContentAwareInput {
  img: Rgba;
  /** 1 where pixels are to be made, w×h. */
  hole: Uint8Array;
  /** 1 where patches may be taken from (default: everywhere outside the hole). */
  source?: Uint8Array;
  options: ContentAwareOptions;
}

interface Level {
  w: number;
  h: number;
  /** RGBA as floats, 0–255. */
  px: Float32Array;
  hole: Uint8Array;
  source: Uint8Array;
}

const QUALITY = {
  fast: { radius: 2, emCoarse: 3, emFine: 1, pm: 2 },
  normal: { radius: 3, emCoarse: 4, emFine: 2, pm: 3 },
  best: { radius: 3, emCoarse: 6, emFine: 3, pm: 4 },
} as const;

/** How far colour adaptation may shift a patch, per channel (0–255). */
const MAX_BIAS = 40;
const SCALE_MIN = 0.75;
const SCALE_MAX = 1.33;

const rng = (seed: number) => {
  let s = seed >>> 0 || 0x9e3779b9;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
};

const toLevel = (img: Rgba, hole: Uint8Array, source: Uint8Array): Level => {
  const px = new Float32Array(img.data.length);
  for (let i = 0; i < px.length; i += 1) px[i] = img.data[i];
  return { w: img.width, h: img.height, px, hole, source };
};

/** Half size: colours average the known children; a pixel is hole if any child is, source only if all are. */
const downsample = (l: Level): Level => {
  const w = Math.max(1, Math.ceil(l.w / 2));
  const h = Math.max(1, Math.ceil(l.h / 2));
  const px = new Float32Array(w * h * 4);
  const hole = new Uint8Array(w * h);
  const source = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      let n = 0;
      let anyHole = 0;
      let allSource = 1;
      let kids = 0;
      const acc = [0, 0, 0, 0];
      for (let dy = 0; dy < 2; dy += 1) {
        const yy = y * 2 + dy;
        if (yy >= l.h) continue;
        for (let dx = 0; dx < 2; dx += 1) {
          const xx = x * 2 + dx;
          if (xx >= l.w) continue;
          kids += 1;
          const i = yy * l.w + xx;
          if (l.hole[i]) anyHole = 1;
          else {
            for (let c = 0; c < 4; c += 1) acc[c] += l.px[i * 4 + c];
            n += 1;
          }
          if (!l.source[i]) allSource = 0;
        }
      }
      const o = y * w + x;
      hole[o] = anyHole;
      source[o] = kids > 0 && allSource && !anyHole ? 1 : 0;
      if (n) for (let c = 0; c < 4; c += 1) px[o * 4 + c] = acc[c] / n;
    }
  }
  return { w, h, px, hole, source };
};

/** Fill the hole by peeling it from the outside in, each pixel the mean of its known neighbours. */
const diffuseFill = (l: Level) => {
  const { w, h, px } = l;
  const known = new Uint8Array(w * h);
  let remaining = 0;
  for (let i = 0; i < known.length; i += 1) {
    known[i] = l.hole[i] ? 0 : 1;
    if (!known[i]) remaining += 1;
  }
  if (remaining === known.length) return; // nothing to start from
  let guard = w + h + 4;
  while (remaining > 0 && guard-- > 0) {
    const next: number[] = [];
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        if (known[i]) continue;
        let n = 0;
        const acc = [0, 0, 0, 0];
        for (let dy = -1; dy <= 1; dy += 1) {
          const yy = y + dy;
          if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const xx = x + dx;
            if (xx < 0 || xx >= w) continue;
            const j = yy * w + xx;
            if (!known[j]) continue;
            for (let c = 0; c < 4; c += 1) acc[c] += px[j * 4 + c];
            n += 1;
          }
        }
        if (n) {
          for (let c = 0; c < 4; c += 1) px[i * 4 + c] = acc[c] / n;
          next.push(i);
        }
      }
    }
    for (const i of next) known[i] = 1;
    remaining -= next.length;
    if (next.length === 0) break;
  }
};

/** The nearest-neighbour field: for each target pixel, its source patch and how it is transformed. */
interface Field {
  sx: Float32Array;
  sy: Float32Array;
  rot: Float32Array;
  scale: Float32Array;
  mirror: Uint8Array;
  dist: Float32Array;
  /** Colour shift per channel (RGB), with colour adaptation. */
  bias: Float32Array;
}

const newField = (n: number): Field => ({
  sx: new Float32Array(n),
  sy: new Float32Array(n),
  rot: new Float32Array(n),
  scale: new Float32Array(n).fill(1),
  mirror: new Uint8Array(n),
  dist: new Float32Array(n).fill(Infinity),
  bias: new Float32Array(n * 3),
});

/** Pixels whose patch touches the hole: the ones that need a match. */
const targetsOf = (l: Level, r: number): Uint8Array => {
  const { w, h } = l;
  const t = new Uint8Array(w * h);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (!l.hole[y * w + x]) continue;
      for (let dy = -r; dy <= r; dy += 1) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -r; dx <= r; dx += 1) {
          const xx = x + dx;
          if (xx >= 0 && xx < w) t[yy * w + xx] = 1;
        }
      }
    }
  }
  return t;
};

export const contentAwareFill = ({ img, hole, source, options }: ContentAwareInput): Rgba => {
  const W = img.width;
  const H = img.height;
  const src = source ? Uint8Array.from(source, (v, i) => (v && !hole[i] ? 1 : 0)) : Uint8Array.from(hole, (v) => (v ? 0 : 1));
  const q = QUALITY[options.quality] ?? QUALITY.normal;
  const r = q.radius;
  const rand = rng(options.seed ?? 1234567);
  const maxRot = (Math.min(180, Math.max(0, options.rotation)) * Math.PI) / 180;
  const canScale = options.scale;
  const canMirror = options.mirror;
  const adapt = options.colorAdaptation;

  let holeCount = 0;
  let sourceCount = 0;
  for (let i = 0; i < hole.length; i += 1) {
    if (hole[i]) holeCount += 1;
    if (src[i]) sourceCount += 1;
  }
  const out = new Uint8ClampedArray(img.data);
  if (holeCount === 0) return { width: W, height: H, data: out };

  // The pyramid, down to where the hole is a few patches across.
  const levels: Level[] = [toLevel(img, Uint8Array.from(hole, (v) => (v ? 1 : 0)), src)];
  while (levels.length < 8) {
    const top = levels[levels.length - 1];
    if (Math.min(top.w, top.h) < 4 * (2 * r + 1)) break;
    let hx0 = top.w;
    let hx1 = -1;
    let hy0 = top.h;
    let hy1 = -1;
    for (let y = 0; y < top.h; y += 1) {
      for (let x = 0; x < top.w; x += 1) {
        if (!top.hole[y * top.w + x]) continue;
        if (x < hx0) hx0 = x;
        if (x > hx1) hx1 = x;
        if (y < hy0) hy0 = y;
        if (y > hy1) hy1 = y;
      }
    }
    if (Math.max(hx1 - hx0, hy1 - hy0) + 1 <= 2 * r + 1) break;
    const next = downsample(top);
    let s = 0;
    for (let i = 0; i < next.source.length; i += 1) s += next.source[i];
    if (s < 4) break; // too few source pixels left to learn from
    levels.push(next);
  }

  const coarsest = levels[levels.length - 1];
  diffuseFill(coarsest);
  if (sourceCount === 0) {
    // Nothing to copy from: the smooth fill is the best there is.
    return writeOut(levels, out, hole);
  }

  let field: Field | null = null;
  let prevW = 0;

  // Each level has four times the pixels of the one above it: that is how the work divides.
  const levelStart = (li: number) => 1 / 4 ** (li + 1);
  for (let li = levels.length - 1; li >= 0; li -= 1) {
    const L = levels[li];
    const p0 = li === levels.length - 1 ? 0 : levelStart(li);
    const p1 = li === 0 ? 1 : levelStart(li - 1);
    const { w, h, px } = L;
    const n = w * h;
    const targets = targetsOf(L, r);

    // Valid source centres on this level.
    const centres: number[] = [];
    for (let y = r; y < h - r; y += 1) for (let x = r; x < w - r; x += 1) if (L.source[y * w + x]) centres.push(y * w + x);
    if (centres.length === 0) for (let i = 0; i < n; i += 1) if (L.source[i]) centres.push(i);
    if (centres.length === 0) continue;

    if (li < levels.length - 1) {
      // Start from the coarser level's answer: its pixels, scaled up into the hole.
      const C = levels[li + 1];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = y * w + x;
          if (!L.hole[i]) continue;
          const cx = Math.min(C.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5));
          const cy = Math.min(C.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
          const x0 = Math.floor(cx);
          const y0 = Math.floor(cy);
          const x1 = Math.min(C.w - 1, x0 + 1);
          const y1 = Math.min(C.h - 1, y0 + 1);
          const tx = cx - x0;
          const ty = cy - y0;
          for (let c = 0; c < 4; c += 1) {
            px[i * 4 + c] =
              C.px[(y0 * C.w + x0) * 4 + c] * (1 - tx) * (1 - ty) +
              C.px[(y0 * C.w + x1) * 4 + c] * tx * (1 - ty) +
              C.px[(y1 * C.w + x0) * 4 + c] * (1 - tx) * ty +
              C.px[(y1 * C.w + x1) * 4 + c] * tx * ty;
          }
        }
      }
    }

    const f = newField(n);

    /**
     * Distance of the target patch at (x, y) to a candidate, with early exit
     * above `limit`. One pass: with colour adaptation the best shift is the
     * mean difference, so sums of differences and of squares are enough, and
     * the spread about the mean is a lower bound to exit on. Writes the shift
     * to `biasOut`.
     */
    const biasOut = [0, 0, 0];
    const patchDistance = (x: number, y: number, sx: number, sy: number, rot: number, sc: number, mir: number, limit: number): number => {
      const identity = rot === 0 && sc === 1 && !mir;
      const cs = Math.cos(rot) * sc;
      const sn = Math.sin(rot) * sc;
      const mx = mir ? -1 : 1;
      let ss = 0;
      let s0 = 0;
      let s1 = 0;
      let s2 = 0;
      let count = 0;
      const cap = limit * (2 * r + 1) * (2 * r + 1);
      for (let dy = -r; dy <= r; dy += 1) {
        const ty = y + dy;
        if (ty < 0 || ty >= h) continue;
        const trow = ty * w;
        for (let dx = -r; dx <= r; dx += 1) {
          const tx = x + dx;
          if (tx < 0 || tx >= w) continue;
          let qx: number;
          let qy: number;
          if (identity) {
            qx = sx + dx;
            qy = sy + dy;
          } else {
            const ddx = dx * mx;
            qx = Math.round(sx + cs * ddx - sn * dy);
            qy = Math.round(sy + sn * ddx + cs * dy);
          }
          if (qx < 0 || qy < 0 || qx >= w || qy >= h) return Infinity;
          const si = qy * w + qx;
          if (!L.source[si]) return Infinity;
          const sI = si * 4;
          const t = (trow + tx) * 4;
          const d0 = px[t] - px[sI];
          const d1 = px[t + 1] - px[sI + 1];
          const d2 = px[t + 2] - px[sI + 2];
          const d3 = px[t + 3] - px[sI + 3];
          ss += d0 * d0 + d1 * d1 + d2 * d2 + d3 * d3;
          s0 += d0;
          s1 += d1;
          s2 += d2;
          count += 1;
        }
        const bound = adapt && count ? ss - (s0 * s0 + s1 * s1 + s2 * s2) / count : ss;
        if (bound > cap) return Infinity;
      }
      if (!count) return Infinity;
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      if (adapt) {
        b0 = Math.max(-MAX_BIAS, Math.min(MAX_BIAS, s0 / count));
        b1 = Math.max(-MAX_BIAS, Math.min(MAX_BIAS, s1 / count));
        b2 = Math.max(-MAX_BIAS, Math.min(MAX_BIAS, s2 / count));
        // Σ(d − b)² = Σd² − 2bΣd + n·b², per channel.
        ss += -2 * (b0 * s0 + b1 * s1 + b2 * s2) + count * (b0 * b0 + b1 * b1 + b2 * b2);
      }
      biasOut[0] = b0;
      biasOut[1] = b1;
      biasOut[2] = b2;
      return ss / count;
    };

    const tryCandidate = (i: number, x: number, y: number, sx: number, sy: number, rot: number, sc: number, mir: number) => {
      if (sx < 0 || sy < 0 || sx >= w || sy >= h) return false;
      const si = Math.round(sy) * w + Math.round(sx);
      if (!L.source[si]) return false;
      const d = patchDistance(x, y, Math.round(sx), Math.round(sy), rot, sc, mir, f.dist[i]);
      if (d < f.dist[i]) {
        f.sx[i] = Math.round(sx);
        f.sy[i] = Math.round(sy);
        f.rot[i] = rot;
        f.scale[i] = sc;
        f.mirror[i] = mir;
        f.dist[i] = d;
        f.bias[i * 3] = biasOut[0];
        f.bias[i * 3 + 1] = biasOut[1];
        f.bias[i * 3 + 2] = biasOut[2];
        return true;
      }
      return false;
    };

    const randomTransform = () => ({
      rot: maxRot ? (rand() * 2 - 1) * maxRot : 0,
      sc: canScale ? SCALE_MIN + rand() * (SCALE_MAX - SCALE_MIN) : 1,
      mir: canMirror && rand() < 0.5 ? 1 : 0,
    });

    // Initialise: from the coarser field (doubled), else at random; plus a random guess either way.
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const i = y * w + x;
        if (!targets[i]) continue;
        if (field && prevW) {
          const ci = Math.min(Math.floor(y / 2), Math.ceil(h / 2) - 1) * prevW + Math.min(Math.floor(x / 2), prevW - 1);
          const rot = field.rot[ci];
          const sc = field.scale[ci];
          const mir = field.mirror[ci];
          const ox = (x % 2) * (mir ? -1 : 1);
          const oy = y % 2;
          const cs = Math.cos(rot) * sc;
          const sn = Math.sin(rot) * sc;
          tryCandidate(i, x, y, field.sx[ci] * 2 + cs * ox - sn * oy, field.sy[ci] * 2 + sn * ox + cs * oy, rot, sc, mir);
        }
        const c = centres[Math.floor(rand() * centres.length)];
        const t = randomTransform();
        tryCandidate(i, x, y, c % w, Math.floor(c / w), t.rot, t.sc, t.mir);
        if (!Number.isFinite(f.dist[i])) {
          // Keep trying a few centres so every target starts with something.
          for (let k = 0; k < 8 && !Number.isFinite(f.dist[i]); k += 1) {
            const c2 = centres[Math.floor(rand() * centres.length)];
            tryCandidate(i, x, y, c2 % w, Math.floor(c2 / w), 0, 1, 0);
          }
        }
      }
    }

    const propagate = (i: number, x: number, y: number, nx: number, ny: number) => {
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) return;
      const j = ny * w + nx;
      if (!targets[j] || !Number.isFinite(f.dist[j])) return;
      const rot = f.rot[j];
      const sc = f.scale[j];
      const mir = f.mirror[j];
      const ddx = (x - nx) * (mir ? -1 : 1);
      const ddy = y - ny;
      const cs = Math.cos(rot) * sc;
      const sn = Math.sin(rot) * sc;
      tryCandidate(i, x, y, f.sx[j] + cs * ddx - sn * ddy, f.sy[j] + sn * ddx + cs * ddy, rot, sc, mir);
    };

    const ems = li === 0 ? q.emFine : q.emCoarse;
    const maxR = Math.max(w, h);
    for (let em = 0; em < ems; em += 1) {
      // Patch distances changed with the pixels: re-measure the current matches.
      if (em > 0) {
        for (let i = 0; i < n; i += 1) {
          if (!targets[i]) continue;
          const d = patchDistance(i % w, Math.floor(i / w), f.sx[i], f.sy[i], f.rot[i], f.scale[i], f.mirror[i], Infinity);
          f.dist[i] = d;
          if (Number.isFinite(d)) {
            f.bias[i * 3] = biasOut[0];
            f.bias[i * 3 + 1] = biasOut[1];
            f.bias[i * 3 + 2] = biasOut[2];
          }
        }
      }
      for (let it = 0; it < q.pm; it += 1) {
        const forward = it % 2 === 0;
        const step = forward ? 1 : -1;
        const y0 = forward ? 0 : h - 1;
        const x0 = forward ? 0 : w - 1;
        for (let y = y0; y >= 0 && y < h; y += step) {
          reportProgress(p0 + ((p1 - p0) * (em * q.pm + it + Math.abs(y - y0) / h)) / (ems * q.pm));
          for (let x = x0; x >= 0 && x < w; x += step) {
            const i = y * w + x;
            if (!targets[i]) continue;
            // Propagation: a neighbour's match, shifted by one pixel in its own frame.
            propagate(i, x, y, x - step, y);
            propagate(i, x, y, x, y - step);
            // Random search, in shrinking windows around the best so far.
            for (let R = maxR; R >= 1; R = Math.floor(R / 2)) {
              const k = R / maxR;
              const hasBest = Number.isFinite(f.dist[i]);
              const bx = hasBest ? f.sx[i] : centres[0] % w;
              const by = hasBest ? f.sy[i] : Math.floor(centres[0] / w);
              const rot = maxRot ? Math.max(-maxRot, Math.min(maxRot, f.rot[i] + (rand() * 2 - 1) * maxRot * k)) : 0;
              const sc = canScale ? Math.max(SCALE_MIN, Math.min(SCALE_MAX, f.scale[i] * (1 + (rand() * 2 - 1) * 0.25 * k))) : 1;
              const mir = canMirror && rand() < 0.1 * k ? 1 - f.mirror[i] : f.mirror[i];
              tryCandidate(i, x, y, bx + Math.round((rand() * 2 - 1) * R), by + Math.round((rand() * 2 - 1) * R), rot, sc, mir);
            }
          }
        }
      }

      // Voting: every hole pixel becomes the weighted mean of what the patches over it say.
      let total = 0;
      let counted = 0;
      for (let i = 0; i < n; i += 1) {
        if (targets[i] && Number.isFinite(f.dist[i])) {
          total += f.dist[i];
          counted += 1;
        }
      }
      const sigma2 = Math.max(1, counted ? total / counted : 1);
      const acc = new Float32Array(n * 4);
      const wsum = new Float32Array(n);
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const i = y * w + x;
          if (!targets[i] || !Number.isFinite(f.dist[i])) continue;
          const wt = Math.exp(-f.dist[i] / (2 * sigma2)) + 1e-6;
          const cs = Math.cos(f.rot[i]) * f.scale[i];
          const sn = Math.sin(f.rot[i]) * f.scale[i];
          const mx = f.mirror[i] ? -1 : 1;
          const b0 = f.bias[i * 3];
          const b1 = f.bias[i * 3 + 1];
          const b2 = f.bias[i * 3 + 2];
          for (let dy = -r; dy <= r; dy += 1) {
            const ty = y + dy;
            if (ty < 0 || ty >= h) continue;
            for (let dx = -r; dx <= r; dx += 1) {
              const tx = x + dx;
              if (tx < 0 || tx >= w) continue;
              const t = ty * w + tx;
              if (!L.hole[t]) continue;
              const ddx = dx * mx;
              const qx = Math.round(f.sx[i] + cs * ddx - sn * dy);
              const qy = Math.round(f.sy[i] + sn * ddx + cs * dy);
              if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
              const s = (qy * w + qx) * 4;
              acc[t * 4] += (px[s] + b0) * wt;
              acc[t * 4 + 1] += (px[s + 1] + b1) * wt;
              acc[t * 4 + 2] += (px[s + 2] + b2) * wt;
              acc[t * 4 + 3] += px[s + 3] * wt;
              wsum[t] += wt;
            }
          }
        }
      }
      for (let i = 0; i < n; i += 1) {
        if (!L.hole[i] || wsum[i] <= 0) continue;
        for (let c = 0; c < 4; c += 1) px[i * 4 + c] = Math.min(255, Math.max(0, acc[i * 4 + c] / wsum[i]));
      }
    }
    field = f;
    prevW = w;
  }

  return writeOut(levels, out, hole);
};

const writeOut = (levels: Level[], out: Uint8ClampedArray, hole: Uint8Array): Rgba => {
  const L = levels[0];
  for (let i = 0; i < hole.length; i += 1) {
    if (!hole[i]) continue;
    for (let c = 0; c < 4; c += 1) out[i * 4 + c] = Math.round(L.px[i * 4 + c]);
  }
  return { width: L.w, height: L.h, data: out };
};
