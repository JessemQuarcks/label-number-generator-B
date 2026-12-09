import { memo, useId, useMemo } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { Border, LabelDesign, LabelElement, SmartObjectElement } from "../types";
import { PX_PER_MM } from "../lib/units";
import { contentDesign, findSource } from "../lib/smartObjects";
import { registerDomRasterizer, useSmartRender } from "../lib/smartRender";
import { displayUrl } from "../lib/displayUrl";
import { context2d, loadImage, makeCanvas } from "../lib/selection/pixels";
import { formatNumber } from "../lib/numbering";
import { imageContentStyle } from "../lib/imageEdit";
import { effectsToCss } from "../lib/effects";
import { maskStyle } from "../lib/masks";
import { ancestorChain, isEffectivelyVisible } from "../lib/layers";
import { isPathText, isPointText, pathTextLayout, textBlocks, typographyToCss } from "../lib/textLayout";
import type { TextElement, TextPath } from "../types";
import { dashFor, isOpenShape, isPathShape, shapePath } from "../lib/shapes";
import { pathD } from "../lib/paths/bezier";
import { isSimpleRegion, regionMarkup } from "../lib/paths/region";
import type { LayerGroup, ShapeElement } from "../types";
import { adjustmentFilter, fillLayerStyle, isAdjustmentLayer } from "../lib/adjustments";
import {
  backdropBlendFilter,
  cssBlendMode,
  enabledUnderEffects,
  knockoutShapeStyle,
  layerStyleFilter,
  needsBackdrop,
  underEffectBlendMode,
  underEffectFilter,
} from "../lib/layerStyle";
import type { UnderEffectKey } from "../lib/layerStyle";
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

/**
 * A copy of a layer drawn beneath it as one of its effects (drop shadow or
 * outer glow): its filter leaves only the effect, which blends with what is
 * under the layer in the effect's own mode.
 */
interface UnderEffect {
  key: UnderEffectKey;
  /** CSS mix-blend-mode, or undefined for normal. */
  blendMode: string | undefined;
}

/** Absolute placement shared by every element type. */
const frameStyle = (el: LabelElement, styleFilter?: string, warp?: string, effect?: UnderEffect): CSSProperties => ({
  ...(el.opacity !== undefined && el.opacity !== 100 ? { opacity: el.opacity / 100 } : {}),
  // Images and pixel layers are masked on the picture inside the frame, so
  // effects such as a drop shadow follow the masked shape (Photoshop applies
  // layer styles after the mask). Other layers are masked as a whole box.
  ...(el.type !== "image" && el.type !== "raster" ? maskStyle(el.mask, el.vectorMask) : {}),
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
  // The blend mode composites with everything beneath, inside the label. An
  // effect beneath the layer blends in its own mode, not the layer's.
  ...(() => {
    const mode = effect ? effect.blendMode : cssBlendMode(el.layerStyle?.blendMode);
    return mode ? { mixBlendMode: mode as CSSProperties["mixBlendMode"] } : {};
  })(),
  ...(effect ? { pointerEvents: "none" as const } : {}),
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

/**
 * A shape drawn with the Pen tools. The outline is stored in box fractions
 * and drawn in a mm viewBox, so it scales with the layer and the stroke is
 * in mm. Components combine through their path operations: one plain
 * component is a single path; anything more is an SVG mask.
 */
const PathShapeSvg = ({ el }: { el: ShapeElement }) => {
  const uid = safeId(useId());
  const path = el.path ?? { subpaths: [] };
  const w = el.width;
  const h = el.height;
  const toMm = (p: { x: number; y: number }) => ({ x: p.x * w, y: p.y * h });
  const stroked = el.border.style !== "none" && el.border.width > 0;
  const filled = el.fill !== "none";
  const outline = pathD(path, toMm);
  const allOpen = path.subpaths.every((sp) => !sp.closed);
  const region = useMemo(() => {
    if (!filled || isSimpleRegion(path)) return null;
    const extent = { x: -w * 2, y: -h * 2, width: w * 5, height: h * 5 };
    return { extent, ...regionMarkup(path, uid, extent, toMm) };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- toMm only depends on w and h
  }, [path, w, h, uid, filled]);
  // One component: fill it directly (open components fill as though closed).
  const simpleFill = filled && !region ? pathD({ subpaths: path.subpaths.map((sp) => ({ ...sp, closed: true })) }, toMm) : "";
  return (
    <svg
      width="100%"
      height="100%"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      style={{ display: "block", overflow: "visible" }}
      aria-hidden="true"
    >
      {region && (
        <>
          <defs
            dangerouslySetInnerHTML={{
              __html: `${region.defs}<mask id="${uid}-root" maskUnits="userSpaceOnUse" x="${region.extent.x}" y="${region.extent.y}" width="${region.extent.width}" height="${region.extent.height}">${region.body}</mask>`,
            }}
          />
          <rect {...region.extent} fill={el.fill} mask={`url(#${uid}-root)`} />
        </>
      )}
      {simpleFill && <path d={simpleFill} fill={el.fill} fillRule="evenodd" />}
      {(stroked || (allOpen && !filled)) && outline && (
        <path
          d={outline}
          fill="none"
          stroke={stroked ? el.border.color : "#000000"}
          strokeWidth={stroked ? el.border.width : 0.3}
          strokeDasharray={stroked ? dashFor(el.border.style, el.border.width) : undefined}
          strokeLinecap={el.border.style === "dotted" ? "round" : "butt"}
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
};

/**
 * Type on a path, as SVG text laid along the layer's own path. The SVG's
 * user unit is the millimetre, so the type is the size it is anywhere else.
 */
const PathTextSvg = ({ el }: { el: TextElement & { textPath: TextPath } }) => {
  const id = `tp-${safeId(useId())}`;
  const layout = pathTextLayout(el);
  if (!layout) return null;
  const w = Math.max(el.width, 1e-6);
  const h = Math.max(el.height, 1e-6);
  return (
    <svg
      data-type-on-path=""
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", overflow: "visible" }}
    >
      <defs>
        <path id={id} d={layout.d} />
      </defs>
      <text style={layout.style} textAnchor={layout.anchor} dy={layout.dy || undefined}>
        <textPath href={`#${id}`} startOffset={`${layout.startOffset}%`}>
          {layout.text}
        </textPath>
      </text>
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
  /** Set when this is not the layer itself but one of the effects beneath it; `styleFilter` is then that effect's. */
  effect?: UnderEffect;
  /** The design the layer is in — smart objects find their contents on it. Only they are given it. */
  design?: LabelDesign;
  /** Smart object sources being drawn around this layer, outermost first (stops a source drawing itself). */
  chain: string[];
}

/**
 * Pictures inlined as data URLs while a design is rasterised: an SVG image
 * can't load anything external, so the rasteriser fetches them first and
 * the markup reads them from here (rendering is synchronous, so this is
 * only ever set for the duration of one render).
 */
let inlineSources: Map<string, string> | null = null;
// Rasterising needs every picture inline; on screen a large embedded one is shown through a short blob: URL,
// so mounting an <img> doesn't make the browser parse megabytes of data: URL each time (see displayUrl).
const imageSrc = (src: string) => (inlineSources ? inlineSources.get(src) ?? src : displayUrl(src));

/**
 * A smart object: its contents drawn live inside the box (so any transform
 * stays sharp and non-destructive), or — with smart filters on — the
 * filtered picture, once it has been rendered.
 */
const SmartObjectView = ({
  element,
  design,
  number,
  hidePlaceholders,
  frame,
  fx,
  chain,
}: {
  element: SmartObjectElement;
  design: LabelDesign;
  number: number;
  hidePlaceholders: boolean;
  frame: CSSProperties;
  fx: Record<string, unknown>;
  chain: string[];
}) => {
  const uid = safeId(useId());
  const { url, bleed } = useSmartRender(element, design, number);
  const source = findSource(design.smartObjects, element.sourceId);
  if (!source || chain.includes(source.id)) return <div {...fx} style={frame} data-smart-object="missing" />;
  if (url) {
    return (
      // A blur spreads past the box: the picture carries that margin, and shows it.
      <div {...fx} style={bleed.x || bleed.y ? { ...frame, overflow: "visible" } : frame} data-smart-object="filtered">
        <img
          src={imageSrc(url)}
          alt={fx["aria-hidden"] ? "" : element.name}
          draggable={false}
          style={
            bleed.x || bleed.y
              ? {
                  position: "absolute",
                  left: `${-bleed.x * 100}%`,
                  top: `${-bleed.y * 100}%`,
                  width: `${(1 + 2 * bleed.x) * 100}%`,
                  height: `${(1 + 2 * bleed.y) * 100}%`,
                  maxWidth: "none",
                  pointerEvents: "none",
                }
              : { position: "absolute", inset: 0, width: "100%", height: "100%" }
          }
        />
      </div>
    );
  }
  const content = contentDesign(source, design);
  const { nodes, defs } = renderStack(content, number, hidePlaceholders, `${uid}-so`, false, [...chain, source.id]);
  return (
    <div {...fx} style={frame} data-smart-object="">
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: mm(source.width),
          height: mm(source.height),
          // The contents keep their own layout; the box only stretches them.
          transform: `scale(${element.width / source.width}, ${element.height / source.height})`,
          transformOrigin: "0 0",
          overflow: "hidden",
          // Flattened like a picture of its own: blend modes stop at its edge.
          isolation: "isolate",
        }}
      >
        {defs.length > 0 && (
          <svg
            aria-hidden="true"
            width="0"
            height="0"
            style={{ position: "absolute", width: 0, height: 0 }}
            dangerouslySetInnerHTML={{ __html: `<defs>${defs.join("")}</defs>` }}
          />
        )}
        {nodes}
      </div>
    </div>
  );
};

const NO_CHAIN: string[] = [];

/**
 * Whether a layer would draw the same thing again. A label is redrawn for
 * every change to its design (each frame of a drag) and once per printed
 * copy, while most layers in it are untouched: those skip their render.
 */
const sameView = (a: ElementViewProps, b: ElementViewProps): boolean =>
  a.element === b.element &&
  a.number === b.number &&
  a.hidePlaceholders === b.hidePlaceholders &&
  a.groups === b.groups &&
  a.styleFilter === b.styleFilter &&
  a.warpFilterId === b.warpFilterId &&
  a.design === b.design &&
  a.effect?.key === b.effect?.key &&
  a.effect?.blendMode === b.effect?.blendMode &&
  (a.chain === b.chain || a.chain.join("\u0000") === b.chain.join("\u0000"));

const ElementView = memo(function ElementView({ element, number, hidePlaceholders, groups, styleFilter, warpFilterId, effect, design, chain }: ElementViewProps) {
  // A hidden group hides everything inside it.
  if (!isEffectivelyVisible(element, groups)) return null;
  const frame = frameStyle(element, styleFilter, warpFilterId, effect);
  // An effect's copy is decoration: assistive tech meets the layer once.
  const fx = effect ? { "aria-hidden": true, "data-layer-effect": effect.key } : {};

  switch (element.type) {
    case "text":
    case "number": {
      const text =
        element.type === "text"
          ? element.text
          : formatNumber(number, element);
      if (isPathText(element)) {
        return (
          <div {...fx} style={{ ...frame, overflow: "visible" }}>
            <PathTextSvg el={element} />
          </div>
        );
      }
      return (
        <div
          {...fx}
          style={{
            ...frame,
            ...typographyToCss(element.typography),
            display: "flex",
            flexDirection: "column",
            // Point text never wraps; paragraph text wraps inside its box.
            ...(isPointText(element)
              ? { whiteSpace: "pre" as const }
              : { whiteSpace: "pre-wrap" as const, wordBreak: "break-word" as const }),
          }}
        >
          {textBlocks(text, element.typography).map((block, i) => (
            <span key={i} style={block.style}>
              {block.text}
            </span>
          ))}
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
            {...fx}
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
        <div {...fx} style={frame} data-image-frame="">
          <img
            src={imageSrc(element.src)}
            alt={effect ? "" : element.name}
            style={{ ...imageContentStyle(element), ...maskStyle(element.mask, element.vectorMask) }}
          />
        </div>
      );
    case "shape":
      if (isPathShape(element)) {
        return (
          <div {...fx} style={{ ...frame, overflow: "visible" }}>
            {element.shape === "path" ? <PathShapeSvg el={element} /> : <ShapeSvg el={element} />}
          </div>
        );
      }
      return (
        <div
          {...fx}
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
        <div {...fx} style={frame}>
          <img
            src={imageSrc(element.src)}
            alt={effect ? "" : element.name}
            draggable={false}
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", ...maskStyle(element.mask, element.vectorMask) }}
          />
        </div>
      );
    case "adjustment": {
      // Adjustment layers draw nothing themselves — Label wraps the layers
      // beneath them in their filter. Fill layers paint their box.
      const fill = fillLayerStyle(element);
      return fill ? <div {...fx} style={{ ...frame, ...fill }} data-fill-layer="" /> : null;
    }
    case "smart":
      if (!design) return null;
      return (
        <SmartObjectView
          element={element}
          design={design}
          number={number}
          hidePlaceholders={hidePlaceholders}
          frame={frame}
          fx={fx}
          chain={chain}
        />
      );
  }
}, sameView);

/** One of the side-by-side pieces a backdrop-blended layer is built from. */
const Panel = ({ index, stride, design, hidden, children }: { index: number; stride: number; design: LabelDesign; hidden?: boolean; children: ReactNode }) => (
  <div
    aria-hidden={hidden || undefined}
    style={{
      position: "absolute",
      left: index * stride,
      top: 0,
      width: mm(design.width),
      height: mm(design.height),
      // Each piece is a picture of its own: nothing spills into its neighbour,
      // and blend modes inside it stop at its edge.
      overflow: "hidden",
      isolation: "isolate",
    }}
  >
    {children}
  </div>
);

/** Where the innermost group holding `element` starts in the stack, or -1. */
const groupStart = (design: LabelDesign, element: LabelElement): number => {
  if (!element.groupId || !design.groups?.some((g) => g.id === element.groupId)) return -1;
  const groups = design.groups;
  return design.elements.findIndex((e) => ancestorChain(e.groupId, groups).includes(element.groupId as string));
};

/**
 * The label's layers, bottom to top, with adjustment layers applied: each
 * one wraps everything beneath it (or, clipped, just the layer directly
 * beneath) in its SVG filter. A layer whose blending options need the
 * pixels beneath it (channels, knockout, Blend If on the underlying layer)
 * is composited the same way — see `backdropBlendFilter`. Returns the nodes
 * and the filter markup.
 */
const renderStack = (
  design: LabelDesign,
  number: number,
  hidePlaceholders: boolean,
  uid: string,
  forcePaper = false,
  chain: string[] = NO_CHAIN
): { nodes: ReactNode[]; defs: string[] } => {
  const defs: string[] = [];
  const shown = (e: LabelElement) => isEffectivelyVisible(e, design.groups);
  // With adjustment layers (or backdrop-blended ones) present, the paper
  // colour becomes a real layer at the bottom so they see it too (otherwise
  // the box's own background is enough, and the DOM stays as simple as before).
  const paper = forcePaper || design.elements.some((e) => shown(e) && (isAdjustmentLayer(e) || needsBackdrop(e.layerStyle)));
  const paperNode = (key: string) => (
    <div key={key} aria-hidden="true" style={{ position: "absolute", inset: 0, backgroundColor: design.background }} />
  );
  let nodes: ReactNode[] = paper ? [paperNode("__paper")] : [];
  /**
   * The backdrop-blended layer on top of the stack, not yet folded into
   * `nodes`: a clipped adjustment directly above it still has to wrap the
   * layer alone.
   */
  let pending: { layer: ReactNode; fold: (layer: ReactNode) => ReactNode } | null = null;
  const settle = () => {
    if (pending) nodes = [pending.fold(pending.layer)];
    pending = null;
  };
  // Panels sit a whole number of px apart, so sliding them back is exact.
  const stride = Math.ceil(design.width * PX_PER_MM) + 16;

  for (const element of design.elements) {
    if (!shown(element)) continue;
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
        if (pending) {
          pending.layer = wrap([pending.layer]);
          continue;
        }
        const below = nodes.length > 1 ? nodes.pop() : undefined;
        if (below) nodes.push(wrap([below]));
      } else {
        settle();
        nodes = [wrap(nodes)];
      }
      continue;
    }
    settle();
    const styleId = `${uid}-ls-${safeId(element.id)}`;
    const styleFilter = layerStyleFilter(styleId, element, design.globalLight, design);
    if (styleFilter) defs.push(styleFilter);
    const warpId = `${uid}-wp-${safeId(element.id)}`;
    const warp = warpFilter(warpId, element);
    if (warp) defs.push(warp);
    const style = element.layerStyle;
    // Only these layers read the serial number or the rest of the design;
    // the others are spared both, so they can skip a redraw (see `sameView`).
    const smart = element.type === "smart";
    const usesNumber = smart || element.type === "number";
    const view = (el: LabelElement, key: string, filterId: string | undefined) => (
      <ElementView
        key={key}
        element={el}
        number={usesNumber ? number : 0}
        hidePlaceholders={hidePlaceholders}
        groups={design.groups}
        styleFilter={filterId}
        warpFilterId={warp ? warpId : undefined}
        design={smart ? design : undefined}
        chain={chain}
      />
    );
    // Drop shadow and outer glow: copies of the layer, filtered down to the
    // effect alone, lying beneath it. Each blends with the layers below in
    // its own mode — and so counts as part of what is beneath the layer.
    for (const key of enabledUnderEffects(style)) {
      const fxId = `${uid}-fx-${key}-${safeId(element.id)}`;
      const fxFilter = underEffectFilter(fxId, element, key, design.globalLight);
      if (!fxFilter) continue;
      defs.push(fxFilter);
      nodes.push(
        <ElementView
          key={`${element.id}-fx-${key}`}
          element={element}
          number={usesNumber ? number : 0}
          hidePlaceholders={hidePlaceholders}
          groups={design.groups}
          styleFilter={fxId}
          warpFilterId={warp ? warpId : undefined}
          effect={{ key, blendMode: underEffectBlendMode(style, key) }}
          design={smart ? design : undefined}
          chain={chain}
        />
      );
    }
    if (!style || !needsBackdrop(style)) {
      nodes.push(view(element, element.id, styleFilter ? styleId : undefined));
      continue;
    }

    // Blended in a filter: the layer itself is drawn plainly in its panel.
    const { blendMode: _mode, ...unblended } = style;
    void _mode;
    const layer = view({ ...element, layerStyle: unblended }, element.id, styleFilter ? styleId : undefined);
    const extra: ReactNode[] = [];
    let shape: number | undefined;
    let base: number | undefined;
    if (style.knockout && style.knockout !== "none") {
      // The bare shape that punches through…
      const shapeStyle = knockoutShapeStyle(style);
      const shapeId = `${uid}-ks-${safeId(element.id)}`;
      const shapeFilter = layerStyleFilter(shapeId, { ...element, layerStyle: shapeStyle }, design.globalLight, design);
      if (shapeFilter) defs.push(shapeFilter);
      shape = 2;
      extra.push(
        <Panel key="shape" index={2} stride={stride} design={design} hidden>
          {view({ ...element, layerStyle: shapeStyle }, `${element.id}-shape`, shapeFilter ? shapeId : undefined)}
        </Panel>
      );
      // …and what shows through it: the layers below this layer's group
      // (shallow), or the bare paper (deep, or no group to stop at).
      const start = style.knockout === "shallow" ? groupStart(design, element) : -1;
      const below =
        start > 0
          ? renderStack({ ...design, elements: design.elements.slice(0, start) }, number, hidePlaceholders, `${uid}-kb-${safeId(element.id)}`, true, chain)
          : { nodes: [paperNode("__paper")], defs: [] };
      defs.push(...below.defs);
      base = 3;
      extra.push(
        <Panel key="base" index={3} stride={stride} design={design} hidden>
          {below.nodes}
        </Panel>
      );
    }
    const blendId = `${uid}-bb-${safeId(element.id)}`;
    defs.push(backdropBlendFilter(blendId, style, { width: design.width * PX_PER_MM, height: design.height * PX_PER_MM, stride, shape, base }));
    const backdrop = nodes;
    pending = {
      layer,
      fold: (top) => (
        <div
          key={`bb-${element.id}`}
          data-backdrop-blend=""
          style={{ position: "absolute", left: 0, top: 0, width: mm(design.width), height: mm(design.height), filter: `url(#${blendId})` }}
        >
          <Panel index={0} stride={stride} design={design}>
            {backdrop}
          </Panel>
          <Panel index={1} stride={stride} design={design}>
            {top}
          </Panel>
          {extra}
        </div>
      ),
    };
  }
  settle();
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
const Label = memo(function Label({
  design,
  number,
  scale = 1,
  hidePlaceholders = false,
  className,
}: LabelProps) {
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
        // Image ▸ Mode ▸ Grayscale: shown (and printed, and rasterised) in grey; the colours themselves are kept.
        ...(design.colorMode?.model === "grayscale" ? { filter: "grayscale(1)" } : {}),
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
});

/* -------------------------------------------------------------------------
 * Rasterising: the label's own markup, drawn through an SVG <foreignObject>
 * ---------------------------------------------------------------------- */

const inlined = new Map<string, Promise<string>>();

/** A picture as a data URL (an SVG image can load nothing else). */
const asDataUrl = (src: string): Promise<string> => {
  if (!src || src.startsWith("data:")) return Promise.resolve(src);
  let p = inlined.get(src);
  if (!p) {
    p = fetch(src)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
      .then(
        (blob) =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          })
      )
      .catch(() => src);
    inlined.set(src, p);
  }
  return p;
};

const imageSources = (design: LabelDesign): string[] => {
  const out = new Set<string>();
  const walk = (els: LabelElement[]) => {
    for (const e of els) if (e.type === "image" && e.src && !e.src.startsWith("data:")) out.add(e.src);
  };
  walk(design.elements);
  for (const s of design.smartObjects ?? []) walk(s.elements);
  return [...out];
};

const cssString = (s: string) => `"${s.replace(/["\\\n<>]/g, "")}"`;

/** The design's uploaded fonts, embedded, so the picture uses them too. */
const fontFaces = (design: LabelDesign) =>
  (design.fonts ?? [])
    .map((f) => `@font-face{font-family:${cssString(f.family)};src:url(${cssString(f.src)});font-weight:${f.weight};font-style:${f.style};}`)
    .join("");

/**
 * Draw a design exactly as the editor shows it into width × height pixels.
 * Null when the browser won't let the picture be read back (some engines
 * taint canvases that drew a foreignObject).
 */
const rasterizeWithMarkup = async (
  design: LabelDesign,
  { width, height, number }: { width: number; height: number; number: number }
): Promise<{ width: number; height: number; data: Uint8ClampedArray } | null> => {
  if (typeof document === "undefined" || /jsdom/i.test(navigator.userAgent)) return null;
  const srcs = imageSources(design);
  const map = new Map<string, string>();
  await Promise.all(srcs.map(async (s) => map.set(s, await asDataUrl(s))));
  // Only rasterising needs the static renderer: it stays out of the startup code.
  const { renderToStaticMarkup } = await import("react-dom/server");
  let markup: string;
  inlineSources = map;
  try {
    markup = renderToStaticMarkup(<Label design={design} number={number} hidePlaceholders />);
  } finally {
    inlineSources = null;
  }
  // Inside XHTML, SVG elements need their namespace spelled out.
  markup = markup.replace(/<svg(?![^>]*\bxmlns=)/g, '<svg xmlns="http://www.w3.org/2000/svg"');
  const w = design.width * PX_PER_MM;
  const h = design.height * PX_PER_MM;
  const fonts = fontFaces(design);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">` +
    `<foreignObject x="0" y="0" width="${w}" height="${h}">` +
    `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${w}px;height:${h}px;margin:0;padding:0">` +
    (fonts ? `<style>${fonts.replace(/</g, "")}</style>` : "") +
    `${markup}</div></foreignObject></svg>`;
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  if (!img) return null;
  const canvas = makeCanvas(width, height);
  const ctx = context2d(canvas);
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, width, height);
  try {
    const data = ctx.getImageData(0, 0, width, height);
    return { width, height, data: data.data };
  } catch {
    return null;
  }
};

registerDomRasterizer(rasterizeWithMarkup);

export default Label;
