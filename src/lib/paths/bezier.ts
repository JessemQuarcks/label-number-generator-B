/**
 * Bézier path geometry: segments, flattening, splitting, hit-testing,
 * bounds, transforms and SVG path data in and out.
 *
 * A path is a list of components (subpaths); each is a list of anchors with
 * optional in/out handles. Segment i runs from anchor i to anchor i+1 (and,
 * on a closed subpath, from the last anchor back to the first), as the cubic
 * curve anchor → anchor.out → next.in → next. Missing handles sit on their
 * anchor, which makes a straight side.
 */
import type { PathOp, PathPoint, Subpath, VectorPath } from "../../types";

export interface Pt {
  x: number;
  y: number;
}

/** A cubic Bézier: start, two controls, end. */
export type Cubic = [Pt, Pt, Pt, Pt];

export const EMPTY_PATH: VectorPath = { subpaths: [] };

const pt = (x: number, y: number): Pt => ({ x, y });
export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
const lerp = (a: Pt, b: Pt, t: number): Pt => pt(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);

export const outHandle = (p: PathPoint): Pt => p.out ?? pt(p.x, p.y);
export const inHandle = (p: PathPoint): Pt => p.in ?? pt(p.x, p.y);

/** Number of segments in a subpath. */
export const segmentCount = (sp: Subpath) =>
  sp.points.length < 2 ? 0 : sp.closed ? sp.points.length : sp.points.length - 1;

/** Segment `i` of a subpath as a cubic. */
export const segment = (sp: Subpath, i: number): Cubic => {
  const a = sp.points[i];
  const b = sp.points[(i + 1) % sp.points.length];
  return [pt(a.x, a.y), outHandle(a), inHandle(b), pt(b.x, b.y)];
};

export const segments = (sp: Subpath): Cubic[] => Array.from({ length: segmentCount(sp) }, (_, i) => segment(sp, i));

/** Whether a segment is a straight line (both controls on the chord). */
export const isStraight = ([p0, c1, c2, p3]: Cubic) => {
  const len = dist(p0, p3);
  if (len < 1e-9) return dist(p0, c1) < 1e-9 && dist(p3, c2) < 1e-9;
  const off = (c: Pt) => Math.abs((p3.x - p0.x) * (c.y - p0.y) - (p3.y - p0.y) * (c.x - p0.x)) / len;
  return off(c1) < 1e-6 && off(c2) < 1e-6;
};

export const cubicAt = ([p0, c1, c2, p3]: Cubic, t: number): Pt => {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return pt(a * p0.x + b * c1.x + c * c2.x + d * p3.x, a * p0.y + b * c1.y + c * c2.y + d * p3.y);
};

/** The derivative at t (the tangent direction, unnormalised). */
export const cubicTangent = ([p0, c1, c2, p3]: Cubic, t: number): Pt => {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const c = 3 * t * t;
  return pt(
    a * (c1.x - p0.x) + b * (c2.x - c1.x) + c * (p3.x - c2.x),
    a * (c1.y - p0.y) + b * (c2.y - c1.y) + c * (p3.y - c2.y)
  );
};

/** De Casteljau: split a cubic at t into two that trace the same curve. */
export const splitCubic = (c: Cubic, t: number): [Cubic, Cubic] => {
  const [p0, p1, p2, p3] = c;
  const a = lerp(p0, p1, t);
  const b = lerp(p1, p2, t);
  const d = lerp(p2, p3, t);
  const e = lerp(a, b, t);
  const f = lerp(b, d, t);
  const g = lerp(e, f, t);
  return [
    [p0, a, e, g],
    [g, f, d, p3],
  ];
};

/** Points along a cubic, close enough to it that the error stays under `tolerance`. Excludes the start point. */
export const flattenCubic = (c: Cubic, tolerance: number, out: Pt[] = []): Pt[] => {
  const [p0, c1, c2, p3] = c;
  // Control polygon length bounds the curve; the chord bounds it from below.
  const poly = dist(p0, c1) + dist(c1, c2) + dist(c2, p3);
  const chord = dist(p0, p3);
  if (isStraight(c)) {
    out.push(p3);
    return out;
  }
  const n = Math.min(512, Math.max(2, Math.ceil(Math.sqrt((poly - chord + poly) / Math.max(tolerance, 1e-6)) * 1.5)));
  for (let i = 1; i <= n; i += 1) out.push(cubicAt(c, i / n));
  return out;
};

/** A subpath as a polyline (closed subpaths do not repeat the first point). */
export const flattenSubpath = (sp: Subpath, tolerance = 0.05): Pt[] => {
  if (sp.points.length === 0) return [];
  const out: Pt[] = [pt(sp.points[0].x, sp.points[0].y)];
  const n = segmentCount(sp);
  for (let i = 0; i < n; i += 1) flattenCubic(segment(sp, i), tolerance, out);
  if (sp.closed && out.length > 1 && dist(out[0], out[out.length - 1]) < 1e-9) out.pop();
  return out;
};

/** Length of a cubic, by flattening. */
export const cubicLength = (c: Cubic, tolerance = 0.01) => {
  const pts = [c[0], ...flattenCubic(c, tolerance)];
  let len = 0;
  for (let i = 1; i < pts.length; i += 1) len += dist(pts[i - 1], pts[i]);
  return len;
};

/* ---------------------------------------------------------------------------
 * Transforms and bounds
 * ------------------------------------------------------------------------ */

const mapPoint = (p: PathPoint, f: (q: Pt) => Pt): PathPoint => {
  const a = f(p);
  const next: PathPoint = { x: a.x, y: a.y };
  if (p.in) next.in = f(p.in);
  if (p.out) next.out = f(p.out);
  if (p.smooth) next.smooth = true;
  if (p.auto) next.auto = true;
  return next;
};

/** Map every anchor and handle through `f` (exact for affine maps). */
export const mapPath = (path: VectorPath, f: (p: Pt) => Pt): VectorPath => ({
  subpaths: path.subpaths.map((sp) => ({ ...sp, points: sp.points.map((p) => mapPoint(p, f)) })),
});

export const mapSubpath = (sp: Subpath, f: (p: Pt) => Pt): Subpath => ({ ...sp, points: sp.points.map((p) => mapPoint(p, f)) });

export const translatePath = (path: VectorPath, dx: number, dy: number) => mapPath(path, (p) => pt(p.x + dx, p.y + dy));

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Tight bounds of the drawn curves (not the handles). Null for an empty path. */
export const pathBounds = (path: VectorPath): Bounds | null => {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const take = (p: Pt) => {
    if (p.x < x0) x0 = p.x;
    if (p.y < y0) y0 = p.y;
    if (p.x > x1) x1 = p.x;
    if (p.y > y1) y1 = p.y;
  };
  for (const sp of path.subpaths) {
    if (sp.points.length === 1) take(sp.points[0]);
    for (const p of flattenSubpath(sp, 0.01)) take(p);
  }
  return x1 < x0 ? null : { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
};

export const anchorCount = (path: VectorPath) => path.subpaths.reduce((n, sp) => n + sp.points.length, 0);

/* ---------------------------------------------------------------------------
 * Hit testing
 * ------------------------------------------------------------------------ */

export interface SegmentHit {
  sub: number;
  seg: number;
  t: number;
  point: Pt;
  distance: number;
}

/** The nearest point on a cubic to `p`, by sampling then refining. */
export const nearestOnCubic = (c: Cubic, p: Pt): { t: number; point: Pt; distance: number } => {
  const N = 48;
  let bestT = 0;
  let best = Infinity;
  for (let i = 0; i <= N; i += 1) {
    const t = i / N;
    const d = dist(cubicAt(c, t), p);
    if (d < best) {
      best = d;
      bestT = t;
    }
  }
  // Golden-section-ish refinement around the best sample.
  let lo = Math.max(0, bestT - 1 / N);
  let hi = Math.min(1, bestT + 1 / N);
  for (let k = 0; k < 24; k += 1) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (dist(cubicAt(c, m1), p) < dist(cubicAt(c, m2), p)) hi = m2;
    else lo = m1;
  }
  const t = (lo + hi) / 2;
  const point = cubicAt(c, t);
  return { t, point, distance: dist(point, p) };
};

/** The segment nearest `p` within `tolerance`, or null. */
export const hitSegment = (path: VectorPath, p: Pt, tolerance: number, only?: number): SegmentHit | null => {
  let best: SegmentHit | null = null;
  path.subpaths.forEach((sp, sub) => {
    if (only !== undefined && only !== sub) return;
    const n = segmentCount(sp);
    for (let seg = 0; seg < n; seg += 1) {
      const c = segment(sp, seg);
      // Quick reject on the control box.
      const xs = c.map((q) => q.x);
      const ys = c.map((q) => q.y);
      if (
        p.x < Math.min(...xs) - tolerance ||
        p.x > Math.max(...xs) + tolerance ||
        p.y < Math.min(...ys) - tolerance ||
        p.y > Math.max(...ys) + tolerance
      )
        continue;
      const hit = nearestOnCubic(c, p);
      if (hit.distance <= tolerance && (!best || hit.distance < best.distance)) best = { sub, seg, ...hit };
    }
  });
  return best;
};

export interface AnchorHit {
  sub: number;
  index: number;
  distance: number;
}

/** The anchor nearest `p` within `tolerance`, or null. */
export const hitAnchor = (path: VectorPath, p: Pt, tolerance: number): AnchorHit | null => {
  let best: AnchorHit | null = null;
  path.subpaths.forEach((sp, sub) =>
    sp.points.forEach((a, index) => {
      const d = dist(a, p);
      if (d <= tolerance && (!best || d < best.distance)) best = { sub, index, distance: d };
    })
  );
  return best;
};

/** Even-odd point-in-polygon. */
export const insidePolygon = (p: Pt, poly: Pt[]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
};

/** Whether `p` is inside a component's filled area (open components fill as if closed). */
export const insideSubpath = (sp: Subpath, p: Pt) => sp.points.length >= 3 && insidePolygon(p, flattenSubpath(sp, 0.05));

/** The component under `p`: on its outline (within `tolerance`) or inside it. Topmost first. */
export const hitComponent = (path: VectorPath, p: Pt, tolerance: number): number | null => {
  const onEdge = hitSegment(path, p, tolerance);
  if (onEdge) return onEdge.sub;
  const anchor = hitAnchor(path, p, tolerance);
  if (anchor) return anchor.sub;
  for (let i = path.subpaths.length - 1; i >= 0; i -= 1) if (insideSubpath(path.subpaths[i], p)) return i;
  return null;
};

/* ---------------------------------------------------------------------------
 * SVG path data
 * ------------------------------------------------------------------------ */

const fmt = (n: number) => {
  const r = Math.round(n * 10000) / 10000;
  return Object.is(r, -0) ? "0" : String(r);
};

/** SVG path data for one component. */
export const subpathD = (sp: Subpath, f: (p: Pt) => Pt = (p) => p): string => {
  if (sp.points.length === 0) return "";
  const first = f(sp.points[0]);
  let d = `M${fmt(first.x)} ${fmt(first.y)}`;
  const n = segmentCount(sp);
  for (let i = 0; i < n; i += 1) {
    const c = segment(sp, i).map(f) as Cubic;
    if (isStraight(c)) d += ` L${fmt(c[3].x)} ${fmt(c[3].y)}`;
    else d += ` C${fmt(c[1].x)} ${fmt(c[1].y)} ${fmt(c[2].x)} ${fmt(c[2].y)} ${fmt(c[3].x)} ${fmt(c[3].y)}`;
  }
  if (sp.closed) d += " Z";
  return d;
};

/** SVG path data for every component. */
export const pathD = (path: VectorPath, f?: (p: Pt) => Pt) =>
  path.subpaths
    .map((sp) => subpathD(sp, f))
    .filter(Boolean)
    .join(" ");

/** Elliptical arc (SVG endpoint parameterisation) as cubics. */
const arcToCubics = (
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  angleDeg: number,
  large: boolean,
  sweep: boolean,
  x2: number,
  y2: number
): Cubic[] => {
  if (x1 === x2 && y1 === y2) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-12 || ry < 1e-12) return [[pt(x1, y1), pt(x1, y1), pt(x2, y2), pt(x2, y2)]];
  const phi = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const x1p = cos * dx + sin * dy;
  const y1p = -sin * dx + cos * dy;
  const lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let coef = Math.sqrt(Math.max(0, num / den));
  if (large === sweep) coef = -coef;
  const cxp = (coef * rx * y1p) / ry;
  const cyp = (-coef * ry * x1p) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) => {
    const a = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
    return a;
  };
  const theta1 = angle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let delta = angle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  const parts = Math.max(1, Math.ceil(Math.abs(delta) / (Math.PI / 2) - 1e-9));
  const step = delta / parts;
  const k = (4 / 3) * Math.tan(step / 4);
  const at = (t: number) => {
    const ct = Math.cos(t);
    const st = Math.sin(t);
    return {
      p: pt(cx + rx * ct * cos - ry * st * sin, cy + rx * ct * sin + ry * st * cos),
      d: pt(-rx * st * cos - ry * ct * sin, -rx * st * sin + ry * ct * cos),
    };
  };
  const out: Cubic[] = [];
  for (let i = 0; i < parts; i += 1) {
    const t0 = theta1 + i * step;
    const t1 = t0 + step;
    const a = at(t0);
    const b = at(t1);
    out.push([a.p, pt(a.p.x + k * a.d.x, a.p.y + k * a.d.y), pt(b.p.x - k * b.d.x, b.p.y - k * b.d.y), b.p]);
  }
  // Land exactly on the requested end point.
  out[out.length - 1][3] = pt(x2, y2);
  return out;
};

/**
 * Parse SVG path data (M L H V C S Q T A Z, absolute or relative) into a
 * path. Used to turn the built-in shapes into editable paths.
 */
export const parsePathD = (d: string, op: PathOp = "combine"): VectorPath => {
  const tokens = d.match(/[MmLlHhVvCcSsQqTtAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const subpaths: Subpath[] = [];
  let current: Subpath | null = null;
  let i = 0;
  let cmd = "";
  let cx = 0;
  let cy = 0;
  let startX = 0;
  let startY = 0;
  let lastCubicCtrl: Pt | null = null;
  let lastQuadCtrl: Pt | null = null;
  const isCmd = (t: string | undefined) => !!t && /^[A-Za-z]$/.test(t);
  const num = () => Number(tokens[i++]);
  const begin = (x: number, y: number) => {
    current = { points: [{ x, y }], closed: false, op };
    subpaths.push(current);
  };
  const cubicTo = (c1: Pt, c2: Pt, x: number, y: number) => {
    if (!current) begin(cx, cy);
    const sp = current as unknown as Subpath;
    const last = sp.points[sp.points.length - 1];
    if (dist(c1, last) > 1e-9) last.out = c1;
    sp.points.push({ x, y, ...(dist(c2, pt(x, y)) > 1e-9 ? { in: c2 } : {}) });
    cx = x;
    cy = y;
  };
  const lineTo = (x: number, y: number) => {
    if (!current) begin(cx, cy);
    (current as unknown as Subpath).points.push({ x, y });
    cx = x;
    cy = y;
  };
  while (i < tokens.length) {
    if (isCmd(tokens[i])) cmd = tokens[i++];
    else if (!cmd) {
      i += 1;
      continue;
    }
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? cx : 0;
    const oy = rel ? cy : 0;
    const C = cmd.toUpperCase();
    if (C !== "C" && C !== "S") lastCubicCtrl = null;
    if (C !== "Q" && C !== "T") lastQuadCtrl = null;
    switch (C) {
      case "M": {
        const x = num() + ox;
        const y = num() + oy;
        begin(x, y);
        cx = startX = x;
        cy = startY = y;
        // Further pairs after a moveto are linetos.
        cmd = rel ? "l" : "L";
        break;
      }
      case "L":
        lineTo(num() + ox, num() + oy);
        break;
      case "H":
        lineTo(num() + ox, cy);
        break;
      case "V":
        lineTo(cx, num() + oy);
        break;
      case "C": {
        const c1 = pt(num() + ox, num() + oy);
        const c2 = pt(num() + ox, num() + oy);
        const x = num() + ox;
        const y = num() + oy;
        cubicTo(c1, c2, x, y);
        lastCubicCtrl = c2;
        break;
      }
      case "S": {
        const c1 = lastCubicCtrl ? pt(2 * cx - lastCubicCtrl.x, 2 * cy - lastCubicCtrl.y) : pt(cx, cy);
        const c2 = pt(num() + ox, num() + oy);
        const x = num() + ox;
        const y = num() + oy;
        cubicTo(c1, c2, x, y);
        lastCubicCtrl = c2;
        break;
      }
      case "Q":
      case "T": {
        const q: Pt =
          C === "Q"
            ? pt(num() + ox, num() + oy)
            : lastQuadCtrl
              ? pt(2 * cx - lastQuadCtrl.x, 2 * cy - lastQuadCtrl.y)
              : pt(cx, cy);
        const x = num() + ox;
        const y = num() + oy;
        // Degree elevation: a quadratic is a cubic with controls 2/3 of the way to q.
        cubicTo(pt(cx + (2 / 3) * (q.x - cx), cy + (2 / 3) * (q.y - cy)), pt(x + (2 / 3) * (q.x - x), y + (2 / 3) * (q.y - y)), x, y);
        lastQuadCtrl = q;
        break;
      }
      case "A": {
        const rx = num();
        const ry = num();
        const rot = num();
        const large = num() !== 0;
        const sweep = num() !== 0;
        const x = num() + ox;
        const y = num() + oy;
        for (const c of arcToCubics(cx, cy, rx, ry, rot, large, sweep, x, y)) cubicTo(c[1], c[2], c[3].x, c[3].y);
        cx = x;
        cy = y;
        break;
      }
      case "Z": {
        const sp = current as Subpath | null;
        if (sp) {
          sp.closed = true;
          const first = sp.points[0];
          const last = sp.points[sp.points.length - 1];
          // A closing point on top of the first merges into it.
          if (sp.points.length > 1 && dist(first, last) < 1e-6) {
            if (last.in) first.in = last.in;
            sp.points.pop();
          }
        }
        current = null;
        cx = startX;
        cy = startY;
        break;
      }
      default:
        i += 1;
    }
    if (tokens.length && i < tokens.length && !isCmd(tokens[i]) && C === "Z") i += 1;
  }
  // Mark points whose handles are already in line as smooth.
  for (const sp of subpaths) for (const p of sp.points) if (p.in && p.out && isCollinear(p)) p.smooth = true;
  return { subpaths: subpaths.filter((sp) => sp.points.length > 0) };
};

/** Whether a point's two handles point in opposite directions. */
export const isCollinear = (p: PathPoint) => {
  if (!p.in || !p.out) return false;
  const ax = p.in.x - p.x;
  const ay = p.in.y - p.y;
  const bx = p.out.x - p.x;
  const by = p.out.y - p.y;
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-9 || lb < 1e-9) return false;
  return (ax * bx + ay * by) / (la * lb) < -0.999;
};

/** A deep copy (paths are plain data). */
export const clonePath = (path: VectorPath): VectorPath => mapPath(path, (p) => pt(p.x, p.y));

export const isEmptyPath = (path: VectorPath | undefined | null) => !path || path.subpaths.every((sp) => sp.points.length === 0);
