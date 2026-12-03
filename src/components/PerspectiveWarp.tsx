/**
 * Edit ▸ Perspective Warp: the workspace, in Photoshop's two steps.
 *
 *  - Layout: drag on the picture to draw a plane, then drag its corners onto
 *    the corners of a face of the building (or box, or road). Draw more
 *    planes for the other faces: bring an edge near another plane's edge and
 *    both light up — let go and they join. Drag inside a plane to move it;
 *    Delete removes it.
 *  - Warp: drag the corners, and each face follows in its own perspective.
 *    Shift-click an edge to stand it upright or lay it level (it turns
 *    yellow and stays straight; Shift-click again to free it). The three
 *    buttons straighten every near-upright edge, every near-level edge, or
 *    both at once.
 *  - Keys: L Layout, W Warp, H shows or hides the grid, arrows nudge the
 *    selected corner (Shift: ten times as far), Space is the hand, Ctrl+Z /
 *    Ctrl+Shift+Z undo and redo, Ctrl+0 fits, Ctrl + / − zoom, Enter
 *    commits, Esc cancels.
 *
 * The preview is drawn right here with the code the filter worker runs.
 */
import { useEffect, useRef, useState } from "react";
import type { PerspectiveWarpSettings } from "../types";
import type { PlaneJoin } from "../lib/filters/perspectiveWarp";
import {
  PERSPECTIVE_LIMITS,
  addPlane,
  applyLocks,
  edgeAxis,
  findJoin,
  joinPlanes,
  joinedPlanes,
  perspectiveActive,
  planeEdges,
  planesUsable,
  quadCorners,
  removePlane,
  straighten,
} from "../lib/filters/perspectiveWarp";
import { perspectiveGrid } from "../lib/filters/perspectiveWarpRender";
import { drawMesh } from "../lib/filters/meshWarp";
import { apply, pointInPolygon, squareToQuad } from "../lib/transform";
import { BarDivider, Button } from "./controls";
import { BarCheck, WarpStageView, ZoomSelect } from "./warp/stage";
import type { WarpWorkspaceProps } from "./warp/useWarpStage";
import { cancelFrame, isTyping, nextFrame, useWarpStage, warpView } from "./warp/useWarpStage";

export type PerspectiveWarpProps = WarpWorkspaceProps<PerspectiveWarpSettings>;

type Phase = "layout" | "warp";

const UNDO_MAX = 60;
/** Lines across a plane's grid. */
const GRID = 6;
/** Screen px within which two edges join. */
const JOIN_PX = 16;
/** The smallest plane that can be drawn, in screen px a side. */
const MIN_PX = 12;

interface Snapshot {
  s: PerspectiveWarpSettings;
  phase: Phase;
  plane: number | null;
  corner: number | null;
}

/** The straighten buttons' pictures: a leaning line stood upright, laid level, or both. */
const StraightenIcon = ({ kind }: { kind: "v" | "h" | "both" }) => (
  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round">
    {kind !== "h" && <path d="M4.5 2v10M9.5 2v10" />}
    {kind !== "v" && <path d="M2 4.5h10M2 9.5h10" />}
  </svg>
);

export const PerspectiveWarp = ({ settings: initial, target, sample, sampleScale = 1, below, backdrop, onChange, onOk, onCancel }: PerspectiveWarpProps) => {
  const [s, setState] = useState<PerspectiveWarpSettings>(initial);
  const sRef = useRef(s);
  const set = (next: PerspectiveWarpSettings) => {
    sRef.current = next;
    setState(next);
  };
  // As in Photoshop: a warp opens where it was left, a new one starts with the layout.
  const [phase, setPhaseState] = useState<Phase>(perspectiveActive(initial) ? "warp" : "layout");
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const [plane, setPlane] = useState<number | null>(null);
  const planeRef = useRef(plane);
  planeRef.current = plane;
  const [corner, setCorner] = useState<number | null>(null);
  const cornerRef = useRef(corner);
  cornerRef.current = corner;
  const [join, setJoin] = useState<PlaneJoin | null>(null);
  const joinRef = useRef(join);
  joinRef.current = join;
  const [showBackdrop, setShowBackdropState] = useState(warpView.showBackdrop);
  const [status, setStatus] = useState("");
  const [dragging, setDragging] = useState(false);

  const stage = useWarpStage({ sample, sampleScale, below, backdrop, showBackdrop });
  const { base, layout } = stage;
  const stageRef = useRef(stage);
  stageRef.current = stage;
  const aspect = sample ? sample.width / Math.max(1, sample.height) : 1;

  /* ---------- drawing ---------- */

  const quick = useRef(false);
  const draw = () => {
    const st = stageRef.current;
    const b = st.base;
    if (!b) return;
    const cur = sRef.current;
    st.paint((out, margin) => {
      if (phaseRef.current !== "warp" || !perspectiveActive(cur)) {
        // Layout shows the picture as it is.
        out.data.fill(0);
        for (let y = 0; y < b.height; y += 1) out.data.set(b.data.subarray(y * b.width * 4, (y + 1) * b.width * 4), ((y + margin) * out.width + margin) * 4);
        return;
      }
      // A coarser grid while a corner is dragged; the full one once it is let go.
      const g = perspectiveGrid(cur, b.width / b.height, quick.current ? 56 : 112);
      const rest = new Float32Array(g.rest.length);
      const pos = new Float32Array(g.pos.length);
      for (let i = 0; i < rest.length; i += 2) {
        rest[i] = g.rest[i] * b.width;
        rest[i + 1] = g.rest[i + 1] * b.height;
        pos[i] = g.pos[i] * b.width + margin;
        pos[i + 1] = g.pos[i + 1] * b.height + margin;
      }
      drawMesh(b, { rest, pos, tris: g.tris }, out);
    });
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const frame = useRef<number | null>(null);
  const redraw = () => {
    if (frame.current !== null) return;
    frame.current = nextFrame(() => {
      frame.current = null;
      drawRef.current();
    });
  };
  useEffect(
    () => () => {
      if (frame.current !== null) cancelFrame(frame.current);
    },
    []
  );
  useEffect(() => {
    drawRef.current();
  }, [base, s, phase, layout?.frameWidth, layout?.frameHeight]);

  /* ---------- undo ---------- */

  const history = useRef<{ undo: Snapshot[]; redo: Snapshot[] }>({ undo: [], redo: [] });
  const snapshot = (): Snapshot => ({ s: sRef.current, phase: phaseRef.current, plane: planeRef.current, corner: cornerRef.current });
  const checkpoint = () => {
    history.current.undo.push(snapshot());
    if (history.current.undo.length > UNDO_MAX) history.current.undo.shift();
    history.current.redo = [];
  };
  const commit = () => onChange(sRef.current);
  const step = (from: "undo" | "redo") => {
    const h = history.current;
    const snap = h[from].pop();
    if (!snap) return;
    h[from === "undo" ? "redo" : "undo"].push(snapshot());
    set(snap.s);
    setPhaseState(snap.phase);
    setPlane(snap.plane !== null && snap.plane < snap.s.quads.length ? snap.plane : null);
    setCorner(snap.corner !== null && snap.corner < snap.s.points.length ? snap.corner : null);
    setJoin(null);
    commit();
  };

  /* ---------- the two steps ---------- */

  const setPhase = (next: Phase) => {
    if (next === phaseRef.current) return;
    if (next === "warp" && !sRef.current.quads.length) {
      setStatus("Draw a plane over a face of the picture first: drag on it.");
      return;
    }
    setPhaseState(next);
    setJoin(null);
    setStatus("");
  };

  const change = (next: PerspectiveWarpSettings) => {
    checkpoint();
    set(next);
    commit();
  };

  const autoStraighten = (which: "v" | "h" | "both") => {
    const points = straighten(sRef.current, which, aspect);
    if (!points) {
      setStatus("That would fold a plane over: straighten its edges one at a time instead.");
      return;
    }
    setStatus("");
    change({ ...sRef.current, points });
  };

  const removeWarp = () => change({ ...sRef.current, points: sRef.current.points.map((p) => ({ ...p, wx: p.x, wy: p.y })), locks: [] });

  const deletePlane = () => {
    const q = planeRef.current;
    if (q === null || q >= sRef.current.quads.length) return;
    change(removePlane(sRef.current, q));
    setPlane(null);
    setCorner(null);
  };

  const toggleLock = (a: number, b: number) => {
    const cur = sRef.current;
    const has = cur.locks.some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a));
    if (has) {
      change({ ...cur, locks: cur.locks.filter((l) => !((l.a === a && l.b === b) || (l.a === b && l.b === a))) });
      setStatus("");
      return;
    }
    const locks = [...cur.locks, { a, b, axis: edgeAxis(cur.points, a, b, aspect) }];
    const points = applyLocks(cur.points, locks);
    if (!planesUsable({ points, quads: cur.quads }, true, aspect)) {
      setStatus("Straightening that edge would fold a plane over.");
      return;
    }
    setStatus("");
    change({ ...cur, points, locks });
  };

  const nudge = (dx: number, dy: number) => {
    const i = cornerRef.current;
    const lay = stageRef.current.layout;
    const cur = sRef.current;
    if (i === null || !lay || !cur.points[i]) return;
    const fx = dx / lay.width;
    const fy = dy / lay.height;
    const moved = cur.points.map((p, k) => (k !== i ? p : phaseRef.current === "warp" ? { ...p, wx: p.wx + fx, wy: p.wy + fy } : { x: p.x + fx, y: p.y + fy, wx: p.wx + fx, wy: p.wy + fy }));
    const points = phaseRef.current === "warp" ? applyLocks(moved, cur.locks, i) : moved;
    if (!planesUsable({ points, quads: cur.quads }, true, aspect)) return;
    change({ ...cur, points });
  };

  /* ---------- the pointer ---------- */

  type Drag =
    | { kind: "corner"; index: number; from: PerspectiveWarpSettings; start: { x: number; y: number }; saved: boolean }
    | { kind: "plane"; planes: number[]; from: PerspectiveWarpSettings; start: { x: number; y: number }; saved: boolean }
    | { kind: "draw"; from: PerspectiveWarpSettings; start: { x: number; y: number }; saved: boolean };
  const drag = useRef<Drag | null>(null);
  const clamp = (v: number) => Math.min(PERSPECTIVE_LIMITS.reach.max, Math.max(PERSPECTIVE_LIMITS.reach.min, v));
  const tolerance = () => JOIN_PX / Math.max(1, stageRef.current.layout?.height ?? 1);
  const begin = (e: React.PointerEvent, d: Drag) => {
    drag.current = d;
    setDragging(true);
    stage.frameRef.current?.setPointerCapture?.(e.pointerId);
  };

  const onCornerDown = (e: React.PointerEvent, index: number) => {
    e.stopPropagation();
    if (stage.panStart(e)) return;
    if (e.button !== 0) return;
    setCorner(index);
    if (phaseRef.current === "layout") setPlane(sRef.current.quads.findIndex((q) => q.includes(index)));
    begin(e, { kind: "corner", index, from: sRef.current, start: stage.toPoint(e.clientX, e.clientY), saved: false });
  };

  const onEdgeDown = (e: React.PointerEvent, a: number, b: number) => {
    if (phaseRef.current !== "warp" || e.button !== 0 || stage.spaceDown) return;
    e.stopPropagation();
    if (e.shiftKey) toggleLock(a, b);
    else setStatus("Shift-click an edge to stand it upright or lay it level.");
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stage.panStart(e)) return;
    if (e.button !== 0 || !layout) return;
    const p = stage.toPoint(e.clientX, e.clientY);
    const cur = sRef.current;
    if (phaseRef.current === "warp") {
      setCorner(null);
      return;
    }
    setCorner(null);
    // The topmost plane under the pointer moves (with the planes joined to it); elsewhere a new one is drawn.
    let hit = -1;
    for (let q = cur.quads.length - 1; q >= 0 && hit < 0; q -= 1) if (pointInPolygon(p, quadCorners(cur.points, cur.quads[q], false))) hit = q;
    if (hit >= 0) {
      setPlane(hit);
      begin(e, { kind: "plane", planes: joinedPlanes(cur.quads, hit), from: cur, start: p, saved: false });
      return;
    }
    if (cur.quads.length >= PERSPECTIVE_LIMITS.quads) {
      setStatus(`A layout holds ${PERSPECTIVE_LIMITS.quads} planes at most.`);
      return;
    }
    setPlane(null);
    begin(e, { kind: "draw", from: cur, start: p, saved: false });
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stage.panMove(e)) return;
    const d = drag.current;
    if (!d || !layout) return;
    const p = stage.toPoint(e.clientX, e.clientY);
    const dx = p.x - d.start.x;
    const dy = p.y - d.start.y;
    if (!d.saved && Math.hypot(dx * layout.width, dy * layout.height) < 2) return;
    const save = () => {
      if (d.saved) return;
      checkpoint();
      d.saved = true;
    };
    const from = d.from;
    if (d.kind === "draw") {
      if (Math.abs(dx) * layout.width < MIN_PX || Math.abs(dy) * layout.height < MIN_PX) return;
      save();
      const next = addPlane(from, d.start, { x: clamp(p.x), y: clamp(p.y) });
      set(next);
      setPlane(next.quads.length - 1);
      setJoin(findJoin(next, [next.quads.length - 1], tolerance(), aspect));
      return;
    }
    if (d.kind === "plane") {
      const moving = new Set(d.planes.flatMap((q) => from.quads[q]));
      const next = { ...from, points: from.points.map((pt, i) => (moving.has(i) ? { x: clamp(pt.x + dx), y: clamp(pt.y + dy), wx: clamp(pt.wx + dx), wy: clamp(pt.wy + dy) } : pt)) };
      save();
      set(next);
      setJoin(findJoin(next, d.planes, tolerance(), aspect));
      return;
    }
    const was = from.points[d.index];
    if (phaseRef.current === "warp") {
      quick.current = true;
      const moved = from.points.map((pt, i) => (i === d.index ? { ...pt, wx: clamp(was.wx + dx), wy: clamp(was.wy + dy) } : pt));
      const points = applyLocks(moved, from.locks, d.index);
      // A plane can't be turned inside out: the corner stops where it would.
      if (!planesUsable({ points, quads: from.quads }, true, aspect)) return;
      save();
      set({ ...from, points });
      redraw();
      return;
    }
    const points = from.points.map((pt, i) => (i === d.index ? { x: clamp(was.x + dx), y: clamp(was.y + dy), wx: clamp(was.wx + dx), wy: clamp(was.wy + dy) } : pt));
    if (!planesUsable({ points, quads: from.quads }, true, aspect)) return;
    save();
    const next = { ...from, points };
    set(next);
    setJoin(findJoin(next, from.quads.map((q, i) => (q.includes(d.index) ? i : -1)).filter((i) => i >= 0), tolerance(), aspect));
  };

  const onPointerUp = () => {
    if (stage.panEnd()) return;
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    if (quick.current) {
      quick.current = false;
      redraw();
    }
    if (!d.saved) {
      // A click on empty ground: a plane of a handy size there, ready to be fitted.
      if (d.kind === "draw") {
        const w = aspect >= 1 ? 0.3 / aspect : 0.3;
        const h = aspect >= 1 ? 0.3 : 0.3 * aspect;
        const next = addPlane(sRef.current, { x: d.start.x - w / 2, y: d.start.y - h / 2 }, { x: d.start.x + w / 2, y: d.start.y + h / 2 });
        checkpoint();
        set(next);
        setPlane(next.quads.length - 1);
        setStatus("");
        commit();
      }
      return;
    }
    const hint = joinRef.current;
    setJoin(null);
    if (hint && phaseRef.current === "layout") {
      const joined = joinPlanes(sRef.current, hint, aspect);
      if (joined) {
        // The planes' numbers may have changed with their corners: keep the one that was dragged selected.
        set(joined);
        setCorner(null);
      } else setStatus("Those edges can't be joined without folding a plane over.");
    }
    commit();
  };

  /* ---------- keys ---------- */

  const finish = () => onOk(sRef.current);
  const toggleGrid = () => {
    set({ ...sRef.current, showGrid: !sRef.current.showGrid });
    commit();
  };
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const tag = e.target instanceof Element ? e.target.tagName : "";
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === "Enter" && tag !== "BUTTON" && tag !== "TEXTAREA") {
      e.preventDefault();
      finish();
      return;
    }
    if (isTyping(e)) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (!["z", "y", "0", "1", "=", "+", "-"].includes(k)) return;
      e.preventDefault();
      e.stopPropagation();
      if (k === "z" || k === "y") step(k === "y" || e.shiftKey ? "redo" : "undo");
      else if (k === "0") stage.setZoom("fit");
      else if (k === "1") stage.setZoom(1);
      else if (k === "=" || k === "+") stage.zoomBy(1);
      else stage.zoomBy(-1);
      return;
    }
    if (e.altKey) return;
    if (e.key === " ") {
      e.preventDefault();
      stage.setSpaceDown(true);
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      if (phaseRef.current === "layout") deletePlane();
      return;
    }
    if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      const by = e.shiftKey ? 10 : 1;
      nudge(e.key === "ArrowLeft" ? -by : e.key === "ArrowRight" ? by : 0, e.key === "ArrowUp" ? -by : e.key === "ArrowDown" ? by : 0);
      return;
    }
    if (k === "l") setPhase("layout");
    else if (k === "w") setPhase("warp");
    else if (k === "h") toggleGrid();
  };
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    const onUp = (e: KeyboardEvent) => e.key === " " && stageRef.current.setSpaceDown(false);
    const onBlur = () => stageRef.current.setSpaceDown(false);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", onBlur);
      previous?.focus?.();
    };
  }, []);

  const setShowBackdrop = (on: boolean) => {
    warpView.showBackdrop = on;
    setShowBackdropState(on);
  };

  /* ---------- layout ---------- */

  const mod = typeof navigator !== "undefined" && navigator.platform?.includes("Mac") ? "⌘" : "Ctrl+";
  const warping = phase === "warp";
  const warped = perspectiveActive(s);
  const at = (i: number) => (warping ? stage.toScreen(s.points[i].wx, s.points[i].wy) : stage.toScreen(s.points[i].x, s.points[i].y));
  const edges = planeEdges(s.quads);
  const locked = (a: number, b: number) => s.locks.some((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a));
  const joining = (a: number, b: number) => {
    if (!join) return false;
    const pair = (x: [number, number]) => (x[0] === a && x[1] === b) || (x[0] === b && x[1] === a);
    return pair(join.from) || pair(join.to);
  };
  const hint = !s.quads.length
    ? "Layout: drag on the picture to draw a plane, then drag its corners onto the corners of a face — a wall, a side of a box."
    : !warping
      ? "Layout: drag the corners onto a face's corners · draw another plane and bring its edge to this one's to join them · W: warp"
      : "Warp: drag the corners to change the perspective · Shift-click an edge to straighten it · Enter commits · Esc cancels";
  const step2 = (active: boolean) =>
    `rounded-[var(--radius)] border px-2.5 py-1 text-[11px] font-medium ${active ? "border-transparent bg-[var(--accent)] text-[var(--accent-text)]" : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] hover:bg-[var(--surface-3)]"}`;

  return (
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label="Perspective Warp" tabIndex={-1} className="fixed inset-0 z-[70] flex flex-col bg-[var(--bg)] text-[var(--text)] outline-none">
      <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
        <h2 className="text-[13px] font-semibold">Perspective Warp</h2>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-faint)]">{target}</span>
        <Button variant="ghost" onClick={() => step("undo")} disabled={!history.current.undo.length} title={`Undo (${mod}Z)`}>
          Undo
        </Button>
        <Button variant="ghost" onClick={() => step("redo")} disabled={!history.current.redo.length} title={`Redo (${mod}Shift+Z)`}>
          Redo
        </Button>
        {backdrop && <BarCheck label="Show Backdrop" checked={showBackdrop} onChange={setShowBackdrop} title="Show the design's other layers behind this one" />}
        <ZoomSelect stage={stage} />
        <Button onClick={onCancel} title="Cancel Perspective Warp (Esc)">
          Cancel
        </Button>
        <Button variant="primary" onClick={finish} title="Commit Perspective Warp (Enter)">
          OK
        </Button>
      </header>
      <div role="toolbar" aria-label="Perspective Warp options" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-1.5">
        <span role="group" aria-label="Step" className="flex items-center gap-1">
          <button type="button" aria-pressed={!warping} className={step2(!warping)} onClick={() => setPhase("layout")} title="Layout (L): draw the planes of the picture">
            Layout
          </button>
          <button type="button" aria-pressed={warping} className={step2(warping)} onClick={() => setPhase("warp")} title="Warp (W): drag the planes' corners to change the perspective">
            Warp
          </button>
        </span>
        <BarDivider />
        <span role="group" aria-label="Straighten" className="flex items-center gap-1">
          <Button variant="ghost" disabled={!warping} onClick={() => autoStraighten("v")} title="Automatically straighten near vertical lines">
            <StraightenIcon kind="v" /> Vertical
          </Button>
          <Button variant="ghost" disabled={!warping} onClick={() => autoStraighten("h")} title="Automatically level near horizontal lines">
            <StraightenIcon kind="h" /> Horizontal
          </Button>
          <Button variant="ghost" disabled={!warping} onClick={() => autoStraighten("both")} title="Auto warp to horizontal and vertical">
            <StraightenIcon kind="both" /> Both
          </Button>
        </span>
        <BarDivider />
        <BarCheck label="Show Grid" checked={s.showGrid} onChange={toggleGrid} title="Show the planes' grids (H)" />
        <span className="flex-1" />
        {warping ? (
          <Button variant="ghost" disabled={!warped && !s.locks.length} onClick={removeWarp} title="Remove Warp: every corner back where the layout put it">
            Remove Warp
          </Button>
        ) : (
          <Button variant="ghost" disabled={plane === null} onClick={deletePlane} title="Delete the selected plane (Delete)">
            Delete Plane
          </Button>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        <WarpStageView
          stage={stage}
          label="Perspective Warp preview"
          cursor={warping ? "default" : "crosshair"}
          status={status || hint}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          {layout && (
            <svg width={layout.frameWidth} height={layout.frameHeight} className="absolute inset-0" style={{ pointerEvents: "none", overflow: "visible" }}>
              {s.quads.map((q, qi) => {
                const c = q.map(at);
                const m = squareToQuad([c[0], c[1], c[2], c[3]]);
                const lines: string[] = [];
                if (s.showGrid) {
                  for (let k = 1; k < GRID; k += 1) {
                    const a = apply(m, { x: k / GRID, y: 0 });
                    const b = apply(m, { x: k / GRID, y: 1 });
                    const e = apply(m, { x: 0, y: k / GRID });
                    const f = apply(m, { x: 1, y: k / GRID });
                    lines.push(`M${a.x},${a.y}L${b.x},${b.y}`, `M${e.x},${e.y}L${f.x},${f.y}`);
                  }
                }
                const chosen = !warping && plane === qi;
                return (
                  <g key={qi} data-plane={qi}>
                    <polygon points={c.map((p) => `${p.x},${p.y}`).join(" ")} fill={chosen ? "rgba(79,142,247,0.10)" : "rgba(255,255,255,0.04)"} stroke="none" />
                    {lines.length > 0 && (
                      <>
                        <path d={lines.join("")} fill="none" stroke="rgba(0,0,0,0.45)" strokeWidth={2} />
                        <path d={lines.join("")} fill="none" stroke="rgba(255,255,255,0.8)" strokeWidth={0.8} />
                      </>
                    )}
                  </g>
                );
              })}
              {edges.map(([a, b], i) => {
                const p = at(a);
                const q = at(b);
                const color = joining(a, b) ? "#3b9dff" : warping && locked(a, b) ? "#ffd60a" : "#ffffff";
                const wide = joining(a, b) || (warping && locked(a, b));
                return (
                  <g key={`${a}:${b}`}>
                    <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="rgba(0,0,0,0.6)" strokeWidth={wide ? 5 : 3.5} strokeLinecap="round" />
                    <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={color} strokeWidth={wide ? 3 : 1.6} strokeLinecap="round" />
                    <line
                      role="button"
                      aria-label={`Edge ${i + 1}`}
                      aria-pressed={warping ? locked(a, b) : undefined}
                      x1={p.x}
                      y1={p.y}
                      x2={q.x}
                      y2={q.y}
                      stroke="transparent"
                      strokeWidth={14}
                      style={{ pointerEvents: warping && !dragging ? "stroke" : "none", cursor: "pointer" }}
                      onPointerDown={(e) => onEdgeDown(e, a, b)}
                    >
                      <title>{locked(a, b) ? "Shift-click to free this edge" : "Shift-click to straighten this edge"}</title>
                    </line>
                  </g>
                );
              })}
            </svg>
          )}
          {s.points.map((_, i) => {
            const p = at(i);
            const on = corner === i;
            return (
              <div
                key={i}
                role="button"
                aria-label={`Corner ${i + 1}`}
                aria-pressed={on}
                onPointerDown={(e) => onCornerDown(e, i)}
                className="absolute rounded-full"
                style={{
                  left: p.x - 7,
                  top: p.y - 7,
                  width: 14,
                  height: 14,
                  cursor: "move",
                  background: on ? "var(--accent)" : "#fff",
                  boxShadow: on ? "0 0 0 1.5px #fff, 0 0 0 3px rgba(0,0,0,.7)" : "0 0 0 1.5px rgba(0,0,0,.8)",
                }}
              />
            );
          })}
        </WarpStageView>
      </div>
    </div>
  );
};

export default PerspectiveWarp;
