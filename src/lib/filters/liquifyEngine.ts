/**
 * Filter ▸ Liquify: the warping itself. Pure — the filter worker runs it
 * for the result, the Liquify workspace for its live preview.
 *
 * The warp is a backward map: each mesh node holds where the picture shown
 * at that node comes from. A brush dab composes a small local move onto
 * that map, so strokes build on each other exactly as they do on screen,
 * and reconstructing is simply shrinking the offsets back towards zero.
 *
 * Distances are measured in a space where the layer is `aspect` wide and 1
 * tall, so a brush is round whatever shape the layer has.
 */
import type { LiquifyFace, LiquifyFaceAdjust, LiquifySettings } from "../../types";
import type { Pixels } from "./noise";
import type { LiquifyField } from "./liquify";
import { emptyField, faceAdjusted, meshSize, unpackMesh } from "./liquify";
import { reportProgress } from "../jobs/progress";

/* ---------- reading the mesh ---------- */

const tmp2 = new Float32Array(2);

/** The offset at (u, v), between the nodes. Written to `out` (x, y). */
export const sampleField = (f: LiquifyField, u: number, v: number, out: Float32Array = tmp2): Float32Array => {
  const gx = Math.min(Math.max(u, 0), 1) * (f.cols - 1);
  const gy = Math.min(Math.max(v, 0), 1) * (f.rows - 1);
  const i = Math.min(f.cols - 2, Math.floor(gx));
  const j = Math.min(f.rows - 2, Math.floor(gy));
  const fx = gx - i;
  const fy = gy - j;
  const a = j * f.cols + i;
  const b = a + f.cols;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  out[0] = f.dx[a] * w00 + f.dx[a + 1] * w10 + f.dx[b] * w01 + f.dx[b + 1] * w11;
  out[1] = f.dy[a] * w00 + f.dy[a + 1] * w10 + f.dy[b] * w01 + f.dy[b + 1] * w11;
  return out;
};

export const fieldIsFlat = (f: LiquifyField | null | undefined) => {
  if (!f) return true;
  for (let i = 0; i < f.dx.length; i += 1) if (f.dx[i] !== 0 || f.dy[i] !== 0) return false;
  return true;
};

/* ---------- the brush ---------- */

export type BrushAction = "forwardWarp" | "pushLeft" | "pushRight" | "twirlCW" | "twirlCCW" | "pucker" | "bloat" | "reconstruct" | "smooth" | "freeze" | "thaw";

export interface Dab {
  action: BrushAction;
  /** Centre, as fractions of the layer. */
  x: number;
  y: number;
  /** Radius, as a fraction of the layer's height. */
  radius: number;
  /** 0–1 */
  density: number;
  /** 0–1: Pressure for a drag, Pressure × Rate for a tool held still. */
  strength: number;
  /** How far the pointer moved since the last dab (fractions of the layer): what Forward Warp and Push Left push by. */
  moveX?: number;
  moveY?: number;
  pinEdges?: boolean;
}

/** Nodes a dab changed: i0, j0, i1, j1 (inclusive). */
export type NodeRect = [number, number, number, number];

/**
 * The brush's profile: full strength out to a core that Density sets, then
 * a smooth fall to nothing at the edge.
 */
export const brushFalloff = (t: number, density: number): number => {
  if (t >= 1) return 0;
  const core = Math.min(Math.max(density, 0), 1) * 0.75;
  if (t <= core) return 1;
  return 0.5 * (1 + Math.cos((Math.PI * (t - core)) / (1 - core)));
};

/** How much one dab of each held-still tool does at full strength. */
const TWIRL_STEP = 0.14; // radians
const PUCKER_STEP = 0.1;
const TIMED_STEP = 0.2; // reconstruct, smooth

/**
 * Put one dab of a tool on the mesh (and, for Freeze and Thaw, on the mask).
 * `freeze` (0–1 per node) holds the other tools off. Returns the nodes that
 * changed, or null when none did.
 */
export const applyDab = (f: LiquifyField, freeze: Float32Array | null, dab: Dab, aspect: number): NodeRect | null => {
  const { cols, rows } = f;
  const cell = 1 / (rows - 1);
  // Never smaller than the mesh can show.
  const radius = Math.max(dab.radius, 1.5 * cell);
  const ru = radius / aspect;
  const i0 = Math.max(0, Math.floor((dab.x - ru) * (cols - 1)));
  const i1 = Math.min(cols - 1, Math.ceil((dab.x + ru) * (cols - 1)));
  const j0 = Math.max(0, Math.floor((dab.y - radius) * (rows - 1)));
  const j1 = Math.min(rows - 1, Math.ceil((dab.y + radius) * (rows - 1)));
  if (i1 < i0 || j1 < j0) return null;
  const w = i1 - i0 + 1;
  const h = j1 - j0 + 1;
  const masking = dab.action === "freeze" || dab.action === "thaw";
  if (masking) {
    if (!freeze) return null;
    for (let j = j0; j <= j1; j += 1) {
      for (let i = i0; i <= i1; i += 1) {
        const X = (i / (cols - 1) - dab.x) * aspect;
        const Y = j / (rows - 1) - dab.y;
        const k = brushFalloff(Math.hypot(X, Y) / radius, dab.density) * dab.strength;
        if (k <= 0) continue;
        const idx = j * cols + i;
        freeze[idx] = dab.action === "freeze" ? freeze[idx] + (1 - freeze[idx]) * k : freeze[idx] * (1 - k);
      }
    }
    return [i0, j0, i1, j1];
  }

  const nx = new Float32Array(w * h);
  const ny = new Float32Array(w * h);
  const s = new Float32Array(2);
  const mx = dab.moveX ?? 0;
  const my = dab.moveY ?? 0;
  // Push Left: across the way the pointer travels — to its left, on screen.
  const px = (my * 1) / aspect;
  const py = -mx * aspect;
  let changed = false;
  for (let j = j0; j <= j1; j += 1) {
    const v = j / (rows - 1);
    for (let i = i0; i <= i1; i += 1) {
      const idx = j * cols + i;
      const o = (j - j0) * w + (i - i0);
      nx[o] = f.dx[idx];
      ny[o] = f.dy[idx];
      const u = i / (cols - 1);
      const X = (u - dab.x) * aspect;
      const Y = v - dab.y;
      let k = brushFalloff(Math.hypot(X, Y) / radius, dab.density) * dab.strength;
      if (freeze) k *= 1 - freeze[idx];
      if (k <= 0) continue;
      const edge = i === 0 || j === 0 || i === cols - 1 || j === rows - 1;
      if (dab.action === "reconstruct") {
        const keep = 1 - Math.min(1, k * TIMED_STEP * 2);
        nx[o] *= keep;
        ny[o] *= keep;
        changed = true;
        continue;
      }
      if (edge && dab.pinEdges) continue;
      if (dab.action === "smooth") {
        let sx = 0;
        let sy = 0;
        let n = 0;
        for (let b = Math.max(0, j - 2); b <= Math.min(rows - 1, j + 2); b += 1) {
          for (let a = Math.max(0, i - 2); a <= Math.min(cols - 1, i + 2); a += 1) {
            sx += f.dx[b * cols + a];
            sy += f.dy[b * cols + a];
            n += 1;
          }
        }
        const t = Math.min(1, k * TIMED_STEP * 2.5);
        nx[o] += (sx / n - nx[o]) * t;
        ny[o] += (sy / n - ny[o]) * t;
        changed = true;
        continue;
      }
      // Where this node now fetches from, before the mesh as it was is applied there.
      let su = u;
      let sv = v;
      switch (dab.action) {
        case "forwardWarp":
          su = u - mx * k;
          sv = v - my * k;
          break;
        case "pushLeft":
          su = u - px * k;
          sv = v - py * k;
          break;
        case "pushRight":
          su = u + px * k;
          sv = v + py * k;
          break;
        case "twirlCW":
        case "twirlCCW": {
          const a = (dab.action === "twirlCW" ? 1 : -1) * TWIRL_STEP * k;
          const c = Math.cos(a);
          const sn = Math.sin(a);
          su = dab.x + (X * c + Y * sn) / aspect;
          sv = dab.y + (-X * sn + Y * c);
          break;
        }
        case "pucker":
        case "bloat": {
          const g = 1 + (dab.action === "pucker" ? 1 : -1) * PUCKER_STEP * k;
          su = dab.x + (X * g) / aspect;
          sv = dab.y + Y * g;
          break;
        }
      }
      if (su === u && sv === v) continue;
      sampleField(f, su, sv, s);
      nx[o] = s[0] + (su - u);
      ny[o] = s[1] + (sv - v);
      changed = true;
    }
  }
  if (!changed) return null;
  for (let j = j0; j <= j1; j += 1) {
    const from = (j - j0) * w;
    f.dx.set(nx.subarray(from, from + w), j * cols + i0);
    f.dy.set(ny.subarray(from, from + w), j * cols + i0);
  }
  return [i0, j0, i1, j1];
};

/** A stroke from one point to the next: dabs a fifth of the radius apart. Returns the nodes changed. */
export const applyStroke = (
  f: LiquifyField,
  freeze: Float32Array | null,
  dab: Omit<Dab, "x" | "y" | "moveX" | "moveY">,
  from: { x: number; y: number },
  to: { x: number; y: number },
  aspect: number
): NodeRect | null => {
  const dist = Math.hypot((to.x - from.x) * aspect, to.y - from.y);
  const spacing = Math.max(dab.radius * 0.2, 0.5 / (f.rows - 1));
  const steps = Math.max(1, Math.ceil(dist / spacing));
  let rect: NodeRect | null = null;
  for (let k = 1; k <= steps; k += 1) {
    const x = from.x + ((to.x - from.x) * k) / steps;
    const y = from.y + ((to.y - from.y) * k) / steps;
    // Tools that don't push (Twirl, Pucker…) work by time held, so along a drag each dab does a share.
    const r = applyDab(f, freeze, { ...dab, x, y, moveX: (to.x - from.x) / steps, moveY: (to.y - from.y) / steps }, aspect);
    rect = unionRect(rect, r);
  }
  return rect;
};

export const unionRect = (a: NodeRect | null, b: NodeRect | null): NodeRect | null =>
  !a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** Brush Reconstruct Options ▸ Reconstruct…: take `amount` (0–1) of the distortion away everywhere that isn't frozen. */
export const reconstructField = (f: LiquifyField, freeze: Float32Array | null, amount: number) => {
  const a = Math.min(Math.max(amount, 0), 1);
  for (let i = 0; i < f.dx.length; i += 1) {
    const keep = 1 - a * (freeze ? 1 - freeze[i] : 1);
    f.dx[i] *= keep;
    f.dy[i] *= keep;
  }
};

/* ---------- the freeze mask ---------- */

export type MaskOp = "replace" | "add" | "subtract" | "intersect" | "invert";

/** A picture-sized mask (0–255, `width` × `height`, every `stride`-th value starting at `offset`) on the mesh's nodes, 0–1. */
export const maskOnGrid = (mask: ArrayLike<number>, width: number, height: number, cols: number, rows: number, stride = 1, offset = 0): Float32Array => {
  const out = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j += 1) {
    const y = Math.min(height - 1, Math.round((j / (rows - 1)) * (height - 1)));
    for (let i = 0; i < cols; i += 1) {
      const x = Math.min(width - 1, Math.round((i / (cols - 1)) * (width - 1)));
      out[j * cols + i] = mask[(y * width + x) * stride + offset] / 255;
    }
  }
  return out;
};

/** Mask Options: combine the freeze mask with a source (a selection, the transparency, the layer mask). */
export const combineFreeze = (cur: Float32Array, src: Float32Array, op: MaskOp): Float32Array => {
  const out = new Float32Array(cur.length);
  for (let i = 0; i < cur.length; i += 1) {
    const a = cur[i];
    const b = src[i] ?? 0;
    out[i] =
      op === "replace" ? b : op === "add" ? Math.max(a, b) : op === "subtract" ? a * (1 - b) : op === "intersect" ? Math.min(a, b) : a * (1 - b) + (1 - a) * b;
  }
  return out;
};

/* -------------------------------------------------------------------------
 * Face-Aware Liquify
 *
 * Each slider is a small, smooth, local move laid on the face: a part
 * shifted, scaled or turned inside a soft oval. The moves are worked out in
 * the face's own frame (across the eyes, and down the nose), so they follow
 * a tilted head.
 * ---------------------------------------------------------------------- */

export interface FaceFrame {
  /** In the space where the layer is `aspect` wide and 1 tall. */
  cx: number;
  cy: number;
  /** Unit vectors across the face (towards the picture's right) and down it. */
  rx: number;
  ry: number;
  dx: number;
  dy: number;
  /** Half the face's width and height. */
  hw: number;
  hh: number;
  /** Distance between the eyes. */
  eyes: number;
  leftEye: [number, number];
  rightEye: [number, number];
  nose: [number, number];
  mouth: [number, number];
}

export const faceFrame = (face: LiquifyFace, aspect: number): FaceFrame => {
  const a = (face.angle * Math.PI) / 180;
  const pt = (p: { x: number; y: number }): [number, number] => [p.x * aspect, p.y];
  const le = pt(face.leftEye);
  const re = pt(face.rightEye);
  return {
    cx: face.center.x * aspect,
    cy: face.center.y,
    rx: Math.cos(a),
    ry: Math.sin(a),
    dx: -Math.sin(a),
    dy: Math.cos(a),
    hw: Math.max(1e-4, (face.width * aspect) / 2),
    hh: Math.max(1e-4, face.height / 2),
    eyes: Math.max(1e-4, Math.hypot(re[0] - le[0], re[1] - le[1])),
    leftEye: le,
    rightEye: re,
    nose: pt(face.nose),
    mouth: pt(face.mouth),
  };
};

/** One local move: `kind` inside a soft oval at (x, y) with radii (a across, b down the face). */
interface FaceMove {
  x: number;
  y: number;
  a: number;
  b: number;
  kind: "shift" | "scale" | "turn";
  /** shift: how far across / down. scale: the factors across / down. turn: p = radians clockwise. */
  p: number;
  q: number;
}

const faceMoves = (fr: FaceFrame, adj: LiquifyFaceAdjust): FaceMove[] => {
  const out: FaceMove[] = [];
  const v = (key: keyof LiquifyFaceAdjust) => Math.min(Math.max(adj[key], -100), 100) / 100;
  const at = (p: [number, number], across: number, down: number): [number, number] => [p[0] + fr.rx * across + fr.dx * down, p[1] + fr.ry * across + fr.dy * down];
  const add = (c: [number, number], a: number, b: number, kind: FaceMove["kind"], p: number, q = 0) => out.push({ x: c[0], y: c[1], a, b, kind, p, q });
  const D = fr.eyes;

  // Eyes — each its own.
  for (const side of ["L", "R"] as const) {
    const eye = side === "L" ? fr.leftEye : fr.rightEye;
    const out1 = side === "L" ? -1 : 1;
    const size = v(`eyeSize${side}`);
    const height = v(`eyeHeight${side}`);
    const width = v(`eyeWidth${side}`);
    const tilt = v(`eyeTilt${side}`);
    if (size || height || width) add(eye, 0.5 * D, 0.4 * D, "scale", (1 + 0.35 * size) * (1 + 0.3 * width), (1 + 0.35 * size) * (1 + 0.4 * height));
    // Tilt lifts the outer corners.
    if (tilt) add(eye, 0.48 * D, 0.38 * D, "turn", -out1 * tilt * 0.3);
    const dist = v("eyeDistance");
    if (dist) add(eye, 0.55 * D, 0.45 * D, "shift", out1 * dist * 0.12 * D, 0);
  }

  // Nose.
  const noseH = v("noseHeight");
  const noseW = v("noseWidth");
  if (noseH) add(fr.nose, 0.36 * D, 0.34 * D, "shift", 0, -noseH * 0.12 * D);
  if (noseW) add(at(fr.nose, 0, -0.1 * D), 0.42 * D, 0.45 * D, "scale", 1 + 0.35 * noseW, 1);

  // Mouth.
  const smile = v("smile");
  const upper = v("upperLip");
  const lower = v("lowerLip");
  const mouthW = v("mouthWidth");
  const mouthH = v("mouthHeight");
  if (smile) {
    for (const side of [-1, 1]) add(at(fr.mouth, side * 0.45 * D, 0), 0.3 * D, 0.3 * D, "shift", side * smile * 0.03 * D, -smile * 0.11 * D);
  }
  if (upper) add(at(fr.mouth, 0, -0.1 * D), 0.45 * D, 0.15 * D, "shift", 0, -upper * 0.05 * D);
  if (lower) add(at(fr.mouth, 0, 0.12 * D), 0.45 * D, 0.16 * D, "shift", 0, lower * 0.05 * D);
  if (mouthW || mouthH) add(fr.mouth, 0.78 * D, 0.36 * D, "scale", 1 + 0.3 * mouthW, 1 + 0.4 * mouthH);

  // Face shape.
  const centre: [number, number] = [fr.cx, fr.cy];
  const forehead = v("forehead");
  const chin = v("chinHeight");
  const jaw = v("jawline");
  const faceW = v("faceWidth");
  if (forehead) add(at(centre, 0, -0.78 * fr.hh), 0.95 * fr.hw, 0.5 * fr.hh, "shift", 0, -forehead * 0.14 * fr.hh);
  if (chin) add(at(centre, 0, 0.88 * fr.hh), 0.65 * fr.hw, 0.42 * fr.hh, "shift", 0, -chin * 0.14 * fr.hh);
  for (const side of [-1, 1]) {
    if (jaw) add(at(centre, side * 0.72 * fr.hw, 0.52 * fr.hh), 0.5 * fr.hw, 0.48 * fr.hh, "shift", side * jaw * 0.14 * fr.hw, 0);
    if (faceW) add(at(centre, side * 0.92 * fr.hw, 0), 0.55 * fr.hw, 0.85 * fr.hh, "shift", side * faceW * 0.14 * fr.hw, 0);
  }
  return out;
};

/** The faces' adjustments as a mesh of their own; null when no slider is off zero. */
export const faceField = (faces: LiquifyFace[], cols: number, rows: number, aspect: number): LiquifyField | null => {
  const active = faces.filter(faceAdjusted);
  if (!active.length) return null;
  const f = emptyField(cols, rows);
  for (const face of active) {
    const fr = faceFrame(face, aspect);
    for (const m of faceMoves(fr, face.adjust)) {
      const reach = Math.max(m.a, m.b);
      const i0 = Math.max(0, Math.floor(((m.x - reach) / aspect) * (cols - 1)));
      const i1 = Math.min(cols - 1, Math.ceil(((m.x + reach) / aspect) * (cols - 1)));
      const j0 = Math.max(0, Math.floor((m.y - reach) * (rows - 1)));
      const j1 = Math.min(rows - 1, Math.ceil((m.y + reach) * (rows - 1)));
      for (let j = j0; j <= j1; j += 1) {
        for (let i = i0; i <= i1; i += 1) {
          const X = (i / (cols - 1)) * aspect - m.x;
          const Y = j / (rows - 1) - m.y;
          // In the face's frame.
          const across = X * fr.rx + Y * fr.ry;
          const down = X * fr.dx + Y * fr.dy;
          const t2 = (across / m.a) ** 2 + (down / m.b) ** 2;
          if (t2 >= 1) continue;
          const g = (1 - t2) * (1 - t2);
          let oa = 0;
          let od = 0;
          if (m.kind === "shift") {
            oa = -m.p * g;
            od = -m.q * g;
          } else if (m.kind === "scale") {
            oa = across * (1 / Math.max(0.2, m.p) - 1) * g;
            od = down * (1 / Math.max(0.2, m.q) - 1) * g;
          } else {
            const a = -m.p * g;
            oa = across * Math.cos(a) - down * Math.sin(a) - across;
            od = across * Math.sin(a) + down * Math.cos(a) - down;
          }
          const idx = j * cols + i;
          f.dx[idx] += (oa * fr.rx + od * fr.dx) / aspect;
          f.dy[idx] += oa * fr.ry + od * fr.dy;
        }
      }
    }
  }
  return f;
};

/**
 * The brushes' mesh over the faces' one: the brushes worked on the picture
 * the face sliders had already changed.
 */
export const composeFields = (mesh: LiquifyField | null, face: LiquifyField | null): LiquifyField | null => {
  if (!face) return mesh;
  if (!mesh) return face;
  const out = emptyField(mesh.cols, mesh.rows);
  const s = new Float32Array(2);
  for (let j = 0; j < mesh.rows; j += 1) {
    for (let i = 0; i < mesh.cols; i += 1) {
      const idx = j * mesh.cols + i;
      sampleField(face, i / (mesh.cols - 1) + mesh.dx[idx], j / (mesh.rows - 1) + mesh.dy[idx], s);
      out.dx[idx] = mesh.dx[idx] + s[0];
      out.dy[idx] = mesh.dy[idx] + s[1];
    }
  }
  return out;
};

/* ---------- drawing the warp ---------- */

/**
 * Warp `src` by the mesh. `pad` is a margin around the layer that the mesh
 * doesn't cover (it is copied as it is). With `out` and `rect` (pixels,
 * x0, y0, x1, y1, exclusive ends) only that part of `out` is redrawn — the
 * workspace's preview, a brush dab at a time. What the warp pulls in from
 * beyond the layer is transparent.
 */
export const warpPixels = (src: Pixels, f: LiquifyField, pad = 0, out?: Pixels, rect?: [number, number, number, number]): Pixels => {
  const W = src.width;
  const H = src.height;
  const dst = out ?? { width: W, height: H, data: new Uint8ClampedArray(src.data.length) };
  const iw = W - 2 * pad;
  const ih = H - 2 * pad;
  const x0 = Math.max(0, rect ? rect[0] : 0);
  const y0 = Math.max(0, rect ? rect[1] : 0);
  const x1 = Math.min(W, rect ? rect[2] : W);
  const y1 = Math.min(H, rect ? rect[3] : H);
  if (iw <= 0 || ih <= 0) {
    if (!out) dst.data.set(src.data);
    return dst;
  }
  const { cols, rows, dx, dy } = f;
  const sd = src.data;
  const dd = dst.data;
  // Each column's place between the nodes, worked out once.
  const gi = new Int32Array(x1 - x0);
  const gf = new Float32Array(x1 - x0);
  for (let x = x0; x < x1; x += 1) {
    const g = Math.min(Math.max((x - pad + 0.5) / iw, 0), 1) * (cols - 1);
    const i = Math.min(cols - 2, Math.floor(g));
    gi[x - x0] = i;
    gf[x - x0] = g - i;
  }
  for (let y = y0; y < y1; y += 1) {
    reportProgress((y - y0) / (y1 - y0));
    const row = y * W * 4;
    const inY = y >= pad && y < H - pad;
    const v = (y - pad + 0.5) / ih;
    const gy = Math.min(Math.max(v, 0), 1) * (rows - 1);
    const j = Math.min(rows - 2, Math.floor(gy));
    const fy = gy - j;
    const ra = j * cols;
    const rb = ra + cols;
    for (let x = x0; x < x1; x += 1) {
      const o = row + x * 4;
      if (!inY || x < pad || x >= W - pad) {
        dd[o] = sd[o];
        dd[o + 1] = sd[o + 1];
        dd[o + 2] = sd[o + 2];
        dd[o + 3] = sd[o + 3];
        continue;
      }
      const i = gi[x - x0];
      const fx = gf[x - x0];
      const a = ra + i;
      const b = rb + i;
      const ax = dx[a];
      const bx = dx[a + 1];
      const cx = dx[b];
      const ex = dx[b + 1];
      const ay = dy[a];
      const by = dy[a + 1];
      const cy = dy[b];
      const ey = dy[b + 1];
      if (ax === 0 && bx === 0 && cx === 0 && ex === 0 && ay === 0 && by === 0 && cy === 0 && ey === 0) {
        dd[o] = sd[o];
        dd[o + 1] = sd[o + 1];
        dd[o + 2] = sd[o + 2];
        dd[o + 3] = sd[o + 3];
        continue;
      }
      const ox = (ax * (1 - fx) + bx * fx) * (1 - fy) + (cx * (1 - fx) + ex * fx) * fy;
      const oy = (ay * (1 - fx) + by * fx) * (1 - fy) + (cy * (1 - fx) + ey * fx) * fy;
      const sx = x + ox * iw;
      const sy = y + oy * ih;
      const xi = Math.floor(sx);
      const yi = Math.floor(sy);
      const tx = sx - xi;
      const ty = sy - yi;
      let r = 0;
      let g = 0;
      let bl = 0;
      let al = 0;
      for (let k = 0; k < 4; k += 1) {
        const px = xi + (k & 1);
        const py = yi + (k >> 1);
        // Beyond the layer (the margin is not part of it): nothing.
        if (px < pad || py < pad || px >= W - pad || py >= H - pad) continue;
        const wt = ((k & 1) === 1 ? tx : 1 - tx) * (k >> 1 === 1 ? ty : 1 - ty);
        if (wt <= 0) continue;
        const p = (py * W + px) * 4;
        const wa = wt * sd[p + 3];
        r += sd[p] * wa;
        g += sd[p + 1] * wa;
        bl += sd[p + 2] * wa;
        al += wa;
      }
      if (al > 0) {
        dd[o] = r / al;
        dd[o + 1] = g / al;
        dd[o + 2] = bl / al;
        dd[o + 3] = al;
      } else {
        dd[o] = 0;
        dd[o + 1] = 0;
        dd[o + 2] = 0;
        dd[o + 3] = 0;
      }
    }
  }
  return dst;
};

/** The whole warp of some settings — brushes over faces — for a layer of that shape; null when nothing moves. */
export const liquifyField = (s: Pick<LiquifySettings, "mesh" | "faces">, aspect: number): LiquifyField | null => {
  const mesh = unpackMesh(s.mesh);
  const size = mesh ?? meshSize(aspect);
  const field = composeFields(mesh, faceField(s.faces, size.cols, size.rows, aspect));
  return fieldIsFlat(field) ? null : field;
};

/** Run Liquify. `pad` is the margin around the layer; the mesh lies on the layer itself. */
export const liquify = (img: Pixels, s: LiquifySettings, pad = 0): Pixels => {
  const iw = img.width - 2 * pad;
  const ih = img.height - 2 * pad;
  if (iw <= 0 || ih <= 0) return img;
  const field = liquifyField(s, iw / ih);
  return field ? warpPixels(img, field, pad) : img;
};
