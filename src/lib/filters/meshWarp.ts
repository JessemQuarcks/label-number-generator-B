/**
 * Drawing a picture through a triangle mesh: each triangle of the picture is
 * moved to where the mesh puts it. Puppet Warp and Perspective Warp both end
 * here — and so does their preview, so what the workspace shows is what the
 * filter makes.
 *
 * Triangles are drawn in the order given, later ones over earlier ones, so a
 * mesh that folds over itself shows the part listed last on top. Neighbours
 * share their edge by a fill rule (a pixel on the edge belongs to one of
 * them, never both), so a mesh of see-through pixels has no seams.
 */
import type { Pixels } from "./noise";
import { reportProgress } from "../jobs/progress";

export interface WarpMesh {
  /** Vertex positions on the source picture, in its pixels: x0, y0, x1, y1… */
  rest: ArrayLike<number>;
  /** Where each vertex goes on the output, in its pixels. NaN: that vertex has nowhere to go (its triangles are skipped). */
  pos: ArrayLike<number>;
  /** Vertex numbers, three per triangle, in drawing order. */
  tris: ArrayLike<number>;
}

/** No vertex may land further than this from the output: keeps the arithmetic sane next to a horizon. */
const FAR = 1e6;

/**
 * Draw `src` through `mesh` onto `out` (cleared first unless `keep`).
 * `out` may be another size than `src`: `pos` is in its pixels.
 */
export const drawMesh = (src: Pixels, mesh: WarpMesh, out: Pixels, keep = false): Pixels => {
  const { width: SW, height: SH, data: sd } = src;
  const { width: OW, height: OH, data: od } = out;
  if (!keep) od.fill(0);
  const { rest, pos, tris } = mesh;
  const count = Math.floor(tris.length / 3);
  for (let t = 0; t < count; t += 1) {
    // Every so often (the triangles are small): how far through the mesh.
    if ((t & 63) === 0) reportProgress(t / count);
    let ia = tris[t * 3];
    let ib = tris[t * 3 + 1];
    const ic = tris[t * 3 + 2];
    let ax = pos[ia * 2];
    let ay = pos[ia * 2 + 1];
    let bx = pos[ib * 2];
    let by = pos[ib * 2 + 1];
    const cx = pos[ic * 2];
    const cy = pos[ic * 2 + 1];
    if (!(Math.abs(ax) < FAR && Math.abs(ay) < FAR && Math.abs(bx) < FAR && Math.abs(by) < FAR && Math.abs(cx) < FAR && Math.abs(cy) < FAR)) continue;
    let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;
    if (area < 0) {
      // Wind every triangle the same way, so the fill rule below holds for mirrored ones too.
      const i = ia;
      ia = ib;
      ib = i;
      let v = ax;
      ax = bx;
      bx = v;
      v = ay;
      ay = by;
      by = v;
      area = -area;
    }
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
    const x1 = Math.min(OW - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const y1 = Math.min(OH - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    if (x0 > x1 || y0 > y1) continue;

    // Edge functions: positive inside. An edge owns the pixels exactly on it if it runs "down", or level and "right".
    const e0x = cx - bx;
    const e0y = cy - by;
    const e1x = ax - cx;
    const e1y = ay - cy;
    const e2x = bx - ax;
    const e2y = by - ay;
    const own0 = e0y > 0 || (e0y === 0 && e0x > 0) ? 0 : 1e-12;
    const own1 = e1y > 0 || (e1y === 0 && e1x > 0) ? 0 : 1e-12;
    const own2 = e2y > 0 || (e2y === 0 && e2x > 0) ? 0 : 1e-12;

    // The source point of an output pixel: barycentric weights times the rest corners.
    const rax = rest[ia * 2];
    const ray = rest[ia * 2 + 1];
    const rbx = rest[ib * 2];
    const rby = rest[ib * 2 + 1];
    const rcx = rest[ic * 2];
    const rcy = rest[ic * 2 + 1];
    const inv = 1 / area;
    // w0 (for a) steps by −e0y per pixel across, w1 by −e1y, w2 by −e2y.
    const sxStep = (-e0y * rax - e1y * rbx - e2y * rcx) * inv;
    const syStep = (-e0y * ray - e1y * rby - e2y * rcy) * inv;

    for (let y = y0; y <= y1; y += 1) {
      const py = y + 0.5;
      const px0 = x0 + 0.5;
      const w0 = e0x * (py - by) - e0y * (px0 - bx);
      const w1 = e1x * (py - cy) - e1y * (px0 - cx);
      const w2 = e2x * (py - ay) - e2y * (px0 - ax);
      // The run of this row inside the triangle: where each edge function, which falls or rises steadily across, is still positive.
      let from = x0;
      let to = x1;
      if (e0y > 0) to = Math.min(to, x0 + Math.floor((w0 - own0) / e0y) + 1);
      else if (e0y < 0) from = Math.max(from, x0 + Math.ceil((w0 - own0) / e0y) - 1);
      else if (w0 < own0) continue;
      if (e1y > 0) to = Math.min(to, x0 + Math.floor((w1 - own1) / e1y) + 1);
      else if (e1y < 0) from = Math.max(from, x0 + Math.ceil((w1 - own1) / e1y) - 1);
      else if (w1 < own1) continue;
      if (e2y > 0) to = Math.min(to, x0 + Math.floor((w2 - own2) / e2y) + 1);
      else if (e2y < 0) from = Math.max(from, x0 + Math.ceil((w2 - own2) / e2y) - 1);
      else if (w2 < own2) continue;
      // The division is only nearly exact: settle each end by the edge functions themselves.
      while (from <= to && (w0 - e0y * (from - x0) < own0 || w1 - e1y * (from - x0) < own1 || w2 - e2y * (from - x0) < own2)) from += 1;
      while (to >= from && (w0 - e0y * (to - x0) < own0 || w1 - e1y * (to - x0) < own1 || w2 - e2y * (to - x0) < own2)) to -= 1;
      if (from > to) continue;
      let sx = (w0 * rax + w1 * rbx + w2 * rcx) * inv - 0.5 + (from - x0) * sxStep;
      let sy = (w0 * ray + w1 * rby + w2 * rcy) * inv - 0.5 + (from - x0) * syStep;
      let o = (y * OW + from) * 4;
      for (let x = from; x <= to; x += 1, o += 4, sx += sxStep, sy += syStep) {
        // Bilinear, with colour weighted by opacity.
        const fx = sx >= 0 ? sx | 0 : Math.floor(sx);
        const fy = sy >= 0 ? sy | 0 : Math.floor(sy);
        if (fx < -1 || fy < -1 || fx >= SW || fy >= SH) continue;
        const tx = sx - fx;
        const ty = sy - fy;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        if (fx >= 0 && fy >= 0 && fx < SW - 1 && fy < SH - 1) {
          const i = (fy * SW + fx) * 4;
          const j = i + SW * 4;
          const w00 = (1 - tx) * (1 - ty);
          const w10 = tx * (1 - ty);
          const w01 = (1 - tx) * ty;
          const w11 = tx * ty;
          if ((sd[i + 3] & sd[i + 7] & sd[j + 3] & sd[j + 7]) === 255) {
            // All four opaque — most of most pictures: no weighting by opacity, nothing underneath shows.
            od[o] = sd[i] * w00 + sd[i + 4] * w10 + sd[j] * w01 + sd[j + 4] * w11;
            od[o + 1] = sd[i + 1] * w00 + sd[i + 5] * w10 + sd[j + 1] * w01 + sd[j + 5] * w11;
            od[o + 2] = sd[i + 2] * w00 + sd[i + 6] * w10 + sd[j + 2] * w01 + sd[j + 6] * w11;
            od[o + 3] = 255;
            continue;
          }
          const a00 = w00 * sd[i + 3];
          const a10 = w10 * sd[i + 7];
          const a01 = w01 * sd[j + 3];
          const a11 = w11 * sd[j + 7];
          r = sd[i] * a00 + sd[i + 4] * a10 + sd[j] * a01 + sd[j + 4] * a11;
          g = sd[i + 1] * a00 + sd[i + 5] * a10 + sd[j + 1] * a01 + sd[j + 5] * a11;
          b = sd[i + 2] * a00 + sd[i + 6] * a10 + sd[j + 2] * a01 + sd[j + 6] * a11;
          a = a00 + a10 + a01 + a11;
        } else {
          // At the picture's edge: the taps past it are clear.
          for (let k = 0; k < 4; k += 1) {
            const qx = fx + (k & 1);
            const qy = fy + (k >> 1);
            if (qx < 0 || qy < 0 || qx >= SW || qy >= SH) continue;
            const i = (qy * SW + qx) * 4;
            const al = sd[i + 3];
            if (al === 0) continue;
            const w = (k & 1 ? tx : 1 - tx) * (k >> 1 ? ty : 1 - ty) * al;
            r += sd[i] * w;
            g += sd[i + 1] * w;
            b += sd[i + 2] * w;
            a += w;
          }
        }
        if (a < 0.5) continue;
        const under = od[o + 3];
        if (a >= 254.5 || under === 0) {
          od[o] = r / a;
          od[o + 1] = g / a;
          od[o + 2] = b / a;
          od[o + 3] = a;
        } else {
          // Over what is already there.
          const keepA = (under * (255 - a)) / 255;
          const total = a + keepA;
          od[o] = (r + od[o] * keepA) / total;
          od[o + 1] = (g + od[o + 1] * keepA) / total;
          od[o + 2] = (b + od[o + 2] * keepA) / total;
          od[o + 3] = total;
        }
      }
    }
  }
  return out;
};

/** The triangle of `mesh.pos` under a point (the topmost, where the mesh folds), with the point's weights in it — or null. */
export const triangleAt = (pos: ArrayLike<number>, tris: ArrayLike<number>, x: number, y: number): { tri: number; b: [number, number, number] } | null => {
  for (let t = Math.floor(tris.length / 3) - 1; t >= 0; t -= 1) {
    const ia = tris[t * 3];
    const ib = tris[t * 3 + 1];
    const ic = tris[t * 3 + 2];
    const ax = pos[ia * 2];
    const ay = pos[ia * 2 + 1];
    const bx = pos[ib * 2];
    const by = pos[ib * 2 + 1];
    const cx = pos[ic * 2];
    const cy = pos[ic * 2 + 1];
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-14) continue;
    const w0 = ((cx - bx) * (y - by) - (cy - by) * (x - bx)) / area;
    const w1 = ((ax - cx) * (y - cy) - (ay - cy) * (x - cx)) / area;
    const w2 = 1 - w0 - w1;
    if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) return { tri: t, b: [w0, w1, w2] };
  }
  return null;
};
