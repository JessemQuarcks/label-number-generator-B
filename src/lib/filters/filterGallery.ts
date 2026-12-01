/**
 * Filter ▸ Filter Gallery: the settings of a stack of effect layers
 * (filterGalleryRender.ts runs them). As in Photoshop, the layers apply bottom to top, each to the
 * result of those beneath it, and a hidden layer is skipped. Beyond
 * Photoshop, each layer has its own opacity and blend mode.
 */
import type { FilterGallerySettings, GalleryEffect, GalleryFilterId, GalleryParams } from "../../types";
import { defaultParams, galleryFilterDef, normalizeParams } from "./galleryCatalog";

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
