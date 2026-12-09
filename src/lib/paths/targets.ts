/**
 * Which path the Pen tools edit, and the translation between how paths are
 * stored and the label millimetres the tools work in.
 *
 * - Paths panel paths (the Work Path, saved paths) are stored in label mm.
 * - A shape layer's outline is stored in fractions of its box, so the shape
 *   scales with the layer; built-in shapes (rectangle, star…) are turned
 *   into an editable path the first time they are edited, as Photoshop
 *   turns a live shape into a regular path.
 * - A vector mask is stored in fractions of the layer's mask frame.
 * - The path a type layer runs along is stored in fractions of its box, like
 *   a shape's outline; editing it reflows the type.
 *
 * Fractions map to the label through the layer's rotation, flips and
 * distortion, so the path is edited exactly where it is drawn.
 */
import type { DesignPath, LabelDesign, LabelElement, ShapeElement, TextElement, VectorPath } from "../../types";
import type { Pt } from "./bezier";
import { EMPTY_PATH, mapPath, parsePathD, pathBounds } from "./bezier";
import { shapePath } from "../shapes";
import { maskFrame, labelToMaskUv, maskUvToLabel } from "../masks";
import { apply, boxToLabel, hasDistort, hasWarp, invert } from "../transform";

export type PathTarget =
  | { kind: "design"; id: string }
  | { kind: "shape"; id: string }
  | { kind: "vmask"; id: string }
  /** The path a type layer runs along. */
  | { kind: "type"; id: string };

export const sameTarget = (a: PathTarget | null, b: PathTarget | null) =>
  !!a && !!b && a.kind === b.kind && a.id === b.id;

export const WORK_PATH_NAME = "Work Path";

export const designPaths = (design: LabelDesign): DesignPath[] => design.paths ?? [];
export const workPath = (design: LabelDesign) => designPaths(design).find((p) => p.work) ?? null;

/** A shape layer's outline in box fractions: its stored path, or its built-in shape traced. */
export const shapeFractions = (el: ShapeElement): VectorPath => {
  if ((el.shape ?? "rectangle") === "path") return el.path ?? EMPTY_PATH;
  const w = Math.max(el.width, 1e-6);
  const h = Math.max(el.height, 1e-6);
  const d = shapePath(el.shape ?? "rectangle", w, h, { sides: el.sides, innerRadius: el.innerRadius, cornerRadius: el.border.radius });
  return mapPath(parsePathD(d), (p) => ({ x: p.x / w, y: p.y / h }));
};

/** Fractions of the box → label mm, as drawn. */
const boxFractionToLabel = (el: LabelElement) => {
  const m = boxToLabel(el);
  return (p: Pt) => apply(m, { x: el.x + p.x * el.width, y: el.y + p.y * el.height });
};

const labelToBoxFraction = (el: LabelElement) => {
  const inv = invert(boxToLabel(el));
  return (p: Pt) => {
    const b = inv ? apply(inv, p) : p;
    return { x: (b.x - el.x) / Math.max(el.width, 1e-9), y: (b.y - el.y) / Math.max(el.height, 1e-9) };
  };
};

/** The target's path in label mm, or null if the target no longer exists. */
export const readTarget = (design: LabelDesign, target: PathTarget): VectorPath | null => {
  if (target.kind === "design") return designPaths(design).find((p) => p.id === target.id)?.path ?? null;
  const el = design.elements.find((e) => e.id === target.id);
  if (!el) return null;
  if (target.kind === "shape") {
    if (el.type !== "shape") return null;
    return mapPath(shapeFractions(el), boxFractionToLabel(el));
  }
  if (target.kind === "type") {
    return el.type === "text" && el.textPath ? mapPath(el.textPath.path, boxFractionToLabel(el)) : null;
  }
  if (!el.vectorMask) return null;
  const frame = maskFrame(el);
  return mapPath(el.vectorMask.path, (p) => maskUvToLabel(el, frame, p.x, p.y));
};

/** A vector mask's path (label mm) in mask-frame fractions. */
export const toMaskFractions = (el: LabelElement, path: VectorPath): VectorPath => {
  const frame = maskFrame(el);
  return mapPath(path, (p) => {
    const { u, v } = labelToMaskUv(el, frame, p.x, p.y);
    return { x: u, y: v };
  });
};

/** Smallest box a path shape keeps, mm, so a flat line still has a box. */
const MIN_BOX_MM = 0.05;

/**
 * `path` (label mm) as fractions of `el`'s box. On a plain (unrotated or
 * rotated, but not distorted or warped) layer the box is refitted to the
 * path, so handles and hit-testing follow it; the position is corrected so
 * the drawing stays exactly where it is.
 */
export const fitBoxToPath = (
  el: LabelElement,
  path: VectorPath
): { path: VectorPath; box?: { x: number; y: number; width: number; height: number } } => {
  if (hasDistort(el) || hasWarp(el)) return { path: mapPath(path, labelToBoxFraction(el)) };
  // The outline in box space (label mm as if untransformed).
  const inv = invert(boxToLabel(el));
  const boxSpace = inv ? mapPath(path, (p) => apply(inv, p)) : path;
  const b = pathBounds(boxSpace) ?? { x: el.x, y: el.y, width: 0, height: 0 };
  const width = Math.max(MIN_BOX_MM, b.width);
  const height = Math.max(MIN_BOX_MM, b.height);
  const x = b.x - (width - b.width) / 2;
  const y = b.y - (height - b.height) / 2;
  // Rotation and flips turn about the box centre, which moves with the box.
  // Moving box and outline together by s = before(q) − after(q) puts every
  // point back where it was drawn: after'(q + s) = after(q) + s = before(q).
  const moved = { ...el, x, y, width, height } as LabelElement;
  const probe = { x, y };
  const was = apply(boxToLabel(el), probe);
  const now = apply(boxToLabel(moved), probe);
  const dx = was.x - now.x;
  const dy = was.y - now.y;
  const fractions = mapPath(boxSpace, (p) => ({ x: (p.x - x) / width, y: (p.y - y) / height }));
  const round = (n: number) => Math.round(n * 10000) / 10000;
  return { path: fractions, box: { x: round(x + dx), y: round(y + dy), width: round(width), height: round(height) } };
};

/** The patch that gives a shape layer `path` (label mm) as its outline. */
export const shapePatch = (el: ShapeElement, path: VectorPath): Partial<ShapeElement> => {
  const fit = fitBoxToPath(el, path);
  return { shape: "path", path: fit.path, ...fit.box };
};

/** The patch that sets a type layer along `path` (label mm), keeping its anchor and direction. */
export const typePatch = (el: TextElement, path: VectorPath): Partial<TextElement> => {
  const fit = fitBoxToPath(el, path);
  return { textPath: { ...el.textPath, path: fit.path }, ...fit.box };
};

/** The element patch for writing `path` (label mm) to an element target. */
export const elementPatch = (el: LabelElement, target: PathTarget, path: VectorPath): Partial<LabelElement> | null => {
  if (target.kind === "shape") return el.type === "shape" ? (shapePatch(el, path) as Partial<LabelElement>) : null;
  if (target.kind === "vmask") {
    return { vectorMask: { enabled: el.vectorMask?.enabled ?? true, path: toMaskFractions(el, path) } };
  }
  if (target.kind === "type") return el.type === "text" && el.textPath ? (typePatch(el, path) as Partial<LabelElement>) : null;
  return null;
};

/** A design's paths with one replaced (or added). */
export const withDesignPath = (paths: DesignPath[], next: DesignPath): DesignPath[] =>
  paths.some((p) => p.id === next.id) ? paths.map((p) => (p.id === next.id ? next : p)) : [...paths, next];

/** A name like "Path 3" that the design does not use yet. */
export const nextPathName = (design: LabelDesign, base = "Path") => {
  const used = new Set(designPaths(design).map((p) => p.name));
  for (let i = 1; ; i += 1) if (!used.has(`${base} ${i}`)) return `${base} ${i}`;
};

/** "Shape 4": the next number not yet used by a layer called "Shape N". */
export const nextShapeName = (design: LabelDesign) => {
  const used = new Set(design.elements.map((e) => e.name));
  for (let i = 1; ; i += 1) if (!used.has(`Shape ${i}`)) return `Shape ${i}`;
};

/** Every path the Paths panel lists for the current layer selection. */
export interface PathEntry {
  target: PathTarget;
  name: string;
  kind: "work" | "saved" | "shape" | "vmask" | "type";
  path: VectorPath;
}

export const pathEntries = (design: LabelDesign, selected: LabelElement | null): PathEntry[] => {
  const entries: PathEntry[] = [];
  if (selected?.type === "shape") {
    const path = readTarget(design, { kind: "shape", id: selected.id });
    if (path) entries.push({ target: { kind: "shape", id: selected.id }, name: `${selected.name} Shape Path`, kind: "shape", path });
  }
  if (selected?.type === "text" && selected.textPath) {
    const path = readTarget(design, { kind: "type", id: selected.id });
    if (path) entries.push({ target: { kind: "type", id: selected.id }, name: `${selected.name} Type Path`, kind: "type", path });
  }
  if (selected?.vectorMask) {
    const path = readTarget(design, { kind: "vmask", id: selected.id });
    if (path) entries.push({ target: { kind: "vmask", id: selected.id }, name: `${selected.name} Vector Mask`, kind: "vmask", path });
  }
  for (const p of designPaths(design)) {
    entries.push({ target: { kind: "design", id: p.id }, name: p.name, kind: p.work ? "work" : "saved", path: p.path });
  }
  return entries;
};
