/**
 * Fill Path and Stroke Path: putting a path's area or outline into pixels,
 * on a pixel layer or on a layer mask, as Photoshop does. The stroke uses
 * the real brush engine with the Brush tool's settings, so a path stroked
 * with a soft, jittered brush looks like a hand-painted stroke along it.
 */
import type { LabelElement, LayerMask, VectorPath } from "../../types";
import type { PaintTarget } from "../../components/Canvas";
import type { BrushSettings } from "../brush";
import { BrushStroke } from "../brush";
import { context2d, decodeToGray, loadImage, makeCanvas } from "../selection/pixels";
import { intersectPixels, labelToMaskUv, maskFrame, maskFromPixels, maskPixelSize, toGrey } from "../masks";
import { apply, labelToBox } from "../transform";
import type { Pt } from "./bezier";
import { dist, flattenSubpath, mapPath } from "./bezier";
import { drawRegion, pathToSelection } from "./region";

/** The pixel grid a paint target covers, and how label mm land on it. */
export const targetGrid = (target: PaintTarget) => {
  if (target.kind === "mask") {
    const { element: el, frame, pxWidth, pxHeight } = target;
    return {
      pxWidth,
      pxHeight,
      src: target.src,
      toPx: (p: Pt): Pt => {
        const { u, v } = labelToMaskUv(el, frame, p.x, p.y);
        return { x: u * pxWidth, y: v * pxHeight };
      },
    };
  }
  const el = target.element;
  const inv = labelToBox(el);
  const sx = el.pxWidth / el.width;
  const sy = el.pxHeight / el.height;
  return {
    pxWidth: el.pxWidth,
    pxHeight: el.pxHeight,
    src: el.src,
    toPx: (p: Pt): Pt => {
      const b = inv ? apply(inv, p) : p;
      return { x: (b.x - el.x) * sx, y: (b.y - el.y) * sy };
    },
  };
};

/** Pixels per label mm on a target (for feather radii in mm). */
const pxPerMmOf = (target: PaintTarget) => {
  const g = targetGrid(target);
  const a = g.toPx({ x: 0, y: 0 });
  const b = g.toPx({ x: 1, y: 0 });
  return Math.max(1e-6, dist(a, b));
};

const encode = (canvas: HTMLCanvasElement): string | null => {
  try {
    const url: unknown = canvas.toDataURL("image/png");
    return typeof url === "string" && url.startsWith("data:image/png") ? url : null;
  } catch {
    return null;
  }
};

/** The target's current pixels on a fresh canvas (a mask without pixels starts white). */
const baseCanvas = async (target: PaintTarget) => {
  const g = targetGrid(target);
  const canvas = makeCanvas(g.pxWidth, g.pxHeight);
  const ctx = context2d(canvas);
  if (!ctx) return null;
  if (g.src) {
    const img = await loadImage(g.src);
    if (img) ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  } else if (target.kind === "mask") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return { canvas, ctx, grid: g };
};

export interface FillOptions {
  color: string;
  /** 0–100 */
  opacity: number;
  blendMode: GlobalCompositeOperation | "normal";
  /** mm */
  feather: number;
  antiAlias: boolean;
}

/** Fill the path's area onto the target. Resolves the new PNG, or null where canvas is unavailable. */
export const fillPathPixels = async (target: PaintTarget, path: VectorPath, opts: FillOptions): Promise<string | null> => {
  const base = await baseCanvas(target);
  if (!base) return null;
  const { canvas, ctx, grid } = base;
  const area = makeCanvas(canvas.width, canvas.height);
  const actx = context2d(area);
  if (!actx) return null;
  drawRegion(actx, mapPath(path, grid.toPx), (p) => p);
  if (!opts.antiAlias) {
    // Hard edges: every pixel is in or out.
    const img = actx.getImageData(0, 0, area.width, area.height);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = img.data[i] >= 128 ? 255 : 0;
    actx.putImageData(img, 0, 0);
  }
  let shape = area;
  if (opts.feather > 0) {
    const blurred = makeCanvas(area.width, area.height);
    const bctx = context2d(blurred);
    if (bctx) {
      bctx.filter = `blur(${(opts.feather * pxPerMmOf(target)) / 2}px)`;
      bctx.drawImage(area, 0, 0);
      shape = blurred;
    }
  }
  // Colour the area, then lay it on the existing pixels.
  const colored = makeCanvas(area.width, area.height);
  const cctx = context2d(colored);
  if (!cctx) return null;
  cctx.drawImage(shape, 0, 0);
  cctx.globalCompositeOperation = "source-in";
  cctx.fillStyle = target.kind === "mask" ? toGrey(opts.color) : opts.color;
  cctx.fillRect(0, 0, colored.width, colored.height);
  ctx.save();
  ctx.globalAlpha = Math.min(1, Math.max(0, opts.opacity / 100));
  ctx.globalCompositeOperation = opts.blendMode === "normal" ? "source-over" : opts.blendMode;
  ctx.drawImage(colored, 0, 0);
  ctx.restore();
  return encode(canvas);
};

/**
 * Brush dabs along the path: points spaced finely enough for the brush to
 * space its own dabs. With `simulatePressure`, pressure rises from nothing
 * at each end to full in the middle, so pressure-controlled size, opacity
 * or flow taper the stroke.
 */
export const strokeSamples = (path: VectorPath, toPx: (p: Pt) => Pt, simulatePressure: boolean) =>
  path.subpaths
    .filter((sp) => sp.points.length >= 2)
    .map((sp) => {
      const pts = flattenSubpath(mapPath({ subpaths: [sp] }, toPx).subpaths[0], 0.25);
      if (sp.closed && pts.length) pts.push(pts[0]);
      const lengths = [0];
      for (let i = 1; i < pts.length; i += 1) lengths.push(lengths[i - 1] + dist(pts[i - 1], pts[i]));
      const total = lengths[lengths.length - 1] || 1;
      return pts.map((p, i) => ({
        x: p.x,
        y: p.y,
        pressure: simulatePressure ? Math.max(0.02, Math.sin((Math.PI * lengths[i]) / total)) : 1,
      }));
    });

/** Stroke the path's outline onto the target with the brush. */
export const strokePathPixels = async (
  target: PaintTarget,
  path: VectorPath,
  settings: BrushSettings,
  { erase = false, simulatePressure = false } = {}
): Promise<string | null> => {
  const base = await baseCanvas(target);
  if (!base) return null;
  const { grid } = base;
  let current: HTMLCanvasElement = base.canvas;
  const s: BrushSettings = {
    ...settings,
    // The path is the stroke: no lazy-mouse lag.
    smoothing: 0,
    ...(simulatePressure && settings.sizeControl === "off" ? { sizeControl: "pressure" as const } : {}),
  };
  for (const samples of strokeSamples(path, grid.toPx, simulatePressure)) {
    const stroke = new BrushStroke(grid.pxWidth, grid.pxHeight, s, target.kind === "mask" ? false : erase);
    for (const p of samples) stroke.addPoint(p);
    const out = makeCanvas(grid.pxWidth, grid.pxHeight);
    stroke.render(out, current);
    current = out;
  }
  return encode(current);
};

/**
 * Layer ▸ Vector Mask ▸ Rasterize: the vector mask as pixels in the layer
 * mask, kept together with any pixel mask (where either hides, it stays
 * hidden). Works in mask pixels, so parts beyond the label survive.
 */
export const rasterizeVectorMask = async (el: LabelElement): Promise<LayerMask | null> => {
  if (!el.vectorMask) return null;
  const { pxWidth, pxHeight } = maskPixelSize(maskFrame(el));
  const size = { width: pxWidth, height: pxHeight, pxPerMm: 1 };
  const vector = el.vectorMask.enabled
    ? pathToSelection(el.vectorMask.path, size, { toPx: (p) => ({ x: p.x * pxWidth, y: p.y * pxHeight }) }).data
    : new Uint8ClampedArray(pxWidth * pxHeight).fill(255);
  if (el.mask) {
    const old = await decodeToGray(el.mask.src, pxWidth, pxHeight);
    if (old) return { ...maskFromPixels(intersectPixels(old, vector), pxWidth, pxHeight), enabled: el.mask.enabled };
  }
  return maskFromPixels(vector, pxWidth, pxHeight);
};
