/**
 * The filter catalogue (Filter ▸ Blur, Filter ▸ Distort, Filter ▸ Noise, Filter ▸ Other): names, defaults, limits and how
 * far each filter reaches. The code that runs filters over pixels is in stack.ts, so
 * that the editor can list and describe filters without loading the engines.
 */
import type { BlendMode, FilterKind, FilterSettings, SmartFilter } from "../../types";
import { BLUR_SHAPES } from "./blur";
import { DISPLACE_PRESETS, rippleReach } from "./distort";
import { defaultBlurGallery, galleryLabel, galleryReach } from "./blurGallery";
import { cameraRawLabel, defaultCameraRaw } from "./cameraRaw";
import { defaultFilterGallery, filterGalleryLabel } from "./filterGallery";
import { defaultLiquify, liquifyLabel } from "./liquify";
import { defaultVanishingPoint, vanishingPointLabel } from "./vanishingPoint";
import { defaultPuppetWarp, puppetLabel, puppetOutset } from "./puppetWarp";
import { defaultPerspectiveWarp, perspectiveLabel, perspectiveOutset } from "./perspectiveWarp";

export type { Pixels } from "./noise";

/**
 * "blurGallery" isn't a submenu of its own: Filter ▸ Blur Gallery lists its five tools (BLUR_GALLERY_TOOLS).
 * "cameraRaw" is Filter ▸ Camera Raw Filter…, an item at the top of the Filter menu.
 * "filterGallery" is Filter ▸ Filter Gallery…, likewise; its 47 filters are
 * listed by folder (Artistic, Brush Strokes, …) from GALLERY_FILTERS.
 * "liquify" and "vanishingPoint" are Filter ▸ Liquify… and Filter ▸ Vanishing Point…, items of their own too.
 * "distort" shares Filter ▸ Distort with the Filter Gallery's folder of that name.
 * "puppetWarp" and "perspectiveWarp" are in the Edit menu, as in Photoshop: on a smart object they are smart filters all the same.
 */
export type FilterGroup = "blur" | "blurGallery" | "cameraRaw" | "filterGallery" | "liquify" | "vanishingPoint" | "puppetWarp" | "perspectiveWarp" | "noise" | "other" | "distort";

export const FILTER_GROUPS: { group: FilterGroup; label: string }[] = [
  { group: "blur", label: "Blur" },
  { group: "distort", label: "Distort" },
  { group: "noise", label: "Noise" },
  { group: "other", label: "Other" },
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
    kind: "liquify",
    label: "Liquify",
    hasDialog: true,
    group: "liquify",
    description:
      "Push, pull, twirl, pucker and bloat any part of the layer with a brush, freeze what must stay, and reshape faces — eyes, nose, mouth, face shape — with sliders.",
  },
  {
    kind: "vanishingPoint",
    label: "Vanishing Point",
    hasDialog: true,
    group: "vanishingPoint",
    description:
      "Draw the perspective planes of a picture — walls, floors, the sides of a box — then clone, paint, move selections and paste pictures on them, in perspective, around corners.",
  },
  {
    kind: "puppetWarp",
    label: "Puppet Warp",
    hasDialog: true,
    group: "puppetWarp",
    description:
      "Drop pins on the layer and drag them: the picture bends between them like a jointed puppet. Pins you don't drag hold their part still; Alt-drag around a pin turns it.",
  },
  {
    kind: "perspectiveWarp",
    label: "Perspective Warp",
    hasDialog: true,
    group: "perspectiveWarp",
    description:
      "Lay planes over the faces of a building or a box, then drag their corners: change the angle it was shot from, or stand its lines upright, each face keeping its own perspective.",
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
  {
    kind: "convertToAlpha",
    label: "Convert to Alpha",
    hasDialog: true,
    group: "other",
    description: "Takes a colour out of the picture: white paper falls away from a scan and leaves the ink, soft edges and all.",
  },
  {
    kind: "custom",
    label: "Custom",
    hasDialog: true,
    group: "other",
    description: "A filter of your own: each pixel becomes the weighted sum of the 5 × 5 pixels around it, divided by Scale, plus Offset.",
  },
  {
    kind: "highPass",
    label: "High Pass",
    hasDialog: true,
    group: "other",
    description: "Keeps edges and fine detail within the radius and turns everything else middle grey. Blend it with Overlay or Soft Light to sharpen.",
  },
  {
    kind: "hsbHsl",
    label: "HSB/HSL",
    hasDialog: true,
    group: "other",
    description: "Rewrites the red, green and blue channels as hue, saturation and brightness (or lightness), or back again.",
  },
  {
    kind: "maximum",
    label: "Maximum",
    hasDialog: true,
    group: "other",
    description: "Each pixel takes the brightest value within the radius: light areas spread and dark ones are choked.",
  },
  {
    kind: "minimum",
    label: "Minimum",
    hasDialog: true,
    group: "other",
    description: "Each pixel takes the darkest value within the radius: dark areas spread and light ones are choked.",
  },
  {
    kind: "offset",
    label: "Offset",
    hasDialog: true,
    group: "other",
    description: "Moves the picture across and down inside its box. Wrap Around brings a tile's seams to the middle, where they can be retouched.",
  },
  {
    kind: "displace",
    label: "Displace",
    hasDialog: true,
    group: "distort",
    description: "Moves each pixel by what a second picture, the displacement map, says there: lighter than middle grey pulls up and left, darker down and right.",
  },
  {
    kind: "pinch",
    label: "Pinch",
    hasDialog: true,
    group: "distort",
    description: "Squeezes the picture towards its centre; a negative amount pushes it outwards.",
  },
  {
    kind: "polarCoordinates",
    label: "Polar Coordinates",
    hasDialog: true,
    group: "distort",
    description: "Wraps the picture round its centre, so its top edge becomes the middle and its bottom edge the rim — or unrolls it again.",
  },
  {
    kind: "ripple",
    label: "Ripple",
    hasDialog: true,
    group: "distort",
    description: "Small waves all over the picture, like ripples on the surface of a pond.",
  },
  {
    kind: "shear",
    label: "Shear",
    hasDialog: true,
    group: "distort",
    description: "Slides each row of the picture sideways along a curve you draw from top to bottom.",
  },
  {
    kind: "spherize",
    label: "Spherize",
    hasDialog: true,
    group: "distort",
    description: "Wraps the picture round a ball, or (negative) presses it into a bowl. Horizontal or vertical only wraps it round a cylinder.",
  },
  {
    kind: "twirl",
    label: "Twirl",
    hasDialog: true,
    group: "distort",
    description: "Turns the picture round its centre, most in the middle and not at all at the edge.",
  },
  {
    kind: "wave",
    label: "Wave",
    hasDialog: true,
    group: "distort",
    description: "Several waves of differing length and height added together, sliding rows sideways and columns up and down.",
  },
  {
    kind: "zigzag",
    label: "ZigZag",
    hasDialog: true,
    group: "distort",
    description: "Rings round the centre, as a stone makes in a pond: the picture turns, or moves in and out, ridge by ridge.",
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

/** Numeric limits of the Filter ▸ Other dialogs' controls, as in Photoshop. */
export const OTHER_LIMITS = {
  highPassRadius: { min: 0.1, max: 1000 },
  morphRadius: { min: 0.2, max: 500 },
  offset: { min: -30000, max: 30000 },
  kernelWeight: { min: -999, max: 999 },
  kernelScale: { min: 1, max: 9999 },
  kernelOffset: { min: -9999, max: 9999 },
} as const;

/** Custom's factory kernel: a light sharpen — the pixel five times over, less its four neighbours. */
export const DEFAULT_KERNEL: readonly number[] = [0, 0, 0, 0, 0, 0, 0, -1, 0, 0, 0, -1, 5, -1, 0, 0, 0, -1, 0, 0, 0, 0, 0, 0, 0];

/** Numeric limits of the Filter ▸ Distort dialogs' controls, as in Photoshop. */
export const DISTORT_LIMITS = {
  displaceScale: { min: -999, max: 999 },
  pinchAmount: { min: -100, max: 100 },
  rippleAmount: { min: -999, max: 999 },
  spherizeAmount: { min: -100, max: 100 },
  twirlAngle: { min: -999, max: 999 },
  waveGenerators: { min: 1, max: 999 },
  waveLength: { min: 1, max: 999 },
  waveScale: { min: 0, max: 100 },
  zigzagAmount: { min: -100, max: 100 },
  zigzagRidges: { min: 0, max: 20 },
} as const;

export const DISTORT_EDGE_LABELS = { wrap: "Wrap Around", repeat: "Repeat Edge Pixels" } as const;
export const POLAR_MODE_LABELS = { rectangularToPolar: "Rectangular to Polar", polarToRectangular: "Polar to Rectangular" } as const;
export const RIPPLE_SIZE_LABELS = { small: "Small", medium: "Medium", large: "Large" } as const;
export const SPHERIZE_MODE_LABELS = { normal: "Normal", horizontal: "Horizontal only", vertical: "Vertical only" } as const;
export const WAVE_TYPE_LABELS = { sine: "Sine", triangle: "Triangle", square: "Square" } as const;
export const ZIGZAG_STYLE_LABELS = { aroundCenter: "Around Center", outFromCenter: "Out From Center", pondRipples: "Pond Ripples" } as const;

const COLOR_TRIPLE_LABELS = { rgb: "RGB", hsb: "HSB", hsl: "HSL" } as const;
const OFFSET_EDGE_LABELS = { transparent: "Set to Transparent", repeat: "Repeat Edge Pixels", wrap: "Wrap Around" } as const;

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
    case "convertToAlpha":
      return { kind, color: "#ffffff", transparencyThreshold: 0, opacityThreshold: 100 };
    case "custom":
      return { kind, kernel: [...DEFAULT_KERNEL], scale: 1, offset: 0 };
    case "highPass":
      return { kind, radius: 10 };
    case "hsbHsl":
      return { kind, input: "rgb", output: "hsb" };
    case "maximum":
    case "minimum":
      return { kind, radius: 1, preserve: "squareness" };
    case "offset":
      return { kind, horizontal: 0, vertical: 0, undefinedAreas: "wrap" };
    case "displace":
      return { kind, horizontalScale: 10, verticalScale: 10, mapMode: "stretch", undefinedAreas: "repeat", map: "clouds" };
    case "pinch":
      return { kind, amount: 50 };
    case "polarCoordinates":
      return { kind, mode: "rectangularToPolar" };
    case "ripple":
      return { kind, amount: 100, size: "medium" };
    case "shear":
      return {
        kind,
        points: [
          [0, 0],
          [0, 1],
        ],
        undefinedAreas: "wrap",
      };
    case "spherize":
      return { kind, amount: 100, mode: "normal" };
    case "twirl":
      return { kind, angle: 50 };
    case "wave":
      return {
        kind,
        generators: 5,
        wavelengthMin: 10,
        wavelengthMax: 120,
        amplitudeMin: 5,
        amplitudeMax: 35,
        scaleH: 100,
        scaleV: 100,
        type: "sine",
        undefinedAreas: "repeat",
        seed: newSeed(),
      };
    case "zigzag":
      return { kind, amount: 10, ridges: 5, style: "pondRipples" };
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
    case "liquify":
      return defaultLiquify();
    case "vanishingPoint":
      return defaultVanishingPoint();
    case "puppetWarp":
      return defaultPuppetWarp();
    case "perspectiveWarp":
      return defaultPerspectiveWarp();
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
    case "convertToAlpha":
      return [
        s.color.toUpperCase(),
        ...(s.transparencyThreshold > 0 ? [`Transparent to ${s.transparencyThreshold} %`] : []),
        ...(s.opacityThreshold < 100 ? [`Opaque from ${s.opacityThreshold} %`] : []),
      ].join(" · ");
    case "custom":
      return [`${s.kernel.filter((w) => w !== 0).length} weights`, `Scale ${s.scale}`, ...(s.offset ? [`Offset ${s.offset}`] : [])].join(" · ");
    case "highPass":
      return `Radius ${s.radius} px`;
    case "hsbHsl":
      return `${COLOR_TRIPLE_LABELS[s.input]} → ${COLOR_TRIPLE_LABELS[s.output]}`;
    case "maximum":
    case "minimum":
      return `Radius ${s.radius} px · ${s.preserve === "roundness" ? "Roundness" : "Squareness"}`;
    case "offset":
      return `${s.horizontal} px right · ${s.vertical} px down · ${OFFSET_EDGE_LABELS[s.undefinedAreas]}`;
    case "displace":
      return [
        `${s.horizontalScale} % across · ${s.verticalScale} % down`,
        s.map === "image" ? (s.image?.name ?? "Map") : (DISPLACE_PRESETS.find((p) => p.preset === s.map)?.label ?? "Map"),
        s.mapMode === "tile" ? "Tile" : "Stretch To Fit",
      ].join(" · ");
    case "pinch":
      return `Amount ${s.amount} %`;
    case "polarCoordinates":
      return POLAR_MODE_LABELS[s.mode];
    case "ripple":
      return `Amount ${s.amount} % · ${RIPPLE_SIZE_LABELS[s.size]}`;
    case "shear":
      return `${s.points.length} points · ${DISTORT_EDGE_LABELS[s.undefinedAreas]}`;
    case "spherize":
      return `Amount ${s.amount} %${s.mode === "normal" ? "" : ` · ${SPHERIZE_MODE_LABELS[s.mode]}`}`;
    case "twirl":
      return `Angle ${s.angle}°`;
    case "wave":
      return `${s.generators} ${s.generators === 1 ? "generator" : "generators"} · ${WAVE_TYPE_LABELS[s.type]} · Wavelength ${s.wavelengthMin}–${s.wavelengthMax} px · Amplitude ${s.amplitudeMin}–${s.amplitudeMax} px`;
    case "zigzag":
      return `Amount ${s.amount} · Ridges ${s.ridges} · ${ZIGZAG_STYLE_LABELS[s.style]}`;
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
    case "liquify":
      return liquifyLabel(s);
    case "vanishingPoint":
      return vanishingPointLabel(s);
    case "puppetWarp":
      return puppetLabel(s);
    case "perspectiveWarp":
      return perspectiveLabel(s);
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
    case "maximum":
      // What is drawn spreads by the radius.
      return s.radius * pxScale;
    case "ripple":
      // The layer's edge ripples too, outwards as well as in.
      return rippleReach(s.amount, s.size) * pxScale;
    case "puppetWarp":
    case "perspectiveWarp": {
      // What the warp pulls past the layer's edge must have somewhere to land.
      const out = warpOutset(s, W, H);
      return Math.max(out.x * W, out.y * H);
    }
    default:
      return 0;
  }
};

const outsets = new WeakMap<object, { x: number; y: number; aspect: number }>();
/** A warp's outset (see puppetOutset, perspectiveOutset), worked out once per settings object. */
const warpOutset = (s: Extract<FilterSettings, { kind: "puppetWarp" | "perspectiveWarp" }>, W: number, H: number) => {
  // The buffer may carry a margin already, so its shape is only roughly the layer's: near enough to tell which plane is nearest.
  const aspect = W > 0 && H > 0 ? W / H : 1;
  const hit = outsets.get(s);
  if (hit && (s.kind === "puppetWarp" || Math.abs(hit.aspect - aspect) < 0.2 * aspect)) return hit;
  const out = { ...(s.kind === "puppetWarp" ? puppetOutset(s) : perspectiveOutset(s, aspect)), aspect };
  outsets.set(s, out);
  return out;
};

/** The most a buffer is grown on each side for blurs to spread into. */
export const BLEED_MAX = 512;

/** The transparent margin (buffer px per side) a stack of filters needs around a W × H buffer. */
export const stackBleed = (stack: { settings: FilterSettings }[], pxScale: number, W: number, H: number): number => {
  let reach = 0;
  for (const f of stack) reach += filterReach(f.settings, pxScale, W, H);
  return reach > 0 ? Math.min(BLEED_MAX, Math.ceil(reach)) : 0;
};

export interface StackEntry {
  settings: FilterSettings;
  blendMode: BlendMode;
  opacity: number;
}

/** The enabled smart filters, in the order they apply. */
export const activeFilters = (filters: SmartFilter[] | undefined, allOn = true): StackEntry[] =>
  allOn ? (filters ?? []).filter((f) => f.enabled) : [];
