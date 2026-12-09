/**
 * Clone Stamp geometry: where a destination point takes its pixels from.
 *
 * Alt-click sets the source point S. A stroke that starts at D paints, at
 * every point p, the pixel found at
 *
 *     A(p) = S + T⁻¹ (p − D)
 *
 * where T is the Clone Source transform (scale, rotation, flips) — how the
 * sample is laid down. With Aligned on, D is fixed by the first stroke after
 * the source was set, so later strokes carry on from where the sample
 * already is; with it off, every stroke starts again from S.
 *
 * Everything here is in label mm; the canvas code maps it into pixels.
 */
import type { Affine } from "../fill/patterns";
import { applyAffine, invertAffine } from "../fill/patterns";
import type { CloneSettings } from "./settings";

export type { Affine };
export { applyAffine, invertAffine };

export interface Pt {
  x: number;
  y: number;
}

export const IDENTITY: Affine = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/** `m ∘ n`: apply n first, then m. */
export const multiplyAffine = (m: Affine, n: Affine): Affine => ({
  a: m.a * n.a + m.c * n.b,
  b: m.b * n.a + m.d * n.b,
  c: m.a * n.c + m.c * n.d,
  d: m.b * n.c + m.d * n.d,
  e: m.a * n.e + m.c * n.f + m.e,
  f: m.b * n.e + m.d * n.f + m.f,
});

export const scaleAffine = (sx: number, sy = sx): Affine => ({ a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 });

export const translateAffine = (x: number, y: number): Affine => ({ a: 1, b: 0, c: 0, d: 1, e: x, f: y });

/** The Clone Source transform T: how a sample is laid down (scale, rotate, flip), about the origin. */
export const sourceTransform = (s: Pick<CloneSettings, "scaleX" | "scaleY" | "angle" | "flipX" | "flipY">): Affine => {
  const sx = (Math.max(1, s.scaleX) / 100) * (s.flipX ? -1 : 1);
  const sy = (Math.max(1, s.scaleY) / 100) * (s.flipY ? -1 : 1);
  const r = (s.angle * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  // Rotate after scaling: R · diag(sx, sy).
  return { a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy, e: 0, f: 0 };
};

/** A: destination label mm → source label mm, for source point S and destination anchor D. */
export const cloneMap = (source: Pt, dest: Pt, s: Pick<CloneSettings, "scaleX" | "scaleY" | "angle" | "flipX" | "flipY">): Affine => {
  const inv = invertAffine(sourceTransform(s));
  // S + T⁻¹ (p − D)
  return multiplyAffine(translateAffine(source.x, source.y), multiplyAffine(inv, translateAffine(-dest.x, -dest.y)));
};

/**
 * Where the clone source stands: the point Alt-clicked, and (with Aligned)
 * the destination fixed by the first stroke after it.
 */
export interface CloneSource {
  /** The design it was set on: a source never carries over to another document. */
  designId: string;
  point: Pt;
  /** Aligned: where the first stroke began. Null until then. */
  anchor: Pt | null;
}

/** The destination anchor a stroke starting at `start` uses, and the source state after it. */
export const strokeAnchor = (src: CloneSource, start: Pt, aligned: boolean): { dest: Pt; next: CloneSource } => {
  if (!aligned) return { dest: start, next: { ...src, anchor: null } };
  if (src.anchor) return { dest: src.anchor, next: src };
  return { dest: start, next: { ...src, anchor: start } };
};

/** A for the pointer at `at` when not painting: the source point sits under the brush until a stroke anchors it. */
export const hoverMap = (src: CloneSource, at: Pt, s: CloneSettings): Affine =>
  cloneMap(src.point, s.aligned && src.anchor ? src.anchor : at, s);
