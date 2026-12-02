/**
 * The area a path encloses, honouring each component's path operation
 * (combine, subtract, intersect, exclude), in three forms:
 *
 * - a pixel selection (Make Selection, Fill Path), rasterised in plain JS;
 * - SVG markup, for shape layers and vector masks in the label render;
 * - canvas drawing, for the pixel tools' copy of the label (compose).
 *
 * Components apply in order, each to the area built so far, starting from
 * nothing. Open components fill as though closed, as in Photoshop.
 *
 * And the reverse: a selection traced back into a path (Make Work Path).
 */
import type { PathOp, Subpath, VectorPath } from "../../types";
import type { Selection, SelectionSize } from "../selection/mask";
import { combine, emptySelection, withData } from "../selection/mask";
import { fillPolygon } from "../selection/shapes";
import { outlineLoops } from "../selection/contour";
import type { Pt } from "./bezier";
import { dist, flattenSubpath, mapSubpath, segment, segmentCount, subpathD } from "./bezier";
import { fitCurve, simplifyPolyline } from "./fit";

/* ---------------------------------------------------------------------------
 * Pixels
 * ------------------------------------------------------------------------ */

/** Exclude overlapping: soft values combine as a XOR. */
const exclude = (a: Selection, b: Selection): Selection => {
  const out = new Uint8ClampedArray(a.data.length);
  for (let i = 0; i < out.length; i += 1) {
    const x = a.data[i];
    const y = b.data[i];
    out[i] = Math.round(x + y - (2 * x * y) / 255);
  }
  return withData(a, out);
};

/** Fold one component's area into the area so far. */
export const applyOp = (base: Selection | null, shape: Selection, op: PathOp): Selection => {
  switch (op) {
    case "combine":
      return combine(base, shape, "add");
    case "subtract":
      return base ? combine(base, shape, "subtract") : emptySelection(shape);
    case "intersect":
      return base ? combine(base, shape, "intersect") : emptySelection(shape);
    case "exclude":
      return base ? exclude(base, shape) : shape;
  }
};

/**
 * The path's area as a selection over `size`. `toPx` maps path coordinates
 * to selection pixels (label mm × pxPerMm by default).
 */
export const pathToSelection = (
  path: VectorPath,
  size: SelectionSize,
  { antiAlias = true, toPx }: { antiAlias?: boolean; toPx?: (p: Pt) => Pt } = {}
): Selection => {
  const map = toPx ?? ((p: Pt) => ({ x: p.x * size.pxPerMm, y: p.y * size.pxPerMm }));
  let area: Selection | null = null;
  for (const sp of path.subpaths) {
    if (sp.points.length < 2) continue;
    // Flatten finely in pixel space: a quarter of a pixel is invisible.
    const poly = flattenSubpath(mapSubpath(sp, map), 0.25);
    const shape = poly.length >= 3 ? fillPolygon(size, poly, antiAlias) : emptySelection(size);
    area = applyOp(area, shape, sp.op);
  }
  return area ?? emptySelection(size);
};

/* ---------------------------------------------------------------------------
 * SVG
 * ------------------------------------------------------------------------ */

/** A rectangle that certainly covers the drawing, for masks and inversions. */
export interface Extent {
  x: number;
  y: number;
  width: number;
  height: number;
}

const esc = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, "_");

/** A closed outline for filling: open components close implicitly. */
const fillD = (sp: Subpath, f?: (p: Pt) => Pt) => subpathD({ ...sp, closed: true }, f);

/**
 * SVG markup for the path's area as luminance-mask content: white inside,
 * black or nothing outside. Returns `defs` (helper masks and groups) and
 * `body` (to place inside a <mask>). `id` must be unique in the document.
 */
export const regionMarkup = (path: VectorPath, id: string, extent: Extent, f?: (p: Pt) => Pt): { defs: string; body: string } => {
  const prefix = esc(id);
  const full = `<rect x="${extent.x}" y="${extent.y}" width="${extent.width}" height="${extent.height}"`;
  let defs = "";
  let body = "";
  let step = 0;
  for (const sp of path.subpaths) {
    if (sp.points.length < 2) continue;
    const d = fillD(sp, f);
    const shape = (fill: string) => `<path d="${d}" fill="${fill}" fill-rule="evenodd"/>`;
    const k = `${prefix}-${step++}`;
    switch (sp.op) {
      case "combine":
        body += shape("#fff");
        break;
      case "subtract":
        body += shape("#000");
        break;
      case "intersect":
        defs += `<mask id="${k}-m" maskUnits="userSpaceOnUse" x="${extent.x}" y="${extent.y}" width="${extent.width}" height="${extent.height}">${shape("#fff")}</mask>`;
        body = `<g mask="url(#${k}-m)">${body}</g>`;
        break;
      case "exclude": {
        // (area − shape) ∪ (shape − area), with the area kept once in defs.
        const m = (name: string, content: string) =>
          `<mask id="${k}-${name}" maskUnits="userSpaceOnUse" x="${extent.x}" y="${extent.y}" width="${extent.width}" height="${extent.height}">${content}</mask>`;
        defs += `<g id="${k}-g">${body}</g>`;
        defs += m("a", `<use href="#${k}-g"/>`);
        defs += m("ns", `${full} fill="#fff"/>${shape("#000")}`);
        defs += m("na", `${full} fill="#fff"/><g mask="url(#${k}-a)">${full} fill="#000"/></g>`);
        body = `<g mask="url(#${k}-ns)"><use href="#${k}-g"/></g><g mask="url(#${k}-na)">${shape("#fff")}</g>`;
        break;
      }
    }
  }
  return { defs, body };
};

/** Whether the area is just its components drawn on top of each other (no masks needed). */
export const isSimpleRegion = (path: VectorPath) => {
  const drawn = path.subpaths.filter((sp) => sp.points.length >= 2);
  return drawn.length <= 1 && drawn.every((sp) => sp.op === "combine" || sp.op === "exclude");
};

/**
 * A standalone SVG image of the path's area (white on transparent) over a
 * unit square, stretched to its box — the vector mask's CSS mask-image.
 * The path is in fractions (0–1) of the box.
 */
export const regionSvgDataUrl = (path: VectorPath, id = "vm"): string => {
  const extent = { x: -2, y: -2, width: 5, height: 5 };
  const { defs, body } = regionMarkup(path, id, extent);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1" preserveAspectRatio="none">` +
    `<defs>${defs}<mask id="${esc(id)}-root" maskUnits="userSpaceOnUse" x="-2" y="-2" width="5" height="5">${body}</mask></defs>` +
    `<rect x="-2" y="-2" width="5" height="5" fill="#fff" mask="url(#${esc(id)}-root)"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
};

/* ---------------------------------------------------------------------------
 * Canvas
 * ------------------------------------------------------------------------ */

const COMPOSITE: Record<PathOp, GlobalCompositeOperation> = {
  combine: "source-over",
  subtract: "destination-out",
  intersect: "destination-in",
  exclude: "xor",
};

/** A component as a Path2D (closed for filling). */
export const subpathPath2D = (sp: Subpath, f: (p: Pt) => Pt, close = true): Path2D => {
  const p = new Path2D();
  if (sp.points.length === 0) return p;
  const a = f(sp.points[0]);
  p.moveTo(a.x, a.y);
  const n = segmentCount(sp);
  for (let i = 0; i < n; i += 1) {
    const [, c1, c2, end] = segment(sp, i).map(f);
    p.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, end.x, end.y);
  }
  if (sp.closed || close) p.closePath();
  return p;
};

/**
 * Paint the path's area onto `ctx` in opaque white (for use as a mask with
 * destination-in, or recoloured with source-in). `f` maps path coordinates
 * to canvas pixels. `ctx` should start transparent.
 */
export const drawRegion = (ctx: CanvasRenderingContext2D, path: VectorPath, f: (p: Pt) => Pt) => {
  ctx.save();
  ctx.fillStyle = "#ffffff";
  for (const sp of path.subpaths) {
    if (sp.points.length < 2) continue;
    // On a transparent start, subtract and intersect against nothing leave
    // nothing, exactly as in `pathToSelection`.
    ctx.globalCompositeOperation = COMPOSITE[sp.op];
    ctx.fill(subpathPath2D(sp, f), "evenodd");
  }
  ctx.restore();
};

/* ---------------------------------------------------------------------------
 * Selection → path
 * ------------------------------------------------------------------------ */

// The tracer keeps selected pixels on its right: with y pointing down, outer
// edges wind clockwise on screen (positive shoelace area), holes the other way.
const OUTER_OP: PathOp = "combine";
const HOLE_OP: PathOp = "subtract";

/**
 * Trace a selection back into a path (Make Work Path). `tolerance` is in
 * selection pixels: how far the curves may wander from the pixel edge (1–10;
 * Photoshop's default is 2). Islands and holes become separate components;
 * holes subtract. The result is in label mm.
 */
export const selectionToPath = (sel: Selection, tolerance = 2): VectorPath => {
  const t = Math.min(10, Math.max(0.5, tolerance));
  const loops = outlineLoops(sel, 127);
  const traced: { sp: Subpath; size: number }[] = [];
  for (const loop of loops) {
    if (loop.length < 3) continue;
    // Pixel staircases: short steps contribute their midpoints, so a
    // diagonal reads as a line; long runs keep their ends, so corners stay.
    const pts: Pt[] = [];
    const n = loop.length;
    for (let i = 0; i < n; i += 1) {
      const a = loop[i];
      const b = loop[(i + 1) % n];
      if (dist(a, b) <= 1.5) pts.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      else {
        pts.push(a, b);
      }
    }
    const simple = simplifyPolyline([...pts, pts[0]], t * 0.35).slice(0, -1);
    if (simple.length < 3) continue;
    // Area sign: the tracer winds outer edges one way and holes the other.
    let area = 0;
    for (let i = 0; i < simple.length; i += 1) {
      const a = simple[i];
      const b = simple[(i + 1) % simple.length];
      area += a.x * b.y - b.x * a.y;
    }
    if (Math.abs(area) / 2 < 1) continue;
    const points = fitCurve(simple, t, { closed: true, cornerAngle: 55 });
    if (points.length < 2) continue;
    traced.push({ sp: { points, closed: true, op: area > 0 ? OUTER_OP : HOLE_OP }, size: Math.abs(area) });
  }
  // Largest first: an outline always comes before the holes inside it, and
  // a hole before any island inside that.
  traced.sort((a, b) => b.size - a.size);
  const toMm = (p: Pt) => ({ x: p.x / sel.pxPerMm, y: p.y / sel.pxPerMm });
  return { subpaths: traced.map(({ sp }) => mapSubpath(sp, toMm)) };
};
