/**
 * Edit ▸ Puppet Warp: the workspace, working as in Photoshop — a mesh over
 * the layer, pins dropped on it, and the options bar across the top (Mode,
 * Density, Expansion, Show Mesh, Pin Depth, Rotate, Remove All Pins).
 *
 *  - Click the picture to drop a pin; drag a pin and the picture bends
 *    between it and the others, which hold their parts still. Shift-click
 *    selects several pins, which then move together.
 *  - Alt-click a pin deletes it. Hold Alt near a selected pin for its ring:
 *    drag the ring to turn the mesh about the pin (Rotate becomes Fixed).
 *  - Keys: Delete removes the selected pins, arrows nudge them (Shift: ten
 *    times as far), Ctrl+A selects all, Ctrl+D none, Ctrl+H shows or hides
 *    the mesh, H hides the pins while held, Space is the hand, Ctrl+Z /
 *    Ctrl+Shift+Z undo and redo, Ctrl+0 fits, Ctrl + / − zoom, Enter
 *    commits, Esc cancels.
 *
 * The preview is drawn right here with the code the filter worker runs, and
 * the mesh as it stands is what is saved: the result is what you see.
 */
import { useEffect, useRef, useState } from "react";
import type { PuppetDensity, PuppetMode, PuppetPin, PuppetWarpSettings } from "../types";
import type { Pixels } from "../lib/filters";
import { drawMesh } from "../lib/filters/meshWarp";
import { PUPPET_DENSITIES, PUPPET_LIMITS, PUPPET_MODES, packPuppetMesh, puppetId, puppetSteps, unpackPuppetMesh } from "../lib/filters/puppetWarp";
import type { MeshPoint } from "../lib/filters/puppetWarpEngine";
import { PuppetSolver, buildPuppetMesh, meshPointAt, meshPointPosition, orderByDepth, transferWarp } from "../lib/filters/puppetWarpEngine";
import { context2d } from "../lib/selection/pixels";
import { BarDivider, Button, InlineNumber, InlineSelect } from "./controls";
import { BarCheck, WarpStageView, ZoomSelect } from "./warp/stage";
import type { WarpWorkspaceProps } from "./warp/useWarpStage";
import { cancelFrame, isTyping, nextFrame, useWarpStage, warpView } from "./warp/useWarpStage";

export type PuppetWarpProps = WarpWorkspaceProps<PuppetWarpSettings>;

const UNDO_MAX = 60;
const RAD = Math.PI / 180;

/** The mesh being bent, in the picture's pixels. */
interface Geo {
  W: number;
  H: number;
  /** Fractions of the layer, as saved. */
  rest: Float32Array;
  restPx: Float64Array;
  /** The triangles as built, and in drawing order for the pins' depths. */
  baseTris: Uint16Array;
  tris: Uint16Array;
  orderKey: string;
  /** Every edge once, for drawing the mesh. */
  edges: Uint32Array;
  solver: PuppetSolver;
  /** Where each pin sits on the mesh. */
  points: Map<string, MeshPoint>;
}

interface Snapshot {
  pins: PuppetPin[];
  mode: PuppetMode;
  density: PuppetDensity;
  expansion: number;
  selected: string[];
  geo: Geo | null;
  pos: Float64Array | null;
}

const edgesOf = (tris: Uint16Array): Uint32Array => {
  const seen = new Set<number>();
  const out: number[] = [];
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e += 1) {
      const a = tris[t + e];
      const b = tris[t + ((e + 1) % 3)];
      const key = a < b ? a * 65536 + b : b * 65536 + a;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(a, b);
    }
  }
  return Uint32Array.from(out);
};

const makeGeo = (px: Pixels, rest: Float32Array, tris: Uint16Array, pos?: ArrayLike<number>): Geo => {
  const W = px.width;
  const H = px.height;
  const restPx = Float64Array.from(rest, (v, i) => v * (i % 2 ? H : W));
  return { W, H, rest, restPx, baseTris: tris, tris, orderKey: "", edges: edgesOf(tris), solver: new PuppetSolver(restPx, tris, pos), points: new Map() };
};

const pinMoved = (p: PuppetPin) => Math.abs(p.tx - p.x) > 1e-6 || Math.abs(p.ty - p.y) > 1e-6 || (p.rotate === "fixed" && Math.abs(p.angle) > 1e-6);
const wrapAngle = (deg: number) => {
  const a = ((((deg + 180) % 360) + 360) % 360) - 180;
  return Math.round(a * 10) / 10 + 0;
};

export const PuppetWarp = ({ settings: initial, target, sample, sampleScale = 1, below, backdrop, onChange, onOk, onCancel }: PuppetWarpProps) => {
  const [mode, setModeState] = useState<PuppetMode>(initial.mode);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [density, setDensity] = useState<PuppetDensity>(initial.density);
  const [expansion, setExpansion] = useState(initial.expansion);
  const meshOptions = useRef({ density, expansion });
  meshOptions.current = { density, expansion };
  const [showMesh, setShowMeshState] = useState(initial.showMesh);
  const showMeshRef = useRef(showMesh);
  showMeshRef.current = showMesh;
  const [pins, setPinsState] = useState<PuppetPin[]>(initial.pins);
  const pinsRef = useRef(pins);
  const setPins = (next: PuppetPin[]) => {
    pinsRef.current = next;
    setPinsState(next);
  };
  const [selected, setSelectedState] = useState<string[]>([]);
  const selectedRef = useRef(selected);
  const setSelected = (next: string[]) => {
    selectedRef.current = next;
    setSelectedState(next);
  };
  const [showBackdrop, setShowBackdropState] = useState(warpView.showBackdrop);
  const [pinsHidden, setPinsHidden] = useState(false);
  const [altDown, setAltDown] = useState(false);
  const [status, setStatus] = useState("");
  const [, setRev] = useState(0);
  const bump = () => setRev((v) => v + 1);

  const stage = useWarpStage({ sample, sampleScale, below, backdrop, showBackdrop });
  const { base, layout } = stage;
  const stageRef = useRef(stage);
  stageRef.current = stage;

  const geoRef = useRef<Geo | null>(null);
  const meshCanvas = useRef<HTMLCanvasElement>(null);

  /* ---------- drawing ---------- */

  const posBuf = useRef<Float32Array | null>(null);
  const draw = () => {
    const st = stageRef.current;
    const b = st.base;
    const g = geoRef.current;
    if (!b) return;
    st.paint((out, margin) => {
      if (!g || !pinsRef.current.some(pinMoved)) {
        // Nothing warped: the picture as it is.
        out.data.fill(0);
        for (let y = 0; y < b.height; y += 1) out.data.set(b.data.subarray(y * b.width * 4, (y + 1) * b.width * 4), ((y + margin) * out.width + margin) * 4);
        return;
      }
      const n = g.solver.pos.length;
      if (!posBuf.current || posBuf.current.length !== n) posBuf.current = new Float32Array(n);
      const pos = posBuf.current;
      for (let i = 0; i < n; i += 1) pos[i] = g.solver.pos[i] + margin;
      drawMesh(b, { rest: g.restPx, pos, tris: g.tris }, out);
    });
    const canvas = meshCanvas.current;
    const ctx = canvas ? context2d(canvas) : null;
    const lay = st.layout;
    if (!canvas || !ctx || !lay) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!g || !showMeshRef.current) return;
    const k = (lay.perSample * canvas.width) / lay.frameWidth;
    const off = st.margin;
    const p = g.solver.pos;
    ctx.beginPath();
    for (let e = 0; e < g.edges.length; e += 2) {
      const a = g.edges[e];
      const c = g.edges[e + 1];
      ctx.moveTo((p[a * 2] + off) * k, (p[a * 2 + 1] + off) * k);
      ctx.lineTo((p[c * 2] + off) * k, (p[c * 2 + 1] + off) * k);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(20,20,20,0.7)";
    ctx.stroke();
  };
  const drawRef = useRef(draw);
  drawRef.current = draw;

  // The mesh keeps settling between pointer moves: a frame at a time, until it rests.
  const frame = useRef<number | null>(null);
  const kick = () => {
    if (frame.current !== null) return;
    frame.current = nextFrame(() => {
      frame.current = null;
      const g = geoRef.current;
      if (g && pinsRef.current.length && g.solver.step(modeRef.current, 6) > 0.01) kick();
      drawRef.current();
    });
  };
  useEffect(
    () => () => {
      if (frame.current !== null) cancelFrame(frame.current);
    },
    []
  );

  /* ---------- the mesh and its pins ---------- */

  /** Hand the pins to the solver, and bend a little at once. */
  const sync = (list: PuppetPin[] = pinsRef.current) => {
    const g = geoRef.current;
    if (!g) return;
    g.solver.setPins(
      list.map((pin) => {
        let at = g.points.get(pin.id);
        if (!at) {
          at = meshPointAt(g.restPx, g.baseTris, pin.x * g.W, pin.y * g.H, true) as MeshPoint;
          g.points.set(pin.id, at);
        }
        return { ...at, tx: pin.tx * g.W, ty: pin.ty * g.H, angle: pin.rotate === "fixed" ? pin.angle * RAD : null };
      })
    );
    const orderKey = list.map((p) => `${p.id}:${p.depth}`).join("|");
    if (orderKey !== g.orderKey) {
      g.orderKey = orderKey;
      g.tris = orderByDepth(
        g.restPx,
        g.baseTris,
        list.map((p) => ({ x: p.x * g.W, y: p.y * g.H, depth: p.depth }))
      );
    }
    g.solver.step(modeRef.current, 6);
    kick();
  };

  /** Pins sit on the mesh: one put past its edge goes to the nearest point of it. */
  const seat = (g: Geo, list: PuppetPin[]): PuppetPin[] =>
    list.map((pin) => {
      const at = meshPointAt(g.restPx, g.baseTris, pin.x * g.W, pin.y * g.H, true);
      if (!at) return pin;
      g.points.set(pin.id, at);
      const on = meshPointPosition(g.restPx, at);
      const x = on.x / g.W;
      const y = on.y / g.H;
      return Math.abs(x - pin.x) < 1e-6 && Math.abs(y - pin.y) < 1e-6 ? pin : { ...pin, x, y };
    });

  // The first mesh: the saved one, or a new one over what is drawn on the layer.
  useEffect(() => {
    if (!base) return;
    const was = geoRef.current;
    if (was && was.W === base.width && was.H === base.height) {
      drawRef.current();
      return;
    }
    const stored = was ? null : unpackPuppetMesh(initial.mesh);
    const built = stored ? { rest: stored.rest, tris: stored.tris } : buildPuppetMesh(base, puppetSteps(meshOptions.current.density), meshOptions.current.expansion * sampleScale);
    if (!built) {
      geoRef.current = null;
      setStatus("There is nothing on this layer to pin: it is empty.");
      drawRef.current();
      return;
    }
    const pos = stored ? Float64Array.from(stored.pos, (v, i) => v * (i % 2 ? base.height : base.width)) : undefined;
    const g = makeGeo(base, built.rest, built.tris, pos);
    geoRef.current = g;
    setPins(seat(g, pinsRef.current));
    sync();
    bump();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  useEffect(() => {
    drawRef.current();
  }, [showMesh, layout?.frameWidth, layout?.frameHeight]);

  const settingsRef = useRef<PuppetWarpSettings>(initial);
  const current = (): PuppetWarpSettings => {
    const g = geoRef.current;
    const list = pinsRef.current;
    const mesh = !g
      ? list.length
        ? initial.mesh
        : null
      : list.length
        ? packPuppetMesh({ rest: g.rest, pos: Float32Array.from(g.solver.pos, (v, i) => v / (i % 2 ? g.H : g.W)), tris: g.tris })
        : null;
    return { kind: "puppetWarp", mode: modeRef.current, density: meshOptions.current.density, expansion: meshOptions.current.expansion, pins: list, mesh, showMesh: showMeshRef.current };
  };
  const commit = () => {
    settingsRef.current = current();
    onChange(settingsRef.current);
  };

  /* ---------- undo ---------- */

  const history = useRef<{ undo: Snapshot[]; redo: Snapshot[] }>({ undo: [], redo: [] });
  const snapshot = (): Snapshot => {
    const g = geoRef.current;
    return { pins: pinsRef.current, mode: modeRef.current, ...meshOptions.current, selected: selectedRef.current, geo: g, pos: g ? Float64Array.from(g.solver.pos) : null };
  };
  const checkpoint = () => {
    history.current.undo.push(snapshot());
    if (history.current.undo.length > UNDO_MAX) history.current.undo.shift();
    history.current.redo = [];
  };
  const restore = (snap: Snapshot) => {
    geoRef.current = snap.geo;
    if (snap.geo && snap.pos) snap.geo.solver.pos.set(snap.pos);
    modeRef.current = snap.mode;
    meshOptions.current = { density: snap.density, expansion: snap.expansion };
    setModeState(snap.mode);
    setDensity(snap.density);
    setExpansion(snap.expansion);
    setPins(snap.pins);
    setSelected(snap.selected.filter((id) => snap.pins.some((p) => p.id === id)));
    sync(snap.pins);
    commit();
  };
  const step = (from: "undo" | "redo") => {
    const h = history.current;
    const snap = h[from].pop();
    if (!snap) return;
    h[from === "undo" ? "redo" : "undo"].push(snapshot());
    restore(snap);
  };

  /* ---------- changing things ---------- */

  const setMode = (next: PuppetMode) => {
    if (next === modeRef.current) return;
    checkpoint();
    modeRef.current = next;
    setModeState(next);
    sync();
    commit();
  };

  /** Density or Expansion changed: a new mesh, bent the way the old one was. */
  const remesh = (next: { density?: PuppetDensity; expansion?: number }) => {
    const options = { ...meshOptions.current, ...next };
    if (options.density === meshOptions.current.density && options.expansion === meshOptions.current.expansion) return;
    const old = geoRef.current;
    const built = base ? buildPuppetMesh(base, puppetSteps(options.density), options.expansion * sampleScale) : null;
    checkpoint();
    meshOptions.current = options;
    setDensity(options.density);
    setExpansion(options.expansion);
    if (!base || !built) {
      commit();
      return;
    }
    const restPx = Float64Array.from(built.rest, (v, i) => v * (i % 2 ? base.height : base.width));
    const g = makeGeo(base, built.rest, built.tris, old ? transferWarp({ rest: old.restPx, pos: old.solver.pos, tris: old.baseTris }, restPx) : undefined);
    geoRef.current = g;
    const seated = seat(g, pinsRef.current);
    setPins(seated);
    sync(seated);
    g.solver.settle(modeRef.current, 0.02, 200);
    commit();
  };

  const patchPins = (ids: string[], patch: (p: PuppetPin) => PuppetPin) => {
    const next = pinsRef.current.map((p) => (ids.includes(p.id) ? patch(p) : p));
    setPins(next);
    sync(next);
  };

  const deletePins = (ids: string[]) => {
    if (!ids.length) return;
    checkpoint();
    const next = pinsRef.current.filter((p) => !ids.includes(p.id));
    for (const id of ids) geoRef.current?.points.delete(id);
    setPins(next);
    setSelected(selectedRef.current.filter((id) => !ids.includes(id)));
    sync(next);
    commit();
  };

  const removeAll = () => deletePins(pinsRef.current.map((p) => p.id));

  /** How far the mesh has turned at a pin, in degrees. */
  const angleOf = (pin: PuppetPin): number => {
    if (pin.rotate === "fixed") return pin.angle;
    const g = geoRef.current;
    const at = g?.points.get(pin.id);
    return g && at ? wrapAngle(g.solver.angleAt(at) / RAD) : 0;
  };

  const setRotate = (rotate: "auto" | "fixed", angle?: number) => {
    const ids = selectedRef.current;
    if (!ids.length) return;
    checkpoint();
    // Let go of an angle and the mesh finds its own again: from scratch, not from the turn it was held in.
    if (rotate === "auto") geoRef.current?.solver.reset();
    patchPins(ids, (p) => (rotate === "auto" ? { ...p, rotate, angle: 0 } : { ...p, rotate, angle: wrapAngle(angle ?? angleOf(p)) }));
    if (rotate === "auto") geoRef.current?.solver.settle(modeRef.current, 0.02, 400);
    commit();
  };

  const setDepth = (by: 1 | -1) => {
    const ids = selectedRef.current;
    if (!ids.length) return;
    checkpoint();
    patchPins(ids, (p) => ({ ...p, depth: Math.min(PUPPET_LIMITS.depth.max, Math.max(PUPPET_LIMITS.depth.min, p.depth + by)) }));
    commit();
  };

  const nudge = (dx: number, dy: number) => {
    const ids = selectedRef.current;
    const lay = stageRef.current.layout;
    if (!ids.length || !lay) return;
    checkpoint();
    patchPins(ids, (p) => ({ ...p, tx: p.tx + dx / lay.width, ty: p.ty + dy / lay.height }));
    commit();
  };

  /* ---------- the pointer ---------- */

  type Drag =
    | { kind: "move"; start: { x: number; y: number }; from: Map<string, { tx: number; ty: number }>; moved: boolean; saved: boolean }
    | { kind: "rotate"; id: string; centre: { x: number; y: number }; from: number; base: number; saved: boolean };
  const drag = useRef<Drag | null>(null);

  const beginMove = (e: React.PointerEvent, ids: string[], saved: boolean) => {
    const start = stage.toPoint(e.clientX, e.clientY);
    drag.current = { kind: "move", start, from: new Map(pinsRef.current.filter((p) => ids.includes(p.id)).map((p) => [p.id, { tx: p.tx, ty: p.ty }])), moved: false, saved };
    stage.frameRef.current?.setPointerCapture?.(e.pointerId);
  };

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stage.panStart(e)) return;
    if (e.button !== 0 || !layout) return;
    const g = geoRef.current;
    if (!g) return;
    const p = stage.toPoint(e.clientX, e.clientY);
    // A pin goes on the mesh as it is now — the topmost part of it, where it folds over itself.
    const at = meshPointAt(g.solver.pos, g.tris, p.x * g.W, p.y * g.H);
    if (!at) {
      setStatus("Pins go on the mesh: click on the picture itself.");
      return;
    }
    if (pinsRef.current.length >= PUPPET_LIMITS.pins) {
      setStatus(`A mesh holds ${PUPPET_LIMITS.pins} pins at most.`);
      return;
    }
    checkpoint();
    const rest = meshPointPosition(g.restPx, at);
    const pin: PuppetPin = { id: puppetId(), x: rest.x / g.W, y: rest.y / g.H, tx: p.x, ty: p.y, rotate: "auto", angle: 0, depth: 0 };
    g.points.set(pin.id, at);
    const next = [...pinsRef.current, pin];
    setPins(next);
    setSelected([pin.id]);
    setStatus("");
    sync(next);
    // Keep the button down and the new pin can be dragged at once.
    beginMove(e, [pin.id], true);
  };

  const onPinDown = (e: React.PointerEvent, pin: PuppetPin) => {
    e.stopPropagation();
    if (stage.panStart(e)) return;
    if (e.button !== 0) return;
    if (e.altKey) return deletePins([pin.id]);
    if (e.shiftKey) {
      const has = selectedRef.current.includes(pin.id);
      setSelected(has ? selectedRef.current.filter((id) => id !== pin.id) : [...selectedRef.current, pin.id]);
      return;
    }
    const ids = selectedRef.current.includes(pin.id) ? selectedRef.current : [pin.id];
    setSelected(ids);
    beginMove(e, ids, false);
  };

  const onRingDown = (e: React.PointerEvent, pin: PuppetPin) => {
    e.stopPropagation();
    if (e.button !== 0) return;
    const p = stage.toPoint(e.clientX, e.clientY);
    const aspect = geoRef.current ? geoRef.current.W / geoRef.current.H : 1;
    drag.current = { kind: "rotate", id: pin.id, centre: { x: pin.tx, y: pin.ty }, from: Math.atan2(p.y - pin.ty, (p.x - pin.tx) * aspect), base: angleOf(pin), saved: false };
    stage.frameRef.current?.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (stage.panMove(e)) return;
    const d = drag.current;
    if (!d) return;
    const p = stage.toPoint(e.clientX, e.clientY);
    if (d.kind === "move") {
      const dx = p.x - d.start.x;
      const dy = p.y - d.start.y;
      if (!d.moved && layout && Math.hypot(dx * layout.width, dy * layout.height) < 1) return;
      if (!d.saved) {
        checkpoint();
        d.saved = true;
      }
      d.moved = true;
      const { min, max } = PUPPET_LIMITS.reach;
      const clamp = (v: number) => Math.min(max, Math.max(min, v));
      patchPins([...d.from.keys()], (pin) => {
        const f = d.from.get(pin.id) as { tx: number; ty: number };
        return { ...pin, tx: clamp(f.tx + dx), ty: clamp(f.ty + dy) };
      });
      return;
    }
    if (!d.saved) {
      checkpoint();
      d.saved = true;
    }
    const aspect = geoRef.current ? geoRef.current.W / geoRef.current.H : 1;
    const now = Math.atan2(p.y - d.centre.y, (p.x - d.centre.x) * aspect);
    let angle = d.base + (now - d.from) / RAD;
    // Shift: in steps of fifteen degrees.
    if (e.shiftKey) angle = Math.round(angle / 15) * 15;
    patchPins([d.id], (pin) => ({ ...pin, rotate: "fixed", angle: wrapAngle(angle) }));
  };

  const onPointerUp = () => {
    if (stage.panEnd()) return;
    const d = drag.current;
    drag.current = null;
    if (d && d.saved) commit();
  };

  /* ---------- keys ---------- */

  const finish = () => {
    const g = geoRef.current;
    if (g && pinsRef.current.length) g.solver.settle(modeRef.current);
    onOk(current());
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
    if (e.key === "Alt") {
      e.preventDefault();
      setAltDown(true);
      return;
    }
    if (isTyping(e)) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      const handled = ["z", "y", "0", "1", "=", "+", "-", "a", "d", "h"].includes(k);
      if (!handled) return;
      e.preventDefault();
      e.stopPropagation();
      if (k === "z" || k === "y") step(k === "y" || e.shiftKey ? "redo" : "undo");
      else if (k === "0") stage.setZoom("fit");
      else if (k === "1") stage.setZoom(1);
      else if (k === "=" || k === "+") stage.zoomBy(1);
      else if (k === "-") stage.zoomBy(-1);
      else if (k === "a") setSelected(pinsRef.current.map((p) => p.id));
      else if (k === "d") setSelected([]);
      else if (k === "h") setShowMesh(!showMeshRef.current);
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
      deletePins(selectedRef.current);
      return;
    }
    if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      const by = e.shiftKey ? 10 : 1;
      nudge(e.key === "ArrowLeft" ? -by : e.key === "ArrowRight" ? by : 0, e.key === "ArrowUp" ? -by : e.key === "ArrowDown" ? by : 0);
      return;
    }
    if (k === "h") setPinsHidden(true);
  };
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    const onUp = (e: KeyboardEvent) => {
      if (e.key === " ") stageRef.current.setSpaceDown(false);
      if (e.key === "Alt") setAltDown(false);
      if (e.key.toLowerCase() === "h") setPinsHidden(false);
    };
    const onBlur = () => {
      setAltDown(false);
      setPinsHidden(false);
      stageRef.current.setSpaceDown(false);
    };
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

  const setShowMesh = (on: boolean) => {
    showMeshRef.current = on;
    setShowMeshState(on);
    commit();
  };
  const setShowBackdrop = (on: boolean) => {
    warpView.showBackdrop = on;
    setShowBackdropState(on);
  };

  /* ---------- layout ---------- */

  const mod = typeof navigator !== "undefined" && navigator.platform?.includes("Mac") ? "⌘" : "Ctrl+";
  const chosen = pins.filter((p) => selected.includes(p.id));
  const one = chosen.length === 1 ? chosen[0] : null;
  const rotate: "auto" | "fixed" | "mixed" = !chosen.length ? "auto" : chosen.every((p) => p.rotate === chosen[0].rotate) ? chosen[0].rotate : "mixed";
  const hint = !geoRef.current
    ? ""
    : !pins.length
      ? "Click the picture to drop pins on the parts to move and the parts to hold still, then drag a pin."
      : one
        ? "Drag the pin to bend the picture · Alt-drag around it to turn it · Alt-click deletes it · Shift-click selects more"
        : "Drag a pin to bend the picture · click to add more · Shift-click selects several · Enter commits · Esc cancels";

  return (
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label="Puppet Warp" tabIndex={-1} className="fixed inset-0 z-[70] flex flex-col bg-[var(--bg)] text-[var(--text)] outline-none">
      <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
        <h2 className="text-[13px] font-semibold">Puppet Warp</h2>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-faint)]">{target}</span>
        <Button variant="ghost" onClick={() => step("undo")} disabled={!history.current.undo.length} title={`Undo (${mod}Z)`}>
          Undo
        </Button>
        <Button variant="ghost" onClick={() => step("redo")} disabled={!history.current.redo.length} title={`Redo (${mod}Shift+Z)`}>
          Redo
        </Button>
        {backdrop && <BarCheck label="Show Backdrop" checked={showBackdrop} onChange={setShowBackdrop} title="Show the design's other layers behind this one" />}
        <ZoomSelect stage={stage} />
        <Button onClick={onCancel} title="Cancel Puppet Warp (Esc)">
          Cancel
        </Button>
        <Button variant="primary" onClick={finish} title="Commit Puppet Warp (Enter)">
          OK
        </Button>
      </header>
      <div role="toolbar" aria-label="Puppet Warp options" className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-1.5">
        <span title={PUPPET_MODES.find((m) => m.value === mode)?.description}>
          <InlineSelect<PuppetMode> label="Mode" value={mode} options={PUPPET_MODES.map(({ value, label }) => ({ value, label }))} onChange={setMode} />
        </span>
        <span title="How closely the mesh's points are spaced: more points bend more finely, and take longer">
          <InlineSelect<PuppetDensity> label="Density" value={density} options={PUPPET_DENSITIES.map(({ value, label }) => ({ value, label }))} onChange={(d) => remesh({ density: d })} />
        </span>
        <span title="How far the mesh reaches past the edge of what is drawn on the layer">
          <InlineNumber label="Expansion" value={expansion} min={PUPPET_LIMITS.expansion.min} max={PUPPET_LIMITS.expansion.max} integer suffix="px" width="4.2rem" onChange={(v) => remesh({ expansion: v })} />
        </span>
        <BarCheck label="Show Mesh" checked={showMesh} onChange={setShowMesh} title={`Show the mesh over the picture (${mod}H)`} />
        <BarDivider />
        <span role="group" aria-label="Pin Depth" className="flex items-center gap-1 text-[11px] text-[var(--text-faint)]">
          Pin Depth
          <Button variant="ghost" disabled={!chosen.length} onClick={() => setDepth(1)} title="Set pin forward: where the mesh folds over itself, the part by this pin comes nearer the top">
            Forward
          </Button>
          <Button variant="ghost" disabled={!chosen.length} onClick={() => setDepth(-1)} title="Set pin backward: where the mesh folds over itself, the part by this pin goes further under">
            Backward
          </Button>
          {one && <span className="tabular-nums">{one.depth > 0 ? `+${one.depth}` : one.depth}</span>}
        </span>
        <BarDivider />
        <span title="Auto: the mesh turns about the pin as the picture bends. Fixed: it is held at the angle (Alt-drag around a selected pin sets it).">
          <InlineSelect<"auto" | "fixed" | "mixed">
            label="Rotate"
            value={rotate}
            options={[
              { value: "auto", label: "Auto" },
              { value: "fixed", label: "Fixed" },
              ...(rotate === "mixed" ? [{ value: "mixed" as const, label: "—" }] : []),
            ]}
            onChange={(r) => r !== "mixed" && chosen.length > 0 && setRotate(r)}
          />
        </span>
        {one ? (
          <InlineNumber key={one.id} label="Angle" value={angleOf(one)} min={-180} max={180} step={1} suffix="°" width="4.2rem" onChange={(a) => setRotate("fixed", a)} />
        ) : (
          <span className="text-[11px] text-[var(--text-faint)]">{chosen.length ? `${chosen.length} pins selected` : "No pin selected"}</span>
        )}
        <span className="flex-1" />
        <Button variant="ghost" disabled={!pins.length} onClick={removeAll} title="Remove all pins: the picture goes back to how it was">
          Remove All Pins
        </Button>
      </div>
      <div className="flex min-h-0 flex-1">
        <WarpStageView
          stage={stage}
          label="Puppet Warp preview"
          cursor="crosshair"
          status={status || hint}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          {layout && (
            <canvas
              ref={meshCanvas}
              aria-hidden="true"
              width={Math.min(2600, Math.round(layout.frameWidth))}
              height={Math.min(2600, Math.round(layout.frameHeight))}
              style={{ position: "absolute", inset: 0, width: layout.frameWidth, height: layout.frameHeight, pointerEvents: "none", display: showMesh ? "block" : "none" }}
            />
          )}
          {!pinsHidden &&
            pins.map((pin, i) => {
              const at = stage.toScreen(pin.tx, pin.ty);
              const on = selected.includes(pin.id);
              return (
                <div key={pin.id}>
                  {on && altDown && !stage.spaceDown && (
                    <div
                      role="slider"
                      aria-label={`Rotate pin ${i + 1}`}
                      aria-valuemin={-180}
                      aria-valuemax={180}
                      aria-valuenow={angleOf(pin)}
                      title="Drag to turn the mesh about this pin"
                      onPointerDown={(e) => onRingDown(e, pin)}
                      className="absolute rounded-full"
                      style={{ left: at.x - 30, top: at.y - 30, width: 60, height: 60, cursor: "alias", boxShadow: "inset 0 0 0 1px rgba(255,255,255,.95), 0 0 0 1px rgba(0,0,0,.7)" }}
                    >
                      <span
                        aria-hidden="true"
                        className="absolute left-1/2 top-1/2 h-px origin-left bg-white"
                        style={{ width: 30, transform: `rotate(${angleOf(pin)}deg)`, boxShadow: "0 0 0 0.5px rgba(0,0,0,.7)" }}
                      />
                    </div>
                  )}
                  <div
                    role="button"
                    aria-label={`Pin ${i + 1}`}
                    aria-pressed={on}
                    data-pin={pin.id}
                    title={altDown ? "Click to delete this pin" : pin.rotate === "fixed" ? `Pin held at ${pin.angle}°` : undefined}
                    onPointerDown={(e) => onPinDown(e, pin)}
                    className="absolute flex items-center justify-center rounded-full"
                    style={{
                      left: at.x - 7,
                      top: at.y - 7,
                      width: 14,
                      height: 14,
                      background: "#ffd60a",
                      cursor: altDown ? "not-allowed" : "move",
                      boxShadow: on ? "0 0 0 1.5px #000, 0 0 0 3px #fff, 0 0 0 4px rgba(0,0,0,.6)" : "0 0 0 1.5px #000, 0 0 0 2.5px rgba(255,255,255,.6)",
                    }}
                  >
                    {on && <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-black" />}
                  </div>
                </div>
              );
            })}
        </WarpStageView>
      </div>
    </div>
  );
};

export default PuppetWarp;
