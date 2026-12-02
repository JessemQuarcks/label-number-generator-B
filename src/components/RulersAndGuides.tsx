import { useCallback, useLayoutEffect, useState } from "react";
import type { RefObject } from "react";
import type { Guide, Unit } from "../types";
import type { GuideOrientation, GuidePrefs } from "../lib/guides";
import { makeGuide, rulerSteps, SNAP_PX, snapValue, ticksBetween } from "../lib/guides";
import { fromMm, PX_PER_MM, round } from "../lib/units";
import { usePointerMm } from "../lib/pointerStore";
import { track } from "../lib/track";

/** Ruler thickness, screen px. */
export const RULER_PX = 18;

/** Half the width of the invisible band that makes a 1px guide easy to grab. */
const GRAB_PX = 3;
const DRAG_THRESHOLD_PX = 2;

/** Where the label sits, in px from the canvas wrapper's top-left, and the wrapper's size. */
interface Frame {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RulersAndGuidesProps {
  wrapperRef: RefObject<HTMLDivElement>;
  viewportRef: RefObject<HTMLDivElement>;
  surfaceRef: RefObject<HTMLDivElement>;
  scale: number;
  /** Label size, mm. */
  width: number;
  height: number;
  unit: Unit;
  guides: Guide[];
  /** Guides a dialog is previewing (New Guide, New Guide Layout), drawn dashed. */
  preview: Guide[] | null;
  prefs: GuidePrefs;
  /** Guides can be moved: the Move tool, with nothing else (transform, crop) in charge. */
  editable: boolean;
  onChange: (guides: Guide[], key: string) => void;
  /** A guide was dragged out while guides were hidden: show them. */
  onShow: () => void;
  onEdit: (id: string) => void;
  onGuideMenu: (event: React.MouseEvent, id: string) => void;
  onRulerMenu: (event: React.MouseEvent) => void;
}

/** A guide being dragged: an existing one (id) or a new one off a ruler (id null). */
interface Drag {
  id: string | null;
  orientation: GuideOrientation;
  position: number;
  color?: string;
  /** False while the pointer is over a ruler or off the canvas: letting go there deletes. */
  inside: boolean;
}

const formatMm = (mm: number, unit: Unit) => `${round(fromMm(mm, unit), unit === "cm" ? 3 : 2)} ${unit}`;

/**
 * Photoshop-style rulers along the top and left of the canvas, and the
 * guides on top of it. Lives outside the scrolling viewport, so it follows
 * scrolling and zoom by measuring where the label is.
 */
const RulersAndGuides = ({
  wrapperRef,
  viewportRef,
  surfaceRef,
  scale,
  width,
  height,
  unit,
  guides,
  preview,
  prefs,
  editable,
  onChange,
  onShow,
  onEdit,
  onGuideMenu,
  onRulerMenu,
}: RulersAndGuidesProps) => {
  const [frame, setFrame] = useState<Frame>({ x: 0, y: 0, width: 0, height: 0 });
  const [drag, setDrag] = useState<Drag | null>(null);
  const ppm = PX_PER_MM * scale;
  const rulers = prefs.showRulers;
  const off = rulers ? RULER_PX : 0;

  const measure = useCallback(() => {
    const wrap = wrapperRef.current?.getBoundingClientRect();
    const surf = surfaceRef.current?.getBoundingClientRect();
    if (!wrap || !surf) return;
    const next = { x: surf.left - wrap.left, y: surf.top - wrap.top, width: wrap.width, height: wrap.height };
    setFrame((f) =>
      f.x === next.x && f.y === next.y && f.width === next.width && f.height === next.height ? f : next
    );
  }, [wrapperRef, surfaceRef]);

  // Re-measure whenever anything that moves the label changes.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    if (wrapperRef.current) observer.observe(wrapperRef.current);
    return () => {
      viewport.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  }, [measure, viewportRef, wrapperRef]);

  /** Pointer → guide position, mm, with Shift snapping to ruler ticks and Snap to the label's edges and centre. */
  const positionAt = (e: PointerEvent | React.PointerEvent, orientation: GuideOrientation, skipId?: string) => {
    const surf = surfaceRef.current?.getBoundingClientRect();
    if (!surf) return 0;
    const raw = orientation === "vertical" ? (e.clientX - surf.left) / ppm : (e.clientY - surf.top) / ppm;
    if (e.shiftKey) {
      const { major, minor } = rulerSteps(ppm);
      const step = minor || major;
      return round(Math.round(raw / step) * step, 3);
    }
    if (prefs.snap) {
      const size = orientation === "vertical" ? width : height;
      const lines = [0, size / 2, size, ...guides.filter((g) => g.orientation === orientation && g.id !== skipId).map((g) => g.position)];
      return round(snapValue(raw, lines, SNAP_PX / ppm), 3);
    }
    return round(raw, 3);
  };

  /** Over the canvas itself, not a ruler or anywhere outside. */
  const insideCanvas = (e: PointerEvent | React.PointerEvent) => {
    const r = viewportRef.current?.getBoundingClientRect();
    if (!r) return false;
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  };

  const startDrag = (e: React.PointerEvent, orientation: GuideOrientation, existing: Guide | null) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    let current: Drag | null = null;
    track(
      (ev) => {
        if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_THRESHOLD_PX) return;
        moved = true;
        current = {
          id: existing?.id ?? null,
          orientation,
          position: positionAt(ev, orientation, existing?.id),
          color: existing?.color,
          inside: insideCanvas(ev),
        };
        setDrag(current);
      },
      () => {
        setDrag(null);
        const done = current;
        if (!moved || !done) return;
        if (existing) {
          // Dragged back onto a ruler (or off the canvas): gone.
          const next = done.inside
            ? guides.map((g) => (g.id === existing.id ? { ...g, position: done.position } : g))
            : guides.filter((g) => g.id !== existing.id);
          onChange(next, done.inside ? `guide-move:${Date.now()}` : "guide-delete");
        } else if (done.inside) {
          onChange([...guides, makeGuide(orientation, done.position)], "guide-new");
          if (!prefs.showGuides) onShow();
        }
      }
    );
  };

  /** Screen offset, within the guide area, of a guide at `mm`. */
  const at = (orientation: GuideOrientation, mm: number) =>
    (orientation === "vertical" ? frame.x : frame.y) + mm * ppm - off;

  const areaW = Math.max(0, frame.width - off);
  const areaH = Math.max(0, frame.height - off);

  const renderGuide = (g: Pick<Guide, "orientation" | "position" | "color">, key: string, opts: {
    guide?: Guide;
    dashed?: boolean;
    faded?: boolean;
  }) => {
    const p = at(g.orientation, g.position);
    const extent = g.orientation === "vertical" ? areaW : areaH;
    // Off-screen guides are skipped (an unmeasured canvas shows them all).
    if (extent > 0 && (p < -GRAB_PX || p > extent + GRAB_PX)) return null;
    const vertical = g.orientation === "vertical";
    const color = g.color ?? prefs.color;
    const line = `1px ${opts.dashed || prefs.style === "dashed" ? "dashed" : "solid"} ${color}`;
    const interactive = !!opts.guide && editable && !prefs.locked;
    const guide = opts.guide;
    return (
      <div
        key={key}
        data-guide-id={guide?.id}
        data-guide-preview={opts.dashed ? "" : undefined}
        role={guide ? "separator" : undefined}
        aria-orientation={guide ? g.orientation : undefined}
        aria-label={guide ? `${vertical ? "Vertical" : "Horizontal"} guide at ${formatMm(g.position, unit)}` : undefined}
        className="absolute"
        style={{
          ...(vertical
            ? { left: p - GRAB_PX, top: 0, bottom: 0, width: GRAB_PX * 2 + 1 }
            : { top: p - GRAB_PX, left: 0, right: 0, height: GRAB_PX * 2 + 1 }),
          pointerEvents: interactive ? "auto" : "none",
          cursor: interactive ? (vertical ? "col-resize" : "row-resize") : undefined,
          opacity: opts.faded ? 0.45 : 1,
        }}
        onPointerDown={interactive && guide ? (e) => startDrag(e, g.orientation, guide) : undefined}
        onDoubleClick={interactive && guide ? () => onEdit(guide.id) : undefined}
        onContextMenu={
          guide && editable
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                onGuideMenu(e, guide.id);
              }
            : undefined
        }
        onWheel={(e) => {
          if (!e.altKey && !e.ctrlKey && !e.metaKey) viewportRef.current?.scrollBy(e.deltaX, e.deltaY);
        }}
      >
        <div
          className="pointer-events-none absolute"
          style={
            vertical
              ? { left: GRAB_PX, top: 0, bottom: 0, borderLeft: line }
              : { top: GRAB_PX, left: 0, right: 0, borderTop: line }
          }
        />
      </div>
    );
  };

  return (
    <>
      {/* Guides, clipped to the canvas area beside the rulers. */}
      <div
        className="pointer-events-none absolute overflow-hidden"
        data-guide-layer=""
        style={{ left: off, top: off, right: 0, bottom: 0 }}
      >
        {prefs.showGuides &&
          guides.map((g) => (g.id === drag?.id ? null : renderGuide(g, g.id, { guide: g })))}
        {preview?.map((g) => renderGuide(g, `preview-${g.id}`, { dashed: true }))}
        {drag && renderGuide(drag, "drag", { faded: !drag.inside })}
        {drag && drag.inside && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute whitespace-nowrap rounded bg-[var(--accent)] px-1 text-[10px] text-[var(--accent-text)]"
            style={
              drag.orientation === "vertical"
                ? { left: at("vertical", drag.position) + 6, top: 6 }
                : { top: at("horizontal", drag.position) + 6, left: 6 }
            }
          >
            {drag.orientation === "vertical" ? "X" : "Y"}: {formatMm(drag.position, unit)}
          </div>
        )}
      </div>

      {rulers && (
        <>
          <Ruler
            orientation="horizontal"
            length={areaW}
            origin={frame.x - off}
            ppm={ppm}
            unit={unit}
            onPointerDown={(e) => startDrag(e, "horizontal", null)}
            onContextMenu={onRulerMenu}
          />
          <Ruler
            orientation="vertical"
            length={areaH}
            origin={frame.y - off}
            ppm={ppm}
            unit={unit}
            onPointerDown={(e) => startDrag(e, "vertical", null)}
            onContextMenu={onRulerMenu}
          />
          <div
            aria-hidden="true"
            className="ruler-corner absolute left-0 top-0 border-b border-r border-[var(--border)] bg-[var(--surface)]"
            style={{ width: RULER_PX, height: RULER_PX }}
            onContextMenu={(e) => {
              e.preventDefault();
              onRulerMenu(e);
            }}
          />
        </>
      )}
    </>
  );
};

/**
 * One ruler. `orientation` is the ruler's own: the horizontal (top) ruler
 * measures x and makes horizontal guides, as in Photoshop.
 */
const Ruler = ({
  orientation,
  length,
  origin,
  ppm,
  unit,
  onPointerDown,
  onContextMenu,
}: {
  orientation: "horizontal" | "vertical";
  length: number;
  /** Screen offset of the label's 0 within the ruler. */
  origin: number;
  ppm: number;
  unit: Unit;
  onPointerDown: (e: React.PointerEvent) => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) => {
  const horizontal = orientation === "horizontal";
  const { major, minor } = rulerSteps(ppm);
  const from = -origin / ppm;
  const to = (length - origin) / ppm;
  const pos = (mm: number) => round(origin + mm * ppm, 1) + 0.5;
  const T = RULER_PX;

  let d = "";
  const majors = ticksBetween(from, to, major);
  for (const mm of majors) {
    const p = pos(mm);
    d += horizontal ? `M${p} 0V${T}` : `M0 ${p}H${T}`;
  }
  if (minor) {
    const half = major / 2;
    for (const mm of ticksBetween(from, to, minor)) {
      if (Math.abs(mm / major - Math.round(mm / major)) < 1e-6) continue;
      const isHalf = Math.abs(mm / half - Math.round(mm / half)) < 1e-6;
      const len = isHalf ? T * 0.45 : T * 0.25;
      const p = pos(mm);
      d += horizontal ? `M${p} ${T - len}V${T}` : `M${T - len} ${p}H${T}`;
    }
  }
  const label = (mm: number) => String(round(fromMm(mm, unit), 3));

  return (
    <div
      role="presentation"
      data-ruler={orientation}
      aria-label={horizontal ? "Horizontal ruler" : "Vertical ruler"}
      title="Drag to make a guide"
      className="ruler absolute select-none overflow-hidden border-[var(--border)] bg-[var(--surface)] text-[var(--text-faint)]"
      style={
        horizontal
          ? { left: T, top: 0, width: length, height: T, borderBottomWidth: 1, cursor: "s-resize" }
          : { left: 0, top: T, width: T, height: length, borderRightWidth: 1, cursor: "e-resize" }
      }
      onPointerDown={onPointerDown}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(e);
      }}
    >
      <svg width={horizontal ? length : T} height={horizontal ? T : length} className="block" aria-hidden="true">
        <path d={d} stroke="currentColor" strokeWidth={1} fill="none" shapeRendering="crispEdges" />
        {majors.map((mm) =>
          horizontal ? (
            <text key={mm} x={pos(mm) + 3} y={9} fontSize={9} fill="currentColor">
              {label(mm)}
            </text>
          ) : (
            <text
              key={mm}
              x={9}
              y={pos(mm) + 3}
              fontSize={9}
              fill="currentColor"
              transform={`rotate(-90 9 ${pos(mm) + 3})`}
            >
              {label(mm)}
            </text>
          )
        )}
        <PointerMark horizontal={horizontal} origin={origin} ppm={ppm} />
      </svg>
    </div>
  );
};

/** The pointer's position, marked on the ruler. Subscribes alone, so moving the mouse redraws only this. */
const PointerMark = ({ horizontal, origin, ppm }: { horizontal: boolean; origin: number; ppm: number }) => {
  const at = usePointerMm();
  if (!at) return null;
  const p = round(origin + (horizontal ? at.x : at.y) * ppm, 1) + 0.5;
  return horizontal ? (
    <line x1={p} x2={p} y1={0} y2={RULER_PX} stroke="var(--accent)" strokeWidth={1} />
  ) : (
    <line y1={p} y2={p} x1={0} x2={RULER_PX} stroke="var(--accent)" strokeWidth={1} />
  );
};

export default RulersAndGuides;
