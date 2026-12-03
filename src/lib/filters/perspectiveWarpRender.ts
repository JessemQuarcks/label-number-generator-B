/**
 * Edit ▸ Perspective Warp: drawing it. The layer is cut into a fine grid,
 * every grid point is sent through the warp (perspectiveWarp.ts), and the
 * grid is drawn where it lands — the same triangle drawing Puppet Warp uses.
 *
 * Pure: the workspace previews with it and the filter worker runs it.
 */
import type { PerspectiveWarpSettings } from "../../types";
import type { Pixels } from "./noise";
import { drawMesh } from "./meshWarp";
import { perspectiveActive, perspectiveMap } from "./perspectiveWarp";

/** Grid cells along the layer's longer side: fine enough that a plane's lines look straight. */
const CELLS = 112;

export interface PerspectiveGrid {
  /** Fractions of the layer: x0, y0, x1, y1… — as it was, and as warped (NaN past a horizon). */
  rest: Float32Array;
  pos: Float32Array;
  tris: Uint32Array;
}

/**
 * The warp as a mesh over a layer `aspect` times as wide as it is tall. The
 * grid reaches one cell past the layer all round, so the layer's own edge is
 * drawn soft rather than stepped.
 */
export const perspectiveGrid = (s: PerspectiveWarpSettings, aspect: number, cells = CELLS): PerspectiveGrid => {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const nx = Math.max(4, Math.round(a >= 1 ? cells : cells * a));
  const ny = Math.max(4, Math.round(a >= 1 ? cells / a : cells));
  const cols = nx + 3;
  const rows = ny + 3;
  const map = perspectiveMap(s, a);
  const rest = new Float32Array(cols * rows * 2);
  const pos = new Float32Array(cols * rows * 2);
  for (let j = 0; j < rows; j += 1) {
    for (let i = 0; i < cols; i += 1) {
      const k = (j * cols + i) * 2;
      const x = (i - 1) / nx;
      const y = (j - 1) / ny;
      rest[k] = x;
      rest[k + 1] = y;
      const at = map(x, y);
      pos[k] = at ? at[0] : NaN;
      pos[k + 1] = at ? at[1] : NaN;
    }
  }
  const tris = new Uint32Array((cols - 1) * (rows - 1) * 6);
  let t = 0;
  for (let j = 0; j < rows - 1; j += 1) {
    for (let i = 0; i < cols - 1; i += 1) {
      const p = j * cols + i;
      tris.set([p, p + 1, p + cols + 1, p, p + cols + 1, p + cols], t);
      t += 6;
    }
  }
  return { rest, pos, tris };
};

/**
 * The picture with the warp applied. `pad` is a transparent margin already
 * added around the layer: the planes lie on the layer itself, and what the
 * warp pushes past its edge lands in the margin.
 */
export const perspectiveWarp = (img: Pixels, s: PerspectiveWarpSettings, pad = 0): Pixels => {
  if (!perspectiveActive(s)) return img;
  const W = img.width - 2 * pad;
  const H = img.height - 2 * pad;
  if (W < 1 || H < 1) return img;
  const g = perspectiveGrid(s, W / H, Math.min(256, Math.max(CELLS, Math.round(Math.max(W, H) / 12))));
  const rest = new Float32Array(g.rest.length);
  const pos = new Float32Array(g.pos.length);
  for (let i = 0; i < rest.length; i += 2) {
    rest[i] = pad + g.rest[i] * W;
    rest[i + 1] = pad + g.rest[i + 1] * H;
    pos[i] = pad + g.pos[i] * W;
    pos[i + 1] = pad + g.pos[i + 1] * H;
  }
  const out: Pixels = { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data.length) };
  return drawMesh(img, { rest, pos, tris: g.tris }, out);
};
