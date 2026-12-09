/**
 * Filter ▸ Vanishing Point: drawing the result. Pure — the filter worker
 * runs it for the result, the workspace for its live preview.
 *
 * Every edit is replayed on the *surface* of its planes (see vpGeometry):
 * a patch of the surface around the edit is laid out flat, at about the
 * picture's own resolution there, and filled in — where the edit covers,
 * what it puts there, what is there already. Healing happens on that flat
 * patch, where a soft edge is equally soft all round. The patch is then
 * laid back on the picture through the planes' perspective, so a stroke
 * narrows as it recedes and folds where two planes meet.
 */
import type { VanishingPointSettings, VpFloatOp, VpImage, VpOp, VpPasteOp, VpRect } from "../../types";
import type { Pixels } from "./noise";
import type { Plane3, Pt, VpScene } from "./vpGeometry";
import { buildScene, groupBounds, measureOf, project, refSize, surfaceScale } from "./vpGeometry";
import { progressSpan } from "../jobs/progress";

/* -------------------------------------------------------------------------
 * Pasted pictures
 *
 * They are saved as data: URLs, and decoding one takes a moment — so it is
 * done ahead (prepareVanishingPoint) and kept here, where the replay finds
 * it. A picture that could not be decoded is simply not drawn.
 * ---------------------------------------------------------------------- */

const IMAGE_CACHE_MAX = 24;
const decoded = new Map<string, Pixels>();

/** Hand over a picture's pixels directly (the workspace has them when something is pasted; tests have no decoder). */
export const registerVpImage = (src: string, px: Pixels) => {
  decoded.delete(src);
  decoded.set(src, px);
  while (decoded.size > IMAGE_CACHE_MAX) decoded.delete(decoded.keys().next().value as string);
};

export const vpImagePixels = (src: string): Pixels | null => decoded.get(src) ?? null;

type Bitmap = { width: number; height: number; close?: () => void };

const decodeImage = async (src: string): Promise<Pixels | null> => {
  const g = globalThis as unknown as {
    createImageBitmap?: (b: Blob) => Promise<Bitmap>;
    OffscreenCanvas?: new (w: number, h: number) => { getContext: (k: "2d") => { drawImage: (b: Bitmap, x: number, y: number) => void; getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } } | null };
    fetch?: (u: string) => Promise<{ blob: () => Promise<Blob> }>;
    document?: Document;
    Image?: new () => HTMLImageElement;
  };
  // Pasted pictures are kept inside the settings; nothing is ever fetched from elsewhere.
  if (!/^data:image\//i.test(src)) return null;
  try {
    if (g.createImageBitmap && g.OffscreenCanvas && g.fetch) {
      const bitmap = await g.createImageBitmap(await (await g.fetch(src)).blob());
      // Its size now: a closed bitmap reports none.
      const { width, height } = bitmap;
      const ctx = width > 0 && height > 0 ? new g.OffscreenCanvas(width, height).getContext("2d") : null;
      if (!ctx) {
        bitmap.close?.();
        return null;
      }
      ctx.drawImage(bitmap, 0, 0);
      const data = ctx.getImageData(0, 0, width, height).data;
      bitmap.close?.();
      return { width, height, data: new Uint8ClampedArray(data) };
    }
    if (g.document && g.Image) {
      const img = new g.Image();
      const ok = await new Promise<boolean>((resolve) => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = src;
        // Where nothing ever loads (a test's document), don't wait for ever.
        setTimeout(() => resolve(false), 4000);
      });
      if (!ok || !img.naturalWidth) return null;
      const canvas = g.document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0);
      return { width: canvas.width, height: canvas.height, data: new Uint8ClampedArray(ctx.getImageData(0, 0, canvas.width, canvas.height).data) };
    }
  } catch {
    return null;
  }
  return null;
};

/** Decode the pictures these settings paste, so that `vanishingPoint` can draw them. */
export const prepareVanishingPoint = async (s: Pick<VanishingPointSettings, "ops" | "images">): Promise<void> => {
  const used = new Set(s.ops.flatMap((o) => (o.type === "paste" ? [o.image] : [])));
  for (const im of s.images) {
    if (!used.has(im.id) || decoded.has(im.src)) continue;
    const px = await decodeImage(im.src);
    if (px) registerVpImage(im.src, px);
  }
};

/* -------------------------------------------------------------------------
 * The picture being worked on
 * ---------------------------------------------------------------------- */

export interface VpTarget {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  /** The margin around the layer (buffer pixels). */
  pad: number;
  /** Buffer pixels per reference pixel, across and down. */
  kx: number;
  ky: number;
  scene: VpScene;
}

/** Set up a replay on `img` (which is drawn on, in place). */
export const vpTarget = (img: Pixels, s: Pick<VanishingPointSettings, "refWidth" | "refHeight" | "planes">, pxScale = 1, pad = 0): VpTarget => {
  const iw = Math.max(1, img.width - 2 * pad);
  const ih = Math.max(1, img.height - 2 * pad);
  const ref = refSize(s, iw / pxScale, ih / pxScale);
  return { data: img.data, width: img.width, height: img.height, pad, kx: iw / ref.width, ky: ih / ref.height, scene: buildScene(s.planes, ref.width, ref.height) };
};

/** Bilinear, premultiplied, at a reference-pixel position. Beyond the layer: transparent. */
const sampleRef = (t: VpTarget, rx: number, ry: number, out: Float32Array, o: number): void => {
  const fx = t.pad + rx * t.kx - 0.5;
  const fy = t.pad + ry * t.ky - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  for (let k = 0; k < 4; k += 1) {
    const x = x0 + (k & 1);
    const y = y0 + (k >> 1);
    if (x < t.pad || y < t.pad || x >= t.width - t.pad || y >= t.height - t.pad) continue;
    const w = ((k & 1) === 1 ? tx : 1 - tx) * (k >> 1 === 1 ? ty : 1 - ty);
    if (w <= 0) continue;
    const p = (y * t.width + x) * 4;
    const wa = (w * t.data[p + 3]) / 255;
    r += t.data[p] * wa;
    g += t.data[p + 1] * wa;
    b += t.data[p + 2] * wa;
    a += wa;
  }
  out[o] = r;
  out[o + 1] = g;
  out[o + 2] = b;
  out[o + 3] = a;
};

/** The group's plane that holds a surface point. */
const planeAt = (planes: Plane3[], x: number, y: number): Plane3 | null => {
  for (const p of planes) if (x >= p.rect[0] && x <= p.rect[2] && y >= p.rect[1] && y <= p.rect[3]) return p;
  return null;
};

const usable = (scene: VpScene, group: string): Plane3[] => (scene.groups.get(group) ?? []).filter((p) => p.status !== "invalid");

/** The picture at a surface point, premultiplied; false where the surface has no plane there. */
const sampleSurface = (t: VpTarget, group: string, planes: Plane3[], x: number, y: number, out: Float32Array, o: number): boolean => {
  if (group === "") {
    sampleRef(t, x, y, out, o);
    return true;
  }
  const p = planeAt(planes, x, y);
  const at = p ? project(p.H, x, y) : null;
  if (!at) return false;
  sampleRef(t, at[0], at[1], out, o);
  return true;
};

/* ---------- the brush ---------- */

/** A brush's coverage `d` from its centre: solid to Hardness, then a smooth fall. `aa` is one buffer pixel, for a clean hard edge. */
const brushCover = (d: number, r: number, hardness: number, aa: number): number => {
  if (d >= r + aa) return 0;
  const edge = Math.min(1, Math.max(0, (r - d) / Math.max(aa, 1e-6) + 0.5));
  if (hardness >= 0.999) return edge;
  const t = d / Math.max(r, 1e-6);
  if (t <= hardness) return 1;
  if (t >= 1) return 0;
  const u = (t - hardness) / (1 - hardness);
  return Math.min(edge + 1, 1 - u * u * (3 - 2 * u));
};

const hexRgb = (hex: string): [number, number, number] => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0;
  return [n >> 16, (n >> 8) & 255, n & 255];
};

/* ---------- healing ---------- */

/**
 * Fill the unknown values of a grid smoothly from the known ones: averaged
 * down level by level until everything is known, then brought back up. The
 * known values stay exactly as they are.
 */
const fillSmooth = (val: Float32Array, known: Uint8Array, w: number, h: number, ch: number): void => {
  if (w <= 1 && h <= 1) return;
  const w2 = Math.ceil(w / 2);
  const h2 = Math.ceil(h / 2);
  const v2 = new Float32Array(w2 * h2 * ch);
  const k2 = new Uint8Array(w2 * h2);
  const count = new Uint8Array(w2 * h2);
  let unknown = false;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (!known[i]) {
        unknown = true;
        continue;
      }
      const j = (y >> 1) * w2 + (x >> 1);
      count[j] += 1;
      for (let c = 0; c < ch; c += 1) v2[j * ch + c] += val[i * ch + c];
    }
  }
  if (!unknown) return;
  for (let j = 0; j < w2 * h2; j += 1) {
    if (!count[j]) continue;
    k2[j] = 1;
    for (let c = 0; c < ch; c += 1) v2[j * ch + c] /= count[j];
  }
  fillSmooth(v2, k2, w2, h2, ch);
  for (let y = 0; y < h; y += 1) {
    const fy = (y + 0.5) / 2 - 0.5;
    const y0 = Math.max(0, Math.min(h2 - 1, Math.floor(fy)));
    const y1 = Math.min(h2 - 1, y0 + 1);
    const ty = Math.min(1, Math.max(0, fy - y0));
    for (let x = 0; x < w; x += 1) {
      const i = y * w + x;
      if (known[i]) continue;
      const fx = (x + 0.5) / 2 - 0.5;
      const x0 = Math.max(0, Math.min(w2 - 1, Math.floor(fx)));
      const x1 = Math.min(w2 - 1, x0 + 1);
      const tx = Math.min(1, Math.max(0, fx - x0));
      for (let c = 0; c < ch; c += 1) {
        const a = v2[(y0 * w2 + x0) * ch + c] * (1 - tx) + v2[(y0 * w2 + x1) * ch + c] * tx;
        const b = v2[(y1 * w2 + x0) * ch + c] * (1 - tx) + v2[(y1 * w2 + x1) * ch + c] * tx;
        val[i * ch + c] = a * (1 - ty) + b * ty;
      }
    }
  }
};

/* ---------- one edit ---------- */

/** The longest side of the flat patch an edit is worked out on. */
const PATCH_MAX = 1500;
const PATCH_MARGIN = 3;

const isPlacement = (op: VpOp): op is VpFloatOp | VpPasteOp => op.type === "float" || op.type === "paste";

/** A floating selection's size before scaling. */
const contentSize = (op: VpFloatOp | VpPasteOp): [number, number] =>
  op.type === "float" ? [Math.abs(op.srcRect[2] - op.srcRect[0]), Math.abs(op.srcRect[3] - op.srcRect[1])] : [op.width, op.height];

/** Surface → the floating selection's own coordinates, about its centre. */
const toLocal = (op: VpFloatOp | VpPasteOp, x: number, y: number): Pt => {
  const a = (-op.rotation * Math.PI) / 180;
  const dx = x - op.center[0];
  const dy = y - op.center[1];
  const lx = (dx * Math.cos(a) - dy * Math.sin(a)) / (op.scaleX || 1);
  const ly = (dx * Math.sin(a) + dy * Math.cos(a)) / (op.scaleY || 1);
  return [op.flip ? -lx : lx, op.flop ? -ly : ly];
};

/** The floating selection's corners on its surface: top-left, top-right, bottom-right, bottom-left. */
export const placementCorners = (op: VpFloatOp | VpPasteOp): [Pt, Pt, Pt, Pt] => {
  const [w, h] = contentSize(op);
  const a = (op.rotation * Math.PI) / 180;
  const at = (lx: number, ly: number): Pt => {
    const sx = lx * op.scaleX;
    const sy = ly * op.scaleY;
    return [op.center[0] + sx * Math.cos(a) - sy * Math.sin(a), op.center[1] + sx * Math.sin(a) + sy * Math.cos(a)];
  };
  return [at(-w / 2, -h / 2), at(w / 2, -h / 2), at(w / 2, h / 2), at(-w / 2, h / 2)];
};

/** The part of its surface an edit can touch. */
export const opBounds = (op: VpOp): VpRect | null => {
  if (isPlacement(op)) {
    const c = placementCorners(op);
    const m = op.feather;
    return [Math.min(...c.map((p) => p[0])) - m, Math.min(...c.map((p) => p[1])) - m, Math.max(...c.map((p) => p[0])) + m, Math.max(...c.map((p) => p[1])) + m];
  }
  if (op.points.length < 2) return null;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i + 1 < op.points.length; i += 2) {
    x0 = Math.min(x0, op.points[i]);
    x1 = Math.max(x1, op.points[i]);
    y0 = Math.min(y0, op.points[i + 1]);
    y1 = Math.max(y1, op.points[i + 1]);
  }
  const r = op.diameter / 2;
  let b: VpRect = [x0 - r, y0 - r, x1 + r, y1 + r];
  if (op.clip) b = [Math.max(b[0], op.clip[0]), Math.max(b[1], op.clip[1]), Math.min(b[2], op.clip[2]), Math.min(b[3], op.clip[3])];
  return b[2] > b[0] && b[3] > b[1] ? b : null;
};

/** Buffer rows and columns an edit changed: x0, y0, x1, y1 (ends exclusive). */
export type PixelRect = [number, number, number, number];

/**
 * Replay one edit onto the picture. Returns the part of the picture it
 * changed, or null when it had nothing to draw (its plane is gone, its
 * picture isn't decoded, it lies off its planes).
 */
export const applyVpOp = (t: VpTarget, op: VpOp, images: VpImage[]): PixelRect | null => {
  const scene = t.scene;
  const flat = op.group === "";
  const planes = flat ? [] : usable(scene, op.group);
  if (!flat && !planes.length) return null;
  const srcGroup = op.type === "stamp" || op.type === "float" ? op.srcGroup : op.group;
  const srcPlanes = srcGroup === "" ? [] : usable(scene, srcGroup);
  if ((op.type === "stamp" || op.type === "float") && srcGroup !== "" && !srcPlanes.length) return null;
  const picture = op.type === "paste" ? vpImagePixels(images.find((i) => i.id === op.image)?.src ?? "") : null;
  if (op.type === "paste" && !(picture && picture.width > 0 && picture.height > 0 && picture.data.length >= picture.width * picture.height * 4)) return null;
  const opacity = Math.min(1, Math.max(0, op.opacity / 100));
  if (opacity <= 0) return null;

  // The patch: the edit's part of the surface, inside the planes.
  const own = opBounds(op);
  const all = groupBounds(scene, op.group);
  if (!own || !all) return null;
  const bx0 = Math.max(own[0], all[0]);
  const by0 = Math.max(own[1], all[1]);
  const bx1 = Math.min(own[2], all[2]);
  const by1 = Math.min(own[3], all[3]);
  if (!(bx1 > bx0) || !(by1 > by0)) return null;
  // As fine as the picture is there, at its finest.
  const mean = Math.sqrt(t.kx * t.ky);
  let res = 0;
  if (flat) res = mean;
  else {
    for (const [x, y] of [[bx0, by0], [bx1, by0], [bx1, by1], [bx0, by1], [(bx0 + bx1) / 2, (by0 + by1) / 2]] as Pt[]) {
      const p = planeAt(planes, x, y);
      if (p) res = Math.max(res, surfaceScale(p, x, y) * mean);
    }
    if (res <= 0) res = Math.max(...planes.map((p) => surfaceScale(p, (p.rect[0] + p.rect[2]) / 2, (p.rect[1] + p.rect[3]) / 2))) * mean;
  }
  res = Math.min(Math.max(res, 1e-4), PATCH_MAX / (bx1 - bx0), PATCH_MAX / (by1 - by0), 8 * mean);
  if (!(res > 0) || !Number.isFinite(res)) return null;
  const pw = Math.max(1, Math.ceil((bx1 - bx0) * res)) + 2 * PATCH_MARGIN;
  const ph = Math.max(1, Math.ceil((by1 - by0) * res)) + 2 * PATCH_MARGIN;
  const ox = bx0 - PATCH_MARGIN / res;
  const oy = by0 - PATCH_MARGIN / res;
  const n = pw * ph;
  const cov = new Float32Array(n);
  const aa = 1 / res;

  // 1. What the edit covers.
  if (isPlacement(op)) {
    const [cw, chh] = contentSize(op);
    for (let y = 0; y < ph; y += 1) {
      for (let x = 0; x < pw; x += 1) {
        const [lx, ly] = toLocal(op, ox + (x + 0.5) / res, oy + (y + 0.5) / res);
        // How far inside the selection's edge, on the surface.
        const e = Math.min((cw / 2 - Math.abs(lx)) * Math.abs(op.scaleX), (chh / 2 - Math.abs(ly)) * Math.abs(op.scaleY));
        if (op.feather > 0) {
          const u = Math.min(1, Math.max(0, e / op.feather + 0.5));
          cov[y * pw + x] = u * u * (3 - 2 * u);
        } else cov[y * pw + x] = Math.min(1, Math.max(0, e / aa + 0.5));
      }
    }
  } else {
    const r = op.diameter / 2;
    const hard = Math.min(1, Math.max(0, op.hardness / 100));
    const pts = op.points;
    const count = Math.floor(pts.length / 2);
    for (let i = 0; i < Math.max(1, count - 1); i += 1) {
      const ax = pts[i * 2];
      const ay = pts[i * 2 + 1];
      const bx = count > 1 ? pts[i * 2 + 2] : ax;
      const by = count > 1 ? pts[i * 2 + 3] : ay;
      const x0 = Math.max(0, Math.floor((Math.min(ax, bx) - r - aa - ox) * res));
      const x1 = Math.min(pw - 1, Math.ceil((Math.max(ax, bx) + r + aa - ox) * res));
      const y0 = Math.max(0, Math.floor((Math.min(ay, by) - r - aa - oy) * res));
      const y1 = Math.min(ph - 1, Math.ceil((Math.max(ay, by) + r + aa - oy) * res));
      const dx = bx - ax;
      const dy = by - ay;
      const l2 = dx * dx + dy * dy;
      for (let y = y0; y <= y1; y += 1) {
        const sy = oy + (y + 0.5) / res;
        for (let x = x0; x <= x1; x += 1) {
          const sx = ox + (x + 0.5) / res;
          const k = l2 > 0 ? Math.min(1, Math.max(0, ((sx - ax) * dx + (sy - ay) * dy) / l2)) : 0;
          const c = brushCover(Math.hypot(sx - ax - k * dx, sy - ay - k * dy), r, hard, aa);
          if (c > cov[y * pw + x]) cov[y * pw + x] = c;
        }
      }
    }
    if (op.clip) {
      for (let y = 0; y < ph; y += 1) {
        const sy = oy + (y + 0.5) / res;
        for (let x = 0; x < pw; x += 1) {
          const sx = ox + (x + 0.5) / res;
          if (sx < op.clip[0] || sx > op.clip[2] || sy < op.clip[1] || sy > op.clip[3]) cov[y * pw + x] = 0;
        }
      }
    }
  }

  // 2. What it puts there, and (for healing) what is there now — all read before anything is written.
  const heal = op.heal !== "off";
  const src = new Float32Array(n * 4);
  const srcOk = new Uint8Array(n);
  const dst = heal ? new Float32Array(n * 4) : null;
  const dstOk = heal ? new Uint8Array(n) : null;
  const rgb = op.type === "brush" ? hexRgb(op.color) : null;
  let any = false;
  for (let y = 0; y < ph; y += 1) {
    const sy = oy + (y + 0.5) / res;
    for (let x = 0; x < pw; x += 1) {
      const i = y * pw + x;
      if (!heal && cov[i] <= 0) continue;
      const sx = ox + (x + 0.5) / res;
      const o = i * 4;
      if (rgb) {
        src[o] = rgb[0];
        src[o + 1] = rgb[1];
        src[o + 2] = rgb[2];
        src[o + 3] = 1;
        srcOk[i] = 1;
      } else if (op.type === "stamp") {
        srcOk[i] = sampleSurface(t, srcGroup, srcPlanes, sx + op.offset[0], sy + op.offset[1], src, o) ? 1 : 0;
      } else if (op.type === "float") {
        const [lx, ly] = toLocal(op, sx, sy);
        srcOk[i] = sampleSurface(t, srcGroup, srcPlanes, (op.srcRect[0] + op.srcRect[2]) / 2 + lx, (op.srcRect[1] + op.srcRect[3]) / 2 + ly, src, o) ? 1 : 0;
      } else if (op.type === "paste" && picture) {
        const [lx, ly] = toLocal(op, sx, sy);
        // Past its edge, the picture's last pixel carries on (what healing reads just outside it).
        const fx = Math.min(picture.width - 1, Math.max(0, (lx / op.width + 0.5) * picture.width - 0.5));
        const fy = Math.min(picture.height - 1, Math.max(0, (ly / op.height + 0.5) * picture.height - 0.5));
        const x0 = Math.floor(fx);
        const y0 = Math.floor(fy);
        const x1 = Math.min(picture.width - 1, x0 + 1);
        const y1 = Math.min(picture.height - 1, y0 + 1);
        const tx = fx - x0;
        const ty = fy - y0;
        for (let k = 0; k < 4; k += 1) {
          const p = ((k >> 1 ? y1 : y0) * picture.width + (k & 1 ? x1 : x0)) * 4;
          const w = ((k & 1 ? tx : 1 - tx) * (k >> 1 ? ty : 1 - ty) * picture.data[p + 3]) / 255;
          src[o] += picture.data[p] * w;
          src[o + 1] += picture.data[p + 1] * w;
          src[o + 2] += picture.data[p + 2] * w;
          src[o + 3] += w;
        }
        srcOk[i] = 1;
      }
      if (!srcOk[i]) cov[i] = 0;
      else if (cov[i] > 0) any = true;
      if (dst && dstOk) dstOk[i] = sampleSurface(t, op.group, planes, sx, sy, dst, o) ? 1 : 0;
    }
  }
  if (!any) return null;

  // 3. Heal: the difference to the surroundings, known all round the edit, carried smoothly across it.
  if (dst && dstOk) {
    const lum = op.heal === "luminance";
    const ch = lum ? 1 : 3;
    const diff = new Float32Array(n * ch);
    const known = new Uint8Array(n);
    let edge = false;
    for (let i = 0; i < n; i += 1) {
      if (cov[i] > 0.004 || !srcOk[i] || !dstOk[i]) continue;
      const sa = src[i * 4 + 3];
      const da = dst[i * 4 + 3];
      // Colour can only be compared where both have some.
      if (sa < 0.05 || da < 0.05) continue;
      known[i] = 1;
      edge = true;
      const dr = dst[i * 4] / da - src[i * 4] / sa;
      const dg = dst[i * 4 + 1] / da - src[i * 4 + 1] / sa;
      const db = dst[i * 4 + 2] / da - src[i * 4 + 2] / sa;
      if (lum) diff[i] = 0.299 * dr + 0.587 * dg + 0.114 * db;
      else {
        diff[i * 3] = dr;
        diff[i * 3 + 1] = dg;
        diff[i * 3 + 2] = db;
      }
    }
    if (edge) {
      fillSmooth(diff, known, pw, ph, ch);
      for (let i = 0; i < n; i += 1) {
        if (cov[i] <= 0) continue;
        const a = src[i * 4 + 3];
        for (let c = 0; c < 3; c += 1) {
          const d = lum ? diff[i] : diff[i * 3 + c];
          src[i * 4 + c] = Math.min(255 * a, Math.max(0, src[i * 4 + c] + d * a));
        }
      }
    }
  }

  // 4. Back on the picture, through each plane's perspective.
  const toBufX = (rx: number) => t.pad + rx * t.kx;
  const toBufY = (ry: number) => t.pad + ry * t.ky;
  const lim: PixelRect = [t.pad, t.pad, t.width - t.pad, t.height - t.pad];
  let changed: PixelRect | null = null;
  const draw = (plane: Plane3 | null) => {
    // The patch's part of this plane, on the picture.
    let x0 = lim[0];
    let y0 = lim[1];
    let x1 = lim[2];
    let y1 = lim[3];
    const rx0 = plane ? Math.max(bx0, plane.rect[0]) : bx0;
    const ry0 = plane ? Math.max(by0, plane.rect[1]) : by0;
    const rx1 = plane ? Math.min(bx1, plane.rect[2]) : bx1;
    const ry1 = plane ? Math.min(by1, plane.rect[3]) : by1;
    if (!(rx1 > rx0) || !(ry1 > ry0)) return;
    const corners = ([[rx0, ry0], [rx1, ry0], [rx1, ry1], [rx0, ry1]] as Pt[]).map(([x, y]) => (plane ? project(plane.H, x, y) : ([x, y] as Pt)));
    if (corners.every(Boolean)) {
      const c = corners as Pt[];
      x0 = Math.max(x0, Math.floor(toBufX(Math.min(...c.map((p) => p[0]))) - 1));
      x1 = Math.min(x1, Math.ceil(toBufX(Math.max(...c.map((p) => p[0]))) + 1));
      y0 = Math.max(y0, Math.floor(toBufY(Math.min(...c.map((p) => p[1]))) - 1));
      y1 = Math.min(y1, Math.ceil(toBufY(Math.max(...c.map((p) => p[1]))) + 1));
    }
    const m = plane?.Hinv;
    for (let y = y0; y < y1; y += 1) {
      const ry = (y + 0.5 - t.pad) / t.ky;
      for (let x = x0; x < x1; x += 1) {
        const rx = (x + 0.5 - t.pad) / t.kx;
        let sx = rx;
        let sy = ry;
        if (m) {
          const w = m[6] * rx + m[7] * ry + m[8];
          if (!(w > 1e-9)) continue;
          sx = (m[0] * rx + m[1] * ry + m[2]) / w;
          sy = (m[3] * rx + m[4] * ry + m[5]) / w;
        }
        if (sx < rx0 || sx > rx1 || sy < ry0 || sy > ry1) continue;
        // Bilinear in the patch.
        const fx = (sx - ox) * res - 0.5;
        const fy = (sy - oy) * res - 0.5;
        const ix = Math.floor(fx);
        const iy = Math.floor(fy);
        const tx = fx - ix;
        const ty = fy - iy;
        let c = 0;
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 0;
        for (let k = 0; k < 4; k += 1) {
          const qx = ix + (k & 1);
          const qy = iy + (k >> 1);
          if (qx < 0 || qy < 0 || qx >= pw || qy >= ph) continue;
          const q = qy * pw + qx;
          const w = (k & 1 ? tx : 1 - tx) * (k >> 1 ? ty : 1 - ty) * cov[q];
          if (w <= 0) continue;
          c += w;
          r += src[q * 4] * w;
          g += src[q * 4 + 1] * w;
          b += src[q * 4 + 2] * w;
          a += src[q * 4 + 3] * w;
        }
        if (c <= 0.002) continue;
        // (r, g, b, a) is the edit's colour × its coverage. It goes over the picture: where the edit
        // itself is see-through (a clone of a transparent patch, the gaps of a pasted cut-out) the picture stays.
        const k = c * opacity;
        const p = (y * t.width + x) * 4;
        const da = t.data[p + 3] / 255;
        const keep = (1 - (a / c) * k) * da;
        const oa = (a / c) * k + keep;
        if (oa > 0) {
          t.data[p] = ((r / c) * k + t.data[p] * keep) / oa;
          t.data[p + 1] = ((g / c) * k + t.data[p + 1] * keep) / oa;
          t.data[p + 2] = ((b / c) * k + t.data[p + 2] * keep) / oa;
        }
        t.data[p + 3] = oa * 255;
        changed = changed ? [Math.min(changed[0], x), Math.min(changed[1], y), Math.max(changed[2], x + 1), Math.max(changed[3], y + 1)] : [x, y, x + 1, y + 1];
      }
    }
  };
  if (flat) draw(null);
  else for (const p of planes) draw(p);
  return changed;
};

/* -------------------------------------------------------------------------
 * Grids and measurements drawn into the result
 * ---------------------------------------------------------------------- */

/** A straight line between two buffer positions, `width` pixels wide, with soft edges. */
const drawLine = (t: VpTarget, a: Pt, b: Pt, rgb: [number, number, number], width: number, alpha = 1) => {
  const half = width / 2;
  const x0 = Math.max(t.pad, Math.floor(Math.min(a[0], b[0]) - half - 1));
  const x1 = Math.min(t.width - t.pad - 1, Math.ceil(Math.max(a[0], b[0]) + half + 1));
  const y0 = Math.max(t.pad, Math.floor(Math.min(a[1], b[1]) - half - 1));
  const y1 = Math.min(t.height - t.pad - 1, Math.ceil(Math.max(a[1], b[1]) + half + 1));
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  // A long thin line: walk only the pixels near it.
  for (let y = y0; y <= y1; y += 1) {
    let xa = x0;
    let xb = x1;
    if (Math.abs(dy) > 1e-6) {
      const at = (yy: number) => a[0] + ((yy - a[1]) / dy) * dx;
      const p = at(y - 1);
      const q = at(y + 2);
      xa = Math.max(x0, Math.floor(Math.min(p, q) - half - 1));
      xb = Math.min(x1, Math.ceil(Math.max(p, q) + half + 1));
    }
    for (let x = xa; x <= xb; x += 1) {
      const cx = x + 0.5;
      const cy = y + 0.5;
      const k = l2 > 0 ? Math.min(1, Math.max(0, ((cx - a[0]) * dx + (cy - a[1]) * dy) / l2)) : 0;
      const d = Math.hypot(cx - a[0] - k * dx, cy - a[1] - k * dy);
      const c = Math.min(1, Math.max(0, half - d + 0.5)) * alpha;
      if (c <= 0) continue;
      const p = (y * t.width + x) * 4;
      const da = t.data[p + 3] / 255;
      const keep = (1 - c) * da;
      const oa = c + keep;
      t.data[p] = (rgb[0] * c + t.data[p] * keep) / oa;
      t.data[p + 1] = (rgb[1] * c + t.data[p + 1] * keep) / oa;
      t.data[p + 2] = (rgb[2] * c + t.data[p + 2] * keep) / oa;
      t.data[p + 3] = oa * 255;
    }
  }
};

const toBuf = (t: VpTarget, p: Pt): Pt => [t.pad + p[0] * t.kx, t.pad + p[1] * t.ky];

const GRID_RGB: [number, number, number] = [38, 132, 255];
const MEASURE_RGB: [number, number, number] = [255, 214, 10];

/** Render Grids: each plane's outline and its grid, on the picture. */
export const drawVpGrids = (t: VpTarget, gridSize: number) => {
  const width = Math.max(1, Math.sqrt(t.kx * t.ky));
  const step = Math.max(1, gridSize);
  for (const p of t.scene.planes) {
    if (p.status === "invalid") continue;
    const seg = (x0: number, y0: number, x1: number, y1: number, w: number, alpha: number) => {
      const a = project(p.H, x0, y0);
      const b = project(p.H, x1, y1);
      if (a && b) drawLine(t, toBuf(t, a), toBuf(t, b), GRID_RGB, w, alpha);
    };
    const [x0, y0, x1, y1] = p.rect;
    // Lines sit on the surface's own grid, so they join up across planes that hang together.
    const lines = (from: number, to: number) => {
      const out: number[] = [];
      for (let v = Math.ceil(from / step) * step; v < to && out.length < 400; v += step) if (v > from) out.push(v);
      return out;
    };
    for (const x of lines(x0, x1)) seg(x, y0, x, y1, width, 0.7);
    for (const y of lines(y0, y1)) seg(x0, y, x1, y, width, 0.7);
    seg(x0, y0, x1, y0, width * 1.5, 1);
    seg(x1, y0, x1, y1, width * 1.5, 1);
    seg(x1, y1, x0, y1, width * 1.5, 1);
    seg(x0, y1, x0, y0, width * 1.5, 1);
  }
};

/** 3 × 5 digits for the measurements' labels. Each row is three bits. */
const GLYPHS: Record<string, number[]> = {
  "0": [7, 5, 5, 5, 7],
  "1": [2, 6, 2, 2, 7],
  "2": [7, 1, 7, 4, 7],
  "3": [7, 1, 7, 1, 7],
  "4": [5, 5, 7, 1, 1],
  "5": [7, 4, 7, 1, 7],
  "6": [7, 4, 7, 5, 7],
  "7": [7, 1, 1, 2, 2],
  "8": [7, 5, 7, 5, 7],
  "9": [7, 5, 7, 1, 7],
  ".": [0, 0, 0, 0, 2],
  "-": [0, 0, 7, 0, 0],
  "°": [7, 5, 7, 0, 0],
  " ": [0, 0, 0, 0, 0],
};

const drawText = (t: VpTarget, text: string, at: Pt, size: number, rgb: [number, number, number]) => {
  const s = Math.max(1, Math.round(size));
  let x = Math.round(at[0]);
  const y = Math.round(at[1]);
  const put = (px: number, py: number, c: [number, number, number]) => {
    if (px < t.pad || py < t.pad || px >= t.width - t.pad || py >= t.height - t.pad) return;
    const p = (py * t.width + px) * 4;
    t.data[p] = c[0];
    t.data[p + 1] = c[1];
    t.data[p + 2] = c[2];
    t.data[p + 3] = 255;
  };
  // A dark plate behind, so the figures read on any picture.
  const w = text.length * 4 * s + s;
  for (let j = -s; j < 6 * s; j += 1) for (let i = -s; i < w; i += 1) put(x + i, y + j, [20, 20, 20]);
  for (const chr of text) {
    const rows = GLYPHS[chr] ?? GLYPHS[" "];
    for (let r = 0; r < 5; r += 1) for (let c = 0; c < 3; c += 1) if (rows[r] & (4 >> c)) for (let j = 0; j < s; j += 1) for (let i = 0; i < s; i += 1) put(x + c * s + i, y + r * s + j, rgb);
    x += 4 * s;
  }
};

/** Render Measurements: each one's line, end ticks, length and angle. */
export const drawVpMeasures = (t: VpTarget, s: Pick<VanishingPointSettings, "measures" | "measureScale">) => {
  const width = Math.max(1, Math.sqrt(t.kx * t.ky) * 1.5);
  for (const m of s.measures) {
    const planes = usable(t.scene, m.group);
    const at = (x: number, y: number) => {
      const p = planeAt(planes, x, y) ?? planes[0];
      const q = p ? project(p.H, x, y) : null;
      return q ? toBuf(t, q) : null;
    };
    const a = at(m.a[0], m.a[1]);
    const b = at(m.b[0], m.b[1]);
    if (!a || !b) continue;
    // In steps, so a measurement that crosses a corner bends with the planes.
    let prev = a;
    for (let k = 1; k <= 16; k += 1) {
      const q = at(m.a[0] + ((m.b[0] - m.a[0]) * k) / 16, m.a[1] + ((m.b[1] - m.a[1]) * k) / 16);
      if (!q) continue;
      drawLine(t, prev, q, MEASURE_RGB, width);
      prev = q;
    }
    const v = measureOf(m, s.measureScale);
    drawText(t, `${v.length.toFixed(1)} ${v.angle.toFixed(1)}°`, [(a[0] + b[0]) / 2 + 4 * width, (a[1] + b[1]) / 2 + 4 * width], width * 1.4, MEASURE_RGB);
  }
};

/** Run Vanishing Point: every edit, in order, then the grids and measurements if they are to be drawn. */
export const vanishingPoint = (img: Pixels, s: VanishingPointSettings, pxScale = 1, pad = 0): Pixels => {
  const grids = s.renderGrids && s.planes.length > 0;
  const measures = s.renderMeasurements && s.measures.length > 0;
  if (!s.ops.length && !grids && !measures) return img;
  const out: Pixels = { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
  const t = vpTarget(out, s, pxScale, pad);
  s.ops.forEach((op, i) => {
    progressSpan(i / s.ops.length, (i + 1) / s.ops.length, () => applyVpOp(t, op, s.images));
  });
  if (grids) drawVpGrids(t, s.gridSize);
  if (measures) drawVpMeasures(t, s);
  return out;
};
