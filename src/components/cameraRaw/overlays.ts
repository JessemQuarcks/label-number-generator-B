/**
 * Camera Raw workspace: the picture overlays, worked out on the small
 * (draft) picture off the render path — clipping warnings, mask tint,
 * Point Color's range, the sharpening edge mask, healing's edge view, the
 * depth map and the luminance map. Each returns RGBA the size of its input.
 * Approximations of what Camera Raw shows; the render itself is the engine's.
 */
import type { CameraRawMaskComponent, CameraRawPointColor, CameraRawRaster } from "../../types";
import type { Pixels } from "../../lib/filters/noise";
import { decodeRaster } from "../../lib/filters/cameraRaw";
import { clamp, hueDist, luma, rgbToHsl } from "./util";

export interface Overlay {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Clipping warnings: red where any channel is at 255, blue where any is at 0. Null when there is nothing to show. */
export const clipOverlay = (px: Pixels, shadows: boolean, highlights: boolean): Overlay | null => {
  if (!shadows && !highlights) return null;
  const { width, height, data } = px;
  const out = new Uint8ClampedArray(width * height * 4);
  let any = false;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (highlights && (r >= 255 || g >= 255 || b >= 255)) {
      out.set([255, 32, 32, 255], i);
      any = true;
    } else if (shadows && (r <= 0 || g <= 0 || b <= 0)) {
      out.set([40, 90, 255, 255], i);
      any = true;
    }
  }
  return any ? { width, height, data: out } : null;
};

/** A mask's coverage as a colour tint. */
export const tintOverlay = (coverage: Float32Array, width: number, height: number, rgb: [number, number, number], opacity: number): Overlay => {
  const out = new Uint8ClampedArray(width * height * 4);
  const a = clamp(opacity, 0, 100) / 100;
  for (let i = 0; i < width * height; i += 1) {
    const c = coverage[i] ?? 0;
    if (c <= 0) continue;
    out[i * 4] = rgb[0];
    out[i * 4 + 1] = rgb[1];
    out[i * 4 + 2] = rgb[2];
    out[i * 4 + 3] = Math.round(255 * a * clamp(c, 0, 1));
  }
  return { width, height, data: out };
};

/** How strongly a Point Color swatch reaches a colour (0–1): a soft box in hue, saturation and lightness. */
export const pointColorWeight = (pc: CameraRawPointColor, r: number, g: number, b: number) => {
  const p = rgbToHsl(pc.r, pc.g, pc.b);
  const q = rgbToHsl(r, g, b);
  const hr = 8 + (pc.hueRange / 100) * 60;
  const sr = 0.08 + (pc.satRange / 100) * 0.6;
  const lr = 0.08 + (pc.lumRange / 100) * 0.6;
  const fall = (d: number, range: number) => clamp(1.5 - d / range, 0, 1);
  // Grey has no hue: only saturation and lightness count there.
  const wh = p.s < 0.05 ? 1 : fall(hueDist(p.h, q.h), hr) * clamp(q.s / 0.05, 0, 1);
  return wh * fall(Math.abs(p.s - q.s), sr) * fall(Math.abs(p.l - q.l), lr);
};

/** Visualize range: the colours a swatch reaches as they are, the rest grey. */
export const pointColorOverlay = (px: Pixels, pc: CameraRawPointColor): Overlay => {
  const { width, height, data } = px;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    const w = pointColorWeight(pc, data[i], data[i + 1], data[i + 2]);
    const l = luma(data[i], data[i + 1], data[i + 2]) * 0.6 + 40;
    out[i] = l + (data[i] - l) * w;
    out[i + 1] = l + (data[i + 1] - l) * w;
    out[i + 2] = l + (data[i + 2] - l) * w;
    out[i + 3] = 255;
  }
  return { width, height, data: out };
};

/** Edge strength (0–255) by a Sobel filter on lightness. */
const edges = (px: Pixels): Float32Array => {
  const { width: w, height: h, data } = px;
  const L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i += 1) L[i] = luma(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1)
    for (let x = 0; x < w; x += 1) {
      const at = (xx: number, yy: number) => L[clamp(yy, 0, h - 1) * w + clamp(xx, 0, w - 1)];
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      out[y * w + x] = Math.min(255, Math.hypot(gx, gy) / 4);
    }
  return out;
};

const grey = (w: number, h: number, v: (i: number) => number): Overlay => {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    const g = v(i);
    out[i * 4] = g;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = g;
    out[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data: out };
};

/** Sharpening ▸ Masking (Alt-drag): white where sharpening goes, black where Masking keeps it off. */
export const sharpenMaskOverlay = (px: Pixels, masking: number): Overlay => {
  const e = edges(px);
  const t = (masking / 100) * 60;
  return grey(px.width, px.height, (i) => (masking <= 0 ? 255 : clamp((e[i] - t) * 6, 0, 255)));
};

/** Visualize Spots: an inverted edge map, so dust and specks stand out. */
export const spotsOverlay = (px: Pixels, threshold = 50): Overlay => {
  const e = edges(px);
  const k = 255 / Math.max(5, threshold);
  return grey(px.width, px.height, (i) => 255 - clamp(e[i] * k, 0, 255));
};

/** Visualize depth: near warm and bright, far cool and dark. */
export const depthOverlay = (depth: CameraRawRaster, width: number, height: number, focal: [number, number]): Overlay => {
  const d = decodeRaster(depth.data, depth.width * depth.height);
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(depth.height - 1, Math.floor((y / height) * depth.height));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(depth.width - 1, Math.floor((x / width) * depth.width));
      const v = d[sy * depth.width + sx];
      const pct = (v / 255) * 100;
      const i = (y * width + x) * 4;
      const inFocus = pct >= focal[0] && pct <= focal[1];
      const near = 1 - v / 255;
      out[i] = inFocus ? 255 : 40 + near * 200;
      out[i + 1] = inFocus ? 255 : 30 + near * 120;
      out[i + 2] = inFocus ? 255 : 120 + (1 - near) * 100;
      out[i + 3] = 255;
    }
  }
  return { width, height, data: out };
};

/** Luminance Range ▸ Show luminance map: grey by brightness, the selected range tinted. */
export const luminanceMapOverlay = (px: Pixels, c: Extract<CameraRawMaskComponent, { kind: "luminance" }>): Overlay => {
  const { width, height, data } = px;
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    const l = luma(data[i], data[i + 1], data[i + 2]);
    const pct = (l / 255) * 100;
    const inside = pct >= c.low && pct <= c.high;
    const nearLow = !inside && pct < c.low && pct >= c.low - c.lowFeather;
    const nearHigh = !inside && pct > c.high && pct <= c.high + c.highFeather;
    out[i] = inside ? l * 0.6 + 100 : l;
    out[i + 1] = inside || nearLow || nearHigh ? l * 0.4 : l;
    out[i + 2] = nearLow || nearHigh ? l * 0.6 + 100 : inside ? l * 0.4 : l;
    out[i + 3] = 255;
  }
  return { width, height, data: out };
};
