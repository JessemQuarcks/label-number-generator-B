/**
 * Vanishing Point's geometry. Pure.
 *
 * Four corners clicked on a picture are the image of a rectangle lying in
 * space. From where its sides vanish, the camera's focal length follows
 * (for square pixels and a centred lens), and with it the rectangle itself:
 * its place, its tilt and its true proportions. That is what makes
 * everything else possible —
 *
 *  - a *surface* for each plane: flat coordinates in which a brush is round,
 *    a marquee is a rectangle and a clone keeps its size, however the plane
 *    recedes in the picture;
 *  - planes torn off at an angle, hinged in space on the edge they share,
 *    which then project back into the picture correctly;
 *  - one surface for all the planes that hang together, unfolded flat like a
 *    cardboard box, so that a stroke or a selection runs around a corner.
 *
 * Positions on the picture are in "reference pixels": the layer's document
 * size when the planes were drawn (see VanishingPointSettings).
 */
import type { GalleryPoint, VanishingPointSettings, VpChildPlane, VpEdge, VpMeasure, VpOp, VpPlane, VpQuad, VpRect, VpRootPlane } from "../../types";
import { isChildPlane, isRootPlane, planeDescendants, planeRoot } from "./vanishingPoint";

export type Vec3 = [number, number, number];
/** Row-major 3 × 3. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];
export type Pt = [number, number];

/**
 * ok: a rectangle in space that makes sense. approx: usable, but its
 * perspective can't be that of a real rectangle (Photoshop draws it yellow).
 * invalid: not a plane at all — crossed over, or reaching behind the camera
 * (red); nothing can be done on it.
 */
export type PlaneStatus = "ok" | "approx" | "invalid";

export interface Plane3 {
  id: string;
  /** The root plane whose surface this is part of. */
  group: string;
  parent?: string;
  edge?: VpEdge;
  /** Where it lies on the group's surface. */
  rect: VpRect;
  /** In space: the point at the rect's (x0, y0), and unit vectors along the surface's x and y. */
  O: Vec3;
  X: Vec3;
  Y: Vec3;
  focal: number;
  /** Surface → picture (reference pixels), and back. */
  H: Mat3;
  Hinv: Mat3;
  /** The rect's corners on the picture: top-left, top-right, bottom-right, bottom-left. */
  quad: [Pt, Pt, Pt, Pt];
  status: PlaneStatus;
}

export interface VpScene {
  width: number;
  height: number;
  planes: Plane3[];
  byId: Map<string, Plane3>;
  groups: Map<string, Plane3[]>;
}

/* ---------- small linear algebra ---------- */

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: Vec3): Vec3 => {
  const l = len(a);
  return l > 1e-12 ? mul(a, 1 / l) : [1, 0, 0];
};

export const invert3 = (m: Mat3): Mat3 | null => {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  const k = 1 / det;
  return [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, C * k, (b * g - a * h) * k, (a * e - b * d) * k];
};

/** Apply a homography; null where the point lies on or beyond the plane's horizon. */
export const project = (m: Mat3, x: number, y: number): Pt | null => {
  const w = m[6] * x + m[7] * y + m[8];
  if (!(w > 1e-9)) return null;
  return [(m[0] * x + m[1] * y + m[2]) / w, (m[3] * x + m[4] * y + m[5]) / w];
};

const convex = (q: Pt[]): boolean => {
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const c = q[(i + 2) % 4];
    const z = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(z) < 1e-9) return false;
    if (sign === 0) sign = Math.sign(z);
    else if (Math.sign(z) !== sign) return false;
  }
  return true;
};

/* ---------- a plane in space ---------- */

/** The homography of a plane in space: surface (x, y) → picture, for a lens of focal length `f` centred at (cx, cy). */
const planeHomography = (O: Vec3, X: Vec3, Y: Vec3, rect: VpRect, f: number, cx: number, cy: number): Mat3 => {
  // The point of the plane at surface (0, 0).
  const B = sub(sub(O, mul(X, rect[0])), mul(Y, rect[1]));
  const col = (v: Vec3): Vec3 => [f * v[0] + cx * v[2], f * v[1] + cy * v[2], v[2]];
  const a = col(X);
  const b = col(Y);
  const c = col(B);
  return [a[0], b[0], c[0], a[1], b[1], c[1], a[2], b[2], c[2]];
};

const finish = (p: Omit<Plane3, "H" | "Hinv" | "quad" | "status">, cx: number, cy: number, status: PlaneStatus): Plane3 => {
  const H = planeHomography(p.O, p.X, p.Y, p.rect, p.focal, cx, cy);
  const Hinv = invert3(H);
  const [x0, y0, x1, y1] = p.rect;
  const corners = [project(H, x0, y0), project(H, x1, y0), project(H, x1, y1), project(H, x0, y1)];
  const sized = x1 - x0 > 1e-6 && y1 - y0 > 1e-6;
  const good = sized && !!Hinv && corners.every((c) => c && Number.isFinite(c[0]) && Number.isFinite(c[1])) && convex(corners as Pt[]);
  const none: Pt = [0, 0];
  return {
    ...p,
    H,
    Hinv: Hinv ?? [1, 0, 0, 0, 1, 0, 0, 0, 1],
    quad: [corners[0] ?? none, corners[1] ?? none, corners[2] ?? none, corners[3] ?? none],
    status: good ? status : "invalid",
  };
};

const rootPlane = (plane: VpRootPlane, W: number, H: number): Plane3 => {
  const cx = W / 2;
  const cy = H / 2;
  const diag = Math.hypot(W, H);
  // Corners about the lens's centre.
  const q = plane.quad.map((p): Pt => [p.x * W - cx, p.y * H - cy]);
  const [p0, p1, p2, p3] = q;
  // The unit square → the four corners (Heckbert).
  const sx = p0[0] - p1[0] + p2[0] - p3[0];
  const sy = p0[1] - p1[1] + p2[1] - p3[1];
  const dx1 = p1[0] - p2[0];
  const dx2 = p3[0] - p2[0];
  const dy1 = p1[1] - p2[1];
  const dy2 = p3[1] - p2[1];
  const det = dx1 * dy2 - dy1 * dx2;
  let status: PlaneStatus = convex(q) && Math.abs(det) > 1e-9 ? "ok" : "invalid";
  const g = status === "invalid" ? 0 : (sx * dy2 - sy * dx2) / det;
  const h = status === "invalid" ? 0 : (dx1 * sy - dy1 * sx) / det;
  // A corner beyond the horizon: not a plane seen from in front.
  if (1 + g <= 1e-6 || 1 + h <= 1e-6 || 1 + g + h <= 1e-6) status = "invalid";
  const a = p1[0] - p0[0] + g * p1[0];
  const b = p3[0] - p0[0] + h * p3[0];
  const d = p1[1] - p0[1] + g * p1[1];
  const e = p3[1] - p0[1] + h * p3[1];
  // Both pairs of sides vanish somewhere: the two directions are at right angles in space only for one focal length.
  let focal = 1.2 * diag;
  if (Math.abs(g) * diag > 1e-4 && Math.abs(h) * diag > 1e-4) {
    const f2 = -(a * b + d * e) / (g * h);
    if (f2 > 0) focal = Math.min(40 * diag, Math.max(0.2 * diag, Math.sqrt(f2)));
    else if (status === "ok") status = "approx";
  }
  const E1: Vec3 = [a, d, g * focal];
  const E2: Vec3 = [b, e, h * focal];
  const w = Math.max(1e-6, len(E1));
  const ht = Math.max(1e-6, len(E2));
  const X = unit(E1);
  const Y = unit(E2);
  const P0: Vec3 = [p0[0], p0[1], focal];
  const ext = plane.extent;
  const rect: VpRect = ext && ext[2] - ext[0] > 1e-6 && ext[3] - ext[1] > 1e-6 ? [ext[0], ext[1], ext[2], ext[3]] : [0, 0, w, ht];
  const O = add(add(P0, mul(X, rect[0])), mul(Y, rect[1]));
  return finish({ id: plane.id, group: plane.id, rect, O, X, Y, focal }, cx, cy, status);
};

/** The point in space at a plane's surface (x, y). */
const point3 = (p: Plane3, x: number, y: number): Vec3 => add(add(p.O, mul(p.X, x - p.rect[0])), mul(p.Y, y - p.rect[1]));

const childPlane = (plane: VpChildPlane, parent: Plane3, W: number, H: number): Plane3 => {
  const [x0, y0, x1, y1] = parent.rect;
  const L = Math.max(1e-3, plane.length);
  const along: [number, number] = plane.edge === 1 || plane.edge === 3 ? [y0, y1] : [x0, x1];
  const a0 = plane.span ? Math.min(plane.span[0], plane.span[1]) : along[0];
  const a1 = plane.span ? Math.max(plane.span[0], plane.span[1]) : along[1];
  // The parent's far side, as seen: the way a plane at right angles turns when torn off.
  let n = unit(cross(parent.X, parent.Y));
  if (n[2] < 0) n = mul(n, -1);
  const out = plane.edge === 1 ? parent.X : plane.edge === 3 ? mul(parent.X, -1) : plane.edge === 2 ? parent.Y : mul(parent.Y, -1);
  const t = (plane.angle * Math.PI) / 180;
  // 180° lies flat, carrying on from the parent; 90° stands at right angles.
  const dir = unit(add(mul(out, -Math.cos(t)), mul(n, Math.sin(t))));
  let rect: VpRect;
  let O: Vec3;
  let X = parent.X;
  let Y = parent.Y;
  if (plane.edge === 1) {
    rect = [x1, a0, x1 + L, a1];
    O = point3(parent, x1, a0);
    X = dir;
  } else if (plane.edge === 3) {
    rect = [x0 - L, a0, x0, a1];
    O = add(point3(parent, x0, a0), mul(dir, L));
    X = mul(dir, -1);
  } else if (plane.edge === 2) {
    rect = [a0, y1, a1, y1 + L];
    O = point3(parent, a0, y1);
    Y = dir;
  } else {
    rect = [a0, y0 - L, a1, y0];
    O = add(point3(parent, a0, y0), mul(dir, L));
    Y = mul(dir, -1);
  }
  const p = finish({ id: plane.id, group: parent.group, parent: parent.id, edge: plane.edge, rect, O, X, Y, focal: parent.focal }, W / 2, H / 2, parent.status === "invalid" ? "invalid" : parent.status);
  // Any corner behind the camera: it can't be drawn.
  const behind = [point3(p, rect[0], rect[1]), point3(p, rect[2], rect[1]), point3(p, rect[2], rect[3]), point3(p, rect[0], rect[3])].some((c) => c[2] <= parent.focal * 1e-3);
  return behind ? { ...p, status: "invalid" } : p;
};

/** The size the geometry is worked out at: the settings' own, or — for settings that have none yet — the layer's. */
export const refSize = (s: Pick<VanishingPointSettings, "refWidth" | "refHeight">, docWidth: number, docHeight: number) =>
  s.refWidth > 0 && s.refHeight > 0 ? { width: s.refWidth, height: s.refHeight } : { width: Math.max(1, docWidth), height: Math.max(1, docHeight) };

/** Every plane, in space and on the picture. Planes whose parent is missing are left out. */
export const buildScene = (planes: VpPlane[], width: number, height: number): VpScene => {
  const out: Plane3[] = [];
  const byId = new Map<string, Plane3>();
  for (const p of planes) {
    if (!isRootPlane(p) || byId.has(p.id)) continue;
    const plane = rootPlane(p, width, height);
    out.push(plane);
    byId.set(p.id, plane);
  }
  // Children once their parent is there; a few passes reach any depth.
  let pendingPlanes = planes.filter(isChildPlane);
  for (let pass = 0; pass < 32 && pendingPlanes.length; pass += 1) {
    const next: VpChildPlane[] = [];
    for (const p of pendingPlanes) {
      const parent = byId.get(p.parent);
      if (byId.has(p.id)) continue;
      if (!parent) {
        next.push(p);
        continue;
      }
      const plane = childPlane(p, parent, width, height);
      out.push(plane);
      byId.set(p.id, plane);
    }
    if (next.length === pendingPlanes.length) break;
    pendingPlanes = next;
  }
  const groups = new Map<string, Plane3[]>();
  for (const p of out) groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
  return { width, height, planes: out, byId, groups };
};

/** A plane's corners in space (x right, y down, z away from the camera): top-left, top-right, bottom-right, bottom-left. */
export const planeCorners3 = (p: Plane3): [Vec3, Vec3, Vec3, Vec3] => {
  const [x0, y0, x1, y1] = p.rect;
  return [point3(p, x0, y0), point3(p, x1, y0), point3(p, x1, y1), point3(p, x0, y1)];
};

/* ---------- finding things ---------- */

const inRect = (r: VpRect, x: number, y: number, eps = 0) => x >= r[0] - eps && x <= r[2] + eps && y >= r[1] - eps && y <= r[3] + eps;

/** Surface (x, y) → picture, on whichever of the group's planes holds that point. */
export const surfaceToImage = (scene: VpScene, group: string, x: number, y: number): Pt | null => {
  if (group === "") return [x, y];
  for (const p of scene.groups.get(group) ?? []) {
    if (p.status !== "invalid" && inRect(p.rect, x, y, 1e-6)) return project(p.H, x, y);
  }
  return null;
};

/** The plane under a point of the picture — the one drawn last first — and where on its surface. */
export const hitPlane = (scene: VpScene, px: number, py: number, only?: string): { plane: Plane3; x: number; y: number } | null => {
  for (let i = scene.planes.length - 1; i >= 0; i -= 1) {
    const p = scene.planes[i];
    if (p.status === "invalid" || (only !== undefined && p.group !== only)) continue;
    const s = project(p.Hinv, px, py);
    if (s && inRect(p.rect, s[0], s[1])) return { plane: p, x: s[0], y: s[1] };
  }
  return null;
};

/**
 * A point of the picture on a group's surface even when it is off every
 * plane: on the nearest plane's own surface, carried on past its edge — so a
 * drag that leaves the planes still goes somewhere sensible.
 */
export const imageToSurface = (scene: VpScene, group: string, px: number, py: number, prefer?: string): Pt | null => {
  if (group === "") return [px, py];
  const hit = hitPlane(scene, px, py, group);
  if (hit) return [hit.x, hit.y];
  const planes = (scene.groups.get(group) ?? []).filter((p) => p.status !== "invalid");
  const first = planes.find((p) => p.id === prefer) ?? planes[0];
  return first ? project(first.Hinv, px, py) : null;
};

/** How many picture pixels one surface pixel covers at a point (the square root of the area it maps to). */
export const surfaceScale = (p: Plane3, x: number, y: number): number => {
  const e = 0.5;
  const a = project(p.H, x - e, y);
  const b = project(p.H, x + e, y);
  const c = project(p.H, x, y - e);
  const d = project(p.H, x, y + e);
  if (!a || !b || !c || !d) return 0;
  const area = Math.abs((b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]));
  return Math.sqrt(area);
};

/** The extent of a group's planes on its surface. */
export const groupBounds = (scene: VpScene, group: string): VpRect | null => {
  if (group === "") return [0, 0, scene.width, scene.height];
  const planes = (scene.groups.get(group) ?? []).filter((p) => p.status !== "invalid");
  if (!planes.length) return null;
  return [Math.min(...planes.map((p) => p.rect[0])), Math.min(...planes.map((p) => p.rect[1])), Math.max(...planes.map((p) => p.rect[2])), Math.max(...planes.map((p) => p.rect[3]))];
};

/** A surface rectangle as outlines on the picture: one polygon for each plane it crosses. */
export const rectOnImage = (scene: VpScene, group: string, r: VpRect): Pt[][] => {
  if (group === "") return [[[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]]];
  const out: Pt[][] = [];
  for (const p of scene.groups.get(group) ?? []) {
    if (p.status === "invalid") continue;
    const x0 = Math.max(r[0], p.rect[0]);
    const y0 = Math.max(r[1], p.rect[1]);
    const x1 = Math.min(r[2], p.rect[2]);
    const y1 = Math.min(r[3], p.rect[3]);
    if (x1 <= x0 || y1 <= y0) continue;
    const pts = [project(p.H, x0, y0), project(p.H, x1, y0), project(p.H, x1, y1), project(p.H, x0, y1)];
    if (pts.every(Boolean)) out.push(pts as Pt[]);
  }
  return out;
};

/** A circle on a surface, as it looks on the picture. */
export const surfaceCircle = (scene: VpScene, group: string, x: number, y: number, r: number, prefer?: Plane3): Pt[] => {
  const out: Pt[] = [];
  for (let i = 0; i < 40; i += 1) {
    const a = (i / 40) * Math.PI * 2;
    const sx = x + Math.cos(a) * r;
    const sy = y + Math.sin(a) * r;
    const p = surfaceToImage(scene, group, sx, sy) ?? (prefer ? project(prefer.H, sx, sy) : null);
    if (p) out.push(p);
  }
  return out;
};

/** Where a surface point is on the picture — on its plane, or carried on past the first plane's edge. */
export const surfacePoint = (scene: VpScene, group: string, x: number, y: number): Pt | null => {
  const on = surfaceToImage(scene, group, x, y);
  if (on || group === "") return on;
  const first = (scene.groups.get(group) ?? []).find((p) => p.status !== "invalid");
  return first ? project(first.H, x, y) : null;
};

/* -------------------------------------------------------------------------
 * Editing planes
 * ---------------------------------------------------------------------- */

const MIN_SIDE = 4;

const norm = (p: Pt, W: number, H: number): GalleryPoint => ({ x: p[0] / W, y: p[1] / H });

/** x′ = (x − tx)·sx, y′ = (y − ty)·sy: how a surface's coordinates change when its root plane is reshaped. */
interface Rebase {
  group: string;
  tx: number;
  ty: number;
  sx: number;
  sy: number;
}

const rebaseOp = (op: VpOp, m: Rebase): VpOp => {
  const dst = op.group === m.group;
  const px = (x: number) => (x - m.tx) * m.sx;
  const py = (y: number) => (y - m.ty) * m.sy;
  const mean = Math.sqrt(m.sx * m.sy);
  if (op.type === "stamp" || op.type === "brush") {
    let next = op;
    if (dst) {
      const points = op.points.map((v, i) => (i % 2 === 0 ? px(v) : py(v)));
      next = { ...op, points, diameter: op.diameter * mean, ...(op.clip ? { clip: [px(op.clip[0]), py(op.clip[1]), px(op.clip[2]), py(op.clip[3])] as VpRect } : {}) };
    }
    if (next.type === "stamp" && op.type === "stamp") {
      const src = op.srcGroup === m.group;
      if (src && dst) next = { ...next, offset: [op.offset[0] * m.sx, op.offset[1] * m.sy] };
      else if (src || dst) {
        // Only one end moved: keep the stroke's first point copying from the same place.
        const x = op.points[0] ?? 0;
        const y = op.points[1] ?? 0;
        const sxy: Pt = [x + op.offset[0], y + op.offset[1]];
        const from: Pt = src ? [px(sxy[0]), py(sxy[1])] : sxy;
        const to: Pt = dst ? [px(x), py(y)] : [x, y];
        next = { ...next, offset: [from[0] - to[0], from[1] - to[1]] };
      }
    }
    return next;
  }
  if (op.type === "float") {
    const src = op.srcGroup === m.group;
    let next = op;
    if (src) next = { ...next, srcRect: [px(op.srcRect[0]), py(op.srcRect[1]), px(op.srcRect[2]), py(op.srcRect[3])] };
    if (dst) next = { ...next, center: [px(op.center[0]), py(op.center[1])], feather: op.feather * mean };
    // The copy keeps its size on the surface it sits on.
    if (dst && !src) next = { ...next, scaleX: op.scaleX * m.sx, scaleY: op.scaleY * m.sy };
    if (src && !dst) next = { ...next, scaleX: op.scaleX / m.sx, scaleY: op.scaleY / m.sy };
    return next;
  }
  return dst ? { ...op, center: [px(op.center[0]), py(op.center[1])], width: op.width * m.sx, height: op.height * m.sy, feather: op.feather * mean } : op;
};

const rebase = (s: VanishingPointSettings, m: Rebase): VanishingPointSettings => {
  const kids = new Set(planeDescendants(s.planes, m.group));
  return {
    ...s,
    planes: s.planes.map((p): VpPlane => {
      if (!isChildPlane(p) || !kids.has(p.id)) return p;
      const sideways = p.edge === 1 || p.edge === 3;
      return {
        ...p,
        length: p.length * (sideways ? m.sx : m.sy),
        ...(p.span ? { span: sideways ? [(p.span[0] - m.ty) * m.sy, (p.span[1] - m.ty) * m.sy] : [(p.span[0] - m.tx) * m.sx, (p.span[1] - m.tx) * m.sx] } : {}),
      };
    }),
    ops: s.ops.map((o) => rebaseOp(o, m)),
    measures: s.measures.map((v): VpMeasure => (v.group === m.group ? { ...v, a: [(v.a[0] - m.tx) * m.sx, (v.a[1] - m.ty) * m.sy], b: [(v.b[0] - m.tx) * m.sx, (v.b[1] - m.ty) * m.sy] } : v)),
  };
};

/**
 * Put a root plane's four corners somewhere else on the picture (reference
 * pixels). Everything on its surface stays where it was on the plane — a
 * stroke a third of the way across is still a third of the way across.
 */
export const setCorners = (s: VanishingPointSettings, scene: VpScene, id: string, pts: Pt[]): VanishingPointSettings => {
  const plane = s.planes.find((p) => p.id === id);
  const old = scene.byId.get(id);
  if (!plane || !isRootPlane(plane) || !old || pts.length !== 4) return s;
  const quad = pts.map((p) => norm(p, scene.width, scene.height)) as VpQuad;
  const next: VpRootPlane = { id, quad };
  const fresh = rootPlane(next, scene.width, scene.height);
  const moved: VanishingPointSettings = { ...s, planes: s.planes.map((p) => (p.id === id ? next : p)) };
  if (fresh.status === "invalid" || old.status === "invalid") return moved;
  const [x0, y0, x1, y1] = old.rect;
  return rebase(moved, { group: id, tx: x0, ty: y0, sx: fresh.rect[2] / (x1 - x0), sy: fresh.rect[3] / (y1 - y0) });
};

/** Drag one corner of a root plane. */
export const moveCorner = (s: VanishingPointSettings, scene: VpScene, id: string, corner: number, to: Pt): VanishingPointSettings => {
  const old = scene.byId.get(id);
  return old ? setCorners(s, scene, id, old.quad.map((p, i) => (i === corner ? to : p))) : s;
};

/** Drag a whole root plane across the picture. */
export const movePlane = (s: VanishingPointSettings, scene: VpScene, id: string, dx: number, dy: number): VanishingPointSettings => {
  const old = scene.byId.get(id);
  return old ? setCorners(s, scene, id, old.quad.map((p): Pt => [p[0] + dx, p[1] + dy])) : s;
};

/** Drag an edge of a plane along its own surface, to where the pointer is on the picture: the plane grows or shrinks, its perspective stays. */
export const stretchEdge = (s: VanishingPointSettings, scene: VpScene, id: string, edge: VpEdge, to: Pt): VanishingPointSettings => {
  const plane = s.planes.find((p) => p.id === id);
  const p3 = scene.byId.get(id);
  if (!plane || !p3 || p3.status === "invalid") return s;
  const at = project(p3.Hinv, to[0], to[1]);
  if (!at) return s;
  const [x0, y0, x1, y1] = p3.rect;
  if (isRootPlane(plane)) {
    const extent: VpRect =
      edge === 0 ? [x0, Math.min(at[1], y1 - MIN_SIDE), x1, y1] : edge === 1 ? [x0, y0, Math.max(at[0], x0 + MIN_SIDE), y1] : edge === 2 ? [x0, y0, x1, Math.max(at[1], y0 + MIN_SIDE)] : [Math.min(at[0], x1 - MIN_SIDE), y0, x1, y1];
    return { ...s, planes: s.planes.map((p) => (p.id === id ? { ...plane, extent } : p)) };
  }
  // A torn-off plane: its far edge sets how far it reaches, its sides how much of the hinge it spans.
  const hinge = ((plane.edge + 2) % 4) as VpEdge;
  if (edge === hinge) return s;
  const sideways = plane.edge === 1 || plane.edge === 3;
  if (edge === plane.edge) {
    const length = plane.edge === 1 ? at[0] - x0 : plane.edge === 3 ? x1 - at[0] : plane.edge === 2 ? at[1] - y0 : y1 - at[1];
    return { ...s, planes: s.planes.map((p) => (p.id === id ? { ...plane, length: Math.max(MIN_SIDE, length) } : p)) };
  }
  const lo = sideways ? y0 : x0;
  const hi = sideways ? y1 : x1;
  const v = sideways ? at[1] : at[0];
  const first = sideways ? edge === 0 : edge === 3;
  const span: [number, number] = first ? [Math.min(v, hi - MIN_SIDE), hi] : [lo, Math.max(v, lo + MIN_SIDE)];
  return { ...s, planes: s.planes.map((p) => (p.id === id ? { ...plane, span } : p)) };
};

/** Is there a plane torn off this edge already? (One to an edge — and none off the hinge a plane hangs by.) */
export const edgeTaken = (planes: VpPlane[], id: string, edge: VpEdge): boolean => {
  const plane = planes.find((p) => p.id === id);
  if (!plane) return true;
  if (isChildPlane(plane) && edge === (plane.edge + 2) % 4) return true;
  return planes.some((p) => isChildPlane(p) && p.parent === id && p.edge === edge);
};

/** Tear a plane off an edge, at right angles. Returns the settings and the new plane's id, or null if that edge is taken. */
export const tearOff = (s: VanishingPointSettings, id: string, edge: VpEdge, newId: string, length = 40): { settings: VanishingPointSettings; id: string } | null => {
  if (edgeTaken(s.planes, id, edge) || !planeRoot(s.planes, id)) return null;
  const child: VpChildPlane = { id: newId, parent: id, edge, angle: 90, length };
  return { settings: { ...s, planes: [...s.planes, child] }, id: newId };
};

/** The middle of each edge of a plane on the picture: top, right, bottom, left. */
export const edgeMidpoints = (p: Plane3): Pt[] => p.quad.map((a, i) => [(a[0] + p.quad[(i + 1) % 4][0]) / 2, (a[1] + p.quad[(i + 1) % 4][1]) / 2] as Pt);

/* ---------- measuring ---------- */

/** A measurement's length on the surface and its angle to the plane's x axis (0–180°). */
export const measureOf = (m: Pick<VpMeasure, "a" | "b">, scale = 1) => {
  const dx = m.b[0] - m.a[0];
  const dy = m.b[1] - m.a[1];
  let angle = (Math.atan2(-dy, dx) * 180) / Math.PI;
  if (angle < 0) angle += 180;
  if (angle >= 180) angle -= 180;
  return { length: Math.hypot(dx, dy) * scale, angle };
};
