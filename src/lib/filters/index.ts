/**
 * The filter catalogue (Filter ▸ Noise) and the code that runs a stack of
 * filters over pixels. Pure — the Web Worker imports it as it is.
 */
import type { BlendMode, FilterKind, FilterSettings, SmartFilter } from "../../types";
import { blendPixels, maskMix } from "./blend";
import type { Pixels } from "./noise";
import { addNoise, despeckle, dustAndScratches, medianFilter, reduceNoise } from "./noise";

export type { Pixels } from "./noise";

export interface FilterDef {
  kind: FilterKind;
  /** As the Layers panel lists it. */
  label: string;
  /** Opens a settings dialog first (menu label ends in "…"). */
  hasDialog: boolean;
  /** Filter ▸ Noise submenu order. */
  group: "noise";
  /** One line for the dialog and tooltips. */
  description: string;
}

export const FILTER_DEFS: FilterDef[] = [
  {
    kind: "addNoise",
    label: "Add Noise",
    hasDialog: true,
    group: "noise",
    description: "Adds random pixels, like film grain. Also hides banding in gradients and makes retouched areas look real.",
  },
  {
    kind: "despeckle",
    label: "Despeckle",
    hasDialog: false,
    group: "noise",
    description: "Blurs everything except edges, removing specks while keeping detail.",
  },
  {
    kind: "dustScratches",
    label: "Dust & Scratches",
    hasDialog: true,
    group: "noise",
    description: "Replaces pixels that differ from their neighbourhood by more than the threshold — dust, specks and scratches.",
  },
  {
    kind: "median",
    label: "Median",
    hasDialog: true,
    group: "noise",
    description: "Replaces each pixel with the median brightness of the pixels within the radius. Removes noise; large radii flatten detail.",
  },
  {
    kind: "reduceNoise",
    label: "Reduce Noise",
    hasDialog: true,
    group: "noise",
    description: "Smooths luminance and colour noise while preserving edges, with optional sharpening and JPEG clean-up.",
  },
];

export const filterDef = (kind: FilterKind): FilterDef => FILTER_DEFS.find((d) => d.kind === kind) ?? FILTER_DEFS[0];

export const filterLabel = (s: FilterSettings | FilterKind) => filterDef(typeof s === "string" ? s : s.kind).label;

/** Numeric limits of each dialog control, as in Photoshop. */
export const FILTER_LIMITS = {
  amount: { min: 0.1, max: 400, step: 0.1 },
  radius: { min: 1, max: 500, step: 1 },
  threshold: { min: 0, max: 255, step: 1 },
  strength: { min: 0, max: 10, step: 1 },
  percent: { min: 0, max: 100, step: 1 },
} as const;

export const newSeed = () => (Math.random() * 0xffffffff) >>> 0 || 1;

/** Photoshop's factory settings for each filter. */
export const defaultSettings = (kind: FilterKind): FilterSettings => {
  switch (kind) {
    case "addNoise":
      return { kind, amount: 12.5, distribution: "uniform", monochromatic: false, seed: newSeed() };
    case "despeckle":
      return { kind };
    case "dustScratches":
      return { kind, radius: 1, threshold: 0 };
    case "median":
      return { kind, radius: 1 };
    case "reduceNoise":
      return { kind, strength: 6, preserveDetails: 60, reduceColorNoise: 45, sharpenDetails: 25, removeJpegArtifact: false };
  }
};

/** A short summary of the settings, for tooltips: "12.5 % · Gaussian · Mono". */
export const settingsSummary = (s: FilterSettings): string => {
  switch (s.kind) {
    case "addNoise":
      return [`${s.amount} %`, s.distribution === "gaussian" ? "Gaussian" : "Uniform", ...(s.monochromatic ? ["Monochromatic"] : [])].join(" · ");
    case "despeckle":
      return "No settings";
    case "dustScratches":
      return `Radius ${s.radius} px · Threshold ${s.threshold}`;
    case "median":
      return `Radius ${s.radius} px`;
    case "reduceNoise":
      return `Strength ${s.strength} · Preserve ${s.preserveDetails} % · Colour ${s.reduceColorNoise} % · Sharpen ${s.sharpenDetails} %${
        s.removeJpegArtifact ? " · JPEG" : ""
      }`;
  }
};

/**
 * Run one filter. `pxScale` is buffer pixels per document pixel, so a radius
 * set in the dialog covers the same distance on paper whatever resolution
 * the layer's pixels have.
 */
export const applyFilter = (img: Pixels, s: FilterSettings, pxScale = 1): Pixels => {
  const px = (v: number) => Math.max(1, Math.round(v * pxScale));
  switch (s.kind) {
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

export interface StackEntry {
  settings: FilterSettings;
  blendMode: BlendMode;
  opacity: number;
}

/** The enabled smart filters, in the order they apply. */
export const activeFilters = (filters: SmartFilter[] | undefined, allOn = true): StackEntry[] =>
  allOn ? (filters ?? []).filter((f) => f.enabled) : [];

/**
 * Apply filters bottom to top. Each result is blended onto the image it
 * was applied to with that filter's blending options; the filter mask then
 * decides where the filtered result shows at all.
 */
export const applyFilterStack = (img: Pixels, stack: StackEntry[], mask: Uint8ClampedArray | null = null, pxScale = 1): Pixels => {
  let cur = img;
  stack.forEach((f, i) => {
    const out = applyFilter(cur, f.settings, pxScale);
    cur = f.blendMode === "normal" && f.opacity >= 100 ? out : blendPixels(cur, out, f.blendMode, f.opacity, i + 1);
  });
  return mask && mask.length === img.width * img.height ? maskMix(img, cur, mask) : cur;
};
