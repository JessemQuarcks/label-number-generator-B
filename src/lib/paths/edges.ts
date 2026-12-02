/**
 * Edges in the label's pixels, for the Magnetic Freeform Pen (which snaps
 * to the strongest nearby edge as you move) and the Content-Aware Tracing
 * tool (which follows a whole edge from where you click).
 *
 * The edge map is a Sobel gradient of luminance, normalised to 0–1, with a
 * thinned version (non-maximum suppression, as in Canny) for tracing so an
 * edge is one pixel wide and can be walked as a chain.
 */
import type { Rgba } from "../selection/wand";
import type { Pt } from "./bezier";

export interface EdgeMap {
  width: number;
  height: number;
  /** Gradient strength, 0–1. */
  magnitude: Float32Array;
  /** 1 where a thinned edge ridge passes, else 0. */
  ridge: Uint8Array;
}

/** Sobel gradients of luminance, normalised, plus the thinned ridges. */
export const edgeMap = (img: Rgba): EdgeMap => {
  const { width: w, height: h, data } = img;
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const a = data[i * 4 + 3] / 255;
    // Transparent pixels read as white paper, so a layer's outline is an edge.
    lum[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) * a + 255 * (1 - a);
  }
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const magnitude = new Float32Array(w * h);
  const at = (x: number, y: number) => lum[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  let max = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const sx =
        -at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1) + at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1);
      const sy =
        -at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1) + at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1);
      const i = y * w + x;
      gx[i] = sx;
      gy[i] = sy;
      const m = Math.hypot(sx, sy);
      magnitude[i] = m;
      if (m > max) max = m;
    }
  }
  if (max > 0) for (let i = 0; i < magnitude.length; i += 1) magnitude[i] /= max;
  // Non-maximum suppression across the gradient direction.
  const ridge = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y += 1) {
    for (let x = 1; x < w - 1; x += 1) {
      const i = y * w + x;
      const m = magnitude[i];
      if (m <= 0) continue;
      const angle = Math.atan2(gy[i], gx[i]);
      const dx = Math.round(Math.cos(angle));
      const dy = Math.round(Math.sin(angle));
      const a = magnitude[(y + dy) * w + (x + dx)];
      const b = magnitude[(y - dy) * w + (x - dx)];
      if (m >= a && m >= b) ridge[i] = 1;
    }
  }
  return { width: w, height: h, magnitude, ridge };
};

/**
 * The strongest edge pixel within `radius` of (x, y) whose strength is at
 * least `contrast` (0–1), preferring nearer pixels on ties. Null when there
 * is none — the Magnetic pen then follows the pointer itself.
 */
export const snapToEdge = (map: EdgeMap, x: number, y: number, radius: number, contrast: number): Pt | null => {
  const r = Math.max(1, Math.round(radius));
  const cx = Math.round(x);
  const cy = Math.round(y);
  let best = -1;
  let bx = 0;
  let by = 0;
  for (let j = -r; j <= r; j += 1) {
    const yy = cy + j;
    if (yy < 0 || yy >= map.height) continue;
    for (let i = -r; i <= r; i += 1) {
      const xx = cx + i;
      if (xx < 0 || xx >= map.width) continue;
      const d2 = i * i + j * j;
      if (d2 > r * r) continue;
      const m = map.magnitude[yy * map.width + xx];
      if (m < contrast) continue;
      // A small distance penalty keeps the path from jumping between equal edges.
      const score = m - (Math.sqrt(d2) / r) * 0.15;
      if (score > best) {
        best = score;
        bx = xx;
        by = yy;
      }
    }
  }
  return best < 0 ? null : { x: bx, y: by };
};

/** Detail (0–100 %) → the weakest edge the tracer follows. More detail follows fainter edges. */
export const detailThreshold = (detail: number) => 0.5 - (Math.min(100, Math.max(0, detail)) / 100) * 0.44;

const NEIGHBOURS: [number, number][] = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];

/** The nearest ridge pixel at or above `threshold` within `radius`, or null. */
export const nearestRidge = (map: EdgeMap, x: number, y: number, radius: number, threshold: number): Pt | null => {
  const r = Math.max(1, Math.round(radius));
  const cx = Math.round(x);
  const cy = Math.round(y);
  let best = Infinity;
  let found: Pt | null = null;
  for (let j = -r; j <= r; j += 1) {
    for (let i = -r; i <= r; i += 1) {
      const xx = cx + i;
      const yy = cy + j;
      if (xx < 0 || yy < 0 || xx >= map.width || yy >= map.height) continue;
      const k = yy * map.width + xx;
      if (!map.ridge[k] || map.magnitude[k] < threshold) continue;
      const d = i * i + j * j;
      if (d < best) {
        best = d;
        found = { x: xx, y: yy };
      }
    }
  }
  return found;
};

/**
 * Follow the edge through `seed`: walk the ridge both ways, at each step
 * taking the unvisited neighbour that turns least, until the edge fades
 * below `threshold`, runs out, or comes back round. Returns the chain of
 * pixel centres and whether it closed into a loop.
 */
export const traceEdge = (
  map: EdgeMap,
  seed: Pt,
  threshold: number,
  maxLength = 20000
): { points: Pt[]; closed: boolean } => {
  const { width: w, height: h } = map;
  const visited = new Uint8Array(w * h);
  const ok = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < w && y < h && map.ridge[y * w + x] === 1 && map.magnitude[y * w + x] >= threshold;
  if (!ok(seed.x, seed.y)) return { points: [], closed: false };
  visited[seed.y * w + seed.x] = 1;
  let closed = false;

  const walk = (startDir: number | null): Pt[] => {
    const out: Pt[] = [];
    let x = seed.x;
    let y = seed.y;
    let dir = startDir;
    for (let step = 0; step < maxLength; step += 1) {
      let pick = -1;
      let bestTurn = Infinity;
      for (let k = 0; k < 8; k += 1) {
        const [dx, dy] = NEIGHBOURS[k];
        const nx = x + dx;
        const ny = y + dy;
        if (!ok(nx, ny)) continue;
        if (visited[ny * w + nx]) {
          // Back next to the seed after a real loop: the edge closes.
          if (nx === seed.x && ny === seed.y && step > 8) closed = true;
          continue;
        }
        const turn = dir === null ? 0 : Math.min((k - dir + 8) % 8, (dir - k + 8) % 8);
        // Never double back on ourselves.
        if (turn > 2) continue;
        if (turn < bestTurn) {
          bestTurn = turn;
          pick = k;
        }
      }
      if (pick < 0) break;
      x += NEIGHBOURS[pick][0];
      y += NEIGHBOURS[pick][1];
      visited[y * w + x] = 1;
      dir = pick;
      out.push({ x, y });
      if (closed) break;
    }
    return out;
  };

  const forward = walk(null);
  if (closed) return { points: [seed, ...forward], closed: true };
  // Walk the other way from the seed, starting opposite the first step.
  const first = forward[0];
  let back: Pt[] = [];
  if (first) {
    const k = NEIGHBOURS.findIndex(([dx, dy]) => dx === first.x - seed.x && dy === first.y - seed.y);
    back = walk((k + 4) % 8);
  }
  return { points: [...back.reverse(), seed, ...forward], closed: false };
};
