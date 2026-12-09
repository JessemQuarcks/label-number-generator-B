/**
 * Photoshop's Filter ▸ Distort filters — Displace, Pinch, Polar Coordinates,
 * Ripple, Shear, Spherize, Twirl, Wave and ZigZag — on plain RGBA pixels.
 *
 * Each one is a rule that says where every pixel of the result comes from
 * (a curve, a wave, a map); `remap` then fetches it, bilinearly, on colour
 * weighted by its opacity so see-through pixels never bleed black in.
 *
 * Pure functions of their input — no DOM, no canvas — so they run in a Web
 * Worker and are unit tested directly. Lengths are in pixels of the buffer.
 * `pad` is a margin around the layer that isn't part of it: the picture is
 * bent inside the layer's own box, which stands in for Photoshop's canvas.
 */
import type { DisplaceMapImage, DisplaceMapMode, DisplacePreset, DistortEdge, PolarMode, RippleSize, SpherizeMode, WaveType, ZigZagStyle } from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import { reportProgress } from "../jobs/progress";

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const mod = (v: number, n: number) => ((v % n) + n) % n;

/* -------------------------------------------------------------------------
 * Fetching pixels
 * ---------------------------------------------------------------------- */

/** Past the layer: its far side, its edge again, or nothing. */
type Edge = DistortEdge | "transparent";

/**
 * Where the pixel whose centre is (x, y) comes from, written to at[0] and
 * at[1]. Both are measured from the layer's top-left corner, in pixels.
 */
type Mapper = (x: number, y: number, at: Float64Array) => void;

/** The layer's box inside the buffer. */
const boxOf = (img: Pixels, pad: number) => {
  const p = pad > 0 && img.width > 2 * pad && img.height > 2 * pad ? Math.round(pad) : 0;
  return { p, w: img.width - 2 * p, h: img.height - 2 * p };
};

/**
 * Build the result by asking `map` where each pixel comes from. Along each
 * axis, a source past the layer's box wraps round, takes the edge pixel or
 * — "transparent" — is read from the buffer as it is, margin and all, with
 * nothing beyond it. `whole` redraws the margin too (for what spreads past
 * the box); otherwise the margin is left alone.
 */
const remap = (img: Pixels, pad: number, map: Mapper, edgeX: Edge, edgeY: Edge = edgeX, whole = false): Pixels => {
  const { width: W, height: H, data: d } = img;
  const out = new Uint8ClampedArray(d);
  const { p, w, h } = boxOf(img, pad);
  if (w <= 0 || h <= 0) return { width: W, height: H, data: out };
  // Buffer column (or row) of a box column, or −1 for nowhere.
  const col = (i: number) => (edgeX === "wrap" ? mod(i, w) + p : edgeX === "repeat" ? clamp(i, 0, w - 1) + p : i + p >= 0 && i + p < W ? i + p : -1);
  const row = (i: number) => (edgeY === "wrap" ? mod(i, h) + p : edgeY === "repeat" ? clamp(i, 0, h - 1) + p : i + p >= 0 && i + p < H ? i + p : -1);
  const at = new Float64Array(2);
  const m = whole ? p : 0;
  for (let y = -m; y < h + m; y += 1) {
    reportProgress((y + m) / (h + 2 * m));
    for (let x = -m; x < w + m; x += 1) {
      const o = ((y + p) * W + x + p) * 4;
      map(x + 0.5, y + 0.5, at);
      const fx = at[0] - 0.5;
      const fy = at[1] - 0.5;
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) {
        out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
        continue;
      }
      const x0 = Math.floor(fx + 1e-6);
      const y0 = Math.floor(fy + 1e-6);
      const tx = fx - x0;
      const ty = fy - y0;
      if (tx < 1e-5 && ty < 1e-5) {
        // Exactly on a pixel: that pixel, untouched.
        const cx = col(x0);
        const cy = row(y0);
        if (cx < 0 || cy < 0) out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
        else {
          const j = (cy * W + cx) * 4;
          out[o] = d[j];
          out[o + 1] = d[j + 1];
          out[o + 2] = d[j + 2];
          out[o + 3] = d[j + 3];
        }
        continue;
      }
      const ca = col(x0);
      const cb = col(x0 + 1);
      const ra = row(y0);
      const rb = row(y0 + 1);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < 4; k += 1) {
        const cx = k & 1 ? cb : ca;
        const cy = k & 2 ? rb : ra;
        if (cx < 0 || cy < 0) continue;
        const j = (cy * W + cx) * 4;
        const wa = (k & 1 ? tx : 1 - tx) * (k & 2 ? ty : 1 - ty) * d[j + 3];
        r += d[j] * wa;
        g += d[j + 1] * wa;
        b += d[j + 2] * wa;
        a += wa;
      }
      if (a < 0.5) out[o] = out[o + 1] = out[o + 2] = out[o + 3] = 0;
      else {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round(a);
      }
    }
  }
  return { width: W, height: H, data: out };
};

/* -------------------------------------------------------------------------
 * Pinch, Spherize, Twirl and ZigZag: inside the ellipse that fills the layer
 * ---------------------------------------------------------------------- */

/**
 * A mapper that works on the ellipse filling a w × h box: `bend` gets each
 * point as (nx, ny) — the centre is (0, 0), the ellipse's edge is 1 away —
 * with its distance d, and writes where it comes from in the same terms.
 * Outside the ellipse (and `everywhere` not set) the picture stays as it is.
 */
const inEllipse = (w: number, h: number, bend: (nx: number, ny: number, d: number, at: Float64Array) => void, everywhere = false): Mapper => {
  const cx = w / 2;
  const cy = h / 2;
  return (x, y, at) => {
    const nx = (x - cx) / cx;
    const ny = (y - cy) / cy;
    const d = Math.sqrt(nx * nx + ny * ny);
    if (!everywhere && d >= 1) {
      at[0] = x;
      at[1] = y;
      return;
    }
    bend(nx, ny, d, at);
    at[0] = cx + at[0] * cx;
    at[1] = cy + at[1] * cy;
  };
};

/**
 * Filter ▸ Distort ▸ Pinch: squeezes the picture towards the centre
 * (`amount` up to 100 %) or, below zero, pushes it out from there.
 */
export const pinch = (img: Pixels, amount: number, pad = 0): Pixels => {
  const a = clamp(amount, -100, 100) / 100;
  const { w, h } = boxOf(img, pad);
  if (!a) return { ...img, data: new Uint8ClampedArray(img.data) };
  return remap(
    img,
    pad,
    inEllipse(w, h, (nx, ny, d, at) => {
      // Squeezed: each point shows what lay further out. The pull is strongest at the centre and nothing at the edge.
      const t = d > 0 ? Math.pow(Math.sin((Math.PI / 2) * d), -a) : 1;
      at[0] = nx * t;
      at[1] = ny * t;
    }),
    "repeat"
  );
};

/** How far from the centre a point at distance d (0–1) of a ball's face comes from. */
const ball = (d: number, a: number) => {
  const bent = a > 0 ? (Math.asin(d) * 2) / Math.PI : Math.sin((d * Math.PI) / 2);
  return d + (bent - d) * Math.abs(a);
};

/**
 * Filter ▸ Distort ▸ Spherize: wraps the picture round a ball (`amount` up
 * to 100 %) or presses it into a bowl (below zero). Horizontal only and
 * Vertical only wrap it round a cylinder standing up, or lying down.
 */
export const spherize = (img: Pixels, amount: number, mode: SpherizeMode = "normal", pad = 0): Pixels => {
  const a = clamp(amount, -100, 100) / 100;
  const { w, h } = boxOf(img, pad);
  if (!a) return { ...img, data: new Uint8ClampedArray(img.data) };
  const axis = (n: number) => {
    const d = Math.min(1, Math.abs(n));
    return n < 0 ? -ball(d, a) : ball(d, a);
  };
  return remap(
    img,
    pad,
    mode === "normal"
      ? inEllipse(w, h, (nx, ny, d, at) => {
          const t = d > 0 ? ball(d, a) / d : 1;
          at[0] = nx * t;
          at[1] = ny * t;
        })
      : inEllipse(
          w,
          h,
          (nx, ny, _d, at) => {
            at[0] = mode === "horizontal" ? axis(nx) : nx;
            at[1] = mode === "vertical" ? axis(ny) : ny;
          },
          true
        ),
    "repeat"
  );
};

/**
 * Filter ▸ Distort ▸ Twirl: turns the picture round its centre, `angle`
 * degrees clockwise there and less and less towards the edge, which stays.
 */
export const twirl = (img: Pixels, angle: number, pad = 0): Pixels => {
  const full = (clamp(angle, -999, 999) * Math.PI) / 180;
  const { w, h } = boxOf(img, pad);
  if (!full) return { ...img, data: new Uint8ClampedArray(img.data) };
  return remap(
    img,
    pad,
    inEllipse(w, h, (nx, ny, d, at) => {
      const turn = full * (1 - d) * (1 - d);
      const c = Math.cos(turn);
      const s = Math.sin(turn);
      // What is here was turned to here: it comes from that far back.
      at[0] = nx * c + ny * s;
      at[1] = -nx * s + ny * c;
    }),
    "repeat"
  );
};

/**
 * Filter ▸ Distort ▸ ZigZag: rings round the centre, as a stone makes in a
 * pond. `ridges` is how often the movement turns back between the centre
 * and the edge; it fades towards the edge. Around Center turns the rings
 * one way and the other, Out From Center moves them in and out, Pond
 * Ripples moves them up-left and down-right.
 */
export const zigzag = (img: Pixels, amount: number, ridges: number, style: ZigZagStyle = "pondRipples", pad = 0): Pixels => {
  const a = clamp(amount, -100, 100) / 100;
  const n = clamp(Math.round(ridges), 0, 20);
  const { w, h } = boxOf(img, pad);
  if (!a || !n) return { ...img, data: new Uint8ClampedArray(img.data) };
  return remap(
    img,
    pad,
    inEllipse(w, h, (nx, ny, d, at) => {
      const k = a * Math.sin(Math.PI * n * d) * (1 - d);
      if (style === "aroundCenter") {
        const turn = (k * Math.PI) / 2;
        const c = Math.cos(turn);
        const s = Math.sin(turn);
        at[0] = nx * c + ny * s;
        at[1] = -nx * s + ny * c;
      } else if (style === "outFromCenter") {
        const t = d > 0 ? Math.max(0, d + k / 4) / d : 1;
        at[0] = nx * t;
        at[1] = ny * t;
      } else {
        at[0] = nx + k / 4;
        at[1] = ny + k / 4;
      }
    }),
    "repeat"
  );
};

/* -------------------------------------------------------------------------
 * Polar Coordinates
 * ---------------------------------------------------------------------- */

/**
 * Filter ▸ Distort ▸ Polar Coordinates. Rectangular to Polar wraps the
 * picture round its centre: the top edge shrinks to the middle, the bottom
 * edge becomes the rim, and the left and right edges meet straight above
 * the centre (left to right runs clockwise). Polar to Rectangular unrolls
 * it again.
 */
export const polarCoordinates = (img: Pixels, mode: PolarMode, pad = 0): Pixels => {
  const { w, h } = boxOf(img, pad);
  const cx = w / 2;
  const cy = h / 2;
  if (mode === "rectangularToPolar") {
    return remap(
      img,
      pad,
      (x, y, at) => {
        const nx = (x - cx) / cx;
        const ny = (y - cy) / cy;
        const turn = Math.atan2(nx, -ny) / (2 * Math.PI);
        at[0] = (turn < 0 ? turn + 1 : turn) * w;
        // Past the rim (the corners) is the bottom edge still.
        at[1] = Math.min(1, Math.sqrt(nx * nx + ny * ny)) * h;
      },
      "wrap",
      "repeat"
    );
  }
  return remap(
    img,
    pad,
    (x, y, at) => {
      const turn = (x / w) * 2 * Math.PI;
      const r = y / h;
      at[0] = cx + r * cx * Math.sin(turn);
      at[1] = cy - r * cy * Math.cos(turn);
    },
    "repeat"
  );
};

/* -------------------------------------------------------------------------
 * Ripple
 * ---------------------------------------------------------------------- */

/** Ripple's wavelength in px, by Size. */
const RIPPLE_LENGTH: Record<RippleSize, number> = { small: 8, medium: 16, large: 32 };

/** How far Ripple moves a pixel at most, in px, at `amount` %. */
export const rippleReach = (amount: number, size: RippleSize): number => (Math.abs(clamp(amount, -999, 999)) / 100) * (RIPPLE_LENGTH[size] / 8);

/**
 * Filter ▸ Distort ▸ Ripple: small waves all over, as on water — each row
 * slides sideways and each column up and down, in step. `scale` is buffer
 * px per px of the settings. Ripples at the layer's edge spill into the
 * margin, if there is one, and leave see-through dips behind.
 */
export const ripple = (img: Pixels, amount: number, size: RippleSize = "medium", scale = 1, pad = 0): Pixels => {
  const length = RIPPLE_LENGTH[size] * scale;
  const reach = rippleReach(amount, size) * scale * (amount < 0 ? -1 : 1);
  if (!reach || length <= 0) return { ...img, data: new Uint8ClampedArray(img.data) };
  const k = (2 * Math.PI) / length;
  return remap(
    img,
    pad,
    (x, y, at) => {
      at[0] = x + reach * Math.sin(y * k);
      at[1] = y + reach * Math.sin(x * k);
    },
    "transparent",
    "transparent",
    true
  );
};

/* -------------------------------------------------------------------------
 * Shear
 * ---------------------------------------------------------------------- */

/** The straight line Shear starts from: nothing moves. */
export const SHEAR_STRAIGHT: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, 1],
];

/** The most points a Shear curve has, its two ends included. */
export const SHEAR_MAX_POINTS = 18;

/** The least two points of a Shear curve are apart, top to bottom. */
const SHEAR_GAP = 0.02;

/**
 * A Shear curve put in order: points sorted from the top (y 0) to the
 * bottom (y 1), within range, no two at the same height, and one at each
 * end — the nearest point's x where the curve stopped short.
 */
export const shearPoints = (points: readonly (readonly [number, number])[]): [number, number][] => {
  const sorted = points
    .filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map((p): [number, number] => [clamp(p[0], -1, 1), clamp(p[1], 0, 1)])
    .sort((a, b) => a[1] - b[1]);
  const out: [number, number][] = [];
  for (const p of sorted) if (!out.length || p[1] - out[out.length - 1][1] >= SHEAR_GAP) out.push(p);
  if (!out.length) return SHEAR_STRAIGHT.map((p): [number, number] => [p[0], p[1]]);
  if (out[0][1] > 0) {
    if (out[0][1] < SHEAR_GAP) out[0] = [out[0][0], 0];
    else out.unshift([out[0][0], 0]);
  }
  const last = out[out.length - 1];
  if (last[1] < 1) {
    if (1 - last[1] < SHEAR_GAP) out[out.length - 1] = [last[0], 1];
    else out.push([last[0], 1]);
  }
  // Too many: keep the ends and the first of the rest.
  return out.length > SHEAR_MAX_POINTS ? [...out.slice(0, SHEAR_MAX_POINTS - 1), out[out.length - 1]] : out;
};

/**
 * The Shear curve at `n` heights evenly down the layer (the middle of each
 * of n rows): how far that row moves, −1 to 1. A smooth curve through the
 * points; two points make a straight line.
 */
export const shearCurve = (points: readonly (readonly [number, number])[], n: number): Float32Array => {
  const pts = shearPoints(points);
  const out = new Float32Array(Math.max(0, n));
  const last = pts.length - 1;
  // The slope at each point: that of the line between its neighbours.
  const slope = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(last, i + 1)];
    return (b[0] - a[0]) / (b[1] - a[1]);
  });
  let seg = 0;
  for (let i = 0; i < n; i += 1) {
    const y = (i + 0.5) / n;
    while (seg < last - 1 && y > pts[seg + 1][1]) seg += 1;
    const a = pts[seg];
    const b = pts[seg + 1];
    const span = b[1] - a[1];
    const t = clamp((y - a[1]) / span, 0, 1);
    const t2 = t * t;
    const t3 = t2 * t;
    const x =
      (2 * t3 - 3 * t2 + 1) * a[0] + (t3 - 2 * t2 + t) * span * slope[seg] + (-2 * t3 + 3 * t2) * b[0] + (t3 - t2) * span * slope[seg + 1];
    out[i] = clamp(x, -1, 1);
  }
  return out;
};

/**
 * Filter ▸ Distort ▸ Shear: slides each row sideways along a curve drawn
 * from the top of the layer to the bottom. The curve's x runs from −1 (half
 * the layer's width to the left) to 1 (as far to the right).
 */
export const shear = (img: Pixels, points: readonly (readonly [number, number])[], edge: DistortEdge = "wrap", pad = 0): Pixels => {
  const { w, h } = boxOf(img, pad);
  const curve = shearCurve(points, h);
  if (curve.every((v) => v === 0)) return { ...img, data: new Uint8ClampedArray(img.data) };
  return remap(
    img,
    pad,
    (x, y, at) => {
      at[0] = x - curve[Math.floor(y)] * (w / 2);
      at[1] = y;
    },
    edge,
    "repeat"
  );
};

/* -------------------------------------------------------------------------
 * Wave
 * ---------------------------------------------------------------------- */

export interface WaveOptions {
  generators: number;
  wavelengthMin: number;
  wavelengthMax: number;
  amplitudeMin: number;
  amplitudeMax: number;
  /** 0–100 %: how much of the waves moves the picture across, and down. */
  scaleH: number;
  scaleV: number;
  type: WaveType;
  undefinedAreas: DistortEdge;
  seed: number;
  /** Buffer px per px of the lengths above. */
  scale?: number;
}

/** One swing of a wave, −1 to 1, at `t` turns. */
const swing = (type: WaveType, t: number) => {
  const s = Math.sin(2 * Math.PI * t);
  return type === "sine" ? s : type === "square" ? (s >= 0 ? 1 : -1) : (2 / Math.PI) * Math.asin(s);
};

/**
 * Filter ▸ Distort ▸ Wave: several waves added together. Each generator
 * draws a wavelength and a height between the least and the most, and where
 * it starts, from the seed; rows then slide sideways by the waves running
 * down the layer and columns up and down by those running across it.
 */
export const wave = (img: Pixels, o: WaveOptions, pad = 0): Pixels => {
  const { w, h } = boxOf(img, pad);
  const scale = o.scale ?? 1;
  const count = clamp(Math.round(o.generators), 1, 999);
  const lenLo = Math.max(1, Math.min(o.wavelengthMin, o.wavelengthMax));
  const lenHi = Math.max(lenLo, o.wavelengthMin, o.wavelengthMax);
  const ampLo = Math.max(0, Math.min(o.amplitudeMin, o.amplitudeMax));
  const ampHi = Math.max(ampLo, o.amplitudeMin, o.amplitudeMax);
  const sh = clamp(o.scaleH, 0, 100) / 100;
  const sv = clamp(o.scaleV, 0, 100) / 100;
  const across = new Float32Array(Math.max(0, h));
  const down = new Float32Array(Math.max(0, w));
  const rand = prng(o.seed);
  for (let g = 0; g < count; g += 1) {
    const length = (lenLo + (lenHi - lenLo) * rand()) * scale;
    const height = (ampLo + (ampHi - ampLo) * rand()) * scale;
    const startA = rand();
    const startD = rand();
    if (sh) for (let y = 0; y < h; y += 1) across[y] += height * sh * swing(o.type, (y + 0.5) / length + startA);
    if (sv) for (let x = 0; x < w; x += 1) down[x] += height * sv * swing(o.type, (x + 0.5) / length + startD);
  }
  return remap(
    img,
    pad,
    (x, y, at) => {
      at[0] = x + across[Math.floor(y)];
      at[1] = y + down[Math.floor(x)];
    },
    o.undefinedAreas
  );
};

/* -------------------------------------------------------------------------
 * Displace
 * ---------------------------------------------------------------------- */

/** The longest side a loaded displacement map is kept at. */
export const DISPLACE_MAP_MAX = 128;

/** A displacement map: pairs of bytes — across, down — 128 for "stay". */
interface MapGrid {
  cols: number;
  rows: number;
  data: Uint8Array;
  /** What one tile covers, in px. */
  width: number;
  height: number;
}

export const DISPLACE_PRESETS: { preset: DisplacePreset; label: string; description: string }[] = [
  { preset: "clouds", label: "Clouds", description: "Soft, uneven swirls, as through old glass or over water." },
  { preset: "streaks", label: "Streaks", description: "Rows slide sideways by differing amounts: a torn, windblown look." },
  { preset: "blocks", label: "Blocks", description: "A grid of squares, each moved its own way: glass bricks." },
];

const PRESET_SIZE = 64;
/** What one tile of a built-in map covers, in px. */
const PRESET_TILE = 256;

/** Smooth noise that repeats every `period` cells, 0–1, at (x, y) cells. */
const lattice = (period: number, seed: number) => {
  const rand = prng(seed);
  const v = Float32Array.from({ length: period * period }, () => rand());
  const ease = (t: number) => t * t * (3 - 2 * t);
  return (x: number, y: number) => {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = ease(x - x0);
    const ty = ease(y - y0);
    const g = (i: number, j: number) => v[mod(j, period) * period + mod(i, period)];
    const top = g(x0, y0) + (g(x0 + 1, y0) - g(x0, y0)) * tx;
    const bottom = g(x0, y0 + 1) + (g(x0 + 1, y0 + 1) - g(x0, y0 + 1)) * tx;
    return top + (bottom - top) * ty;
  };
};

/** Values stretched to fill 0–255 about their middle, into every other byte of `data` from `at`. */
const fill = (data: Uint8Array, at: number, values: Float32Array) => {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const mid = (lo + hi) / 2;
  const half = (hi - lo) / 2 || 1;
  for (let i = 0; i < values.length; i += 1) data[i * 2 + at] = Math.round(128 + ((values[i] - mid) / half) * 127);
};

const presetCache = new Map<DisplacePreset, MapGrid>();

/** A built-in map. Each repeats without a seam, so it tiles. */
const presetGrid = (preset: DisplacePreset): MapGrid => {
  const cached = presetCache.get(preset);
  if (cached) return cached;
  const n = PRESET_SIZE;
  const data = new Uint8Array(n * n * 2).fill(128);
  const plane = new Float32Array(n * n);
  if (preset === "clouds") {
    for (let c = 0; c < 2; c += 1) {
      const octaves = [4, 8, 16].map((period, i) => ({ at: lattice(period, 101 + c * 10 + i), period, weight: 1 / (i + 1) }));
      for (let y = 0; y < n; y += 1) {
        for (let x = 0; x < n; x += 1) {
          let v = 0;
          for (const o of octaves) v += o.weight * o.at((x / n) * o.period, (y / n) * o.period);
          plane[y * n + x] = v;
        }
      }
      fill(data, c, plane);
    }
  } else if (preset === "streaks") {
    const octaves = [8, 16, 32].map((period, i) => ({ at: lattice(period, 211 + i), period, weight: 1 / (i + 1) }));
    for (let y = 0; y < n; y += 1) {
      let v = 0;
      for (const o of octaves) v += o.weight * o.at(0, (y / n) * o.period);
      plane.fill(v, y * n, (y + 1) * n);
    }
    fill(data, 0, plane);
  } else {
    const cells = 8;
    const rand = prng(307);
    const moves = Float32Array.from({ length: cells * cells * 2 }, () => rand());
    for (let c = 0; c < 2; c += 1) {
      for (let y = 0; y < n; y += 1) {
        for (let x = 0; x < n; x += 1) plane[y * n + x] = moves[(Math.floor((y * cells) / n) * cells + Math.floor((x * cells) / n)) * 2 + c];
      }
      fill(data, c, plane);
    }
  }
  const grid = { cols: n, rows: n, data, width: PRESET_TILE, height: PRESET_TILE };
  presetCache.set(preset, grid);
  return grid;
};

const toBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  return btoa(binary);
};

/**
 * A picture as a displacement map to keep with the filter: shrunk to at
 * most DISPLACE_MAP_MAX px a side (each kept value the average of what it
 * covers), red and green only. See-through parts count as middle grey:
 * nothing moves there.
 */
export const encodeDisplaceMap = (px: Pixels, name: string): DisplaceMapImage => {
  const { width: W, height: H, data: d } = px;
  const f = Math.min(1, DISPLACE_MAP_MAX / Math.max(W, H, 1));
  const cols = Math.max(1, Math.round(W * f));
  const rows = Math.max(1, Math.round(H * f));
  const bytes = new Uint8Array(cols * rows * 2).fill(128);
  for (let r = 0; r < rows; r += 1) {
    const y0 = Math.floor((r * H) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * H) / rows));
    for (let c = 0; c < cols; c += 1) {
      const x0 = Math.floor((c * W) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * W) / cols));
      let red = 0;
      let green = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          const j = (y * W + x) * 4;
          const a = d[j + 3] / 255;
          red += 128 + (d[j] - 128) * a;
          green += 128 + (d[j + 1] - 128) * a;
        }
      }
      const count = (y1 - y0) * (x1 - x0);
      if (!count) continue;
      bytes[(r * cols + c) * 2] = Math.round(red / count);
      bytes[(r * cols + c) * 2 + 1] = Math.round(green / count);
    }
  }
  return { name, width: Math.max(1, W), height: Math.max(1, H), cols, rows, data: toBase64(bytes) };
};

/** The last loaded map read: the same one is asked for on every render. */
let lastImage: { data: string; grid: MapGrid | null } | null = null;

const imageGrid = (image: DisplaceMapImage): MapGrid | null => {
  if (lastImage?.data === image.data && lastImage.grid?.cols === image.cols && lastImage.grid.rows === image.rows) return lastImage.grid;
  let grid: MapGrid | null = null;
  try {
    const binary = atob(image.data);
    if (image.cols >= 1 && image.rows >= 1 && binary.length === image.cols * image.rows * 2) {
      const data = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) data[i] = binary.charCodeAt(i);
      grid = { cols: image.cols, rows: image.rows, data, width: Math.max(1, image.width), height: Math.max(1, image.height) };
    }
  } catch {
    grid = null;
  }
  lastImage = { data: image.data, grid };
  return grid;
};

/** Whether a loaded map can be read: its data is as long as its size says. */
export const isDisplaceMapImage = (image: DisplaceMapImage): boolean => imageGrid(image) !== null;

export interface DisplaceOptions {
  /** −999 to 999 %: at 100 the map's lightest and darkest values move the picture 128 px. */
  horizontalScale: number;
  verticalScale: number;
  mapMode: DisplaceMapMode;
  undefinedAreas: DistortEdge;
  map: DisplacePreset | "image";
  image?: DisplaceMapImage;
  /** Buffer px per px of the distances and the tile's size. */
  scale?: number;
}

/**
 * Filter ▸ Distort ▸ Displace: moves each pixel by what a second picture —
 * the displacement map — says at that spot. The map's first channel (red)
 * moves it across and its second (green) down: middle grey (128) leaves it,
 * lighter pulls the picture up and to the left, darker down and to the
 * right, by up to 128 px at a scale of 100 %. The map is stretched over the
 * layer or tiled across it at its own size.
 */
export const displace = (img: Pixels, o: DisplaceOptions, pad = 0): Pixels => {
  const { w, h } = boxOf(img, pad);
  const scale = o.scale ?? 1;
  const grid = (o.map === "image" && o.image ? imageGrid(o.image) : null) ?? presetGrid(o.map === "image" ? "clouds" : o.map);
  const kx = (clamp(o.horizontalScale, -999, 999) / 100) * scale;
  const ky = (clamp(o.verticalScale, -999, 999) / 100) * scale;
  if ((!kx && !ky) || w <= 0 || h <= 0) return { ...img, data: new Uint8ClampedArray(img.data) };
  const { cols, rows, data } = grid;
  const tile = o.mapMode === "tile";
  // Map cells per pixel of the layer.
  const fx = tile ? cols / (grid.width * scale) : cols / w;
  const fy = tile ? rows / (grid.height * scale) : rows / h;
  const cell = (i: number, n: number) => (tile ? mod(i, n) : clamp(i, 0, n - 1));
  return remap(
    img,
    pad,
    (x, y, at) => {
      const gx = x * fx - 0.5;
      const gy = y * fy - 0.5;
      const x0 = Math.floor(gx);
      const y0 = Math.floor(gy);
      const tx = gx - x0;
      const ty = gy - y0;
      const a = (cell(y0, rows) * cols + cell(x0, cols)) * 2;
      const b = (cell(y0, rows) * cols + cell(x0 + 1, cols)) * 2;
      const c = (cell(y0 + 1, rows) * cols + cell(x0, cols)) * 2;
      const e = (cell(y0 + 1, rows) * cols + cell(x0 + 1, cols)) * 2;
      const red = (data[a] * (1 - tx) + data[b] * tx) * (1 - ty) + (data[c] * (1 - tx) + data[e] * tx) * ty;
      const green = (data[a + 1] * (1 - tx) + data[b + 1] * tx) * (1 - ty) + (data[c + 1] * (1 - tx) + data[e + 1] * tx) * ty;
      at[0] = x + (red - 128) * kx;
      at[1] = y + (green - 128) * ky;
    },
    o.undefinedAreas
  );
};
