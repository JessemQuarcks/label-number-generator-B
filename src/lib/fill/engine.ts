/**
 * The fill engine behind Edit ▸ Fill, the quick-fill keys, Fill Path and the
 * Paint Bucket. Everything happens in the target's own pixel grid (a pixel
 * layer, or a layer mask): an area to fill (0–255 coverage), what to fill it
 * with, and how to lay that over what is there.
 */
import type { VectorPath } from "../../types";
import type { PaintTarget } from "../../components/Canvas";
import type { Selection } from "../selection/mask";
import { selectionBounds } from "../selection/mask";
import { decodeToRgba, encodeRgbaPng } from "../selection/pixels";
import { selectionToMaskPixels } from "../masks";
import { featherSelection } from "../selection/morph";
import { magicWand } from "../selection/wand";
import { targetGrid } from "../paths/paint";
import { pathToSelection } from "../paths/region";
import type { Pt } from "../paths/bezier";
import type { Rgba } from "./blend";
import { compositeFill, greyRgba, solidRgba } from "./blend";
import type { Affine, PatternTile } from "./patterns";
import { affineOf, applyAffine, invertAffine, renderPattern } from "./patterns";
import type { ContentAwareSettings, FillPatternSettings, FillSettings } from "./settings";
import { ROTATION_ADAPTATIONS } from "./settings";
import type { ContentAwareInput } from "./contentAware";

export interface Grid {
  width: number;
  height: number;
  /** Label mm → target px. */
  toPx: Affine;
  /** Target px → label mm. */
  toLabel: Affine;
}

export const gridOf = (target: PaintTarget): Grid => {
  const g = targetGrid(target);
  const toPx = affineOf(g.toPx);
  return { width: g.pxWidth, height: g.pxHeight, toPx, toLabel: invertAffine(toPx) };
};

/** px per label mm on a grid. */
export const pxPerMmOf = (grid: Grid) => Math.max(1e-6, Math.hypot(grid.toPx.a, grid.toPx.b));

/** The target's current pixels (an empty layer is transparent, a mask without pixels white). */
export const targetPixels = async (target: PaintTarget): Promise<Rgba | null> => {
  const g = targetGrid(target);
  const { pxWidth: w, pxHeight: h } = g;
  if (!g.src) {
    const data = new Uint8ClampedArray(w * h * 4);
    if (target.kind === "mask") data.fill(255);
    return { width: w, height: h, data };
  }
  const rgba = await decodeToRgba(g.src, w, h);
  if (!rgba) return null;
  if (target.kind === "mask") {
    // Masks are opaque greys.
    for (let i = 3; i < rgba.data.length; i += 4) rgba.data[i] = 255;
  }
  return rgba;
};

/* ---------- areas ---------- */

/** The selection, in the target's pixels. */
export const selectionCoverage = (target: PaintTarget, sel: Selection): Uint8ClampedArray => {
  const g = targetGrid(target);
  return selectionToMaskPixels(sel, target.element, { pxWidth: g.pxWidth, pxHeight: g.pxHeight }).data;
};

/** A path's area, in the target's pixels; `featherMm` softens its edge. */
export const pathCoverage = (target: PaintTarget, path: VectorPath, antiAlias: boolean, featherMm: number): Uint8ClampedArray => {
  const g = targetGrid(target);
  const size = { width: g.pxWidth, height: g.pxHeight, pxPerMm: 1 };
  let area = pathToSelection(path, size, { antiAlias, toPx: (p: Pt) => g.toPx(p) });
  if (featherMm > 0) area = featherSelection(area, featherMm * pxPerMmOf(gridOf(target)));
  return area.data;
};

export const fullCoverage = (width: number, height: number) => new Uint8ClampedArray(width * height).fill(255);

export const intersectCoverage = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
  const out = new Uint8ClampedArray(a.length);
  for (let i = 0; i < a.length; i += 1) out[i] = Math.round((a[i] * b[i]) / 255);
  return out;
};

export interface Bounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** The box holding every covered pixel (x1/y1 exclusive), or null. */
export const coverageBounds = (cov: Uint8ClampedArray, width: number, height: number): Bounds | null => {
  const b = selectionBounds({ width, height, pxPerMm: 1, data: cov }, 0);
  return b ? { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 } : null;
};

export interface BucketOptions {
  /** 0–255 */
  tolerance: number;
  contiguous: boolean;
  antiAlias: boolean;
}

/** Paint Bucket on the target's own pixels: the area of similar colour around `px` (target pixels). */
export const bucketCoverage = (pixels: Rgba, px: Pt, o: BucketOptions): Uint8ClampedArray => magicWand(pixels, px.x, px.y, o);

/**
 * Paint Bucket reading every visible layer: flood the label render (at
 * selection resolution), then carry the area over to the target's pixels.
 */
export const bucketCoverageFromLabel = (
  target: PaintTarget,
  label: Rgba,
  labelPxPerMm: number,
  at: Pt,
  o: BucketOptions
): Uint8ClampedArray => {
  const mask = magicWand(label, at.x * labelPxPerMm, at.y * labelPxPerMm, o);
  return selectionCoverage(target, { width: label.width, height: label.height, pxPerMm: labelPxPerMm, data: mask });
};

/* ---------- what to fill with ---------- */

/** The pattern over the covered part of the target. */
export const patternFill = (grid: Grid, cov: Uint8ClampedArray, tile: PatternTile, settings: FillPatternSettings): Rgba | null => {
  const bounds = coverageBounds(cov, grid.width, grid.height);
  if (!bounds) return null;
  return renderPattern({ width: grid.width, height: grid.height, toLabel: grid.toLabel, tile, settings, bounds });
};

/** Pixels of the work area for Content-Aware Fill, and how they map onto the target. */
export interface ContentAwarePlan {
  input: ContentAwareInput;
  /** Work px → target px. */
  toTarget: Affine;
}

/** Longest a content-aware work area is allowed to be, in pixels (it is scaled down above that). */
export const CONTENT_AWARE_MAX_PIXELS = 320_000;

const caOptions = (s: ContentAwareSettings, seed: number): ContentAwareInput["options"] => ({
  colorAdaptation: s.colorAdaptation,
  rotation: ROTATION_ADAPTATIONS.find((r) => r.value === s.rotationAdaptation)?.degrees ?? 0,
  scale: s.scale,
  mirror: s.mirror,
  quality: s.quality,
  seed,
});

/** Bilinear sample of RGBA (clamped at the edges). */
const sampleRgba = (img: Rgba, x: number, y: number, out: number[]) => {
  const fx = Math.min(img.width - 1, Math.max(0, x - 0.5));
  const fy = Math.min(img.height - 1, Math.max(0, y - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const d = img.data;
  const w = img.width;
  for (let c = 0; c < 4; c += 1) {
    out[c] =
      d[(y0 * w + x0) * 4 + c] * (1 - tx) * (1 - ty) +
      d[(y0 * w + x1) * 4 + c] * tx * (1 - ty) +
      d[(y1 * w + x0) * 4 + c] * (1 - tx) * ty +
      d[(y1 * w + x1) * 4 + c] * tx * ty;
  }
};

const sampleGrey = (cov: Uint8ClampedArray, w: number, h: number, x: number, y: number) => {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  if (xi < 0 || yi < 0 || xi >= w || yi >= h) return 0;
  return cov[yi * w + xi];
};

/**
 * Plan a content-aware fill. `source` is the picture to learn from, given in
 * its own grid with `sourceToTarget` mapping it onto the target (identity
 * when sampling the target layer itself; the label render otherwise). Only
 * `region` of the source is used (the area plus a margin, or everything).
 */
export const planContentAware = (
  source: Rgba,
  sourceToTarget: Affine,
  region: Bounds,
  grid: Grid,
  cov: Uint8ClampedArray,
  settings: ContentAwareSettings,
  seed = 1
): ContentAwarePlan | null => {
  const rw = region.x1 - region.x0;
  const rh = region.y1 - region.y0;
  if (rw < 2 || rh < 2) return null;
  // Scale big areas down: synthesis cost grows with the pixel count.
  const k = Math.min(1, Math.sqrt(CONTENT_AWARE_MAX_PIXELS / (rw * rh)));
  const w = Math.max(2, Math.round(rw * k));
  const h = Math.max(2, Math.round(rh * k));
  const sx = rw / w;
  const sy = rh / h;
  // Work px → source px → target px.
  const workToSource: Affine = { a: sx, b: 0, c: 0, d: sy, e: region.x0, f: region.y0 };
  const m = sourceToTarget;
  const toTarget: Affine = {
    a: m.a * workToSource.a + m.c * workToSource.b,
    b: m.b * workToSource.a + m.d * workToSource.b,
    c: m.a * workToSource.c + m.c * workToSource.d,
    d: m.b * workToSource.c + m.d * workToSource.d,
    e: m.a * workToSource.e + m.c * workToSource.f + m.e,
    f: m.b * workToSource.e + m.d * workToSource.f + m.f,
  };
  const data = new Uint8ClampedArray(w * h * 4);
  const hole = new Uint8Array(w * h);
  const s = [0, 0, 0, 0];
  let holes = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = y * w + x;
      const sp = applyAffine(workToSource, x + 0.5, y + 0.5);
      if (k < 1) {
        // Average the source pixels this work pixel stands for.
        const acc = [0, 0, 0, 0];
        let n = 0;
        for (let yy = Math.floor(sp.y - sy / 2); yy < Math.ceil(sp.y + sy / 2); yy += 1) {
          for (let xx = Math.floor(sp.x - sx / 2); xx < Math.ceil(sp.x + sx / 2); xx += 1) {
            if (xx < 0 || yy < 0 || xx >= source.width || yy >= source.height) continue;
            const i = (yy * source.width + xx) * 4;
            for (let c = 0; c < 4; c += 1) acc[c] += source.data[i + c];
            n += 1;
          }
        }
        for (let c = 0; c < 4; c += 1) data[o * 4 + c] = n ? acc[c] / n : 0;
      } else {
        sampleRgba(source, sp.x, sp.y, s);
        for (let c = 0; c < 4; c += 1) data[o * 4 + c] = s[c];
      }
      const tp = applyAffine(toTarget, x + 0.5, y + 0.5);
      // Anything the fill touches at all is made anew; the soft edge comes from compositing.
      const r = Math.max(0.5, Math.max(sx, sy) / 2);
      const c0 = sampleGrey(cov, grid.width, grid.height, tp.x, tp.y);
      const c1 = k < 1 ? Math.max(sampleGrey(cov, grid.width, grid.height, tp.x - r, tp.y - r), sampleGrey(cov, grid.width, grid.height, tp.x + r, tp.y + r)) : 0;
      if (c0 > 0 || c1 > 0) {
        hole[o] = 1;
        holes += 1;
      }
    }
  }
  if (holes === 0) return null;
  return { input: { img: { width: w, height: h, data }, hole, options: caOptions(settings, seed) }, toTarget };
};

/** The synthesised work area laid back onto the target grid, as a fill layer. */
export const contentAwareToFill = (result: Rgba, plan: ContentAwarePlan, grid: Grid, cov: Uint8ClampedArray): Rgba => {
  const out = new Uint8ClampedArray(grid.width * grid.height * 4);
  const back = invertAffine(plan.toTarget);
  const s = [0, 0, 0, 0];
  const b = coverageBounds(cov, grid.width, grid.height);
  if (!b) return { width: grid.width, height: grid.height, data: out };
  for (let y = b.y0; y < b.y1; y += 1) {
    for (let x = b.x0; x < b.x1; x += 1) {
      const i = y * grid.width + x;
      if (!cov[i]) continue;
      const p = applyAffine(back, x + 0.5, y + 0.5);
      sampleRgba(result, p.x, p.y, s);
      // The fill's own alpha is what it found; opacity comes from compositing.
      out[i * 4] = s[0];
      out[i * 4 + 1] = s[1];
      out[i * 4 + 2] = s[2];
      out[i * 4 + 3] = s[3];
    }
  }
  return { width: grid.width, height: grid.height, data: out };
};

/* ---------- putting it together ---------- */

export interface ApplyFillInput {
  target: PaintTarget;
  base: Rgba;
  cov: Uint8ClampedArray;
  fill: Rgba;
  settings: Pick<FillSettings, "blendMode" | "opacity" | "preserveTransparency">;
}

/** Lay a prepared fill over the target's pixels; resolves the new PNG. */
export const applyFill = ({ target, base, cov, fill, settings }: ApplyFillInput): string => {
  const mask = target.kind === "mask";
  const result = compositeFill(base, mask ? greyRgba(fill) : fill, cov, {
    mode: settings.blendMode,
    opacity: settings.opacity,
    // A mask has no transparency to keep.
    preserveTransparency: mask ? false : settings.preserveTransparency,
  });
  return encodeRgbaPng(result);
};

export const solidFill = (grid: Grid, hex: string): Rgba => solidRgba(grid.width, grid.height, hex);
