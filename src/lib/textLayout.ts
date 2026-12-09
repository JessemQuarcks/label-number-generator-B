/**
 * Text layout shared by the label render and the editor: the CSS a
 * typography turns into, the paragraphs a text breaks into, point text —
 * text placed with a click, which never wraps and whose box simply follows
 * what was typed — and type on a path.
 */
import type { CSSProperties } from "react";
import type { LabelDesign, LabelElement, Subpath, TextElement, TextPath, Typography, VectorPath } from "../types";
import { PX_PER_MM } from "./units";
import { isRecord } from "./sanitize";
import { cubicLength, segment, segmentCount, subpathD } from "./paths/bezier";
import { normalizeVectorPath } from "./paths/normalize";
import { reverseSubpath } from "./paths/edit";

/** Millimetres in a point. */
export const MM_PER_PT = 25.4 / 72;

/**
 * Few fonts carry real small capitals, so the browser draws them from the
 * capitals. The app's root style turns font synthesis off; a layer that asks
 * for small caps turns just that part back on, on screen as on paper.
 */
const SMALL_CAPS: CSSProperties = { fontVariantCaps: "small-caps", fontSynthesisSmallCaps: "auto" };

const decoration = (t: Typography) =>
  [t.underline ? "underline" : "", t.strikethrough ? "line-through" : ""].filter(Boolean).join(" ") || "none";

export const typographyToCss = (t: Typography): CSSProperties => ({
  fontFamily: t.fontFamily,
  fontSize: `${t.fontSize}pt`,
  fontWeight: t.fontWeight,
  fontStyle: t.italic ? "italic" : "normal",
  textDecoration: decoration(t),
  color: t.color,
  textAlign: t.align,
  letterSpacing: `${t.letterSpacing}pt`,
  lineHeight: t.lineHeight,
  textTransform: t.textTransform,
  ...(t.smallCaps ? SMALL_CAPS : {}),
  justifyContent:
    t.verticalAlign === "top"
      ? "flex-start"
      : t.verticalAlign === "bottom"
        ? "flex-end"
        : "center",
});

/** One block of a text layer: the whole text, or one paragraph of it. */
export interface TextBlock {
  text: string;
  style?: CSSProperties;
}

const pt = (n: number) => `${n}pt`;

/**
 * What a text layer's box holds. Plain text is one block, exactly as typed.
 * Once a paragraph setting is in play (indents, space before or after) each
 * line break starts a paragraph of its own, so the setting applies to every
 * one of them rather than to the layer as a whole.
 */
export const textBlocks = (text: string, t: Typography): TextBlock[] => {
  const shift: CSSProperties | undefined = t.baselineShift
    ? { position: "relative", top: pt(-t.baselineShift) }
    : undefined;
  const formatted = !!(t.indentLeft || t.indentRight || t.indentFirst || t.spaceBefore || t.spaceAfter);
  if (!formatted) return [{ text, style: shift }];
  const style: CSSProperties = {
    display: "block",
    ...shift,
    ...(t.indentLeft ? { marginLeft: pt(t.indentLeft) } : {}),
    ...(t.indentRight ? { marginRight: pt(t.indentRight) } : {}),
    ...(t.indentFirst ? { textIndent: pt(t.indentFirst) } : {}),
    ...(t.spaceBefore ? { marginTop: pt(t.spaceBefore) } : {}),
    ...(t.spaceAfter ? { marginBottom: pt(t.spaceAfter) } : {}),
  };
  // A blank line is still a paragraph one line tall: a zero-width space holds it open.
  return text.split("\n").map((line) => ({ text: line || "\u200b", style }));
};

export const isPathText = (el: LabelElement): el is TextElement & { textPath: TextPath } =>
  el.type === "text" && !!el.textPath;

export const isPointText = (el: LabelElement): el is TextElement & { textMode: "point" } =>
  el.type === "text" && el.textMode === "point" && !el.textPath;

const MAX_FONT_PT = 400;
const MIN_FONT_PT = 1;

/**
 * The size, in mm, point text takes when nothing wraps it. Null where text
 * cannot be measured (no DOM, or one without layout).
 */
export const measurePointText = (text: string, typography: Typography): { width: number; height: number } | null => {
  if (typeof document === "undefined" || !document.body) return null;
  const node = document.createElement("div");
  Object.assign(node.style, typographyToCss(typography), {
    position: "absolute",
    left: "-99999px",
    top: "0",
    visibility: "hidden",
    pointerEvents: "none",
    display: "flex",
    flexDirection: "column",
    whiteSpace: "pre",
    width: "max-content",
  });
  // An empty layer still stands one line tall.
  for (const block of textBlocks(text || " ", typography)) {
    const span = document.createElement("span");
    span.textContent = block.text;
    if (block.style) Object.assign(span.style, block.style);
    node.appendChild(span);
  }
  document.body.appendChild(node);
  const rect = node.getBoundingClientRect();
  node.remove();
  if (!(rect.width > 0 && rect.height > 0)) return null;
  // Rounded up, so the box is never a hair narrower than the text.
  const up = (px: number) => Math.ceil((px / PX_PER_MM) * 100) / 100;
  return { width: up(rect.width), height: up(rect.height) };
};

/**
 * Keep point text and its box in step after an edit. Typing or restyling
 * resizes the box around the text, growing away from the aligned edge;
 * resizing the box (handles, Free Transform, the size fields) scales the
 * type instead, as Photoshop does.
 */
export const fitPointText = (prev: LabelDesign, next: LabelDesign): LabelDesign => {
  if (prev.elements === next.elements) return next;
  const before = new Map(prev.elements.map((e) => [e.id, e]));
  let changed = false;
  const elements = next.elements.map((el) => {
    if (isPathText(el)) {
      const scaled = scalePathText(before.get(el.id), el);
      if (scaled !== el) changed = true;
      return scaled;
    }
    if (!isPointText(el)) return el;
    const was = before.get(el.id);
    // A new layer arrives already fitted by whoever placed it.
    if (!was || was === el || was.type !== "text") return el;
    const edited = was.text !== el.text || was.typography !== el.typography || was.textMode !== el.textMode;
    const rw = was.width > 0 ? el.width / was.width : 1;
    const rh = was.height > 0 ? el.height / was.height : 1;
    const resized = Math.abs(rw - 1) > 1e-6 || Math.abs(rh - 1) > 1e-6;
    if (!edited && !resized) return el;
    let typography = el.typography;
    if (!edited) {
      const ratio = Math.abs(rw - 1) > 1e-6 ? rw : rh;
      const fontSize = Math.min(MAX_FONT_PT, Math.max(MIN_FONT_PT, Math.round(typography.fontSize * ratio * 100) / 100));
      typography = { ...typography, fontSize };
    }
    const size = measurePointText(el.text, typography);
    if (!size) return el;
    let x = el.x;
    if (edited) {
      const spare = el.width - size.width;
      if (typography.align === "center") x += spare / 2;
      else if (typography.align === "right") x += spare;
    }
    changed = true;
    return { ...el, typography, x: Math.round(x * 1000) / 1000, width: size.width, height: size.height };
  });
  return changed ? { ...next, elements } : next;
};

/* -------------------------------------------------------------------------
 * Type on a path
 * ---------------------------------------------------------------------- */

/** A type layer's path, read back from a save: null unless it can carry type. */
export const normalizeTextPath = (value: unknown): TextPath | undefined => {
  if (!isRecord(value)) return undefined;
  const path = normalizeVectorPath(value.path);
  if (!path) return undefined;
  const out: TextPath = { path };
  if (typeof value.offset === "number" && Number.isFinite(value.offset)) {
    out.offset = Math.min(100, Math.max(0, value.offset));
  }
  if (value.flip === true) out.flip = true;
  return out;
};

/** The component the type runs along: the first that has a segment. */
export const typeSubpath = (path: VectorPath): { sub: number; subpath: Subpath } | null => {
  const sub = path.subpaths.findIndex((sp) => segmentCount(sp) > 0);
  return sub < 0 ? null : { sub, subpath: path.subpaths[sub] };
};

/** How far along a component a point on it lies, 0–100 percent of its length. */
export const offsetAlong = (sp: Subpath, seg: number, t: number): number => {
  const n = segmentCount(sp);
  let before = 0;
  let total = 0;
  for (let i = 0; i < n; i += 1) {
    const c = segment(sp, i);
    const len = cubicLength(c);
    total += len;
    if (i < seg) before += len;
    else if (i === seg) before += len * Math.min(1, Math.max(0, t));
  }
  return total > 0 ? Math.round((before / total) * 1000) / 10 : 0;
};

const ANCHOR_OFFSET = { left: 0, center: 50, right: 100, justify: 0 } as const;
const ANCHOR = { left: "start", center: "middle", right: "end", justify: "start" } as const;

/** Type on a path is one line: its capitalisation applied, line breaks read as spaces. */
export const pathTextContent = (text: string, t: Typography): string => {
  const line = text.replace(/\s*\n\s*/g, " ");
  switch (t.textTransform) {
    case "uppercase":
      return line.toUpperCase();
    case "lowercase":
      return line.toLowerCase();
    case "capitalize":
      return line.replace(/(^|[\s\-(["'[])(\p{L})/gu, (_, lead: string, letter: string) => lead + letter.toUpperCase());
    default:
      return line;
  }
};

export interface PathTextLayout {
  /** The path, in mm from the layer box's top-left corner. */
  d: string;
  text: string;
  anchor: "start" | "middle" | "end";
  /** Percent of the path's length. */
  startOffset: number;
  /** mm, across the path: negative lifts the type off it. */
  dy: number;
  /** In mm, for an SVG whose user unit is the millimetre. */
  style: CSSProperties;
}

/** Everything the SVG that draws type on a path needs, or null when the path cannot carry type. */
export const pathTextLayout = (el: TextElement & { textPath: TextPath }): PathTextLayout | null => {
  const found = typeSubpath(el.textPath.path);
  if (!found) return null;
  const t = el.typography;
  const w = Math.max(el.width, 1e-6);
  const h = Math.max(el.height, 1e-6);
  // Flipping reverses the path: the type runs back along it, on its other side.
  const flip = !!el.textPath.flip;
  const sp = flip ? reverseSubpath({ subpaths: [found.subpath] }, 0).subpaths[0] : found.subpath;
  // A chosen anchor stays at the same spot on the path whichever way the type runs.
  const chosen = el.textPath.offset;
  const startOffset = chosen === undefined ? ANCHOR_OFFSET[t.align] : flip ? 100 - chosen : chosen;
  return {
    d: subpathD(sp, (p) => ({ x: p.x * w, y: p.y * h })),
    text: pathTextContent(el.text, t),
    anchor: ANCHOR[t.align],
    startOffset,
    dy: -(t.baselineShift ?? 0) * MM_PER_PT,
    style: {
      fontFamily: t.fontFamily,
      fontSize: `${t.fontSize * MM_PER_PT}px`,
      fontWeight: t.fontWeight,
      fontStyle: t.italic ? "italic" : "normal",
      textDecoration: decoration(t),
      letterSpacing: `${t.letterSpacing * MM_PER_PT}px`,
      fill: t.color,
      whiteSpace: "pre",
      ...(t.smallCaps ? SMALL_CAPS : {}),
    },
  };
};

/**
 * Resizing a path-type layer's box (handles, Free Transform, the size
 * fields) stretches its path with it; the type scales along, as Photoshop
 * scales it. Editing the path itself also moves the box, but leaves the type
 * the size it was.
 */
const scalePathText = (was: LabelElement | undefined, el: TextElement & { textPath: TextPath }): LabelElement => {
  if (!was || was === el || was.type !== "text" || !was.textPath) return el;
  if (was.textPath !== el.textPath || was.typography !== el.typography || was.text !== el.text) return el;
  const rw = was.width > 0 ? el.width / was.width : 1;
  const rh = was.height > 0 ? el.height / was.height : 1;
  if (Math.abs(rw - 1) <= 1e-6 && Math.abs(rh - 1) <= 1e-6) return el;
  // A near-flat path has a sliver of a box one way; the long side is the honest measure.
  const ratio = was.width >= was.height ? rw : rh;
  if (!(ratio > 0) || Math.abs(ratio - 1) <= 1e-6) return el;
  const fontSize = Math.min(MAX_FONT_PT, Math.max(MIN_FONT_PT, Math.round(el.typography.fontSize * ratio * 100) / 100));
  return fontSize === el.typography.fontSize ? el : { ...el, typography: { ...el.typography, fontSize } };
};
