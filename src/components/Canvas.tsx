import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ImageCrop, ImageElement, LabelDesign, LabelElement, RasterElement } from "../types";
import Label from "./Label";
import { PX_PER_MM, round } from "../lib/units";
import { isPathText, isPointText, MM_PER_PT } from "../lib/textLayout";
import type { ToolId } from "../lib/tools";
import type { SelectMode } from "../lib/useDesigns";
import type { CanvasBackdrop } from "../lib/workspace";
import type { Rect } from "../lib/imageEdit";
import { cropFromRect, cropRect, fullFrame, imageContentStyle } from "../lib/imageEdit";
import { setPointerMm } from "../lib/pointerStore";
import {
  intersects,
  MIN_ELEMENT_MM,
  normalizeRect,
  resizeBox,
  resizeCropRect,
} from "../lib/geometry";
import type { LayerState } from "../lib/layers";
import { expandSelection, isEffectivelyVisible, outermostGroupOf } from "../lib/layers";
import { boundsOf } from "../lib/align";
import type { BrushSettings } from "../lib/brush";
import { BrushStroke } from "../lib/brush";
import { decodeRaster, pxPerMm, rasterHit, RASTER_DPI } from "../lib/raster";
import { effectsToCss } from "../lib/effects";
import SelectionOverlay from "./SelectionOverlay";
import type { SelectionDraft } from "./SelectionOverlay";
import type { Selection, SelectionMode } from "../lib/selection/mask";
import { modeFromModifiers } from "../lib/selection/mask";
import type { Pt } from "../lib/selection/shapes";
import { marqueeRect } from "../lib/selection/shapes";
import type { RefineView, SelectionGesture } from "../lib/selection/useSelection";
import { isSelectionTool } from "../lib/tools";
import { track } from "../lib/track";
import type { MoveToolPrefs } from "../lib/workspace";
import type { TransformSession } from "../lib/freeTransform";
import { containsPoint, frameTransformCss, hasDistort, hasWarp, outlineOf } from "../lib/transform";
import { layersAt } from "../lib/hitTest";
import TransformOverlay, { ROTATE_CURSOR } from "./TransformOverlay";
import { insideFrame, rotatesOutside, startBodyGesture } from "../lib/transformGestures";
import type { Guide } from "../types";
import type { GuidePrefs } from "../lib/guides";
import { linesOf, snapShift, SNAP_PX, snapValue } from "../lib/guides";
import RulersAndGuides, { RULER_PX } from "./RulersAndGuides";
import type { CanvasPaths } from "./PathTools";
import { usePathTools } from "./PathTools";
import { isPathTool, PATH_TOOLS } from "../lib/tools";
import type { CanvasRetouch, RetouchBegin } from "./Retouch";
import { useRetouch } from "./Retouch";
import { maskStyle } from "../lib/masks";

export interface CropSession {
  id: string;
  /** The draft crop, relative to the image's full frame. */
  crop: ImageCrop;
  /** Locked width:height, or null for a free crop. */
  ratio: number | null;
}

export type CreatableType = "text" | "number" | "shape";

/** What a brush stroke paints on: a pixel layer, or a layer's mask. */
export type PaintTarget =
  | { kind: "layer"; element: RasterElement }
  | {
      kind: "mask";
      element: LabelElement;
      /** The mask frame, label mm. */
      frame: Rect;
      pxWidth: number;
      pxHeight: number;
      src: string;
      /** Brush settings with the colour already turned to a grey. */
      settings: BrushSettings;
    };

export interface CanvasSelection {
  outline: string;
  grid: { width: number; height: number };
  busy: boolean;
  refine: { selection: Selection; view: RefineView; opacity: number } | null;
}

/** Rulers and guides: how they show, and what moving them does. */
export interface CanvasGuides {
  prefs: GuidePrefs;
  /** Guides an open dialog is previewing. */
  preview: Guide[] | null;
  /** Replace the design's guides; calls sharing `key` form one undo step. */
  onChange: (guides: Guide[], key: string) => void;
  onShow: () => void;
  onEdit: (id: string) => void;
  onGuideMenu: (event: React.MouseEvent, id: string) => void;
  onRulerMenu: (event: React.MouseEvent) => void;
}

interface CanvasProps {
  design: LabelDesign;
  previewNumber: number;
  selectedIds: string[];
  scale: number;
  showGrid: boolean;
  snap: boolean;
  /** False while uploaded fonts are still decoding. */
  fontsReady: boolean;
  /** The effective tool — Hand while Space is held. */
  tool: ToolId;
  backdrop: CanvasBackdrop;
  viewportRef: React.RefObject<HTMLDivElement>;
  crop: CropSession | null;
  onCropChange: (crop: ImageCrop) => void;
  onSelect: (id: string, mode: SelectMode) => void;
  onSetSelection: (ids: string[]) => void;
  /** Patch layers; calls sharing `key` within a gesture form one undo step. */
  onPatch: (patches: Record<string, Partial<LabelElement>>, key: string) => void;
  /** A draw tool finished: `rect` is the drawn box, or null for a plain click. */
  onCreate: (type: CreatableType, rect: Rect | null, at: { x: number; y: number }) => void;
  /** The layer a draw tool would make in `rect`, shown live while it is dragged out. */
  makeDraft?: (type: CreatableType, rect: Rect) => LabelElement | null;
  /** Double-click, or a text-tool click on existing text. */
  onEditElement: (id: string) => void;
  onStartCrop: (id: string) => void;
  onZoomStep: (direction: 1 | -1, clientX: number, clientY: number) => void;
  onZoomBy: (factor: number, clientX: number, clientY: number) => void;
  /**
   * Right-click. `id` is the layer whose actions to offer (null for the
   * canvas menu); with the Move tool, `hits` lists every layer under the
   * pointer, topmost first, so one can be picked.
   */
  onContextMenu: (event: React.MouseEvent, id: string | null, hits?: string[]) => void;
  onDropFiles: (files: File[], at: { x: number; y: number }, targetId: string | null) => void;
  /** Move tool options: auto-select (and of what), and whether to show transform controls. */
  moveOptions: MoveToolPrefs;
  /** The Free Transform session, if one is running. `design` is already its preview. */
  transform: TransformSession | null;
  onTransformChange: (session: TransformSession) => void;
  /** Right-click during Free Transform: the transform menu. */
  onTransformMenu: (event: React.MouseEvent) => void;
  brush: BrushSettings;
  /** Find (or create) what a stroke paints on; null cancels. `retouch` says which retouching tool is asking. */
  onBeginPaint: (erase: boolean, retouch?: RetouchBegin) => PaintTarget | null;
  /** A finished stroke: the new PNG for the layer or mask. */
  /** Write a finished stroke, as one undo step called `label`. */
  onCommitPaint: (target: PaintTarget, src: string, label?: string) => void;
  selection: CanvasSelection;
  selectOptions: { mode: SelectionMode; size: number; removeSize: number };
  onSelectionGesture: (gesture: SelectionGesture) => void;
  /** A Remove-tool stroke, label mm, with the brush diameter in mm. */
  onRemoveStroke: (points: Pt[], diameterMm: number) => void;
  /** A Paint Bucket click, label mm. Optional: without it the bucket does nothing. */
  onBucket?: (at: Pt) => void;
  /** Rulers and guides. Optional: without it there are neither. */
  guides?: CanvasGuides;
  /** The Pen tools and path selection tools. Optional: without it they do nothing. */
  paths?: CanvasPaths;
  /** The Clone Stamp and Spot Healing Brush. Optional: without it they do nothing. */
  retouch?: CanvasRetouch;
  /** A layer to mark out — Find and Replace's current match, a linked layer just jumped to. Optional. */
  highlightId?: string | null;
}

export interface PaintSession {
  id: string;
  rect: Rect;
  pxWidth: number;
  pxHeight: number;
  mask: boolean;
}

/** hx/hy: which edges a handle moves. -1 = left/top, 1 = right/bottom, 0 = neither. */
type Handle = { key: string; hx: -1 | 0 | 1; hy: -1 | 0 | 1; cursor: string };

/** Four corners plus four edge midpoints, so a box can stretch along either axis. */
const HANDLES: Handle[] = [
  { key: "nw", hx: -1, hy: -1, cursor: "nwse-resize" },
  { key: "n", hx: 0, hy: -1, cursor: "ns-resize" },
  { key: "ne", hx: 1, hy: -1, cursor: "nesw-resize" },
  { key: "e", hx: 1, hy: 0, cursor: "ew-resize" },
  { key: "se", hx: 1, hy: 1, cursor: "nwse-resize" },
  { key: "s", hx: 0, hy: 1, cursor: "ns-resize" },
  { key: "sw", hx: -1, hy: 1, cursor: "nesw-resize" },
  { key: "w", hx: -1, hy: 0, cursor: "ew-resize" },
];

const handlePosition = (h: Handle): React.CSSProperties => ({
  left: h.hx === -1 ? 0 : h.hx === 1 ? "100%" : "50%",
  top: h.hy === -1 ? 0 : h.hy === 1 ? "100%" : "50%",
});

/** Pointer travel, in screen px, before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 3;

const SNAP_MM = 1;
const snapTo = (value: number, on: boolean) =>
  on ? Math.round(value / SNAP_MM) * SNAP_MM : round(value, 2);

const PAINT_TOOLS: ToolId[] = ["brush", "eraser"];
/** Tools that work anywhere on the label, never on a layer's box (pixels, and the path tools). */
const PIXEL_TOOLS: ToolId[] = ["brush", "eraser", "clone-stamp", "spot-heal", "paint-bucket", "remove", "marquee-rect", "marquee-ellipse", "lasso", "lasso-poly", "object-select", "quick-select", "magic-wand", ...PATH_TOOLS];
/** Tools with a round brush cursor. */
const ROUND_CURSOR: ToolId[] = ["brush", "eraser", "clone-stamp", "spot-heal", "remove", "quick-select"];

/** Screen px within which a polygonal lasso click closes on its start. */
const CLOSE_PX = 8;
const DOUBLE_CLICK_MS = 350;

const TOOL_CURSOR: Partial<Record<ToolId, string>> = {
  brush: "none",
  eraser: "none",
  "clone-stamp": "none",
  "spot-heal": "none",
  remove: "none",
  "quick-select": "none",
  "marquee-rect": "crosshair",
  "marquee-ellipse": "crosshair",
  lasso: "crosshair",
  "lasso-poly": "crosshair",
  "object-select": "crosshair",
  "magic-wand": "crosshair",
  // A bucket whose drip marks the hot spot, as in Photoshop.
  "paint-bucket": `url("data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 16 16" fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="#fff" stroke-width="2.6"><path d="M6.8 2.2l5.6 5.6-4.9 4.9a1.4 1.4 0 01-2 0L2.3 9.5a1.4 1.4 0 010-2z"/><path d="M13.6 10.2c.7 1 1 1.7 1 2.2a1 1 0 01-2 0c0-.5.3-1.2 1-2.2z"/></g><g stroke="#111" stroke-width="1.2"><path d="M6.8 2.2l5.6 5.6-4.9 4.9a1.4 1.4 0 01-2 0L2.3 9.5a1.4 1.4 0 010-2z M3 8.2h8.6"/><path d="M13.6 10.2c.7 1 1 1.7 1 2.2a1 1 0 01-2 0c0-.5.3-1.2 1-2.2z"/></g></svg>'
  )}") 18 19, crosshair`,
  hand: "grab",
  zoom: "zoom-in",
  text: "text",
  number: "crosshair",
  shape: "crosshair",
};

const CREATE_TOOLS: Partial<Record<ToolId, CreatableType>> = {
  text: "text",
  number: "number",
  shape: "shape",
};

/**
 * The design surface: the real label render plus a layer of hit-boxes, one
 * per element, and whatever the active tool draws on top.
 */
const Canvas = ({
  design,
  previewNumber,
  selectedIds,
  scale,
  showGrid,
  snap,
  fontsReady,
  tool,
  backdrop,
  viewportRef,
  crop,
  onCropChange,
  onSelect,
  onSetSelection,
  onPatch,
  onCreate,
  makeDraft,
  onEditElement,
  onStartCrop,
  onZoomStep,
  onZoomBy,
  onContextMenu,
  onDropFiles,
  moveOptions,
  transform,
  onTransformChange,
  onTransformMenu,
  brush,
  onBeginPaint,
  onCommitPaint,
  selection,
  selectOptions,
  onSelectionGesture,
  onRemoveStroke,
  onBucket,
  guides,
  paths,
  retouch,
  highlightId,
}: CanvasProps) => {
  // The marked layer is drawn even when it is hidden, so a match on a switched-off layer can still be found.
  const highlighted = highlightId ? design.elements.find((e) => e.id === highlightId) ?? null : null;
  const highlightRef = useRef<SVGPolygonElement>(null);
  useEffect(() => {
    const node = highlightRef.current;
    const viewport = viewportRef.current;
    if (!node || !viewport) return;
    // Bring the marked layer into view when it is scrolled out of it.
    const r = node.getBoundingClientRect();
    const v = viewport.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return;
    const margin = 24;
    if (r.left < v.left + margin) viewport.scrollLeft -= v.left + margin - r.left;
    else if (r.right > v.right - margin) viewport.scrollLeft += r.right - (v.right - margin);
    if (r.top < v.top + margin) viewport.scrollTop -= v.top + margin - r.top;
    else if (r.bottom > v.bottom - margin) viewport.scrollTop += r.bottom - (v.bottom - margin);
  }, [highlightId, design.id, viewportRef]);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [drawing, setDrawing] = useState<{ type: CreatableType; rect: Rect } | null>(null);
  const [panning, setPanning] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [paint, setPaint] = useState<PaintSession | null>(null);
  const paintCanvasRef = useRef<HTMLCanvasElement>(null);
  const brushCursorRef = useRef<HTMLDivElement>(null);
  /** Where the last stroke ended, per layer, for Shift-click straight lines. */
  const lastPaintPoint = useRef<{ id: string; x: number; y: number } | null>(null);
  const [selDraft, setSelDraft] = useState<SelectionDraft | null>(null);
  /** Whether the pointer is over the Free Transform frame (for the cursor). */
  const [frameHover, setFrameHover] = useState<"inside" | "outside" | null>(null);
  /** Polygonal lasso corners placed so far, and how it will combine. */
  const poly = useRef<{ points: Pt[]; mode: SelectionMode; lastClick: number } | null>(null);

  const layerState: LayerState = useMemo(
    () => ({ elements: design.elements, groups: design.groups ?? [] }),
    [design.elements, design.groups]
  );
  /** Every element the selection covers; a selected group means its members. */
  const expandedIds = useMemo(() => expandSelection(selectedIds, layerState), [selectedIds, layerState]);

  // Latest props for window-level handlers that outlive a render.
  const latest = useRef({ design, selectedIds, snap, crop, expandedIds, transform, onTransformChange, guides, scale });
  latest.current = { design, selectedIds, snap, crop, expandedIds, transform, onTransformChange, guides, scale };

  /** The guides layers snap to right now (visible, with Snap to Guides on), and how close counts. */
  const guideSnap = () => {
    const { guides: g, design: d, scale: z } = latest.current;
    const list = d.guides ?? [];
    if (!g || !g.prefs.snap || !g.prefs.showGuides || list.length === 0) return null;
    return { xs: linesOf(list, "vertical"), ys: linesOf(list, "horizontal"), tol: SNAP_PX / (PX_PER_MM * z) };
  };

  const pointToMm = useCallback(
    (clientX: number, clientY: number) => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      // A coordinate-less event must never write NaN into a design.
      if (!rect || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return { x: 0, y: 0 };
      return {
        x: (clientX - rect.left) / (PX_PER_MM * scale),
        y: (clientY - rect.top) / (PX_PER_MM * scale),
      };
    },
    [scale]
  );

  const pathTools = usePathTools({ tool, paths, scale, pointToMm });

  const selectedRaster =
    expandedIds.length === 1
      ? (design.elements.find((e): e is RasterElement => e.type === "raster" && e.id === expandedIds[0]) ?? null)
      : null;
  const retouchTools = useRetouch({
    tool,
    design,
    previewNumber,
    scale,
    brush,
    retouch,
    selectedRaster,
    pointToMm,
    paintCanvasRef,
    lastPaintPoint,
    onBeginPaint,
    onCommitPaint,
    setPaint,
  });

  /* ---------- wheel: Alt (or Ctrl / pinch) zooms about the cursor ---------- */
  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (!(event.altKey || event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const delta = event.deltaY * lines;
      // Pinch gestures arrive as ctrl+wheel with small deltas; mouse wheels
      // send ~100 per notch. Scale so both feel natural.
      const sensitivity = event.ctrlKey && Math.abs(delta) < 50 ? 0.01 : 0.0018;
      onZoomBy(Math.exp(-delta * sensitivity), event.clientX, event.clientY);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [viewportRef, onZoomBy]);

  /* ---------- arrow keys nudge the selection ---------- */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const { expandedIds: ids, design: d } = latest.current;
      if (ids.length === 0 || latest.current.crop) return;
      const target = event.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      if (target?.closest('[role="menu"]')) return;
      const deltas: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1],
      };
      const delta = deltas[event.key];
      if (!delta || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      const step = event.shiftKey ? 0.1 : 1;
      // During Free Transform the arrows nudge the frame instead.
      const session = latest.current.transform;
      if (session) {
        latest.current.onTransformChange({
          ...session,
          frame: session.frame.map((p) => ({ x: p.x + delta[0] * step, y: p.y + delta[1] * step })) as typeof session.frame,
        });
        return;
      }
      const patches: Record<string, Partial<LabelElement>> = {};
      for (const el of d.elements) {
        if (!ids.includes(el.id)) continue;
        patches[el.id] = {
          x: round(el.x + delta[0] * step, 2),
          y: round(el.y + delta[1] * step, 2),
        };
      }
      onPatch(patches, "nudge");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onPatch]);

  /* ---------- gestures ---------- */

  /** What a click on a layer picks: the layer, or (auto-select Group) its outermost group. */
  const pickTarget = (id: string) =>
    moveOptions.autoSelectTarget === "group" ? outermostGroupOf(id, layerState) ?? id : id;

  /**
   * Drag the layers in `ids` together. `primary` is the one that snaps; the
   * rest keep their offsets. `onEnd` hears whether the press became a drag.
   */
  const dragLayers = (
    event: React.PointerEvent,
    ids: string[],
    primaryId: string,
    onEnd?: (moved: boolean) => void
  ) => {
    const origins = new Map(
      design.elements.filter((e) => ids.includes(e.id)).map((e) => [e.id, { x: e.x, y: e.y }])
    );
    const primary = origins.get(primaryId);
    if (!primary) return;
    // The moved layers' box, for snapping its edges and centre to guides.
    const moving = boundsOf(design.elements.filter((e) => ids.includes(e.id)));
    const start = pointToMm(event.clientX, event.clientY);
    const startClient = { x: event.clientX, y: event.clientY };
    const key = `drag:${Date.now()}`;
    let moved = false;

    track(
      (e) => {
        if (
          !moved &&
          Math.hypot(e.clientX - startClient.x, e.clientY - startClient.y) < DRAG_THRESHOLD_PX
        ) {
          return;
        }
        moved = true;
        const point = pointToMm(e.clientX, e.clientY);
        let dx = point.x - start.x;
        let dy = point.y - start.y;
        // Shift mid-drag constrains to the dominant axis.
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        // Snap the grabbed layer and carry the rest with it unchanged.
        let sdx = snapTo(primary.x + dx, latest.current.snap) - primary.x;
        let sdy = snapTo(primary.y + dy, latest.current.snap) - primary.y;
        // A nearby guide wins over the grid, on each axis that is free to move.
        const lines = guideSnap();
        if (lines && moving) {
          const { x, y, width: w, height: h } = moving;
          const gx = dx === 0 && e.shiftKey ? null : snapShift([x + dx, x + dx + w / 2, x + dx + w], lines.xs, lines.tol);
          const gy = dy === 0 && e.shiftKey ? null : snapShift([y + dy, y + dy + h / 2, y + dy + h], lines.ys, lines.tol);
          if (gx !== null) sdx = dx + gx;
          if (gy !== null) sdy = dy + gy;
        }
        const patches: Record<string, Partial<LabelElement>> = {};
        origins.forEach((o, id) => {
          patches[id] = { x: round(o.x + sdx, 2), y: round(o.y + sdy, 2) };
        });
        onPatch(patches, key);
      },
      () => onEnd?.(moved)
    );
  };

  /** Select `element` from a click (auto-select), then drag the selection. */
  const startMove = (event: React.PointerEvent, element: LabelElement, forceMode?: SelectMode) => {
    const mode: SelectMode =
      forceMode ?? (event.shiftKey ? "add" : event.ctrlKey || event.metaKey ? "toggle" : "replace");
    const target = pickTarget(element.id);
    const covered = expandedIds.includes(element.id);
    const already = selectedIds.includes(target);
    let selection: string[];
    if (mode === "replace") {
      // Clicking anything already covered (say, a member of a selected group)
      // drags the whole selection.
      selection = covered ? selectedIds : [target];
      if (!covered) onSelect(target, "replace");
    } else {
      onSelect(target, mode);
      selection =
        mode === "toggle" && already
          ? selectedIds.filter((id) => id !== target)
          : [...selectedIds.filter((id) => id !== target), target];
    }
    const ids = expandSelection(selection, layerState);
    if (!ids.includes(element.id)) return;
    dragLayers(event, ids, element.id, (moved) => {
      // A plain click on one layer of a multi-selection narrows to it.
      if (!moved && mode === "replace" && already && selectedIds.length > 1) {
        onSelect(target, "replace");
      }
    });
  };

  /**
   * A Move-tool press on `element` (the layer under the pointer) or on empty
   * canvas (null). With auto-select on, a click picks what is under it. With
   * it off, clicks never change the selection: the selected layers stay
   * selected and drag from anywhere, and Ctrl/Cmd-click picks a layer for
   * that one click (Shift adds), as in Photoshop.
   */
  const pressMove = (event: React.PointerEvent, element: LabelElement | null) => {
    const temporary = !moveOptions.autoSelect && (event.ctrlKey || event.metaKey);
    if (moveOptions.autoSelect || temporary) {
      if (element) startMove(event, element, temporary ? (event.shiftKey ? "add" : "replace") : undefined);
      else startMarquee(event);
      return;
    }
    if (expandedIds.length > 0) {
      event.preventDefault();
      const primary = element && expandedIds.includes(element.id) ? element.id : expandedIds[0];
      dragLayers(event, expandedIds, primary);
      return;
    }
    // Nothing selected and nothing picked by clicks: a drag on empty canvas still marquees.
    if (!element) startMarquee(event);
  };

  const startResize = (event: React.PointerEvent, element: LabelElement, handle: Handle) => {
    event.stopPropagation();
    event.preventDefault();
    const start = pointToMm(event.clientX, event.clientY);
    const origin: Rect = { x: element.x, y: element.y, width: element.width, height: element.height };
    const corner = handle.hx !== 0 && handle.hy !== 0;
    const key = `resize:${Date.now()}`;
    track(
      (e) => {
        const point = pointToMm(e.clientX, e.clientY);
        // Images keep their proportions from a corner by default; Shift
        // flips that, for every layer type.
        // Linked width and height do the same from any handle. Point
        // text always scales as a whole: its box follows the type.
        const keepAspect =
          isPointText(element) || (element.lockAspect || (element.type === "image" && corner)) !== e.shiftKey;
        const box = resizeBox(origin, handle.hx, handle.hy, point.x - start.x, point.y - start.y, {
          keepAspect,
          fromCenter: e.altKey,
        });
        const s = latest.current.snap;
        const next = {
          x: snapTo(box.x, s),
          y: snapTo(box.y, s),
          width: Math.max(MIN_ELEMENT_MM, snapTo(box.width, s)),
          height: Math.max(MIN_ELEMENT_MM, snapTo(box.height, s)),
        };
        // The dragged edges snap to guides — unless that would break kept proportions.
        const lines = !keepAspect && !e.altKey ? guideSnap() : null;
        if (lines) {
          const right = box.x + box.width;
          const bottom = box.y + box.height;
          if (handle.hx === -1) {
            const left = snapValue(box.x, lines.xs, lines.tol);
            if (left !== box.x && right - left >= MIN_ELEMENT_MM) Object.assign(next, { x: round(left, 3), width: round(right - left, 3) });
          } else if (handle.hx === 1) {
            const r = snapValue(right, lines.xs, lines.tol);
            if (r !== right && r - box.x >= MIN_ELEMENT_MM) Object.assign(next, { x: box.x, width: round(r - box.x, 3) });
          }
          if (handle.hy === -1) {
            const top = snapValue(box.y, lines.ys, lines.tol);
            if (top !== box.y && bottom - top >= MIN_ELEMENT_MM) Object.assign(next, { y: round(top, 3), height: round(bottom - top, 3) });
          } else if (handle.hy === 1) {
            const b = snapValue(bottom, lines.ys, lines.tol);
            if (b !== bottom && b - box.y >= MIN_ELEMENT_MM) Object.assign(next, { y: box.y, height: round(b - box.y, 3) });
          }
        }
        onPatch({ [element.id]: next }, key);
      },
      () => {}
    );
  };

  /** Scale every selected layer together from the selection box's handles. */
  const startSelectionResize = (event: React.PointerEvent, handle: Handle) => {
    event.stopPropagation();
    event.preventDefault();
    const members = design.elements.filter((e) => expandedIds.includes(e.id));
    const box = boundsOf(members);
    if (!box || box.width <= 0 || box.height <= 0) return;
    const start = pointToMm(event.clientX, event.clientY);
    const key = `scale:${Date.now()}`;
    const corner = handle.hx !== 0 && handle.hy !== 0;
    track(
      (e) => {
        const point = pointToMm(e.clientX, e.clientY);
        // Corners keep proportions by default for a group; Shift frees them.
        const next = resizeBox(box, handle.hx, handle.hy, point.x - start.x, point.y - start.y, {
          keepAspect: corner !== e.shiftKey,
          fromCenter: e.altKey,
        });
        const sx = next.width / box.width;
        const sy = next.height / box.height;
        const patches: Record<string, Partial<LabelElement>> = {};
        for (const m of members) {
          patches[m.id] = {
            x: round(next.x + (m.x - box.x) * sx, 3),
            y: round(next.y + (m.y - box.y) * sy, 3),
            width: Math.max(MIN_ELEMENT_MM / 10, round(m.width * sx, 3)),
            height: Math.max(MIN_ELEMENT_MM / 10, round(m.height * sy, 3)),
          };
        }
        onPatch(patches, key);
      },
      () => {}
    );
  };

  /* ---------- painting ---------- */

  /** Topmost visible pixel layer with paint under a point, above `belowIndex`. */
  const rasterAt = (point: { x: number; y: number }, belowIndex = -1): RasterElement | null => {
    for (let i = design.elements.length - 1; i > belowIndex; i -= 1) {
      const el = design.elements[i];
      if (el.type === "raster" && isEffectivelyVisible(el, design.groups) && rasterHit(el, point.x, point.y)) return el;
    }
    return null;
  };

  const startPaint = async (event: React.PointerEvent, erase: boolean) => {
    event.preventDefault();
    const target = onBeginPaint(erase);
    if (!target) return;
    const isMask = target.kind === "mask";
    const el = target.element;
    const rect = isMask ? target.frame : { x: el.x, y: el.y, width: el.width, height: el.height };
    const pxW = isMask ? target.pxWidth : target.element.pxWidth;
    const pxH = isMask ? target.pxHeight : target.element.pxHeight;
    const src = isMask ? target.src : target.element.src;
    const scaleX = pxW / rect.width;
    const scaleY = pxH / rect.height;
    const toPx = (e: { clientX: number; clientY: number; pressure?: number; pointerType?: string }) => {
      const p = pointToMm(e.clientX, e.clientY);
      // Mouse pressure is a constant 0.5; treat it as full pressure.
      const pressure = e.pointerType === "pen" && e.pressure ? e.pressure : 1;
      return { x: (p.x - rect.x) * scaleX, y: (p.y - rect.y) * scaleY, pressure };
    };
    const baseSettings = isMask ? target.settings : brush;
    const settings = event.shiftKey ? { ...baseSettings, smoothing: 0 } : baseSettings;
    // On a mask, the eraser paints the background grey instead of erasing.
    const stroke = new BrushStroke(pxW, pxH, settings, isMask ? false : erase);
    const first = toPx(event);
    const strokeKey = isMask ? `${el.id}:mask` : el.id;
    // Shift-click: a straight line from where the last stroke ended.
    const last = lastPaintPoint.current;
    if (event.shiftKey && last && last.id === strokeKey) {
      stroke.addPoint({ x: last.x, y: last.y, pressure: 1 });
    }
    stroke.addPoint(first);
    let latestPoint = first;

    setPaint({ id: el.id, rect, pxWidth: pxW, pxHeight: pxH, mask: isMask });
    const base = src ? (await decodeRaster(src))?.image ?? null : null;

    let frame = 0;
    const draw = () => {
      frame = 0;
      const canvas = paintCanvasRef.current;
      if (canvas && stroke.dirty) stroke.render(canvas, base);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    stroke.dirty = true;
    schedule();
    const airbrush = settings.airbrush ? window.setInterval(() => (stroke.tick(), schedule()), 40) : 0;

    track(
      (e) => {
        latestPoint = toPx(e);
        stroke.addPoint(latestPoint);
        schedule();
      },
      () => {
        window.clearInterval(airbrush);
        if (frame) cancelAnimationFrame(frame);
        const canvas = paintCanvasRef.current;
        let out = "";
        if (canvas) {
          stroke.render(canvas, base);
          try {
            // Not every environment returns a string here (jsdom gives null).
            const url: unknown = canvas.toDataURL("image/png");
            out = typeof url === "string" ? url : "";
          } catch {
            out = "";
          }
        }
        lastPaintPoint.current = { id: strokeKey, x: latestPoint.x, y: latestPoint.y };
        if (out.startsWith("data:image/png")) {
          onCommitPaint(target, out, erase ? "Eraser" : "Brush Tool");
          // Keep the live canvas up until the new pixels have decoded, so
          // the layer never flickers back to its old state.
          void decodeRaster(out).then(() => setPaint(null));
        } else {
          setPaint(null);
        }
      }
    );
  };

  /* ---------- selection tools ---------- */

  const startMarqueeSelect = (event: React.PointerEvent, kind: "rect" | "ellipse") => {
    event.preventDefault();
    const mode = modeFromModifiers(event, selectOptions.mode);
    const start = pointToMm(event.clientX, event.clientY);
    const startClient = { x: event.clientX, y: event.clientY };
    let rect: Rect | null = null;
    track(
      (e) => {
        if (!rect && Math.hypot(e.clientX - startClient.x, e.clientY - startClient.y) < DRAG_THRESHOLD_PX) return;
        // Keys held at the press chose the mode; pressed mid-drag they
        // constrain (Shift) or draw from the centre (Alt), as in Photoshop.
        rect = marqueeRect(start, pointToMm(e.clientX, e.clientY), {
          square: e.shiftKey && !event.shiftKey,
          fromCenter: e.altKey && !event.altKey,
        });
        setSelDraft({ kind, rect });
      },
      () => {
        setSelDraft(null);
        onSelectionGesture({ kind, rect, mode });
      }
    );
  };

  const startLasso = (event: React.PointerEvent) => {
    event.preventDefault();
    const mode = modeFromModifiers(event, selectOptions.mode);
    const points: Pt[] = [pointToMm(event.clientX, event.clientY)];
    track(
      (e) => {
        points.push(pointToMm(e.clientX, e.clientY));
        setSelDraft({ kind: "lasso", points: points.slice() });
      },
      () => {
        setSelDraft(null);
        onSelectionGesture({ kind: "lasso", points, mode });
      }
    );
  };

  const finishPoly = useCallback(() => {
    const p = poly.current;
    poly.current = null;
    setSelDraft(null);
    if (p && p.points.length >= 3) onSelectionGesture({ kind: "lasso", points: p.points, mode: p.mode });
  }, [onSelectionGesture]);

  const cancelPoly = useCallback(() => {
    poly.current = null;
    setSelDraft(null);
  }, []);

  const polyClick = (event: React.PointerEvent) => {
    event.preventDefault();
    const point = pointToMm(event.clientX, event.clientY);
    const now = Date.now();
    const p = poly.current;
    if (!p) {
      poly.current = { points: [point], mode: modeFromModifiers(event, selectOptions.mode), lastClick: now };
      setSelDraft({ kind: "poly", points: [point], hover: point });
      return;
    }
    const first = p.points[0];
    const nearStart = Math.hypot(point.x - first.x, point.y - first.y) * PX_PER_MM * scale < CLOSE_PX;
    const doubled = now - p.lastClick < DOUBLE_CLICK_MS;
    if ((nearStart && p.points.length >= 3) || (doubled && p.points.length >= 3)) {
      finishPoly();
      return;
    }
    p.lastClick = now;
    if (!doubled) p.points.push(point);
    setSelDraft({ kind: "poly", points: p.points.slice(), hover: point });
  };

  // Leaving the polygonal lasso drops a half-drawn shape.
  useEffect(() => {
    if (tool !== "lasso-poly") cancelPoly();
  }, [tool, cancelPoly]);

  // Enter closes the polygon, Backspace removes a corner, Esc abandons it.
  // Listening in the capture phase runs this before App's own shortcuts, so
  // Esc here never also drops the existing selection.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const p = poly.current;
      if (!p) return;
      if (event.key === "Escape") cancelPoly();
      else if (event.key === "Enter") finishPoly();
      else if (event.key === "Backspace" || event.key === "Delete") {
        p.points.pop();
        if (p.points.length === 0) cancelPoly();
        else setSelDraft({ kind: "poly", points: p.points.slice(), hover: p.points[p.points.length - 1] });
      } else return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cancelPoly, finishPoly]);

  /** Quick selection and Remove: a round brush whose stroke is the gesture. */
  const startStroke = (event: React.PointerEvent, tone: "select" | "remove") => {
    event.preventDefault();
    const mode = modeFromModifiers(event, selectOptions.mode);
    const diameter = tone === "remove" ? selectOptions.removeSize : selectOptions.size;
    const points: Pt[] = [pointToMm(event.clientX, event.clientY)];
    setSelDraft({ kind: "stroke", points: points.slice(), diameter, tone });
    track(
      (e) => {
        points.push(pointToMm(e.clientX, e.clientY));
        setSelDraft({ kind: "stroke", points: points.slice(), diameter, tone });
      },
      () => {
        setSelDraft(null);
        if (tone === "remove") onRemoveStroke(points, diameter);
        else onSelectionGesture({ kind: "quick", points, mode });
      }
    );
  };

  /** Object selection: click an object, or drag a box around it. */
  const startObjectSelect = (event: React.PointerEvent) => {
    event.preventDefault();
    const mode = modeFromModifiers(event, selectOptions.mode);
    const start = pointToMm(event.clientX, event.clientY);
    const startClient = { x: event.clientX, y: event.clientY };
    let rect: Rect | null = null;
    track(
      (e) => {
        if (!rect && Math.hypot(e.clientX - startClient.x, e.clientY - startClient.y) < DRAG_THRESHOLD_PX) return;
        rect = normalizeRect(start, pointToMm(e.clientX, e.clientY));
        setSelDraft({ kind: "box", rect });
      },
      () => {
        setSelDraft(null);
        const box = rect as Rect | null;
        if (box && box.width > 0.5 && box.height > 0.5) onSelectionGesture({ kind: "object", box, mode });
        else onSelectionGesture({ kind: "object", point: start, mode });
      }
    );
  };

  const startSelectionTool = (event: React.PointerEvent): boolean => {
    switch (tool) {
      case "marquee-rect":
        startMarqueeSelect(event, "rect");
        return true;
      case "marquee-ellipse":
        startMarqueeSelect(event, "ellipse");
        return true;
      case "lasso":
        startLasso(event);
        return true;
      case "lasso-poly":
        polyClick(event);
        return true;
      case "magic-wand":
        event.preventDefault();
        onSelectionGesture({
          kind: "wand",
          point: pointToMm(event.clientX, event.clientY),
          mode: modeFromModifiers(event, selectOptions.mode),
        });
        return true;
      case "quick-select":
        startStroke(event, "select");
        return true;
      case "remove":
        startStroke(event, "remove");
        return true;
      case "object-select":
        startObjectSelect(event);
        return true;
      default:
        return false;
    }
  };

  /** Keep the brush outline under the pointer without re-rendering. */
  const moveBrushCursor = (event: React.PointerEvent) => {
    const node = brushCursorRef.current;
    if (!node) return;
    // Alt with the Clone Stamp shows a target for the source instead.
    if (tool === "clone-stamp" && event.altKey) {
      node.style.display = "none";
      return;
    }
    const surface = surfaceRef.current?.getBoundingClientRect();
    if (!surface) return;
    // Quick selection and Remove size their brush in mm; the paint brush in layer px.
    const mmBrush = tool === "remove" ? selectOptions.removeSize : tool === "quick-select" ? selectOptions.size : null;
    const target = design.elements.find(
      (e): e is RasterElement => e.type === "raster" && expandedIds.length === 1 && e.id === expandedIds[0]
    );
    const perMm = target ? pxPerMm(target).x : RASTER_DPI / 25.4;
    const d = Math.max(3, (mmBrush ?? brush.size / perMm) * PX_PER_MM * scale);
    const roundness = mmBrush ? 1 : brush.roundness / 100;
    node.style.width = `${d}px`;
    node.style.height = `${d * roundness}px`;
    node.style.left = `${event.clientX - surface.left - d / 2}px`;
    node.style.top = `${event.clientY - surface.top - (d * roundness) / 2}px`;
    node.style.transform = !mmBrush && brush.angle ? `rotate(${brush.angle}deg)` : "";
    node.style.display = "block";
  };

  const startCropDrag = (event: React.PointerEvent, element: ImageElement, handle: Handle | null) => {
    event.stopPropagation();
    event.preventDefault();
    const session = latest.current.crop;
    if (!session) return;
    const frame = fullFrame(element);
    const origin = cropRect(frame, session.crop);
    const start = pointToMm(event.clientX, event.clientY);
    track(
      (e) => {
        const point = pointToMm(e.clientX, e.clientY);
        const dx = point.x - start.x;
        const dy = point.y - start.y;
        let next: Rect;
        if (!handle) {
          // Drag inside the crop to slide it over the image.
          next = {
            ...origin,
            x: Math.min(Math.max(origin.x + dx, frame.x), frame.x + frame.width - origin.width),
            y: Math.min(Math.max(origin.y + dy, frame.y), frame.y + frame.height - origin.height),
          };
        } else {
          next = resizeCropRect(origin, frame, handle.hx, handle.hy, dx, dy, session.ratio);
        }
        onCropChange(cropFromRect(frame, next));
      },
      () => {}
    );
  };

  const startMarquee = (event: React.PointerEvent) => {
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    const base = additive ? selectedIds : [];
    if (!additive) onSetSelection([]);
    const start = pointToMm(event.clientX, event.clientY);
    track(
      (e) => {
        const rect = normalizeRect(start, pointToMm(e.clientX, e.clientY));
        setMarquee(rect);
        const hits = latest.current.design.elements
          .filter((el) => isEffectivelyVisible(el, latest.current.design.groups) && intersects(rect, el))
          .map((el) => el.id);
        onSetSelection([...new Set([...base, ...hits])]);
      },
      () => setMarquee(null)
    );
  };

  const startDraw = (event: React.PointerEvent, type: CreatableType) => {
    const lines = guideSnap();
    const pressed = pointToMm(event.clientX, event.clientY);
    // Drawing starts (and ends) on a nearby guide.
    const start = lines
      ? { x: snapValue(pressed.x, lines.xs, lines.tol), y: snapValue(pressed.y, lines.ys, lines.tol) }
      : pressed;
    const startClient = { x: event.clientX, y: event.clientY };
    let rect: Rect | null = null;
    const s = latest.current.snap;
    track(
      (e) => {
        if (Math.hypot(e.clientX - startClient.x, e.clientY - startClient.y) < DRAG_THRESHOLD_PX) return;
        let end = pointToMm(e.clientX, e.clientY);
        if (lines) end = { x: snapValue(end.x, lines.xs, lines.tol), y: snapValue(end.y, lines.ys, lines.tol) };
        if (e.shiftKey) {
          // Shift keeps width and height equal: a square, a circle.
          const size = Math.max(Math.abs(end.x - start.x), Math.abs(end.y - start.y));
          end = {
            x: start.x + Math.sign(end.x - start.x || 1) * size,
            y: start.y + Math.sign(end.y - start.y || 1) * size,
          };
        }
        // Alt draws outwards from the starting point instead of from a corner.
        const origin = e.altKey ? { x: 2 * start.x - end.x, y: 2 * start.y - end.y } : start;
        const r = normalizeRect(origin, end);
        rect = {
          x: snapTo(r.x, s),
          y: snapTo(r.y, s),
          width: Math.max(MIN_ELEMENT_MM, snapTo(r.width, s)),
          height: Math.max(MIN_ELEMENT_MM, snapTo(r.height, s)),
        };
        setDrawing({ type, rect });
      },
      () => {
        setDrawing(null);
        const tiny = !rect || (rect.width < 1.5 && rect.height < 1.5);
        onCreate(type, tiny ? null : rect, { x: snapTo(start.x, s), y: snapTo(start.y, s) });
      }
    );
  };

  const startPan = (event: React.PointerEvent) => {
    const node = viewportRef.current;
    if (!node) return;
    event.preventDefault();
    const start = { x: event.clientX, y: event.clientY, left: node.scrollLeft, top: node.scrollTop };
    setPanning(true);
    track(
      (e) => {
        node.scrollLeft = start.left - (e.clientX - start.x);
        node.scrollTop = start.top - (e.clientY - start.y);
      },
      () => setPanning(false)
    );
  };

  /** Presses that land on empty canvas (or fall through a layer). */
  const handleViewportPointerDown = (event: React.PointerEvent) => {
    if (event.button === 2) return; // right-click opens the context menu instead
    if (event.button === 1 || tool === "hand") {
      startPan(event);
      return;
    }
    if (tool === "zoom") {
      onZoomStep(event.altKey ? -1 : 1, event.clientX, event.clientY);
      return;
    }
    if (PAINT_TOOLS.includes(tool)) {
      void startPaint(event, tool === "eraser");
      return;
    }
    if (retouchTools.onPointerDown(event)) return;
    if (tool === "paint-bucket") {
      event.preventDefault();
      onBucket?.(pointToMm(event.clientX, event.clientY));
      return;
    }
    if (isPathTool(tool)) {
      pathTools.onPointerDown(event);
      return;
    }
    if (startSelectionTool(event)) return;
    const createType = CREATE_TOOLS[tool];
    if (createType) {
      event.preventDefault();
      startDraw(event, createType);
      return;
    }
    if (tool === "move") {
      // Free Transform: drag inside the frame to move it, outside to rotate.
      if (transform) {
        startBodyGesture(event, transform, pointToMm, onTransformChange);
        return;
      }
      // Painted pixels are clickable even though pixel layers have no hit box.
      const point = pointToMm(event.clientX, event.clientY);
      const raster = rasterAt(point);
      if (raster) {
        pressMove(event, raster);
        return;
      }
      // A selected pixel layer can be dragged from anywhere in its box.
      const selectedRaster = design.elements.find(
        (e) => e.type === "raster" && expandedIds.length === 1 && e.id === expandedIds[0]
      );
      if (selectedRaster && containsPoint(selectedRaster, point)) {
        pressMove(event, selectedRaster);
        return;
      }
      pressMove(event, null);
    }
  };

  const handleElementPointerDown = (event: React.PointerEvent, element: LabelElement) => {
    if (event.button !== 0 || tool === "hand" || tool === "zoom" || PIXEL_TOOLS.includes(tool)) return; // let the viewport handle it
    // Paint on a pixel layer above this one wins the click.
    if (tool === "move") {
      const index = design.elements.findIndex((e) => e.id === element.id);
      const raster = rasterAt(pointToMm(event.clientX, event.clientY), index);
      if (raster) {
        event.stopPropagation();
        pressMove(event, raster);
        return;
      }
    }
    const createType = CREATE_TOOLS[tool];
    if (createType) {
      // Clicking existing text with the text tool edits it rather than
      // stacking a new layer on top.
      if (createType === element.type && createType !== "shape") {
        event.stopPropagation();
        onSelect(element.id, "replace");
        onEditElement(element.id);
      }
      return;
    }
    event.stopPropagation();
    if (tool === "crop") {
      if (element.type === "image" && element.src) onStartCrop(element.id);
      else onSelect(element.id, "replace");
      return;
    }
    pressMove(event, element);
  };

  /* ---------- drag & drop files ---------- */

  const hasFiles = (event: React.DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");

  const dropHandlers = {
    onDragEnter: (event: React.DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDropActive(true);
    },
    onDragOver: (event: React.DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      if (!dropActive) setDropActive(true);
    },
    onDragLeave: (event: React.DragEvent) => {
      const next = event.relatedTarget as Node | null;
      if (!next || !viewportRef.current?.contains(next)) setDropActive(false);
    },
    onDrop: (event: React.DragEvent) => {
      setDropActive(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      event.preventDefault();
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-element-id]");
      onDropFiles(files, pointToMm(event.clientX, event.clientY), target?.dataset.elementId ?? null);
    },
  };

  /* ---------- right-click ---------- */

  /** Layer ids under the pointer, topmost first, for the Move tool's layer picker. */
  const hitsAt = (event: React.MouseEvent, clicked?: string) => {
    const ids = layersAt(design, pointToMm(event.clientX, event.clientY)).map((e) => e.id);
    // The layer the browser says was clicked is under the pointer, whatever the maths says.
    return clicked && !ids.includes(clicked) ? [clicked, ...ids] : ids;
  };

  const handleViewportContextMenu = (event: React.MouseEvent) => {
    event.preventDefault();
    if (isPathTool(tool) && paths) {
      paths.onContextMenu(event);
      return;
    }
    if (transform) {
      onTransformMenu(event);
      return;
    }
    if (tool === "move") {
      const hits = hitsAt(event);
      // With auto-select off the menu acts on the selection, wherever you click.
      const id = !moveOptions.autoSelect ? selectedIds[0] ?? null : null;
      onContextMenu(event, id, hits);
      return;
    }
    onContextMenu(event, null);
  };

  const handleElementContextMenu = (event: React.MouseEvent, element: LabelElement, isSelected: boolean) => {
    event.preventDefault();
    event.stopPropagation();
    if (transform) {
      onTransformMenu(event);
      return;
    }
    if (tool === "move" && !moveOptions.autoSelect) {
      // Clicks don't select: list what is here and keep the selection.
      onContextMenu(event, selectedIds[0] ?? null, hitsAt(event, element.id));
      return;
    }
    const id = pickTarget(element.id);
    if (!isSelected) onSelect(id, "replace");
    onContextMenu(event, id, tool === "move" ? hitsAt(event, element.id) : undefined);
  };

  /* ---------- render ---------- */

  // While cropping, the label shows the image through the crop overlay
  // instead, so the committed version must not draw underneath it.
  // Likewise a pixel layer being painted shows through the live canvas.
  const hiddenId = crop?.id ?? (paint && !paint.mask ? paint.id : null);
  // A shape being dragged out is drawn for real, as the layer it will become.
  const draft = useMemo(
    () => (drawing?.type === "shape" ? makeDraft?.("shape", drawing.rect) ?? null : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- makeDraft is a fresh closure every render
    [drawing]
  );
  const renderDesign = useMemo(() => {
    if (!hiddenId && !draft) return design;
    const elements = hiddenId
      ? design.elements.map((e) => (e.id === hiddenId ? { ...e, visible: false } : e))
      : design.elements;
    return { ...design, elements: draft ? [...elements, draft] : elements };
  }, [design, hiddenId, draft]);

  const px = (mm: number) => mm * PX_PER_MM * scale;
  const gridPx = PX_PER_MM * 5 * scale; // a 5mm grid
  // One plain layer gets its own handles; a group or several layers get one
  // selection box that scales them together.
  const single = expandedIds.length === 1 && selectedIds.length === 1 ? expandedIds[0] : null;
  const selectionBox =
    !single && expandedIds.length > 0
      ? boundsOf(design.elements.filter((e) => expandedIds.includes(e.id) && isEffectivelyVisible(e, design.groups)))
      : null;
  const paintElement = paint ? design.elements.find((e) => e.id === paint.id) : undefined;
  const cropElement =
    crop && (design.elements.find((e) => e.id === crop.id && e.type === "image") as ImageElement | undefined);

  const viewportCursor = panning
    ? "grabbing"
    : transform && tool === "move"
      ? frameHover === "outside" && rotatesOutside(transform)
        ? ROTATE_CURSOR
        : "default"
      : retouchTools.cursor
        ? retouchTools.cursor
      : selection.busy && isSelectionTool(tool)
        ? "progress"
        : isPathTool(tool)
          ? pathTools.cursor
          : TOOL_CURSOR[tool] ?? "default";

  // Selection chrome: hidden while painting, cropping or transforming, or when switched off.
  const showChrome = moveOptions.showTransformControls && !transform && !PIXEL_TOOLS.includes(tool);
  const selectedElements = showChrome
    ? design.elements.filter(
        (e) => expandedIds.includes(e.id) && e.id !== crop?.id && isEffectivelyVisible(e, design.groups)
      )
    : [];
  // With auto-select off, hovering a layer means nothing, so it gets no highlight.
  const hoverHighlight = !(tool === "move" && !moveOptions.autoSelect) && !transform;
  const transformPreview =
    transform && transform.originals.length === 1
      ? design.elements.find((e) => e.id === transform.originals[0].id) ?? null
      : null;

  const rulerOffset = guides?.prefs.showRulers ? RULER_PX : 0;

  return (
    <div ref={wrapperRef} className="relative h-full w-full">
    <div
      ref={viewportRef}
      className="canvas-viewport h-full w-full overflow-auto"
      data-backdrop={backdrop}
      style={{
        cursor: viewportCursor,
        // Rulers take a strip along the top and left.
        ...(rulerOffset
          ? { position: "absolute", top: rulerOffset, left: rulerOffset, right: 0, bottom: 0, width: "auto", height: "auto" }
          : {}),
      }}
      onPointerDown={handleViewportPointerDown}
      onPointerMove={(e) => {
        const at = pointToMm(e.clientX, e.clientY);
        setPointerMm(at);
        if (ROUND_CURSOR.includes(tool)) moveBrushCursor(e);
        retouchTools.onPointerMove(e);
        const p = poly.current;
        if (p) setSelDraft({ kind: "poly", points: p.points.slice(), hover: at });
        pathTools.onPointerMove(e);
        if (transform) {
          const over = insideFrame(transform, at) ? "inside" : "outside";
          if (over !== frameHover) setFrameHover(over);
        }
      }}
      onPointerLeave={() => {
        setPointerMm(null);
        pathTools.onPointerLeave();
        retouchTools.onPointerLeave();
        if (brushCursorRef.current) brushCursorRef.current.style.display = "none";
      }}
      onContextMenu={handleViewportContextMenu}
      {...dropHandlers}
    >
      <div className="flex min-h-full min-w-full w-max p-12">
        <div
          style={{
            width: px(design.width),
            height: px(design.height),
            boxShadow: "0 10px 40px rgba(0,0,0,0.35), 0 0 0 1px var(--border-strong)",
          }}
          className="relative m-auto shrink-0"
        >
          <div
            ref={surfaceRef}
            data-label-surface=""
            style={{
              transform: `scale(${scale})`,
              transformOrigin: "top left",
              width: design.width * PX_PER_MM,
              height: design.height * PX_PER_MM,
              position: "relative",
              touchAction: "none",
            }}
          >
            {/* Hold the label back until uploaded fonts are usable, so the first
                thing drawn is already at the right advance width rather than a
                fallback that reflows a moment later. */}
            {fontsReady ? (
              <Label design={renderDesign} number={previewNumber} />
            ) : (
              <div
                className="flex h-full w-full items-center justify-center"
                style={{ background: design.background }}
              >
                <span className="text-xs text-[var(--text-faint)]">Loading fonts…</span>
              </div>
            )}
          </div>

          {/* Grid overlay, drawn above the label but below the hit-boxes. */}
          {showGrid && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                backgroundImage:
                  "linear-gradient(to right, rgba(56,110,220,0.28) 1px, transparent 1px)," +
                  "linear-gradient(to bottom, rgba(56,110,220,0.28) 1px, transparent 1px)",
                backgroundSize: `${gridPx}px ${gridPx}px`,
              }}
            />
          )}

          {/* Interaction layer, in screen pixels so handles stay a usable size. */}
          <div className="absolute inset-0">
            {design.elements.map((element) => {
              // A layer that is switched off (or sits in a hidden group) has no
              // presence on the canvas: nothing to click, hover or drag.
              if (!isEffectivelyVisible(element, design.groups)) return null;
              const isSelected = expandedIds.includes(element.id);
              const isCropping = crop?.id === element.id;
              // The Move tool resizes any layer; the Text tool can come back to a
              // paragraph's box and adjust it.
              const boxHandles =
                tool === "move"
                  ? showChrome
                  : tool === "text" && element.type === "text" && !isPointText(element) && !isPathText(element) && !transform;
              // Type on a path stands off its path, outside the layer's box: the
              // hit area reaches out by the type's height so the letters can be clicked.
              const reach = isPathText(element) ? -px(element.typography.fontSize * MM_PER_PT * 1.2) : 0;
              // Pixel layers are hit-tested by their painted pixels instead,
              // so a full-label layer never blocks the layers beneath it.
              const passThrough =
                tool === "hand" ||
                tool === "zoom" ||
                PIXEL_TOOLS.includes(tool) ||
                isCropping ||
                // Free Transform takes every press itself.
                !!transform ||
                element.type === "raster" ||
                // Fill and adjustment layers cover the label; pick them in Layers.
                element.type === "adjustment";
              return (
                <div
                  key={element.id}
                  className="pointer-events-none"
                  style={{
                    position: "absolute",
                    left: px(element.x),
                    top: px(element.y),
                    width: px(element.width),
                    height: px(element.height),
                    // The same rotation, flips and distortion the label renders with,
                    // so clicks land on what you see.
                    ...frameTransformCss(element, PX_PER_MM * scale),
                  }}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    data-element-id={element.id}
                    aria-label={`Select ${element.name}`}
                    aria-pressed={isSelected}
                    onPointerDown={(e) => handleElementPointerDown(e, element)}
                    onDoubleClick={() => tool === "move" && onEditElement(element.id)}
                    onContextMenu={(e) => handleElementContextMenu(e, element, isSelected)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelect(element.id, e.shiftKey ? "add" : "replace");
                      }
                    }}
                    className={`layer-hit absolute inset-0 transition-[outline-color,background-color] ${
                      hoverHighlight ? "layer-hit-hover" : ""
                    }`}
                    style={{
                      ...(reach ? { inset: reach } : {}),
                      pointerEvents: passThrough ? "none" : "auto",
                      // The Move tool keeps the ordinary arrow, over a layer or not.
                      cursor:
                        tool === "move"
                          ? "default"
                          : tool === "crop"
                            ? element.type === "image"
                              ? "crosshair"
                              : "default"
                            : undefined,
                      // The selection is drawn by the outline overlay below, which
                      // follows skew, perspective and warp and never tints the art.
                      outline: isCropping || PIXEL_TOOLS.includes(tool) ? "none" : undefined,
                      background: "transparent",
                    }}
                  />

                  {single === element.id &&
                    boxHandles &&
                    !crop &&
                    // Box handles cannot follow a distorted or warped shape; Free Transform can.
                    !hasDistort(element) &&
                    !hasWarp(element) &&
                    HANDLES.map((handle) => (
                      <div
                        key={handle.key}
                        role="button"
                        tabIndex={-1}
                        aria-label={`Resize ${element.name} (${handle.key})`}
                        data-handle={handle.key}
                        onPointerDown={(e) => startResize(e, element, handle)}
                        className="transform-handle pointer-events-auto absolute"
                        style={{ ...handlePosition(handle), cursor: handle.cursor }}
                      />
                    ))}
                </div>
              );
            })}

            {selectedElements.length > 0 && (
              <svg
                aria-hidden="true"
                data-selection-outline=""
                className="pointer-events-none absolute left-0 top-0 overflow-visible"
                width="1"
                height="1"
              >
                {selectedElements.map((el) => {
                  const pts = outlineOf(el)
                    .map((p) => `${px(p.x)},${px(p.y)}`)
                    .join(" ");
                  return (
                    <g key={el.id}>
                      {/* A white halo under the accent line keeps it visible on any artwork. */}
                      <polygon points={pts} fill="none" stroke="#fff" strokeWidth={3} strokeOpacity={0.85} strokeLinejoin="round" />
                      <polygon points={pts} fill="none" style={{ stroke: "var(--accent)" }} strokeWidth={1.25} strokeLinejoin="round" />
                    </g>
                  );
                })}
              </svg>
            )}

            {highlighted && (
              <svg
                aria-hidden="true"
                data-find-highlight={highlighted.id}
                className="find-highlight pointer-events-none absolute left-0 top-0 overflow-visible"
                width="1"
                height="1"
              >
                {(() => {
                  const pts = outlineOf(highlighted)
                    .map((p) => `${px(p.x)},${px(p.y)}`)
                    .join(" ");
                  return (
                    // Keyed by the layer, so the pulse plays again for each one gone to.
                    <g key={highlighted.id}>
                      <polygon points={pts} fill="none" stroke="#fff" strokeWidth={6} strokeOpacity={0.9} strokeLinejoin="round" />
                      <polygon ref={highlightRef} className="find-highlight-ring" points={pts} strokeWidth={3} strokeLinejoin="round" />
                    </g>
                  );
                })()}
              </svg>
            )}

            {selectionBox && tool === "move" && !crop && showChrome && (
              <div
                role="group"
                aria-label="Selection bounds"
                className="pointer-events-none absolute outline outline-1 outline-[var(--accent)]"
                style={{
                  left: px(selectionBox.x),
                  top: px(selectionBox.y),
                  width: px(selectionBox.width),
                  height: px(selectionBox.height),
                }}
              >
                {HANDLES.map((handle) => (
                  <div
                    key={handle.key}
                    role="button"
                    tabIndex={-1}
                    aria-label={`Scale selection (${handle.key})`}
                    onPointerDown={(e) => startSelectionResize(e, handle)}
                    className="transform-handle pointer-events-auto absolute"
                    style={{ ...handlePosition(handle), cursor: handle.cursor }}
                  />
                ))}
              </div>
            )}

            {transform && (
              <TransformOverlay
                session={transform}
                preview={transformPreview}
                px={px}
                pointToMm={pointToMm}
                onChange={onTransformChange}
                interactive={tool === "move"}
              />
            )}

            {paint && (
              <canvas
                ref={paintCanvasRef}
                width={paint.pxWidth}
                height={paint.pxHeight}
                aria-hidden="true"
                className="pointer-events-none absolute"
                style={{
                  left: px(paint.rect.x),
                  top: px(paint.rect.y),
                  width: px(paint.rect.width),
                  height: px(paint.rect.height),
                  // A mask being painted previews as a darkening of what it hides.
                  ...(paint.mask
                    ? { mixBlendMode: "multiply" as const, opacity: 0.6 }
                    : {
                        // The layer's mask keeps hiding what it hides while it is painted.
                        ...(paintElement ? maskStyle(paintElement.mask, paintElement.vectorMask) : {}),
                        opacity: paintElement?.opacity !== undefined ? paintElement.opacity / 100 : undefined,
                        filter:
                          paintElement && "effects" in paintElement ? effectsToCss(paintElement.effects) : undefined,
                      }),
                }}
              />
            )}

            {pathTools.overlay(px)}

            {retouchTools.overlay(px)}

            <SelectionOverlay
              width={px(design.width)}
              height={px(design.height)}
              labelMm={{ width: design.width, height: design.height }}
              grid={selection.grid}
              outline={selection.outline}
              draft={selDraft}
              refine={selection.refine}
              busy={selection.busy}
            />

            {ROUND_CURSOR.includes(tool) && (
              <div ref={brushCursorRef} aria-hidden="true" className="brush-cursor" style={{ display: "none" }} />
            )}

            {cropElement && crop && (
              <CropOverlay
                element={cropElement}
                session={crop}
                px={px}
                onDrag={(e, handle) => startCropDrag(e, cropElement, handle)}
              />
            )}

            {marquee && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute border border-[var(--accent)] bg-[var(--accent-soft)]"
                style={{
                  left: px(marquee.x),
                  top: px(marquee.y),
                  width: px(marquee.width),
                  height: px(marquee.height),
                }}
              />
            )}

            {drawing && (
              <div
                aria-hidden="true"
                data-drawing={drawing.type}
                // A shape shows itself as it is drawn; a text area has only its frame to show.
                className={`pointer-events-none absolute ${draft ? "" : "border border-[var(--accent)]"}`}
                style={{
                  left: px(drawing.rect.x),
                  top: px(drawing.rect.y),
                  width: px(drawing.rect.width),
                  height: px(drawing.rect.height),
                }}
              >
                <span className="absolute -bottom-5 left-0 whitespace-nowrap rounded bg-[var(--accent)] px-1 text-[10px] text-[var(--accent-text)]">
                  {round(drawing.rect.width, 1)} × {round(drawing.rect.height, 1)} mm
                </span>
              </div>
            )}
          </div>
        </div>
      </div>

    </div>

      {guides && (
        <RulersAndGuides
          wrapperRef={wrapperRef}
          viewportRef={viewportRef}
          surfaceRef={surfaceRef}
          scale={scale}
          width={design.width}
          height={design.height}
          unit={design.unit}
          guides={design.guides ?? []}
          preview={guides.preview}
          prefs={guides.prefs}
          editable={tool === "move" && !transform && !crop}
          onChange={guides.onChange}
          onShow={guides.onShow}
          onEdit={guides.onEdit}
          onGuideMenu={guides.onGuideMenu}
          onRulerMenu={guides.onRulerMenu}
        />
      )}

      {dropActive && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-[var(--radius)] border-2 border-dashed border-[var(--accent)] bg-[var(--accent-soft)]"
        >
          <span className="rounded-[var(--radius)] bg-[var(--surface)] px-3 py-2 text-xs font-medium text-[var(--text)] shadow-xl">
            Drop to place image on the label
          </span>
        </div>
      )}
    </div>
  );
};

/** The crop UI: the whole image ghosted, the kept region bright, 8 handles. */
const CropOverlay = ({
  element,
  session,
  px,
  onDrag,
}: {
  element: ImageElement;
  session: CropSession;
  px: (mm: number) => number;
  onDrag: (event: React.PointerEvent, handle: Handle | null) => void;
}) => {
  const frame = fullFrame(element);
  const rect = cropRect(frame, session.crop);
  const uncropped = { ...element, crop: undefined };
  const handles = session.ratio ? HANDLES.filter((h) => h.hx !== 0 && h.hy !== 0) : HANDLES;

  return (
    <>
      {/* Everything outside the crop, dimmed. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute overflow-hidden"
        style={{ left: px(frame.x), top: px(frame.y), width: px(frame.width), height: px(frame.height) }}
      >
        <img src={element.src} alt="" style={{ ...imageContentStyle(uncropped), opacity: 0.35 }} />
        <div className="absolute inset-0 border border-dashed border-white/60" />
      </div>

      {/* The kept region, at full brightness. */}
      <div
        role="group"
        aria-label={`Crop ${element.name}`}
        className="crop-box absolute overflow-visible"
        style={{
          left: px(rect.x),
          top: px(rect.y),
          width: px(rect.width),
          height: px(rect.height),
          cursor: "move",
        }}
        onPointerDown={(e) => onDrag(e, null)}
      >
        <div className="pointer-events-none absolute inset-0 overflow-hidden">
          <div
            className="absolute"
            style={{
              left: px(frame.x - rect.x),
              top: px(frame.y - rect.y),
              width: px(frame.width),
              height: px(frame.height),
            }}
          >
            <img src={element.src} alt="" style={imageContentStyle(uncropped)} />
          </div>
          {/* Rule-of-thirds guides. */}
          <div className="crop-thirds absolute inset-0" />
        </div>
        {handles.map((handle) => (
          <div
            key={handle.key}
            role="button"
            tabIndex={-1}
            aria-label={`Crop handle ${handle.key}`}
            onPointerDown={(e) => onDrag(e, handle)}
            className="crop-handle absolute"
            style={{ ...handlePosition(handle), cursor: handle.cursor }}
          />
        ))}
      </div>
    </>
  );
};

export default Canvas;
