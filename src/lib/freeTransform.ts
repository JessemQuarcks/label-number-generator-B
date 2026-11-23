/**
 * Free Transform (Ctrl+T), as in Photoshop.
 *
 * A session holds a "frame" — four corners on the label — around the layers
 * being transformed. Every gesture (scale, rotate, skew, distort,
 * perspective) only moves those corners; each layer then follows the
 * projective map from where the frame started to where it is now. Nothing
 * touches the design until the session is applied, so Esc throws it all away
 * and Enter is a single undo step.
 */
import type { LabelElement, Warp, WarpStyle } from "../types";
import { isAdjustmentLayer } from "./adjustments";
import type { Mat3, Pt, Quad } from "./transform";
import {
  add,
  apply,
  boxCorners,
  contentCorners,
  cross,
  dot,
  FLAT_GRID,
  fitElement,
  isConvex,
  isFlatGrid,
  len,
  outlineOf,
  presetGrid,
  quadCenter,
  quadToQuad,
  sub,
} from "./transform";

export type TransformMode = "free" | "scale" | "rotate" | "skew" | "distort" | "perspective" | "warp";

export const TRANSFORM_MODES: { value: TransformMode; label: string }[] = [
  { value: "free", label: "Free Transform" },
  { value: "scale", label: "Scale" },
  { value: "rotate", label: "Rotate" },
  { value: "skew", label: "Skew" },
  { value: "distort", label: "Distort" },
  { value: "perspective", label: "Perspective" },
  { value: "warp", label: "Warp" },
];

export interface TransformSession {
  /** The design and selection it was started on; it ends if they change. */
  designId: string;
  selectionKey: string;
  /** The layers being transformed, as they were at the start. */
  originals: LabelElement[];
  start: Quad;
  frame: Quad;
  mode: TransformMode;
  /** The single layer's warp (null = none). Only one layer can be warped. */
  warp: Warp | null;
  /** Which flip flag a newly mirrored layer toggles. */
  flipAxis: "x" | "y";
}

/** Layers a transform can move: adjustment layers have no box of their own. */
export const transformable = (el: LabelElement) => !isAdjustmentLayer(el);

const boundsQuad = (points: Pt[]): Quad => {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const x1 = Math.max(...xs);
  const y1 = Math.max(...ys);
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
};

/**
 * Start a session on `ids`. One layer is framed by its own (rotated,
 * distorted) box; several by the box around them all.
 */
export const beginTransform = (
  elements: LabelElement[],
  ids: string[],
  opts: { designId: string; selectionKey: string; mode?: TransformMode }
): TransformSession | null => {
  const originals = elements.filter((e) => ids.includes(e.id) && transformable(e));
  if (originals.length === 0) return null;
  const single = originals.length === 1 ? originals[0] : null;
  const start = single ? boxCorners(single) : boundsQuad(originals.flatMap((e) => outlineOf(e)));
  if (Math.abs(cross(sub(start[1], start[0]), sub(start[3], start[0]))) < 1e-9) return null;
  const mode = opts.mode === "warp" && !single ? "free" : opts.mode ?? "free";
  return {
    designId: opts.designId,
    selectionKey: opts.selectionKey,
    originals,
    start,
    frame: start.map((p) => ({ ...p })) as Quad,
    mode,
    warp: single?.warp ?? null,
    flipAxis: "x",
  };
};

export const canWarp = (s: TransformSession) => s.originals.length === 1;

const sameQuad = (a: Quad, b: Quad) => a.every((p, i) => Math.abs(p.x - b[i].x) < 1e-9 && Math.abs(p.y - b[i].y) < 1e-9);

const sameWarp = (a: Warp | null | undefined, b: Warp | null | undefined) => {
  const flatA = !a || isFlatGrid(a.grid);
  const flatB = !b || isFlatGrid(b.grid);
  if (flatA || flatB) return flatA === flatB;
  return a!.grid.every((v, i) => Math.abs(v - b!.grid[i]) < 1e-9);
};

/** Whether applying the session would change anything. */
export const isChanged = (s: TransformSession) =>
  !sameQuad(s.start, s.frame) || (s.originals.length === 1 && !sameWarp(s.originals[0].warp, s.warp));

/** The layer fields the session would write, per layer. */
export const transformPatches = (s: TransformSession): Record<string, Partial<LabelElement>> => {
  const T = quadToQuad(s.start, s.frame);
  const out: Record<string, Partial<LabelElement>> = {};
  if (!T) return out;
  for (const el of s.originals) {
    const corners = contentCorners(el).map((p) => apply(T, p)) as Quad;
    const patch = fitElement(el, corners, s.flipAxis);
    if (s.originals.length === 1 && !sameWarp(el.warp, s.warp)) {
      patch.warp = s.warp && !isFlatGrid(s.warp.grid) ? s.warp : undefined;
    }
    out[el.id] = patch;
  }
  return out;
};

/** The design's layers with the session applied, for a live preview. */
export const previewElements = (elements: LabelElement[], s: TransformSession): LabelElement[] => {
  const patches = transformPatches(s);
  return elements.map((e) => (patches[e.id] ? ({ ...e, ...patches[e.id] } as LabelElement) : e));
};

/* ---------------------------------------------------------------------
 * Gestures: each takes the frame as it was when the drag began
 * ------------------------------------------------------------------ */

/** Corner index for a handle: hx/hy are -1 (left/top) or 1 (right/bottom). */
export const cornerIndex = (hx: number, hy: number) => (hy < 0 ? (hx < 0 ? 0 : 1) : hx < 0 ? 3 : 2);

/** The two corners of a side handle's edge. */
export const edgeCorners = (hx: number, hy: number): [number, number] =>
  hy < 0 ? [0, 1] : hy > 0 ? [3, 2] : hx > 0 ? [1, 2] : [0, 3];

/** The frame's own horizontal and vertical directions (unit vectors). */
const axes = (c: Quad) => {
  const a = add(sub(c[1], c[0]), sub(c[2], c[3]));
  const b = add(sub(c[3], c[0]), sub(c[2], c[1]));
  const la = len(a) || 1;
  const lb = len(b) || 1;
  return { a: { x: a.x / la, y: a.y / la }, b: { x: b.x / lb, y: b.y / lb } };
};

const scaleAlong = (v: Pt, k: number): Pt => ({ x: v.x * k, y: v.y * k });

export const moveFrame = (c: Quad, dx: number, dy: number): Quad => c.map((p) => ({ x: p.x + dx, y: p.y + dy })) as Quad;

export const rotateFrame = (c: Quad, deg: number, pivot: Pt = quadCenter(c)): Quad => {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return c.map((p) => {
    const d = sub(p, pivot);
    return { x: pivot.x + d.x * cos - d.y * sin, y: pivot.y + d.x * sin + d.y * cos };
  }) as Quad;
};

/** The angle (degrees) swept from `from` to `to` about `pivot`; Shift snaps to 15°. */
export const sweep = (pivot: Pt, from: Pt, to: Pt, snap = false) => {
  const a0 = Math.atan2(from.y - pivot.y, from.x - pivot.x);
  const a1 = Math.atan2(to.y - pivot.y, to.x - pivot.x);
  const deg = ((a1 - a0) * 180) / Math.PI;
  return snap ? Math.round(deg / 15) * 15 : deg;
};

/**
 * Scale from a handle. Works in the frame's own axes, so a rotated frame
 * scales along its sides. Corners keep proportions when `keepAspect`.
 */
export const scaleFrame = (
  c: Quad,
  hx: number,
  hy: number,
  delta: Pt,
  opts: { keepAspect: boolean; fromCenter: boolean }
): Quad => {
  const o = c[0];
  const a = sub(c[1], c[0]);
  const b = sub(c[3], c[0]);
  const det = cross(a, b);
  if (Math.abs(det) < 1e-12) return c;
  const toST = (p: Pt) => {
    const d = sub(p, o);
    return { s: cross(d, b) / det, t: cross(a, d) / det };
  };
  const ds = { s: cross(delta, b) / det, t: cross(a, delta) / det };
  const hs = (hx + 1) / 2;
  const ht = (hy + 1) / 2;
  const anchorS = opts.fromCenter ? 0.5 : 1 - hs;
  const anchorT = opts.fromCenter ? 0.5 : 1 - ht;
  let ks = hx ? (hs + ds.s - anchorS) / (hs - anchorS) : 1;
  let kt = hy ? (ht + ds.t - anchorT) / (ht - anchorT) : 1;
  let aS = anchorS;
  let aT = anchorT;
  if (opts.keepAspect) {
    if (hx && hy) {
      const k = Math.abs(ks - 1) > Math.abs(kt - 1) ? ks : kt;
      ks = k;
      kt = k;
    } else if (hx) {
      kt = Math.abs(ks);
      aT = 0.5;
    } else {
      ks = Math.abs(kt);
      aS = 0.5;
    }
  }
  return c.map((p) => {
    const { s, t } = toST(p);
    const s2 = aS + (s - aS) * ks;
    const t2 = aT + (t - aT) * kt;
    return add(o, add(scaleAlong(a, s2), scaleAlong(b, t2)));
  }) as Quad;
};

/** Slide one side along itself (Alt: the opposite side the other way). */
export const skewFrame = (c: Quad, hx: number, hy: number, delta: Pt, symmetric = false): Quad => {
  const { a, b } = axes(c);
  const horizontal = hy !== 0;
  const dir = horizontal ? a : b;
  const move = scaleAlong(dir, dot(delta, dir));
  const [i, j] = edgeCorners(horizontal ? 0 : hx, horizontal ? hy : 0);
  const out = c.map((p) => ({ ...p })) as Quad;
  out[i] = add(out[i], move);
  out[j] = add(out[j], move);
  if (symmetric) {
    const [k, l] = edgeCorners(horizontal ? 0 : -hx, horizontal ? -hy : 0);
    out[k] = sub(out[k], move);
    out[l] = sub(out[l], move);
  }
  return out;
};

/** Skew from a corner: slide whichever side the drag runs along. */
export const skewFromCorner = (c: Quad, hx: number, hy: number, delta: Pt, symmetric = false): Quad => {
  const { a, b } = axes(c);
  return Math.abs(dot(delta, a)) >= Math.abs(dot(delta, b))
    ? skewFrame(c, 0, hy, delta, symmetric)
    : skewFrame(c, hx, 0, delta, symmetric);
};

/** Distort: a corner (or a side's two corners) goes wherever it is dragged. */
export const distortFrame = (c: Quad, hx: number, hy: number, delta: Pt): Quad => {
  const out = c.map((p) => ({ ...p })) as Quad;
  const idx = hx && hy ? [cornerIndex(hx, hy)] : edgeCorners(hx, hy);
  for (const i of idx) out[i] = add(out[i], delta);
  return out;
};

/** Perspective: a corner moves along a side and its neighbour on that side mirrors it. */
export const perspectiveFrame = (c: Quad, hx: number, hy: number, delta: Pt): Quad => {
  if (!(hx && hy)) return skewFrame(c, hx, hy, delta);
  const { a, b } = axes(c);
  const i = cornerIndex(hx, hy);
  const out = c.map((p) => ({ ...p })) as Quad;
  const alongA = Math.abs(dot(delta, a)) >= Math.abs(dot(delta, b));
  const dir = alongA ? a : b;
  const move = scaleAlong(dir, dot(delta, dir));
  const partner = alongA ? cornerIndex(-hx, hy) : cornerIndex(hx, -hy);
  out[i] = add(out[i], move);
  out[partner] = sub(out[partner], move);
  return out;
};

/** Keep corner-pulling gestures from folding the frame inside out. */
export const safeFrame = (previous: Quad, next: Quad) => (isConvex(next) ? next : previous);

/** Mirror the frame about its centre, along its own axes. */
export const flipFrame = (c: Quad, axis: "x" | "y"): Quad =>
  (axis === "x" ? [c[1], c[0], c[3], c[2]] : [c[3], c[2], c[1], c[0]]).map((p) => ({ ...p })) as Quad;

/* ---------------------------------------------------------------------
 * Numeric fields: the frame relative to where it started
 * ------------------------------------------------------------------ */

export interface TransformValues {
  /** Centre of the frame, label mm. */
  x: number;
  y: number;
  /** Percent of the starting size (negative when mirrored). */
  width: number;
  height: number;
  /** Degrees, clockwise. */
  angle: number;
  /** Horizontal skew, degrees. */
  skew: number;
}

const startAngle = (start: Quad) => Math.atan2(start[1].y - start[0].y, start[1].x - start[0].x);

const affinePart = (s: TransformSession): Mat3 | null => {
  const T = quadToQuad(s.start, s.frame);
  if (!T) return null;
  const size = Math.max(len(sub(s.start[1], s.start[0])), len(sub(s.start[3], s.start[0])), 1);
  return Math.abs(T[6]) * size + Math.abs(T[7]) * size < 1e-6 ? T : null;
};

/** The session as scale / rotate / skew numbers; null once it is distorted. */
export const transformValues = (s: TransformSession): TransformValues | null => {
  const T = affinePart(s);
  if (!T) return null;
  const t0 = startAngle(s.start);
  const cos = Math.cos(t0);
  const sin = Math.sin(t0);
  // L' = R(-θ0) · L · R(θ0): the linear part in the frame's own axes.
  const [l00, l01, l10, l11] = [T[0], T[1], T[3], T[4]];
  const r00 = cos * l00 + sin * l10;
  const r01 = cos * l01 + sin * l11;
  const r10 = -sin * l00 + cos * l10;
  const r11 = -sin * l01 + cos * l11;
  const p = r00 * cos + r01 * sin;
  const q = -r00 * sin + r01 * cos;
  const r = r10 * cos + r11 * sin;
  const t = -r10 * sin + r11 * cos;
  const phi = Math.atan2(r, p);
  const sx = Math.hypot(p, r);
  const m = Math.cos(phi) * q + Math.sin(phi) * t;
  const n = -Math.sin(phi) * q + Math.cos(phi) * t;
  const center = quadCenter(s.frame);
  return {
    x: center.x,
    y: center.y,
    width: sx * 100,
    height: n * 100,
    angle: (phi * 180) / Math.PI,
    skew: Math.abs(n) < 1e-12 ? 0 : (Math.atan(m / n) * 180) / Math.PI,
  };
};

/** The frame for a set of numeric values (the inverse of `transformValues`). */
export const frameFromValues = (s: TransformSession, v: TransformValues): Quad => {
  const t0 = startAngle(s.start);
  const phi = (v.angle * Math.PI) / 180;
  const sx = v.width / 100;
  const sy = v.height / 100 || 1e-6;
  const k = Math.tan((Math.max(-89, Math.min(89, v.skew)) * Math.PI) / 180);
  // L' = R(φ) · [[1, tan k], [0, 1]] · diag(sx, sy), back into label axes.
  const lp = [
    Math.cos(phi) * sx,
    Math.cos(phi) * k * sy - Math.sin(phi) * sy,
    Math.sin(phi) * sx,
    Math.sin(phi) * k * sy + Math.cos(phi) * sy,
  ];
  const c = Math.cos(t0);
  const sn = Math.sin(t0);
  // L = R(θ0) · L' · R(-θ0)
  const a00 = c * lp[0] - sn * lp[2];
  const a01 = c * lp[1] - sn * lp[3];
  const a10 = sn * lp[0] + c * lp[2];
  const a11 = sn * lp[1] + c * lp[3];
  const L = [a00 * c - a01 * sn, a00 * sn + a01 * c, a10 * c - a11 * sn, a10 * sn + a11 * c];
  const c0 = quadCenter(s.start);
  return s.start.map((p) => {
    const d = sub(p, c0);
    return { x: v.x + L[0] * d.x + L[1] * d.y, y: v.y + L[2] * d.x + L[3] * d.y };
  }) as Quad;
};

/* ---------------------------------------------------------------------
 * Commands
 * ------------------------------------------------------------------ */

export const withFrame = (s: TransformSession, frame: Quad): TransformSession => ({ ...s, frame });

export const rotateSession = (s: TransformSession, deg: number): TransformSession =>
  withFrame(s, rotateFrame(s.frame, deg));

export const flipSession = (s: TransformSession, axis: "x" | "y"): TransformSession => ({
  ...s,
  frame: flipFrame(s.frame, axis),
  flipAxis: axis,
});

export const resetSession = (s: TransformSession): TransformSession => ({
  ...s,
  frame: s.start.map((p) => ({ ...p })) as Quad,
  warp: s.originals.length === 1 ? s.originals[0].warp ?? null : null,
  flipAxis: "x",
});

export const setWarpStyle = (s: TransformSession, style: WarpStyle, bend?: number): TransformSession => {
  const current = s.warp;
  const nextBend = bend ?? current?.bend ?? 50;
  if (style === "custom") {
    return { ...s, warp: { style, bend: nextBend, grid: current?.grid.slice() ?? FLAT_GRID.slice() } };
  }
  return { ...s, warp: { style, bend: nextBend, grid: presetGrid(style, nextBend) } };
};

/** Move one warp control point (index 0–15) to box fractions (x, y). */
export const moveWarpPoint = (s: TransformSession, index: number, x: number, y: number): TransformSession => {
  const grid = (s.warp?.grid ?? FLAT_GRID).slice();
  grid[index * 2] = Math.round(x * 1e5) / 1e5;
  grid[index * 2 + 1] = Math.round(y * 1e5) / 1e5;
  return { ...s, warp: { style: "custom", bend: s.warp?.bend ?? 0, grid } };
};
