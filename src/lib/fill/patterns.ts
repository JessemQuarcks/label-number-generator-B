/**
 * Pattern fills: the preset tiles drawn straight into pixels, tiles defined
 * from the picture (Edit ▸ Define Pattern…), and Photoshop's scripted
 * layouts — brick, cross weave, symmetry, random and spiral.
 *
 * Patterns are anchored to the label, not to a layer, so fills made at
 * different times or on different layers line up, as in Photoshop.
 */
import type { PatternKind, PatternSpec } from "../../types";
import type { Rgba } from "./blend";
import { hexRgb } from "./blend";
import type { FillPatternSettings } from "./settings";

/** Label mm → target px, and back: both affine. */
export interface Affine {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const applyAffine = (m: Affine, x: number, y: number) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f });

/** The affine map behind any `toPx`, measured at three points. */
export const affineOf = (toPx: (p: { x: number; y: number }) => { x: number; y: number }): Affine => {
  const o = toPx({ x: 0, y: 0 });
  const ex = toPx({ x: 1, y: 0 });
  const ey = toPx({ x: 0, y: 1 });
  return { a: ex.x - o.x, b: ex.y - o.y, c: ey.x - o.x, d: ey.y - o.y, e: o.x, f: o.y };
};

export const invertAffine = (m: Affine): Affine => {
  const det = m.a * m.d - m.b * m.c || 1e-12;
  const a = m.d / det;
  const b = -m.b / det;
  const c = -m.c / det;
  const d = m.a / det;
  return { a, b, c, d, e: -(a * m.e + c * m.f), f: -(b * m.e + d * m.f) };
};

/* ---------- preset tiles ---------- */

const SQRT2 = Math.SQRT2;

/** Whether a point of the unit tile is inside the preset's ink — matches `patternSvg`. */
const ink = (kind: PatternKind, x: number, y: number): boolean => {
  switch (kind) {
    case "checker":
      return x < 0.5 === y < 0.5;
    case "stripes":
      return x < 0.5;
    case "diagonal": {
      const t = x + y;
      return Math.abs(t - Math.round(t)) / SQRT2 <= 0.125;
    }
    case "dots":
      return (x - 0.5) ** 2 + (y - 0.5) ** 2 <= 0.0625;
    case "grid":
      return x < 0.08 || y < 0.08;
    case "crosshatch":
      return Math.abs(x - y) / SQRT2 <= 0.05 || Math.abs(x + y - 1) / SQRT2 <= 0.05;
    case "waves":
      return Math.abs(y - (0.5 - 0.225 * Math.sin(2 * Math.PI * x))) <= 0.07;
    case "triangles":
      return Math.abs(x - 0.5) <= y / 2;
  }
};

/** A preset tile at `size`×`size` px, anti-aliased (4×4 samples a pixel). */
export const presetTile = (spec: PatternSpec, size: number): Rgba => {
  const n = Math.max(2, Math.min(1024, Math.round(size)));
  const data = new Uint8ClampedArray(n * n * 4);
  const fg = hexRgb(spec.foreground);
  const transparent = spec.background === "none";
  const bg = transparent ? fg : hexRgb(spec.background);
  const S = 4;
  for (let py = 0; py < n; py += 1) {
    for (let px = 0; px < n; px += 1) {
      let hits = 0;
      for (let sy = 0; sy < S; sy += 1) {
        for (let sx = 0; sx < S; sx += 1) {
          if (ink(spec.kind, (px + (sx + 0.5) / S) / n, (py + (sy + 0.5) / S) / n)) hits += 1;
        }
      }
      const t = hits / (S * S);
      const i = (py * n + px) * 4;
      if (transparent) {
        data[i] = fg[0];
        data[i + 1] = fg[1];
        data[i + 2] = fg[2];
        data[i + 3] = Math.round(t * 255);
      } else {
        data[i] = Math.round(bg[0] + (fg[0] - bg[0]) * t);
        data[i + 1] = Math.round(bg[1] + (fg[1] - bg[1]) * t);
        data[i + 2] = Math.round(bg[2] + (fg[2] - bg[2]) * t);
        data[i + 3] = 255;
      }
    }
  }
  return { width: n, height: n, data };
};

/* ---------- laying the pattern out ---------- */

/** A tile and its size on the label. */
export interface PatternTile {
  img: Rgba;
  /** mm, before the fill's own scale. */
  widthMm: number;
  heightMm: number;
}

/** Bilinear sample with wrap-around; writes RGBA (premultiplied-safe enough for tiles) into `out`. */
const sampleWrap = (img: Rgba, x: number, y: number, out: number[]) => {
  const { width: w, height: h, data } = img;
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const xa = ((x0 % w) + w) % w;
  const xb = (xa + 1) % w;
  const ya = ((y0 % h) + h) % h;
  const yb = (ya + 1) % h;
  const i00 = (ya * w + xa) * 4;
  const i10 = (ya * w + xb) * 4;
  const i01 = (yb * w + xa) * 4;
  const i11 = (yb * w + xb) * 4;
  // Premultiply so transparent texels don't bleed their colour.
  const a00 = data[i00 + 3] * (1 - tx) * (1 - ty);
  const a10 = data[i10 + 3] * tx * (1 - ty);
  const a01 = data[i01 + 3] * (1 - tx) * ty;
  const a11 = data[i11 + 3] * tx * ty;
  const a = a00 + a10 + a01 + a11;
  out[3] = a;
  if (a <= 0) {
    out[0] = out[1] = out[2] = 0;
    return;
  }
  for (let c = 0; c < 3; c += 1) out[c] = (data[i00 + c] * a00 + data[i10 + c] * a10 + data[i01 + c] * a01 + data[i11 + c] * a11) / a;
};

/** A small, fast, seeded PRNG (mulberry32), so a Random fill can be repeated exactly. */
export const seeded = (seed: number) => {
  let s = seed >>> 0 || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export interface PatternRenderInput {
  width: number;
  height: number;
  /** Target px → label mm. */
  toLabel: Affine;
  tile: PatternTile;
  settings: FillPatternSettings;
  /** Only pixels inside these bounds (px, x1/y1 exclusive) are drawn. */
  bounds: { x0: number; y0: number; x1: number; y1: number };
}

/** The pattern over a target, as RGBA ready for `compositeFill`. */
export const renderPattern = ({ width, height, toLabel, tile, settings, bounds }: PatternRenderInput): Rgba => {
  const out = new Uint8ClampedArray(width * height * 4);
  const k = Math.max(0.01, settings.scale / 100);
  const tw = Math.max(0.01, tile.widthMm * k);
  const th = Math.max(0.01, tile.heightMm * k);
  const rad = (-settings.angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const iw = tile.img.width;
  const ih = tile.img.height;
  const s = [0, 0, 0, 0];
  const script = settings.script;

  if (script === "random" || script === "spiral") {
    stampInstances(out, { width, height, toLabel, tile, settings, bounds }, tw, th);
    return { width, height, data: out };
  }

  for (let y = bounds.y0; y < bounds.y1; y += 1) {
    for (let x = bounds.x0; x < bounds.x1; x += 1) {
      const l = applyAffine(toLabel, x + 0.5, y + 0.5);
      // Into pattern space: rotate about the label origin, then in tile units.
      const U = (l.x * cos - l.y * sin) / tw;
      const V = (l.x * sin + l.y * cos) / th;
      const j = Math.floor(V);
      let u = U;
      if (script === "brick" && j % 2 !== 0) u += 0.5;
      const i = Math.floor(u);
      let fu = u - i;
      let fv = V - j;
      if (script === "cross-weave" && (i + j) % 2 !== 0) {
        const t = fu;
        fu = fv;
        fv = 1 - t;
      } else if (script === "symmetry") {
        if (i % 2 !== 0) fu = 1 - fu;
        if (j % 2 !== 0) fv = 1 - fv;
      }
      sampleWrap(tile.img, fu * iw, fv * ih, s);
      const o = (y * width + x) * 4;
      out[o] = s[0];
      out[o + 1] = s[1];
      out[o + 2] = s[2];
      out[o + 3] = s[3];
    }
  }
  return { width, height, data: out };
};

interface Instance {
  /** Centre, label mm. */
  x: number;
  y: number;
  /** radians */
  rot: number;
  scale: number;
}

/** Random and Spiral: separate tiles, each placed, turned and sized on its own. */
const stampInstances = (out: Uint8ClampedArray, input: PatternRenderInput, tw: number, th: number) => {
  const { width, toLabel, tile, settings, bounds } = input;
  const toPx = invertAffine(toLabel);
  // The area's extent on the label.
  const corners = [
    applyAffine(toLabel, bounds.x0, bounds.y0),
    applyAffine(toLabel, bounds.x1, bounds.y0),
    applyAffine(toLabel, bounds.x0, bounds.y1),
    applyAffine(toLabel, bounds.x1, bounds.y1),
  ];
  const minX = Math.min(...corners.map((p) => p.x));
  const maxX = Math.max(...corners.map((p) => p.x));
  const minY = Math.min(...corners.map((p) => p.y));
  const maxY = Math.max(...corners.map((p) => p.y));
  const base = (settings.angle * Math.PI) / 180;
  const vary = settings.variation / 100;
  const rand = seeded(settings.seed * 7919 + 17);
  const instances: Instance[] = [];
  const cell = Math.max(tw, th);

  if (settings.script === "random") {
    const area = (maxX - minX + cell) * (maxY - minY + cell);
    const count = Math.min(20000, Math.max(1, Math.round((area / (tw * th)) * (settings.density / 100))));
    for (let n = 0; n < count; n += 1) {
      instances.push({
        x: minX - cell / 2 + rand() * (maxX - minX + cell),
        y: minY - cell / 2 + rand() * (maxY - minY + cell),
        rot: base + (rand() - 0.5) * 2 * Math.PI * vary,
        scale: Math.max(0.1, 1 + (rand() - 0.5) * 1.5 * vary),
      });
    }
  } else {
    // Archimedean spiral from the middle; tiles a tile apart along it, turns a tile apart.
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const reach = Math.hypot(maxX - minX, maxY - minY) / 2 + cell;
    const gap = cell * (100 / Math.max(10, settings.density));
    const a = gap / (2 * Math.PI);
    let theta = 0;
    while (instances.length < 20000) {
      const r = a * theta;
      if (r > reach) break;
      instances.push({
        x: cx + r * Math.cos(theta),
        y: cy + r * Math.sin(theta),
        rot: base + theta + Math.PI / 2 + (rand() - 0.5) * Math.PI * vary * 0.25,
        scale: Math.max(0.1, 1 + (rand() - 0.5) * vary * 0.5),
      });
      // Step a tile's length along the curve.
      theta += gap / Math.max(gap, Math.hypot(r, a));
    }
  }

  const iw = tile.img.width;
  const ih = tile.img.height;
  const s = [0, 0, 0, 0];
  const pxPerMm = Math.hypot(toPx.a, toPx.b);
  for (const inst of instances) {
    const w = tw * inst.scale;
    const h = th * inst.scale;
    const c = applyAffine(toPx, inst.x, inst.y);
    const radius = (Math.hypot(w, h) / 2) * pxPerMm + 1;
    const x0 = Math.max(bounds.x0, Math.floor(c.x - radius));
    const x1 = Math.min(bounds.x1, Math.ceil(c.x + radius));
    const y0 = Math.max(bounds.y0, Math.floor(c.y - radius));
    const y1 = Math.min(bounds.y1, Math.ceil(c.y + radius));
    if (x0 >= x1 || y0 >= y1) continue;
    const cos = Math.cos(-inst.rot);
    const sin = Math.sin(-inst.rot);
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const l = applyAffine(toLabel, x + 0.5, y + 0.5);
        const dx = l.x - inst.x;
        const dy = l.y - inst.y;
        const u = (dx * cos - dy * sin) / w + 0.5;
        const v = (dx * sin + dy * cos) / h + 0.5;
        if (u < 0 || v < 0 || u >= 1 || v >= 1) continue;
        sampleWrap(tile.img, u * iw, v * ih, s);
        const as = s[3] / 255;
        if (as <= 0) continue;
        const o = (y * width + x) * 4;
        const ab = out[o + 3] / 255;
        const ao = as + ab * (1 - as);
        for (let ch = 0; ch < 3; ch += 1) out[o + ch] = (s[ch] * as + out[o + ch] * ab * (1 - as)) / ao;
        out[o + 3] = ao * 255;
      }
    }
  }
};

/* ---------- patterns defined from the picture ---------- */

export interface CustomPattern {
  id: string;
  name: string;
  /** PNG data URL of the tile. */
  src: string;
  /** The tile's size on the label, mm. */
  widthMm: number;
  heightMm: number;
}

export const FILL_PATTERNS_KEY = "label-number-generator:fill-patterns:v1";
export const MAX_CUSTOM_PATTERNS = 40;
/** Longest side of a stored tile, px — keeps storage small. */
export const CUSTOM_TILE_MAX_PX = 512;

const isPattern = (v: unknown): v is CustomPattern => {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.id === "string" &&
    typeof p.name === "string" &&
    typeof p.src === "string" &&
    p.src.startsWith("data:image/") &&
    typeof p.widthMm === "number" &&
    typeof p.heightMm === "number" &&
    p.widthMm > 0 &&
    p.heightMm > 0
  );
};

export const loadCustomPatterns = (): CustomPattern[] => {
  try {
    const raw = localStorage.getItem(FILL_PATTERNS_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter(isPattern).slice(0, MAX_CUSTOM_PATTERNS) : [];
  } catch {
    return [];
  }
};

export const saveCustomPatterns = (list: CustomPattern[]): boolean => {
  try {
    localStorage.setItem(FILL_PATTERNS_KEY, JSON.stringify(list.slice(0, MAX_CUSTOM_PATTERNS)));
    return true;
  } catch {
    return false; // storage full: the caller says so
  }
};
