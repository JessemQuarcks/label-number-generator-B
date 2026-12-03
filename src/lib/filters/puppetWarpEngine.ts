/**
 * Edit ▸ Puppet Warp: the mesh and what bends it.
 *
 *  - `buildPuppetMesh` lays a mesh of even triangles over everything on the
 *    layer that isn't transparent, a little past its edge (Expansion).
 *  - `PuppetSolver` moves the mesh as the pins say, keeping every part as
 *    close to its own shape as it can ("as rigid as possible": each vertex's
 *    neighbourhood may turn — and in Normal and Distort mode grow or shrink —
 *    but not shear). Pins are held by stiff springs, so the mesh between
 *    them bends like a jointed puppet.
 *  - `puppetWarp` draws the saved mesh: the filter itself.
 *
 * Pure: the workspace previews with it and the filter worker runs it.
 */
import type { PuppetMode, PuppetWarpSettings } from "../../types";
import type { Pixels } from "./noise";
import { drawMesh, triangleAt } from "./meshWarp";
import { puppetActive, unpackPuppetMesh } from "./puppetWarp";

/* -------------------------------------------------------------------------
 * The mesh
 * ---------------------------------------------------------------------- */

/** Pixels fainter than this (of 255) don't count as part of the layer. */
const ALPHA_MIN = 8;
/** The outline is traced on a grid no finer than this many cells a side. */
const MASK_MAX = 640;

/** Distance (in cells, roughly Euclidean) from each cell to the nearest `on` cell. */
const distanceTo = (on: Uint8Array, w: number, h: number): Float32Array => {
  const d = new Float32Array(w * h);
  const BIG = 1e9;
  const A = 1;
  const B = Math.SQRT2;
  for (let i = 0; i < d.length; i += 1) d[i] = on[i] ? 0 : BIG;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      let v = d[i];
      if (v === 0) continue;
      if (x > 0) v = Math.min(v, d[i - 1] + A);
      if (y > 0) {
        v = Math.min(v, d[i - w] + A);
        if (x > 0) v = Math.min(v, d[i - w - 1] + B);
        if (x < w - 1) v = Math.min(v, d[i - w + 1] + B);
      }
      d[i] = v;
    }
  }
  for (let y = h - 1; y >= 0; y -= 1) {
    for (let x = w - 1; x >= 0; x -= 1) {
      const i = y * w + x;
      let v = d[i];
      if (v === 0) continue;
      if (x < w - 1) v = Math.min(v, d[i + 1] + A);
      if (y < h - 1) {
        v = Math.min(v, d[i + w] + A);
        if (x < w - 1) v = Math.min(v, d[i + w + 1] + B);
        if (x > 0) v = Math.min(v, d[i + w - 1] + B);
      }
      d[i] = v;
    }
  }
  return d;
};

export interface BuiltMesh {
  /** Fractions of the layer: x0, y0, x1, y1… */
  rest: Float32Array;
  tris: Uint16Array;
}

/**
 * A mesh over what is drawn on `img`: triangles `steps` to the longer side,
 * reaching `expansion` px (of `img`) past the outline — or, negative, that
 * far inside it. Null where nothing is drawn.
 */
export const buildPuppetMesh = (img: Pixels, steps: number, expansion: number): BuiltMesh | null => {
  const { width: W, height: H, data } = img;
  if (W < 1 || H < 1) return null;
  // The outline, on a coarser grid for big pictures: a cell is on if anything in it is drawn.
  const f = Math.max(1, Math.ceil(Math.max(W, H) / MASK_MAX));
  const cw = Math.ceil(W / f);
  const ch = Math.ceil(H / f);
  const grow = Math.max(0, expansion) / f;
  const margin = Math.ceil(grow) + 3;
  const mw = cw + 2 * margin;
  const mh = ch + 2 * margin;
  const drawn = new Uint8Array(mw * mh);
  let any = false;
  for (let y = 0; y < H; y += 1) {
    const row = (Math.floor(y / f) + margin) * mw + margin;
    for (let x = 0; x < W; x += 1) {
      if (data[(y * W + x) * 4 + 3] >= ALPHA_MIN) {
        drawn[row + Math.floor(x / f)] = 1;
        any = true;
      }
    }
  }
  if (!any) return null;
  const shape = new Uint8Array(mw * mh);
  if (expansion >= 0) {
    // One cell more than asked: a triangle is kept for the cell centres in it, and a cell is wider than its centre.
    const dist = distanceTo(drawn, mw, mh);
    for (let i = 0; i < shape.length; i += 1) shape[i] = dist[i] <= grow + 1 ? 1 : 0;
  } else {
    const clear = new Uint8Array(mw * mh);
    for (let i = 0; i < clear.length; i += 1) clear[i] = drawn[i] ? 0 : 1;
    const dist = distanceTo(clear, mw, mh);
    let left = false;
    for (let i = 0; i < shape.length; i += 1) {
      shape[i] = dist[i] > -expansion / f ? 1 : 0;
      left = left || shape[i] === 1;
    }
    // Shrunk to nothing: keep the outline itself rather than no mesh at all.
    if (!left) shape.set(drawn);
  }

  // A lattice of even triangles over the grid (in cells): every other row sits half a step along.
  const side = Math.max(3 / f, Math.max(W, H) / f / Math.max(2, steps));
  const rise = (side * Math.sqrt(3)) / 2;
  const cols = Math.ceil(mw / side) + 2;
  const rows = Math.ceil(mh / rise) + 1;
  const vx = (r: number, c: number) => (c - (r % 2 ? 0 : 0.5)) * side;
  const vy = (r: number) => r * rise;

  const covers = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean => {
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
    const x1 = Math.min(mw - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
    const y1 = Math.min(mh - 1, Math.ceil(Math.max(ay, by, cy)));
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-12) return false;
    const sgn = area > 0 ? 1 : -1;
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        if (!shape[y * mw + x]) continue;
        const px = x + 0.5;
        const py = y + 0.5;
        const w0 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * sgn;
        const w1 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * sgn;
        const w2 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * sgn;
        if (w0 >= 0 && w1 >= 0 && w2 >= 0) return true;
      }
    }
    return false;
  };

  const kept: number[] = [];
  const used = new Uint8Array(rows * cols);
  const key = (r: number, c: number) => r * cols + c;
  const tryTri = (a: [number, number], b: [number, number], c: [number, number]) => {
    if (covers(vx(a[0], a[1]), vy(a[0]), vx(b[0], b[1]), vy(b[0]), vx(c[0], c[1]), vy(c[0]))) {
      const ka = key(a[0], a[1]);
      const kb = key(b[0], b[1]);
      const kc = key(c[0], c[1]);
      kept.push(ka, kb, kc);
      used[ka] = used[kb] = used[kc] = 1;
    }
  };
  for (let r = 0; r < rows - 1; r += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      if (r % 2 === 0) {
        // This row sits half a step back: the row below pokes up between its vertices.
        tryTri([r, c], [r, c + 1], [r + 1, c]);
        tryTri([r, c + 1], [r + 1, c + 1], [r + 1, c]);
      } else {
        tryTri([r, c], [r + 1, c + 1], [r + 1, c]);
        tryTri([r, c], [r, c + 1], [r + 1, c + 1]);
      }
    }
  }
  if (!kept.length) return null;

  // Number the vertices along the picture's shorter side: neighbours then get numbers close together,
  // which is what keeps the solver's equations in a narrow band.
  const index = new Int32Array(rows * cols).fill(-1);
  let n = 0;
  const number = (r: number, c: number) => {
    if (used[key(r, c)]) index[key(r, c)] = n++;
  };
  if (cols >= rows) for (let c = 0; c < cols; c += 1) for (let r = 0; r < rows; r += 1) number(r, c);
  else for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) number(r, c);
  if (n > 65535) return null;
  const rest = new Float32Array(n * 2);
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const i = index[key(r, c)];
      if (i < 0) continue;
      rest[i * 2] = ((vx(r, c) - margin) * f) / W;
      rest[i * 2 + 1] = ((vy(r) - margin) * f) / H;
    }
  }
  const tris = new Uint16Array(kept.length);
  for (let i = 0; i < kept.length; i += 1) tris[i] = index[kept[i]];
  return { rest, tris };
};

/* -------------------------------------------------------------------------
 * Pins on the mesh
 * ---------------------------------------------------------------------- */

/** A point of the mesh: a triangle's three vertices and the point's weights among them. */
export interface MeshPoint {
  v: [number, number, number];
  b: [number, number, number];
}

/**
 * The point of the mesh at (x, y) of `coords` (the mesh as it was, or as it
 * is now) — the topmost triangle there. With `snap`, a point off the mesh
 * goes to the nearest vertex instead of nowhere.
 */
export const meshPointAt = (coords: ArrayLike<number>, tris: ArrayLike<number>, x: number, y: number, snap = false): MeshPoint | null => {
  const hit = triangleAt(coords, tris, x, y);
  if (hit) return { v: [tris[hit.tri * 3], tris[hit.tri * 3 + 1], tris[hit.tri * 3 + 2]], b: hit.b };
  if (!snap) return null;
  let best = -1;
  let bestD = Infinity;
  let slot = 0;
  for (let i = 0; i < tris.length; i += 1) {
    const v = tris[i];
    const d = (coords[v * 2] - x) ** 2 + (coords[v * 2 + 1] - y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = i;
      slot = i % 3;
    }
  }
  if (best < 0) return null;
  const t = best - slot;
  const b: [number, number, number] = [0, 0, 0];
  b[slot] = 1;
  return { v: [tris[t], tris[t + 1], tris[t + 2]], b };
};

/** Where a mesh point is, in `coords`. */
export const meshPointPosition = (coords: ArrayLike<number>, p: MeshPoint): { x: number; y: number } => ({
  x: p.b[0] * coords[p.v[0] * 2] + p.b[1] * coords[p.v[1] * 2] + p.b[2] * coords[p.v[2] * 2],
  y: p.b[0] * coords[p.v[0] * 2 + 1] + p.b[1] * coords[p.v[1] * 2 + 1] + p.b[2] * coords[p.v[2] * 2 + 1],
});

/**
 * The triangles in drawing order for pins with depths: parts near a deeper
 * pin are drawn first, so where the mesh folds over itself the part by the
 * higher pin lies on top. With every pin at one depth: the order they came in.
 */
export const orderByDepth = (rest: ArrayLike<number>, tris: Uint16Array, pins: { x: number; y: number; depth: number }[]): Uint16Array => {
  if (pins.length < 2 || pins.every((p) => p.depth === pins[0].depth)) return tris;
  const n = rest.length / 2;
  const depth = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    let weight = 0;
    for (const p of pins) {
      const w = 1 / ((rest[i * 2] - p.x) ** 2 + (rest[i * 2 + 1] - p.y) ** 2 + 1e-9);
      sum += w * p.depth;
      weight += w;
    }
    depth[i] = sum / weight;
  }
  const count = tris.length / 3;
  const order = Array.from({ length: count }, (_, t) => t);
  const of = (t: number) => depth[tris[t * 3]] + depth[tris[t * 3 + 1]] + depth[tris[t * 3 + 2]];
  order.sort((a, b) => of(a) - of(b) || a - b);
  const out = new Uint16Array(tris.length);
  order.forEach((t, k) => out.set(tris.subarray(t * 3, t * 3 + 3), k * 3));
  return out;
};

/**
 * Carry a warp over to another mesh of the same layer (after Density or
 * Expansion changed): each new vertex goes where the old mesh would have
 * taken that point.
 */
export const transferWarp = (from: { rest: ArrayLike<number>; pos: ArrayLike<number>; tris: ArrayLike<number> }, rest: ArrayLike<number>): Float64Array => {
  const out = new Float64Array(rest.length);
  for (let i = 0; i < rest.length; i += 2) {
    const p = meshPointAt(from.rest, from.tris, rest[i], rest[i + 1], true);
    if (!p) {
      out[i] = rest[i];
      out[i + 1] = rest[i + 1];
      continue;
    }
    const was = meshPointPosition(from.rest, p);
    const now = meshPointPosition(from.pos, p);
    out[i] = rest[i] + now.x - was.x;
    out[i + 1] = rest[i + 1] + now.y - was.y;
  }
  return out;
};

/* -------------------------------------------------------------------------
 * The solver
 * ---------------------------------------------------------------------- */

export interface SolverPin extends MeshPoint {
  /** Where the pin must be. */
  tx: number;
  ty: number;
  /** Radians, clockwise on screen: the mesh at the pin is held turned this far. Null: it turns as it likes. */
  angle: number | null;
}

/** How much a neighbourhood may grow or shrink: 0 not at all, 1 freely. */
const STRETCH: Record<PuppetMode, number> = { rigid: 0, normal: 0.5, distort: 1 };
/** How hard a pin holds its point, next to the mesh's own stiffness (which is about 36 at a vertex). */
const PIN_WEIGHT = 4000;
/**
 * A pin holds more than a point: the mesh around it, out to this many
 * triangle sides, is drawn towards moving and turning with the pin as one
 * piece — firmly at the pin, hardly at all at the rim. Without it the
 * picture pinches to a point at every pin.
 */
const GRIP_RADIUS = 2.6;
const GRIP_WEIGHT = 90;
/** A whisper of pull towards the undeformed mesh: keeps the equations solvable for parts no pin holds. */
const REST_WEIGHT = 1e-7;

/**
 * Bends one mesh. Positions are in any square units (the workspace uses the
 * picture's pixels): `rest` as the mesh was, `pos` as it is now.
 */
export class PuppetSolver {
  readonly n: number;
  readonly rest: Float64Array;
  readonly tris: ArrayLike<number>;
  /** The mesh as it is now: x0, y0, x1, y1… */
  pos: Float64Array;
  private readonly bw: number;
  private readonly base: Float64Array;
  private factor: Float64Array;
  private readonly part: Int32Array;
  private pins: SolverPin[] = [];
  private pinKey = "\u0000";
  private held: Uint8Array;
  /** Per pin: the vertices it grips, how hard, and where the pin sits on the undeformed mesh. */
  private grips: { index: Int32Array; weight: Float64Array; x: number; y: number }[] = [];
  /** The typical length of a triangle's side. */
  private readonly side: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rhsX: Float64Array;
  private readonly rhsY: Float64Array;
  private readonly accA: Float64Array;
  private readonly accB: Float64Array;
  private readonly accN: Float64Array;

  constructor(rest: ArrayLike<number>, tris: ArrayLike<number>, pos?: ArrayLike<number>) {
    const n = rest.length / 2;
    this.n = n;
    this.rest = Float64Array.from(rest);
    this.tris = tris;
    this.pos = pos && pos.length === rest.length ? Float64Array.from(pos) : Float64Array.from(rest);
    let bw = 1;
    for (let t = 0; t < tris.length; t += 3) {
      const a = tris[t];
      const b = tris[t + 1];
      const c = tris[t + 2];
      bw = Math.max(bw, Math.abs(a - b), Math.abs(b - c), Math.abs(a - c));
    }
    this.bw = bw;
    // The mesh's own stiffness: every triangle edge is a spring, counted once for each of the triangle's corners.
    const base = new Float64Array(n * (bw + 1));
    const link = (i: number, j: number) => {
      base[i * (bw + 1)] += 3;
      base[j * (bw + 1)] += 3;
      const hi = Math.max(i, j);
      base[hi * (bw + 1) + Math.abs(i - j)] -= 3;
    };
    for (let t = 0; t < tris.length; t += 3) {
      link(tris[t], tris[t + 1]);
      link(tris[t + 1], tris[t + 2]);
      link(tris[t + 2], tris[t]);
    }
    for (let i = 0; i < n; i += 1) base[i * (bw + 1)] += REST_WEIGHT;
    this.base = base;
    this.factor = new Float64Array(base.length);
    // Which vertices hang together: a pin only moves its own piece.
    const parent = new Int32Array(n).map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) {
        parent[i] = parent[parent[i]];
        i = parent[i];
      }
      return i;
    };
    for (let t = 0; t < tris.length; t += 3) {
      const a = find(tris[t]);
      parent[find(tris[t + 1])] = a;
      parent[find(tris[t + 2])] = a;
    }
    this.part = new Int32Array(n).map((_, i) => find(i));
    this.held = new Uint8Array(n);
    let total = 0;
    for (let t = 0; t < tris.length; t += 3) total += Math.hypot(this.rest[tris[t] * 2] - this.rest[tris[t + 1] * 2], this.rest[tris[t] * 2 + 1] - this.rest[tris[t + 1] * 2 + 1]);
    this.side = tris.length ? total / (tris.length / 3) : 1;
    this.cos = new Float64Array(n).fill(1);
    this.sin = new Float64Array(n);
    this.rhsX = new Float64Array(n);
    this.rhsY = new Float64Array(n);
    this.accA = new Float64Array(n);
    this.accB = new Float64Array(n);
    this.accN = new Float64Array(n);
    this.setPins([]);
  }

  /** The pins holding the mesh. Moving a pin is cheap; adding, removing or re-fixing one sets the equations up again. */
  setPins(pins: SolverPin[]) {
    this.pins = pins;
    const key = pins.map((p) => `${p.v.join(",")}:${p.b.map((b) => b.toFixed(6)).join(",")}`).join("|");
    if (key === this.pinKey) return;
    this.pinKey = key;
    const { n, bw } = this;
    const w = bw + 1;
    const a = this.factor;
    a.set(this.base);
    this.held.fill(0);
    const heldParts = new Set<number>();
    const reach = GRIP_RADIUS * this.side;
    this.grips = pins.map((p) => {
      heldParts.add(this.part[p.v[0]]);
      for (let i = 0; i < 3; i += 1) {
        for (let j = 0; j < 3; j += 1) {
          const vi = p.v[i];
          const vj = p.v[j];
          if (vj > vi) continue;
          a[vi * w + (vi - vj)] += PIN_WEIGHT * p.b[i] * p.b[j];
        }
      }
      // What the pin grips: its own piece of the mesh, within reach, less and less towards the rim.
      const at = meshPointPosition(this.rest, p);
      const index: number[] = [];
      const weight: number[] = [];
      for (let v = 0; v < n; v += 1) {
        if (this.part[v] !== this.part[p.v[0]]) continue;
        const d = Math.hypot(this.rest[v * 2] - at.x, this.rest[v * 2 + 1] - at.y) / reach;
        if (d >= 1) continue;
        const g = GRIP_WEIGHT * (1 - d * d) ** 2;
        index.push(v);
        weight.push(g);
        a[v * w] += g;
      }
      return { index: Int32Array.from(index), weight: Float64Array.from(weight), x: at.x, y: at.y };
    });
    for (let i = 0; i < n; i += 1) this.held[i] = heldParts.has(this.part[i]) ? 1 : 0;
    // Banded Cholesky, in place: a[i][i − j] for j ≤ i.
    for (let i = 0; i < n; i += 1) {
      const j0 = Math.max(0, i - bw);
      for (let j = j0; j <= i; j += 1) {
        let sum = a[i * w + (i - j)];
        const k0 = Math.max(j0, j - bw);
        for (let k = k0; k < j; k += 1) sum -= a[i * w + (i - k)] * a[j * w + (j - k)];
        a[i * w + (i - j)] = i === j ? Math.sqrt(Math.max(sum, 1e-12)) : sum / a[j * w];
      }
    }
  }

  private solveInto(b: Float64Array, out: Float64Array, offset: number) {
    const { n, bw } = this;
    const w = bw + 1;
    const a = this.factor;
    for (let i = 0; i < n; i += 1) {
      let sum = b[i];
      for (let k = Math.max(0, i - bw); k < i; k += 1) sum -= a[i * w + (i - k)] * b[k];
      b[i] = sum / a[i * w];
    }
    for (let i = n - 1; i >= 0; i -= 1) {
      let sum = b[i];
      const k1 = Math.min(n - 1, i + bw);
      for (let k = i + 1; k <= k1; k += 1) sum -= a[k * w + (k - i)] * b[k];
      b[i] = sum / a[i * w];
      out[i * 2 + offset] = b[i];
    }
  }

  /**
   * Bend the mesh a little further towards where the pins want it: `count`
   * rounds of "turn every neighbourhood to fit, then move every vertex to
   * fit the turned neighbourhoods". Returns how far the last round moved
   * the mesh at most — near zero once it has settled.
   */
  step(mode: PuppetMode, count = 1): number {
    const { n, rest, tris, pos, cos, sin, rhsX, rhsY, accA, accB, accN } = this;
    const stretch = STRETCH[mode];
    let moved = 0;
    for (let round = 0; round < count; round += 1) {
      // How each vertex's neighbourhood has turned (and grown).
      accA.fill(0);
      accB.fill(0);
      accN.fill(0);
      for (let t = 0; t < tris.length; t += 3) {
        let A = 0;
        let B = 0;
        let N = 0;
        for (let e = 0; e < 3; e += 1) {
          const j = tris[t + e];
          const k = tris[t + ((e + 1) % 3)];
          const ex = rest[j * 2] - rest[k * 2];
          const ey = rest[j * 2 + 1] - rest[k * 2 + 1];
          const dx = pos[j * 2] - pos[k * 2];
          const dy = pos[j * 2 + 1] - pos[k * 2 + 1];
          A += ex * dx + ey * dy;
          B += ex * dy - ey * dx;
          N += ex * ex + ey * ey;
        }
        for (let e = 0; e < 3; e += 1) {
          const v = tris[t + e];
          accA[v] += A;
          accB[v] += B;
          accN[v] += N;
        }
      }
      for (let i = 0; i < n; i += 1) {
        const len = Math.hypot(accA[i], accB[i]);
        if (len < 1e-12 || accN[i] < 1e-12) {
          cos[i] = 1;
          sin[i] = 0;
          continue;
        }
        const scale = Math.min(8, Math.max(0.05, 1 + stretch * (len / accN[i] - 1)));
        cos[i] = (accA[i] / len) * scale;
        sin[i] = (accB[i] / len) * scale;
      }
      // Where every vertex should be for its edges to match the turned neighbourhoods, and the pins.
      for (let i = 0; i < n; i += 1) {
        rhsX[i] = REST_WEIGHT * rest[i * 2];
        rhsY[i] = REST_WEIGHT * rest[i * 2 + 1];
      }
      for (let t = 0; t < tris.length; t += 3) {
        const a = tris[t];
        const b = tris[t + 1];
        const c = tris[t + 2];
        const mc = cos[a] + cos[b] + cos[c];
        const ms = sin[a] + sin[b] + sin[c];
        for (let e = 0; e < 3; e += 1) {
          const j = tris[t + e];
          const k = tris[t + ((e + 1) % 3)];
          const ex = rest[j * 2] - rest[k * 2];
          const ey = rest[j * 2 + 1] - rest[k * 2 + 1];
          const tx = mc * ex - ms * ey;
          const ty = ms * ex + mc * ey;
          rhsX[j] += tx;
          rhsY[j] += ty;
          rhsX[k] -= tx;
          rhsY[k] -= ty;
        }
      }
      this.pins.forEach((p, k) => {
        for (let i = 0; i < 3; i += 1) {
          const v = p.v[i];
          rhsX[v] += PIN_WEIGHT * p.b[i] * p.tx;
          rhsY[v] += PIN_WEIGHT * p.b[i] * p.ty;
        }
        // What the pin grips goes with it as one piece: turned as the pin is held (Fixed), or as that piece has turned (Auto).
        const grip = this.grips[k];
        let c = 1;
        let s = 0;
        if (p.angle !== null) {
          c = Math.cos(p.angle);
          s = Math.sin(p.angle);
        } else {
          // Measured about the piece's own middle, before and after: how it has turned, wherever it has got to.
          let sum = 0;
          let mx = 0;
          let my = 0;
          let nx = 0;
          let ny = 0;
          for (let i = 0; i < grip.index.length; i += 1) {
            const v = grip.index[i];
            const g = grip.weight[i];
            sum += g;
            mx += g * rest[v * 2];
            my += g * rest[v * 2 + 1];
            nx += g * pos[v * 2];
            ny += g * pos[v * 2 + 1];
          }
          if (sum > 0) {
            mx /= sum;
            my /= sum;
            nx /= sum;
            ny /= sum;
          }
          let A = 0;
          let B = 0;
          for (let i = 0; i < grip.index.length; i += 1) {
            const v = grip.index[i];
            const rx = rest[v * 2] - mx;
            const ry = rest[v * 2 + 1] - my;
            const dx = pos[v * 2] - nx;
            const dy = pos[v * 2 + 1] - ny;
            A += grip.weight[i] * (rx * dx + ry * dy);
            B += grip.weight[i] * (rx * dy - ry * dx);
          }
          const len = Math.hypot(A, B);
          if (len > 1e-12) {
            c = A / len;
            s = B / len;
          }
        }
        for (let i = 0; i < grip.index.length; i += 1) {
          const v = grip.index[i];
          const rx = rest[v * 2] - grip.x;
          const ry = rest[v * 2 + 1] - grip.y;
          rhsX[v] += grip.weight[i] * (p.tx + c * rx - s * ry);
          rhsY[v] += grip.weight[i] * (p.ty + s * rx + c * ry);
        }
      });
      const before = round === count - 1 ? Float64Array.from(pos) : null;
      this.solveInto(rhsX, pos, 0);
      this.solveInto(rhsY, pos, 1);
      // Pieces no pin holds stay as they were.
      for (let i = 0; i < n; i += 1) {
        if (this.held[i]) continue;
        pos[i * 2] = rest[i * 2];
        pos[i * 2 + 1] = rest[i * 2 + 1];
      }
      if (before) for (let i = 0; i < pos.length; i += 1) moved = Math.max(moved, Math.abs(pos[i] - before[i]));
    }
    return moved;
  }

  /** Start again from the mesh as it was: the next rounds bend it afresh, owing nothing to how it got where it is. */
  reset() {
    this.pos.set(this.rest);
  }

  /** Bend until the mesh has settled (moves less than `tolerance` a round), or `rounds` are up. */
  settle(mode: PuppetMode, tolerance = 0.004, rounds = 1600): number {
    let moved = Infinity;
    for (let done = 0; done < rounds && moved > tolerance; done += 4) moved = this.step(mode, 4);
    return moved;
  }

  /** How far the mesh has turned at a point, in radians clockwise on screen. */
  angleAt(p: MeshPoint): number {
    const { rest, pos } = this;
    let A = 0;
    let B = 0;
    for (let e = 0; e < 3; e += 1) {
      const j = p.v[e];
      const k = p.v[(e + 1) % 3];
      const ex = rest[j * 2] - rest[k * 2];
      const ey = rest[j * 2 + 1] - rest[k * 2 + 1];
      const dx = pos[j * 2] - pos[k * 2];
      const dy = pos[j * 2 + 1] - pos[k * 2 + 1];
      A += ex * dx + ey * dy;
      B += ex * dy - ey * dx;
    }
    return Math.atan2(B, A);
  }
}

/* -------------------------------------------------------------------------
 * The filter
 * ---------------------------------------------------------------------- */

/**
 * The picture with the saved warp applied. `pad` is a transparent margin
 * already added around the layer: the mesh lies on the layer itself, and
 * what the pins pulled past its edge lands in the margin.
 */
export const puppetWarp = (img: Pixels, s: PuppetWarpSettings, pad = 0): Pixels => {
  const g = puppetActive(s) ? unpackPuppetMesh(s.mesh) : null;
  if (!g) return img;
  const W = img.width - 2 * pad;
  const H = img.height - 2 * pad;
  if (W < 1 || H < 1) return img;
  const n = g.rest.length / 2;
  const rest = new Float32Array(n * 2);
  const pos = new Float32Array(n * 2);
  for (let i = 0; i < n; i += 1) {
    rest[i * 2] = pad + g.rest[i * 2] * W;
    rest[i * 2 + 1] = pad + g.rest[i * 2 + 1] * H;
    pos[i * 2] = pad + g.pos[i * 2] * W;
    pos[i * 2 + 1] = pad + g.pos[i * 2 + 1] * H;
  }
  const out: Pixels = { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data.length) };
  return drawMesh(img, { rest, pos, tris: g.tris }, out);
};
