/**
 * Rasterise a label (or some of its layers) to pixels.
 *
 * AI models, the Magic Wand and Select and Mask all need real pixels, while
 * the label itself is HTML laid out in millimetres. This draws each layer
 * onto a canvas the way `Label` renders it — images with their crop, fit and
 * flips, pixel layers, shapes, text, rotation, opacity, effects (as canvas
 * filters) and layer masks — at any resolution, for any rectangle of the
 * label. Text is an approximation (canvas has no CSS layout), which is fine
 * for analysis but is never used for print.
 */
import { gradientSvg, patternSvg } from "../gradients";
import type { LabelDesign, LabelElement, Typography } from "../../types";
import type { Rect } from "../imageEdit";
import { cropOf, fullFrame } from "../imageEdit";
import { effectsToCss } from "../effects";
import { isEffectivelyVisible } from "../layers";
import { formatNumber } from "../numbering";
import { isOpenShape, shapePath } from "../shapes";
import { drawRegion, subpathPath2D } from "../paths/region";
import type { VectorMask } from "../../types";
import { maskFrame } from "../masks";
import { context2d, loadImage, makeCanvas } from "./pixels";
import type { Pt } from "../transform";
import { frameFlips, hasDistort, hasWarp, layerPoint, localToLabel } from "../transform";
import type { Rgba } from "./wand";
import { contentDesign, findSource, hasActiveFilters } from "../smartObjects";
import { peekSmartRender, renderSmartObject, smartBleed } from "../smartRender";

const PT_PER_MM = 72 / 25.4;

export interface ComposeOptions {
  /** The label area to render, in mm. Defaults to the whole label. */
  rect?: Rect;
  /** Output resolution. */
  pxPerMm: number;
  /** Which layers to draw; defaults to every visible one. */
  include?: (el: LabelElement, index: number) => boolean;
  /** Paint the label background first (default true). */
  background?: boolean;
  /** Serial number shown by number layers. */
  number?: number;
  /** Smart object sources already being drawn (internal: stops a source drawing itself). */
  chain?: string[];
}

/** CSS filters in mm do not exist on canvas; convert lengths to output px. */
const filterForCanvas = (css: string | undefined, pxPerMm: number) =>
  css?.replace(/(-?\d*\.?\d+)mm/g, (_, n: string) => `${Number(n) * pxPerMm}px`) ?? "none";

/** A greyscale (luminance) mask as an alpha-only canvas, for destination-in. */
const maskCanvas = async (src: string, w: number, h: number): Promise<HTMLCanvasElement | null> => {
  const img = await loadImage(src);
  if (!img) return null;
  const c = makeCanvas(w, h);
  const ctx = context2d(c);
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const data = ctx.getImageData(0, 0, c.width, c.height);
  for (let i = 0; i < data.data.length; i += 4) {
    const lum = 0.299 * data.data[i] + 0.587 * data.data[i + 1] + 0.114 * data.data[i + 2];
    data.data[i + 3] = Math.round((lum * data.data[i + 3]) / 255);
  }
  ctx.putImageData(data, 0, 0);
  return c;
};

/** Clip what is on `ctx` (w × h px, over the mask frame) to a vector mask's area. */
const applyVectorMask = (ctx: CanvasRenderingContext2D, vm: VectorMask | undefined, w: number, h: number) => {
  if (!vm?.enabled) return;
  const m = makeCanvas(w, h);
  const mctx = context2d(m);
  if (!mctx) return;
  drawRegion(mctx, vm.path, (p) => ({ x: p.x * w, y: p.y * h }));
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(m, 0, 0);
  ctx.restore();
};

/** Where an image's pixels land inside its frame for a given object-fit. */
const fitBox = (fit: string, frameW: number, frameH: number, natW: number, natH: number) => {
  if (fit === "fill" || !natW || !natH) return { x: 0, y: 0, w: frameW, h: frameH };
  const s = fit === "cover" ? Math.max(frameW / natW, frameH / natH) : Math.min(frameW / natW, frameH / natH);
  const w = natW * s;
  const h = natH * s;
  return { x: (frameW - w) / 2, y: (frameH - h) / 2, w, h };
};

const fontFor = (t: Typography, pxPerMm: number) => {
  const sizePx = (t.fontSize / PT_PER_MM) * pxPerMm;
  return { font: `${t.italic ? "italic " : ""}${t.fontWeight} ${sizePx}px ${t.fontFamily}`, sizePx };
};

const transformText = (text: string, t: Typography) =>
  t.textTransform === "uppercase"
    ? text.toUpperCase()
    : t.textTransform === "lowercase"
      ? text.toLowerCase()
      : t.textTransform === "capitalize"
        ? text.replace(/\b\w/g, (c) => c.toUpperCase())
        : text;

/** Greedy word wrap — close to the browser's for plain text. */
const wrap = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] => {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    const words = para.split(/(\s+)/);
    let line = "";
    for (const w of words) {
      const next = line + w;
      if (line && ctx.measureText(next).width > maxWidth && w.trim()) {
        lines.push(line.trimEnd());
        line = w.trimStart();
      } else {
        line = next;
      }
    }
    lines.push(line);
  }
  return lines;
};

/**
 * Draw one layer, unrotated, into a canvas the size of its box (or frame).
 * `bare` leaves out its mask, effects and opacity — the layer's own pixels,
 * for rasterising it.
 */
const drawLayer = async (
  el: LabelElement,
  pxPerMm: number,
  number: number,
  design: LabelDesign,
  chain: string[] = [],
  bare = false
): Promise<{ canvas: HTMLCanvasElement; frame: Rect } | null> => {
  const box: Rect = { x: el.x, y: el.y, width: el.width, height: el.height };
  const canvas = makeCanvas(box.width * pxPerMm, box.height * pxPerMm);
  const ctx = context2d(canvas);
  if (!ctx) return null;
  const W = canvas.width;
  const H = canvas.height;
  // Content is drawn on its own canvas so the mask can be applied to the
  // content alone, before effects — the order Label renders in.
  const content = makeCanvas(W, H);
  const cctx = context2d(content);
  if (!cctx) return null;

  switch (el.type) {
    case "image": {
      if (!el.src) return null;
      const img = await loadImage(el.src);
      if (!img) return null;
      const frame = fullFrame(el);
      const c = cropOf(el);
      // The full frame relative to the visible box, in px.
      const fx = -c.left * frame.width * pxPerMm;
      const fy = -c.top * frame.height * pxPerMm;
      const fw = frame.width * pxPerMm;
      const fh = frame.height * pxPerMm;
      // Draw the picture over its full frame, flipped and masked there.
      const full = makeCanvas(fw, fh);
      const fctx = context2d(full);
      if (!fctx) return null;
      const fit = fitBox(el.fit, full.width, full.height, img.naturalWidth, img.naturalHeight);
      fctx.save();
      fctx.translate(el.flipX ? full.width : 0, el.flipY ? full.height : 0);
      fctx.scale(el.flipX ? -1 : 1, el.flipY ? -1 : 1);
      fctx.drawImage(img, fit.x, fit.y, fit.w, fit.h);
      if (el.mask?.enabled && el.mask.src) {
        const m = await maskCanvas(el.mask.src, full.width, full.height);
        if (m) {
          fctx.globalCompositeOperation = "destination-in";
          fctx.drawImage(m, 0, 0);
        }
      }
      fctx.restore();
      applyVectorMask(fctx, el.vectorMask, full.width, full.height);
      cctx.drawImage(full, fx, fy, fw, fh);
      break;
    }
    case "raster": {
      if (!el.src) return null;
      const img = await loadImage(el.src);
      if (!img) return null;
      cctx.drawImage(img, 0, 0, W, H);
      break;
    }
    case "shape": {
      if (el.shape === "path") {
        const path = el.path ?? { subpaths: [] };
        const toPx = (p: { x: number; y: number }) => ({ x: p.x * W, y: p.y * H });
        if (el.fill !== "none") {
          // The area with its path operations, then recoloured.
          const area = makeCanvas(W, H);
          const actx = context2d(area);
          if (actx) {
            drawRegion(actx, path, toPx);
            actx.globalCompositeOperation = "source-in";
            actx.fillStyle = el.fill;
            actx.fillRect(0, 0, W, H);
            cctx.drawImage(area, 0, 0);
          }
        }
        const stroked = el.border.style !== "none" && el.border.width > 0;
        const allOpen = path.subpaths.every((sp) => !sp.closed);
        if (stroked || (allOpen && el.fill === "none")) {
          cctx.save();
          cctx.lineWidth = (stroked ? el.border.width : 0.3) * pxPerMm;
          cctx.strokeStyle = stroked ? el.border.color : "#000000";
          cctx.lineJoin = "round";
          for (const sp of path.subpaths) cctx.stroke(subpathPath2D(sp, toPx, false));
          cctx.restore();
        }
        break;
      }
      const kind = el.shape ?? "rectangle";
      const stroked = el.border.style !== "none" && el.border.width > 0;
      const open = isOpenShape(kind);
      const strokeMm = stroked ? el.border.width : open ? 0.5 : 0;
      cctx.save();
      cctx.scale(pxPerMm, pxPerMm);
      const path =
        kind === "rectangle"
          ? (() => {
              const p = new Path2D();
              const inset = strokeMm / 2;
              const r = Math.min(el.border.radius, el.width / 2, el.height / 2);
              p.roundRect(inset, inset, Math.max(0.01, el.width - strokeMm), Math.max(0.01, el.height - strokeMm), r);
              return p;
            })()
          : new Path2D(
              shapePath(kind, el.width, el.height, {
                inset: strokeMm / 2,
                sides: el.sides,
                innerRadius: el.innerRadius,
                cornerRadius: el.border.radius,
              })
            );
      if (!open && el.fill !== "none") {
        cctx.fillStyle = el.fill;
        cctx.fill(path);
      }
      if (strokeMm > 0) {
        cctx.lineWidth = strokeMm;
        cctx.strokeStyle = stroked ? el.border.color : el.fill === "none" ? "#000000" : el.fill;
        cctx.lineJoin = "round";
        cctx.stroke(path);
      }
      cctx.restore();
      break;
    }
    case "adjustment": {
      // Fill layers paint; adjustment layers are not sampled here (the pixel
      // tools see the layers beneath as they are).
      const a = el.adjustment;
      if (a.kind === "solidColor") {
        cctx.fillStyle = a.color;
        cctx.fillRect(0, 0, W, H);
      } else if (a.kind === "gradientFill" || a.kind === "patternFill") {
        const src =
          a.kind === "patternFill"
            ? patternSvg(a.pattern, W, H, a.pattern.scale * pxPerMm)
            : gradientSvg(a.gradient, a.style === "radial" || a.style === "reflected" ? a.style : "linear", a.angle, a.scale, a.reverse, W, H);
        const img = await loadImage(src);
        if (!img) return null;
        cctx.drawImage(img, 0, 0, W, H);
      } else {
        return null;
      }
      break;
    }
    case "smart": {
      const source = findSource(design.smartObjects, el.sourceId);
      if (!source || chain.includes(source.id)) return null;
      if (hasActiveFilters(el)) {
        // The filtered picture, rendered (or waited for) at print size.
        const url = peekSmartRender(el, design, number) ?? (await renderSmartObject(el, design, number));
        const img = url ? await loadImage(url) : null;
        if (img) {
          // The picture carries a margin for blurs; here only the box itself is drawn.
          const b = smartBleed(el);
          cctx.drawImage(img, -b.x * W, -b.y * H, W * (1 + 2 * b.x), H * (1 + 2 * b.y));
          break;
        }
      }
      const inner = await composeCanvas(contentDesign(source, design), {
        pxPerMm: W / source.width,
        background: false,
        number,
        chain: [...chain, source.id],
      });
      if (!inner) return null;
      cctx.drawImage(inner, 0, 0, W, H);
      break;
    }
    case "text":
    case "number": {
      const t = el.typography;
      const raw = el.type === "text" ? el.text : formatNumber(number, el);
      const { font, sizePx } = fontFor(t, pxPerMm);
      cctx.font = font;
      cctx.fillStyle = t.color;
      cctx.textBaseline = "top";
      const lines = wrap(cctx, transformText(raw, t), W);
      const lineH = sizePx * t.lineHeight;
      const total = lines.length * lineH;
      let y = t.verticalAlign === "top" ? 0 : t.verticalAlign === "bottom" ? H - total : (H - total) / 2;
      for (const line of lines) {
        const w = cctx.measureText(line).width;
        const x = t.align === "right" ? W - w : t.align === "center" ? (W - w) / 2 : 0;
        cctx.fillText(line, x, y + (lineH - sizePx) / 2);
        y += lineH;
      }
      break;
    }
  }

  if (bare) return { canvas: content, frame: maskFrame(el) };

  // Non-image layers carry their mask over the element box.
  if (el.type !== "image" && el.mask?.enabled && el.mask.src) {
    const m = await maskCanvas(el.mask.src, W, H);
    if (m) {
      cctx.globalCompositeOperation = "destination-in";
      cctx.drawImage(m, 0, 0);
      cctx.globalCompositeOperation = "source-over";
    }
  }
  if (el.type !== "image") applyVectorMask(cctx, el.vectorMask, W, H);

  const css = "effects" in el ? effectsToCss(el.effects) : undefined;
  ctx.filter = filterForCanvas(css, pxPerMm);
  ctx.globalAlpha = el.opacity !== undefined ? el.opacity / 100 : 1;
  ctx.drawImage(content, 0, 0);
  return { canvas, frame: maskFrame(el) };
};

/**
 * Draw `src` onto `ctx` bent by `map` (source fraction u, v → output px), as a
 * mesh of small triangles, each an affine piece. This is how skew, distort,
 * perspective and warp reach pixels: canvas can only draw affine transforms.
 */
const drawMesh = (ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, map: (u: number, v: number) => Pt, n: number) => {
  const W = src.width;
  const H = src.height;
  const grid: Pt[] = [];
  for (let j = 0; j <= n; j += 1) for (let i = 0; i <= n; i += 1) grid.push(map(i / n, j / n));
  const tri = (s0: Pt, s1: Pt, s2: Pt, d0: Pt, d1: Pt, d2: Pt) => {
    const den = (s1.x - s0.x) * (s2.y - s0.y) - (s2.x - s0.x) * (s1.y - s0.y);
    if (Math.abs(den) < 1e-9) return;
    const a = ((d1.x - d0.x) * (s2.y - s0.y) - (d2.x - d0.x) * (s1.y - s0.y)) / den;
    const c = ((d2.x - d0.x) * (s1.x - s0.x) - (d1.x - d0.x) * (s2.x - s0.x)) / den;
    const b = ((d1.y - d0.y) * (s2.y - s0.y) - (d2.y - d0.y) * (s1.y - s0.y)) / den;
    const d = ((d2.y - d0.y) * (s1.x - s0.x) - (d1.y - d0.y) * (s2.x - s0.x)) / den;
    const e = d0.x - a * s0.x - c * s0.y;
    const f = d0.y - b * s0.x - d * s0.y;
    // Grow each triangle a hair so neighbours overlap instead of leaving seams.
    const cx = (d0.x + d1.x + d2.x) / 3;
    const cy = (d0.y + d1.y + d2.y) / 3;
    const grow = (p: Pt) => {
      const l = Math.hypot(p.x - cx, p.y - cy) || 1;
      return { x: p.x + ((p.x - cx) / l) * 0.6, y: p.y + ((p.y - cy) / l) * 0.6 };
    };
    const [g0, g1, g2] = [grow(d0), grow(d1), grow(d2)];
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(g0.x, g0.y);
    ctx.lineTo(g1.x, g1.y);
    ctx.lineTo(g2.x, g2.y);
    ctx.closePath();
    ctx.clip();
    ctx.transform(a, b, c, d, e, f);
    ctx.drawImage(src, 0, 0);
    ctx.restore();
  };
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      const s00 = { x: (i / n) * W, y: (j / n) * H };
      const s10 = { x: ((i + 1) / n) * W, y: (j / n) * H };
      const s01 = { x: (i / n) * W, y: ((j + 1) / n) * H };
      const s11 = { x: ((i + 1) / n) * W, y: ((j + 1) / n) * H };
      const d00 = grid[j * (n + 1) + i];
      const d10 = grid[j * (n + 1) + i + 1];
      const d01 = grid[(j + 1) * (n + 1) + i];
      const d11 = grid[(j + 1) * (n + 1) + i + 1];
      tri(s00, s10, s11, d00, d10, d11);
      tri(s00, s11, s01, d00, d11, d01);
    }
  }
};

/** Render to a canvas. Resolves null where there is no 2D canvas. */
export const composeCanvas = async (design: LabelDesign, opts: ComposeOptions): Promise<HTMLCanvasElement | null> => {
  const rect = opts.rect ?? { x: 0, y: 0, width: design.width, height: design.height };
  const { pxPerMm } = opts;
  const out = makeCanvas(rect.width * pxPerMm, rect.height * pxPerMm);
  const ctx = context2d(out);
  if (!ctx) return null;
  if (opts.background !== false) {
    ctx.fillStyle = design.background;
    ctx.fillRect(0, 0, out.width, out.height);
  }
  const number = opts.number ?? 1;
  for (let i = 0; i < design.elements.length; i += 1) {
    const el = design.elements[i];
    if (!isEffectivelyVisible(el, design.groups)) continue;
    if (opts.include && !opts.include(el, i)) continue;
    const layer = await drawLayer(el, pxPerMm, number, design, opts.chain);
    if (!layer) continue;
    ctx.save();
    const mode = el.layerStyle?.blendMode;
    if (mode && mode !== "normal" && mode !== "dissolve") {
      ctx.globalCompositeOperation = (mode === "plus-lighter" ? "lighter" : mode) as GlobalCompositeOperation;
    }
    if (hasDistort(el) || hasWarp(el)) {
      // Skewed, distorted or warped: map the layer through its real geometry.
      const m = localToLabel(el);
      drawMesh(
        ctx,
        layer.canvas,
        (u, v) => {
          const p = layerPoint(el, u, v, m);
          return { x: (p.x - rect.x) * pxPerMm, y: (p.y - rect.y) * pxPerMm };
        },
        hasWarp(el) ? 24 : 12
      );
    } else {
      // Into output space, then about the element's centre for rotation and flips.
      ctx.translate((el.x + el.width / 2 - rect.x) * pxPerMm, (el.y + el.height / 2 - rect.y) * pxPerMm);
      if (el.rotation) ctx.rotate((el.rotation * Math.PI) / 180);
      const flips = frameFlips(el);
      if (flips.x || flips.y) ctx.scale(flips.x ? -1 : 1, flips.y ? -1 : 1);
      ctx.drawImage(layer.canvas, (-el.width / 2) * pxPerMm, (-el.height / 2) * pxPerMm, el.width * pxPerMm, el.height * pxPerMm);
    }
    ctx.restore();
  }
  return out;
};

/**
 * One layer's own pixels over its box, untransformed and without its mask,
 * effects or opacity (those stay on the layer) — what rasterising it keeps.
 * Images are drawn over their visible (cropped) box.
 */
export const layerPixels = async (el: LabelElement, design: LabelDesign, pxPerMm: number, number = 1): Promise<Rgba | null> => {
  const layer = await drawLayer(el, pxPerMm, number, design, [], true);
  if (!layer) return null;
  const ctx = context2d(layer.canvas);
  if (!ctx) return null;
  try {
    const data = ctx.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
    return { width: layer.canvas.width, height: layer.canvas.height, data: data.data };
  } catch {
    return null;
  }
};

/** Render to RGBA pixels. */
export const composeRgba = async (design: LabelDesign, opts: ComposeOptions): Promise<Rgba | null> => {
  const canvas = await composeCanvas(design, opts);
  if (!canvas) return null;
  const ctx = context2d(canvas);
  if (!ctx) return null;
  try {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return { width: canvas.width, height: canvas.height, data: data.data };
  } catch {
    // A remote image without CORS headers taints the canvas.
    return null;
  }
};
