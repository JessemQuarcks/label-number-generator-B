/**
 * What the retouching tools read: the target's own pixels (Current Layer),
 * or the label as it looks, from the target down (Current & Below) or every
 * visible layer (All Layers). Either way a canvas plus the map from its
 * pixels to label mm, so it can be laid over any target — a pixel layer,
 * rotated or not, or a layer mask.
 */
import type { LabelDesign } from "../../types";
import type { PaintTarget } from "../../components/Canvas";
import type { Rgba } from "../fill/blend";
import type { Bounds, Grid } from "../fill/engine";
import { gridOf } from "../fill/engine";
import { composeCanvas } from "../selection/compose";
import { context2d, loadImage, makeCanvas } from "../selection/pixels";
import { targetGrid } from "../paths/paint";
import type { Affine } from "./clone";
import { applyAffine, invertAffine, multiplyAffine, scaleAffine, translateAffine } from "./clone";
import type { RetouchSample } from "./settings";

export interface SourceImage {
  canvas: HTMLCanvasElement;
  /** Source px → label mm. */
  toLabel: Affine;
}

/** Longest side of a rendered label used as a source, px. */
const COMPOSITE_MAX_PX = 4096;

/** The target's current pixels on a canvas (a mask without pixels is white). */
export const targetCanvas = async (target: PaintTarget): Promise<HTMLCanvasElement | null> => {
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
  return canvas;
};

export interface SourceOptions {
  sample: RetouchSample;
  /** Leave adjustment layers out of a composite sample. */
  ignoreAdjustments: boolean;
  /** Serial number shown by number layers. */
  number: number;
  /** Only this part of the label (mm) is needed. Defaults to all of it. */
  rect?: { x: number; y: number; width: number; height: number };
}

/** The source to sample from. Resolves null where there is no 2D canvas. */
export const sourceImage = async (design: LabelDesign, target: PaintTarget, o: SourceOptions): Promise<SourceImage | null> => {
  const grid = gridOf(target);
  if (o.sample === "current") {
    const canvas = await targetCanvas(target);
    return canvas ? { canvas, toLabel: grid.toLabel } : null;
  }
  const index = design.elements.findIndex((e) => e.id === target.element.id);
  const rect = o.rect ?? { x: 0, y: 0, width: design.width, height: design.height };
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(design.width, rect.x + rect.width);
  const y1 = Math.min(design.height, rect.y + rect.height);
  if (x1 <= x0 || y1 <= y0) return null;
  // The target's own resolution, within reason.
  const perMm = Math.min(Math.hypot(grid.toPx.a, grid.toPx.b), COMPOSITE_MAX_PX / Math.max(x1 - x0, y1 - y0));
  const canvas = await composeCanvas(design, {
    rect: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    pxPerMm: perMm,
    number: o.number,
    background: true,
    include: (el, i) => {
      if (o.ignoreAdjustments && el.type === "adjustment") return false;
      return o.sample === "all" || index < 0 || i <= index;
    },
  });
  if (!canvas) return null;
  const kx = (x1 - x0) / canvas.width;
  const ky = (y1 - y0) / canvas.height;
  return { canvas, toLabel: multiplyAffine(translateAffine(x0, y0), scaleAffine(kx, ky)) };
};

/**
 * `src` drawn into the target's pixel grid through `map` (destination label
 * mm → source label mm; identity when not shifting), over `region` of the
 * target, as RGBA. A mask target gets greys.
 */
export const sourceInGrid = (src: SourceImage, grid: Grid, region: Bounds, map: Affine | null, grey: boolean): Rgba | null => {
  const w = region.x1 - region.x0;
  const h = region.y1 - region.y0;
  if (w <= 0 || h <= 0) return null;
  const canvas = makeCanvas(w, h);
  const ctx = context2d(canvas);
  if (!ctx) return null;
  ctx.setTransform(regionTransform(src, grid, region, map));
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src.canvas, 0, 0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  let data: Uint8ClampedArray;
  try {
    data = ctx.getImageData(0, 0, w, h).data;
  } catch {
    return null;
  }
  if (grey) {
    for (let i = 0; i < data.length; i += 4) {
      const y = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      data[i] = data[i + 1] = data[i + 2] = y;
      // A mask is opaque; transparent source reads as black (hidden).
      data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
};

/**
 * The canvas transform that draws `src` into the target grid (offset by
 * `region`), shifted by `map`: source px → label → (map⁻¹) → target px.
 */
export const regionTransform = (src: SourceImage, grid: Grid, region: Bounds | null, map: Affine | null): DOMMatrix2DInit => {
  // A pixel p of the target shows source pixel  toLabel⁻¹ · map · grid.toLabel · p.
  let m = src.toLabel;
  if (map) m = multiplyAffine(invertAffine(map), m);
  m = multiplyAffine(grid.toPx, m);
  if (region) m = multiplyAffine(translateAffine(-region.x0, -region.y0), m);
  return { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f };
};

/** The label-mm box covering `region` of the target grid, grown by `marginMm`. */
export const regionToLabel = (grid: Grid, region: Bounds, marginMm = 0) => {
  const corners = [
    applyAffine(grid.toLabel, region.x0, region.y0),
    applyAffine(grid.toLabel, region.x1, region.y0),
    applyAffine(grid.toLabel, region.x0, region.y1),
    applyAffine(grid.toLabel, region.x1, region.y1),
  ];
  const x0 = Math.min(...corners.map((p) => p.x)) - marginMm;
  const y0 = Math.min(...corners.map((p) => p.y)) - marginMm;
  const x1 = Math.max(...corners.map((p) => p.x)) + marginMm;
  const y1 = Math.max(...corners.map((p) => p.y)) + marginMm;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
};

/** A copy of `region` of an RGBA image. */
export const cropRgba = (img: Rgba, region: Bounds): Rgba => {
  const w = region.x1 - region.x0;
  const h = region.y1 - region.y0;
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    const from = ((region.y0 + y) * img.width + region.x0) * 4;
    data.set(img.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { width: w, height: h, data };
};

/** A copy of `region` of a one-channel image. */
export const cropGrey = (cov: Uint8ClampedArray, width: number, region: Bounds): Uint8ClampedArray => {
  const w = region.x1 - region.x0;
  const h = region.y1 - region.y0;
  const out = new Uint8ClampedArray(w * h);
  for (let y = 0; y < h; y += 1) {
    const from = (region.y0 + y) * width + region.x0;
    out.set(cov.subarray(from, from + w), y * w);
  }
  return out;
};

/** Write `patch` into `img` at `region`, in place. */
export const pasteRgba = (img: Rgba, patch: Rgba, region: Bounds) => {
  for (let y = 0; y < patch.height; y += 1) {
    const to = ((region.y0 + y) * img.width + region.x0) * 4;
    img.data.set(patch.data.subarray(y * patch.width * 4, (y + 1) * patch.width * 4), to);
  }
};
