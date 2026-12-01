/**
 * Loading a Camera Raw Filter's settings from a saved document: every
 * number clamped to its slider's range, every list capped, anything
 * unrecognised replaced by its default — so a hand-edited or damaged file
 * can never feed the engine something it can't render.
 */
import type {
  CameraRawBands,
  CameraRawBrushStroke,
  CameraRawCurvePoint,
  CameraRawEye,
  CameraRawGradeWheel,
  CameraRawHealSpot,
  CameraRawLocal,
  CameraRawMask,
  CameraRawMaskComponent,
  CameraRawMaskMode,
  CameraRawPointColor,
  CameraRawRaster,
  CameraRawSettings,
  GalleryPoint,
} from "../types";
import { asBoolean, asEnum, asInteger, asNumber, asString, isRecord } from "./sanitize";
import { CAMERA_RAW_HUES, CAMERA_RAW_LIMITS as L, CAMERA_RAW_PROFILES, crId, CURVE_LINEAR, defaultCameraRaw, defaultLocal } from "./filters/cameraRaw";

const within = (v: unknown, fallback: number, lo: number, hi: number) => Math.min(Math.max(asNumber(v, fallback), lo), hi);
/** Rounded to the slider's step: whole numbers unless `step` says otherwise. */
const num = (v: unknown, fallback: number, lo: number, hi: number, step = 1) => {
  const x = within(v, fallback, lo, hi);
  // `+ 0` turns −0 into 0, so a value saves and loads the same.
  return (step >= 1 ? Math.round(x) : +(Math.round(x / step) * step).toFixed(4)) + 0;
};
const rec = (v: unknown): Record<string, unknown> => (isRecord(v) ? v : {});
const records = (v: unknown, max: number) => (Array.isArray(v) ? v.filter(isRecord).slice(0, max) : []);
const idOf = (v: Record<string, unknown>, prefix: string) => asString(v.id, "", 40) || crId(prefix);
const signed = (v: unknown, fallback = 0) => num(v, fallback, -100, 100);
const pct = (v: unknown, fallback: number) => num(v, fallback, 0, 100);
/** Pins may sit a little off the layer, but not anywhere. */
const point = (v: Record<string, unknown>): GalleryPoint => ({ x: within(v.x, 0.5, -1, 2), y: within(v.y, 0.5, -1, 2) });
const size = (v: unknown, fallback: number) => within(v, fallback, 0.001, 4);
const deg = (v: unknown) => Math.round(within(v, 0, -360, 360) * 10) / 10;
const byte = (v: unknown, fallback: number) => num(v, fallback, 0, 255);

const bands = (v: unknown, lo = -100, hi = 100): CameraRawBands => {
  const r = rec(v);
  const out = {} as CameraRawBands;
  for (const { key } of CAMERA_RAW_HUES) out[key] = num(r[key], 0, lo, hi);
  return out;
};

/** A point curve: sorted by input, inputs distinct, at least the two ends, at most 16 points. */
const curve = (v: unknown): CameraRawCurvePoint[] => {
  const pts = records(v, 16)
    .map((p) => ({ x: byte(p.x, 0), y: byte(p.y, 0) }))
    .sort((a, b) => a.x - b.x)
    .filter((p, i, a) => i === 0 || p.x !== a[i - 1].x);
  return pts.length >= 2 ? pts : CURVE_LINEAR;
};

const wheel = (v: unknown): CameraRawGradeWheel => {
  const r = rec(v);
  return { hue: num(r.hue, 0, 0, 359), saturation: pct(r.saturation, 0), luminance: signed(r.luminance) };
};

const raster = (v: unknown): CameraRawRaster | null => {
  if (!isRecord(v)) return null;
  const width = asInteger(v.width, 0, 0);
  const height = asInteger(v.height, 0, 0);
  if (width < 1 || height < 1 || width > L.raster || height > L.raster) return null;
  const data = typeof v.data === "string" ? v.data : "";
  // Base64 of width × height bytes; anything else is junk.
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length !== Math.ceil((width * height) / 3) * 4) return null;
  return { width, height, data };
};

const local = (v: unknown): CameraRawLocal => {
  const r = rec(v);
  const c = rec(r.color);
  const d = defaultLocal();
  const out = { ...d } as CameraRawLocal;
  for (const key of Object.keys(d) as (keyof CameraRawLocal)[]) {
    if (key === "color") continue;
    out[key] =
      key === "exposure" ? num(r[key], 0, L.localExposure.min, L.localExposure.max, L.localExposure.step) : key === "hue" ? num(r[key], 0, -180, 180) : signed(r[key]);
  }
  out.color = { hue: num(c.hue, 0, 0, 359), saturation: pct(c.saturation, 0) };
  return out;
};

const stroke = (v: Record<string, unknown>): CameraRawBrushStroke => ({
  points: records(v.points, L.strokePoints).map(point),
  size: size(v.size, 0.04),
  feather: pct(v.feather, 50),
  flow: pct(v.flow, 100),
  density: pct(v.density, 100),
  erase: asBoolean(v.erase, false),
});

const MODES = ["add", "subtract", "intersect"] as const;

const component = (v: Record<string, unknown>): CameraRawMaskComponent | null => {
  const id = idOf(v, "m");
  const mode: CameraRawMaskMode = asEnum(v.mode, MODES, "add");
  const invert = asBoolean(v.invert, false);
  switch (v.kind) {
    case "brush":
      return { id, kind: "brush", mode, invert, strokes: records(v.strokes, L.strokes).map(stroke).filter((s) => s.points.length > 0) };
    case "linear":
      return { id, kind: "linear", mode, invert, x0: within(v.x0, 0.5, -1, 2), y0: within(v.y0, 0.25, -1, 2), x1: within(v.x1, 0.5, -1, 2), y1: within(v.y1, 0.75, -1, 2) };
    case "radial":
      return { id, kind: "radial", mode, invert, ...point(v), rx: size(v.rx, 0.25), ry: size(v.ry, 0.18), rotation: deg(v.rotation), feather: pct(v.feather, 50) };
    case "color":
      return {
        id,
        kind: "color",
        mode,
        invert,
        samples: records(v.samples, L.colorSamples).map((s) => ({ r: byte(s.r, 128), g: byte(s.g, 128), b: byte(s.b, 128) })),
        refine: pct(v.refine, 50),
      };
    case "luminance": {
      const a = pct(v.low, 50);
      const b = pct(v.high, 100);
      return { id, kind: "luminance", mode, invert, low: Math.min(a, b), high: Math.max(a, b), lowFeather: pct(v.lowFeather, 20), highFeather: pct(v.highFeather, 0) };
    }
    case "subject":
    case "sky":
    case "background":
    case "people":
    case "objects": {
      const r = raster(v.raster);
      return r ? { id, kind: v.kind, mode, invert, raster: r } : null;
    }
    default:
      return null;
  }
};

const mask = (v: Record<string, unknown>, i: number): CameraRawMask | null => {
  const components = records(v.components, L.components)
    .map(component)
    .filter((c): c is CameraRawMaskComponent => c !== null);
  if (!components.length) return null;
  return {
    id: idOf(v, "k"),
    name: asString(v.name, `Mask ${i + 1}`, 60) || `Mask ${i + 1}`,
    visible: asBoolean(v.visible, true),
    amount: num(v.amount, 100, L.maskAmount.min, L.maskAmount.max),
    invert: asBoolean(v.invert, false),
    components,
    adjust: local(v.adjust),
  };
};

const pointColor = (v: Record<string, unknown>): CameraRawPointColor => ({
  id: idOf(v, "p"),
  r: byte(v.r, 128),
  g: byte(v.g, 128),
  b: byte(v.b, 128),
  hueShift: signed(v.hueShift),
  satShift: signed(v.satShift),
  lumShift: signed(v.lumShift),
  variance: signed(v.variance),
  hueRange: pct(v.hueRange, 50),
  satRange: pct(v.satRange, 50),
  lumRange: pct(v.lumRange, 50),
});

const heal = (v: Record<string, unknown>): CameraRawHealSpot | null => {
  const points = records(v.points, L.strokePoints).map(point);
  if (!points.length) return null;
  return {
    id: idOf(v, "h"),
    mode: asEnum(v.mode, ["remove", "heal", "clone"] as const, "heal"),
    points,
    size: size(v.size, 0.03),
    feather: pct(v.feather, 50),
    opacity: pct(v.opacity, 100),
    dx: within(v.dx, 0.05, -2, 2),
    dy: within(v.dy, 0, -2, 2),
  };
};

const eye = (v: Record<string, unknown>): CameraRawEye => ({
  id: idOf(v, "e"),
  type: v.type === "pet" ? "pet" : "red",
  ...point(v),
  rx: size(v.rx, 0.02),
  ry: size(v.ry, 0.02),
  pupilSize: pct(v.pupilSize, 50),
  darken: pct(v.darken, 50),
  catchlight: asBoolean(v.catchlight, false),
});

const range = (v: unknown, fallback: [number, number]): [number, number] => {
  const a = Array.isArray(v) ? v : [];
  const lo = pct(a[0], fallback[0]);
  const hi = pct(a[1], fallback[1]);
  return [Math.min(lo, hi), Math.max(lo, hi)];
};

const matrix = (v: unknown): number[] | null => {
  if (!Array.isArray(v) || v.length !== 9) return null;
  const m = v.map((x) => (typeof x === "number" && Number.isFinite(x) ? Math.min(Math.max(x, -1e4), 1e4) : NaN));
  return m.some((x) => Number.isNaN(x)) ? null : m;
};

export const normalizeCameraRaw = (value: Record<string, unknown>): CameraRawSettings => {
  const d = defaultCameraRaw(Math.max(1, asInteger(value.seed, 1, 1) >>> 0));
  const profile = rec(value.profile);
  const b = rec(value.basic);
  const cv = rec(value.curve);
  const par = rec(cv.parametric);
  const splits = Array.isArray(par.splits) ? par.splits : [];
  const mx = rec(value.mixer);
  const gr = rec(value.grading);
  const det = rec(value.detail);
  const sh = rec(det.sharpening);
  const nr = rec(det.noise);
  const cnr = rec(det.color);
  const op = rec(value.optics);
  const ov = rec(op.vignette);
  const df = rec(op.defringe);
  const ge = rec(value.geometry);
  const fx = rec(value.effects);
  const gn = rec(fx.grain);
  const vg = rec(fx.vignette);
  const ca = rec(value.calibration);
  const lb = rec(value.lensBlur);
  const primary = (v: unknown) => ({ hue: signed(rec(v).hue), saturation: signed(rec(v).saturation) });
  // Splits ascend and keep a little room between them, as the curve's dividers do.
  const s0 = num(splits[0], 25, 5, 85);
  const s1 = num(splits[1], 50, s0 + 5, 90);
  const s2 = num(splits[2], 75, s1 + 5, 95);
  const focus = isRecord(lb.focus) ? point(lb.focus) : null;
  return {
    kind: "cameraRaw",
    profile: {
      id: CAMERA_RAW_PROFILES.some((p) => p.id === profile.id) ? (profile.id as string) : d.profile.id,
      amount: num(profile.amount, 100, L.profileAmount.min, L.profileAmount.max),
    },
    treatment: value.treatment === "bw" ? "bw" : "color",
    basic: {
      whiteBalance: asEnum(b.whiteBalance, ["asShot", "auto", "custom"] as const, "asShot"),
      temperature: signed(b.temperature),
      tint: signed(b.tint),
      exposure: num(b.exposure, 0, L.exposure.min, L.exposure.max, L.exposure.step),
      contrast: signed(b.contrast),
      highlights: signed(b.highlights),
      shadows: signed(b.shadows),
      whites: signed(b.whites),
      blacks: signed(b.blacks),
      texture: signed(b.texture),
      clarity: signed(b.clarity),
      dehaze: signed(b.dehaze),
      vibrance: signed(b.vibrance),
      saturation: signed(b.saturation),
    },
    curve: {
      parametric: { highlights: signed(par.highlights), lights: signed(par.lights), darks: signed(par.darks), shadows: signed(par.shadows), splits: [s0, s1, s2] },
      rgb: curve(cv.rgb),
      red: curve(cv.red),
      green: curve(cv.green),
      blue: curve(cv.blue),
      refineSaturation: pct(cv.refineSaturation, 100),
    },
    mixer: { mode: mx.mode === "color" ? "color" : "hsl", hue: bands(mx.hue), saturation: bands(mx.saturation), luminance: bands(mx.luminance), bw: bands(mx.bw) },
    pointColor: records(value.pointColor, L.pointColors).map(pointColor),
    grading: {
      shadows: wheel(gr.shadows),
      midtones: wheel(gr.midtones),
      highlights: wheel(gr.highlights),
      global: wheel(gr.global),
      blending: pct(gr.blending, 50),
      balance: signed(gr.balance),
    },
    detail: {
      sharpening: {
        amount: num(sh.amount, 0, L.sharpenAmount.min, L.sharpenAmount.max),
        radius: num(sh.radius, 1, L.sharpenRadius.min, L.sharpenRadius.max, L.sharpenRadius.step),
        detail: pct(sh.detail, 25),
        masking: pct(sh.masking, 0),
      },
      noise: { luminance: pct(nr.luminance, 0), detail: pct(nr.detail, 50), contrast: pct(nr.contrast, 0) },
      color: { amount: pct(cnr.amount, 0), detail: pct(cnr.detail, 50), smoothness: pct(cnr.smoothness, 50) },
    },
    optics: {
      removeChromaticAberration: asBoolean(op.removeChromaticAberration, false),
      distortion: signed(op.distortion),
      vignette: { amount: signed(ov.amount), midpoint: pct(ov.midpoint, 50) },
      defringe: {
        purpleAmount: num(df.purpleAmount, 0, L.defringeAmount.min, L.defringeAmount.max),
        purpleHue: range(df.purpleHue, [30, 70]),
        greenAmount: num(df.greenAmount, 0, L.defringeAmount.min, L.defringeAmount.max),
        greenHue: range(df.greenHue, [40, 60]),
      },
    },
    geometry: {
      upright: asEnum(ge.upright, ["off", "auto", "level", "vertical", "full", "guided"] as const, "off"),
      guides: records(ge.guides, L.guides).map((g) => ({
        x0: within(g.x0, 0.5, -1, 2),
        y0: within(g.y0, 0.25, -1, 2),
        x1: within(g.x1, 0.5, -1, 2),
        y1: within(g.y1, 0.75, -1, 2),
      })),
      uprightMatrix: ge.upright === "off" ? null : matrix(ge.uprightMatrix),
      vertical: signed(ge.vertical),
      horizontal: signed(ge.horizontal),
      rotate: num(ge.rotate, 0, L.rotate.min, L.rotate.max, L.rotate.step),
      aspect: signed(ge.aspect),
      scale: num(ge.scale, 100, L.scale.min, L.scale.max),
      offsetX: signed(ge.offsetX),
      offsetY: signed(ge.offsetY),
      constrainCrop: asBoolean(ge.constrainCrop, false),
    },
    effects: {
      grain: { amount: pct(gn.amount, 0), size: pct(gn.size, 25), roughness: pct(gn.roughness, 50) },
      vignette: {
        style: asEnum(vg.style, ["highlightPriority", "colorPriority", "paintOverlay"] as const, "highlightPriority"),
        amount: signed(vg.amount),
        midpoint: pct(vg.midpoint, 50),
        roundness: signed(vg.roundness),
        feather: pct(vg.feather, 50),
        highlights: pct(vg.highlights, 0),
      },
    },
    calibration: { shadowsTint: signed(ca.shadowsTint), red: primary(ca.red), green: primary(ca.green), blue: primary(ca.blue) },
    masks: records(value.masks, L.masks)
      .map(mask)
      .filter((m): m is CameraRawMask => m !== null),
    healing: records(value.healing, L.healing)
      .map(heal)
      .filter((h): h is CameraRawHealSpot => h !== null),
    redEye: records(value.redEye, L.eyes).map(eye),
    lensBlur: {
      enabled: asBoolean(lb.enabled, false),
      amount: pct(lb.amount, 50),
      bokeh: asEnum(lb.bokeh, ["circle", "bubble", "blade", "ring", "catEye"] as const, "circle"),
      boost: pct(lb.boost, 50),
      focalRange: range(lb.focalRange, [0, 20]),
      focus,
      depth: raster(lb.depth),
    },
    seed: d.seed,
  };
};
