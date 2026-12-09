/**
 * The Navigator panel: the whole label in miniature, with a frame around the
 * part the work area is showing. Drag the frame (or click anywhere on the
 * thumbnail) to pan there; the slider and the percentage beneath it zoom
 * about the middle of the view.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LabelDesign } from "../types";
import { PX_PER_MM } from "../lib/units";
import { track } from "../lib/track";
import { MAX_ZOOM, MIN_ZOOM, ZOOM_SLIDER_MAX, clipToLabel, sliderToZoom, visibleRect, zoomToSlider } from "../lib/zoom";
import type { MmRect } from "../lib/zoom";
import Label from "./Label";
import { Icon } from "./icons";
import ZoomField from "./ZoomField";

/** The thumbnail never grows taller than this, px. */
const MAX_THUMB_HEIGHT = 170;
/** Its width until the panel has been measured (and in tests, which have no layout). */
const FALLBACK_WIDTH = 240;
/** Arrow keys on the thumbnail pan by this share of the view. */
const KEY_PAN = 0.2;

export interface NavigatorProps {
  design: LabelDesign;
  /** The serial number the canvas is previewing. */
  number: number;
  scale: number;
  isFit: boolean;
  /** The canvas's scrolling work area. */
  viewportRef: React.RefObject<HTMLDivElement>;
  onZoom: (scale: number) => void;
  onStep: (direction: 1 | -1) => void;
  onFit: () => void;
}

/** The thumbnail redraws once edits have paused for this long, ms. */
const THUMB_DELAY = 250;

/**
 * The label drawn small. Drawing it costs as much as drawing the canvas, so
 * it waits for a pause in the editing rather than redrawing on every
 * keystroke and every step of a drag.
 */
const Thumbnail = memo(function Thumbnail({ design, number, scale }: { design: LabelDesign; number: number; scale: number }) {
  const [shown, setShown] = useState({ design, number });
  useEffect(() => {
    const timer = window.setTimeout(() => setShown({ design, number }), THUMB_DELAY);
    return () => window.clearTimeout(timer);
  }, [design, number]);
  // Another label (a different tab, or a new size) shows at once: the frame is drawn for its proportions.
  const stale = shown.design.id !== design.id || shown.design.width !== design.width || shown.design.height !== design.height;
  const now = stale ? { design, number } : shown;
  return <Label design={now.design} number={now.number} scale={scale} />;
});

const sameRect = (a: MmRect | null, b: MmRect | null) =>
  a === b || (!!a && !!b && Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.width - b.width) < 0.01 && Math.abs(a.height - b.height) < 0.01);

const Navigator = ({ design, number, scale, isFit, viewportRef, onZoom, onStep, onFit }: NavigatorProps) => {
  const boxRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(FALLBACK_WIDTH);
  /** What the work area shows, in mm from the label's corner (it can run past the label). */
  const [view, setView] = useState<MmRect | null>(null);
  const [dragging, setDragging] = useState(false);

  const labelW = design.width * PX_PER_MM;
  const labelH = design.height * PX_PER_MM;
  const thumbScale = Math.min(boxWidth / labelW, MAX_THUMB_HEIGHT / labelH);
  const thumbW = labelW * thumbScale;
  const thumbH = labelH * thumbScale;

  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  /** Where the work area is looking right now. */
  const measure = useCallback((): MmRect | null => {
    const viewport = viewportRef.current;
    const surface = viewport?.querySelector("[data-label-surface]");
    if (!viewport || !surface) return null;
    const v = viewport.getBoundingClientRect();
    const s = surface.getBoundingClientRect();
    return visibleRect(
      s,
      {
        left: v.left + viewport.clientLeft,
        top: v.top + viewport.clientTop,
        // Without the scrollbars, when the browser reports them.
        width: viewport.clientWidth || v.width,
        height: viewport.clientHeight || v.height,
      },
      PX_PER_MM * scaleRef.current
    );
  }, [viewportRef]);

  const refresh = useCallback(() => {
    const next = measure();
    setView((prev) => (sameRect(prev, next) ? prev : next));
  }, [measure]);

  // Follow the work area: scrolling, resizing, zooming and a change of label size.
  useLayoutEffect(() => {
    refresh();
    const viewport = viewportRef.current;
    if (!viewport) return;
    viewport.addEventListener("scroll", refresh, { passive: true });
    const observer = new ResizeObserver(refresh);
    observer.observe(viewport);
    const content = viewport.firstElementChild;
    if (content) observer.observe(content);
    return () => {
      viewport.removeEventListener("scroll", refresh);
      observer.disconnect();
    };
  }, [refresh, viewportRef, scale, design.width, design.height]);

  // The thumbnail is as wide as the panel lets it be.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const fit = () => setBoxWidth(box.clientWidth > 0 ? box.clientWidth : FALLBACK_WIDTH);
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  /** Scroll the work area so its top-left corner shows this point of the label. */
  const panTo = (x: number, y: number) => {
    const viewport = viewportRef.current;
    const now = measure();
    if (!viewport || !now) return;
    const pxPerMm = PX_PER_MM * scaleRef.current;
    viewport.scrollLeft += (x - now.x) * pxPerMm;
    viewport.scrollTop += (y - now.y) * pxPerMm;
    refresh();
  };

  const pointerMm = (e: { clientX: number; clientY: number }) => {
    const r = thumbRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / (PX_PER_MM * thumbScale), y: (e.clientY - r.top) / (PX_PER_MM * thumbScale) };
  };

  const startDrag = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    const now = measure();
    if (!now) return;
    event.preventDefault();
    const at = pointerMm(event);
    const inside = at.x >= now.x && at.x <= now.x + now.width && at.y >= now.y && at.y <= now.y + now.height;
    // Grab the frame where it was pressed; a press anywhere else brings the view's centre there first.
    const grab = inside ? { x: at.x - now.x, y: at.y - now.y } : { x: now.width / 2, y: now.height / 2 };
    if (!inside) panTo(at.x - grab.x, at.y - grab.y);
    setDragging(true);
    track(
      (e) => {
        const p = pointerMm(e);
        panTo(p.x - grab.x, p.y - grab.y);
      },
      () => setDragging(false)
    );
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const now = measure();
    if (!now) return;
    const dx = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    const dy = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (!dx && !dy) return;
    event.preventDefault();
    event.stopPropagation();
    panTo(now.x + dx * now.width * KEY_PAN, now.y + dy * now.height * KEY_PAN);
  };

  const frame = view ? clipToLabel(view, design.width, design.height) : null;
  /** The whole label is in view: there is nowhere to pan to. */
  const showsAll = !!frame && frame.width >= design.width - 0.01 && frame.height >= design.height - 0.01;
  const k = PX_PER_MM * thumbScale;

  return (
    <div className="flex flex-col gap-2 p-2.5">
      <div ref={boxRef} className="flex justify-center rounded-[5px] bg-[var(--surface-2)] py-2">
        <div
          ref={thumbRef}
          role="group"
          aria-label="Navigator thumbnail: drag to pan"
          tabIndex={0}
          data-navigator-thumb=""
          onPointerDown={startDrag}
          onKeyDown={onKeyDown}
          className="relative shrink-0 overflow-hidden outline-none ring-1 ring-[var(--border-strong)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          style={{ width: thumbW, height: thumbH, cursor: dragging ? "grabbing" : showsAll ? "default" : "grab", touchAction: "none" }}
        >
          <div aria-hidden="true" className="pointer-events-none absolute left-0 top-0">
            <Thumbnail design={design} number={number} scale={thumbScale} />
          </div>
          {frame && (
            <div
              data-navigator-frame=""
              className="pointer-events-none absolute border-[1.5px] border-[var(--danger)]"
              style={{
                left: frame.x * k,
                top: frame.y * k,
                width: Math.max(frame.width * k, 3),
                height: Math.max(frame.height * k, 3),
                // Everything outside the frame is dimmed a little, so the frame reads at any size.
                boxShadow: showsAll ? undefined : "0 0 0 9999px rgba(0,0,0,0.28)",
              }}
            />
          )}
        </div>
      </div>

      <div className="flex items-center gap-1">
        <ZoomField scale={scale} onZoom={onZoom} onStep={onStep} label="Navigator zoom" className="!h-6 border-[var(--border)] bg-[var(--surface-2)]" />
        <button
          type="button"
          aria-label="Zoom out"
          title="Zoom out (−)"
          disabled={scale <= MIN_ZOOM + 0.001}
          onClick={() => onStep(-1)}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-30"
        >
          <Icon name="zoomOut" size={13} />
        </button>
        <input
          type="range"
          aria-label="Zoom slider"
          aria-valuetext={`${Math.round(scale * 100)}%`}
          min={0}
          max={ZOOM_SLIDER_MAX}
          step={1}
          value={zoomToSlider(scale)}
          onChange={(e) => onZoom(sliderToZoom(Number(e.target.value)))}
          // Hand the keyboard back to the editor once the mouse lets go.
          onPointerUp={(e) => e.currentTarget.blur()}
          className="range-input min-w-0 flex-1"
        />
        <button
          type="button"
          aria-label="Zoom in"
          title="Zoom in (+)"
          disabled={scale >= MAX_ZOOM - 0.001}
          onClick={() => onStep(1)}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-30"
        >
          <Icon name="zoom" size={13} />
        </button>
        <button
          type="button"
          aria-pressed={isFit}
          title="Fit on screen (Ctrl+0)"
          onClick={onFit}
          className={`h-6 shrink-0 rounded-[5px] px-2 text-[11px] ${
            isFit ? "bg-[var(--accent)] text-[var(--accent-text)]" : "text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
          }`}
        >
          Fit
        </button>
      </div>
    </div>
  );
};

export default Navigator;
