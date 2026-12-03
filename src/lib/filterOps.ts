/**
 * Applying filters to layers, the two ways Photoshop does:
 *
 *  - On a smart object, a filter becomes a *smart filter*: it is stored on
 *    the layer and drawn on top of the untouched contents (see smartRender).
 *  - On a pixel layer or an image, it changes the pixels themselves — only
 *    inside the pixel selection, if there is one. Undo brings them back.
 *
 * Type, shapes and fill layers have no pixels to change: like Photoshop,
 * the editor asks to rasterise them or convert them to a smart object first.
 *
 * Also here: Rasterize, which turns any layer (a smart object, with its
 * smart filters) into a pixel layer.
 */
import type {
  FilterSettings,
  ImageElement,
  LabelDesign,
  LabelElement,
  LayerMask,
  RasterElement,
  SmartFilter,
  SmartObjectElement,
} from "../types";
import type { Pixels } from "./filters";
import { filterReach } from "./filters";
import { padPixels, touchesEdge } from "./filters/blur";
import { runFilters } from "./filters/runner";
import { fullFrame, isCropped } from "./imageEdit";
import { maskFromPixels, maskFrame, maskPixelSize, selectionToMaskPixels } from "./masks";
import { NO_BORDER } from "./defaults";
import { RASTER_MAX_PX, rasterPixelSize } from "./raster";
import type { Selection } from "./selection/mask";
import { isEmptySelection, sampleGray } from "./selection/mask";
import { cropRgba, decodeToRgba, encodeRgbaPng } from "./selection/pixels";
import { isAdjustmentLayer } from "./adjustments";
import { ensureSmartRenders, DOC_PX_PER_MM, rasterizeDesign, smartBleed } from "./smartRender";
import { newId } from "./units";

/** How a filter can reach a layer. */
export type FilterTarget = "smart" | "pixels" | "needsConversion" | "none";

export const filterTarget = (el: LabelElement | null | undefined): FilterTarget => {
  if (!el) return "none";
  if (el.type === "smart") return "smart";
  if (el.type === "raster") return el.src ? "pixels" : "none";
  if (el.type === "image") return el.src ? "pixels" : "none";
  // Adjustment layers have nothing of their own to filter.
  if (isAdjustmentLayer(el)) return "none";
  return "needsConversion";
};

export const newSmartFilter = (settings: FilterSettings): SmartFilter => ({
  id: newId(),
  enabled: true,
  settings,
  blendMode: "normal",
  opacity: 100,
});

/* -------------------------------------------------------------------------
 * Selections
 * ---------------------------------------------------------------------- */

/** A filter mask from the pixel selection, over the smart object's box (Photoshop does this when filtering a selection). */
export const filterMaskFromSelection = (el: SmartObjectElement, sel: Selection | null): LayerMask | null => {
  if (!sel || isEmptySelection(sel)) return null;
  const m = selectionToMaskPixels(sel, el);
  return maskFromPixels(m.data, m.pxWidth, m.pxHeight);
};

/** Where an image's pixels fall in its frame for its fit (frame px). */
const fitBox = (fit: string, frameW: number, frameH: number, natW: number, natH: number) => {
  if (fit === "fill" || !natW || !natH) return { x: 0, y: 0, w: frameW, h: frameH };
  const s = fit === "cover" ? Math.max(frameW / natW, frameH / natH) : Math.min(frameW / natW, frameH / natH);
  return { x: (frameW - natW * s) / 2, y: (frameH - natH * s) / 2, w: natW * s, h: natH * s };
};

/** The selection over a layer's own pixel grid (width × height of its bitmap). */
export const selectionOnPixels = (el: RasterElement | ImageElement, sel: Selection, width: number, height: number): Uint8ClampedArray => {
  if (el.type === "raster") return selectionToMaskPixels(sel, el, { pxWidth: width, pxHeight: height }).data;
  // An image's bitmap sits in its frame by its fit: sample the frame mask through that.
  const frame = maskSize(el);
  const m = selectionToMaskPixels(sel, el, frame);
  const box = fitBox(el.fit, frame.pxWidth, frame.pxHeight, width, height);
  const out = new Uint8ClampedArray(width * height);
  for (let y = 0; y < height; y += 1) {
    const fy = box.y + ((y + 0.5) / height) * box.h - 0.5;
    for (let x = 0; x < width; x += 1) {
      const fx = box.x + ((x + 0.5) / width) * box.w - 0.5;
      out[y * width + x] = Math.round(sampleGray(m.data, frame.pxWidth, frame.pxHeight, fx, fy));
    }
  }
  return out;
};

const maskSize = (el: LabelElement) => maskPixelSize(maskFrame(el));

/* -------------------------------------------------------------------------
 * Destructive filtering
 * ---------------------------------------------------------------------- */

/** Buffer pixels per document pixel for a layer's bitmap. */
export const pxScaleOf = (el: RasterElement | ImageElement, width: number) => {
  const mm = el.type === "image" ? fullFrame(el).width : el.width;
  return width / Math.max(mm * DOC_PX_PER_MM, 1e-6);
};

const isMeshWarp = (s: FilterSettings) => s.kind === "puppetWarp" || s.kind === "perspectiveWarp";

/** A layer whose box can simply be made bigger around its centre: nothing on it is tied to the box's size. */
const canGrow = (el: LabelElement) => !el.mask && !el.distort && !el.warp;

/**
 * How many pixels to add around a pixel layer so a blur can spread past
 * its edge, as a blurred layer does in Photoshop — zero when the filter
 * doesn't spread, nothing is drawn near the edge, or the layer can't grow.
 */
const growthFor = (el: RasterElement | ImageElement, img: { width: number; height: number; data: Uint8ClampedArray }, settings: FilterSettings, pxScale: number) => {
  if (!canGrow(el)) return 0;
  // An image grows only for a warp, which may pull the picture well past its frame — and only where its
  // frame can grow with its pixels: not cropped, and not trimmed to fill the frame.
  if (el.type === "image" && (!isMeshWarp(settings) || isCropped(el.crop) || el.fit === "cover")) return 0;
  const reach = Math.ceil(filterReach(settings, pxScale, img.width, img.height));
  // A blur only spreads past the edge what is drawn near it; a warp's reach is already where its picture lands.
  if (reach <= 0 || (!isMeshWarp(settings) && !touchesEdge(img, reach))) return 0;
  const room = Math.floor((RASTER_MAX_PX - Math.max(img.width, img.height)) / 2);
  return Math.max(0, Math.min(reach, room));
};

/**
 * A picture that was given `pad` px of room on every side, cut back to the
 * layer's own box plus whatever of the room is drawn on.
 */
const trimGrowth = (out: Pixels, pad: number) => {
  const { width: W, height: H, data } = out;
  let x0 = pad;
  let y0 = pad;
  let x1 = W - pad;
  let y1 = H - pad;
  for (let y = 0; y < H; y += 1) {
    const inside = y >= y0 && y < y1;
    for (let x = 0; x < W; x += 1) {
      // Inside the box found so far there is nothing to learn.
      if (inside && x === x0) x = x1;
      if (x >= W) break;
      if (data[(y * W + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y;
      if (y >= y1) y1 = y + 1;
    }
  }
  return { img: x0 === 0 && y0 === 0 && x1 === W && y1 === H ? out : cropRgba(out, x0, y0, x1, y1), left: pad - x0, top: pad - y0, right: x1 - (W - pad), bottom: y1 - (H - pad) };
};

/**
 * Filter a pixel layer or image in place. Returns what changes on the
 * layer — the new picture (a PNG) and, where a blur spread past the edge
 * of a pixel layer, its larger box — or null when its pixels can't be
 * read here.
 */
export const filterLayerPixels = async (
  el: RasterElement | ImageElement,
  settings: FilterSettings,
  sel: Selection | null
): Promise<Partial<RasterElement> | null> => {
  if (!el.src) return null;
  const img = el.type === "raster" ? await decodeToRgba(el.src, el.pxWidth, el.pxHeight) : await decodeToRgba(el.src);
  if (!img) return null;
  const mask = sel && !isEmptySelection(sel) ? selectionOnPixels(el, sel, img.width, img.height) : null;
  const pxScale = pxScaleOf(el, img.width);
  // Inside a selection the result stays inside it; otherwise a blur may need room.
  const pad = mask ? 0 : growthFor(el, img, settings, pxScale);
  const out = await runFilters({
    img: padPixels(img, pad),
    stack: [{ settings, blendMode: "normal", opacity: 100 }],
    mask,
    pxScale,
    pad,
  });
  if (!pad) return { src: encodeRgbaPng(out) };
  // A warp asks for as much room on every side as it needs on its furthest: keep only what it used.
  const grown = isMeshWarp(settings) ? trimGrowth(out, pad) : { img: out, left: pad, top: pad, right: pad, bottom: pad };
  const src = encodeRgbaPng(grown.img);
  // Millimetres per pixel: a pixel layer and a stretched image fill their box; an image fitted inside its frame keeps its shape.
  const fitted = el.type === "image" && el.fit !== "fill" ? Math.min(el.width / img.width, el.height / img.height) : 0;
  const mmX = fitted || el.width / img.width;
  const mmY = fitted || el.height / img.height;
  const box = { x: el.x - grown.left * mmX, y: el.y - grown.top * mmY, width: el.width + (grown.left + grown.right) * mmX, height: el.height + (grown.top + grown.bottom) * mmY };
  if (el.type !== "raster") return { src, ...box };
  return { src, ...box, pxWidth: grown.img.width, pxHeight: grown.img.height };
};

/* -------------------------------------------------------------------------
 * Liquify's backdrop
 * ---------------------------------------------------------------------- */

/**
 * The box a layer's pixels fill squarely — or null where they don't: a layer
 * turned, flipped, distorted or warped on the canvas, or an image fitted
 * inside its frame rather than stretched to it.
 */
const pixelBox = (el: LabelElement): { x: number; y: number; width: number; height: number } | null => {
  if (el.rotation || el.flipX || el.flipY || el.distort || el.warp) return null;
  if (el.type === "smart" || el.type === "raster") return { x: el.x, y: el.y, width: el.width, height: el.height };
  // An image's pixels cover its whole frame, of which a crop shows a part.
  if (el.type === "image" && el.fit === "fill") return fullFrame(el);
  return null;
};

/** Can the design's other layers be drawn over this layer's own pixels (Liquify ▸ Show Backdrop)? */
export const backdropAvailable = (el: LabelElement): boolean => !!pixelBox(el);

/**
 * The design's other layers ("all"), or one of them, as they lie over
 * `el`'s pixels — what Liquify's Show Backdrop draws behind or over the layer.
 */
export const backdropPixels = async (el: LabelElement, design: LabelDesign, number: number, use: string, width: number, height: number): Promise<Pixels | null> => {
  const box = pixelBox(el);
  if (!box) return null;
  const others = design.elements.filter((e) => e.id !== el.id && (use === "all" || e.id === use));
  const around: LabelDesign = {
    ...design,
    id: `backdrop-${el.id}`,
    width: box.width,
    height: box.height,
    background: use === "all" ? design.background : "transparent",
    border: { ...NO_BORDER },
    elements: others.map((e) => ({ ...e, x: e.x - box.x, y: e.y - box.y }) as LabelElement),
  };
  await ensureSmartRenders(around, number);
  return rasterizeDesign(around, { width, height, number });
};

/** The side, in pixels, of the preview square in the filter dialogs. */
export const PREVIEW_SIZE = 168;


/* -------------------------------------------------------------------------
 * Rasterize
 * ---------------------------------------------------------------------- */

/** The layer alone, untransformed, as a design the size of its box plus `margin` mm on every side. */
const isolate = (el: LabelElement, design: LabelDesign, margin = 0): LabelDesign => {
  const bare = {
    ...el,
    x: margin,
    y: margin,
    rotation: 0,
    visible: true,
  } as LabelElement;
  for (const key of ["groupId", "opacity", "mask", "layerStyle", "flipX", "flipY", "distort", "warp"] as const) delete bare[key];
  return {
    ...design,
    id: `raster-${el.id}`,
    width: el.width + 2 * margin,
    height: el.height + 2 * margin,
    background: "transparent",
    border: { ...NO_BORDER },
    elements: [bare],
    groups: undefined,
  };
};

/**
 * Layer ▸ Rasterize: the layer as a pixel layer. Its own look — type, shape,
 * a smart object's contents with its smart filters — becomes pixels at
 * print resolution; its place, transform, opacity, mask and layer style stay
 * on the layer, as in Photoshop.
 */
export const rasterizeLayer = async (el: LabelElement, design: LabelDesign, number = 1): Promise<RasterElement | null> => {
  // A smart object whose blurs spread past its box keeps that spread: the pixel layer is that much bigger.
  const bleed = el.type === "smart" && canGrow(el) ? smartBleed(el) : null;
  const marginX = bleed ? bleed.x * el.width : 0;
  const marginY = bleed ? bleed.y * el.height : 0;
  const margin = Math.max(marginX, marginY);
  const box = { x: el.x - margin, y: el.y - margin, width: el.width + 2 * margin, height: el.height + 2 * margin };
  const { pxWidth, pxHeight } = rasterPixelSize(box.width, box.height);
  const alone = isolate(el, design, margin);
  await ensureSmartRenders(alone, number);
  const px = await rasterizeDesign(alone, { width: pxWidth, height: pxHeight, number });
  if (!px) return null;
  const keep: Partial<LabelElement> = {};
  for (const key of ["groupId", "opacity", "mask", "layerStyle", "flipX", "flipY", "distort", "warp"] as const) {
    if (el[key] !== undefined) (keep as Record<string, unknown>)[key] = el[key];
  }
  return {
    id: el.id,
    name: el.name,
    ...box,
    rotation: el.rotation,
    visible: el.visible,
    ...keep,
    type: "raster",
    src: encodeRgbaPng(px),
    pxWidth,
    pxHeight,
  } as RasterElement;
};
