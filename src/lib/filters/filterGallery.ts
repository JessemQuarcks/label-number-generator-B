/**
 * Filter ▸ Filter Gallery: the settings, and running a stack of effect
 * layers. As in Photoshop, the layers apply bottom to top, each to the
 * result of those beneath it, and a hidden layer is skipped. Beyond
 * Photoshop, each layer has its own opacity and blend mode.
 */
import type { BlendMode, FilterGallerySettings, GalleryEffect, GalleryFilterId, GalleryParams } from "../../types";
import type { Pixels } from "./noise";
import { blendPixels } from "./blend";
import { defaultParams, galleryFilterDef, normalizeParams } from "./galleryCatalog";
import { hash2, hexRgb, runGalleryFilter } from "./galleryEngine";

/** Effect layers one gallery can hold. */
export const GALLERY_EFFECT_MAX = 16;

/** The filter a first-ever Filter Gallery opens on: the first in Photoshop's list. */
export const FIRST_GALLERY_FILTER: GalleryFilterId = "coloredPencil";

let counter = 0;
export const effectId = () => {
  counter = (counter + 1) % 0x7fffffff;
  return `fx${Date.now().toString(36)}${counter.toString(36)}`;
};

export const newGalleryEffect = (filter: GalleryFilterId, params?: GalleryParams): GalleryEffect => ({
  id: effectId(),
  filter,
  params: params ? normalizeParams(filter, params) : defaultParams(filter),
  visible: true,
  opacity: 100,
  blendMode: "normal",
});

export const defaultFilterGallery = (seed = 1, foreground = "#000000", background = "#ffffff", filter: GalleryFilterId = FIRST_GALLERY_FILTER): FilterGallerySettings => ({
  kind: "filterGallery",
  effects: [newGalleryEffect(filter)],
  foreground,
  background,
  seed,
});

/** The layers that will apply, bottom to top. */
export const visibleEffects = (s: FilterGallerySettings) => s.effects.filter((e) => e.visible);

/** "Watercolor + Grain" — the layers that apply, bottom first. */
export const filterGalleryLabel = (s: FilterGallerySettings): string => {
  const on = visibleEffects(s);
  if (!on.length) return "No visible effect layers";
  return on.map((e) => galleryFilterDef(e.filter).label + (e.opacity < 100 ? ` ${e.opacity} %` : "")).join(" + ");
};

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
  s.effects.forEach((e, i) => {
    if (!e.visible || e.opacity <= 0) return;
    const out = runGalleryFilter(cur, e.filter, e.params, { k: pxScale, pad, seed: effectSeed(s, e), fg, bg });
    cur = e.blendMode === "normal" && e.opacity >= 100 ? out : blendPixels(cur, out, e.blendMode as BlendMode, e.opacity, s.seed + i + 1);
  });
  return cur;
};
