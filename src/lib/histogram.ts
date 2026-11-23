/**
 * Histograms of the pixels beneath an adjustment layer, and the "Auto"
 * corrections Photoshop derives from them (Auto Contrast, Auto Tone,
 * Auto Color, Equalize).
 */
import type { CurvePoint, LevelsChannel } from "../types";
import { LUMA } from "./filterGraph";

export interface Histogram {
  r: number[];
  g: number[];
  b: number[];
  /** Luminance. */
  l: number[];
  /** Pixels counted (opaque-ish ones only). */
  total: number;
}

/** Count RGBA pixels, skipping (nearly) transparent ones. */
export const computeHistogram = (data: ArrayLike<number>): Histogram => {
  const h: Histogram = { r: new Array(256).fill(0), g: new Array(256).fill(0), b: new Array(256).fill(0), l: new Array(256).fill(0), total: 0 };
  for (let i = 0; i + 3 < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    h.r[r]++;
    h.g[g]++;
    h.b[b]++;
    h.l[Math.min(255, Math.round(r * LUMA[0] + g * LUMA[1] + b * LUMA[2]))]++;
    h.total++;
  }
  return h;
};

/** The darkest and lightest levels after clipping `clip` (fraction) of pixels at each end. */
export const clipRange = (bins: number[], clip = 0.001): [number, number] => {
  const total = bins.reduce((a, b) => a + b, 0);
  if (total === 0) return [0, 255];
  const cut = total * clip;
  let lo = 0;
  for (let acc = 0; lo < 255; lo++) {
    acc += bins[lo];
    if (acc > cut) break;
  }
  let hi = 255;
  for (let acc = 0; hi > 0; hi--) {
    acc += bins[hi];
    if (acc > cut) break;
  }
  return hi - lo < 2 ? [Math.max(0, Math.min(lo, 253)), Math.max(lo + 2, Math.min(hi, 255))] : [lo, hi];
};

const stretch = (bins: number[], clip: number): LevelsChannel => {
  const [inBlack, inWhite] = clipRange(bins, clip);
  return { inBlack, inWhite, gamma: 1, outBlack: 0, outWhite: 255 };
};

const IDENTITY: LevelsChannel = { inBlack: 0, inWhite: 255, gamma: 1, outBlack: 0, outWhite: 255 };

export type AutoMethod = "contrast" | "tone" | "color";

/**
 * Photoshop's auto algorithms, as Levels settings:
 * - contrast ("Enhance Monochromatic Contrast"): one stretch for all channels;
 * - tone ("Enhance Per Channel Contrast"): each channel stretched on its own;
 * - color ("Find Dark & Light Colors"): per channel, plus midtones neutralised.
 */
export const autoLevels = (
  h: Histogram,
  method: AutoMethod,
  clip = 0.001
): { rgb: LevelsChannel; red: LevelsChannel; green: LevelsChannel; blue: LevelsChannel } => {
  if (method === "contrast") {
    const all = h.r.map((v, i) => v + h.g[i] + h.b[i]);
    return { rgb: stretch(all, clip), red: { ...IDENTITY }, green: { ...IDENTITY }, blue: { ...IDENTITY } };
  }
  const red = stretch(h.r, clip);
  const green = stretch(h.g, clip);
  const blue = stretch(h.b, clip);
  if (method === "color") {
    // Neutralise the midtones: pull each channel's mean to the common mean.
    const mean = (bins: number[], l: LevelsChannel) => {
      let s = 0;
      let n = 0;
      bins.forEach((c, i) => {
        s += c * Math.min(Math.max((i - l.inBlack) / (l.inWhite - l.inBlack), 0), 1);
        n += c;
      });
      return n ? s / n : 0.5;
    };
    const means = [mean(h.r, red), mean(h.g, green), mean(h.b, blue)];
    const target = (means[0] + means[1] + means[2]) / 3;
    [red, green, blue].forEach((c, i) => {
      if (means[i] > 0.01 && means[i] < 0.99 && target > 0.01 && target < 0.99) {
        c.gamma = Math.min(Math.max(Math.log(means[i]) / Math.log(target), 0.5), 2);
      }
    });
  }
  return { rgb: { ...IDENTITY }, red, green, blue };
};

/** The same, as Curves points. */
export const autoCurves = (h: Histogram, method: AutoMethod, clip = 0.001) => {
  const l = autoLevels(h, method, clip);
  const pts = (c: LevelsChannel): CurvePoint[] => {
    const out: CurvePoint[] = [[c.inBlack, 0], [c.inWhite, 255]];
    if (c.gamma !== 1) {
      const mx = (c.inBlack + c.inWhite) / 2;
      out.splice(1, 0, [Math.round(mx), Math.round(Math.pow(0.5, 1 / c.gamma) * 255)]);
    }
    return out;
  };
  return { rgb: pts(l.rgb), red: pts(l.red), green: pts(l.green), blue: pts(l.blue) };
};

/** Auto Brightness/Contrast: centre the tones and widen them to the range. */
export const autoBrightnessContrast = (h: Histogram): { brightness: number; contrast: number } => {
  const [lo, hi] = clipRange(h.l, 0.005);
  let s = 0;
  h.l.forEach((c, i) => (s += c * i));
  const mean = h.total ? s / h.total / 255 : 0.5;
  // Brightness uses x^(2^-b/100); solve for the mean landing on 0.5.
  const brightness = mean > 0.02 && mean < 0.98 ? Math.round(-100 * Math.log2(Math.log(0.5) / Math.log(mean))) : 0;
  const spread = (hi - lo) / 255;
  const contrast = Math.round(Math.min(Math.max((1 - spread) * 100, 0), 100));
  return { brightness: Math.min(Math.max(brightness, -150), 150), contrast };
};

/**
 * Equalize: redistribute brightness so every level is used about equally
 * (the cumulative histogram as a curve). 64 samples, 0–255.
 */
export const equalizeLut = (h: Histogram): number[] => {
  const total = h.l.reduce((a, b) => a + b, 0);
  if (!total) return Array.from({ length: 64 }, (_, i) => Math.round((i / 63) * 255));
  const cdf: number[] = [];
  let acc = 0;
  for (const c of h.l) {
    acc += c;
    cdf.push(acc / total);
  }
  const first = cdf.find((v) => v > 0) ?? 0;
  return Array.from({ length: 64 }, (_, i) => {
    const level = Math.round((i / 63) * 255);
    return Math.round(Math.min(Math.max((cdf[level] - first) / Math.max(1 - first, 1e-6), 0), 1) * 255);
  });
};
