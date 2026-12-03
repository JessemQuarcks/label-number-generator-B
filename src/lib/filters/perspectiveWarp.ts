/**
 * Edit ▸ Perspective Warp: its settings and its geometry.
 *
 * Layout lays planes (quads) over the picture — the faces of a building,
 * say — and joins them along shared edges. Warp then moves their corners.
 * Each plane is carried by the perspective map (homography) from where its
 * four corners were to where they are, so straight lines on a plane stay
 * straight. Two joined planes need not agree along their shared edge (two
 * perspective maps with the same end points can still space the points
 * between differently), so each plane is eased towards the middle of the
 * two along that edge: the picture never tears. Outside the planes the
 * picture follows whichever plane is nearest, blending between them.
 *
 * Pure and small: the editor loads this at startup (for reach and labels);
 * perspectiveWarpRender.ts draws with it.
 */
import type { PerspectiveLock, PerspectivePoint, PerspectiveWarpSettings } from "../../types";
import type { Mat3, Pt, Quad } from "../transform";
import { invert, isConvex, pointInPolygon, quadToQuad, signedArea, squareToQuad } from "../transform";

export const PERSPECTIVE_LIMITS = {
  quads: 12,
  points: 48,
  /** Fractions of the layer: corners may leave it, but not for ever. */
  reach: { min: -3, max: 4 },
} as const;

export const defaultPerspectiveWarp = (): PerspectiveWarpSettings => ({ kind: "perspectiveWarp", points: [], quads: [], locks: [], showGrid: true });

const movedPoint = (p: PerspectivePoint) => Math.abs(p.wx - p.x) > 1e-6 || Math.abs(p.wy - p.y) > 1e-6;

/** Does it change the picture at all? */
export const perspectiveActive = (s: PerspectiveWarpSettings) => s.quads.length > 0 && s.quads.some((q) => q.some((i) => s.points[i] && movedPoint(s.points[i])));

/** "2 planes" */
export const perspectiveLabel = (s: PerspectiveWarpSettings): string => {
  if (!s.quads.length) return "No planes";
  return `${s.quads.length} plane${s.quads.length === 1 ? "" : "s"}${perspectiveActive(s) ? "" : " · not warped"}`;
};

/** A plane's corners: as laid out, or as warped. */
export const quadCorners = (points: PerspectivePoint[], q: readonly number[], warped: boolean): Quad =>
  q.map((i) => (warped ? { x: points[i].wx, y: points[i].wy } : { x: points[i].x, y: points[i].y })) as Quad;

/** A plane a perspective map can carry: convex, not folded over, not a sliver. */
export const quadUsable = (c: Quad, aspect = 1): boolean => {
  const q = c.map((p) => ({ x: p.x * aspect, y: p.y })) as Quad;
  return isConvex(q) && signedArea(q) > 1e-5;
};

/** Every plane usable, laid out and (with `warped`) warped. */
export const planesUsable = (s: Pick<PerspectiveWarpSettings, "points" | "quads">, warped: boolean, aspect = 1): boolean =>
  s.quads.every((q) => quadUsable(quadCorners(s.points, q, false), aspect) && (!warped || quadUsable(quadCorners(s.points, q, true), aspect)));

/* -------------------------------------------------------------------------
 * The map
 * ---------------------------------------------------------------------- */

/** Less of a plane's depth than this is "past the horizon": nothing is drawn there. */
const HORIZON = 0.04;

interface Plane {
  src: Quad;
  /** Source → warped. */
  H: Mat3;
  /** H's depth at the plane's middle: the sign and size depths are measured against. */
  wc: number;
  /** Unit square → source, and back. */
  S: Mat3;
  U: Mat3;
  /** The plane joined along each edge (top, right, bottom, left), or −1. */
  next: [number, number, number, number];
}

const through = (m: Mat3, x: number, y: number): [number, number, number] => [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5], m[6] * x + m[7] * y + m[8]];

const segmentDistance = (px: number, py: number, a: Pt, b: Pt, aspect: number): number => {
  const ax = a.x * aspect;
  const bx = b.x * aspect;
  const dx = bx - ax;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 < 1e-18 ? 0 : Math.min(1, Math.max(0, ((px - ax) * dx + (py - a.y) * dy) / l2));
  return Math.hypot(px - ax - t * dx, py - a.y - t * dy);
};

export type PerspectiveMap = (x: number, y: number) => [number, number] | null;

/**
 * Where the warp takes a point of the layer (fractions of it, in and out) —
 * or null where that point has gone past a plane's horizon. `aspect` is the
 * layer's width over its height, for measuring which plane is nearest.
 */
export const perspectiveMap = (s: PerspectiveWarpSettings, aspect = 1): PerspectiveMap => {
  const planes: Plane[] = [];
  const owner: number[] = [];
  s.quads.forEach((q, qi) => {
    if (q.some((i) => !s.points[i])) return;
    const src = quadCorners(s.points, q, false);
    const dst = quadCorners(s.points, q, true);
    if (!quadUsable(src, aspect) || !quadUsable(dst, aspect)) return;
    const H = quadToQuad(src, dst);
    const S = squareToQuad(src);
    const U = invert(S);
    if (!H || !U) return;
    const cx = (src[0].x + src[1].x + src[2].x + src[3].x) / 4;
    const cy = (src[0].y + src[1].y + src[2].y + src[3].y) / 4;
    const wc = through(H, cx, cy)[2];
    if (!Number.isFinite(wc) || Math.abs(wc) < 1e-12) return;
    planes.push({ src, H, wc, S, U, next: [-1, -1, -1, -1] });
    owner.push(qi);
  });
  if (!planes.length || !perspectiveActive(s)) return (x, y) => [x, y];

  // Which planes share an edge.
  const edges = new Map<string, { plane: number; edge: number }>();
  planes.forEach((_, pi) => {
    const q = s.quads[owner[pi]];
    for (let k = 0; k < 4; k += 1) {
      const a = q[k];
      const b = q[(k + 1) % 4];
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const other = edges.get(key);
      if (other && planes[other.plane].next[other.edge] < 0) {
        planes[other.plane].next[other.edge] = pi;
        planes[pi].next[k] = other.plane;
      } else if (!other) edges.set(key, { plane: pi, edge: k });
    }
  });

  /** A plane's own map at a point, or null past its horizon. */
  const own = (p: Plane, x: number, y: number): [number, number] | null => {
    const [X, Y, w] = through(p.H, x, y);
    const depth = w / p.wc;
    return depth > HORIZON ? [X / w, Y / w] : null;
  };

  /** A plane's map, eased towards its neighbours along the edges they share. */
  const eased = (p: Plane, x: number, y: number): [number, number] | null => {
    const at = own(p, x, y);
    if (!at) return null;
    if (p.next[0] < 0 && p.next[1] < 0 && p.next[2] < 0 && p.next[3] < 0) return at;
    // Where the point is across and down the plane, 0…1.
    const [un, vn, wn] = through(p.U, x, y);
    const ok = Math.abs(wn) > 1e-12;
    const u = ok ? Math.min(1, Math.max(0, un / wn)) : 0.5;
    const v = ok ? Math.min(1, Math.max(0, vn / wn)) : 0.5;
    let ox = at[0];
    let oy = at[1];
    for (let k = 0; k < 4; k += 1) {
      const nb = p.next[k];
      if (nb < 0) continue;
      const weight = k === 0 ? 1 - v : k === 1 ? u : k === 2 ? v : 1 - u;
      if (weight <= 0) continue;
      // The point of the shared edge level with this one.
      const [ex, ey, ew] = k === 0 ? through(p.S, u, 0) : k === 1 ? through(p.S, 1, v) : k === 2 ? through(p.S, u, 1) : through(p.S, 0, v);
      if (Math.abs(ew) < 1e-12) continue;
      const mine = own(p, ex / ew, ey / ew);
      const theirs = own(planes[nb], ex / ew, ey / ew);
      if (!mine || !theirs) continue;
      ox += weight * 0.5 * (theirs[0] - mine[0]);
      oy += weight * 0.5 * (theirs[1] - mine[1]);
    }
    return [ox, oy];
  };

  const dist = new Float64Array(planes.length);
  return (x, y) => {
    const pt = { x, y };
    let nearest = -1;
    for (let i = 0; i < planes.length; i += 1) {
      const p = planes[i];
      if (pointInPolygon(pt, p.src)) return eased(p, x, y);
      let d = Infinity;
      for (let k = 0; k < 4; k += 1) d = Math.min(d, segmentDistance(x * aspect, y, p.src[k], p.src[(k + 1) % 4], aspect));
      dist[i] = d;
      if (nearest < 0 || d < dist[nearest]) nearest = i;
    }
    if (dist[nearest] < 1e-9 || planes.length === 1) return eased(planes[nearest], x, y);
    // Between planes: each pulls with a high power of its nearness, so the crease between two faces carries on
    // past their ends almost as sharp as it is between them. The nearest must be able to show the point at all.
    const first = eased(planes[nearest], x, y);
    if (!first) return null;
    let sx = 0;
    let sy = 0;
    let sw = 0;
    for (let i = 0; i < planes.length; i += 1) {
      const at = i === nearest ? first : eased(planes[i], x, y);
      if (!at) continue;
      const w = (dist[nearest] / dist[i]) ** 6;
      sx += w * at[0];
      sy += w * at[1];
      sw += w;
    }
    return [sx / sw, sy / sw];
  };
};

/**
 * How far the warped layer reaches past its own box, as fractions of its
 * width and height: what must be added around it for nothing to be cut off.
 */
export const perspectiveOutset = (s: PerspectiveWarpSettings, aspect = 1): { x: number; y: number } => {
  if (!perspectiveActive(s)) return { x: 0, y: 0 };
  const map = perspectiveMap(s, aspect);
  let x = 0;
  let y = 0;
  const STEPS = 16;
  const look = (fx: number, fy: number) => {
    const at = map(fx, fy);
    if (!at) return;
    x = Math.max(x, -at[0], at[0] - 1);
    y = Math.max(y, -at[1], at[1] - 1);
  };
  for (let i = 0; i <= STEPS; i += 1) {
    look(i / STEPS, 0);
    look(i / STEPS, 1);
    look(0, i / STEPS);
    look(1, i / STEPS);
  }
  const cap = PERSPECTIVE_LIMITS.reach.max - 1;
  return { x: Math.min(cap, x), y: Math.min(cap, y) };
};

/* -------------------------------------------------------------------------
 * Editing: straightening, joining, removing
 * ---------------------------------------------------------------------- */

const groups = (count: number, pairs: [number, number][]): number[] => {
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const [a, b] of pairs) parent[find(a)] = find(b);
  return parent.map((_, i) => find(i));
};

/**
 * The points with every straightened edge straight again: the corners of a
 * vertical edge share one x, of a horizontal edge one y. `lead` is the corner
 * being dragged — its edges follow it; elsewhere corners meet in the middle.
 */
export const applyLocks = (points: PerspectivePoint[], locks: PerspectiveLock[], lead = -1): PerspectivePoint[] => {
  if (!locks.length) return points;
  const out = points.map((p) => ({ ...p }));
  for (const axis of ["v", "h"] as const) {
    const pairs = locks.filter((l) => l.axis === axis && points[l.a] && points[l.b]).map((l): [number, number] => [l.a, l.b]);
    if (!pairs.length) continue;
    const of = groups(points.length, pairs);
    const members = new Map<number, number[]>();
    of.forEach((g, i) => members.set(g, [...(members.get(g) ?? []), i]));
    for (const list of members.values()) {
      if (list.length < 2) continue;
      const key = axis === "v" ? "wx" : "wy";
      const value = list.includes(lead) ? points[lead][key] : list.reduce((n, i) => n + points[i][key], 0) / list.length;
      for (const i of list) out[i][key] = value;
    }
  }
  return out;
};

/** Every edge of every plane, once: its two corners. */
export const planeEdges = (quads: PerspectiveWarpSettings["quads"]): [number, number][] => {
  const seen = new Set<string>();
  const out: [number, number][] = [];
  for (const q of quads) {
    for (let k = 0; k < 4; k += 1) {
      const a = Math.min(q[k], q[(k + 1) % 4]);
      const b = Math.max(q[k], q[(k + 1) % 4]);
      if (seen.has(`${a}:${b}`)) continue;
      seen.add(`${a}:${b}`);
      out.push([a, b]);
    }
  }
  return out;
};

/** Which way a warped edge runs, nearer upright ("v") or nearer level ("h"). */
export const edgeAxis = (points: PerspectivePoint[], a: number, b: number, aspect = 1): "h" | "v" =>
  Math.abs(points[a].wx - points[b].wx) * aspect < Math.abs(points[a].wy - points[b].wy) ? "v" : "h";

/**
 * The warp buttons: stand every nearly upright edge upright ("v"), lay
 * every nearly level edge level ("h"), or both. Null if that would fold a
 * plane over.
 */
export const straighten = (s: PerspectiveWarpSettings, which: "v" | "h" | "both", aspect = 1): PerspectivePoint[] | null => {
  const locks: PerspectiveLock[] = planeEdges(s.quads)
    .map(([a, b]) => ({ a, b, axis: edgeAxis(s.points, a, b, aspect) }))
    .filter((l) => which === "both" || l.axis === which);
  const points = applyLocks(applyLocks(s.points, s.locks), [...s.locks, ...locks]);
  return planesUsable({ points, quads: s.quads }, true, aspect) ? points : null;
};

/** Drop corners no plane uses, and straightened edges that are no longer edges. */
export const tidy = (s: PerspectiveWarpSettings): PerspectiveWarpSettings => {
  const used = new Set(s.quads.flat());
  const index = new Map<number, number>();
  const points: PerspectivePoint[] = [];
  s.points.forEach((p, i) => {
    if (!used.has(i)) return;
    index.set(i, points.length);
    points.push(p);
  });
  const quads = s.quads.map((q) => q.map((i) => index.get(i) as number) as [number, number, number, number]);
  const real = new Set(planeEdges(quads).map(([a, b]) => `${a}:${b}`));
  const locks = s.locks
    .map((l) => ({ ...l, a: index.get(l.a) ?? -1, b: index.get(l.b) ?? -1 }))
    .filter((l) => l.a >= 0 && l.b >= 0 && real.has(`${Math.min(l.a, l.b)}:${Math.max(l.a, l.b)}`));
  return { ...s, points, quads, locks };
};

export const removePlane = (s: PerspectiveWarpSettings, quad: number): PerspectiveWarpSettings => tidy({ ...s, quads: s.quads.filter((_, i) => i !== quad) });

/** A new plane: an upright rectangle between two opposite corners. */
export const addPlane = (s: PerspectiveWarpSettings, a: Pt, b: Pt): PerspectiveWarpSettings => {
  const x0 = Math.min(a.x, b.x);
  const x1 = Math.max(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const y1 = Math.max(a.y, b.y);
  const at = s.points.length;
  const corner = (x: number, y: number): PerspectivePoint => ({ x, y, wx: x, wy: y });
  return {
    ...s,
    points: [...s.points, corner(x0, y0), corner(x1, y0), corner(x1, y1), corner(x0, y1)],
    quads: [...s.quads, [at, at + 1, at + 2, at + 3]],
  };
};

/** The planes joined to a plane, itself included: they move as one. */
export const joinedPlanes = (quads: PerspectiveWarpSettings["quads"], quad: number): number[] => {
  const out = new Set([quad]);
  let grew = true;
  while (grew) {
    grew = false;
    quads.forEach((q, i) => {
      if (out.has(i)) return;
      if ([...out].some((o) => quads[o].some((p) => q.includes(p)))) {
        out.add(i);
        grew = true;
      }
    });
  }
  return [...out];
};

export interface PlaneJoin {
  /** The moving plane's corners, and the corners of the plane it meets that they would become. */
  from: [number, number];
  to: [number, number];
}

/**
 * Layout: an edge of the planes being moved that has come close enough to
 * an edge of another plane to join it — both ends within `tolerance`
 * (fractions of the layer's height) of the other edge's ends.
 */
export const findJoin = (s: PerspectiveWarpSettings, moving: number[], tolerance: number, aspect = 1): PlaneJoin | null => {
  const near = (a: number, b: number) => Math.hypot((s.points[a].x - s.points[b].x) * aspect, s.points[a].y - s.points[b].y) <= tolerance;
  const mine = new Set(moving.flatMap((q) => s.quads[q]));
  let best: PlaneJoin | null = null;
  let bestD = Infinity;
  for (const m of moving) {
    for (let k = 0; k < 4; k += 1) {
      const a = s.quads[m][k];
      const b = s.quads[m][(k + 1) % 4];
      for (let o = 0; o < s.quads.length; o += 1) {
        if (moving.includes(o)) continue;
        for (let j = 0; j < 4; j += 1) {
          // Neighbours run their shared edge in opposite directions.
          const c = s.quads[o][(j + 1) % 4];
          const d = s.quads[o][j];
          if (mine.has(c) || mine.has(d) || (a === c && b === d)) continue;
          if (!near(a, c) || !near(b, d)) continue;
          const dd = Math.hypot((s.points[a].x - s.points[c].x) * aspect, s.points[a].y - s.points[c].y) + Math.hypot((s.points[b].x - s.points[d].x) * aspect, s.points[b].y - s.points[d].y);
          if (dd < bestD) {
            bestD = dd;
            best = { from: [a, b], to: [c, d] };
          }
        }
      }
    }
  }
  return best;
};

/** Join two edges: the moving plane's two corners become the other plane's. Null if a plane would fold. */
export const joinPlanes = (s: PerspectiveWarpSettings, join: PlaneJoin, aspect = 1): PerspectiveWarpSettings | null => {
  const swap = new Map([
    [join.from[0], join.to[0]],
    [join.from[1], join.to[1]],
  ]);
  const quads = s.quads.map((q) => q.map((i) => swap.get(i) ?? i) as [number, number, number, number]);
  if (quads.some((q) => new Set(q).size < 4)) return null;
  const next = tidy({ ...s, quads });
  return planesUsable(next, true, aspect) ? next : null;
};
