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
import { applyFilterStack } from "./filters";
import { runFilters } from "./filters/runner";
import { fullFrame } from "./imageEdit";
import { maskFromPixels, maskFrame, maskPixelSize, selectionToMaskPixels } from "./masks";
import { NO_BORDER } from "./defaults";
import { rasterPixelSize } from "./raster";
import type { Selection } from "./selection/mask";
import { isEmptySelection, sampleGray } from "./selection/mask";
import { decodeToRgba, encodeRgbaPng } from "./selection/pixels";
import { isAdjustmentLayer } from "./adjustments";
import { ensureSmartRenders, DOC_PX_PER_MM, rasterizeDesign } from "./smartRender";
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
const selectionOnPixels = (el: RasterElement | ImageElement, sel: Selection, width: number, height: number): Uint8ClampedArray => {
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
const pxScaleOf = (el: RasterElement | ImageElement, width: number) => {
  const mm = el.type === "image" ? fullFrame(el).width : el.width;
  return width / Math.max(mm * DOC_PX_PER_MM, 1e-6);
};

/**
 * Filter a pixel layer or image in place. Returns the new picture (a PNG),
 * or null when its pixels can't be read here.
 */
export const filterLayerPixels = async (
  el: RasterElement | ImageElement,
  settings: FilterSettings,
  sel: Selection | null
): Promise<string | null> => {
  if (!el.src) return null;
  const img = el.type === "raster" ? await decodeToRgba(el.src, el.pxWidth, el.pxHeight) : await decodeToRgba(el.src);
  if (!img) return null;
  const mask = sel && !isEmptySelection(sel) ? selectionOnPixels(el, sel, img.width, img.height) : null;
  const out = await runFilters({
    img,
    stack: [{ settings, blendMode: "normal", opacity: 100 }],
    mask,
    pxScale: pxScaleOf(el, img.width),
  });
  return encodeRgbaPng(out);
};

/** Same, synchronously on given pixels — for tests and previews. */
export const filterPixelsNow = applyFilterStack;

/* -------------------------------------------------------------------------
 * Rasterize
 * ---------------------------------------------------------------------- */

/** The layer alone, at the origin and untransformed, as a design the size of its box. */
const isolate = (el: LabelElement, design: LabelDesign): LabelDesign => {
  const bare = {
    ...el,
    x: 0,
    y: 0,
    rotation: 0,
    visible: true,
  } as LabelElement;
  for (const key of ["groupId", "opacity", "mask", "layerStyle", "flipX", "flipY", "distort", "warp"] as const) delete bare[key];
  return {
    ...design,
    id: `raster-${el.id}`,
    width: el.width,
    height: el.height,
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
  const { pxWidth, pxHeight } = rasterPixelSize(el.width, el.height);
  const alone = isolate(el, design);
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
    x: el.x,
    y: el.y,
    width: el.width,
    height: el.height,
    rotation: el.rotation,
    visible: el.visible,
    ...keep,
    type: "raster",
    src: encodeRgbaPng(px),
    pxWidth,
    pxHeight,
  } as RasterElement;
};
