/**
 * Blend modes on pixels, for smart filter blending options: how a filter's
 * result combines with the image it was applied to. The formulas are the
 * W3C compositing ones, which match Photoshop's for these modes.
 */
import type { BlendMode } from "../../types";
import type { Pixels } from "./noise";

type Sep = (b: number, s: number) => number;

const softLight: Sep = (b, s) => {
  if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
  const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
  return b + (2 * s - 1) * (d - b);
};
const hardLight: Sep = (b, s) => (s <= 0.5 ? 2 * b * s : 1 - 2 * (1 - b) * (1 - s));

const SEPARABLE: Partial<Record<BlendMode, Sep>> = {
  normal: (_b, s) => s,
  darken: (b, s) => Math.min(b, s),
  multiply: (b, s) => b * s,
  "color-burn": (b, s) => (b >= 1 ? 1 : s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s)),
  lighten: (b, s) => Math.max(b, s),
  screen: (b, s) => b + s - b * s,
  "color-dodge": (b, s) => (b <= 0 ? 0 : s >= 1 ? 1 : Math.min(1, b / (1 - s))),
  "plus-lighter": (b, s) => Math.min(1, b + s),
  overlay: (b, s) => hardLight(s, b),
  "soft-light": softLight,
  "hard-light": hardLight,
  difference: (b, s) => Math.abs(b - s),
  exclusion: (b, s) => b + s - 2 * b * s,
};

type Rgb = [number, number, number];
const lum = ([r, g, b]: Rgb) => 0.3 * r + 0.59 * g + 0.11 * b;
const clipColor = (c: Rgb): Rgb => {
  const l = lum(c);
  const n = Math.min(...c);
  const x = Math.max(...c);
  let out = c;
  if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n || 1)) as Rgb;
  if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l || 1)) as Rgb;
  return out;
};
const setLum = (c: Rgb, l: number): Rgb => {
  const d = l - lum(c);
  return clipColor([c[0] + d, c[1] + d, c[2] + d]);
};
const sat = (c: Rgb) => Math.max(...c) - Math.min(...c);
const setSat = (c: Rgb, s: number): Rgb => {
  const max = Math.max(...c);
  const min = Math.min(...c);
  if (max === min) return [0, 0, 0];
  return c.map((v) => ((v - min) * s) / (max - min)) as Rgb;
};

const NON_SEPARABLE: Partial<Record<BlendMode, (b: Rgb, s: Rgb) => Rgb>> = {
  hue: (b, s) => setLum(setSat(s, sat(b)), lum(b)),
  saturation: (b, s) => setLum(setSat(b, sat(s)), lum(b)),
  color: (b, s) => setLum(s, lum(b)),
  luminosity: (b, s) => setLum(b, lum(s)),
};

/** A stable per-pixel random number for Dissolve. */
const hash01 = (i: number, seed: number) => {
  let h = (i ^ seed) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/**
 * `top` (the filtered image) blended onto `base` (what it was applied to) in
 * `mode` at `opacity` (0–100). Both are the same size. Alpha moves from the
 * base's towards the top's with the opacity.
 */
export const blendPixels = (base: Pixels, top: Pixels, mode: BlendMode, opacity: number, seed = 0): Pixels => {
  const t = Math.min(Math.max(opacity, 0), 100) / 100;
  const b = base.data;
  const s = top.data;
  const out = new Uint8ClampedArray(b.length);
  if (mode === "dissolve") {
    // Each pixel is either the filtered one or the original, never a mix.
    for (let i = 0; i < b.length; i += 4) {
      const src = hash01(i >> 2, seed) < t ? s : b;
      out[i] = src[i];
      out[i + 1] = src[i + 1];
      out[i + 2] = src[i + 2];
      out[i + 3] = src[i + 3];
    }
    return { ...base, data: out };
  }
  const sep = SEPARABLE[mode];
  const non = NON_SEPARABLE[mode];
  for (let i = 0; i < b.length; i += 4) {
    const br: Rgb = [b[i] / 255, b[i + 1] / 255, b[i + 2] / 255];
    const sr: Rgb = [s[i] / 255, s[i + 1] / 255, s[i + 2] / 255];
    const mixed: Rgb = non ? non(br, sr) : sep ? [sep(br[0], sr[0]), sep(br[1], sr[1]), sep(br[2], sr[2])] : sr;
    // Where the base is empty there is nothing to blend with: the result shows plainly.
    const w = b[i + 3] === 0 ? sr : mixed;
    for (let c = 0; c < 3; c += 1) out[i + c] = Math.round((br[c] + (w[c] - br[c]) * t) * 255);
    out[i + 3] = Math.round(b[i + 3] + (s[i + 3] - b[i + 3]) * t);
  }
  return { ...base, data: out };
};

/** `filtered` where the mask is white, `original` where it is black, mixed in between. */
export const maskMix = (original: Pixels, filtered: Pixels, mask: Uint8ClampedArray): Pixels => {
  const o = original.data;
  const f = filtered.data;
  const out = new Uint8ClampedArray(o.length);
  for (let i = 0; i < mask.length; i += 1) {
    const m = mask[i] / 255;
    const p = i * 4;
    for (let c = 0; c < 4; c += 1) out[p + c] = Math.round(o[p + c] + (f[p + c] - o[p + c]) * m);
  }
  return { ...original, data: out };
};
