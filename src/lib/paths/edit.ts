/**
 * Editing paths: what the Pen, Add/Delete/Convert Anchor Point, Curvature
 * Pen and the two path selection tools do to the data. Every function is
 * pure: it takes a path and returns a new one.
 */
import type { PathOp, PathPoint, Subpath, VectorPath } from "../../types";
import type { Pt } from "./bezier";
import { cubicAt, dist, flattenCubic, isStraight, segment, segmentCount, splitCubic } from "./bezier";
import { applyCurvature, fitSegment } from "./fit";

/** "sub:index" — one selected anchor. */
export type AnchorKey = string;
export const anchorKey = (sub: number, index: number): AnchorKey => `${sub}:${index}`;
export const parseKey = (key: AnchorKey) => {
  const [s, i] = key.split(":").map(Number);
  return { sub: s, index: i };
};

const pt = (x: number, y: number): Pt => ({ x, y });

const withSubpath = (path: VectorPath, sub: number, f: (sp: Subpath) => Subpath | null): VectorPath => ({
  subpaths: path.subpaths.flatMap((sp, i) => {
    if (i !== sub) return [sp];
    const next = f(sp);
    return next ? [next] : [];
  }),
});

/** Re-run the Curvature Pen's automatic handles on a component, if it has automatic points. */
export const settle = (sp: Subpath): Subpath => (sp.points.some((p) => p.auto) ? applyCurvature(sp) : sp);

/* ---------------------------------------------------------------------------
 * Pen
 * ------------------------------------------------------------------------ */

/** Start a new component with one anchor. Returns the path and the new component's index. */
export const startSubpath = (path: VectorPath, at: PathPoint, op: PathOp): { path: VectorPath; sub: number } => ({
  path: { subpaths: [...path.subpaths, { points: [at], closed: false, op }] },
  sub: path.subpaths.length,
});

/** Append an anchor to the end of an open component. */
export const appendPoint = (path: VectorPath, sub: number, at: PathPoint): VectorPath =>
  withSubpath(path, sub, (sp) => settle({ ...sp, points: [...sp.points, at] }));

/** Close an open component. */
export const closeSubpath = (path: VectorPath, sub: number): VectorPath =>
  withSubpath(path, sub, (sp) => settle({ ...sp, closed: true }));

/** Reverse a component's direction (so drawing can continue from its first anchor). */
export const reverseSubpath = (path: VectorPath, sub: number): VectorPath =>
  withSubpath(path, sub, (sp) => ({
    ...sp,
    points: sp.points
      .slice()
      .reverse()
      .map((p) => {
        const next: PathPoint = { x: p.x, y: p.y };
        if (p.out) next.in = p.out;
        if (p.in) next.out = p.in;
        if (p.smooth) next.smooth = true;
        if (p.auto) next.auto = true;
        return next;
      }),
  }));

/** Remove the last anchor of a component (Backspace while drawing). Removes the component when it empties. */
export const popPoint = (path: VectorPath, sub: number): VectorPath =>
  withSubpath(path, sub, (sp) => (sp.points.length <= 1 ? null : settle({ ...sp, points: sp.points.slice(0, -1) })));

/** Patch one anchor. */
export const updatePoint = (path: VectorPath, sub: number, index: number, f: (p: PathPoint) => PathPoint): VectorPath =>
  withSubpath(path, sub, (sp) => settle({ ...sp, points: sp.points.map((p, i) => (i === index ? f(p) : p)) }));

/**
 * Pull handles out of an anchor by dragging to `to`: the out handle goes to
 * `to`, the in handle mirrors it — a smooth point, as the Pen makes with a
 * click-drag. With `breakIn`, the in handle stays where it is (Alt-drag).
 */
export const dragHandles = (p: PathPoint, to: Pt, { breakIn = false } = {}): PathPoint => {
  if (dist(p, to) < 1e-9) return clean(breakIn ? { ...p, out: undefined, smooth: undefined } : { x: p.x, y: p.y });
  const mirrored = pt(2 * p.x - to.x, 2 * p.y - to.y);
  const next: PathPoint = { x: p.x, y: p.y, out: to };
  if (breakIn) {
    if (p.in) next.in = p.in;
  } else {
    next.in = mirrored;
    next.smooth = true;
  }
  return clean(next);
};

/** Drop `undefined` fields and handles sitting on their anchor. */
export const clean = (p: PathPoint): PathPoint => {
  const next: PathPoint = { x: p.x, y: p.y };
  if (p.in && dist(p.in, p) > 1e-9) next.in = { x: p.in.x, y: p.in.y };
  if (p.out && dist(p.out, p) > 1e-9) next.out = { x: p.out.x, y: p.out.y };
  if (p.smooth && next.in && next.out) next.smooth = true;
  else if (p.smooth && p.auto) next.smooth = true;
  if (p.auto) next.auto = true;
  return next;
};

/* ---------------------------------------------------------------------------
 * Handles (Direct Selection, Convert Point)
 * ------------------------------------------------------------------------ */

/**
 * Move one handle of an anchor. On a smooth point the opposite handle swings
 * to stay in line, keeping its own length — unless `independent` (Alt, or
 * the Convert Point tool), which makes it a corner.
 */
export const moveHandle = (p: PathPoint, side: "in" | "out", to: Pt, independent = false): PathPoint => {
  const next: PathPoint = { ...p, [side]: to, auto: undefined };
  const other = side === "in" ? "out" : "in";
  if (independent) next.smooth = undefined;
  else if (p.smooth && p[other]) {
    const o = p[other]!;
    const len = dist(o, p);
    const dx = p.x - to.x;
    const dy = p.y - to.y;
    const l = Math.hypot(dx, dy);
    if (l > 1e-9) next[other] = pt(p.x + (dx / l) * len, p.y + (dy / l) * len);
  }
  return clean(next);
};

/** Convert Point on a click: a smooth or curved anchor becomes a corner with no handles. */
export const toCorner = (p: PathPoint): PathPoint => ({ x: p.x, y: p.y });

/** Make an anchor smooth, aligning its handles (or pulling out new ones along its neighbours). */
export const toSmooth = (sp: Subpath, index: number): PathPoint => {
  const p = sp.points[index];
  const n = sp.points.length;
  const prev = sp.closed || index > 0 ? sp.points[(index - 1 + n) % n] : null;
  const next = sp.closed || index < n - 1 ? sp.points[(index + 1) % n] : null;
  let dir = pt(0, 0);
  if (prev && next) dir = pt(next.x - prev.x, next.y - prev.y);
  else if (next) dir = pt(next.x - p.x, next.y - p.y);
  else if (prev) dir = pt(p.x - prev.x, p.y - prev.y);
  const l = Math.hypot(dir.x, dir.y);
  if (l < 1e-9) return p;
  const ux = dir.x / l;
  const uy = dir.y / l;
  const lenIn = p.in ? dist(p.in, p) : prev ? dist(prev, p) / 3 : 0;
  const lenOut = p.out ? dist(p.out, p) : next ? dist(next, p) / 3 : 0;
  return clean({
    x: p.x,
    y: p.y,
    ...(lenIn > 0 ? { in: pt(p.x - ux * lenIn, p.y - uy * lenIn) } : {}),
    ...(lenOut > 0 ? { out: pt(p.x + ux * lenOut, p.y + uy * lenOut) } : {}),
    smooth: true,
  });
};

/* ---------------------------------------------------------------------------
 * Adding and deleting anchors
 * ------------------------------------------------------------------------ */

/**
 * Add an anchor on segment `seg` at parameter `t`, splitting the curve so
 * the path's shape does not change (Add Anchor Point). Returns the new
 * anchor's index.
 */
export const insertPoint = (path: VectorPath, sub: number, seg: number, t: number): { path: VectorPath; index: number } => {
  const sp = path.subpaths[sub];
  const n = sp.points.length;
  const c = segment(sp, seg);
  const index = seg + 1;
  let points: PathPoint[];
  if (isStraight(c)) {
    const at = cubicAt(c, t);
    points = [...sp.points.slice(0, index), { x: at.x, y: at.y }, ...sp.points.slice(index)];
  } else {
    const [a, b] = splitCubic(c, t);
    const before = { ...sp.points[seg], out: a[1] };
    const afterIndex = (seg + 1) % n;
    const after = { ...sp.points[afterIndex], in: b[2] };
    const mid: PathPoint = { x: a[3].x, y: a[3].y, in: a[2], out: b[1], smooth: true };
    points = sp.points.map((p, i) => (i === seg ? clean(before) : i === afterIndex ? clean(after) : p));
    points.splice(index, 0, clean(mid));
  }
  const auto = sp.points[seg].auto || sp.points[(seg + 1) % n].auto;
  if (auto) points[index] = { ...points[index], auto: true, smooth: true };
  return { path: withSubpath(path, sub, () => settle({ ...sp, points })), index };
};

/**
 * Remove one anchor and join its neighbours (Delete Anchor Point). The new
 * segment is fitted to the curve that was there, so the shape changes as
 * little as it can. A component left with no anchors goes.
 */
export const deletePoint = (path: VectorPath, sub: number, index: number): VectorPath => {
  const sp = path.subpaths[sub];
  const n = sp.points.length;
  if (n <= 1) return withSubpath(path, sub, () => null);
  const isEnd = !sp.closed && (index === 0 || index === n - 1);
  if (isEnd || n === 2) {
    const points = sp.points.filter((_, i) => i !== index);
    // The new end has nothing beyond it: drop the handle that pointed there.
    const fixed = points.map((p, i) => {
      if (!sp.closed && index === 0 && i === 0) return clean({ ...p, in: undefined });
      if (!sp.closed && index === n - 1 && i === points.length - 1) return clean({ ...p, out: undefined });
      return p;
    });
    return withSubpath(path, sub, () => settle({ ...sp, points: fixed, closed: sp.closed && fixed.length > 2 }));
  }
  const prevIndex = (index - 1 + n) % n;
  const nextIndex = (index + 1) % n;
  const before = segment(sp, prevIndex);
  const after = segment(sp, index);
  const prev = sp.points[prevIndex];
  const next = sp.points[nextIndex];
  let joinedPrev: PathPoint = prev;
  let joinedNext: PathPoint = next;
  if (!(isStraight(before) && isStraight(after))) {
    // Sample the two old segments and fit one cubic with the old end tangents.
    const samples: Pt[] = [before[0], ...flattenCubic(before, 0.02), ...flattenCubic(after, 0.02)];
    const unit = (a: Pt, b: Pt) => {
      const l = dist(a, b);
      return l < 1e-9 ? null : pt((b.x - a.x) / l, (b.y - a.y) / l);
    };
    const tanL = unit(before[0], dist(before[1], before[0]) > 1e-9 ? before[1] : before[2]) ?? pt(1, 0);
    const tanR = unit(after[3], dist(after[2], after[3]) > 1e-9 ? after[2] : after[1]) ?? pt(-1, 0);
    const fitted = fitSegment(samples, tanL, tanR);
    joinedPrev = clean({ ...prev, out: fitted[1] });
    joinedNext = clean({ ...next, in: fitted[2] });
  }
  const points = sp.points
    .map((p, i) => (i === prevIndex ? joinedPrev : i === nextIndex ? joinedNext : p))
    .filter((_, i) => i !== index);
  return withSubpath(path, sub, () => settle({ ...sp, points }));
};

/**
 * Delete the selected anchors and the segments touching them, splitting
 * components where that leaves gaps — what Delete does with the Direct
 * Selection tool.
 */
export const deleteAnchors = (path: VectorPath, keys: Iterable<AnchorKey>): VectorPath => {
  const doomed = new Set(keys);
  const out: Subpath[] = [];
  path.subpaths.forEach((sp, sub) => {
    const n = sp.points.length;
    const gone = sp.points.map((_, i) => doomed.has(anchorKey(sub, i)));
    if (!gone.some(Boolean)) {
      out.push(sp);
      return;
    }
    if (gone.every(Boolean)) return;
    // Walk the kept runs. A closed component starts its walk after a deleted point.
    const order = sp.closed
      ? (() => {
          const first = gone.indexOf(true);
          return Array.from({ length: n }, (_, k) => (first + 1 + k) % n);
        })()
      : Array.from({ length: n }, (_, k) => k);
    let run: PathPoint[] = [];
    const flush = () => {
      if (run.length >= 2) {
        const pts = run.map((p, i) => clean({ ...p, ...(i === 0 ? { in: undefined } : {}), ...(i === run.length - 1 ? { out: undefined } : {}) }));
        out.push(settle({ points: pts, closed: false, op: sp.op }));
      }
      run = [];
    };
    for (const i of order) {
      if (gone[i]) flush();
      else run.push(sp.points[i]);
    }
    flush();
  });
  return { subpaths: out };
};

/** Remove whole components (Delete with the Path Selection tool). */
export const deleteComponents = (path: VectorPath, subs: Iterable<number>): VectorPath => {
  const gone = new Set(subs);
  return { subpaths: path.subpaths.filter((_, i) => !gone.has(i)) };
};

/* ---------------------------------------------------------------------------
 * Moving
 * ------------------------------------------------------------------------ */

const shift = (p: Pt, dx: number, dy: number) => pt(p.x + dx, p.y + dy);

/** Move the anchors in `keys` (with their handles) by dx, dy. */
export const moveAnchors = (path: VectorPath, keys: Set<AnchorKey>, dx: number, dy: number): VectorPath => ({
  subpaths: path.subpaths.map((sp, sub) => {
    if (!sp.points.some((_, i) => keys.has(anchorKey(sub, i)))) return sp;
    return settle({
      ...sp,
      points: sp.points.map((p, i) => {
        if (!keys.has(anchorKey(sub, i))) return p;
        const next: PathPoint = { ...p, ...shift(p, dx, dy) };
        if (p.in) next.in = shift(p.in, dx, dy);
        if (p.out) next.out = shift(p.out, dx, dy);
        return next;
      }),
    });
  }),
});

/** Every anchor of the given components. */
export const componentKeys = (path: VectorPath, subs: Iterable<number>): Set<AnchorKey> => {
  const keys = new Set<AnchorKey>();
  for (const sub of subs) path.subpaths[sub]?.points.forEach((_, i) => keys.add(anchorKey(sub, i)));
  return keys;
};

/** Components that have at least one selected anchor. */
export const componentsOf = (keys: Iterable<AnchorKey>): number[] => [...new Set([...keys].map((k) => parseKey(k).sub))];

/**
 * Bend a curved segment so it passes through `to` at parameter `t` (dragging
 * a segment with Direct Selection). Its two inner controls move, weighted
 * by how much each one pulls on the curve at t. Smooth neighbours keep their
 * opposite handles in line.
 */
export const bendSegment = (path: VectorPath, sub: number, seg: number, t: number, to: Pt): VectorPath => {
  const sp = path.subpaths[sub];
  const n = sp.points.length;
  const c = segment(sp, seg);
  const tt = Math.min(0.9, Math.max(0.1, t));
  const at = cubicAt(c, tt);
  const dx = to.x - at.x;
  const dy = to.y - at.y;
  const u = 1 - tt;
  const w1 = 3 * u * u * tt;
  const w2 = 3 * u * tt * tt;
  // Move each control in proportion to its weight so B(t) lands on `to`.
  const k = 1 / (w1 * w1 + w2 * w2);
  const d1 = pt(dx * w1 * k, dy * w1 * k);
  const d2 = pt(dx * w2 * k, dy * w2 * k);
  const a = sp.points[seg];
  const bIndex = (seg + 1) % n;
  const b = sp.points[bIndex];
  const newA = moveHandle({ ...a, auto: undefined }, "out", shift(c[1], d1.x, d1.y));
  const newB = moveHandle({ ...b, auto: undefined }, "in", shift(c[2], d2.x, d2.y));
  return withSubpath(path, sub, (s) => ({
    ...s,
    points: s.points.map((p, i) => (i === seg ? newA : i === bIndex ? newB : p)),
  }));
};

/** Duplicate components (Alt-drag with Path Selection). Returns the copies' indices. */
export const duplicateComponents = (path: VectorPath, subs: number[]): { path: VectorPath; copies: number[] } => {
  const copies = subs.map((_, i) => path.subpaths.length + i);
  return {
    path: { subpaths: [...path.subpaths, ...subs.map((s) => ({ ...path.subpaths[s], points: path.subpaths[s].points.map((p) => ({ ...p })) }))] },
    copies,
  };
};

/** Set the path operation of components. */
export const setOps = (path: VectorPath, subs: Iterable<number>, op: PathOp): VectorPath => {
  const set = new Set(subs);
  return { subpaths: path.subpaths.map((sp, i) => (set.has(i) ? { ...sp, op } : sp)) };
};

/** Move components to the front (end of the list) or back (start). Returns the new indices. */
export const arrangeComponents = (path: VectorPath, subs: number[], to: "front" | "back"): { path: VectorPath; moved: number[] } => {
  const set = new Set(subs);
  const picked = path.subpaths.filter((_, i) => set.has(i));
  const rest = path.subpaths.filter((_, i) => !set.has(i));
  const subpaths = to === "front" ? [...rest, ...picked] : [...picked, ...rest];
  const moved = to === "front" ? picked.map((_, i) => rest.length + i) : picked.map((_, i) => i);
  return { path: { subpaths }, moved };
};

/** Anchors inside a rectangle (marquee with Direct Selection). */
export const anchorsInRect = (path: VectorPath, r: { x: number; y: number; width: number; height: number }): AnchorKey[] => {
  const keys: AnchorKey[] = [];
  path.subpaths.forEach((sp, sub) =>
    sp.points.forEach((p, i) => {
      if (p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height) keys.push(anchorKey(sub, i));
    })
  );
  return keys;
};

/** Toggle an automatic (Curvature Pen) point between smooth and corner. */
export const toggleAutoCorner = (path: VectorPath, sub: number, index: number): VectorPath =>
  updatePoint(path, sub, index, (p) => {
    const smooth = !(p.auto ? p.smooth : !!(p.in || p.out));
    return smooth ? { x: p.x, y: p.y, auto: true, smooth: true } : { x: p.x, y: p.y, auto: true };
  });

/** Number of segments a component has (re-exported for callers that only import editing). */
export { segmentCount };
