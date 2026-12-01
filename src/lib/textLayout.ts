/**
 * Text layout shared by the label render and the editor: the CSS a
 * typography turns into, and point text — text placed with a click, which
 * never wraps and whose box simply follows what was typed.
 */
import type { CSSProperties } from "react";
import type { LabelDesign, LabelElement, TextElement, Typography } from "../types";
import { PX_PER_MM } from "./units";

export const typographyToCss = (t: Typography): CSSProperties => ({
  fontFamily: t.fontFamily,
  fontSize: `${t.fontSize}pt`,
  fontWeight: t.fontWeight,
  fontStyle: t.italic ? "italic" : "normal",
  textDecoration: t.underline ? "underline" : "none",
  color: t.color,
  textAlign: t.align,
  letterSpacing: `${t.letterSpacing}pt`,
  lineHeight: t.lineHeight,
  textTransform: t.textTransform,
  justifyContent:
    t.verticalAlign === "top"
      ? "flex-start"
      : t.verticalAlign === "bottom"
        ? "flex-end"
        : "center",
});

export const isPointText = (el: LabelElement): el is TextElement & { textMode: "point" } =>
  el.type === "text" && el.textMode === "point";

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
  const span = document.createElement("span");
  // An empty layer still stands one line tall.
  span.textContent = text || " ";
  node.appendChild(span);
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
