import { useId } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { Border, LabelDesign, LabelElement, Typography } from "../types";
import { PX_PER_MM } from "../lib/units";
import { formatNumber } from "../lib/numbering";
import { imageContentStyle } from "../lib/imageEdit";
import { effectsToCss } from "../lib/effects";
import { maskStyle } from "../lib/masks";
import { isEffectivelyVisible } from "../lib/layers";
import { dashFor, isOpenShape, isPathShape, shapePath } from "../lib/shapes";
import type { LayerGroup, ShapeElement } from "../types";
import { adjustmentFilter, fillLayerStyle, isAdjustmentLayer } from "../lib/adjustments";
import { cssBlendMode, layerStyleFilter } from "../lib/layerStyle";
import { safeId } from "../lib/filterGraph";
import { frameTransformCss } from "../lib/transform";
import { warpFilter } from "../lib/warpRender";

const mm = (value: number): string => `${value}mm`;

const borderToCss = (border: Border): CSSProperties =>
  border.style === "none" || border.width <= 0
    ? { borderRadius: mm(border.radius) }
    : {
        borderStyle: border.style,
        borderWidth: mm(border.width),
        borderColor: border.color,
        borderRadius: mm(border.radius),
      };

const typographyToCss = (t: Typography): CSSProperties => ({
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

/** Absolute placement shared by every element type. */
const frameStyle = (el: LabelElement, styleFilter?: string, warp?: string): CSSProperties => ({
  ...(el.opacity !== undefined && el.opacity !== 100 ? { opacity: el.opacity / 100 } : {}),
  // Images and pixel layers are masked on the picture inside the frame, so
  // effects such as a drop shadow follow the masked shape (Photoshop applies
  // layer styles after the mask). Other layers are masked as a whole box.
  ...(el.type !== "image" && el.type !== "raster" ? maskStyle(el.mask) : {}),
  // Effects apply to the whole layer, after any crop; the layer style
  // (shadows, glows, overlays, stroke…) applies after them, as in Photoshop.
  ...(() => {
    const parts = [
      // A warp bends the layer first; effects and styles follow its new shape.
      warp ? `url(#${warp})` : undefined,
      "effects" in el && el.effects ? effectsToCss(el.effects) : undefined,
      styleFilter ? `url(#${styleFilter})` : undefined,
    ].filter(Boolean);
    return parts.length ? { filter: parts.join(" ") } : {};
  })(),
  // The blend mode composites with everything beneath, inside the label.
  ...(cssBlendMode(el.layerStyle?.blendMode) ? { mixBlendMode: cssBlendMode(el.layerStyle?.blendMode) as CSSProperties["mixBlendMode"] } : {}),
  position: "absolute",
  left: mm(el.x),
  top: mm(el.y),
  width: mm(el.width),
  height: mm(el.height),
  // Rotation, flips and skew/distort/perspective. Rotating about the centre
  // keeps x/y meaning "where the box sits".
  ...frameTransformCss(el, PX_PER_MM),
  overflow: "hidden",
});

/**
 * Non-rectangular shapes as SVG in a mm viewBox, so the stroke width is in
 * mm like a CSS border. The path is inset by half the stroke, keeping the
 * outline inside the box exactly as `box-sizing: border-box` does.
 */
const ShapeSvg = ({ el }: { el: ShapeElement }) => {
  const kind = el.shape ?? "rectangle";
  const stroked = el.border.style !== "none" && el.border.width > 0;
  const open = isOpenShape(kind);
  // Open shapes have no inside; give them a stroke even if none is set.
  const strokeWidth = stroked ? el.border.width : open ? 0.5 : 0;
  const d = shapePath(kind, el.width, el.height, {
    inset: strokeWidth / 2,
    sides: el.sides,
    innerRadius: el.innerRadius,
    cornerRadius: el.border.radius,
  });
  return (
    <svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${el.width} ${el.height}`}
      preserveAspectRatio="none"
      style={{ display: "block", overflow: "visible" }}
      aria-hidden="true"
    >
      <path
        d={d}
        fill={open || el.fill === "none" ? "none" : el.fill}
        stroke={strokeWidth > 0 ? (stroked ? el.border.color : el.fill === "none" ? "#000000" : el.fill) : "none"}
        strokeWidth={strokeWidth || undefined}
        strokeDasharray={stroked ? dashFor(el.border.style, el.border.width) : undefined}
        strokeLinecap={el.border.style === "dotted" || open ? "round" : "butt"}
        strokeLinejoin="round"
      />
    </svg>
  );
};

interface ElementViewProps {
  element: LabelElement;
  /** The serial number for the label this element is being drawn on. */
  number: number;
  hidePlaceholders: boolean;
  groups?: LayerGroup[];
  /** Id of this layer's layer-style filter, if it has one. */
  styleFilter?: string;
  /** Id of this layer's warp filter, if it is warped. */
  warpFilterId?: string;
}

const ElementView = ({ element, number, hidePlaceholders, groups, styleFilter, warpFilterId }: ElementViewProps) => {
  // A hidden group hides everything inside it.
  if (!isEffectivelyVisible(element, groups)) return null;
  const frame = frameStyle(element, styleFilter, warpFilterId);

  switch (element.type) {
    case "text":
    case "number": {
      const text =
        element.type === "text"
          ? element.text
          : formatNumber(number, element);
      return (
        <div
          style={{
            ...frame,
            ...typographyToCss(element.typography),
            display: "flex",
            flexDirection: "column",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
          }}
        >
          <span>{text}</span>
        </div>
      );
    }
    case "image":
      if (!element.src) {
        // An image with no source is a layout slot. Show it while designing,
        // but never let the dashed box reach paper.
        if (hidePlaceholders) return null;
        return (
          <div
            style={{
              ...frame,
              border: "0.3mm dashed #9ca3af",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "#9ca3af",
              fontSize: "7pt",
              fontFamily: "system-ui, sans-serif",
              boxSizing: "border-box",
            }}
          >
            {element.name}
          </div>
        );
      }
      // The frame is the visible (cropped) region; the image inside is laid
      // out over the full uncropped frame and clipped by it.
      return (
        <div style={frame} data-image-frame="">
          <img
            src={element.src}
            alt={element.name}
            style={{ ...imageContentStyle(element), ...maskStyle(element.mask) }}
          />
        </div>
      );
    case "shape":
      if (isPathShape(element)) {
        return (
          <div style={{ ...frame, overflow: "visible" }}>
            <ShapeSvg el={element} />
          </div>
        );
      }
      return (
        <div
          style={{
            ...frame,
            // "none" is a real choice: no fill at all, the stroke still shows.
            backgroundColor: element.fill === "none" ? "transparent" : element.fill,
            ...borderToCss(element.border),
            boxSizing: "border-box",
          }}
        />
      );
    case "raster":
      // An empty pixel layer draws nothing, on screen or paper.
      if (!element.src) return null;
      return (
        <div style={frame}>
          <img
            src={element.src}
            alt={element.name}
            draggable={false}
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", ...maskStyle(element.mask) }}
          />
        </div>
      );
    case "adjustment": {
      // Adjustment layers draw nothing themselves — Label wraps the layers
      // beneath them in their filter. Fill layers paint their box.
      const fill = fillLayerStyle(element);
      return fill ? <div style={{ ...frame, ...fill }} data-fill-layer="" /> : null;
    }
  }
};

/**
 * The label's layers, bottom to top, with adjustment layers applied: each
 * one wraps everything beneath it (or, clipped, just the layer directly
 * beneath) in its SVG filter. Returns the nodes and the filter markup.
 */
const renderStack = (
  design: LabelDesign,
  number: number,
  hidePlaceholders: boolean,
  uid: string
): { nodes: ReactNode[]; defs: string[] } => {
  const defs: string[] = [];
  // With adjustment layers present, the paper colour becomes a real layer at
  // the bottom so adjustments change it too (otherwise the box's own
  // background is enough, and the DOM stays as simple as before).
  const paper = design.elements.some((e) => isAdjustmentLayer(e) && isEffectivelyVisible(e, design.groups));
  let nodes: ReactNode[] = paper
    ? [<div key="__paper" aria-hidden="true" style={{ position: "absolute", inset: 0, backgroundColor: design.background }} />]
    : [];
  for (const element of design.elements) {
    if (!isEffectivelyVisible(element, design.groups)) continue;
    if (isAdjustmentLayer(element)) {
      const id = `${uid}-adj-${safeId(element.id)}`;
      const filter = adjustmentFilter(id, element, design.width, design.height);
      if (!filter) continue;
      defs.push(filter);
      const wrap = (children: ReactNode[]) => (
        <div key={`adj-${element.id}`} data-adjustment={element.adjustment.kind} style={{ position: "absolute", inset: 0, filter: `url(#${id})` }}>
          {children}
        </div>
      );
      if (element.clip) {
        // Clipped: just the layer directly beneath (never the paper).
        const below = nodes.length > 1 ? nodes.pop() : undefined;
        if (below) nodes.push(wrap([below]));
      } else {
        nodes = [wrap(nodes)];
      }
      continue;
    }
    const styleId = `${uid}-ls-${safeId(element.id)}`;
    const styleFilter = layerStyleFilter(styleId, element);
    if (styleFilter) defs.push(styleFilter);
    const warpId = `${uid}-wp-${safeId(element.id)}`;
    const warp = warpFilter(warpId, element);
    if (warp) defs.push(warp);
    nodes.push(
      <ElementView
        key={element.id}
        element={element}
        number={number}
        hidePlaceholders={hidePlaceholders}
        groups={design.groups}
        styleFilter={styleFilter ? styleId : undefined}
        warpFilterId={warp ? warpId : undefined}
      />
    );
  }
  return { nodes, defs };
};

export interface LabelProps {
  design: LabelDesign;
  number: number;
  /** 1 = true physical size. The editor canvas scales this to fit. */
  scale?: number;
  /** Hide dashed placeholders for images with no source (used when printing). */
  hidePlaceholders?: boolean;
  className?: string;
}

/**
 * Renders one label at its true physical size. Everything inside is positioned
 * in millimetres, so what prints matches what the design specifies; `scale`
 * only shrinks the rendered result visually.
 */
const Label = ({
  design,
  number,
  scale = 1,
  hidePlaceholders = false,
  className,
}: LabelProps) => {
  const hasBorder = design.border.style !== "none" && design.border.width > 0;
  const uid = safeId(useId());
  const { nodes, defs } = renderStack(design, number, hidePlaceholders, uid);

  const inner = (
    <div
      className={className}
      style={{
        position: "relative",
        width: mm(design.width),
        height: mm(design.height),
        backgroundColor: design.background,
        borderRadius: mm(design.border.radius),
        overflow: "hidden",
        // Blend modes composite with this label's layers, never the page.
        isolation: "isolate",
      }}
    >
      {defs.length > 0 && (
        <svg
          aria-hidden="true"
          width="0"
          height="0"
          style={{ position: "absolute", width: 0, height: 0 }}
          // Built from validated numbers and colours only (see filterGraph).
          dangerouslySetInnerHTML={{ __html: `<defs>${defs.join("")}</defs>` }}
        />
      )}
      {nodes}
      {/* The border is drawn as an inset overlay rather than a CSS border on
          the label box, so the label keeps its exact declared physical size
          and element coordinates stay measured from the true edge. */}
      {hasBorder && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            ...borderToCss(design.border),
            boxSizing: "border-box",
            pointerEvents: "none",
          }}
        />
      )}
    </div>
  );

  if (scale === 1) return inner;

  // Reserve the scaled footprint so surrounding layout does not overlap.
  return (
    <div
      style={{
        width: design.width * PX_PER_MM * scale,
        height: design.height * PX_PER_MM * scale,
      }}
    >
      <div style={{ transform: `scale(${scale})`, transformOrigin: "top left" }}>
        {inner}
      </div>
    </div>
  );
};

export default Label;
