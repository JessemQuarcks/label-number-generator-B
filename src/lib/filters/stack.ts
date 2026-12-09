/**
 * Runs filters over pixels: one filter, or a smart object's whole stack.
 * Pure — the Web Worker imports it as it is. Kept apart from the catalogue
 * (index.ts) because this is what pulls in every filter engine: the editor
 * loads it only where pixels are actually filtered.
 */
import type { FilterSettings } from "../../types";
import { blendPixels, maskMix } from "./blend";
import type { Pixels } from "./noise";
import { addNoise, despeckle, dustAndScratches, medianFilter, reduceNoise } from "./noise";
import {
  averageBlur,
  blurLight,
  blurMore,
  boxBlur,
  gaussianBlur,
  lensBlur,
  motionBlur,
  radialBlur,
  shapeBlur,
  smartBlur,
  surfaceBlur,
} from "./blur";
import { convertToAlpha, customFilter, highPass, hsbHsl, maximum, minimum, offsetFilter } from "./other";
import { displace, pinch, polarCoordinates, ripple, shear, spherize, twirl, wave, zigzag } from "./distort";
import { blurGallery } from "./blurGallery";
import { cameraRaw } from "./cameraRawRender";
import { filterGallery } from "./filterGalleryRender";
import { liquify } from "./liquifyEngine";
import { prepareVanishingPoint, vanishingPoint } from "./vanishingPointRender";
import { puppetWarp } from "./puppetWarpEngine";
import { perspectiveWarp } from "./perspectiveWarpRender";
import type { StackEntry } from "./index";
import { progressSpan } from "../jobs/progress";

export interface FilterContext {
  /** The selection or filter mask the result will be shown through (Average measures only there). */
  mask?: Uint8ClampedArray | null;
  /** Transparent margin (px per side) added around the layer for blurs to spread into. */
  pad?: number;
}

/**
 * Run one filter. `pxScale` is buffer pixels per document pixel, so a radius
 * set in the dialog covers the same distance on paper whatever resolution
 * the layer's pixels have.
 */
export const applyFilter = (img: Pixels, s: FilterSettings, pxScale = 1, ctx: FilterContext = {}): Pixels => {
  const px = (v: number) => Math.max(1, Math.round(v * pxScale));
  switch (s.kind) {
    case "average":
      return averageBlur(img, ctx.mask);
    case "blur":
      return blurLight(img);
    case "blurMore":
      return blurMore(img);
    case "boxBlur":
      return boxBlur(img, px(s.radius));
    case "gaussianBlur":
      return gaussianBlur(img, s.radius * pxScale);
    case "lensBlur":
      return lensBlur(img, { ...s, radius: s.radius * pxScale });
    case "motionBlur":
      return motionBlur(img, s.angle, s.distance * pxScale);
    case "radialBlur": {
      // The centre is placed on the layer itself, not on any margin added around it.
      const pad = ctx.pad ?? 0;
      return radialBlur(img, {
        amount: s.amount,
        method: s.method,
        quality: s.quality,
        cx: pad + s.centerX * (img.width - 2 * pad) - 0.5,
        cy: pad + s.centerY * (img.height - 2 * pad) - 0.5,
      });
    }
    case "shapeBlur":
      return shapeBlur(img, s.radius * pxScale, s.shape);
    case "smartBlur":
      return smartBlur(img, { ...s, radius: s.radius * pxScale });
    case "surfaceBlur":
      return surfaceBlur(img, px(s.radius), s.threshold);
    case "blurGallery":
      // Like Radial Blur's centre, the pins sit on the layer itself, not on any margin added around it.
      return blurGallery(img, s, pxScale, ctx.pad ?? 0);
    case "cameraRaw":
      // Masks, spots and geometry sit on the layer itself, not on any margin added around it.
      return cameraRaw(img, s, pxScale, ctx.pad ?? 0);
    case "filterGallery":
      // Textures, cells and grain are laid out on the layer itself, not on any margin added around it.
      return filterGallery(img, s, pxScale, ctx.pad ?? 0);
    case "liquify":
      // The mesh lies on the layer itself, not on any margin added around it.
      return liquify(img, s, ctx.pad ?? 0);
    case "vanishingPoint":
      return vanishingPoint(img, s, pxScale, ctx.pad ?? 0);
    // The mesh and the planes lie on the layer itself; what a warp pulls past its edge lands in the margin.
    case "puppetWarp":
      return puppetWarp(img, s, ctx.pad ?? 0);
    case "perspectiveWarp":
      return perspectiveWarp(img, s, ctx.pad ?? 0);
    case "convertToAlpha":
      return convertToAlpha(img, s);
    case "custom":
      return customFilter(img, s.kernel, s.scale, s.offset);
    case "highPass":
      return highPass(img, s.radius * pxScale);
    case "hsbHsl":
      return hsbHsl(img, s.input, s.output);
    case "maximum":
      return maximum(img, s.radius * pxScale, s.preserve);
    case "minimum":
      return minimum(img, s.radius * pxScale, s.preserve);
    case "offset":
      // The picture moves inside the layer's own box, not the margin added around it.
      return offsetFilter(img, s.horizontal * pxScale, s.vertical * pxScale, s.undefinedAreas, ctx.pad ?? 0);
    // Distortions bend the picture inside the layer's own box, about its centre, not the margin added around it.
    case "displace":
      return displace(img, { ...s, scale: pxScale }, ctx.pad ?? 0);
    case "pinch":
      return pinch(img, s.amount, ctx.pad ?? 0);
    case "polarCoordinates":
      return polarCoordinates(img, s.mode, ctx.pad ?? 0);
    case "ripple":
      return ripple(img, s.amount, s.size, pxScale, ctx.pad ?? 0);
    case "shear":
      return shear(img, s.points, s.undefinedAreas, ctx.pad ?? 0);
    case "spherize":
      return spherize(img, s.amount, s.mode, ctx.pad ?? 0);
    case "twirl":
      return twirl(img, s.angle, ctx.pad ?? 0);
    case "wave":
      return wave(img, { ...s, scale: pxScale }, ctx.pad ?? 0);
    case "zigzag":
      return zigzag(img, s.amount, s.ridges, s.style, ctx.pad ?? 0);
    case "addNoise":
      return addNoise(img, s);
    case "despeckle":
      return despeckle(img);
    case "dustScratches":
      return dustAndScratches(img, px(s.radius), s.threshold);
    case "median":
      return medianFilter(img, px(s.radius));
    case "reduceNoise":
      // Scaled so a high-resolution layer is smoothed over the same distance.
      return reduceNoise(img, { ...s, scale: pxScale });
  }
};

const fullMask = (img: Pixels, mask: Uint8ClampedArray | null) => (mask && mask.length === img.width * img.height ? mask : null);

/** One filter of a stack, blended onto the picture it was applied to. Its progress fills its share of the stack's. */
const stackStep = (cur: Pixels, f: StackEntry, i: number, n: number, pxScale: number, ctx: FilterContext): Pixels =>
  progressSpan(i / n, (i + 1) / n, () => {
    const out = applyFilter(cur, f.settings, pxScale, ctx);
    return f.blendMode === "normal" && f.opacity >= 100 ? out : blendPixels(cur, out, f.blendMode, f.opacity, i + 1);
  });

/**
 * Apply filters bottom to top. Each result is blended onto the image it
 * was applied to with that filter's blending options; the filter mask then
 * decides where the filtered result shows at all.
 */
export const applyFilterStack = (
  img: Pixels,
  stack: StackEntry[],
  mask: Uint8ClampedArray | null = null,
  pxScale = 1,
  pad = 0
): Pixels => {
  let cur = img;
  const m = fullMask(img, mask);
  const ctx: FilterContext = { mask: m, pad };
  stack.forEach((f, i) => {
    cur = stackStep(cur, f, i, stack.length, pxScale, ctx);
  });
  return m ? maskMix(img, cur, m) : cur;
};

/**
 * The same, pausing before each filter: `between` may wait (so a worker can
 * hear that the job was cancelled) and may throw to stop the stack there.
 * The pixels are exactly `applyFilterStack`'s.
 */
export const applyFilterStackSteps = async (
  img: Pixels,
  stack: StackEntry[],
  mask: Uint8ClampedArray | null,
  pxScale: number,
  pad: number,
  between: () => Promise<void>
): Promise<Pixels> => {
  let cur = img;
  const m = fullMask(img, mask);
  const ctx: FilterContext = { mask: m, pad };
  for (let i = 0; i < stack.length; i += 1) {
    if (i > 0) await between();
    cur = stackStep(cur, stack[i], i, stack.length, pxScale, ctx);
  }
  return m ? maskMix(img, cur, m) : cur;
};

/**
 * What a stack needs before it can run that can't be had on the spot: the
 * pictures pasted into Vanishing Point are saved as files (data: URLs) and
 * decoding one takes a moment. Call this, wait, then run the stack.
 */
export const prepareFilterStack = async (stack: StackEntry[]): Promise<void> => {
  for (const f of stack) if (f.settings.kind === "vanishingPoint") await prepareVanishingPoint(f.settings);
};
