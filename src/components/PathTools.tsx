/**
 * The Pen tools and the path selection tools on the canvas: every pointer
 * gesture, the keys they answer to while active, and the overlay that draws
 * the active path's anchors, handles and the rubber band.
 *
 * Paths are edited in label millimetres; the App turns each edit into a
 * write on the path's real home (the Paths panel, a shape layer's outline,
 * a vector mask). Each gesture writes under one undo key.
 */
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { PathOp, PathPoint, Subpath, VectorPath } from "../types";
import type { ToolId } from "../lib/tools";
import { isPathTool } from "../lib/tools";
import { PX_PER_MM } from "../lib/units";
import { track } from "../lib/track";
import type { Pt } from "../lib/paths/bezier";
import {
  dist,
  EMPTY_PATH,
  hitAnchor,
  hitComponent,
  hitSegment,
  isStraight,
  pathD,
  segment,
  subpathD,
} from "../lib/paths/bezier";
import type { AnchorKey } from "../lib/paths/edit";
import {
  anchorKey,
  anchorsInRect,
  appendPoint,
  bendSegment,
  clean,
  closeSubpath,
  componentKeys,
  componentsOf,
  deleteAnchors,
  deleteComponents,
  deletePoint,
  dragHandles,
  duplicateComponents,
  insertPoint,
  moveAnchors,
  moveHandle,
  parseKey,
  popPoint,
  reverseSubpath,
  startSubpath,
  toCorner,
  toggleAutoCorner,
  updatePoint,
} from "../lib/paths/edit";
import { fitCurve, simplifyPolyline } from "../lib/paths/fit";
import type { EdgeMap } from "../lib/paths/edges";
import { detailThreshold, nearestRidge, snapToEdge, traceEdge } from "../lib/paths/edges";
import type { PathTarget } from "../lib/paths/targets";
import { sameTarget } from "../lib/paths/targets";
import type { ActivePath } from "../lib/paths/usePaths";
import type { PenToolDefaults } from "../lib/workspace";

/** What the canvas needs from the App to run the path tools. */
export interface CanvasPaths {
  active: ActivePath | null;
  anchors: AnchorKey[];
  pen: PenToolDefaults;
  /** Paths the selection tools can pick by clicking (shape layers' outlines), topmost first. */
  pickable: () => { target: PathTarget; path: VectorPath }[];
  onAnchors: (keys: AnchorKey[]) => void;
  onActivate: (target: PathTarget | null) => void;
  /** Write a path; calls sharing `key` are one undo step. */
  onWrite: (target: PathTarget, path: VectorPath, key: string) => void;
  /** A drawing tool needs somewhere new to draw: the Work Path, or a new shape layer. */
  onCreate: (path: VectorPath, key: string) => PathTarget | null;
  /** Picking a shape layer's outline also selects the layer. */
  onSelectLayer: (id: string) => void;
  /** The label's edges for Magnetic and Content-Aware Tracing (null where pixels can't be read). */
  edges: () => Promise<{ map: EdgeMap; pxPerMm: number } | null>;
  /** Changes whenever the edges may have changed. */
  edgesKey: unknown;
  onContextMenu: (event: React.MouseEvent) => void;
}

const HIT_PX = 6;
const CLOSE_PX = 8;
const DRAG_PX = 3;
const DOUBLE_CLICK_MS = 350;

const pt = (x: number, y: number): Pt => ({ x, y });

/** Shift: snap the direction from `from` to `to` to 45° steps. */
export const constrain45 = (from: Pt, to: Pt): Pt => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-12) return to;
  const step = Math.PI / 4;
  const a = Math.round(Math.atan2(dy, dx) / step) * step;
  // Keep the projection onto the snapped direction, as Photoshop does.
  const along = dx * Math.cos(a) + dy * Math.sin(a);
  return pt(from.x + Math.cos(a) * along, from.y + Math.sin(a) * along);
};

type Rect = { x: number; y: number; width: number; height: number };
const rectOf = (a: Pt, b: Pt): Rect => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

/** Which handles are shown: those of the selected anchors and of the segments touching them. */
export const visibleHandles = (path: VectorPath, keys: Iterable<AnchorKey>) => {
  const out = new Map<string, { sub: number; index: number; side: "in" | "out" }>();
  for (const k of keys) {
    const { sub, index } = parseKey(k);
    const sp = path.subpaths[sub];
    if (!sp || !sp.points[index]) continue;
    const n = sp.points.length;
    const add = (i: number, side: "in" | "out") => {
      if (i < 0 || i >= n) return;
      if (sp.points[i][side]) out.set(`${sub}:${i}:${side}`, { sub, index: i, side });
    };
    add(index, "in");
    add(index, "out");
    add(sp.closed ? (index - 1 + n) % n : index - 1, "out");
    add(sp.closed ? (index + 1) % n : index + 1, "in");
  }
  return [...out.values()];
};

type CursorKind = "pen" | "penNew" | "penAdd" | "penDelete" | "penClose" | "penContinue" | "convert" | "direct" | "select" | "crosshair";

const cursorSvg = (glyph: string) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M1.5 1.5l9 3.2 4.5 9.3-9.3-4.5z" fill="#fff" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/><path d="M1.5 1.5l5.6 5.6" stroke="#000" stroke-width="1"/><circle cx="7.6" cy="7.6" r="1.1" fill="#000"/>${glyph}</svg>`
  )}") 1 1, crosshair`;

const glyphText = (t: string) =>
  `<text x="15" y="22" font-family="sans-serif" font-size="10" font-weight="700" fill="#000" stroke="#fff" stroke-width="2.5" paint-order="stroke">${t}</text>`;

const CURSORS: Record<CursorKind, string> = {
  pen: cursorSvg(""),
  penNew: cursorSvg(glyphText("*")),
  penAdd: cursorSvg(glyphText("+")),
  penDelete: cursorSvg(glyphText("−")),
  penClose: cursorSvg(`<circle cx="18" cy="18" r="3" fill="none" stroke="#000" stroke-width="1.4"/>`),
  penContinue: cursorSvg(glyphText("/")),
  convert: `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M2 20L10 4l8 16" fill="none" stroke="#fff" stroke-width="3.5"/><path d="M2 20L10 4l8 16" fill="none" stroke="#000" stroke-width="1.4"/></svg>`
  )}") 10 4, crosshair`,
  direct: `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M2 2l12.5 10.3H8.6l3.2 6.4-2.3 1.1-3.2-6.4L2 17.8z" fill="#fff" stroke="#000" stroke-width="1.2" stroke-linejoin="round"/></svg>`
  )}") 2 2, default`,
  select: `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M2 2l12.5 10.3H8.6l3.2 6.4-2.3 1.1-3.2-6.4L2 17.8z" fill="#000" stroke="#fff" stroke-width="1.2" stroke-linejoin="round"/></svg>`
  )}") 2 2, default`,
  crosshair: "crosshair",
};

interface Props {
  tool: ToolId;
  paths: CanvasPaths | undefined;
  scale: number;
  pointToMm: (clientX: number, clientY: number) => Pt;
}

type Drawing = { target: PathTarget; sub: number };

export const usePathTools = ({ tool, paths, scale, pointToMm }: Props) => {
  const latest = useRef({ tool, paths, scale });
  latest.current = { tool, paths, scale };
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const drawingRef = useRef<Drawing | null>(null);
  const [hover, setHover] = useState<Pt | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [live, setLive] = useState<Pt[] | null>(null);
  const [trace, setTraceState] = useState<{ points: Pt[]; closed: boolean } | null>(null);
  // The same, readable inside a click (state lags a render behind).
  const traceRef = useRef<{ points: Pt[]; closed: boolean } | null>(null);
  const setTrace = (next: { points: Pt[]; closed: boolean } | null) => {
    traceRef.current = next;
    setTraceState(next);
  };
  const [cursor, setCursor] = useState<CursorKind>("pen");
  const magnetic = useRef<{ raw: Pt[]; fastened: number[]; lastClick: number } | null>(null);
  const edgesRef = useRef<{ map: EdgeMap; pxPerMm: number } | null>(null);
  const lastClick = useRef<{ at: number; key: string } | null>(null);
  const traceSeed = useRef<string>("");

  const mmPerPx = () => 1 / (PX_PER_MM * latest.current.scale);
  const tol = (px = HIT_PX) => px * mmPerPx();
  const api = () => latest.current.paths;
  const act = () => api()?.active ?? null;
  const pen = () => api()?.pen;
  const write = (target: PathTarget, path: VectorPath, key: string) => api()?.onWrite(target, path, key);
  const setAnchors = (keys: AnchorKey[]) => api()?.onAnchors(keys);

  /** The component the Pen is drawing, if it is still there and still open. */
  const drawing = (): Drawing | null => {
    const d = drawingRef.current;
    const a = act();
    if (!d || !a || !sameTarget(d.target, a.target)) return null;
    const sp = a.path.subpaths[d.sub];
    if (!sp || sp.closed) return null;
    return d;
  };

  const endDrawing = useCallback(() => {
    if (!drawingRef.current && !magnetic.current) return;
    drawingRef.current = null;
    magnetic.current = null;
    setLive(null);
    rerender();
  }, []);

  /** Follow a drag. `onMove` hears the pointer in mm once it has moved past the threshold. */
  const drag = (
    event: React.PointerEvent,
    onMove: (to: Pt, e: PointerEvent) => void,
    onEnd?: (moved: boolean, e: PointerEvent) => void
  ) => {
    const start = { x: event.clientX, y: event.clientY };
    let moved = false;
    track(
      (e) => {
        if (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < DRAG_PX) return;
        moved = true;
        onMove(pointToMm(e.clientX, e.clientY), e);
      },
      (e) => onEnd?.(moved, e)
    );
  };

  /** The path operation for a new component ("New Layer" components combine within their own layer). */
  const componentOp = (): PathOp => {
    const op = pen()?.op ?? "new";
    return op === "new" ? "combine" : op;
  };

  /**
   * What a new component goes into: the active path when the mode fits, else
   * nothing (create one). In Shape mode with New Layer, always a new layer.
   */
  const intoActive = (): ActivePath | null => {
    const a = act();
    const o = pen();
    const mode = o?.mode ?? "path";
    if (!a) return null;
    if (mode === "shape") return a.target.kind === "shape" && o?.op !== "new" ? a : null;
    // A type layer's path is one line: a new component starts a path of its own.
    return a.target.kind === "shape" || a.target.kind === "type" ? null : a;
  };

  /** Add a component (or start a new path with it). Returns where it went. */
  const addComponent = (sp: Subpath, key: string): { target: PathTarget; path: VectorPath; sub: number } | null => {
    const into = intoActive();
    if (into) {
      const path = { subpaths: [...into.path.subpaths, sp] };
      write(into.target, path, key);
      return { target: into.target, path, sub: path.subpaths.length - 1 };
    }
    const path = { subpaths: [sp] };
    const target = api()?.onCreate(path, key) ?? null;
    return target ? { target, path, sub: 0 } : null;
  };

  const beginComponent = (at: PathPoint, key: string) => {
    const op = componentOp();
    const into = intoActive();
    if (into) {
      const { path, sub } = startSubpath(into.path, at, op);
      write(into.target, path, key);
      return { target: into.target, path, sub };
    }
    const { path, sub } = startSubpath(EMPTY_PATH, at, op);
    const target = api()?.onCreate(path, key) ?? null;
    return target ? { target, path, sub } : null;
  };

  /** A click on another path (a shape layer's outline) makes it the active one. */
  const pickAt = (p: Pt): ActivePath | null => {
    const list = api()?.pickable() ?? [];
    for (const item of list) {
      const a = act();
      if (a && sameTarget(a.target, item.target)) continue;
      if (hitComponent(item.path, p, tol()) !== null) {
        api()?.onActivate(item.target);
        if (item.target.kind !== "design") api()?.onSelectLayer(item.target.id);
        return item;
      }
    }
    return null;
  };

  /* ---------------------------------------------------------------------
   * Direct Selection (also Ctrl with the Pen) and Convert Point
   * ------------------------------------------------------------------ */

  const handleAt = (a: ActivePath, p: Pt) => {
    const t = tol();
    for (const h of visibleHandles(a.path, api()?.anchors ?? [])) {
      const q = a.path.subpaths[h.sub].points[h.index][h.side];
      if (q && dist(q, p) <= t) return h;
    }
    return null;
  };

  const startHandleDrag = (event: React.PointerEvent, a: ActivePath, h: { sub: number; index: number; side: "in" | "out" }, independent: boolean) => {
    const key = `handle:${Date.now()}`;
    const base = a.path;
    drag(event, (to, e) =>
      write(a.target, updatePoint(base, h.sub, h.index, (p) => moveHandle(p, h.side, to, independent || e.altKey)), key)
    );
  };

  const startAnchorMove = (event: React.PointerEvent, a: ActivePath, keys: Set<AnchorKey>, start: Pt, onClick?: () => void) => {
    const key = `move:${Date.now()}`;
    const base = a.path;
    drag(
      event,
      (to, e) => {
        let dx = to.x - start.x;
        let dy = to.y - start.y;
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        write(a.target, moveAnchors(base, keys, dx, dy), key);
      },
      (moved) => !moved && onClick?.()
    );
  };

  const startMarquee = (event: React.PointerEvent, start: Pt, onEnd: (rect: Rect | null) => void) => {
    let rect: Rect | null = null;
    drag(
      event,
      (to) => {
        rect = rectOf(start, to);
        setMarquee(rect);
      },
      () => {
        setMarquee(null);
        onEnd(rect);
      }
    );
  };

  const directDown = (event: React.PointerEvent, p: Pt) => {
    let a = act();
    const selected = new Set(api()?.anchors ?? []);
    if (a) {
      const h = handleAt(a, p);
      if (h) return startHandleDrag(event, a, h, false);
    }
    const tryOn = (path: ActivePath): boolean => {
      const anchor = hitAnchor(path.path, p, tol());
      if (anchor) {
        const k = anchorKey(anchor.sub, anchor.index);
        let keys: Set<AnchorKey>;
        if (event.shiftKey) {
          keys = new Set(selected);
          if (!keys.has(k)) keys.add(k);
        } else keys = selected.has(k) ? selected : new Set([k]);
        setAnchors([...keys]);
        startAnchorMove(event, path, keys, p, () => {
          // Shift-click on a selected anchor takes it out again.
          if (event.shiftKey && selected.has(k)) setAnchors([...selected].filter((x) => x !== k));
          else if (!event.shiftKey) setAnchors([k]);
        });
        return true;
      }
      const seg = hitSegment(path.path, p, tol(5));
      if (seg) {
        const sp = path.path.subpaths[seg.sub];
        const ends = [anchorKey(seg.sub, seg.seg), anchorKey(seg.sub, (seg.seg + 1) % sp.points.length)];
        const keys = new Set(event.shiftKey ? [...selected, ...ends] : ends);
        setAnchors([...keys]);
        const c = segment(sp, seg.seg);
        if (isStraight(c)) {
          // A straight segment moves as a whole.
          startAnchorMove(event, path, keys, p);
        } else {
          const key = `bend:${Date.now()}`;
          const base = path.path;
          drag(event, (to) => write(path.target, bendSegment(base, seg.sub, seg.seg, seg.t, to), key));
        }
        return true;
      }
      return false;
    };
    if (a && tryOn(a)) return;
    const picked = pickAt(p);
    if (picked) {
      a = picked;
      if (tryOn(picked)) return;
      setAnchors([]);
      return;
    }
    startMarquee(event, p, (rect) => {
      const cur = act();
      if (!rect) {
        if (!event.shiftKey) setAnchors([]);
        return;
      }
      if (cur) {
        const keys = anchorsInRect(cur.path, rect);
        setAnchors(event.shiftKey ? [...new Set([...selected, ...keys])] : keys);
        return;
      }
      // Nothing active: the first pickable path with anchors in the box.
      for (const item of api()?.pickable() ?? []) {
        const keys = anchorsInRect(item.path, rect);
        if (keys.length) {
          api()?.onActivate(item.target);
          if (item.target.kind !== "design") api()?.onSelectLayer(item.target.id);
          // Activation clears the anchors; set them after it lands.
          window.setTimeout(() => setAnchors(keys), 0);
          return;
        }
      }
    });
  };

  const convertDown = (event: React.PointerEvent, p: Pt): boolean => {
    let a = act();
    if (a) {
      const h = handleAt(a, p);
      if (h) {
        startHandleDrag(event, a, h, true);
        return true;
      }
    }
    if (!a || !hitAnchor(a.path, p, tol())) a = pickAt(p) ?? a;
    if (!a) return false;
    const anchor = hitAnchor(a.path, p, tol());
    if (!anchor) return false;
    const target = a.target;
    const base = a.path;
    const key = `convert:${Date.now()}`;
    setAnchors([anchorKey(anchor.sub, anchor.index)]);
    drag(
      event,
      // Drag from an anchor: pull out smooth handles.
      (to) => write(target, updatePoint(base, anchor.sub, anchor.index, (q) => dragHandles({ x: q.x, y: q.y }, to)), key),
      (moved) => {
        // A click: smooth (or curved) becomes a corner with no handles.
        if (!moved) write(target, updatePoint(base, anchor.sub, anchor.index, toCorner), key);
      }
    );
    return true;
  };

  /* ---------------------------------------------------------------------
   * Pen
   * ------------------------------------------------------------------ */

  const penDown = (event: React.PointerEvent, p: Pt) => {
    if (event.ctrlKey || event.metaKey) return directDown(event, p);
    const a = act();
    if (event.altKey && a && convertDown(event, p)) return;
    const opts = pen();
    const key = `pen:${Date.now()}`;
    const d = drawing();
    if (d && a) {
      const sp = a.path.subpaths[d.sub];
      const first = sp.points[0];
      const lastIndex = sp.points.length - 1;
      const last = sp.points[lastIndex];
      if (sp.points.length >= 2 && dist(first, p) <= tol(CLOSE_PX)) {
        // Close on the first anchor; a drag shapes the closing curve.
        const closed = closeSubpath(a.path, d.sub);
        write(a.target, closed, key);
        drawingRef.current = null;
        rerender();
        drag(event, (to, e) =>
          write(a.target, updatePoint(closed, d.sub, 0, (q) => dragHandles(q, e.shiftKey ? constrain45(q, to) : to, { breakIn: e.altKey })), key)
        );
        return;
      }
      if (lastIndex > 0 && dist(last, p) <= tol()) {
        // On the last anchor: drag a new out handle (a cusp), or click to drop it.
        const base = a.path;
        drag(
          event,
          (to) => write(a.target, updatePoint(base, d.sub, lastIndex, (q) => dragHandles(q, to, { breakIn: true })), key),
          (moved) => !moved && write(a.target, updatePoint(base, d.sub, lastIndex, (q) => clean({ ...q, out: undefined, smooth: undefined })), key)
        );
        return;
      }
      const at = event.shiftKey ? constrain45(last, p) : p;
      const base = appendPoint(a.path, d.sub, { x: at.x, y: at.y });
      write(a.target, base, key);
      const index = sp.points.length;
      drag(event, (to, e) =>
        write(a.target, updatePoint(base, d.sub, index, () => dragHandles(at, e.shiftKey ? constrain45(at, to) : to, { breakIn: e.altKey })), key)
      );
      return;
    }
    if (a) {
      const anchor = hitAnchor(a.path, p, tol());
      if (anchor) {
        const sp = a.path.subpaths[anchor.sub];
        const isEnd = !sp.closed && (anchor.index === 0 || anchor.index === sp.points.length - 1);
        if (isEnd) {
          // Carry on from an open end, flipping the component if it is the start.
          if (anchor.index === 0 && sp.points.length > 1) write(a.target, reverseSubpath(a.path, anchor.sub), key);
          drawingRef.current = { target: a.target, sub: anchor.sub };
          rerender();
          return;
        }
        if (opts?.autoAddDelete) {
          write(a.target, deletePoint(a.path, anchor.sub, anchor.index), key);
          setAnchors([]);
          return;
        }
      }
      if (opts?.autoAddDelete) {
        const seg = hitSegment(a.path, p, tol(5));
        if (seg) {
          addAnchorAt(event, a, seg, key);
          return;
        }
      }
    }
    const started = beginComponent({ x: p.x, y: p.y }, key);
    if (!started) return;
    drawingRef.current = { target: started.target, sub: started.sub };
    setAnchors([]);
    rerender();
    drag(event, (to, e) =>
      write(
        started.target,
        updatePoint(started.path, started.sub, 0, () => dragHandles(p, e.shiftKey ? constrain45(p, to) : to, { breakIn: e.altKey })),
        key
      )
    );
  };

  const addAnchorAt = (event: React.PointerEvent, a: ActivePath, seg: { sub: number; seg: number; t: number }, key: string) => {
    const { path, index } = insertPoint(a.path, seg.sub, seg.seg, seg.t);
    write(a.target, path, key);
    const k = anchorKey(seg.sub, index);
    setAnchors([k]);
    const start = path.subpaths[seg.sub].points[index];
    drag(event, (to) => write(a.target, moveAnchors(path, new Set([k]), to.x - start.x, to.y - start.y), key));
  };

  /* ---------------------------------------------------------------------
   * Curvature Pen
   * ------------------------------------------------------------------ */

  const curvatureDown = (event: React.PointerEvent, p: Pt) => {
    const a = act();
    const d = drawing();
    const key = `curve:${Date.now()}`;
    const now = Date.now();
    if (a) {
      const anchor = hitAnchor(a.path, p, tol());
      if (anchor) {
        const k = anchorKey(anchor.sub, anchor.index);
        const prev = lastClick.current;
        lastClick.current = { at: now, key: k };
        if (prev && prev.key === k && now - prev.at < DOUBLE_CLICK_MS) {
          // Double-click: smooth ⇄ corner.
          write(a.target, toggleAutoCorner(a.path, anchor.sub, anchor.index), key);
          return;
        }
        const sp = a.path.subpaths[anchor.sub];
        if (d && d.sub === anchor.sub && anchor.index === 0 && sp.points.length >= 3) {
          write(a.target, closeSubpath(a.path, d.sub), key);
          drawingRef.current = null;
          rerender();
          return;
        }
        setAnchors([k]);
        startAnchorMove(event, a, new Set([k]), p);
        return;
      }
      const seg = hitSegment(a.path, p, tol(5));
      if (seg) {
        const { path, index } = insertPoint(a.path, seg.sub, seg.seg, seg.t);
        const auto = updatePoint(path, seg.sub, index, (q) => ({ x: q.x, y: q.y, auto: true, smooth: true }));
        write(a.target, auto, key);
        const k = anchorKey(seg.sub, index);
        setAnchors([k]);
        const start = auto.subpaths[seg.sub].points[index];
        drag(event, (to) => write(a.target, moveAnchors(auto, new Set([k]), to.x - start.x, to.y - start.y), key));
        return;
      }
    }
    lastClick.current = null;
    const point: PathPoint = { x: p.x, y: p.y, auto: true, smooth: true };
    if (d && a) {
      const base = appendPoint(a.path, d.sub, point);
      write(a.target, base, key);
      const k = anchorKey(d.sub, a.path.subpaths[d.sub].points.length);
      setAnchors([k]);
      drag(event, (to) => write(a.target, moveAnchors(base, new Set([k]), to.x - p.x, to.y - p.y), key));
      return;
    }
    const started = beginComponent(point, key);
    if (!started) return;
    drawingRef.current = { target: started.target, sub: started.sub };
    setAnchors([anchorKey(started.sub, 0)]);
    rerender();
  };

  /* ---------------------------------------------------------------------
   * Freeform Pen (and Magnetic)
   * ------------------------------------------------------------------ */

  /** An open end of a component in the active path under `p`. */
  const endAt = (p: Pt): { a: ActivePath; sub: number; atStart: boolean } | null => {
    const a = intoActive();
    if (!a) return null;
    const anchor = hitAnchor(a.path, p, tol(CLOSE_PX));
    if (!anchor) return null;
    const sp = a.path.subpaths[anchor.sub];
    if (sp.closed || (anchor.index !== 0 && anchor.index !== sp.points.length - 1)) return null;
    return { a, sub: anchor.sub, atStart: anchor.index === 0 && sp.points.length > 1 };
  };

  /** Fitted freehand points into the path: carrying on an open end, or as a new component. */
  const commitFreehand = (raw: Pt[], error: number, cont: ReturnType<typeof endAt>, key: string) => {
    if (raw.length < 2) return;
    const closed = raw.length > 4 && dist(raw[0], raw[raw.length - 1]) <= tol(CLOSE_PX) && !cont;
    const fitted = fitCurve(raw, Math.max(error, 1e-4), { closed });
    if (fitted.length < 2) return;
    if (cont) {
      let path = cont.a.path;
      if (cont.atStart) path = reverseSubpath(path, cont.sub);
      const sp = path.subpaths[cont.sub];
      const end = sp.points[sp.points.length - 1];
      // The end anchor takes the new curve's first handle; the rest follow it.
      const joined: PathPoint = { ...end, ...(fitted[0].out ? { out: fitted[0].out } : {}) };
      const next = {
        subpaths: path.subpaths.map((s, i) =>
          i === cont.sub ? { ...s, points: [...s.points.slice(0, -1), joined, ...fitted.slice(1)] } : s
        ),
      };
      write(cont.a.target, next, key);
      return;
    }
    addComponent({ points: fitted, closed, op: componentOp() }, key);
  };

  const freeformDown = (p: Pt) => {
    if (pen()?.magnetic) return magneticDown(p);
    const cont = endAt(p);
    const raw: Pt[] = [cont ? (() => {
      const sp = cont.a.path.subpaths[cont.sub];
      const q = cont.atStart ? sp.points[0] : sp.points[sp.points.length - 1];
      return pt(q.x, q.y);
    })() : p];
    setLive(raw.slice());
    const key = `freeform:${Date.now()}`;
    track(
      (e) => {
        const q = pointToMm(e.clientX, e.clientY);
        if (dist(q, raw[raw.length - 1]) < mmPerPx()) return;
        raw.push(q);
        setLive(raw.slice());
      },
      () => {
        setLive(null);
        commitFreehand(raw, (pen()?.curveFit ?? 2) * mmPerPx(), cont, key);
      }
    );
  };

  const snapMagnetic = (p: Pt): Pt => {
    const edges = edgesRef.current;
    const o = pen();
    if (!edges || !o) return p;
    const s = edges.pxPerMm;
    const radius = o.width * mmPerPx() * s;
    const hit = snapToEdge(edges.map, p.x * s, p.y * s, radius, o.contrast / 100);
    return hit ? pt((hit.x + 0.5) / s, (hit.y + 0.5) / s) : p;
  };

  const finishMagnetic = (closed: boolean) => {
    const m = magnetic.current;
    magnetic.current = null;
    setLive(null);
    if (!m || m.raw.length < 2) return;
    const raw = closed ? [...m.raw, m.raw[0]] : m.raw;
    // Frequency: more anchors (a tighter fit) as it rises.
    const o = pen();
    const error = (0.6 + (1 - (o?.frequency ?? 57) / 100) * 3) * mmPerPx();
    const simplified = simplifyPolyline(raw, error * 0.25);
    const fitted = fitCurve(simplified, error, { closed });
    if (fitted.length < 2) return;
    addComponent({ points: fitted, closed, op: componentOp() }, `magnetic:${Date.now()}`);
  };

  // The key handler outlives renders; it reaches the latest version through this.
  const finishMagneticRef = useRef(finishMagnetic);
  finishMagneticRef.current = finishMagnetic;

  const magneticMove = (p: Pt) => {
    const m = magnetic.current;
    if (!m) return;
    const q = snapMagnetic(p);
    if (dist(q, m.raw[m.raw.length - 1]) < 2 * mmPerPx()) return;
    m.raw.push(q);
    setLive(m.raw.slice());
  };

  const magneticDown = (p: Pt) => {
    const now = Date.now();
    const m = magnetic.current;
    if (!m) {
      void api()
        ?.edges()
        .then((e) => {
          edgesRef.current = e;
        });
      magnetic.current = { raw: [snapMagnetic(p)], fastened: [0], lastClick: now };
      setLive(magnetic.current.raw.slice());
    } else {
      if (m.raw.length > 3 && dist(p, m.raw[0]) <= tol(CLOSE_PX)) return finishMagnetic(true);
      if (now - m.lastClick < DOUBLE_CLICK_MS) return finishMagnetic(false);
      m.lastClick = now;
      m.raw.push(snapMagnetic(p));
      m.fastened.push(m.raw.length - 1);
      setLive(m.raw.slice());
    }
    // Dragging works too: the path follows while the button is held.
    track(
      (e) => magneticMove(pointToMm(e.clientX, e.clientY)),
      () => {}
    );
  };

  /* ---------------------------------------------------------------------
   * Content-Aware Tracing
   * ------------------------------------------------------------------ */

  const traceAt = (p: Pt) => {
    const edges = edgesRef.current;
    const o = pen();
    if (!edges || !o) return setTrace(null);
    const s = edges.pxPerMm;
    const threshold = detailThreshold(o.detail);
    const seed = nearestRidge(edges.map, p.x * s, p.y * s, CLOSE_PX * mmPerPx() * s, threshold);
    if (!seed) {
      traceSeed.current = "";
      return setTrace(null);
    }
    const k = `${seed.x},${seed.y},${threshold}`;
    if (k === traceSeed.current) return;
    traceSeed.current = k;
    const chain = traceEdge(edges.map, seed, threshold);
    if (chain.points.length < 4) return setTrace(null);
    setTrace({ points: chain.points.map((q) => pt((q.x + 0.5) / s, (q.y + 0.5) / s)), closed: chain.closed });
  };

  const traceDown = (event: React.PointerEvent, p: Pt) => {
    traceAt(p);
    const t = traceRef.current;
    if (!t) return;
    const o = pen();
    const s = edgesRef.current?.pxPerMm ?? 10;
    const fit = { detailed: 0.6, normal: 1.5, simplified: 3.5 }[o?.traceMode ?? "normal"] / s;
    const key = `trace:${Date.now()}`;
    const points = simplifyPolyline(t.points, fit * 0.3);
    const fitted = fitCurve(points, fit, { closed: t.closed, cornerAngle: 60 });
    if (fitted.length < 2) return;
    if (event.shiftKey && !t.closed) {
      // Shift-click: extend an open component that ends near this edge.
      const a = intoActive();
      if (a) {
        const ends = a.path.subpaths
          .map((sp, sub) => ({ sp, sub }))
          .filter(({ sp }) => !sp.closed && sp.points.length > 0);
        for (const { sp, sub } of ends) {
          const end = sp.points[sp.points.length - 1];
          const near = (q: PathPoint) => dist(q, end) <= tol(CLOSE_PX * 2);
          const pts = near(fitted[0]) ? fitted : near(fitted[fitted.length - 1]) ? reverseSubpath({ subpaths: [{ points: fitted, closed: false, op: "combine" }] }, 0).subpaths[0].points : null;
          if (pts) {
            write(a.target, { subpaths: a.path.subpaths.map((x, i) => (i === sub ? { ...x, points: [...x.points, ...pts.slice(1)] } : x)) }, key);
            return;
          }
        }
      }
    }
    addComponent({ points: fitted, closed: t.closed, op: componentOp() }, key);
  };

  /* ---------------------------------------------------------------------
   * Path Selection, Add / Delete Anchor
   * ------------------------------------------------------------------ */

  const pathSelectDown = (event: React.PointerEvent, p: Pt) => {
    let a = act();
    let sub = a ? hitComponent(a.path, p, tol()) : null;
    if (sub === null) {
      const picked = pickAt(p);
      if (picked) {
        a = picked;
        sub = hitComponent(picked.path, p, tol());
      }
    }
    const selected = new Set(api()?.anchors ?? []);
    if (a && sub !== null) {
      const target = a.target;
      const own = componentKeys(a.path, [sub]);
      const isSel = [...own].some((k) => selected.has(k));
      let keys: Set<AnchorKey>;
      if (event.shiftKey) keys = isSel ? new Set([...selected].filter((k) => !own.has(k))) : new Set([...selected, ...own]);
      else keys = isSel ? componentKeys(a.path, componentsOf(selected)) : own;
      // A freshly picked path has no stale selection to keep.
      if (a !== act()) keys = own;
      setAnchors([...keys]);
      if (event.shiftKey && isSel) return;
      let base = a.path;
      let moving = keys;
      const key = `components:${Date.now()}`;
      let copied = false;
      drag(event, (to, e) => {
        if (e.altKey && !copied) {
          // Alt-drag: move copies, leaving the originals.
          const { path, copies } = duplicateComponents(base, componentsOf(moving));
          base = path;
          moving = componentKeys(path, copies);
          copied = true;
          setAnchors([...moving]);
        }
        let dx = to.x - p.x;
        let dy = to.y - p.y;
        if (e.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        write(target, moveAnchors(base, moving, dx, dy), key);
      });
      return;
    }
    startMarquee(event, p, (rect) => {
      const cur = act();
      if (!rect) {
        if (!event.shiftKey) setAnchors([]);
        return;
      }
      if (!cur) return;
      const subs = new Set(componentsOf(anchorsInRect(cur.path, rect)));
      const keys = componentKeys(cur.path, subs);
      setAnchors(event.shiftKey ? [...new Set([...selected, ...keys])] : [...keys]);
    });
  };

  const addAnchorDown = (event: React.PointerEvent, p: Pt) => {
    const a = act();
    const seg = a ? hitSegment(a.path, p, tol(5)) : null;
    if (a && seg) return addAnchorAt(event, a, seg, `add:${Date.now()}`);
    pickAt(p);
  };

  const deleteAnchorDown = (p: Pt) => {
    const a = act();
    const anchor = a ? hitAnchor(a.path, p, tol()) : null;
    if (a && anchor) {
      write(a.target, deletePoint(a.path, anchor.sub, anchor.index), `delete:${Date.now()}`);
      setAnchors([]);
      return;
    }
    pickAt(p);
  };

  /* ---------------------------------------------------------------------
   * Events
   * ------------------------------------------------------------------ */

  const onPointerDown = (event: React.PointerEvent) => {
    if (event.button !== 0 || !api()) return;
    event.preventDefault();
    const p = pointToMm(event.clientX, event.clientY);
    switch (latest.current.tool) {
      case "pen":
        return penDown(event, p);
      case "freeform-pen":
        return freeformDown(p);
      case "content-aware-trace":
        return traceDown(event, p);
      case "curvature-pen":
        return curvatureDown(event, p);
      case "add-anchor":
        return addAnchorDown(event, p);
      case "delete-anchor":
        return deleteAnchorDown(p);
      case "convert-point":
        if (!convertDown(event, p)) setAnchors([]);
        return;
      case "path-select":
        return pathSelectDown(event, p);
      case "direct-select":
        return directDown(event, p);
    }
  };

  /** Hover: the rubber band, the cursor's hint, magnetic following, edge highlighting. */
  const onPointerMove = (event: React.PointerEvent) => {
    const t = latest.current.tool;
    if (!isPathTool(t)) return;
    const p = pointToMm(event.clientX, event.clientY);
    if (t === "freeform-pen" && magnetic.current && !event.buttons) magneticMove(p);
    if (event.buttons) return;
    if (t === "content-aware-trace") traceAt(p);
    const a = act();
    const d = drawing();
    if ((t === "pen" || t === "curvature-pen") && d) setHover(p);
    else if (hover) setHover(null);
    let next: CursorKind = "pen";
    if (t === "pen") {
      if (event.ctrlKey || event.metaKey) next = "direct";
      else if (event.altKey && a && (hitAnchor(a.path, p, tol()) || handleAt(a, p))) next = "convert";
      else if (d && a) {
        const sp = a.path.subpaths[d.sub];
        next = sp.points.length >= 2 && dist(sp.points[0], p) <= tol(CLOSE_PX) ? "penClose" : "pen";
      } else if (a) {
        const anchor = hitAnchor(a.path, p, tol());
        const sp = anchor ? a.path.subpaths[anchor.sub] : null;
        if (anchor && sp && !sp.closed && (anchor.index === 0 || anchor.index === sp.points.length - 1)) next = "penContinue";
        else if (anchor && pen()?.autoAddDelete) next = "penDelete";
        else if (pen()?.autoAddDelete && hitSegment(a.path, p, tol(5))) next = "penAdd";
        else next = "penNew";
      } else next = "penNew";
    } else if (t === "add-anchor") next = "penAdd";
    else if (t === "delete-anchor") next = "penDelete";
    else if (t === "convert-point") next = "convert";
    else if (t === "direct-select") next = "direct";
    else if (t === "path-select") next = "select";
    else if (t === "content-aware-trace") next = "crosshair";
    if (next !== cursor) setCursor(next);
  };

  const onPointerLeave = () => {
    setHover(null);
    if (latest.current.tool === "content-aware-trace") setTrace(null);
  };

  // Leaving the path tools ends whatever was being drawn.
  useEffect(() => {
    if (tool !== "pen" && tool !== "curvature-pen" && tool !== "freeform-pen") endDrawing();
    if (tool !== "content-aware-trace") {
      traceRef.current = null;
      setTraceState(null);
    }
    setHover(null);
  }, [tool, endDrawing]);

  // Magnetic and tracing read the label's edges; fetch them when needed.
  const needsEdges = tool === "content-aware-trace" || (tool === "freeform-pen" && !!paths?.pen.magnetic);
  const edgesKey = paths?.edgesKey;
  useEffect(() => {
    if (!needsEdges) return;
    let alive = true;
    void latest.current.paths?.edges().then((e) => {
      if (alive) {
        edgesRef.current = e;
        traceSeed.current = "";
      }
    });
    return () => {
      alive = false;
    };
  }, [needsEdges, edgesKey]);

  // Keys while a path tool is active. Capture phase, so they run before
  // the App's own shortcuts (Delete would otherwise delete layers).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { tool: t, paths: p } = latest.current;
      if (!p || !isPathTool(t)) return;
      const target = event.target as HTMLElement | null;
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return;
      const a = p.active;
      const handled = (() => {
        if (event.key === "Enter") {
          if (magnetic.current) return finishMagneticRef.current(false), true;
          if (drawingRef.current) return endDrawing(), true;
          return false;
        }
        if (event.key === "Escape") {
          if (magnetic.current) return (magnetic.current = null), setLive(null), true;
          if (drawingRef.current) return endDrawing(), true;
          if (p.anchors.length) return p.onAnchors([]), true;
          return false;
        }
        if (event.key === "Backspace" || event.key === "Delete") {
          const m = magnetic.current;
          if (m) {
            // Back to the previous fastening point.
            const keep = m.fastened.length > 1 ? m.fastened[m.fastened.length - 1] : 1;
            if (m.fastened.length > 1) m.fastened.pop();
            m.raw = m.raw.slice(0, Math.max(1, keep));
            setLive(m.raw.slice());
            return true;
          }
          const d = drawingRef.current;
          if (d && a && sameTarget(d.target, a.target) && a.path.subpaths[d.sub] && t === "pen") {
            const sp = a.path.subpaths[d.sub];
            p.onWrite(a.target, popPoint(a.path, d.sub), `pop:${Date.now()}`);
            if (sp.points.length <= 1) endDrawing();
            return true;
          }
          if (a && p.anchors.length) {
            const key = `delete-anchors:${Date.now()}`;
            if (t === "path-select") p.onWrite(a.target, deleteComponents(a.path, componentsOf(p.anchors)), key);
            else if (t === "curvature-pen" || t === "delete-anchor") {
              // Keep the curve flowing: remove points one by one, last first.
              const sorted = p.anchors.map(parseKey).sort((x, y) => y.sub - x.sub || y.index - x.index);
              let next = a.path;
              for (const { sub, index } of sorted) next = deletePoint(next, sub, index);
              p.onWrite(a.target, next, key);
            } else p.onWrite(a.target, deleteAnchors(a.path, p.anchors), key);
            p.onAnchors([]);
            return true;
          }
          return false;
        }
        const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
        const dir = arrows[event.key];
        if (dir && a && p.anchors.length && !event.ctrlKey && !event.metaKey && !event.altKey) {
          const step = event.shiftKey ? 1 : 0.1;
          const keys = t === "path-select" ? componentKeys(a.path, componentsOf(p.anchors)) : new Set(p.anchors);
          p.onWrite(a.target, moveAnchors(a.path, keys, dir[0] * step, dir[1] * step), "nudge");
          return true;
        }
        return false;
      })();
      if (handled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [endDrawing]);

  /* ---------------------------------------------------------------------
   * Overlay
   * ------------------------------------------------------------------ */

  const overlay = (px: (mm: number) => number) => {
    const a = paths?.active;
    const pathTool = isPathTool(tool);
    // Away from the path tools only a Paths panel path stays on show, as a thin outline.
    if (!a && !live && !trace && !marquee) return null;
    const toPx = (p: Pt) => pt(px(p.x), px(p.y));
    const keys = new Set(paths?.anchors ?? []);
    const d = drawingRef.current && a && sameTarget(drawingRef.current.target, a.target) ? drawingRef.current : null;
    const showAnchors = pathTool && a;
    const selSubs = new Set(componentsOf(keys));
    const circles = tool === "curvature-pen";
    const handles = a && pathTool && tool !== "path-select" && tool !== "curvature-pen" ? visibleHandles(a.path, d ? [...keys, anchorKey(d.sub, (a.path.subpaths[d.sub]?.points.length ?? 1) - 1)] : keys) : [];
    let rubber = "";
    if (a && d && hover && paths?.pen.rubberBand && tool === "pen") {
      const sp = a.path.subpaths[d.sub];
      const last = sp?.points[sp.points.length - 1];
      if (last) {
        const o = last.out ?? last;
        const c1 = toPx(o);
        const s = toPx(last);
        const e = toPx(hover);
        rubber = `M${s.x} ${s.y} C${c1.x} ${c1.y} ${e.x} ${e.y} ${e.x} ${e.y}`;
      }
    }
    if (a && d && hover && tool === "curvature-pen") {
      // Preview the curve through the next point.
      const sp = a.path.subpaths[d.sub];
      if (sp) {
        const preview = appendPoint({ subpaths: [sp] }, 0, { x: hover.x, y: hover.y, auto: true, smooth: true }).subpaths[0];
        rubber = subpathD(preview, toPx);
      }
    }
    // (A type layer's path shows too, so the line its type runs along can be seen.)
    if (!pathTool && a?.target.kind !== "design" && a?.target.kind !== "type") return null;
    return (
      <svg
        aria-hidden="true"
        data-path-overlay=""
        className="pointer-events-none absolute left-0 top-0 overflow-visible"
        width="1"
        height="1"
      >
        {a && (
          <>
            <path d={pathD(a.path, toPx)} fill="none" stroke="#fff" strokeOpacity={0.8} strokeWidth={pathTool ? 2.5 : 2} />
            <path d={pathD(a.path, toPx)} fill="none" style={{ stroke: "var(--accent)" }} strokeWidth={1} data-active-path="" />
          </>
        )}
        {rubber && <path d={rubber} fill="none" style={{ stroke: "var(--accent)" }} strokeWidth={1} strokeDasharray="4 3" />}
        {handles.map((h) => {
          const sp = a!.path.subpaths[h.sub];
          const anchor = sp.points[h.index];
          const q = anchor[h.side]!;
          const s = toPx(anchor);
          const e = toPx(q);
          return (
            <g key={`${h.sub}:${h.index}:${h.side}`} data-handle={`${h.sub}:${h.index}:${h.side}`}>
              <line x1={s.x} y1={s.y} x2={e.x} y2={e.y} style={{ stroke: "var(--accent)" }} strokeWidth={1} />
              <circle cx={e.x} cy={e.y} r={3} style={{ fill: "var(--accent)" }} stroke="#fff" strokeWidth={1} />
            </g>
          );
        })}
        {showAnchors &&
          a!.path.subpaths.map((sp, sub) =>
            sp.points.map((p, i) => {
              if (tool === "path-select" && !selSubs.has(sub)) return null;
              const k = anchorKey(sub, i);
              const filled = tool === "path-select" ? selSubs.has(sub) : keys.has(k);
              const c = toPx(p);
              return circles ? (
                <circle
                  key={k}
                  data-anchor={k}
                  cx={c.x}
                  cy={c.y}
                  r={3.5}
                  fill={filled ? "var(--accent)" : "#fff"}
                  style={{ stroke: "var(--accent)" }}
                  strokeWidth={1.2}
                />
              ) : (
                <rect
                  key={k}
                  data-anchor={k}
                  x={c.x - 3}
                  y={c.y - 3}
                  width={6}
                  height={6}
                  fill={filled ? "var(--accent)" : "#fff"}
                  style={{ stroke: "var(--accent)" }}
                  strokeWidth={1.2}
                />
              );
            })
          )}
        {live && live.length > 1 && (
          <polyline
            points={live.map((p) => `${px(p.x)},${px(p.y)}`).join(" ")}
            fill="none"
            style={{ stroke: "var(--accent)" }}
            strokeWidth={1.5}
          />
        )}
        {trace && (
          <polyline
            data-trace-preview=""
            points={trace.points.map((p) => `${px(p.x)},${px(p.y)}`).join(" ")}
            fill="none"
            stroke="#00b7ff"
            strokeWidth={2.5}
            strokeOpacity={0.9}
          />
        )}
        {marquee && (
          <rect
            x={px(marquee.x)}
            y={px(marquee.y)}
            width={px(marquee.width)}
            height={px(marquee.height)}
            fill="var(--accent-soft)"
            style={{ stroke: "var(--accent)" }}
            strokeWidth={1}
          />
        )}
      </svg>
    );
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerLeave,
    overlay,
    cursor: CURSORS[cursor],
    /** Whether a component is being drawn (for the status bar, say). */
    isDrawing: !!drawingRef.current,
  };
};
