/**
 * Which layers are under a point of the label, topmost first — for the Move
 * tool's right-click layer picker and for click-to-select.
 */
import type { LabelDesign, LabelElement } from "../types";
import { isEffectivelyVisible } from "./layers";
import { isAdjustmentLayer } from "./adjustments";
import { isRasterDecoded, rasterHit } from "./raster";
import type { Pt } from "./transform";
import { containsPoint } from "./transform";

/** Whether a layer shows anything at `p` (label mm). */
export const layerHit = (el: LabelElement, p: Pt): boolean => {
  // Adjustment layers paint nothing of their own.
  if (isAdjustmentLayer(el)) return false;
  if (el.type === "raster") {
    if (!el.src) return false;
    // Painted pixels decide, once the bitmap is decoded; until then, its box.
    return isRasterDecoded(el) ? rasterHit(el, p.x, p.y) : containsPoint(el, p);
  }
  return containsPoint(el, p);
};

/** Visible layers under `p`, topmost first. */
export const layersAt = (design: LabelDesign, p: Pt): LabelElement[] => {
  const out: LabelElement[] = [];
  for (let i = design.elements.length - 1; i >= 0; i -= 1) {
    const el = design.elements[i];
    if (isEffectivelyVisible(el, design.groups) && layerHit(el, p)) out.push(el);
  }
  return out;
};
