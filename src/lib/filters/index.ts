/**
 * The filter catalogue (Filter ▸ Blur, Filter ▸ Noise) and the code that runs a stack of
 * filters over pixels. Pure — the Web Worker imports it as it is.
 */
import type { BlendMode, FilterKind, FilterSettings, SmartFilter } from "../../types";
import { blendPixels, maskMix } from "./blend";
import type { Pixels } from "./noise";
import { addNoise, despeckle, dustAndScratches, medianFilter, reduceNoise } from "./noise";
import {
  averageBlur,
  blurLight,
  blurMore,
  boxBlur,
  BLUR_SHAPES,
  gaussianBlur,
  lensBlur,
  motionBlur,
  radialBlur,
  shapeBlur,
  smartBlur,
  surfaceBlur,
} from "./blur";
import { blurGallery, defaultBlurGallery, galleryLabel, galleryReach } from "./blurGallery";
import { cameraRaw, cameraRawLabel, defaultCameraRaw } from "./cameraRaw";
import { defaultFilterGallery, filterGallery, filterGalleryLabel } from "./filterGallery";

export type { Pixels } from "./noise";

/**
 * "blurGallery" isn't a submenu of its own: Filter ▸ Blur Gallery lists its five tools (BLUR_GALLERY_TOOLS).
 * "cameraRaw" is Filter ▸ Camera Raw Filter…, an item at the top of the Filter menu.
 * "filterGallery" is Filter ▸ Filter Gallery…, likewise; its 47 filters are
 * listed by folder (Artistic, Brush Strokes, …) from GALLERY_FILTERS.
 */
export type FilterGroup = "blur" | "blurGallery" | "cameraRaw" | "filterGallery" | "noise";

export const FILTER_GROUPS: { group: FilterGroup; label: string }[] = [
  { group: "blur", label: "Blur" },
  { group: "noise", label: "Noise" },
];

export interface FilterDef {
  kind: FilterKind;
  /** As the Layers panel lists it. */
  label: string;
  /** Opens a settings dialog first (menu label ends in "…"). */
  hasDialog: boolean;
  /** Which Filter submenu lists it, in catalogue order. */
  group: FilterGroup;
  /** One line for the dialog and tooltips. */
  description: string;
}

export const FILTER_DEFS: FilterDef[] = [
  {
    kind: "average",
    label: "Average",
    hasDialog: false,
    group: "blur",
    description: "Fills the layer, or the selection, with its average colour.",
  },
  {
    kind: "blur",
    label: "Blur",
    hasDialog: false,
    group: "blur",
    description: "Softens hard edges a little by averaging each pixel with its neighbours.",
  },
  {
    kind: "blurMore",
    label: "Blur More",
    hasDialog: false,
    group: "blur",
    description: "Like Blur, three to four times as strong.",
  },
  {
    kind: "boxBlur",
    label: "Box Blur",
    hasDialog: true,
    group: "blur",
    description: "Blurs with the plain average of the square around each pixel. Good for special effects; larger radii blur more.",
  },
  {
    kind: "gaussianBlur",
    label: "Gaussian Blur",
    hasDialog: true,
    group: "blur",
    description: "A smooth, hazy blur weighted by a bell curve. The radius sets how far it reaches.",
  },
  {
    kind: "lensBlur",
    label: "Lens Blur",
    hasDialog: true,
    group: "blur",
    description: "An out-of-focus look in the shape of a camera's iris, with bright highlights and optional depth.",
  },
  {
    kind: "motionBlur",
    label: "Motion Blur",
    hasDialog: true,
    group: "blur",
    description: "Blurs along a straight line at an angle, like a photograph of something moving.",
  },
  {
    kind: "radialBlur",
    label: "Radial Blur",
    hasDialog: true,
    group: "blur",
    description: "Spin blurs around a centre like a turning camera; Zoom blurs outwards from it like a zooming one.",
  },
  {
    kind: "shapeBlur",
    label: "Shape Blur",
    hasDialog: true,
    group: "blur",
    description: "Blurs with a kernel in the form of a shape: every point spreads into that shape.",
  },
  {
    kind: "smartBlur",
    label: "Smart Blur",
    hasDialog: true,
    group: "blur",
    description: "Flattens areas of similar tone and keeps edges exact. Can show the edges it finds.",
  },
  {
    kind: "surfaceBlur",
    label: "Surface Blur",
    hasDialog: true,
    group: "blur",
    description: "Blurs while preserving edges — removes noise and grain from surfaces such as skin.",
  },
  {
    kind: "blurGallery",
    label: "Blur Gallery",
    hasDialog: true,
    group: "blurGallery",
    description:
      "Field, Iris, Tilt-Shift, Path and Spin blurs placed with pins on the layer, with bokeh, strobe and grain — any mix of them in one filter.",
  },
  {
    kind: "cameraRaw",
    label: "Camera Raw Filter",
    hasDialog: true,
    group: "cameraRaw",
    description:
      "Photoshop's photo editor as a filter: profiles, white balance, tone, curves, colour mixing and grading, detail, optics, geometry, effects, masks, healing, red eye and lens blur.",
  },
  {
    kind: "filterGallery",
    label: "Filter Gallery",
    hasDialog: true,
    group: "filterGallery",
    description:
      "Artistic, Brush Strokes, Distort, Sketch, Stylize and Texture effects — browse them on your picture, and stack as many as you like in one filter.",
  },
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

/** Numeric limits of the blur dialogs' controls, as in Photoshop. */
export const BLUR_LIMITS = {
  boxRadius: { min: 1, max: 2000 },
  gaussianRadius: { min: 0.1, max: 1000 },
  lensRadius: { min: 0, max: 100 },
  motionAngle: { min: -360, max: 360 },
  motionDistance: { min: 1, max: 2000 },
  radialAmount: { min: 1, max: 100 },
  shapeRadius: { min: 5, max: 1000 },
  smartRadius: { min: 0.1, max: 100 },
  smartThreshold: { min: 0.1, max: 100 },
  surfaceRadius: { min: 1, max: 100 },
  surfaceThreshold: { min: 2, max: 255 },
} as const;

export const IRIS_SHAPES: { blades: number; label: string }[] = [
  { blades: 3, label: "Triangle (3)" },
  { blades: 4, label: "Square (4)" },
  { blades: 5, label: "Pentagon (5)" },
  { blades: 6, label: "Hexagon (6)" },
  { blades: 7, label: "Heptagon (7)" },
  { blades: 8, label: "Octagon (8)" },
];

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
    case "average":
    case "blur":
    case "blurMore":
      return { kind };
    case "boxBlur":
      return { kind, radius: 5 };
    case "gaussianBlur":
      return { kind, radius: 2 };
    case "lensBlur":
      return {
        kind,
        depthSource: "none",
        focalDistance: 0,
        invertDepth: false,
        blades: 6,
        radius: 15,
        bladeCurvature: 0,
        rotation: 0,
        brightness: 0,
        threshold: 255,
        noiseAmount: 0,
        noiseDistribution: "uniform",
        noiseMonochromatic: false,
        seed: newSeed(),
      };
    case "motionBlur":
      return { kind, angle: 0, distance: 10 };
    case "radialBlur":
      return { kind, amount: 10, method: "spin", quality: "good", centerX: 0.5, centerY: 0.5 };
    case "shapeBlur":
      return { kind, radius: 5, shape: "circle" };
    case "smartBlur":
      return { kind, radius: 3, threshold: 25, quality: "low", mode: "normal" };
    case "surfaceBlur":
      return { kind, radius: 5, threshold: 15 };
    case "blurGallery":
      return defaultBlurGallery(newSeed());
    case "cameraRaw":
      return defaultCameraRaw(newSeed());
    case "filterGallery":
      return defaultFilterGallery(newSeed());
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
    case "average":
    case "blur":
    case "blurMore":
      return "No settings";
    case "boxBlur":
    case "gaussianBlur":
      return `Radius ${s.radius} px`;
    case "lensBlur":
      return [
        `${IRIS_SHAPES.find((i) => i.blades === s.blades)?.label.split(" ")[0] ?? "Iris"} ${s.radius} px`,
        ...(s.brightness > 0 && s.threshold < 255 ? [`Highlights ${s.brightness}`] : []),
        ...(s.depthSource !== "none" ? ["Depth: transparency"] : []),
        ...(s.noiseAmount > 0 ? [`Noise ${s.noiseAmount} %`] : []),
      ].join(" · ");
    case "motionBlur":
      return `${s.angle}° · ${s.distance} px`;
    case "radialBlur":
      return `${s.method === "spin" ? "Spin" : "Zoom"} ${s.amount} · ${s.quality === "draft" ? "Draft" : s.quality === "good" ? "Good" : "Best"}`;
    case "shapeBlur":
      return `${BLUR_SHAPES.find((b) => b.shape === s.shape)?.label ?? "Shape"} · Radius ${s.radius} px`;
    case "smartBlur":
      return `Radius ${s.radius} px · Threshold ${s.threshold}${s.mode === "edgeOnly" ? " · Edge Only" : s.mode === "overlayEdge" ? " · Overlay Edge" : ""}`;
    case "surfaceBlur":
      return `Radius ${s.radius} px · Threshold ${s.threshold}`;
    case "blurGallery":
      return galleryLabel(s);
    case "cameraRaw":
      return cameraRawLabel(s);
    case "filterGallery":
      return filterGalleryLabel(s);
  }
};

/**
 * How far a filter spreads what is drawn past where it was, in buffer
 * pixels — for a W × H buffer at `pxScale` buffer pixels per document
 * pixel. Zero for filters that stay inside the shape.
 */
export const filterReach = (s: FilterSettings, pxScale: number, W: number, H: number): number => {
  switch (s.kind) {
    case "blur":
      return 1;
    case "blurMore":
      return 2;
    case "boxBlur":
    case "shapeBlur":
    case "lensBlur":
      return s.radius * pxScale;
    case "gaussianBlur":
      return s.radius * pxScale * 3;
    case "motionBlur":
      return (s.distance * pxScale) / 2;
    case "radialBlur":
      // Zoom pushes the far edge outwards; Spin swings the corners of a box that isn't square.
      return s.method === "zoom"
        ? (s.amount / 200) * (Math.max(W, H) / 2)
        : Math.min(1, (s.amount * Math.PI) / 360) * (Math.abs(W - H) / 2);
    case "blurGallery":
      return galleryReach(s) * pxScale;
    default:
      return 0;
  }
};

/** The most a buffer is grown on each side for blurs to spread into. */
export const BLEED_MAX = 512;

/** The transparent margin (buffer px per side) a stack of filters needs around a W × H buffer. */
export const stackBleed = (stack: { settings: FilterSettings }[], pxScale: number, W: number, H: number): number => {
  let reach = 0;
  for (const f of stack) reach += filterReach(f.settings, pxScale, W, H);
  return reach > 0 ? Math.min(BLEED_MAX, Math.ceil(reach)) : 0;
};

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
export const applyFilterStack = (
  img: Pixels,
  stack: StackEntry[],
  mask: Uint8ClampedArray | null = null,
  pxScale = 1,
  pad = 0
): Pixels => {
  let cur = img;
  const ctx: FilterContext = { mask: mask && mask.length === img.width * img.height ? mask : null, pad };
  stack.forEach((f, i) => {
    const out = applyFilter(cur, f.settings, pxScale, ctx);
    cur = f.blendMode === "normal" && f.opacity >= 100 ? out : blendPixels(cur, out, f.blendMode, f.opacity, i + 1);
  });
  return mask && mask.length === img.width * img.height ? maskMix(img, cur, mask) : cur;
};
