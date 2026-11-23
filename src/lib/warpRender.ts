/**
 * Drawing a warp in HTML.
 *
 * CSS cannot bend a box, but an SVG filter can move pixels: feDisplacementMap
 * pulls each output pixel from somewhere else in the layer, as told by a
 * colour-coded map (red = horizontal offset, green = vertical). The map here
 * is the inverse of the warp's Bézier patch, found by drawing the patch as a
 * fine triangle mesh and noting, for each covered pixel, which layer pixel
 * belongs there. Its alpha marks the warped shape, so whatever falls outside
 * comes out transparent. Text, shapes and pictures all warp the same way, on
 * screen and in print.
 */
import type { LabelElement } from "../types";
import { encodeRgbaPng } from "./selection/pixels";
import { hasWarp, warpPoint } from "./transform";
import { PX_PER_MM } from "./units";

export interface DisplacementMap {
  /** RGBA, row-major. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** The area the map covers, in the layer's own CSS px (origin at its box's top-left). */
  region: { x: number; y: number; width: number; height: number };
  /** feDisplacementMap's scale: an offset of ±scale/2 px at full red/green. */
  scale: number;
}

/** Map pixels per side, at most. Displacements are smooth, so this is plenty. */
const MAX_MAP_PX = 384;
/** Patch subdivisions per side when rasterising. */
const MESH = 40;

/** The inverse displacement map for a warp grid over a box of wPx × hPx. */
export const displacementMap = (grid: number[], wPx: number, hPx: number): DisplacementMap => {
  const pts: { x: number; y: number }[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let j = 0; j <= MESH; j += 1) {
    for (let i = 0; i <= MESH; i += 1) {
      const p = warpPoint(grid, i / MESH, j / MESH);
      const q = { x: p.x * wPx, y: p.y * hPx };
      pts.push(q);
      minX = Math.min(minX, q.x);
      minY = Math.min(minY, q.y);
      maxX = Math.max(maxX, q.x);
      maxY = Math.max(maxY, q.y);
    }
  }
  const region = { x: Math.floor(minX) - 2, y: Math.floor(minY) - 2, width: 0, height: 0 };
  region.width = Math.ceil(maxX) + 2 - region.x;
  region.height = Math.ceil(maxY) + 2 - region.y;
  const res = Math.min(1, MAX_MAP_PX / Math.max(region.width, region.height, 1));
  const width = Math.max(2, Math.ceil(region.width * res));
  const height = Math.max(2, Math.ceil(region.height * res));
  const dx = new Float32Array(width * height);
  const dy = new Float32Array(width * height);
  const covered = new Uint8Array(width * height);

  const fill = (
    a: { x: number; y: number },
    b: { x: number; y: number },
    c: { x: number; y: number },
    ua: [number, number],
    ub: [number, number],
    uc: [number, number]
  ) => {
    const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
    if (Math.abs(det) < 1e-9) return;
    const x0 = Math.max(0, Math.floor((Math.min(a.x, b.x, c.x) - region.x) * res));
    const x1 = Math.min(width - 1, Math.ceil((Math.max(a.x, b.x, c.x) - region.x) * res));
    const y0 = Math.max(0, Math.floor((Math.min(a.y, b.y, c.y) - region.y) * res));
    const y1 = Math.min(height - 1, Math.ceil((Math.max(a.y, b.y, c.y) - region.y) * res));
    const eps = -1e-6;
    for (let py = y0; py <= y1; py += 1) {
      const qy = region.y + (py + 0.5) / res;
      for (let px = x0; px <= x1; px += 1) {
        const qx = region.x + (px + 0.5) / res;
        const l1 = ((b.y - c.y) * (qx - c.x) + (c.x - b.x) * (qy - c.y)) / det;
        const l2 = ((c.y - a.y) * (qx - c.x) + (a.x - c.x) * (qy - c.y)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 < eps || l2 < eps || l3 < eps) continue;
        const u = l1 * ua[0] + l2 * ub[0] + l3 * uc[0];
        const v = l1 * ua[1] + l2 * ub[1] + l3 * uc[1];
        const k = py * width + px;
        dx[k] = u * wPx - qx;
        dy[k] = v * hPx - qy;
        covered[k] = 1;
      }
    }
  };

  for (let j = 0; j < MESH; j += 1) {
    for (let i = 0; i < MESH; i += 1) {
      const p00 = pts[j * (MESH + 1) + i];
      const p10 = pts[j * (MESH + 1) + i + 1];
      const p01 = pts[(j + 1) * (MESH + 1) + i];
      const p11 = pts[(j + 1) * (MESH + 1) + i + 1];
      const u0 = i / MESH;
      const u1 = (i + 1) / MESH;
      const v0 = j / MESH;
      const v1 = (j + 1) / MESH;
      fill(p00, p10, p11, [u0, v0], [u1, v0], [u1, v1]);
      fill(p00, p11, p01, [u0, v0], [u1, v1], [u0, v1]);
    }
  }

  let maxD = 0;
  for (let k = 0; k < covered.length; k += 1) {
    if (!covered[k]) continue;
    maxD = Math.max(maxD, Math.abs(dx[k]), Math.abs(dy[k]));
  }
  const scale = 2 * maxD + 2;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let k = 0; k < covered.length; k += 1) {
    data[k * 4] = Math.round((dx[k] / scale + 0.5) * 255);
    data[k * 4 + 1] = Math.round((dy[k] / scale + 0.5) * 255);
    data[k * 4 + 2] = 0;
    data[k * 4 + 3] = covered[k] ? 255 : 0;
  }
  return { data, width, height, region, scale };
};

const cache = new Map<string, { url: string; map: Omit<DisplacementMap, "data"> }>();

const n = (v: number) => Number(v.toFixed(3));

/**
 * The SVG filter that draws `el` warped, as markup for a <defs> block, or
 * null when the layer has no warp. Coordinates are the layer's own CSS px.
 */
export const warpFilter = (id: string, el: LabelElement, pxPerMm = PX_PER_MM): string | null => {
  if (!hasWarp(el)) return null;
  const wPx = el.width * pxPerMm;
  const hPx = el.height * pxPerMm;
  const key = `${el.warp.grid.join(",")}|${n(wPx)}|${n(hPx)}`;
  let entry = cache.get(key);
  if (!entry) {
    const { data, ...map } = displacementMap(el.warp.grid, wPx, hPx);
    entry = { url: encodeRgbaPng({ width: map.width, height: map.height, data }), map };
    if (cache.size > 48) cache.delete(cache.keys().next().value as string);
    cache.set(key, entry);
  }
  const { region: r, scale } = entry.map;
  const box = `x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.height)}"`;
  return (
    `<filter id="${id}" filterUnits="userSpaceOnUse" primitiveUnits="userSpaceOnUse" ${box} color-interpolation-filters="sRGB">` +
    `<feImage href="${entry.url}" ${box} preserveAspectRatio="none" result="map"/>` +
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${n(scale)}" xChannelSelector="R" yChannelSelector="G" result="warped"/>` +
    `<feComposite in="warped" in2="map" operator="in"/>` +
    `</filter>`
  );
};
