/**
 * Runs the Filter Gallery's effect layers on pixels. The settings are in
 * filterGallery.ts, which the editor loads at startup; this pulls in the 47
 * filters themselves, loaded with the Filter Gallery and in the filter worker.
 */
import type { BlendMode, FilterGallerySettings, GalleryEffect, GalleryFilterId, GalleryParams } from "../../types";
import type { Pixels } from "./noise";
import { blendPixels } from "./blend";
import { hash2, hexRgb, runGalleryFilter } from "./galleryEngine";
import { progressSpan } from "../jobs/progress";

/** A seed of the layer's own, so reordering layers doesn't change their grain. */
const effectSeed = (s: FilterGallerySettings, e: GalleryEffect) => {
  let h = s.seed >>> 0;
  for (let i = 0; i < e.id.length; i += 1) h = Math.floor(hash2(h, e.id.charCodeAt(i), 0x5bd1e995) * 0xffffffff);
  return h || 1;
};

/** One layer alone, on `img` — what its thumbnail shows. */
export const applyGalleryEffect = (
  img: Pixels,
  filter: GalleryFilterId,
  params: GalleryParams,
  s: Pick<FilterGallerySettings, "foreground" | "background" | "seed">,
  pxScale = 1,
  pad = 0
): Pixels => runGalleryFilter(img, filter, params, { k: pxScale, pad, seed: s.seed, fg: hexRgb(s.foreground), bg: hexRgb(s.background) });

/**
 * Run the gallery. `pxScale` is buffer pixels per document pixel; `pad` the
 * margin around the layer (patterns are laid out on the layer itself).
 */
export const filterGallery = (img: Pixels, s: FilterGallerySettings, pxScale = 1, pad = 0): Pixels => {
  let cur = img;
  const fg = hexRgb(s.foreground);
  const bg = hexRgb(s.background);
  // Each effect layer that runs is an equal share of the gallery's progress.
  const total = s.effects.filter((e) => e.visible && e.opacity > 0).length;
  let done = 0;
  s.effects.forEach((e, i) => {
    if (!e.visible || e.opacity <= 0) return;
    cur = progressSpan(done / total, (done + 1) / total, () => {
      const out = runGalleryFilter(cur, e.filter, e.params, { k: pxScale, pad, seed: effectSeed(s, e), fg, bg });
      return e.blendMode === "normal" && e.opacity >= 100 ? out : blendPixels(cur, out, e.blendMode as BlendMode, e.opacity, s.seed + i + 1);
    });
    done += 1;
  });
  return cur;
};
