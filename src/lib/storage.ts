import { normalizeAdjustment, normalizeGlobalLight, normalizeLayerStyle } from "./styleStorage";
import type {
  AppState,
  Border,
  CustomFont,
  EffectKind,
  GenerativeInfo,
  GenerativeKind,
  LayerMask,
  ImageCrop,
  LabelDesign,
  LabelElement,
  LayerEffect,
  LayerColorTag,
  LayerGroup,
  PrintData,
  PrintSettings,
  Typography,
} from "../types";
import { DEFAULT_BORDER, DEFAULT_PRINT, DEFAULT_TYPOGRAPHY } from "./defaults";
import { MAX_CELL_LENGTH, MAX_DATA_COLUMNS } from "./printData";
import {
  asBoolean,
  asCssValue,
  asEnum,
  asFontFamily,
  asFontSrc,
  asImageSrc,
  asInteger,
  asNonNegative,
  asNumber,
  asPositive,
  asString,
  isRecord,
} from "./sanitize";
import { newId } from "./units";
import { isCropped, MIN_CROP_FRACTION } from "./imageEdit";
import { EFFECT_DEFS, effectDef, migrateAdjustments } from "./effects";
import { SHAPE_KINDS } from "./shapes";
import { RASTER_MAX_PX } from "./raster";
import { canonicalize } from "./layers";
import { isMaskSrc, MASK_MAX_PX } from "./masks";
import { hasDistort, isFlatGrid, WARP_STYLES } from "./transform";
import type { Warp, WarpStyle } from "../types";
import type { FilterSettings, ReduceNoiseChannel, SmartFilter, SmartObjectSource } from "../types";
import { BLEND_MODES } from "./layerStyle";
import { DEFAULT_KERNEL, FILTER_DEFS } from "./filters";
import { BLUR_SHAPES } from "./filters/blur";
import { DISPLACE_MAP_MAX, DISPLACE_PRESETS, isDisplaceMapImage, shearPoints } from "./filters/distort";
import type { DisplaceMapImage } from "../types";
import { defaultBlurGallery, GALLERY_LIMITS, pinId } from "./filters/blurGallery";
import type { BlurGallerySettings, GalleryPoint } from "../types";
import { pruneSources } from "./smartObjects";
import { normalizeCameraRaw } from "./cameraRawStorage";
import { normalizeLiquify } from "./liquifyStorage";
import { normalizeVanishingPoint } from "./vanishingPointStorage";
import { normalizePerspectiveWarp, normalizePuppetWarp } from "./warpStorage";
import type { ColorMode, FilterGallerySettings, GalleryEffect } from "../types";
import { isGalleryFilterId, normalizeParams } from "./filters/galleryCatalog";
import { effectId, GALLERY_EFFECT_MAX } from "./filters/filterGallery";
import { COLOR_MODELS } from "./colorMode";
import { normalizeGuides } from "./guides";
import { normalizeDesignPaths, normalizeVectorMask, normalizeVectorPath } from "./paths/normalize";

export const STORAGE_KEY = "label-number-generator:state:v1";

/** Marks a project file (see project/format.ts). Here so Import can recognise one without a cycle. */
export const PROJECT_FORMAT = "label-studio-project";

/** Hard bounds — a label larger than this is almost certainly a bad import. */
export const MIN_SIZE_MM = 1;
export const MAX_SIZE_MM = 2000;
export const MAX_COUNT = 5000;
export const MAX_ELEMENTS = 200;
export const MAX_DESIGNS = 100;
export const MAX_FONTS = 12;
export const MAX_GROUPS = 100;
export const MAX_EFFECTS = 20;
export const MAX_SMART_OBJECTS = 100;
export const MAX_SMART_FILTERS = 20;

const BORDER_STYLES = [
  "none",
  "solid",
  "dashed",
  "dotted",
  "double",
  "groove",
  "ridge",
] as const;
const ALIGNS = ["left", "center", "right", "justify"] as const;
const V_ALIGNS = ["top", "middle", "bottom"] as const;
const TRANSFORMS = ["none", "uppercase", "lowercase", "capitalize"] as const;
const FITS = ["contain", "cover", "fill"] as const;
const UNITS = ["mm", "cm"] as const;

const normalizeBorder = (value: unknown, fallback: Border = DEFAULT_BORDER): Border => {
  if (!isRecord(value)) return { ...fallback };
  return {
    style: asEnum(value.style, BORDER_STYLES, fallback.style),
    width: Math.min(asNonNegative(value.width, fallback.width), 100),
    color: asCssValue(value.color, fallback.color),
    radius: Math.min(asNonNegative(value.radius, fallback.radius), MAX_SIZE_MM),
  };
};

/** Snap an arbitrary number to the nearest CSS font weight step (100–900). */
const normalizeWeight = (value: unknown): number => {
  const n = asNumber(value, DEFAULT_TYPOGRAPHY.fontWeight);
  const snapped = Math.round(n / 100) * 100;
  return Math.min(Math.max(snapped, 100), 900);
};

const normalizeTypography = (value: unknown): Typography => {
  if (!isRecord(value)) return { ...DEFAULT_TYPOGRAPHY };
  return {
    fontFamily: asCssValue(value.fontFamily, DEFAULT_TYPOGRAPHY.fontFamily, 200),
    fontSize: Math.min(asPositive(value.fontSize, DEFAULT_TYPOGRAPHY.fontSize), 400),
    fontWeight: normalizeWeight(value.fontWeight),
    italic: asBoolean(value.italic, DEFAULT_TYPOGRAPHY.italic),
    underline: asBoolean(value.underline, DEFAULT_TYPOGRAPHY.underline),
    color: asCssValue(value.color, DEFAULT_TYPOGRAPHY.color),
    align: asEnum(value.align, ALIGNS, DEFAULT_TYPOGRAPHY.align),
    verticalAlign: asEnum(value.verticalAlign, V_ALIGNS, DEFAULT_TYPOGRAPHY.verticalAlign),
    letterSpacing: Math.min(
      Math.max(asNumber(value.letterSpacing, DEFAULT_TYPOGRAPHY.letterSpacing), -50),
      100
    ),
    lineHeight: Math.min(asPositive(value.lineHeight, DEFAULT_TYPOGRAPHY.lineHeight), 10),
    textTransform: asEnum(value.textTransform, TRANSFORMS, DEFAULT_TYPOGRAPHY.textTransform),
  };
};

/**
 * A crop is four fractions of the full frame. Anything that would leave less
 * than a sliver visible is rejected outright rather than rendering nothing.
 */
const normalizeCrop = (value: unknown): ImageCrop | undefined => {
  if (!isRecord(value)) return undefined;
  const inset = (n: unknown) => Math.min(Math.max(asNumber(n, 0), 0), 1);
  const crop = {
    left: inset(value.left),
    top: inset(value.top),
    right: inset(value.right),
    bottom: inset(value.bottom),
  };
  if (1 - crop.left - crop.right < MIN_CROP_FRACTION) return undefined;
  if (1 - crop.top - crop.bottom < MIN_CROP_FRACTION) return undefined;
  return isCropped(crop) ? crop : undefined;
};

const EFFECT_KINDS = EFFECT_DEFS.map((d) => d.kind) as EffectKind[];

const normalizeEffect = (value: unknown): LayerEffect | null => {
  if (!isRecord(value)) return null;
  const kind = asEnum(value.kind, EFFECT_KINDS, "brightness");
  if (value.kind !== kind) return null;
  const def = effectDef(kind);
  const effect: LayerEffect = {
    id: asString(value.id, newId(), 100) || newId(),
    kind,
    enabled: asBoolean(value.enabled, true),
    amount: Math.min(Math.max(asNumber(value.amount, def.initial), def.min), def.max),
  };
  if (kind === "dropShadow" || kind === "glow") {
    effect.offsetX = Math.min(Math.max(asNumber(value.offsetX, 0), -50), 50);
    effect.offsetY = Math.min(Math.max(asNumber(value.offsetY, 0), -50), 50);
    effect.radius = Math.min(asNonNegative(value.radius, 1), 50);
    const color = typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color) ? value.color : "#000000";
    effect.color = color;
  }
  return effect;
};

/**
 * The effect stack. Designs saved before stacks carry one `adjust` object
 * instead; it is converted so they keep their look.
 */
const normalizeEffects = (value: Record<string, unknown>): { effects?: LayerEffect[]; opacity?: number } => {
  if (Array.isArray(value.effects)) {
    const effects = value.effects
      .slice(0, MAX_EFFECTS)
      .map(normalizeEffect)
      .filter((e): e is LayerEffect => e !== null);
    return effects.length ? { effects } : {};
  }
  if (isRecord(value.adjust)) {
    const migrated = migrateAdjustments(value.adjust);
    return {
      ...(migrated.effects.length ? { effects: migrated.effects } : {}),
      ...(migrated.opacity !== undefined ? { opacity: Math.min(Math.max(migrated.opacity, 0), 100) } : {}),
    };
  }
  return {};
};

/** A layer mask is only kept if it is an embedded PNG of sane size. */
const normalizeMask = (value: unknown): LayerMask | undefined => {
  if (!isRecord(value) || !isMaskSrc(value.src)) return undefined;
  return {
    src: value.src.trim(),
    pxWidth: Math.min(Math.max(asInteger(value.pxWidth, 1, 1), 1), MASK_MAX_PX),
    pxHeight: Math.min(Math.max(asInteger(value.pxHeight, 1, 1), 1), MASK_MAX_PX),
    enabled: asBoolean(value.enabled, true),
  };
};

const GENERATIVE_KINDS: GenerativeKind[] = ["fill", "replace", "remove", "expand", "generate", "similar", "edit"];

const normalizeGenerative = (value: unknown): GenerativeInfo | undefined => {
  if (!isRecord(value)) return undefined;
  const kind = asEnum(value.kind, GENERATIVE_KINDS, "fill");
  if (value.kind !== kind) return undefined;
  const model = asString(value.model, "", 100);
  const seed = asNumber(value.seed, Number.NaN);
  return {
    kind,
    prompt: asString(value.prompt, "", 1000),
    ...(model ? { model } : {}),
    ...(Number.isInteger(seed) && seed >= 0 ? { seed } : {}),
  };
};

const COLOR_TAGS = ["red", "orange", "yellow", "green", "blue", "violet", "gray"] as const;
const colorTagOf = (value: unknown): { colorTag?: LayerColorTag } =>
  COLOR_TAGS.includes(value as LayerColorTag) ? { colorTag: value as LayerColorTag } : {};

const normalizeGroup = (value: unknown): LayerGroup | null => {
  if (!isRecord(value)) return null;
  const id = asString(value.id, "", 100);
  if (!id) return null;
  const parentId = asString(value.parentId, "", 100);
  return {
    id,
    name: asString(value.name, "Group", 120) || "Group",
    visible: asBoolean(value.visible, true),
    collapsed: asBoolean(value.collapsed, false),
    ...(parentId ? { parentId } : {}),
    ...colorTagOf(value.colorTag),
  };
};

/** A finite fraction of the box, within reason (a corner may be pulled well outside it). */
const asFraction = (v: unknown) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 50;

const normalizeDistort = (value: unknown): number[] | undefined => {
  if (!Array.isArray(value) || value.length !== 8 || !value.every(asFraction)) return undefined;
  const distort = value as number[];
  return hasDistort({ distort }) ? distort.slice() : undefined;
};

const WARP_STYLE_VALUES = WARP_STYLES.map((w) => w.value) as WarpStyle[];

const normalizeWarp = (value: unknown): Warp | undefined => {
  if (!isRecord(value)) return undefined;
  const grid = value.grid;
  if (!Array.isArray(grid) || grid.length !== 32 || !grid.every(asFraction)) return undefined;
  if (isFlatGrid(grid as number[])) return undefined;
  return {
    style: asEnum(value.style, WARP_STYLE_VALUES, "custom"),
    bend: Math.min(Math.max(asNumber(value.bend, 0), -100), 100),
    grid: (grid as number[]).slice(),
  };
};

const within = (v: unknown, fallback: number, lo: number, hi: number) => Math.min(Math.max(asNumber(v, fallback), lo), hi);

const normalizeChannel = (value: unknown): ReduceNoiseChannel => {
  const v = isRecord(value) ? value : {};
  return { strength: Math.round(within(v.strength, 0, 0, 10)), preserveDetails: Math.round(within(v.preserveDetails, 0, 0, 100)) };
};

const FILTER_KINDS = FILTER_DEFS.map((d) => d.kind);
const COLOR_TRIPLES = ["rgb", "hsb", "hsl"] as const;
const DISTORT_EDGES = ["wrap", "repeat"] as const;
const DISPLACE_MAPS = [...DISPLACE_PRESETS.map((p) => p.preset), "image" as const];

/** A picture loaded as Displace's map, if it is whole: its data as long as its size says. */
const normalizeDisplaceImage = (value: unknown): DisplaceMapImage | undefined => {
  if (!isRecord(value) || typeof value.data !== "string") return undefined;
  const whole = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= max ? v : 0);
  const image: DisplaceMapImage = {
    name: typeof value.name === "string" ? value.name.slice(0, 120) : "Map",
    width: whole(value.width, 30000),
    height: whole(value.height, 30000),
    cols: whole(value.cols, DISPLACE_MAP_MAX),
    rows: whole(value.rows, DISPLACE_MAP_MAX),
    data: value.data,
  };
  return image.width && image.height && image.cols && image.rows && isDisplaceMapImage(image) ? image : undefined;
};
const BLUR_SHAPE_KINDS = BLUR_SHAPES.map((b) => b.shape);
const round1 = (v: number) => Math.round(v * 10) / 10;

/* ---------- Blur Gallery ---------- */

/** Pins may sit a little off the layer (Photoshop allows it), but not anywhere. */
const point = (v: Record<string, unknown>): GalleryPoint => ({ x: within(v.x, 0.5, -1, 2), y: within(v.y, 0.5, -1, 2) });
const pinIdOf = (v: Record<string, unknown>) => asString(v.id, "", 40) || pinId();
const size = (v: unknown, fallback: number) => within(v, fallback, 0.001, 4);
const records = (v: unknown, max: number) => (Array.isArray(v) ? v.filter(isRecord).slice(0, max) : []);
const pct = (v: unknown, fallback: number) => Math.round(within(v, fallback, 0, 100));
const gblur = (v: unknown, fallback = 15) => round1(within(v, fallback, GALLERY_LIMITS.blur.min, GALLERY_LIMITS.blur.max));

const normalizeBlurGallery = (value: Record<string, unknown>): BlurGallerySettings => {
  const d = defaultBlurGallery(Math.max(1, asInteger(value.seed, 1, 1) >>> 0));
  const en = isRecord(value.enabled) ? value.enabled : {};
  const path = isRecord(value.path) ? value.path : {};
  const fx = isRecord(value.effects) ? value.effects : {};
  const mo = isRecord(value.motion) ? value.motion : {};
  const nz = isRecord(value.noise) ? value.noise : {};
  return {
    ...d,
    enabled: {
      field: asBoolean(en.field, true),
      iris: asBoolean(en.iris, true),
      tiltShift: asBoolean(en.tiltShift, true),
      path: asBoolean(en.path, true),
      spin: asBoolean(en.spin, true),
    },
    field: records(value.field, GALLERY_LIMITS.pins).map((p) => ({ id: pinIdOf(p), ...point(p), blur: gblur(p.blur) })),
    iris: records(value.iris, GALLERY_LIMITS.pins).map((p) => ({
      id: pinIdOf(p),
      ...point(p),
      blur: gblur(p.blur),
      rx: size(p.rx, 0.22),
      ry: size(p.ry, 0.16),
      rotation: round1(within(p.rotation, 0, -360, 360)),
      roundness: pct(p.roundness, 0),
      feather: pct(p.feather, 45),
      focus: pct(p.focus, 100),
    })),
    tiltShift: records(value.tiltShift, GALLERY_LIMITS.pins).map((p) => ({
      id: pinIdOf(p),
      ...point(p),
      blur: gblur(p.blur),
      angle: round1(within(p.angle, 0, -360, 360)),
      focus: within(p.focus, 0.08, 0, 4),
      feather: within(p.feather, 0.18, 0, 4),
      distortion: Math.round(within(p.distortion, 0, -100, 100)),
      symmetric: asBoolean(p.symmetric, false),
    })),
    paths: records(value.paths, GALLERY_LIMITS.pins)
      .map((p) => ({
        id: pinIdOf(p),
        points: records(p.points, GALLERY_LIMITS.points).map(point),
        startSpeed: Math.round(within(p.startSpeed, 60, GALLERY_LIMITS.endSpeed.min, GALLERY_LIMITS.endSpeed.max)),
        endSpeed: Math.round(within(p.endSpeed, 60, GALLERY_LIMITS.endSpeed.min, GALLERY_LIMITS.endSpeed.max)),
      }))
      .filter((p) => p.points.length >= 2),
    spin: records(value.spin, GALLERY_LIMITS.pins).map((p) => ({
      id: pinIdOf(p),
      ...point(p),
      rx: size(p.rx, 0.18),
      ry: size(p.ry, 0.18),
      rotation: round1(within(p.rotation, 0, -360, 360)),
      angle: Math.round(within(p.angle, 15, 0, 360)),
      feather: pct(p.feather, 12),
    })),
    path: {
      speed: Math.round(within(path.speed, 50, 0, 500)),
      taper: pct(path.taper, 0),
      centered: asBoolean(path.centered, true),
      flash: path.flash === "rearSync" ? "rearSync" : "basic",
    },
    effects: {
      bokeh: pct(fx.bokeh, 0),
      bokehColor: pct(fx.bokehColor, 0),
      lightLow: Math.round(within(fx.lightLow, 191, 0, 255)),
      lightHigh: Math.round(within(fx.lightHigh, 255, 0, 255)),
    },
    motion: {
      strobeStrength: pct(mo.strobeStrength, 0),
      strobeFlashes: Math.round(within(mo.strobeFlashes, 2, 1, 100)),
      strobeDuration: Math.round(within(mo.strobeDuration, 10, 0, 360)),
    },
    noise: {
      type: asEnum(nz.type, ["uniform", "gaussian", "grain"] as const, "gaussian"),
      amount: pct(nz.amount, 0),
      size: pct(nz.size, 25),
      roughness: pct(nz.roughness, 50),
      color: pct(nz.color, 0),
      highlights: pct(nz.highlights, 100),
    },
    highQuality: asBoolean(value.highQuality, false),
  };
};

/* ---------- Filter Gallery ---------- */

const HEX6 = /^#[0-9a-f]{6}$/i;
const hex6 = (v: unknown, fallback: string) => (typeof v === "string" && HEX6.test(v) ? v.toLowerCase() : fallback);

const normalizeFilterGallery = (value: Record<string, unknown>): FilterGallerySettings => {
  const seen = new Set<string>();
  const effects = (Array.isArray(value.effects) ? value.effects : [])
    .filter(isRecord)
    .filter((e) => isGalleryFilterId(e.filter))
    .slice(0, GALLERY_EFFECT_MAX)
    .map((e): GalleryEffect => {
      const filter = e.filter as GalleryEffect["filter"];
      let id = asString(e.id, "", 40);
      if (!id || seen.has(id)) id = effectId();
      seen.add(id);
      return {
        id,
        filter,
        params: normalizeParams(filter, e.params),
        visible: asBoolean(e.visible, true),
        opacity: Math.round(within(e.opacity, 100, 0, 100)),
        blendMode: asEnum(e.blendMode, BLEND_MODES, "normal"),
      };
    });
  return {
    kind: "filterGallery",
    effects,
    foreground: hex6(value.foreground, "#000000"),
    background: hex6(value.background, "#ffffff"),
    seed: Math.max(1, asInteger(value.seed, 1, 1) >>> 0),
  };
};

const COLOR_MODEL_IDS = COLOR_MODELS.map((m) => m.model);

/** Image ▸ Mode; undefined for the default (RGB, 8-bit), so older saves round-trip unchanged. */
const normalizeColorMode = (value: unknown): ColorMode | undefined => {
  if (!isRecord(value)) return undefined;
  const model = asEnum(value.model, COLOR_MODEL_IDS, "rgb");
  const depth = value.depth === 16 ? 16 : 8;
  return model === "rgb" && depth === 8 ? undefined : { model, depth };
};

const normalizeFilterSettings = (value: unknown): FilterSettings | null => {
  if (!isRecord(value)) return null;
  if (typeof value.kind !== "string" || !(FILTER_KINDS as readonly string[]).includes(value.kind)) return null;
  const kind = value.kind as FilterSettings["kind"];
  switch (kind) {
    case "addNoise":
      return {
        kind,
        amount: Math.round(within(value.amount, 12.5, 0.1, 400) * 10) / 10,
        distribution: value.distribution === "gaussian" ? "gaussian" : "uniform",
        monochromatic: asBoolean(value.monochromatic, false),
        seed: Math.max(1, asInteger(value.seed, 1, 1) >>> 0),
      };
    case "despeckle":
      return { kind };
    case "dustScratches":
      return { kind, radius: Math.round(within(value.radius, 1, 1, 500)), threshold: Math.round(within(value.threshold, 0, 0, 255)) };
    case "median":
      return { kind, radius: Math.round(within(value.radius, 1, 1, 500)) };
    case "reduceNoise": {
      const pc = isRecord(value.perChannel) ? value.perChannel : null;
      const perChannel = pc ? { red: normalizeChannel(pc.red), green: normalizeChannel(pc.green), blue: normalizeChannel(pc.blue) } : null;
      const anyChannel = perChannel && [perChannel.red, perChannel.green, perChannel.blue].some((c) => c.strength > 0);
      return {
        kind,
        strength: Math.round(within(value.strength, 6, 0, 10)),
        preserveDetails: Math.round(within(value.preserveDetails, 60, 0, 100)),
        reduceColorNoise: Math.round(within(value.reduceColorNoise, 45, 0, 100)),
        sharpenDetails: Math.round(within(value.sharpenDetails, 25, 0, 100)),
        removeJpegArtifact: asBoolean(value.removeJpegArtifact, false),
        ...(perChannel && anyChannel ? { perChannel } : {}),
      };
    }
    case "convertToAlpha": {
      const transparencyThreshold = Math.round(within(value.transparencyThreshold, 0, 0, 100));
      return {
        kind,
        color: hex6(value.color, "#ffffff"),
        transparencyThreshold,
        opacityThreshold: Math.max(transparencyThreshold, Math.round(within(value.opacityThreshold, 100, 0, 100))),
      };
    }
    case "custom": {
      const given = Array.isArray(value.kernel) && value.kernel.length === DEFAULT_KERNEL.length ? (value.kernel as unknown[]) : null;
      return {
        kind,
        kernel: given ? given.map((w) => Math.round(within(w, 0, -999, 999))) : [...DEFAULT_KERNEL],
        scale: Math.round(within(value.scale, 1, 1, 9999)),
        offset: Math.round(within(value.offset, 0, -9999, 9999)),
      };
    }
    case "highPass":
      return { kind, radius: round1(within(value.radius, 10, 0.1, 1000)) };
    case "hsbHsl":
      return { kind, input: asEnum(value.input, COLOR_TRIPLES, "rgb"), output: asEnum(value.output, COLOR_TRIPLES, "hsb") };
    case "maximum":
    case "minimum":
      return { kind, radius: round1(within(value.radius, 1, 0.2, 500)), preserve: value.preserve === "roundness" ? "roundness" : "squareness" };
    case "offset":
      return {
        kind,
        horizontal: Math.round(within(value.horizontal, 0, -30000, 30000)),
        vertical: Math.round(within(value.vertical, 0, -30000, 30000)),
        undefinedAreas: asEnum(value.undefinedAreas, ["transparent", "repeat", "wrap"] as const, "wrap"),
      };
    case "displace": {
      const image = normalizeDisplaceImage(value.image);
      const map = asEnum(value.map, DISPLACE_MAPS, "clouds");
      return {
        kind,
        horizontalScale: Math.round(within(value.horizontalScale, 10, -999, 999)),
        verticalScale: Math.round(within(value.verticalScale, 10, -999, 999)),
        mapMode: value.mapMode === "tile" ? "tile" : "stretch",
        undefinedAreas: asEnum(value.undefinedAreas, DISTORT_EDGES, "repeat"),
        // A map that can't be read falls back to a built-in one.
        map: map === "image" && !image ? "clouds" : map,
        ...(image ? { image } : {}),
      };
    }
    case "pinch":
      return { kind, amount: Math.round(within(value.amount, 50, -100, 100)) };
    case "polarCoordinates":
      return { kind, mode: value.mode === "polarToRectangular" ? "polarToRectangular" : "rectangularToPolar" };
    case "ripple":
      return { kind, amount: Math.round(within(value.amount, 100, -999, 999)), size: asEnum(value.size, ["small", "medium", "large"] as const, "medium") };
    case "shear":
      return {
        kind,
        points: shearPoints(
          (Array.isArray(value.points) ? value.points : []).filter(
            (p): p is [number, number] => Array.isArray(p) && p.length === 2 && typeof p[0] === "number" && typeof p[1] === "number"
          )
        ),
        undefinedAreas: asEnum(value.undefinedAreas, DISTORT_EDGES, "wrap"),
      };
    case "spherize":
      return {
        kind,
        amount: Math.round(within(value.amount, 100, -100, 100)),
        mode: asEnum(value.mode, ["normal", "horizontal", "vertical"] as const, "normal"),
      };
    case "twirl":
      return { kind, angle: Math.round(within(value.angle, 50, -999, 999)) };
    case "wave": {
      const wavelengthMin = Math.round(within(value.wavelengthMin, 10, 1, 999));
      const amplitudeMin = Math.round(within(value.amplitudeMin, 5, 1, 999));
      return {
        kind,
        generators: Math.round(within(value.generators, 5, 1, 999)),
        wavelengthMin,
        wavelengthMax: Math.max(wavelengthMin, Math.round(within(value.wavelengthMax, 120, 1, 999))),
        amplitudeMin,
        amplitudeMax: Math.max(amplitudeMin, Math.round(within(value.amplitudeMax, 35, 1, 999))),
        scaleH: Math.round(within(value.scaleH, 100, 0, 100)),
        scaleV: Math.round(within(value.scaleV, 100, 0, 100)),
        type: asEnum(value.type, ["sine", "triangle", "square"] as const, "sine"),
        undefinedAreas: asEnum(value.undefinedAreas, DISTORT_EDGES, "repeat"),
        seed: Math.max(1, asInteger(value.seed, 1, 1) >>> 0),
      };
    }
    case "zigzag":
      return {
        kind,
        amount: Math.round(within(value.amount, 10, -100, 100)),
        ridges: Math.round(within(value.ridges, 5, 0, 20)),
        style: asEnum(value.style, ["aroundCenter", "outFromCenter", "pondRipples"] as const, "pondRipples"),
      };
    case "average":
    case "blur":
    case "blurMore":
      return { kind };
    case "boxBlur":
      return { kind, radius: Math.round(within(value.radius, 5, 1, 2000)) };
    case "gaussianBlur":
      return { kind, radius: round1(within(value.radius, 2, 0.1, 1000)) };
    case "lensBlur":
      return {
        kind,
        depthSource: value.depthSource === "transparency" ? "transparency" : "none",
        focalDistance: Math.round(within(value.focalDistance, 0, 0, 255)),
        invertDepth: asBoolean(value.invertDepth, false),
        blades: Math.round(within(value.blades, 6, 3, 8)),
        radius: Math.round(within(value.radius, 15, 0, 100)),
        bladeCurvature: Math.round(within(value.bladeCurvature, 0, 0, 100)),
        rotation: Math.round(within(value.rotation, 0, 0, 360)),
        brightness: Math.round(within(value.brightness, 0, 0, 100)),
        threshold: Math.round(within(value.threshold, 255, 0, 255)),
        noiseAmount: Math.round(within(value.noiseAmount, 0, 0, 100)),
        noiseDistribution: value.noiseDistribution === "gaussian" ? "gaussian" : "uniform",
        noiseMonochromatic: asBoolean(value.noiseMonochromatic, false),
        seed: Math.max(1, asInteger(value.seed, 1, 1) >>> 0),
      };
    case "motionBlur":
      return { kind, angle: Math.round(within(value.angle, 0, -360, 360)), distance: Math.round(within(value.distance, 10, 1, 2000)) };
    case "radialBlur":
      return {
        kind,
        amount: Math.round(within(value.amount, 10, 1, 100)),
        method: value.method === "zoom" ? "zoom" : "spin",
        quality: asEnum(value.quality, ["draft", "good", "best"] as const, "good"),
        centerX: within(value.centerX, 0.5, 0, 1),
        centerY: within(value.centerY, 0.5, 0, 1),
      };
    case "shapeBlur":
      return { kind, radius: Math.round(within(value.radius, 5, 5, 1000)), shape: asEnum(value.shape, BLUR_SHAPE_KINDS, "circle") };
    case "smartBlur":
      return {
        kind,
        radius: round1(within(value.radius, 3, 0.1, 100)),
        threshold: round1(within(value.threshold, 25, 0.1, 100)),
        quality: asEnum(value.quality, ["low", "medium", "high"] as const, "low"),
        mode: asEnum(value.mode, ["normal", "edgeOnly", "overlayEdge"] as const, "normal"),
      };
    case "surfaceBlur":
      return { kind, radius: Math.round(within(value.radius, 5, 1, 100)), threshold: Math.round(within(value.threshold, 15, 2, 255)) };
    case "blurGallery":
      return normalizeBlurGallery(value);
    case "cameraRaw":
      return normalizeCameraRaw(value);
    case "filterGallery":
      return normalizeFilterGallery(value);
    case "liquify":
      return normalizeLiquify(value);
    case "vanishingPoint":
      return normalizeVanishingPoint(value);
    case "puppetWarp":
      return normalizePuppetWarp(value);
    case "perspectiveWarp":
      return normalizePerspectiveWarp(value);
  }
};

const normalizeSmartFilter = (value: unknown): SmartFilter | null => {
  if (!isRecord(value)) return null;
  const settings = normalizeFilterSettings(value.settings);
  if (!settings) return null;
  return {
    id: asString(value.id, newId(), 100) || newId(),
    enabled: asBoolean(value.enabled, true),
    settings,
    blendMode: asEnum(value.blendMode, BLEND_MODES, "normal"),
    opacity: Math.round(within(value.opacity, 100, 0, 100)),
  };
};

const normalizeSource = (value: unknown, depth: number): SmartObjectSource | null => {
  if (!isRecord(value)) return null;
  const id = asString(value.id, "", 100);
  if (!id) return null;
  const elements = Array.isArray(value.elements)
    ? value.elements
        .slice(0, MAX_ELEMENTS)
        .map((e) => normalizeElement(e, depth + 1))
        .filter((e): e is LabelElement => e !== null)
    : [];
  const groups = Array.isArray(value.groups)
    ? value.groups
        .slice(0, MAX_GROUPS)
        .map(normalizeGroup)
        .filter((g): g is LayerGroup => g !== null)
    : [];
  const layers = canonicalize({ elements, groups });
  return {
    id,
    name: asString(value.name, "Smart Object", 120) || "Smart Object",
    width: Math.min(Math.max(asPositive(value.width, 20), 0.1), MAX_SIZE_MM),
    height: Math.min(Math.max(asPositive(value.height, 20), 0.1), MAX_SIZE_MM),
    elements: layers.elements,
    ...(layers.groups.length ? { groups: layers.groups } : {}),
  };
};

const normalizeElement = (value: unknown, depth = 0): LabelElement | null => {
  if (!isRecord(value)) return null;
  const type = asEnum(value.type, ["text", "number", "image", "shape", "raster", "adjustment", "smart"] as const, "text");

  const base = {
    id: asString(value.id, newId(), 100) || newId(),
    name: asString(value.name, "Element", 120),
    x: Math.min(Math.max(asNumber(value.x, 0), -MAX_SIZE_MM), MAX_SIZE_MM),
    y: Math.min(Math.max(asNumber(value.y, 0), -MAX_SIZE_MM), MAX_SIZE_MM),
    width: Math.min(asPositive(value.width, 20), MAX_SIZE_MM),
    height: Math.min(asPositive(value.height, 10), MAX_SIZE_MM),
    rotation: Math.min(Math.max(asNumber(value.rotation, 0), -360), 360),
    visible: asBoolean(value.visible, true),
    ...colorTagOf(value.colorTag),
    ...(typeof value.groupId === "string" && value.groupId ? { groupId: value.groupId.slice(0, 100) } : {}),
    ...(typeof value.opacity === "number" && Number.isFinite(value.opacity) && value.opacity !== 100
      ? { opacity: Math.min(Math.max(value.opacity, 0), 100) }
      : {}),
    ...(() => {
      const mask = normalizeMask(value.mask);
      return mask ? { mask } : {};
    })(),
    ...(() => {
      const layerStyle = normalizeLayerStyle(value.layerStyle);
      return layerStyle ? { layerStyle } : {};
    })(),
    // Transform fields are only written when set, so plain layers round-trip unchanged.
    ...(value.flipX === true ? { flipX: true } : {}),
    ...(value.flipY === true ? { flipY: true } : {}),
    ...(value.lockAspect === true ? { lockAspect: true } : {}),
    ...(() => {
      const distort = normalizeDistort(value.distort);
      return distort ? { distort } : {};
    })(),
    ...(() => {
      const warp = normalizeWarp(value.warp);
      return warp ? { warp } : {};
    })(),
    ...(() => {
      const vectorMask = normalizeVectorMask(value.vectorMask);
      return vectorMask ? { vectorMask } : {};
    })(),
  };

  switch (type) {
    case "text":
      return {
        ...base,
        type: "text",
        text: asString(value.text, "", 5000),
        typography: normalizeTypography(value.typography),
        ...(value.textMode === "point" ? { textMode: "point" as const } : {}),
      };
    case "number":
      return {
        ...base,
        type: "number",
        prefix: asString(value.prefix, "", 40),
        suffix: asString(value.suffix, "", 40),
        padTo: Math.min(asInteger(value.padTo, 3, 0), 12),
        typography: normalizeTypography(value.typography),
      };
    case "image": {
      const crop = normalizeCrop(value.crop);
      const { effects, opacity } = normalizeEffects(value);
      return {
        ...base,
        ...(opacity !== undefined && base.opacity === undefined ? { opacity } : {}),
        type: "image",
        src: asImageSrc(value.src, ""),
        fit: asEnum(value.fit, FITS, "contain"),
        // Optional fields are only written when set, so older saves and the
        // default case round-trip unchanged.
        ...(crop ? { crop } : {}),
        ...(effects ? { effects } : {}),
        ...(() => {
          const generative = normalizeGenerative(value.generative);
          return generative ? { generative } : {};
        })(),
      };
    }
    case "shape": {
      const path = value.shape === "path" ? normalizeVectorPath(value.path) : null;
      // A path shape without a readable outline has nothing to draw: fall back to a rectangle.
      const shape = path ? "path" : asEnum(value.shape, SHAPE_KINDS, "rectangle");
      return {
        ...base,
        type: "shape",
        ...(shape !== "rectangle" ? { shape } : {}),
        ...(path ? { path } : {}),
        ...(typeof value.sides === "number" ? { sides: Math.min(Math.max(Math.round(value.sides), 3), 64) } : {}),
        ...(typeof value.innerRadius === "number"
          ? { innerRadius: Math.min(Math.max(value.innerRadius, 5), 95) }
          : {}),
        fill: asCssValue(value.fill, "#e5e7eb"),
        border: normalizeBorder(value.border, { ...DEFAULT_BORDER, style: "none", width: 0 }),
      };
    }
    case "raster": {
      const src = asImageSrc(value.src, "");
      const { effects } = normalizeEffects(value);
      return {
        ...base,
        type: "raster",
        // Pixel layers only ever hold embedded PNG data, never a URL.
        src: /^data:image\/png;base64,/i.test(src) ? src : "",
        pxWidth: Math.min(Math.max(asInteger(value.pxWidth, 1, 1), 1), RASTER_MAX_PX),
        pxHeight: Math.min(Math.max(asInteger(value.pxHeight, 1, 1), 1), RASTER_MAX_PX),
        ...(effects ? { effects } : {}),
      };
    }
    case "adjustment": {
      const adjustment = normalizeAdjustment(value.adjustment);
      // An adjustment layer of an unknown kind can't be drawn; drop it.
      if (!adjustment) return null;
      return {
        ...base,
        type: "adjustment",
        adjustment,
        ...(value.clip === true ? { clip: true } : {}),
      };
    }
    case "smart": {
      const sourceId = asString(value.sourceId, "", 100);
      if (!sourceId || depth > 16) return null;
      const filters = Array.isArray(value.filters)
        ? value.filters
            .slice(0, MAX_SMART_FILTERS)
            .map(normalizeSmartFilter)
            .filter((f): f is SmartFilter => f !== null)
        : [];
      const filterMask = normalizeMask(value.filterMask);
      return {
        ...base,
        type: "smart",
        sourceId,
        ...(filters.length ? { filters } : {}),
        ...(filters.length && value.filtersEnabled === false ? { filtersEnabled: false } : {}),
        ...(filters.length && filterMask ? { filterMask } : {}),
      };
    }
  }
};

const WEIGHT_PATTERN = /^(normal|bold|[1-9]00( [1-9]00)?)$/;

const normalizeFont = (value: unknown): CustomFont | null => {
  if (!isRecord(value)) return null;
  const src = asFontSrc(value.src, "");
  const family = asFontFamily(value.family, "");
  // A font with no usable file or no name can never resolve, so drop it
  // rather than register a face that silently does nothing.
  if (!src || !family) return null;
  const weight = asString(value.weight, "normal", 20);
  return {
    id: asString(value.id, newId(), 100) || newId(),
    family,
    src,
    weight: WEIGHT_PATTERN.test(weight) ? weight : "normal",
    style: value.style === "italic" ? "italic" : "normal",
  };
};

export const normalizeDesign = (value: unknown): LabelDesign | null => {
  if (!isRecord(value)) return null;
  const elements = Array.isArray(value.elements)
    ? value.elements
        .slice(0, MAX_ELEMENTS)
        .map(normalizeElement)
        .filter((e): e is LabelElement => e !== null)
    : [];
  const fonts = Array.isArray(value.fonts)
    ? value.fonts
        .slice(0, MAX_FONTS)
        .map(normalizeFont)
        .filter((f): f is CustomFont => f !== null)
    : [];
  const rawGroups = Array.isArray(value.groups)
    ? value.groups
        .slice(0, MAX_GROUPS)
        .map(normalizeGroup)
        .filter((g): g is LayerGroup => g !== null)
    : [];
  // Repairs dangling group references, cycles and split groups.
  const layers = canonicalize({ elements, groups: rawGroups });
  const seenSources = new Set<string>();
  const smartObjects = Array.isArray(value.smartObjects)
    ? value.smartObjects
        .slice(0, MAX_SMART_OBJECTS)
        .map((v) => normalizeSource(v, 0))
        .filter((s): s is SmartObjectSource => {
          if (!s || seenSources.has(s.id)) return false;
          seenSources.add(s.id);
          return true;
        })
    : [];

  // Smart objects whose contents are missing can't show anything: drop them.
  const known = new Set(smartObjects.map((s) => s.id));
  const keep = (e: LabelElement) => e.type !== "smart" || known.has(e.sourceId);
  const repaired = canonicalize({ elements: layers.elements.filter(keep), groups: layers.groups });
  const sources = smartObjects.map((s) => (s.elements.every(keep) ? s : { ...s, elements: s.elements.filter(keep) }));

  return pruneSources({
    id: asString(value.id, newId(), 100) || newId(),
    name: asString(value.name, "Imported label", 120) || "Imported label",
    width: Math.min(Math.max(asPositive(value.width, 120), MIN_SIZE_MM), MAX_SIZE_MM),
    height: Math.min(Math.max(asPositive(value.height, 90), MIN_SIZE_MM), MAX_SIZE_MM),
    unit: asEnum(value.unit, UNITS, "mm"),
    background: asCssValue(value.background, "#ffffff"),
    border: normalizeBorder(value.border),
    elements: repaired.elements,
    fonts,
    // Only written when used, so older saves round-trip unchanged.
    ...(repaired.groups.length ? { groups: repaired.groups } : {}),
    ...(sources.length ? { smartObjects: sources } : {}),
    ...(normalizeGlobalLight(value.globalLight) ? { globalLight: normalizeGlobalLight(value.globalLight) } : {}),
    ...(normalizeColorMode(value.colorMode) ? { colorMode: normalizeColorMode(value.colorMode) } : {}),
    ...(normalizeGuides(value.guides).length ? { guides: normalizeGuides(value.guides) } : {}),
    ...(normalizeDesignPaths(value.paths).length ? { paths: normalizeDesignPaths(value.paths) } : {}),
    ...(typeof value.updatedAt === "number" && Number.isFinite(value.updatedAt) && value.updatedAt > 0
      ? { updatedAt: Math.round(value.updatedAt) }
      : {}),
  });
};

/** An open smart object's contents tab: its edits already live on the parent, so it never outlives the session. */
const isContentsTab = (value: unknown) => isRecord(value) && isRecord(value.smartContentOf);

/** A CSV-driven run, or undefined when what was stored cannot drive one. */
const normalizePrintData = (value: unknown): PrintData | undefined => {
  if (!isRecord(value) || !Array.isArray(value.columns) || !Array.isArray(value.rows)) return undefined;
  const designId = asString(value.designId, "", 100);
  const columns = value.columns.slice(0, MAX_DATA_COLUMNS).map((c, i) => asString(c, "", 200) || `Column ${i + 1}`);
  if (!designId || !columns.length) return undefined;
  const rows = value.rows
    .filter(Array.isArray)
    .slice(0, MAX_COUNT)
    .map((row: unknown[]) => columns.map((_, i) => asString(row[i], "", MAX_CELL_LENGTH)));
  if (!rows.length) return undefined;
  const mapping: Record<string, number> = {};
  if (isRecord(value.mapping)) {
    for (const [id, column] of Object.entries(value.mapping).slice(0, 500)) {
      if (id.length <= 100 && Number.isInteger(column) && (column as number) >= 0 && (column as number) < columns.length) {
        mapping[id] = column as number;
      }
    }
  }
  return { fileName: asString(value.fileName, "", 200) || "data.csv", designId, columns, rows, mapping };
};

const normalizePrint = (value: unknown): PrintSettings => {
  if (!isRecord(value)) return { ...DEFAULT_PRINT };
  const data = normalizePrintData(value.data);
  return {
    ...(data ? { data } : {}),
    startNumber: Math.min(asInteger(value.startNumber, DEFAULT_PRINT.startNumber, 0), 10 ** 9),
    count: Math.min(
      Math.max(asInteger(value.count, DEFAULT_PRINT.count, 1), 1),
      MAX_COUNT
    ),
    gap: Math.min(asNonNegative(value.gap, DEFAULT_PRINT.gap), 200),
  };
};

export const normalizeState = (value: unknown): AppState | null => {
  if (!isRecord(value)) return null;
  const rawDesigns = Array.isArray(value.designs) ? value.designs.filter((d) => !isContentsTab(d)) : [];
  const designs = rawDesigns
    .slice(0, MAX_DESIGNS)
    .map(normalizeDesign)
    .filter((d): d is LabelDesign => d !== null);
  if (designs.length === 0) return null;

  const activeId = asString(value.activeId, "", 100);
  return {
    version: 1,
    designs,
    activeId: designs.some((d) => d.id === activeId) ? activeId : designs[0].id,
    print: normalizePrint(value.print),
  };
};

export const loadState = (): AppState | null => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return normalizeState(JSON.parse(raw));
  } catch {
    // Corrupt or unavailable storage: start fresh rather than crashing.
    return null;
  }
};

/**
 * Save to localStorage. Returns false when the browser refuses — usually the
 * storage quota (a few MB), which embedded images and AI results can fill —
 * so the editor can warn before work is lost on reload.
 */
export const saveState = (state: AppState): boolean => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    // Quota exceeded or storage blocked (private mode) — designs stay in memory.
    return false;
  }
};

/**
 * When the state in localStorage was last changed (ms since 1970). Autosave
 * compares it with its own newest version to tell which copy is ahead.
 */
export const REVISION_KEY = "label-number-generator:state-revision:v1";

export const loadRevision = (): number | null => {
  try {
    const n = Number(localStorage.getItem(REVISION_KEY));
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
};

export const saveRevision = (revision: number) => {
  try {
    localStorage.setItem(REVISION_KEY, String(revision));
  } catch {
    // The state itself was saved; a missing stamp only makes autosave look newer.
  }
};

export interface ImportResult {
  designs: LabelDesign[];
  print?: PrintSettings;
}

/**
 * Accepts either a full exported state (`{ version, designs, ... }`), a bare
 * array of designs, or a single design object.
 */
export const parseImport = (text: string): ImportResult => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That file is not valid JSON.");
  }

  if (Array.isArray(parsed)) {
    const designs = parsed
      .filter((d) => !isContentsTab(d))
      .slice(0, MAX_DESIGNS)
      .map(normalizeDesign)
      .filter((d): d is LabelDesign => d !== null);
    if (!designs.length) throw new Error("No usable label designs found in that file.");
    return { designs };
  }

  // A saved project: its designs are imported alongside the ones open (File ▸ Open project replaces them).
  if (isRecord(parsed) && parsed.format === PROJECT_FORMAT && isRecord(parsed.body)) parsed = parsed.body.project;

  if (isRecord(parsed) && Array.isArray(parsed.designs)) {
    const state = normalizeState(parsed);
    if (!state) throw new Error("No usable label designs found in that file.");
    return { designs: state.designs, print: state.print };
  }

  const single = normalizeDesign(parsed);
  if (!single) throw new Error("No usable label designs found in that file.");
  return { designs: [single] };
};

export const exportState = (designs: LabelDesign[], print: PrintSettings): string =>
  JSON.stringify({ version: 1, designs: designs.filter((d) => !d.smartContentOf), print }, null, 2);
