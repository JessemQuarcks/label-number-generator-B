/**
 * Turning point lists into smooth Bézier paths, and the Curvature Pen's
 * automatic handles.
 *
 * `fitCurve` is Philip Schneider's algorithm ("An Algorithm for
 * Automatically Fitting Digitized Curves", Graphics Gems, 1990): fit one
 * cubic by least squares, and where the error is too large split at the
 * worst point and recurse. Corners — sharp turns in the input — are kept as
 * corner anchors rather than rounded over.
 */
import type { PathPoint, Subpath } from "../../types";
import type { Cubic, Pt } from "./bezier";
import { cubicAt, dist } from "./bezier";

const pt = (x: number, y: number): Pt => ({ x, y });
const sub = (a: Pt, b: Pt) => pt(a.x - b.x, a.y - b.y);
const add = (a: Pt, b: Pt) => pt(a.x + b.x, a.y + b.y);
const scale = (a: Pt, s: number) => pt(a.x * s, a.y * s);
const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
const norm = (a: Pt) => {
  const l = Math.hypot(a.x, a.y);
  return l < 1e-12 ? pt(0, 0) : pt(a.x / l, a.y / l);
};

/** Ramer–Douglas–Peucker: drop points that stray less than `tolerance` from the line. */
export const simplifyPolyline = (points: Pt[], tolerance: number): Pt[] => {
  if (points.length <= 2) return points.slice();
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const pa = points[a];
    const pb = points[b];
    const len = dist(pa, pb);
    let worst = -1;
    let at = -1;
    for (let i = a + 1; i < b; i += 1) {
      const p = points[i];
      const d =
        len < 1e-12
          ? dist(p, pa)
          : Math.abs((pb.x - pa.x) * (pa.y - p.y) - (pa.x - p.x) * (pb.y - pa.y)) / len;
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (worst > tolerance && at > 0) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
};

/** Drop consecutive points closer than `min`. */
export const dedupe = (points: Pt[], min = 1e-6): Pt[] => {
  const out: Pt[] = [];
  for (const p of points) if (!out.length || dist(out[out.length - 1], p) > min) out.push(p);
  return out;
};

/* ---------------------------------------------------------------------------
 * Schneider curve fitting
 * ------------------------------------------------------------------------ */

const chordParams = (pts: Pt[]) => {
  const u = [0];
  for (let i = 1; i < pts.length; i += 1) u.push(u[i - 1] + dist(pts[i], pts[i - 1]));
  const total = u[u.length - 1] || 1;
  return u.map((v) => v / total);
};

/** Least-squares cubic through `pts` with given end tangents. Exported for anchor deletion. */
export const generateBezier = (pts: Pt[], u: number[], tanL: Pt, tanR: Pt): Cubic => {
  const first = pts[0];
  const last = pts[pts.length - 1];
  let c00 = 0;
  let c01 = 0;
  let c11 = 0;
  let x0 = 0;
  let x1 = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const t = u[i];
    const mt = 1 - t;
    const b0 = mt * mt * mt;
    const b1 = 3 * mt * mt * t;
    const b2 = 3 * mt * t * t;
    const b3 = t * t * t;
    const a1 = scale(tanL, b1);
    const a2 = scale(tanR, b2);
    c00 += dot(a1, a1);
    c01 += dot(a1, a2);
    c11 += dot(a2, a2);
    const tmp = sub(pts[i], add(scale(first, b0 + b1), scale(last, b2 + b3)));
    x0 += dot(a1, tmp);
    x1 += dot(a2, tmp);
  }
  const det = c00 * c11 - c01 * c01;
  let alphaL = Math.abs(det) > 1e-12 ? (x0 * c11 - x1 * c01) / det : 0;
  let alphaR = Math.abs(det) > 1e-12 ? (c00 * x1 - c01 * x0) / det : 0;
  const segLen = dist(first, last);
  const eps = 1e-6 * segLen;
  // Degenerate or backwards handles: fall back to the Wu/Barsky heuristic.
  if (alphaL < eps || alphaR < eps) {
    alphaL = segLen / 3;
    alphaR = segLen / 3;
  }
  return [first, add(first, scale(tanL, alphaL)), add(last, scale(tanR, alphaR)), last];
};

/** Newton–Raphson: improve each point's parameter on the curve. */
const reparameterize = (c: Cubic, pts: Pt[], u: number[]) =>
  u.map((t, i) => {
    const [p0, p1, p2, p3] = c;
    const d1 = [scale(sub(p1, p0), 3), scale(sub(p2, p1), 3), scale(sub(p3, p2), 3)];
    const d2 = [scale(sub(d1[1], d1[0]), 2), scale(sub(d1[2], d1[1]), 2)];
    const q = sub(cubicAt(c, t), pts[i]);
    const mt = 1 - t;
    const q1 = add(add(scale(d1[0], mt * mt), scale(d1[1], 2 * mt * t)), scale(d1[2], t * t));
    const q2 = add(scale(d2[0], mt), scale(d2[1], t));
    const den = dot(q1, q1) + dot(q, q2);
    if (Math.abs(den) < 1e-12) return t;
    return Math.min(1, Math.max(0, t - dot(q, q1) / den));
  });

/**
 * One cubic through `pts` with fixed end tangents, refined by
 * reparameterising: what Delete Anchor Point uses to join two segments.
 */
export const fitSegment = (pts: Pt[], tanL: Pt, tanR: Pt, iterations = 12): Cubic => {
  let u = chordParams(pts);
  let c = generateBezier(pts, u, tanL, tanR);
  for (let k = 0; k < iterations; k += 1) {
    u = reparameterize(c, pts, u);
    c = generateBezier(pts, u, tanL, tanR);
  }
  return c;
};

const maxError = (c: Cubic, pts: Pt[], u: number[]) => {
  let worst = 0;
  let at = Math.floor(pts.length / 2);
  for (let i = 1; i < pts.length - 1; i += 1) {
    const d = dist(cubicAt(c, u[i]), pts[i]);
    if (d > worst) {
      worst = d;
      at = i;
    }
  }
  return { worst, at };
};

const fitRun = (pts: Pt[], tanL: Pt, tanR: Pt, error: number, out: Cubic[], depth = 0) => {
  if (pts.length === 2) {
    const d = dist(pts[0], pts[1]) / 3;
    out.push([pts[0], add(pts[0], scale(tanL, d)), add(pts[1], scale(tanR, d)), pts[1]]);
    return;
  }
  let u = chordParams(pts);
  let c = generateBezier(pts, u, tanL, tanR);
  let { worst, at } = maxError(c, pts, u);
  if (worst < error) {
    out.push(c);
    return;
  }
  if (worst < error * 4) {
    for (let k = 0; k < 4; k += 1) {
      u = reparameterize(c, pts, u);
      c = generateBezier(pts, u, tanL, tanR);
      ({ worst, at } = maxError(c, pts, u));
      if (worst < error) {
        out.push(c);
        return;
      }
    }
  }
  if (depth > 32) {
    out.push(c);
    return;
  }
  // Split at the worst point, with a shared tangent there.
  const centre = norm(sub(pts[at - 1], pts[at + 1]));
  fitRun(pts.slice(0, at + 1), tanL, centre, error, out, depth + 1);
  fitRun(pts.slice(at), scale(centre, -1), tanR, error, out, depth + 1);
};

/** Indices of sharp turns (more than `angleDeg` between incoming and outgoing directions). */
const cornerIndices = (pts: Pt[], angleDeg: number, closed: boolean): number[] => {
  const out: number[] = [];
  const n = pts.length;
  const cos = Math.cos((angleDeg * Math.PI) / 180);
  for (let i = 0; i < n; i += 1) {
    if (!closed && (i === 0 || i === n - 1)) continue;
    const a = pts[(i - 1 + n) % n];
    const b = pts[i];
    const c = pts[(i + 1) % n];
    const d1 = norm(sub(b, a));
    const d2 = norm(sub(c, b));
    if (dot(d1, d2) < cos) out.push(i);
  }
  return out;
};

/** Cubics → anchors, joining segment ends and marking smooth joins. */
const cubicsToPoints = (cubics: Cubic[], closed: boolean): PathPoint[] => {
  const points: PathPoint[] = [];
  cubics.forEach((c, i) => {
    if (i === 0) points.push({ x: c[0].x, y: c[0].y });
    const prev = points[points.length - 1];
    if (dist(c[1], c[0]) > 1e-9) prev.out = c[1];
    points.push({ x: c[3].x, y: c[3].y, ...(dist(c[2], c[3]) > 1e-9 ? { in: c[2] } : {}) });
  });
  if (closed && points.length > 1) {
    const last = points.pop()!;
    if (last.in) points[0].in = last.in;
  }
  for (const p of points) {
    if (p.in && p.out) {
      const a = norm(sub(p.in, p));
      const b = norm(sub(p.out, p));
      if (dot(a, b) < -0.995) p.smooth = true;
    }
  }
  return points;
};

/**
 * Fit smooth curves through a polyline. `error` is the largest distance the
 * curve may stray from the input; turns sharper than `cornerAngle` degrees
 * stay corners.
 */
export const fitCurve = (input: Pt[], error: number, { closed = false, cornerAngle = 70 } = {}): PathPoint[] => {
  let pts = dedupe(input, error * 0.05);
  if (closed && pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < error) pts = pts.slice(0, -1);
  if (pts.length === 0) return [];
  if (pts.length === 1) return [{ x: pts[0].x, y: pts[0].y }];
  if (pts.length === 2 && !closed) return pts.map((p) => ({ x: p.x, y: p.y }));

  // Split at corners; a closed run without corners is split at its start.
  let corners = cornerIndices(pts, cornerAngle, closed);
  if (closed) {
    if (corners.length === 0) corners = [0];
    // Rotate so the run starts at a corner.
    const s = corners[0];
    pts = [...pts.slice(s), ...pts.slice(0, s)];
    corners = corners.map((c) => (c - s + pts.length) % pts.length).sort((a, b) => a - b);
    pts = [...pts, pts[0]];
  } else {
    corners = [0, ...corners, pts.length - 1];
  }
  if (closed) corners = [...corners, pts.length - 1];

  const cubics: Cubic[] = [];
  const smoothClosed = closed && cornerIndices(pts.slice(0, -1), cornerAngle, true).length === 0;
  for (let k = 0; k + 1 < corners.length; k += 1) {
    const run = pts.slice(corners[k], corners[k + 1] + 1);
    if (run.length < 2) continue;
    let tanL = norm(sub(run[1], run[0]));
    let tanR = norm(sub(run[run.length - 2], run[run.length - 1]));
    if (smoothClosed && run.length > 2) {
      // A smooth loop: the tangent at the seam follows both neighbours.
      const n = pts.length - 1;
      const seam = norm(sub(pts[1], pts[n - 1]));
      tanL = seam;
      tanR = scale(seam, -1);
    }
    fitRun(run, tanL, tanR, error, cubics);
  }
  return cubicsToPoints(cubics, closed);
};

/** A fitted component from a polyline. */
export const fitSubpath = (points: Pt[], error: number, closed: boolean, op: Subpath["op"] = "combine"): Subpath => ({
  points: fitCurve(points, error, { closed }),
  closed,
  op,
});

/* ---------------------------------------------------------------------------
 * Curvature Pen
 * ------------------------------------------------------------------------ */

/**
 * The Curvature Pen's handles: every automatic smooth point gets handles
 * along the line between its neighbours, each a third of the way to the
 * neighbour on its side (a Catmull-Rom curve, scaled by segment length so
 * short segments never overshoot). Automatic corner points have no handles.
 * Points placed by other tools keep theirs.
 */
export const applyCurvature = (sp: Subpath): Subpath => {
  const pts = sp.points;
  const n = pts.length;
  const bare = (p: PathPoint): PathPoint => ({ x: p.x, y: p.y, auto: true, ...(p.smooth ? { smooth: true } : {}) });
  const points = pts.map((p, i): PathPoint => {
    if (!p.auto) return p;
    // Corners, and the two ends of an open component, have no handles.
    if (!p.smooth || n < 3 || (!sp.closed && (i === 0 || i === n - 1))) return bare(p);
    const prev = pts[(i - 1 + n) % n];
    const next = pts[(i + 1) % n];
    const dPrev = dist(p, prev);
    const dNext = dist(p, next);
    const total = dPrev + dNext;
    if (total < 1e-12) return bare(p);
    const t = sub(next, prev);
    return { ...bare(p), in: sub(p, scale(t, dPrev / total / 3)), out: add(p, scale(t, dNext / total / 3)) };
  });
  return { ...sp, points };
};
