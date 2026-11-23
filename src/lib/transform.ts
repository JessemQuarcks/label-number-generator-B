/**
 * Layer geometry: where a layer's box lands on the label.
 *
 * A layer is laid out in its box (x, y, width, height, all mm). Rendering
 * then, in order: mirrors it (flipX / flipY, about the box centre), bends it
 * (warp, a Bézier patch over the box), pulls the box corners to `distort`
 * (skew, distort and perspective are all a projective map of the box onto a
 * quad) and rotates the result about the box centre. Everything that needs
 * to know where a layer really is — the editor, print, the pixel compositor,
 * masks and hit testing — goes through this module, so they always agree.
 */
import type { LabelElement, Warp, WarpStyle } from "../types";

export interface Pt {
  x: number;
  y: number;
}

/** Four corners: top-left, top-right, bottom-right, bottom-left. */
export type Quad = [Pt, Pt, Pt, Pt];

/**
 * A row-major 3×3 projective matrix:
 * x' = (m0·x + m1·y + m2) / (m6·x + m7·y + m8), y' likewise with m3–m5.
 */
export type Mat3 = number[];

export const IDENTITY: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** a · b — applies b first, then a. */
export const mul = (a: Mat3, b: Mat3): Mat3 => {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r += 1) {
    for (let c = 0; c < 3; c += 1) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
};

export const apply = (m: Mat3, p: Pt): Pt => {
  const w = m[6] * p.x + m[7] * p.y + m[8];
  const d = Math.abs(w) < 1e-12 ? 1e-12 : w;
  return { x: (m[0] * p.x + m[1] * p.y + m[2]) / d, y: (m[3] * p.x + m[4] * p.y + m[5]) / d };
};

export const invert = (m: Mat3): Mat3 | null => {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-14) return null;
  return [
    A / det,
    -(b * i - c * h) / det,
    (b * f - c * e) / det,
    B / det,
    (a * i - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * h - b * g) / det,
    (a * e - b * d) / det,
  ];
};

export const translate = (x: number, y: number): Mat3 => [1, 0, x, 0, 1, y, 0, 0, 1];
export const scaling = (x: number, y: number): Mat3 => [x, 0, 0, 0, y, 0, 0, 0, 1];
export const rotation = (deg: number): Mat3 => {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
};

/** The projective map taking the unit square's corners onto `q` (Heckbert). */
export const squareToQuad = (q: Quad): Mat3 => {
  const [p0, p1, p2, p3] = q;
  const dx1 = p1.x - p2.x;
  const dx2 = p3.x - p2.x;
  const dx3 = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y;
  const dy2 = p3.y - p2.y;
  const dy3 = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(dx3) < 1e-12 && Math.abs(dy3) < 1e-12) {
    // A parallelogram: affine.
    return [p1.x - p0.x, p3.x - p0.x, p0.x, p1.y - p0.y, p3.y - p0.y, p0.y, 0, 0, 1];
  }
  const g = Math.abs(det) < 1e-14 ? 0 : (dx3 * dy2 - dx2 * dy3) / det;
  const h = Math.abs(det) < 1e-14 ? 0 : (dx1 * dy3 - dx3 * dy1) / det;
  return [
    p1.x - p0.x + g * p1.x,
    p3.x - p0.x + h * p3.x,
    p0.x,
    p1.y - p0.y + g * p1.y,
    p3.y - p0.y + h * p3.y,
    p0.y,
    g,
    h,
    1,
  ];
};

/** The projective map taking quad `from` onto quad `to`; null if `from` is degenerate. */
export const quadToQuad = (from: Quad, to: Quad): Mat3 | null => {
  const inv = invert(squareToQuad(from));
  return inv ? mul(squareToQuad(to), inv) : null;
};

/* ---------------------------------------------------------------------
 * Small vector helpers
 * ------------------------------------------------------------------ */

export const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
export const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
export const len = (a: Pt) => Math.hypot(a.x, a.y);
export const dot = (a: Pt, b: Pt) => a.x * b.x + a.y * b.y;
export const cross = (a: Pt, b: Pt) => a.x * b.y - a.y * b.x;

/** Twice the signed area: positive for a clockwise-on-screen (unmirrored) quad. */
export const signedArea = (q: Pt[]) => {
  let s = 0;
  for (let i = 0; i < q.length; i += 1) s += cross(q[i], q[(i + 1) % q.length]);
  return s;
};

/** Convex and non-degenerate, in either winding. */
export const isConvex = (q: Pt[]) => {
  let sign = 0;
  for (let i = 0; i < q.length; i += 1) {
    const c = cross(sub(q[(i + 1) % 4], q[i]), sub(q[(i + 2) % 4], q[(i + 1) % 4]));
    if (Math.abs(c) < 1e-9) return false;
    if (sign === 0) sign = Math.sign(c);
    else if (Math.sign(c) !== sign) return false;
  }
  return true;
};

/** The centre a quad rotates and flips about: where its diagonals cross. */
export const quadCenter = (q: Quad): Pt => {
  const r = sub(q[2], q[0]);
  const s = sub(q[3], q[1]);
  const d = cross(r, s);
  if (Math.abs(d) < 1e-12) return { x: (q[0].x + q[2].x) / 2, y: (q[0].y + q[2].y) / 2 };
  const t = cross(sub(q[1], q[0]), s) / d;
  return { x: q[0].x + t * r.x, y: q[0].y + t * r.y };
};

export const pointInPolygon = (p: Pt, poly: Pt[]) => {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
};

/* ---------------------------------------------------------------------
 * Warp: a bicubic Bézier patch in box fractions
 * ------------------------------------------------------------------ */

/** The untouched 4×4 control grid. */
export const FLAT_GRID: number[] = Array.from({ length: 16 }, (_, k) => [(k % 4) / 3, Math.floor(k / 4) / 3]).flat();

const bernstein = (t: number) => {
  const s = 1 - t;
  return [s * s * s, 3 * t * s * s, 3 * t * t * s, t * t * t];
};

/** Where box fraction (u, v) lands under a warp grid, in box fractions. */
export const warpPoint = (grid: number[], u: number, v: number): Pt => {
  const bu = bernstein(u);
  const bv = bernstein(v);
  let x = 0;
  let y = 0;
  for (let j = 0; j < 4; j += 1) {
    for (let i = 0; i < 4; i += 1) {
      const w = bu[i] * bv[j];
      x += w * grid[(j * 4 + i) * 2];
      y += w * grid[(j * 4 + i) * 2 + 1];
    }
  }
  return { x, y };
};

export const isFlatGrid = (grid: number[] | undefined) =>
  !grid || grid.length !== 32 || grid.every((v, i) => Math.abs(v - FLAT_GRID[i]) < 1e-6);

/** The warped outline, in box fractions, clockwise from the top-left. */
export const warpOutline = (grid: number[], steps = 12): Pt[] => {
  const out: Pt[] = [];
  for (let i = 0; i < steps; i += 1) out.push(warpPoint(grid, i / steps, 0));
  for (let i = 0; i < steps; i += 1) out.push(warpPoint(grid, 1, i / steps));
  for (let i = steps; i > 0; i -= 1) out.push(warpPoint(grid, i / steps, 1));
  for (let i = steps; i > 0; i -= 1) out.push(warpPoint(grid, 0, i / steps));
  return out;
};

/**
 * Preset warp fields: box fraction (u, v) → where it should land, for a bend
 * b in -1…1. The control grid is then solved so the patch passes exactly
 * through these at the 16 sample points.
 */
const WARP_FIELDS: Record<Exclude<WarpStyle, "custom">, (u: number, v: number, b: number) => Pt> = {
  arc: (u, v, b) => {
    const s = 2 * u - 1;
    return { x: u + b * 0.18 * s * (1 - 2 * v) * 0.5, y: v - b * 0.35 * (1 - s * s) };
  },
  arcLower: (u, v, b) => {
    const s = 2 * u - 1;
    return { x: u, y: v + b * 0.35 * (1 - s * s) * v };
  },
  arcUpper: (u, v, b) => {
    const s = 2 * u - 1;
    return { x: u, y: v - b * 0.35 * (1 - s * s) * (1 - v) };
  },
  arch: (u, v, b) => {
    const s = 2 * u - 1;
    return { x: u, y: v - b * 0.35 * (1 - s * s) };
  },
  bulge: (u, v, b) => {
    const s = 2 * u - 1;
    return { x: u, y: v + b * 0.3 * (1 - s * s) * (2 * v - 1) };
  },
  flag: (u, v, b) => ({ x: u, y: v + b * 0.15 * Math.sin(2 * Math.PI * u) }),
  wave: (u, v, b) => ({ x: u, y: v + b * 0.15 * Math.sin(2 * Math.PI * u) * (1 - v) + b * 0.15 * Math.sin(2 * Math.PI * u + Math.PI) * v }),
  fish: (u, v, b) => ({ x: u, y: v + b * 0.3 * (2 * v - 1) * Math.sin(Math.PI * u) * (1 - u) * 1.5 }),
  rise: (u, v, b) => ({ x: u, y: v - b * 0.25 * Math.sin(((2 * u - 1) * Math.PI) / 2) }),
  inflate: (u, v, b) => {
    const s = 2 * u - 1;
    const t = 2 * v - 1;
    return { x: u + b * 0.2 * s * (1 - t * t), y: v + b * 0.2 * t * (1 - s * s) };
  },
  squeeze: (u, v, b) => {
    const s = 2 * u - 1;
    const t = 2 * v - 1;
    return { x: u - b * 0.25 * s * (1 - t * t), y: v + b * 0.15 * t * (1 - s * s) };
  },
  twist: (u, v, b) => {
    const dx = u - 0.5;
    const dy = v - 0.5;
    const r = Math.min(1, Math.hypot(dx, dy) * Math.SQRT2);
    const a = b * (Math.PI / 2) * (1 - r);
    return { x: 0.5 + dx * Math.cos(a) - dy * Math.sin(a), y: 0.5 + dx * Math.sin(a) + dy * Math.cos(a) };
  },
};

export const WARP_STYLES: { value: WarpStyle; label: string }[] = [
  { value: "custom", label: "Custom" },
  { value: "arc", label: "Arc" },
  { value: "arcLower", label: "Arc lower" },
  { value: "arcUpper", label: "Arc upper" },
  { value: "arch", label: "Arch" },
  { value: "bulge", label: "Bulge" },
  { value: "flag", label: "Flag" },
  { value: "wave", label: "Wave" },
  { value: "fish", label: "Fish" },
  { value: "rise", label: "Rise" },
  { value: "inflate", label: "Inflate" },
  { value: "squeeze", label: "Squeeze" },
  { value: "twist", label: "Twist" },
];

/** Inverse of the 4×4 Bernstein matrix at t = 0, ⅓, ⅔, 1 (solved once). */
const BERNSTEIN_INV: number[][] = (() => {
  const m = [0, 1 / 3, 2 / 3, 1].map(bernstein);
  // Gauss–Jordan on [m | I].
  const a = m.map((row, i) => [...row, ...[0, 1, 2, 3].map((j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < 4; c += 1) {
    let p = c;
    for (let r = c + 1; r < 4; r += 1) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r;
    [a[c], a[p]] = [a[p], a[c]];
    const d = a[c][c];
    for (let k = 0; k < 8; k += 1) a[c][k] /= d;
    for (let r = 0; r < 4; r += 1) {
      if (r === c) continue;
      const f = a[r][c];
      for (let k = 0; k < 8; k += 1) a[r][k] -= f * a[c][k];
    }
  }
  return a.map((row) => row.slice(4));
})();

/** The control grid for a preset style at `bend` (-100…100). */
export const presetGrid = (style: WarpStyle, bend: number): number[] => {
  if (style === "custom") return FLAT_GRID.slice();
  const b = Math.max(-1, Math.min(1, bend / 100));
  const field = WARP_FIELDS[style];
  const t = [0, 1 / 3, 2 / 3, 1];
  // Samples S[j][i] at (t_i, t_j); control points P = B⁻¹ · S · B⁻ᵀ.
  const S = t.map((v) => t.map((u) => field(u, v, b)));
  const out: number[] = new Array(32).fill(0);
  for (let j = 0; j < 4; j += 1) {
    for (let i = 0; i < 4; i += 1) {
      let x = 0;
      let y = 0;
      for (let l = 0; l < 4; l += 1) {
        for (let k = 0; k < 4; k += 1) {
          const w = BERNSTEIN_INV[j][l] * BERNSTEIN_INV[i][k];
          x += w * S[l][k].x;
          y += w * S[l][k].y;
        }
      }
      out[(j * 4 + i) * 2] = round(x, 5);
      out[(j * 4 + i) * 2 + 1] = round(y, 5);
    }
  }
  return out;
};

const round = (v: number, d: number) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

/* ---------------------------------------------------------------------
 * Element geometry
 * ------------------------------------------------------------------ */

const UNIT_QUAD = [0, 0, 1, 0, 1, 1, 0, 1];

type Geometry = Pick<LabelElement, "type" | "x" | "y" | "width" | "height" | "rotation" | "flipX" | "flipY" | "distort" | "warp">;

export const hasDistort = (el: Pick<LabelElement, "distort">): boolean =>
  !!el.distort && el.distort.length === 8 && el.distort.some((v, i) => Math.abs(v - UNIT_QUAD[i]) > 1e-6);

export const hasWarp = (el: Pick<LabelElement, "warp">): el is { warp: Warp } => !!el.warp && !isFlatGrid(el.warp.grid);

/** True when the layer is anything but a plain, upright, unmirrored box. */
export const isTransformed = (el: Geometry) => !!el.rotation || !!el.flipX || !!el.flipY || hasDistort(el) || hasWarp(el);

/** Flips the frame applies; images mirror the picture inside the frame instead. */
export const frameFlips = (el: Pick<LabelElement, "type" | "flipX" | "flipY">) =>
  el.type === "image" ? { x: false, y: false } : { x: !!el.flipX, y: !!el.flipY };

/**
 * Box-local mm (origin at the box's top-left, before any transform) → label
 * mm. `flips` says whether to mirror first; warp is not included (it is not
 * projective) — see `layerPoint`.
 */
export const geometryMatrix = (el: Geometry, flips: { x: boolean; y: boolean }): Mat3 => {
  const w = el.width;
  const h = el.height;
  let m: Mat3 = flips.x || flips.y ? [flips.x ? -1 : 1, 0, flips.x ? w : 0, 0, flips.y ? -1 : 1, flips.y ? h : 0, 0, 0, 1] : IDENTITY;
  if (hasDistort(el) && w > 0 && h > 0) {
    const d = el.distort!;
    const q: Quad = [0, 1, 2, 3].map((i) => ({ x: d[i * 2] * w, y: d[i * 2 + 1] * h })) as Quad;
    m = mul(mul(squareToQuad(q), scaling(1 / w, 1 / h)), m);
  }
  if (el.rotation) m = mul(mul(mul(translate(w / 2, h / 2), rotation(el.rotation)), translate(-w / 2, -h / 2)), m);
  return mul(translate(el.x, el.y), m);
};

/** Box-local mm → label mm, exactly as the layer's frame is rendered. */
export const localToLabel = (el: Geometry): Mat3 => geometryMatrix(el, frameFlips(el));

/**
 * "Box space" (label mm as if the layer were untransformed, so its box spans
 * x…x+width) → label mm, as rendered. Masks and pixel layers are addressed in
 * box space.
 */
const forwardCache = new WeakMap<object, Mat3>();
export const boxToLabel = (el: Geometry): Mat3 => {
  const hit = forwardCache.get(el);
  if (hit) return hit;
  const m = mul(localToLabel(el), translate(-el.x, -el.y));
  forwardCache.set(el, m);
  return m;
};

const inverseCache = new WeakMap<object, Mat3 | null>();
/** Label mm → box space. Cached per element object (elements are immutable). */
export const labelToBox = (el: Geometry): Mat3 | null => {
  if (inverseCache.has(el)) return inverseCache.get(el) ?? null;
  const inv = invert(boxToLabel(el));
  inverseCache.set(el, inv);
  return inv;
};

/** Where the box's corners (TL, TR, BR, BL of the box, not of the mirrored content) land. */
export const boxCorners = (el: Geometry): Quad => {
  const m = geometryMatrix(el, { x: false, y: false });
  return [
    apply(m, { x: 0, y: 0 }),
    apply(m, { x: el.width, y: 0 }),
    apply(m, { x: el.width, y: el.height }),
    apply(m, { x: 0, y: el.height }),
  ];
};

/** Content corner i sits at box corner FLIP_X[i] when mirrored left–right. */
const FLIP_X = [1, 0, 3, 2];
const FLIP_Y = [3, 2, 1, 0];
const boxIndexOf = (i: number, fx: boolean, fy: boolean) => {
  let b = i;
  if (fx) b = FLIP_X[b];
  if (fy) b = FLIP_Y[b];
  return b;
};

/** Where the content's own top-left, top-right… land: box corners, permuted by the flips. */
export const contentCorners = (el: Geometry): Quad => {
  const box = boxCorners(el);
  return [0, 1, 2, 3].map((i) => box[boxIndexOf(i, !!el.flipX, !!el.flipY)]) as Quad;
};

/** A point in box fractions (u, v of the layout box) → label mm, including warp. */
export const layerPoint = (el: Geometry, u: number, v: number, m: Mat3 = localToLabel(el)): Pt => {
  const p = hasWarp(el) ? warpPoint(el.warp.grid, u, v) : { x: u, y: v };
  return apply(m, { x: p.x * el.width, y: p.y * el.height });
};

/** The layer's visible outline in label mm: its quad, or the warped curve. */
export const outlineOf = (el: Geometry): Pt[] => {
  if (!hasWarp(el)) return boxCorners(el);
  const m = localToLabel(el);
  // The outline is the same set of points whether or not the content is mirrored.
  return warpOutline(el.warp.grid).map((p) => apply(m, { x: p.x * el.width, y: p.y * el.height }));
};

/** Whether a label point falls on the layer's (transformed) box. */
export const containsPoint = (el: Geometry, p: Pt): boolean => {
  if (hasWarp(el)) return pointInPolygon(p, outlineOf(el));
  const inv = labelToBox(el);
  if (!inv) return false;
  const b = apply(inv, p);
  return b.x >= el.x && b.y >= el.y && b.x <= el.x + el.width && b.y <= el.y + el.height;
};

const normDeg = (d: number) => {
  let a = d % 360;
  if (a > 180) a -= 360;
  if (a <= -180) a += 360;
  return a;
};

/** The smallest box a layer may shrink to under a transform, mm. */
export const MIN_TRANSFORM_MM = 0.1;

/**
 * Turn "the content's corners should land here" back into layer fields.
 *
 * A rectangle (in any rotation, possibly mirrored) becomes a plain box,
 * rotation and flips. Anything else keeps a box whose size is the quad's
 * average width and height — so text keeps its line breaks while it is
 * skewed or put in perspective — plus the `distort` quad. `axis` says which
 * flip to toggle when the result is newly mirrored.
 */
export const fitElement = (el: Geometry, content: Quad, axis: "x" | "y" = "x"): Partial<LabelElement> => {
  let fx = !!el.flipX;
  let fy = !!el.flipY;
  const mirrored = signedArea(content) < 0;
  if (fx !== fy !== mirrored) {
    if (axis === "y") fy = !fy;
    else fx = !fx;
  }
  const box = [] as unknown as Quad;
  for (let i = 0; i < 4; i += 1) box[boxIndexOf(i, fx, fy)] = content[i];

  const top = sub(box[1], box[0]);
  const bottom = sub(box[2], box[3]);
  const left = sub(box[3], box[0]);
  const right = sub(box[2], box[1]);
  const scale = Math.max(len(top), len(left), 1e-6);
  const parallelogram = len(sub(top, bottom)) < scale * 1e-6 && len(sub(left, right)) < scale * 1e-6;
  const square = parallelogram && Math.abs(dot(top, left)) < len(top) * len(left) * 1e-6;

  const dir = square ? top : add(top, bottom);
  const angle = (Math.atan2(dir.y, dir.x) * 180) / Math.PI;
  // Stay close to the layer's own angle (350° stays 350°, not -10°), but
  // never drift past ±360°, which saved designs clamp to.
  const turned = el.rotation + normDeg(angle - el.rotation);
  const rotationDeg = round(Math.abs(turned) > 360 ? normDeg(turned) : turned, 3);
  const width = Math.max(MIN_TRANSFORM_MM, square ? len(top) : (len(top) + len(bottom)) / 2);
  const height = Math.max(MIN_TRANSFORM_MM, square ? len(left) : (len(left) + len(right)) / 2);
  const center = square
    ? { x: (box[0].x + box[2].x) / 2, y: (box[0].y + box[2].y) / 2 }
    : { x: (box[0].x + box[1].x + box[2].x + box[3].x) / 4, y: (box[0].y + box[1].y + box[2].y + box[3].y) / 4 };

  const patch: Partial<LabelElement> = {
    x: round(center.x - width / 2, 4),
    y: round(center.y - height / 2, 4),
    width: round(width, 4),
    height: round(height, 4),
    rotation: Math.abs(rotationDeg) < 1e-9 ? 0 : rotationDeg,
    flipX: fx || undefined,
    flipY: fy || undefined,
    distort: undefined,
  };
  if (!square) {
    const r = rotation(-rotationDeg);
    patch.distort = box.flatMap((p) => {
      const local = apply(r, sub(p, center));
      return [round((local.x + width / 2) / width, 5), round((local.y + height / 2) / height, 5)];
    });
  }
  return patch;
};

/* ---------------------------------------------------------------------
 * CSS
 * ------------------------------------------------------------------ */

const num = (v: number) => (Math.abs(v) < 1e-10 ? 0 : Number(v.toPrecision(10)));

/**
 * The CSS transform for a layer's frame, positioned at its box's top-left
 * and sized to its box, at `pxPerMm` CSS px per mm. Plain rotations and
 * flips stay readable (`rotate(…) scale(…)` about the centre); a distorted
 * box needs a `matrix3d` about the top-left.
 */
export const frameTransformCss = (el: Geometry, pxPerMm: number): { transform?: string; transformOrigin: string } => {
  const flips = frameFlips(el);
  if (!hasDistort(el)) {
    const parts = [
      el.rotation ? `rotate(${el.rotation}deg)` : "",
      flips.x || flips.y ? `scale(${flips.x ? -1 : 1}, ${flips.y ? -1 : 1})` : "",
    ].filter(Boolean);
    return { transform: parts.length ? parts.join(" ") : undefined, transformOrigin: "center center" };
  }
  // Box-local mm → box-local mm (without the box offset), then into px.
  const m = mul(translate(-el.x, -el.y), geometryMatrix(el, flips));
  const k = pxPerMm;
  const [a, b, c, d, e, f, g, h, i] = [m[0], m[1], m[2] * k, m[3], m[4], m[5] * k, m[6] / k, m[7] / k, m[8]];
  const values = [a, d, 0, g, b, e, 0, h, 0, 0, 1, 0, c, f, 0, i].map(num);
  return { transform: `matrix3d(${values.join(", ")})`, transformOrigin: "0 0" };
};
