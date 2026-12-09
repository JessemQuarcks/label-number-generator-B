/**
 * Filter ▸ Blur Gallery: Field Blur, Iris Blur, Tilt-Shift, Path Blur and
 * Spin Blur — the blurs Photoshop places with pins on the canvas — and the
 * Effects, Motion Effects and Noise that go with them. One filter holds any
 * mix of them, as Photoshop's single "Blur Gallery" smart filter does.
 *
 * Pure functions of their input, like the other blurs, so they run in the
 * Web Worker. The order things happen in:
 *
 *  1. Path Blur — every pixel is smeared along a flow field drawn from the
 *     paths (each pixel follows the curve, not a straight line), with
 *     taper, strobe and rear-sync flash.
 *  2. Spin Blur — each ellipse turns about its centre; its rim fades out.
 *  3. Field, Iris and Tilt-Shift — together they give every pixel its own
 *     blur radius. The picture is blurred with a disc (a lens's bokeh) at a
 *     ladder of radii and each pixel mixes the two rungs nearest its own,
 *     so the cost doesn't grow with the number of pins. Light Bokeh
 *     brightens highlights first so they bloom into discs; Bokeh Color
 *     saturates them; Tilt-Shift's Distortion streaks them.
 *  4. Noise — grain put back where the picture was blurred, so blurred and
 *     sharp areas match.
 *
 * Everything works on premultiplied colour, so see-through pixels never
 * darken what is drawn and a layer's edge softens with its colour.
 */
import type {
  BlurGallerySettings,
  BlurGalleryTool,
  FieldBlurPin,
  GalleryPoint,
  IrisBlurPin,
  PathBlurPath,
  SpinBlurPin,
  TiltShiftPin,
} from "../../types";
import type { Pixels } from "./noise";
import { prng } from "./noise";
import { gaussianPlane, kernelOp } from "./blur";
import { progressSpan } from "../jobs/progress";

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const smooth = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
};
const RAD = Math.PI / 180;
/** Length of (x, y). Math.hypot is several times slower, and this is in every inner loop. */
const len2 = (x: number, y: number) => Math.sqrt(x * x + y * y);

/* -------------------------------------------------------------------------
 * The catalogue: labels, limits, defaults
 * ---------------------------------------------------------------------- */

export const BLUR_GALLERY_TOOLS: { tool: BlurGalleryTool; label: string; description: string }[] = [
  { tool: "field", label: "Field Blur", description: "Blur set by pins anywhere on the layer; between pins it blends smoothly. A pin at 0 px keeps that spot sharp." },
  { tool: "iris", label: "Iris Blur", description: "A sharp ellipse — or rounded rectangle — that blurs towards its edge and beyond, like a shallow depth of field." },
  { tool: "tiltShift", label: "Tilt-Shift", description: "A sharp band that blurs away on both sides — the miniature look of a tilt-shift lens." },
  { tool: "path", label: "Path Blur", description: "Motion that follows paths you draw. Each pixel smears along the curve, with taper, strobe and rear-sync flash." },
  { tool: "spin", label: "Spin Blur", description: "Turns what lies inside an ellipse about its centre — wheels, fans, propellers." },
];

export const galleryToolLabel = (tool: BlurGalleryTool) => BLUR_GALLERY_TOOLS.find((t) => t.tool === tool)?.label ?? tool;

/** Numeric limits of the Blur Gallery's controls, as in Photoshop. */
export const GALLERY_LIMITS = {
  blur: { min: 0, max: 500 },
  spinAngle: { min: 0, max: 360 },
  speed: { min: 0, max: 500 },
  endSpeed: { min: 0, max: 1000 },
  percent: { min: 0, max: 100 },
  distortion: { min: -100, max: 100 },
  flashes: { min: 1, max: 100 },
  duration: { min: 0, max: 360 },
  levels: { min: 0, max: 255 },
  /** Most pins of one kind, most paths, most points on a path. */
  pins: 32,
  points: 64,
} as const;

let pinCounter = 0;
/** Short ids for pins: unique within a filter, stable while it is edited. */
export const pinId = () => {
  pinCounter = (pinCounter + 1) % 0x7fffffff;
  return `p${Date.now().toString(36)}${pinCounter.toString(36)}`;
};

export const newFieldPin = (at: GalleryPoint = { x: 0.5, y: 0.5 }, blur = 15): FieldBlurPin => ({ id: pinId(), ...at, blur });

export const newIrisPin = (at: GalleryPoint = { x: 0.5, y: 0.5 }, blur = 15): IrisBlurPin => ({
  id: pinId(),
  ...at,
  blur,
  rx: 0.22,
  ry: 0.16,
  rotation: 0,
  roundness: 0,
  feather: 45,
  focus: 100,
});

export const newTiltShiftPin = (at: GalleryPoint = { x: 0.5, y: 0.5 }, blur = 15): TiltShiftPin => ({
  id: pinId(),
  ...at,
  blur,
  angle: 0,
  focus: 0.08,
  feather: 0.18,
  distortion: 0,
  symmetric: false,
});

export const newPath = (points: GalleryPoint[] = [
  { x: 0.3, y: 0.55 },
  { x: 0.5, y: 0.45 },
  { x: 0.7, y: 0.55 },
]): PathBlurPath => ({ id: pinId(), points, startSpeed: 60, endSpeed: 60 });

export const newSpinPin = (at: GalleryPoint = { x: 0.5, y: 0.5 }): SpinBlurPin => ({
  id: pinId(),
  ...at,
  rx: 0.18,
  ry: 0.18,
  rotation: 0,
  angle: 15,
  feather: 12,
});

/** Photoshop's factory settings: no blurs yet. */
export const defaultBlurGallery = (seed = 1): BlurGallerySettings => ({
  kind: "blurGallery",
  enabled: { field: true, iris: true, tiltShift: true, path: true, spin: true },
  field: [],
  iris: [],
  tiltShift: [],
  paths: [],
  spin: [],
  path: { speed: 50, taper: 0, centered: true, flash: "basic" },
  effects: { bokeh: 0, bokehColor: 0, lightLow: 191, lightHigh: 255 },
  motion: { strobeStrength: 0, strobeFlashes: 2, strobeDuration: 10 },
  noise: { type: "gaussian", amount: 0, size: 25, roughness: 50, color: 0, highlights: 100 },
  highQuality: false,
  seed,
});

/** Add one pin (or path) of a tool, as picking it from Filter ▸ Blur Gallery does. */
export const withNewPin = (s: BlurGallerySettings, tool: BlurGalleryTool, at?: GalleryPoint): BlurGallerySettings => {
  const enabled = { ...s.enabled, [tool]: true };
  switch (tool) {
    case "field":
      return { ...s, enabled, field: [...s.field, newFieldPin(at)].slice(-GALLERY_LIMITS.pins) };
    case "iris":
      return { ...s, enabled, iris: [...s.iris, newIrisPin(at)].slice(-GALLERY_LIMITS.pins) };
    case "tiltShift":
      return { ...s, enabled, tiltShift: [...s.tiltShift, newTiltShiftPin(at)].slice(-GALLERY_LIMITS.pins) };
    case "path":
      return { ...s, enabled, paths: [...s.paths, newPath()].slice(-GALLERY_LIMITS.pins) };
    case "spin":
      return { ...s, enabled, spin: [...s.spin, newSpinPin(at)].slice(-GALLERY_LIMITS.pins) };
  }
};

/** How many pins (or paths) of each tool are switched on and would do something. */
export const activeTools = (s: BlurGallerySettings): BlurGalleryTool[] =>
  (["field", "iris", "tiltShift", "path", "spin"] as const).filter((t) => s.enabled[t] && pinsOf(s, t).length > 0);

export const pinsOf = (s: BlurGallerySettings, tool: BlurGalleryTool): { id: string }[] =>
  tool === "field" ? s.field : tool === "iris" ? s.iris : tool === "tiltShift" ? s.tiltShift : tool === "path" ? s.paths : s.spin;

/** "Iris ×2 · Spin · Bokeh 30 %" */
export const galleryLabel = (s: BlurGallerySettings): string => {
  const parts = activeTools(s).map((t) => {
    const n = pinsOf(s, t).length;
    return `${galleryToolLabel(t).replace(" Blur", "")}${n > 1 ? ` ×${n}` : ""}`;
  });
  if (!parts.length) return "No blurs";
  if (s.effects.bokeh > 0 && (s.enabled.field || s.enabled.iris || s.enabled.tiltShift)) parts.push(`Bokeh ${s.effects.bokeh} %`);
  if (s.motion.strobeStrength > 0 && (s.enabled.path || s.enabled.spin)) parts.push(`Strobe ${s.motion.strobeStrength} %`);
  if (s.noise.amount > 0) parts.push(`Noise ${s.noise.amount} %`);
  return parts.join(" · ");
};

/**
 * How far the gallery spreads what is drawn past its edge, in document
 * pixels: the largest blur radius, plus the longest motion.
 */
export const galleryReach = (s: BlurGallerySettings): number => {
  let lens = 0;
  if (s.enabled.field) for (const p of s.field) lens = Math.max(lens, p.blur);
  if (s.enabled.iris) for (const p of s.iris) lens = Math.max(lens, p.blur);
  if (s.enabled.tiltShift) for (const p of s.tiltShift) lens = Math.max(lens, p.blur * (1 + Math.abs(p.distortion) / 100));
  let motion = 0;
  if (s.enabled.path) for (const p of s.paths) motion = Math.max(motion, p.startSpeed, p.endSpeed);
  motion *= s.path.speed / 100;
  if (s.path.centered) motion /= 2;
  return lens + motion;
};

/* -------------------------------------------------------------------------
 * Where the layer is in the buffer
 * ---------------------------------------------------------------------- */

/** The layer's box inside the (padded) buffer, and the scale of its units. */
export interface GalleryFrame {
  /** Buffer px of the box's top-left corner. */
  ox: number;
  oy: number;
  /** The box's size in buffer px. */
  w: number;
  h: number;
  /** Buffer px of one "size" unit (the box's longer side). */
  L: number;
  /** Buffer px per document pixel. */
  px: number;
}

export const galleryFrame = (W: number, H: number, pxScale: number, pad = 0): GalleryFrame => {
  const w = Math.max(1, W - 2 * pad);
  const h = Math.max(1, H - 2 * pad);
  return { ox: pad, oy: pad, w, h, L: Math.max(w, h), px: pxScale };
};

/** A layer point (0–1) in buffer pixels: the centre of the pixel it falls on, as Radial Blur places its centre. */
const at = (f: GalleryFrame, p: GalleryPoint) => ({ x: f.ox + p.x * f.w - 0.5, y: f.oy + p.y * f.h - 0.5 });

/* -------------------------------------------------------------------------
 * Planes (premultiplied colour + alpha)
 * ---------------------------------------------------------------------- */

type Planes = [Float32Array, Float32Array, Float32Array, Float32Array];

const toPlanes = (img: Pixels): Planes => {
  const n = img.width * img.height;
  const d = img.data;
  const p: Planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i += 1) {
    const a = d[i * 4 + 3];
    const k = a / 255;
    p[0][i] = d[i * 4] * k;
    p[1][i] = d[i * 4 + 1] * k;
    p[2][i] = d[i * 4 + 2] * k;
    p[3][i] = a;
  }
  return p;
};

const fromPlanes = (p: Planes, W: number, H: number): Pixels => {
  const n = W * H;
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i += 1) {
    const a = p[3][i];
    out[i * 4 + 3] = a;
    if (a >= 0.5) {
      const k = 255 / a;
      out[i * 4] = p[0][i] * k;
      out[i * 4 + 1] = p[1][i] * k;
      out[i * 4 + 2] = p[2][i] * k;
    }
  }
  return { width: W, height: H, data: out };
};

const copyPlanes = (p: Planes): Planes => [new Float32Array(p[0]), new Float32Array(p[1]), new Float32Array(p[2]), new Float32Array(p[3])];

/** The planes as one RGBA buffer: the motion blurs read four channels at a time, and this keeps them together in memory. */
type Interleaved = Float32Array;
const interleave = (p: Planes): Interleaved => {
  const n = p[0].length;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i += 1) {
    out[i * 4] = p[0][i];
    out[i * 4 + 1] = p[1][i];
    out[i * 4 + 2] = p[2][i];
    out[i * 4 + 3] = p[3][i];
  }
  return out;
};

/** Bilinear sample of all four channels at (x, y), edges repeated, added into `acc` with weight `w`. */
const sampleInto = (q: Interleaved, W: number, H: number, x: number, y: number, w: number, acc: Float64Array) => {
  const sx = x < 0 ? 0 : x > W - 1 ? W - 1 : x;
  const sy = y < 0 ? 0 : y > H - 1 ? H - 1 : y;
  const x0 = sx | 0;
  const y0 = sy | 0;
  const fx = sx - x0;
  const fy = sy - y0;
  const i00 = (y0 * W + x0) * 4;
  const i10 = x0 < W - 1 ? i00 + 4 : i00;
  const i01 = y0 < H - 1 ? i00 + W * 4 : i00;
  const i11 = i01 + (i10 - i00);
  const w00 = (1 - fx) * (1 - fy) * w;
  const w10 = fx * (1 - fy) * w;
  const w01 = (1 - fx) * fy * w;
  const w11 = fx * fy * w;
  acc[0] += q[i00] * w00 + q[i10] * w10 + q[i01] * w01 + q[i11] * w11;
  acc[1] += q[i00 + 1] * w00 + q[i10 + 1] * w10 + q[i01 + 1] * w01 + q[i11 + 1] * w11;
  acc[2] += q[i00 + 2] * w00 + q[i10 + 2] * w10 + q[i01 + 2] * w01 + q[i11 + 2] * w11;
  acc[3] += q[i00 + 3] * w00 + q[i10 + 3] * w10 + q[i01 + 3] * w01 + q[i11 + 3] * w11;
};

/* -------------------------------------------------------------------------
 * Motion Effects: how an exposure is weighted along its motion
 * ---------------------------------------------------------------------- */

interface Exposure {
  /** 0–1 */
  strobe: number;
  flashes: number;
  /** Width of each flash, as a fraction of the exposure. */
  flashWidth: number;
  /** 0–1: the trail fades out towards its start. */
  taper: number;
  centered: boolean;
  rearSync: boolean;
}

/**
 * The weight of the sample `t` of the way through an exposure of `n`
 * samples. Strobe lights a few short flashes over a dim continuous light;
 * every flash is at least one sample wide, so none is ever missed.
 */
const exposureWeight = (e: Exposure, t: number, n: number): number => {
  let w = 1;
  if (e.strobe > 0) {
    const half = Math.max(e.flashWidth / 2, 0.5 / Math.max(1, n - 1));
    let lit = 0;
    for (let j = 0; j < e.flashes; j += 1) {
      const c = e.flashes === 1 ? 0.5 : j / (e.flashes - 1);
      const d = Math.abs(t - c);
      if (d < half) lit = Math.max(lit, 1 - d / half);
    }
    // A dim continuous light, plus the flashes.
    w = 1 - e.strobe + e.strobe * lit;
  }
  if (e.taper > 0) w *= e.centered ? 1 - e.taper * Math.abs(2 * t - 1) * 0.95 : 1 - e.taper * (1 - t) * 0.95;
  return Math.max(0, w);
};

const exposureOf = (s: BlurGallerySettings, withPath: boolean): Exposure => ({
  strobe: clamp(s.motion.strobeStrength, 0, 100) / 100,
  flashes: clamp(Math.round(s.motion.strobeFlashes), 1, 100),
  flashWidth: clamp(s.motion.strobeDuration, 0, 360) / 360 / Math.max(1, s.motion.strobeFlashes),
  taper: withPath ? clamp(s.path.taper, 0, 100) / 100 : 0,
  centered: withPath ? s.path.centered : true,
  rearSync: withPath && s.path.flash === "rearSync",
});

/* -------------------------------------------------------------------------
 * Path Blur
 * ---------------------------------------------------------------------- */

/** A smooth curve through the points (Catmull-Rom), as a polyline in buffer px with each vertex's share of the length. */
export const pathPolyline = (pts: { x: number; y: number }[], steps = 10): { x: number; y: number; s: number }[] => {
  if (pts.length < 2) return pts.map((p) => ({ ...p, s: 0 }));
  const out: { x: number; y: number; s: number }[] = [];
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    for (let k = 0; k < steps; k += 1) {
      const t = k / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push({ x: f(p0.x, p1.x, p2.x, p3.x), y: f(p0.y, p1.y, p2.y, p3.y), s: 0 });
    }
  }
  const last = pts[pts.length - 1];
  out.push({ x: last.x, y: last.y, s: 0 });
  let total = 0;
  for (let i = 1; i < out.length; i += 1) {
    total += len2(out[i].x - out[i - 1].x, out[i].y - out[i - 1].y);
    out[i].s = total;
  }
  for (const p of out) p.s = total > 0 ? p.s / total : 0;
  return out;
};

/**
 * The motion every pixel had: a vector field on a coarse grid. Near a
 * path a pixel moves along it at the speed set for that stretch (End Point
 * Speed, blended from one end to the other); between paths the motions
 * blend by inverse squared distance.
 */
const pathField = (paths: PathBlurPath[], s: BlurGallerySettings, f: GalleryFrame, W: number, H: number, g: number) => {
  const gw = Math.ceil((W - 1) / g) + 1;
  const gh = Math.ceil((H - 1) / g) + 1;
  const vx = new Float32Array(gw * gh);
  const vy = new Float32Array(gw * gh);
  const speed = clamp(s.path.speed, 0, 500) / 100;
  const lines = paths
    .filter((p) => p.points.length >= 2)
    .map((p) => ({
      poly: pathPolyline(p.points.map((q) => at(f, q))),
      start: p.startSpeed * f.px * speed,
      end: p.endSpeed * f.px * speed,
    }));
  // Softens the field right on a path, so it has no kink there.
  const soft = Math.max(4, 2 * g) ** 2;
  for (let j = 0; j < gh; j += 1) {
    const y = Math.min(H - 1, j * g);
    for (let i = 0; i < gw; i += 1) {
      const x = Math.min(W - 1, i * g);
      let sx = 0;
      let sy = 0;
      let sw = 0;
      for (const ln of lines) {
        let best = Infinity;
        let tx = 0;
        let ty = 0;
        let bs = 0;
        const pl = ln.poly;
        for (let k = 0; k < pl.length - 1; k += 1) {
          const ax = pl[k].x;
          const ay = pl[k].y;
          const dx = pl[k + 1].x - ax;
          const dy = pl[k + 1].y - ay;
          const len2 = dx * dx + dy * dy;
          if (len2 < 1e-9) continue;
          const u = clamp(((x - ax) * dx + (y - ay) * dy) / len2, 0, 1);
          const px = ax + u * dx - x;
          const py = ay + u * dy - y;
          const d2 = px * px + py * py;
          if (d2 < best) {
            best = d2;
            const len = Math.sqrt(len2);
            tx = dx / len;
            ty = dy / len;
            bs = pl[k].s + u * (pl[k + 1].s - pl[k].s);
          }
        }
        if (best === Infinity) continue;
        const w = 1 / (best + soft);
        const mag = ln.start + (ln.end - ln.start) * bs;
        sx += w * tx * mag;
        sy += w * ty * mag;
        sw += w;
      }
      if (sw > 0) {
        vx[j * gw + i] = sx / sw;
        vy[j * gw + i] = sy / sw;
      }
    }
  }
  const field = (x: number, y: number, o: { x: number; y: number }) => {
    const gx = clamp(x / g, 0, gw - 1);
    const gy = clamp(y / g, 0, gh - 1);
    const i0 = Math.min(Math.floor(gx), gw - 2 < 0 ? 0 : gw - 2);
    const j0 = Math.min(Math.floor(gy), gh - 2 < 0 ? 0 : gh - 2);
    const i1 = Math.min(i0 + 1, gw - 1);
    const j1 = Math.min(j0 + 1, gh - 1);
    const fx = gx - i0;
    const fy = gy - j0;
    const a = j0 * gw + i0;
    const b = j0 * gw + i1;
    const c = j1 * gw + i0;
    const d = j1 * gw + i1;
    o.x = (vx[a] * (1 - fx) + vx[b] * fx) * (1 - fy) + (vx[c] * (1 - fx) + vx[d] * fx) * fy;
    o.y = (vy[a] * (1 - fx) + vy[b] * fx) * (1 - fy) + (vy[c] * (1 - fx) + vy[d] * fx) * fy;
  };
  return field;
};

/**
 * Samples along the streamline through (x, y): `back` steps of `h` px
 * against the flow and `ahead` with it, each weighted by `weight(t)` (t = 0
 * at the start of the motion, 1 at its end). Adds into `acc`; returns the
 * total weight. With `far`, also leaves the last sample behind (where the
 * motion ended) there.
 */
const traceFlow = (
  p: Interleaved,
  W: number,
  H: number,
  field: (x: number, y: number, o: { x: number; y: number }) => void,
  x: number,
  y: number,
  h: number,
  back: number,
  ahead: number,
  t0: number,
  dt: number,
  weight: (t: number) => number,
  acc: Float64Array,
  far?: Float64Array
): number => {
  const v = { x: 0, y: 0 };
  let sw = 0;
  const take = (t: number, qx: number, qy: number) => {
    const w = weight(t);
    if (w <= 0) return;
    sampleInto(p, W, H, qx, qy, w, acc);
    sw += w;
  };
  take(t0, x, y);
  for (const dir of [-1, 1]) {
    const steps = dir < 0 ? back : ahead;
    let qx = x;
    let qy = y;
    let dx = 0;
    let dy = 0;
    for (let k = 1; k <= steps; k += 1) {
      field(qx, qy, v);
      const l = len2(v.x, v.y);
      if (l > 1e-3) {
        dx = v.x / l;
        dy = v.y / l;
      }
      qx += dir * dx * h;
      qy += dir * dy * h;
      // Behind the pixel lies where its content was later in the exposure.
      take(t0 - dir * k * dt, qx, qy);
    }
    if (far && dir < 0) {
      far.fill(0);
      sampleInto(p, W, H, qx, qy, 1, far);
    }
  }
  return sw;
};

/** Samples for the coarse pass over a motion `len` px long: about √len, so cost grows slowly; the fine pass fills the gaps. */
const coarseSamples = (len: number, cap: number) => clamp(len <= 6 ? Math.ceil(len) + 1 : Math.ceil(Math.sqrt(2.5 * len)) + 1, 2, cap);

/** How much of the result the sharp copy of Rear Sync Flash is. */
const REAR_SYNC = 0.4;

/**
 * Path Blur over the planes. Each pixel gathers what passed over it during
 * the exposure by tracing the flow back along its streamline — so the
 * smear curves with the path. Two passes: a coarse one with the exposure's
 * weighting (strobe, taper), then a short even one that smooths between
 * its samples — the same continuous smear for a fraction of the samples.
 * Writes the blurriness (0–1) into `mask`.
 */
const applyPathBlur = (p: Planes, W: number, H: number, s: BlurGallerySettings, f: GalleryFrame, mask: Float32Array): Planes => {
  const g = s.highQuality ? 2 : 4;
  const field = pathField(s.paths, s, f, W, H, g);
  const cap = s.highQuality ? 64 : 28;
  const e = exposureOf(s, true);
  const n4 = W * H;
  const src = interleave(p);
  const coarse = copyPlanes(p);
  const steps = new Float32Array(n4);
  const sharp: Planes | null = e.rearSync ? copyPlanes(p) : null;
  const v = { x: 0, y: 0 };
  const acc = new Float64Array(4);
  const far = new Float64Array(4);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      field(x, y, v);
      const len = len2(v.x, v.y);
      if (len < 0.5) continue;
      const i = y * W + x;
      const n = coarseSamples(len, cap);
      // Trailing: every sample lies behind the pixel; centred: half behind, half ahead. The farthest back is t = 1.
      const back = e.centered ? Math.floor((n - 1) / 2) : n - 1;
      acc.fill(0);
      const h = len / (n - 1);
      const sw = traceFlow(src, W, H, field, x, y, h, back, n - 1 - back, 1 - back / (n - 1), 1 / (n - 1), (t) => exposureWeight(e, t, n), acc, sharp ? far : undefined);
      if (sw > 0) for (let c = 0; c < 4; c += 1) coarse[c][i] = acc[c] / sw;
      if (sharp) for (let c = 0; c < 4; c += 1) sharp[c][i] = far[c];
      steps[i] = h;
      mask[i] = Math.max(mask[i], Math.min(1, len / 3));
    }
  }
  // The fine pass: an even smear one coarse step long, centred — short enough to take straight.
  const out = copyPlanes(coarse);
  const coarseI = interleave(coarse);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      const h = steps[i];
      if (h > 1) {
        field(x, y, v);
        const l = len2(v.x, v.y);
        const ux = l > 1e-3 ? v.x / l : 0;
        const uy = l > 1e-3 ? v.y / l : 0;
        const m = clamp(Math.ceil(h) + 1, 2, 32);
        acc.fill(0);
        for (let k = 0; k < m; k += 1) {
          const t = (k / (m - 1) - 0.5) * h;
          sampleInto(coarseI, W, H, x + ux * t, y + uy * t, 1, acc);
        }
        for (let c = 0; c < 4; c += 1) out[c][i] = acc[c] / m;
      }
      if (sharp && h > 0) for (let c = 0; c < 4; c += 1) out[c][i] = out[c][i] * (1 - REAR_SYNC) + sharp[c][i] * REAR_SYNC;
    }
  }
  return out;
};

/* -------------------------------------------------------------------------
 * Spin Blur
 * ---------------------------------------------------------------------- */

/** The ellipse's axes in buffer px: unit vectors along its own x and y, and its semi-axes. */
const ellipseAxes = (f: GalleryFrame, rx: number, ry: number, rotation: number) => {
  const r = rotation * RAD;
  return {
    ex: { x: Math.cos(r), y: -Math.sin(r) },
    ey: { x: Math.sin(r), y: Math.cos(r) },
    a: Math.max(0.5, rx * f.L),
    b: Math.max(0.5, ry * f.L),
  };
};

/**
 * Spin Blur for one pin: each pixel inside the ellipse gathers along its
 * own elliptical orbit. As with Path Blur, a coarse weighted pass and a
 * short even one between its samples.
 */
const applySpin = (p: Planes, W: number, H: number, pin: SpinBlurPin, s: BlurGallerySettings, f: GalleryFrame, mask: Float32Array): Planes => {
  const theta = clamp(pin.angle, 0, 360) * RAD;
  if (theta <= 0) return p;
  const c = at(f, pin);
  const { ex, ey, a, b } = ellipseAxes(f, pin.rx, pin.ry, pin.rotation);
  const inner = 1 - clamp(pin.feather, 0, 100) / 100;
  const cap = s.highQuality ? 72 : 32;
  const e = exposureOf(s, false);
  const reach = Math.max(a, b);
  const x0 = Math.max(0, Math.floor(c.x - reach));
  const x1 = Math.min(W - 1, Math.ceil(c.x + reach));
  const y0 = Math.max(0, Math.floor(c.y - reach));
  const y1 = Math.min(H - 1, Math.ceil(c.y + reach));
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if (bw <= 0 || bh <= 0) return p;
  const acc = new Float64Array(4);
  /** Gather `n` samples over `span` radians of the orbit through local (rho, phi), centred, weighted. */
  const orbit = (src: Interleaved, rho: number, phi: number, span: number, n: number, weight: (t: number) => number) => {
    acc.fill(0);
    let sw = 0;
    for (let k = 0; k < n; k += 1) {
      const t = n === 1 ? 0.5 : k / (n - 1);
      const w = weight(t);
      if (w <= 0) continue;
      const ang = phi + span * (t - 0.5);
      const lu = rho * Math.cos(ang) * a;
      const lv = rho * Math.sin(ang) * b;
      sampleInto(src, W, H, c.x + ex.x * lu + ey.x * lv, c.y + ex.y * lu + ey.y * lv, w, acc);
      sw += w;
    }
    return sw;
  };
  // Per pixel of the box: its place on its orbit, how much it spins, and the coarse pass's step.
  const RHO = new Float32Array(bw * bh);
  const PHI = new Float32Array(bw * bh);
  const MIX = new Float32Array(bw * bh);
  const STEP = new Float32Array(bw * bh);
  const pI = interleave(p);
  const coarse = copyPlanes(p);
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = x - c.x;
      const dy = y - c.y;
      const u = (dx * ex.x + dy * ex.y) / a;
      const v = (dx * ey.x + dy * ey.y) / b;
      const rho = len2(u, v);
      if (rho >= 1) continue;
      const m = rho <= inner ? 1 : 1 - smooth((rho - inner) / Math.max(1e-6, 1 - inner));
      const arc = theta * rho * Math.max(a, b);
      if (m <= 0 || arc < 0.5) continue;
      const n = coarseSamples(arc, cap);
      const phi = Math.atan2(v, u);
      const sw = orbit(pI, rho, phi, theta, n, (t) => exposureWeight(e, t, n));
      if (sw <= 0) continue;
      const i = y * W + x;
      for (let ch = 0; ch < 4; ch += 1) coarse[ch][i] = acc[ch] / sw;
      const j = (y - y0) * bw + (x - x0);
      RHO[j] = rho;
      PHI[j] = phi;
      MIX[j] = m;
      STEP[j] = theta / (n - 1);
      mask[i] = Math.max(mask[i], m * Math.min(1, arc / 3));
    }
  }
  const out = copyPlanes(p);
  const one = () => 1;
  const coarseI = interleave(coarse);
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const j = (y - y0) * bw + (x - x0);
      const m = MIX[j];
      if (m <= 0) continue;
      const i = y * W + x;
      const stepArc = STEP[j] * RHO[j] * Math.max(a, b);
      let res: number[];
      if (stepArc > 1) {
        const n = clamp(Math.ceil(stepArc) + 1, 2, 32);
        const sw = orbit(coarseI, RHO[j], PHI[j], STEP[j], n, one);
        res = [acc[0] / sw, acc[1] / sw, acc[2] / sw, acc[3] / sw];
      } else res = [coarse[0][i], coarse[1][i], coarse[2][i], coarse[3][i]];
      for (let ch = 0; ch < 4; ch += 1) out[ch][i] = p[ch][i] + (res[ch] - p[ch][i]) * m;
    }
  }
  return out;
};

/* -------------------------------------------------------------------------
 * Field, Iris and Tilt-Shift: a blur radius per pixel
 * ---------------------------------------------------------------------- */

/** How blurred an Iris leaves the point (dx, dy) from its centre, 0–1 of its Blur. */
export const irisShape = (pin: IrisBlurPin, f: GalleryFrame) => {
  const { ex, ey, a, b } = ellipseAxes(f, pin.rx, pin.ry, pin.rotation);
  // Roundness squares the ellipse off: a superellipse, 2 (ellipse) up to 24 (all but a rectangle).
  const k = 2 + (clamp(pin.roundness, 0, 100) / 100) * 22;
  const inner = 1 - clamp(pin.feather, 0, 100) / 100;
  const floor = 1 - clamp(pin.focus, 0, 100) / 100;
  return (dx: number, dy: number): number => {
    const u = Math.abs((dx * ex.x + dy * ex.y) / a);
    const v = Math.abs((dx * ey.x + dy * ey.y) / b);
    const d = k === 2 ? len2(u, v) : (u ** k + v ** k) ** (1 / k);
    const t = d >= 1 ? 1 : d <= inner ? 0 : smooth((d - inner) / Math.max(1e-6, 1 - inner));
    return floor + (1 - floor) * t;
  };
};

/** How blurred Tilt-Shift leaves a point at signed distance `sd` (buffer px) from its line, 0–1. */
export const tiltAmount = (pin: TiltShiftPin, f: GalleryFrame, sd: number): number => {
  const focus = Math.max(0, pin.focus) * f.L;
  const feather = Math.max(0, pin.feather) * f.L;
  const d = Math.abs(sd);
  if (d <= focus) return 0;
  if (feather <= 1e-6) return 1;
  return smooth((d - focus) / feather);
};

/** The tilt-shift pin's line normal: positive signed distance is below the band (for angle 0). */
const tiltNormal = (pin: TiltShiftPin) => {
  const r = pin.angle * RAD;
  return { x: Math.sin(r), y: Math.cos(r) };
};

interface LensMap {
  /** Blur radius per pixel, buffer px. */
  r: Float32Array;
  max: number;
  /** Tilt-Shift Distortion: per pixel, how much of the result is streaked (signed: + radial, − tangential), and the streaks' centre. */
  distort: { amount: Float32Array; cx: Float32Array; cy: Float32Array } | null;
}

/**
 * Every pixel's blur radius. Pins of one kind that keep things sharp (Iris,
 * Tilt-Shift) take the sharpest, so each one's subject stays in focus;
 * Field Blur adds on top as blurs do when applied in turn (in quadrature).
 */
export const lensMap = (s: BlurGallerySettings, f: GalleryFrame, W: number, H: number): LensMap | null => {
  const field = s.enabled.field ? s.field : [];
  const iris = s.enabled.iris ? s.iris : [];
  const tilt = s.enabled.tiltShift ? s.tiltShift : [];
  if (!field.length && !iris.length && !tilt.length) return null;
  const n = W * H;
  const r = new Float32Array(n);
  const fp = field.map((p) => ({ ...at(f, p), blur: Math.max(0, p.blur) * f.px }));
  const ip = iris.map((p) => ({ amount: irisShape(p, f), c: at(f, p), blur: Math.max(0, p.blur) * f.px }));
  const tp = tilt.map((p) => ({ pin: p, c: at(f, p), nrm: tiltNormal(p), blur: Math.max(0, p.blur) * f.px }));
  const distorting = tp.some((t) => t.pin.distortion !== 0 && t.blur > 0);
  const distort = distorting ? { amount: new Float32Array(n), cx: new Float32Array(n), cy: new Float32Array(n) } : null;
  let max = 0;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      let rf = 0;
      if (fp.length === 1) rf = fp[0].blur;
      else if (fp.length > 1) {
        let sw = 0;
        let sv = 0;
        let exact = -1;
        for (let k = 0; k < fp.length; k += 1) {
          const dx = x - fp[k].x;
          const dy = y - fp[k].y;
          const d2 = dx * dx + dy * dy;
          if (d2 < 0.25) {
            exact = k;
            break;
          }
          const w = 1 / d2;
          sw += w;
          sv += w * fp[k].blur;
        }
        rf = exact >= 0 ? fp[exact].blur : sv / sw;
      }
      let focus = Infinity;
      let winner = -1;
      for (const q of ip) {
        const v = q.blur * q.amount(x - q.c.x, y - q.c.y);
        if (v < focus) focus = v;
      }
      for (let k = 0; k < tp.length; k += 1) {
        const q = tp[k];
        const sd = (x - q.c.x) * q.nrm.x + (y - q.c.y) * q.nrm.y;
        const v = q.blur * tiltAmount(q.pin, f, sd);
        if (v < focus) {
          focus = v;
          winner = k;
        }
      }
      if (focus === Infinity) focus = 0;
      const total = Math.sqrt(rf * rf + focus * focus);
      r[i] = total;
      if (total > max) max = total;
      if (distort && winner >= 0) {
        const q = tp[winner];
        const sd = (x - q.c.x) * q.nrm.x + (y - q.c.y) * q.nrm.y;
        if (q.pin.distortion !== 0 && (q.pin.symmetric || sd > 0)) {
          const t = tiltAmount(q.pin, f, sd);
          distort.amount[i] = (clamp(q.pin.distortion, -100, 100) / 100) * t;
          distort.cx[i] = q.c.x;
          distort.cy[i] = q.c.y;
        }
      }
    }
  }
  return { r, max, distort };
};

/** The radii the picture is blurred at: 0, then rising geometrically to the largest needed. */
export const lensLevels = (max: number, hq: boolean): number[] => {
  if (max < 0.5) return [0];
  const ratio = hq ? 1.3 : 1.6;
  const levels = [0, Math.min(1, max)];
  while (levels[levels.length - 1] < max - 1e-6) {
    const next = levels[levels.length - 1] * ratio;
    // A last rung barely above the one before is wasted: stretch that one instead.
    if (next * (1 + (ratio - 1) / 3) >= max) {
      if (max / levels[levels.length - 1] < 1 + (ratio - 1) / 3) levels[levels.length - 1] = max;
      else levels.push(max);
      break;
    }
    levels.push(next);
  }
  return levels;
};

const DISC = (u: number, v: number) => u * u + v * v <= 1;

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b;

/** Blur each pixel by its own radius: a disc blur at each level, each pixel mixing the two levels either side of its radius. */
const applyLensBlur = (p: Planes, W: number, H: number, map: LensMap, s: BlurGallerySettings, mask: Float32Array): Planes => {
  const n = W * H;
  const levels = lensLevels(map.max, s.highQuality);
  if (levels.length < 2) return p;
  // Where each pixel falls on the ladder.
  const pos = new Float32Array(n);
  const used = new Uint8Array(levels.length);
  // The rows each level is needed on: only those are blurred at that level.
  const rowLo = new Int32Array(levels.length).fill(H);
  const rowHi = new Int32Array(levels.length).fill(-1);
  for (let i = 0; i < n; i += 1) {
    const r = map.r[i];
    let k = 0;
    while (k < levels.length - 2 && levels[k + 1] < r) k += 1;
    const span = levels[k + 1] - levels[k];
    const t = span > 0 ? clamp((r - levels[k]) / span, 0, 1) : 0;
    pos[i] = k + t;
    const y = (i / W) | 0;
    used[k] = 1;
    if (y < rowLo[k]) rowLo[k] = y;
    if (y > rowHi[k]) rowHi[k] = y;
    if (t > 0) {
      used[k + 1] = 1;
      if (y < rowLo[k + 1]) rowLo[k + 1] = y;
      if (y > rowHi[k + 1]) rowHi[k + 1] = y;
    }
    mask[i] = Math.max(mask[i], Math.min(1, r / 3));
  }
  // Light Bokeh: highlights inside the Light Range are brightened before the blur so they bloom into bright discs.
  const fx = s.effects;
  // At 100 % a highlight is 4.5× as bright before the blur: it blooms into a disc without burning out every light tone.
  const boost = (clamp(fx.bokeh, 0, 100) / 100) * 3.5;
  const lo = clamp(Math.min(fx.lightLow, fx.lightHigh), 0, 255);
  const hi = clamp(Math.max(fx.lightLow, fx.lightHigh), 0, 255);
  // Fully on inside the range, fading over 8 levels outside it (none past white or black).
  const inRange = (l: number) => (l >= lo ? 1 : clamp((l - lo + 8) / 8, 0, 1)) * (l <= hi || hi >= 255 ? 1 : clamp((hi + 8 - l) / 8, 0, 1));
  const highlight = (i: number) => {
    const a = p[3][i];
    if (a < 0.5) return 0;
    const l = (luma(p[0][i], p[1][i], p[2][i]) * 255) / a;
    return inRange(l);
  };
  let gain: Float32Array | null = null;
  let hl: Float32Array | null = null;
  if (boost > 0 || fx.bokehColor > 0) {
    hl = new Float32Array(n);
    for (let i = 0; i < n; i += 1) hl[i] = highlight(i);
  }
  if (boost > 0 && hl) {
    gain = new Float32Array(n);
    for (let i = 0; i < n; i += 1) gain[i] = 1 + boost * hl[i] * Math.min(1, map.r[i] / 2);
  }
  const hq = s.highQuality;
  /**
   * One level's blur over just the band of rows it is needed on (plus the
   * blur's reach). Big discs are blurred on a reduced copy — past a few
   * pixels nothing finer survives anyway — and below 3 px, where no disc
   * shape could show, a Gaussian of the same spread stands in (High
   * Quality keeps true discs throughout).
   */
  const levelOp = (r: number) => {
    const disc = hq || r >= 3 ? kernelOp(r, DISC, hq ? 12 : 6) : null;
    const reach = Math.ceil(disc ? r : r * 1.5) + 2 + Math.ceil(r / 6) * 2;
    return (plane: Float32Array, y0: number, y1: number): { res: Float32Array; from: number } => {
      const a = Math.max(0, y0 - reach);
      const b = Math.min(H - 1, y1 + reach);
      const band = new Float32Array(plane.subarray(a * W, (b + 1) * W));
      const res = disc ? disc(band, W, b - a + 1) : gaussianPlane(band, W, b - a + 1, (r + 0.5) / 2);
      return { res, from: a };
    };
  };
  const ops = levels.map((r, k) => (k === 0 || !used[k] ? null : levelOp(r)));
  const out: Planes = [new Float32Array(n), new Float32Array(n), new Float32Array(n), new Float32Array(n)];
  let opaque = true;
  for (let i = 0; i < n && opaque; i += 1) if (p[3][i] !== 255) opaque = false;
  if (opaque) out[3].fill(255);
  for (let c = 0; c < (opaque ? 3 : 4); c += 1) {
    let base = p[c];
    if (gain && c < 3) {
      base = new Float32Array(p[c]);
      for (let i = 0; i < n; i += 1) base[i] *= gain[i];
    }
    const o = out[c];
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
  // Bokeh Color: the bright discs keep (and gain) their colour rather than washing out to white.
  if (fx.bokehColor > 0 && hl) {
    const sat = (clamp(fx.bokehColor, 0, 100) / 100) * 1.5;
    // The highlight spreads with the blur, so measure it on the result.
    for (let i = 0; i < n; i += 1) {
      const a = out[3][i];
      if (a < 0.5) continue;
      const l = (luma(out[0][i], out[1][i], out[2][i]) * 255) / a;
      const k = sat * inRange(l) * Math.min(1, map.r[i] / 2);
      if (k <= 0) continue;
      const y = luma(out[0][i], out[1][i], out[2][i]);
      for (let ch = 0; ch < 3; ch += 1) out[ch][i] = Math.max(0, y + (out[ch][i] - y) * (1 + k));
    }
  }
  return out;
};

/**
 * Tilt-Shift's Distortion: the blur becomes a streak — outwards from the
 * pin for positive values (like a zoom), around it for negative ones —
 * where the band's blur is, below it or (Symmetric) on both sides.
 */
const applyDistortion = (blurred: Planes, src: Planes, W: number, H: number, map: LensMap, hq: boolean): Planes => {
  const d = map.distort;
  if (!d) return blurred;
  const out = copyPlanes(blurred);
  const acc = new Float64Array(4);
  const cap = hq ? 96 : 40;
  const srcI = interleave(src);
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      const amt = d.amount[i];
      if (!amt) continue;
      const rx = x - d.cx[i];
      const ry = y - d.cy[i];
      const rl = len2(rx, ry);
      if (rl < 1e-3) continue;
      let ux = rx / rl;
      let uy = ry / rl;
      if (amt < 0) [ux, uy] = [-uy, ux];
      const len = 2 * map.r[i] * (1 + Math.abs(amt));
      if (len < 1) continue;
      const n = clamp(Math.ceil(len), 2, cap);
      acc.fill(0);
      for (let k = 0; k < n; k += 1) {
        const t = k / (n - 1) - 0.5;
        sampleInto(srcI, W, H, x + ux * t * len, y + uy * t * len, 1, acc);
      }
      const m = Math.abs(amt);
      for (let c = 0; c < 4; c += 1) out[c][i] = blurred[c][i] + (acc[c] / n - blurred[c][i]) * m;
    }
  }
  return out;
};

/* -------------------------------------------------------------------------
 * Noise
 * ---------------------------------------------------------------------- */

/** Zero-mean, unit-variance noise. */
const noisePlane = (rand: () => number, n: number, gaussian: boolean): Float32Array => {
  const out = new Float32Array(n);
  if (!gaussian) {
    for (let i = 0; i < n; i += 1) out[i] = (rand() * 2 - 1) * Math.sqrt(3);
    return out;
  }
  for (let i = 0; i < n; i += 2) {
    const u = Math.max(1e-12, rand());
    const v = rand();
    const m = Math.sqrt(-2 * Math.log(u));
    out[i] = m * Math.cos(2 * Math.PI * v);
    if (i + 1 < n) out[i + 1] = m * Math.sin(2 * Math.PI * v);
  }
  return out;
};

const normalize = (p: Float32Array) => {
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

/** Grain the size and texture asked for: Size softens it into clumps; Roughness puts fine grain back in them. */
const grainPlane = (rand: () => number, W: number, H: number, s: BlurGallerySettings["noise"], pxScale: number): Float32Array => {
  const n = W * H;
  const gaussian = s.type !== "uniform";
  const white = noisePlane(rand, n, gaussian);
  const sigma = (clamp(s.size, 0, 100) / 100) * 2.5 * Math.max(1, pxScale);
  if (sigma < 0.3) return white;
  const clumps = normalize(gaussianPlane(new Float32Array(white), W, H, sigma));
  const rough = (clamp(s.roughness, 0, 100) / 100) * 0.7;
  const fine = noisePlane(rand, n, gaussian);
  for (let i = 0; i < n; i += 1) clumps[i] = clumps[i] * (1 - rough) + fine[i] * rough;
  return normalize(clumps);
};

/**
 * The Noise panel: grain added only where the picture was blurred (by
 * `mask`), so a blurred background doesn't look smoother than the sharp,
 * grainy subject. Grain is strongest in the midtones, as film grain is;
 * Highlights below 100 % keeps it out of the brightest tones.
 */
export const galleryNoise = (img: Pixels, s: BlurGallerySettings, mask: Float32Array, pxScale: number, seed: number): Pixels => {
  const o = s.noise;
  if (o.amount <= 0) return img;
  const { width: W, height: H, data: d } = img;
  const n = W * H;
  const rand = prng(seed);
  const mono = grainPlane(rand, W, H, o, pxScale);
  const col = clamp(o.color, 0, 100) / 100;
  const chans = col > 0 ? [grainPlane(rand, W, H, o, pxScale), grainPlane(rand, W, H, o, pxScale), grainPlane(rand, W, H, o, pxScale)] : null;
  const norm = 1 / Math.sqrt((1 - col) * (1 - col) + col * col);
  const sigma = (clamp(o.amount, 0, 100) / 100) * 48;
  const keepHigh = clamp(o.highlights, 0, 100) / 100;
  const out = new Uint8ClampedArray(d);
  for (let i = 0; i < n; i += 1) {
    const m = mask[i];
    if (m <= 0 || d[i * 4 + 3] === 0) continue;
    const l = luma(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) / 255;
    let amp = sigma * m;
    amp *= 1 - (1 - keepHigh) * smooth((l - 0.5) / 0.5);
    if (o.type === "grain") amp *= 2 * Math.sqrt(Math.max(0, l * (1 - l))) * 1.2;
    if (amp <= 0) continue;
    for (let c = 0; c < 3; c += 1) {
      const z = chans ? (mono[i] * (1 - col) + chans[c][i] * col) * norm : mono[i];
      out[i * 4 + c] = d[i * 4 + c] + z * amp;
    }
  }
  return { width: W, height: H, data: out };
};

/* -------------------------------------------------------------------------
 * The whole gallery
 * ---------------------------------------------------------------------- */

export interface BlurGalleryResult {
  img: Pixels;
  /** How blurred each pixel ended up, 0–255 — Photoshop's "Save Mask to Channels". */
  mask: Uint8ClampedArray;
}

/**
 * Run the Blur Gallery. `pxScale` is buffer pixels per document pixel;
 * `pad` the transparent margin around the layer (its pins sit on the layer
 * itself, not on the margin).
 */
export const blurGalleryWithMask = (img: Pixels, s: BlurGallerySettings, pxScale = 1, pad = 0): BlurGalleryResult => {
  const { width: W, height: H } = img;
  const n = W * H;
  const f = galleryFrame(W, H, pxScale, pad);
  const mask = new Float32Array(n);
  let p = toPlanes(img);
  let touched = false;
  if (s.enabled.path && s.paths.some((q) => q.points.length >= 2) && s.path.speed > 0) {
    p = progressSpan(0, 0.3, () => applyPathBlur(p, W, H, s, f, mask));
    touched = true;
  }
  if (s.enabled.spin) {
    s.spin.forEach((pin, i) => {
      p = progressSpan(0.3 + (0.2 * i) / s.spin.length, 0.3 + (0.2 * (i + 1)) / s.spin.length, () => applySpin(p, W, H, pin, s, f, mask));
      touched = true;
    });
  }
  const map = lensMap(s, f, W, H);
  if (map && map.max >= 0.5) {
    const before = map.distort ? p : null;
    p = progressSpan(0.5, 0.9, () => applyLensBlur(p, W, H, map, s, mask));
    if (before) p = applyDistortion(p, before, W, H, map, s.highQuality);
    touched = true;
  }
  let out = touched ? fromPlanes(p, W, H) : { ...img, data: new Uint8ClampedArray(img.data) };
  out = galleryNoise(out, s, mask, pxScale, s.seed);
  const m8 = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i += 1) m8[i] = Math.round(mask[i] * 255);
  return { img: out, mask: m8 };
};

export const blurGallery = (img: Pixels, s: BlurGallerySettings, pxScale = 1, pad = 0): Pixels => blurGalleryWithMask(img, s, pxScale, pad).img;
