/**
 * Filter ▸ Vanishing Point: the workspace, laid out as in Photoshop — the
 * tools down the left, each tool's options along the top, the picture with
 * its planes in the middle.
 *
 *  - Create Plane: click the four corners of something flat and rectangular.
 *    Edit Plane: drag corners and edges; Ctrl-drag an edge to tear a plane
 *    off at right angles; Alt-drag a torn-off plane's far edge (or set
 *    Angle) to swing it. Blue is a good plane, yellow a doubtful one, red
 *    one that can't be.
 *  - Marquee, Stamp, Brush and pasted pictures all work on the planes, in
 *    perspective, and around the corners of planes that hang together.
 *  - Every edit is kept as what was done, not as pixels: as a smart filter
 *    the whole thing can be re-opened, the planes moved, an edit undone.
 *  - Keys: V C M S B T I R H Z pick the tools, [ and ] size the brush, Space
 *    is the Hand, Ctrl+D deselects, Ctrl+C / Ctrl+V copy a marquee or paste
 *    a picture, Backspace deletes, Ctrl+Z / Ctrl+Shift+Z undo and redo,
 *    Enter OK, Esc cancel.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { FilterSettings, VanishingPointSettings, VpBrushOp, VpChildPlane, VpEdge, VpFloatOp, VpHeal, VpMeasure, VpOp, VpPasteOp, VpRect, VpRootPlane, VpStampOp, VpTool } from "../types";
import type { Pixels } from "../lib/filters";
import { runFilters } from "../lib/filters/runner";
import { context2d } from "../lib/selection/pixels";
import { VP_HEAL, VP_LIMITS, VP_TOOLS, editsOnPlane, isChildPlane, isRootPlane, planeRoot, removePlane, vpId, vpToolDef } from "../lib/filters/vanishingPoint";
import type { Plane3, Pt, VpScene } from "../lib/filters/vpGeometry";
import { buildScene, edgeMidpoints, hitPlane, imageToSurface, measureOf, moveCorner, movePlane, stretchEdge, surfaceCircle, surfacePoint, surfaceScale, tearOff } from "../lib/filters/vpGeometry";
import { applyVpOp, drawVpGrids, drawVpMeasures, placementCorners, prepareVanishingPoint, registerVpImage, vpTarget } from "../lib/filters/vanishingPointRender";
import { export3ds, exportDxf } from "../lib/filters/vpExport";
import { isImageFile } from "../lib/imageFiles";
import { Button } from "./controls";
import { Overlay } from "./vanishingPoint/Overlay";

export interface VanishingPointProps {
  settings: VanishingPointSettings;
  /** Where it applies, for the subtitle. */
  target: string;
  /** The whole layer, shrunk to a size the workspace can redraw quickly. Null while loading or where pixels can't be read. */
  sample: Pixels | null;
  /** Sample pixels per document pixel. */
  sampleScale?: number;
  /** Filters beneath this one, applied to the picture first. */
  below?: FilterSettings[];
  /** The toolbar's foreground colour: what the Brush starts with. */
  color?: string;
  onChange: (settings: VanishingPointSettings) => void;
  onOk: (settings: VanishingPointSettings) => void;
  onCancel: () => void;
}

const ZOOM_STEPS = [0.125, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
const UNDO_MAX = 100;

const CHECKER: React.CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
  backgroundColor: "#fff",
};

interface ToolOptions {
  feather: number;
  opacity: number;
  heal: VpHeal;
  moveMode: "destination" | "source";
  diameter: number;
  hardness: number;
  stampOpacity: number;
  stampHeal: VpHeal;
  aligned: boolean;
  brushOpacity: number;
  brushHeal: VpHeal;
  brushColor: string;
  showEdges: boolean;
  showMeasurements: boolean;
}

/** The tools' options are the workspace's, not the filter's: they carry over to the next Vanishing Point. */
let optionMemory: ToolOptions = {
  feather: 1,
  opacity: 100,
  heal: "off",
  moveMode: "destination",
  diameter: 100,
  hardness: 50,
  stampOpacity: 100,
  stampHeal: "off",
  aligned: true,
  brushOpacity: 100,
  brushHeal: "off",
  brushColor: "",
  showEdges: true,
  showMeasurements: true,
};

const ToolGlyph = ({ tool }: { tool: VpTool }) => {
  const paths: Record<VpTool, ReactNode> = {
    editPlane: <path d="M3 2.5l8.5 4.2-3.6 1.1-1.1 3.6z M9 9l4 4" />,
    createPlane: <path d="M2 5.5l8-2.5 4 3-8 6.5z M6 9.5V6 M4 7.8h4" />,
    marquee: <rect x="2.5" y="3.5" width="11" height="9" strokeDasharray="2 1.6" />,
    stamp: <path d="M6 2.5h4l-.8 4.5h3.3v3h-9v-3h3.3z M3 12.5h10" />,
    brush: <path d="M13.5 2.5L7 9l-1.5-.2-.3-1.4L11.8 1z M5.4 8.9c-1.6.2-2 1.6-2.2 3-.1.8-.6 1.2-1.2 1.4 2.2.7 4.8-.2 4.9-2.8" />,
    transform: <path d="M3.5 3.5h9v9h-9z M2 2h3v3H2z M11 2h3v3h-3z M2 11h3v3H2z M11 11h3v3h-3z" />,
    eyedropper: <path d="M10 3l3 3 M11.5 1.8a1.6 1.6 0 012.6 2.6L12 6.5 9.5 4z M10.3 5L4 11.3 3 13.5l2.2-1L11.5 6.2" />,
    measure: <path d="M2 11l9-9 3 3-9 9z M5 8.5l1.5 1.5 M7 6.5L8.5 8 M9 4.5L10.5 6" />,
    hand: <path d="M5.5 8V4a1 1 0 012 0v3 M7.5 7V3a1 1 0 012 0v4 M9.5 7V4a1 1 0 012 0v5.5c0 3-1.5 4.5-4 4.5s-3.6-1.4-5-4.6c-.4-1 .9-1.6 1.5-.7L5.5 10" />,
    zoom: <path d="M7 2.5a4.5 4.5 0 100 9 4.5 4.5 0 000-9z M10.3 10.3l3.2 3.2 M5 7h4 M7 5v4" />,
  };
  return (
    <svg width={18} height={18} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[tool]}
    </svg>
  );
};

/** A number in the options bar, with its slider. */
const Opt = ({ label, value, min, max, step = 1, suffix, onChange, disabled }: { label: string; value: number; min: number; max: number; step?: number; suffix?: string; onChange: (v: number) => void; disabled?: boolean }) => (
  <label className={`flex items-center gap-1.5 text-[11px] ${disabled ? "text-[var(--text-faint)]" : "text-[var(--text-dim)]"}`}>
    {label}
    <input type="range" aria-label={`${label} slider`} min={min} max={max} step={step} value={Math.min(max, Math.max(min, value))} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} className="range-input w-20" />
    <input
      type="number"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={Math.round(value * 100) / 100}
      disabled={disabled}
      onChange={(e) => Number.isFinite(e.target.valueAsNumber) && onChange(Math.min(max, Math.max(min, e.target.valueAsNumber)))}
      className="w-14 rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 py-0.5 text-right text-[11px] tabular-nums"
    />
    {suffix}
  </label>
);

const Pick = <T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) => (
  <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]">
    {label}
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)} className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[11px]">
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  </label>
);

const Check = ({ label, checked, onChange, title }: { label: string; checked: boolean; onChange: (v: boolean) => void; title?: string }) => (
  <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]" title={title}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

const inPolygon = (pts: Pt[], x: number, y: number) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const a = pts[i];
    const b = pts[j];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
};

const isPlacement = (op: VpOp | undefined | null): op is VpFloatOp | VpPasteOp => !!op && (op.type === "float" || op.type === "paste");
const rectOf = (a: Pt, b: Pt): VpRect => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
const hex2 = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");

interface Snapshot {
  s: VanishingPointSettings;
  marquee: { group: string; rect: VpRect } | null;
  floatId: string | null;
}

type Drag =
  | { kind: "pan"; x: number; y: number; left: number; top: number }
  | { kind: "corner"; id: string; corner: number; from: VanishingPointSettings; scene: VpScene }
  | { kind: "edge"; id: string; edge: VpEdge; from: VanishingPointSettings; scene: VpScene }
  | { kind: "tear"; id: string; edge: VpEdge }
  | { kind: "angle"; id: string; start: Pt; angle: number }
  | { kind: "movePlane"; id: string; start: Pt; from: VanishingPointSettings; scene: VpScene }
  | { kind: "newMarquee"; group: string; plane: string; anchor: Pt }
  | { kind: "moveMarquee"; group: string; plane: string; start: Pt; rect: VpRect }
  | { kind: "moveFloat"; op: VpFloatOp | VpPasteOp; start: Pt; plane?: string }
  | { kind: "fillFrom"; op: VpFloatOp; start: Pt; plane: string }
  | { kind: "scaleFloat"; op: VpFloatOp | VpPasteOp; hx: number; hy: number }
  | { kind: "rotateFloat"; op: VpFloatOp | VpPasteOp; start: number }
  | { kind: "stroke"; group: string; plane: string }
  | { kind: "measureNew"; group: string; plane: string }
  | { kind: "measureEnd"; id: string; end: "a" | "b"; plane: string }
  | { kind: "eyedrop" };

export const VanishingPoint = ({ settings: initial, target, sample, sampleScale = 1, below, color, onChange, onOk, onCancel }: VanishingPointProps) => {
  const docW = sample ? sample.width / sampleScale : 0;
  const docH = sample ? sample.height / sampleScale : 0;
  const [s, setS] = useState<VanishingPointSettings>(initial);
  const sRef = useRef(s);
  sRef.current = s;
  // The size the geometry is worked out at: the layer's, the first time.
  useEffect(() => {
    if (!sample || (sRef.current.refWidth > 0 && sRef.current.refHeight > 0)) return;
    const next = { ...sRef.current, refWidth: docW, refHeight: docH };
    sRef.current = next;
    setS(next);
    onChange(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample]);
  const refW = s.refWidth > 0 ? s.refWidth : Math.max(1, docW);
  const refH = s.refHeight > 0 ? s.refHeight : Math.max(1, docH);

  const [tool, setToolState] = useState<VpTool>(initial.planes.length ? "editPlane" : "createPlane");
  const [opt, setOptState] = useState<ToolOptions>(() => ({ ...optionMemory, brushColor: optionMemory.brushColor || (color && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : "#000000") }));
  const optRef = useRef(opt);
  optRef.current = opt;
  const [selPlane, setSelPlane] = useState<string | null>(initial.planes.at(-1)?.id ?? null);
  const [creating, setCreating] = useState<Pt[]>([]);
  const [pointer, setPointer] = useState<Pt | null>(null);
  const [marquee, setMarquee] = useState<{ group: string; rect: VpRect } | null>(null);
  const marqueeRef = useRef(marquee);
  marqueeRef.current = marquee;
  const [floatId, setFloatId] = useState<string | null>(null);
  const floatRef = useRef(floatId);
  floatRef.current = floatId;
  const [live, setLive] = useState<VpStampOp | VpBrushOp | null>(null);
  const liveRef = useRef(live);
  liveRef.current = live;
  const [liveMeasure, setLiveMeasure] = useState<Pick<VpMeasure, "group" | "a" | "b"> | null>(null);
  const [selMeasure, setSelMeasure] = useState<string | null>(null);
  const [stampSource, setStampSource] = useState<{ group: string; x: number; y: number } | null>(null);
  const aligned = useRef<{ srcGroup: string; group: string; offset: [number, number] } | null>(null);
  const strokeEnd = useRef<{ group: string; at: Pt } | null>(null);
  const clip = useRef<{ group: string; rect: VpRect } | null>(null);
  const [preview, setPreview] = useState(true);
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [status, setStatus] = useState("");
  const [spaceDown, setSpaceDown] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const scene = useMemo(() => buildScene(s.planes, refW, refH), [s.planes, refW, refH]);
  const sceneNow = () => buildScene(sRef.current.planes, refW, refH);
  const floating = floatId ? s.ops.find((o) => o.id === floatId) : null;
  const floatOp = isPlacement(floating) ? floating : null;

  /* ---------- changing things, with undo ---------- */

  const history = useRef<{ undo: Snapshot[]; redo: Snapshot[] }>({ undo: [], redo: [] });
  const snapshot = (): Snapshot => ({ s: sRef.current, marquee: marqueeRef.current, floatId: floatRef.current });
  /** Call before a change (or once, before a drag): what there is now becomes an undo step. */
  const checkpoint = () => {
    const h = history.current;
    h.undo.push(snapshot());
    if (h.undo.length > UNDO_MAX) h.undo.shift();
    h.redo = [];
  };
  const put = (next: VanishingPointSettings) => {
    if (next === sRef.current) return;
    sRef.current = next;
    setS(next);
    onChange(next);
  };
  const change = (next: VanishingPointSettings) => {
    if (next === sRef.current) return;
    checkpoint();
    put(next);
  };
  const step = (from: "undo" | "redo") => {
    const h = history.current;
    const snap = h[from].pop();
    if (!snap) return;
    h[from === "undo" ? "redo" : "undo"].push(snapshot());
    put(snap.s);
    setMarquee(snap.marquee);
    setFloatId(snap.floatId && snap.s.ops.some((o) => o.id === snap.floatId) ? snap.floatId : null);
    if (selPlane && !snap.s.planes.some((p) => p.id === selPlane)) setSelPlane(snap.s.planes.at(-1)?.id ?? null);
    setLive(null);
  };
  const setOpt = (patch: Partial<ToolOptions>) => {
    optionMemory = { ...optRef.current, ...patch };
    optRef.current = optionMemory;
    setOptState(optionMemory);
  };
  const patchOp = (id: string, patch: Partial<Omit<VpFloatOp, "type">> & Partial<Omit<VpPasteOp, "type">>, record = false) => {
    const next = { ...sRef.current, ops: sRef.current.ops.map((o) => (o.id === id ? ({ ...o, ...patch } as VpOp) : o)) };
    if (record) change(next);
    else put(next);
  };
  const setTool = (t: VpTool) => {
    setToolState(t);
    setCreating([]);
    setStatus("");
  };

  /* ---------- the picture ---------- */

  const [base, setBase] = useState<Pixels | null>(null);
  useEffect(() => {
    setBase(null);
    if (!sample) return;
    let live2 = true;
    const stack = (below ?? []).map((b) => ({ settings: b, blendMode: "normal" as const, opacity: 100 }));
    const stop = new AbortController();
    void runFilters({ img: sample, stack, mask: null, pxScale: sampleScale }, { priority: "interactive", signal: stop.signal }).then(
      (px) => live2 && setBase(px),
      () => live2 && setBase(sample)
    );
    return () => {
      live2 = false;
      stop.abort();
    };
  }, [sample, sampleScale, below]);

  // Pictures pasted in an earlier session need decoding before they can be drawn.
  const [decodedRev, setDecodedRev] = useState(0);
  useEffect(() => {
    let on = true;
    void prepareVanishingPoint(initial).then(() => on && setDecodedRev((v) => v + 1));
    return () => {
      on = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** The picture with every edit but the last already on it, so the one being worked on redraws at once. */
  const cache = useRef<{ base: Pixels; planes: VanishingPointSettings["planes"]; rev: number; ops: VpOp[]; px: Pixels } | null>(null);
  const shown = useRef<{ px: Pixels; image: ImageData | null } | null>(null);

  const draw = useCallback(() => {
    const b = base;
    const canvas = canvasRef.current;
    if (!b) return;
    const cur = sRef.current;
    const ctx = canvas ? context2d(canvas) : null;
    if (!shown.current || shown.current.px.width !== b.width || shown.current.px.height !== b.height) {
      if (canvas && ctx) {
        canvas.width = b.width;
        canvas.height = b.height;
      }
      const image = ctx ? ctx.createImageData(b.width, b.height) : null;
      shown.current = { px: { width: b.width, height: b.height, data: image ? image.data : new Uint8ClampedArray(b.data.length) }, image };
    }
    const outPx = shown.current.px;
    if (!preview) outPx.data.set(b.data);
    else {
      const ops = liveRef.current ? [...cur.ops, liveRef.current] : cur.ops;
      const keep = Math.max(0, ops.length - 1);
      let c = cache.current;
      const ok = !!c && c.base === b && c.planes === cur.planes && c.rev === decodedRev && c.ops.length <= keep && c.ops.every((o, i) => o === ops[i]);
      if (!c || !ok) c = cache.current = { base: b, planes: cur.planes, rev: decodedRev, ops: [], px: { width: b.width, height: b.height, data: new Uint8ClampedArray(b.data) } };
      if (c.ops.length < keep) {
        const t = vpTarget(c.px, cur, sampleScale);
        for (let i = c.ops.length; i < keep; i += 1) {
          applyVpOp(t, ops[i], cur.images);
          c.ops.push(ops[i]);
        }
      }
      outPx.data.set(c.px.data);
      const t = vpTarget(outPx, cur, sampleScale);
      if (ops.length) applyVpOp(t, ops[ops.length - 1], cur.images);
      if (cur.renderGrids) drawVpGrids(t, cur.gridSize);
      if (cur.renderMeasurements) drawVpMeasures(t, cur);
    }
    if (ctx && shown.current.image) ctx.putImageData(shown.current.image, 0, 0);
  }, [base, preview, sampleScale, decodedRev]);

  const frame = useRef<number | null>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    if (frame.current !== null) return;
    // Whatever is newest by the time the frame comes round.
    const run = () => {
      frame.current = null;
      drawRef.current();
    };
    frame.current = typeof requestAnimationFrame === "function" ? requestAnimationFrame(run) : (setTimeout(run, 0) as unknown as number);
  }, [draw, s, live]);

  /* ---------- fitting the picture to the stage ---------- */

  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState({ w: 900, h: 600 });
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) setStage({ w: r.width, h: r.height });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(() => {
    if (!sample) return null;
    const fit = Math.max(40, Math.min((stage.w - 64) / sample.width, (stage.h - 64) / sample.height, 4) * sample.width);
    const dw = zoom === "fit" ? fit : Math.max(8, docW * zoom);
    // Screen pixels per document pixel, and per reference pixel.
    return { dw, dh: (dw * sample.height) / sample.width, scale: dw / docW, fitScale: fit / docW, k: dw / refW };
  }, [sample, docW, refW, stage, zoom]);

  const zoomBy = (dir: 1 | -1) => {
    const cur = zoom === "fit" ? layout?.fitScale ?? 1 : zoom;
    const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur * 1.01) : [...ZOOM_STEPS].reverse().find((z) => z < cur * 0.99);
    if (next) setZoom(next);
  };

  /** Screen → the picture, in reference pixels. */
  const toRef = useCallback(
    (clientX: number, clientY: number): Pt => {
      const r = frameRef.current?.getBoundingClientRect();
      const w = r && r.width > 0 ? r.width : layout?.dw ?? 1;
      const h = r && r.height > 0 ? r.height : layout?.dh ?? 1;
      return [((clientX - (r?.left ?? 0)) / w) * refW, ((clientY - (r?.top ?? 0)) / h) * refH];
    },
    [layout?.dw, layout?.dh, refW, refH]
  );

  /* ---------- planes ---------- */

  const addPlane = (pts: Pt[]) => {
    if (sRef.current.planes.length >= VP_LIMITS.planes) return setStatus(`A Vanishing Point holds up to ${VP_LIMITS.planes} planes.`);
    // Clockwise on screen, whichever way the corners were clicked.
    let area = 0;
    for (let i = 0; i < 4; i += 1) area += pts[i][0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * pts[i][1];
    const ordered = area >= 0 ? pts : [pts[0], pts[3], pts[2], pts[1]];
    const plane: VpRootPlane = { id: vpId("plane"), quad: ordered.map((p) => ({ x: p[0] / refW, y: p[1] / refH })) as VpRootPlane["quad"] };
    change({ ...sRef.current, planes: [...sRef.current.planes, plane] });
    setSelPlane(plane.id);
    setCreating([]);
    setToolState("editPlane");
    const made = buildScene([plane], refW, refH).planes[0];
    setStatus(
      made.status === "ok"
        ? "Plane created. Drag its corners to fit; Ctrl-drag an edge to tear off a plane at right angles."
        : made.status === "approx"
          ? "Yellow: these corners aren't how a rectangle looks in perspective. Move them until the plane turns blue."
          : "Red: the corners cross over. Drag them until the plane turns blue."
    );
  };

  const deletePlane = (id: string) => {
    const cur = sRef.current;
    const plane = cur.planes.find((p) => p.id === id);
    if (!plane) return;
    const edits = isRootPlane(plane) ? editsOnPlane(cur, id) : 0;
    if (edits && !window.confirm(`Delete this plane? The ${edits} edit${edits === 1 ? "" : "s"} made on it ${edits === 1 ? "goes" : "go"} with it.`)) return;
    const next = removePlane(cur, id);
    change(next);
    setSelPlane(isChildPlane(plane) ? plane.parent : next.planes.at(-1)?.id ?? null);
    if (marqueeRef.current && !next.planes.some((p) => p.id === marqueeRef.current?.group)) setMarquee(null);
    if (floatRef.current && !next.ops.some((o) => o.id === floatRef.current)) setFloatId(null);
  };

  const selected = s.planes.find((p) => p.id === selPlane) ?? null;
  const selected3 = selPlane ? scene.byId.get(selPlane) ?? null : null;

  /* ---------- floating selections ---------- */

  const deselect = () => {
    setMarquee(null);
    setFloatId(null);
  };

  /** A marquee's contents, lifted to float where they are. */
  const floatOf = (m: { group: string; rect: VpRect }, srcRect: VpRect = m.rect): VpFloatOp => ({
    id: vpId("op"),
    type: "float",
    group: m.group,
    srcGroup: m.group,
    srcRect,
    center: [(m.rect[0] + m.rect[2]) / 2, (m.rect[1] + m.rect[3]) / 2],
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    flip: false,
    flop: false,
    feather: optRef.current.feather,
    opacity: optRef.current.opacity,
    heal: optRef.current.heal,
  });

  const addOp = (op: VpOp): boolean => {
    if (sRef.current.ops.length >= VP_LIMITS.ops) {
      setStatus(`A Vanishing Point holds up to ${VP_LIMITS.ops} edits.`);
      return false;
    }
    change({ ...sRef.current, ops: [...sRef.current.ops, op] });
    return true;
  };

  /** How big a surface pixel is on the picture where a floating selection sits. */
  const scaleAt = (sc: VpScene, group: string, x: number, y: number) => {
    if (group === "") return 1;
    const planes = (sc.groups.get(group) ?? []).filter((p) => p.status !== "invalid");
    const p = planes.find((q) => x >= q.rect[0] && x <= q.rect[2] && y >= q.rect[1] && y <= q.rect[3]) ?? planes[0];
    return p ? surfaceScale(p, x, y) || 1 : 1;
  };

  const copied = useRef<{ group: string; rect: VpRect } | null>(null);

  const pastePicture = async (file: Blob) => {
    const cur = sRef.current;
    if (cur.images.length >= VP_LIMITS.images) return setStatus(`A Vanishing Point holds up to ${VP_LIMITS.images} pasted pictures.`);
    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error("That picture couldn't be read."));
        img.src = url;
      });
      URL.revokeObjectURL(url);
      const k = Math.min(1, VP_LIMITS.imageMax / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * k));
      const h = Math.max(1, Math.round(img.naturalHeight * k));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = context2d(canvas);
      if (!ctx) throw new Error("This browser can't read pictures here.");
      ctx.drawImage(img, 0, 0, w, h);
      const src = canvas.toDataURL("image/png");
      registerVpImage(src, { width: w, height: h, data: new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data) });
      // On the layer at its own size, or shrunk to fit; not on a plane until it is dragged onto one.
      const fit = Math.min(1, (refW * 0.8) / w, (refH * 0.8) / h);
      const image = { id: vpId("img"), src, width: w, height: h };
      const op: VpPasteOp = { id: vpId("op"), type: "paste", group: "", image: image.id, width: w * fit, height: h * fit, center: [refW / 2, refH / 2], scaleX: 1, scaleY: 1, rotation: 0, flip: false, flop: false, feather: 0, opacity: optRef.current.opacity, heal: optRef.current.heal };
      if (cur.ops.length >= VP_LIMITS.ops) return setStatus(`A Vanishing Point holds up to ${VP_LIMITS.ops} edits.`);
      change({ ...cur, images: [...cur.images, image], ops: [...cur.ops, op] });
      setMarquee(null);
      setFloatId(op.id);
      setToolState("marquee");
      setStatus("Pasted. Drag it onto a plane and it takes on the plane's perspective; the Transform tool (T) scales and turns it.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "That picture couldn't be read.");
    }
  };
  const pasteRef = useRef(pastePicture);
  pasteRef.current = pastePicture;

  const pasteCopied = () => {
    const c = copied.current;
    if (!c || !sceneNow().groups.has(c.group)) return false;
    const op = floatOf(c);
    if (!addOp(op)) return true;
    setMarquee(null);
    setFloatId(op.id);
    setStatus("Pasted the copied selection where it was: drag it where it should go.");
    return true;
  };

  /* ---------- the pointer ---------- */

  const drag = useRef<Drag | null>(null);
  const tol = () => 10 / (layout?.k ?? 1);
  const near = (a: Pt, b: Pt, t = tol()) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= t;
  const surf = (sc: VpScene, group: string, at: Pt, prefer?: string): Pt | null => imageToSurface(sc, group, at[0], at[1], prefer);

  /** The handle of a plane under the pointer: a corner (roots only) or the middle of an edge. */
  const planeHandle = (sc: VpScene, at: Pt): { plane: Plane3; corner?: number; edge?: VpEdge } | null => {
    const order = [...sc.planes].sort((a, b) => (a.id === selPlane ? -1 : b.id === selPlane ? 1 : 0));
    for (const p of order) {
      if (!p.parent) for (let i = 0; i < 4; i += 1) if (near(p.quad[i], at)) return { plane: p, corner: i };
      if (p.status === "invalid") continue;
      const mids = edgeMidpoints(p);
      for (let i = 0; i < 4; i += 1) {
        if (p.parent && i === ((p.edge ?? 0) + 2) % 4) continue;
        if (near(mids[i], at)) return { plane: p, edge: i as VpEdge };
      }
    }
    return null;
  };

  const startTear = (id: string, edge: VpEdge) => {
    if (sRef.current.planes.length >= VP_LIMITS.planes) return setStatus(`A Vanishing Point holds up to ${VP_LIMITS.planes} planes.`);
    const torn = tearOff(sRef.current, id, edge, vpId("plane"), 4);
    if (!torn) return setStatus("There is a plane on that edge already.");
    change(torn.settings);
    setSelPlane(torn.id);
    drag.current = { kind: "tear", id: torn.id, edge };
  };

  const startStroke = (at: Pt, e: React.PointerEvent) => {
    const hit = hitPlane(scene, at[0], at[1]);
    const o = optRef.current;
    if (tool === "stamp" && e.altKey) {
      if (!hit) return setStatus("Alt-click on a plane to set where the Stamp copies from.");
      setStampSource({ group: hit.plane.group, x: hit.x, y: hit.y });
      aligned.current = null;
      return setStatus("Source set. Now paint — on this plane or any other.");
    }
    if (!hit) return setStatus(`The ${tool === "stamp" ? "Stamp" : "Brush"} works on planes: start the stroke on one.`);
    const group = hit.plane.group;
    const m = marqueeRef.current;
    clip.current = m && m.group === group && !floatRef.current ? m : null;
    const from = e.shiftKey && strokeEnd.current?.group === group ? strokeEnd.current.at : null;
    const points = from ? [from[0], from[1], hit.x, hit.y] : [hit.x, hit.y];
    const common = { id: vpId("op"), group, points, diameter: o.diameter, hardness: o.hardness, ...(clip.current ? { clip: clip.current.rect } : {}) };
    if (tool === "stamp") {
      if (!stampSource) return setStatus("Alt-click on a plane first, to set where the Stamp copies from.");
      const start = from ?? [hit.x, hit.y];
      const keep = o.aligned && aligned.current && aligned.current.group === group && aligned.current.srcGroup === stampSource.group;
      const offset: [number, number] = keep && aligned.current ? aligned.current.offset : [stampSource.x - start[0], stampSource.y - start[1]];
      aligned.current = { srcGroup: stampSource.group, group, offset };
      setLive({ ...common, type: "stamp", srcGroup: stampSource.group, offset, opacity: o.stampOpacity, heal: o.stampHeal });
    } else setLive({ ...common, type: "brush", color: o.brushColor, opacity: o.brushOpacity, heal: o.brushHeal });
    drag.current = { kind: "stroke", group, plane: hit.plane.id };
  };

  const eyedrop = (at: Pt) => {
    const px = shown.current?.px;
    if (!px) return;
    const x = Math.floor((at[0] / refW) * px.width);
    const y = Math.floor((at[1] / refH) * px.height);
    if (x < 0 || y < 0 || x >= px.width || y >= px.height) return;
    const i = (y * px.width + x) * 4;
    setOpt({ brushColor: `#${hex2(px.data[i])}${hex2(px.data[i + 1])}${hex2(px.data[i + 2])}` });
  };

  /** The floating selection's handle under the pointer: a corner or edge to scale by, outside a corner to turn, inside to move. */
  const floatHandle = (op: VpFloatOp | VpPasteOp, at: Pt): { kind: "scale"; hx: number; hy: number } | { kind: "rotate" } | { kind: "move" } | null => {
    const corners = placementCorners(op).map((c) => surfacePoint(scene, op.group, c[0], c[1]));
    if (!corners.every(Boolean)) return null;
    const c = corners as Pt[];
    const signs: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    for (let i = 0; i < 4; i += 1) if (near(c[i], at)) return { kind: "scale", hx: signs[i][0], hy: signs[i][1] };
    const edges: [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    for (let i = 0; i < 4; i += 1) {
      const mid: Pt = [(c[i][0] + c[(i + 1) % 4][0]) / 2, (c[i][1] + c[(i + 1) % 4][1]) / 2];
      if (near(mid, at)) return { kind: "scale", hx: edges[i][0], hy: edges[i][1] };
    }
    if (inPolygon(c, at[0], at[1])) return { kind: "move" };
    for (let i = 0; i < 4; i += 1) if (near(c[i], at, tol() * 3)) return { kind: "rotate" };
    return null;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    // Back from a field of the options to the picture: the tools' keys work again.
    if (document.activeElement instanceof HTMLElement && document.activeElement !== rootRef.current && rootRef.current?.contains(document.activeElement)) rootRef.current.focus();
    const active: VpTool = spaceDown ? "hand" : tool;
    const at = toRef(e.clientX, e.clientY);
    const capture = () => (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setMenuOpen(false);
    if (active === "hand") {
      const el = stageRef.current;
      if (el) drag.current = { kind: "pan", x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
      return capture();
    }
    if (active === "zoom") return zoomBy(e.altKey ? -1 : 1);
    e.preventDefault();
    capture();
    const ctrl = e.ctrlKey || e.metaKey;

    if (active === "createPlane") {
      if (!creating.length) {
        // An edge of a plane that is there: tear a new one off it.
        const h = planeHandle(scene, at);
        if (h && h.edge !== undefined) return startTear(h.plane.id, h.edge);
      }
      const next = [...creating, at];
      if (next.length === 4) addPlane(next);
      else setCreating(next);
      return;
    }

    if (active === "editPlane") {
      const h = planeHandle(scene, at);
      if (h) {
        setSelPlane(h.plane.id);
        const plane = sRef.current.planes.find((p) => p.id === h.plane.id);
        if (h.corner !== undefined) {
          checkpoint();
          drag.current = { kind: "corner", id: h.plane.id, corner: h.corner, from: sRef.current, scene };
        } else if (h.edge !== undefined) {
          if (ctrl) return startTear(h.plane.id, h.edge);
          checkpoint();
          if (e.altKey && plane && isChildPlane(plane) && plane.edge === h.edge) drag.current = { kind: "angle", id: plane.id, start: at, angle: plane.angle };
          else drag.current = { kind: "edge", id: h.plane.id, edge: h.edge, from: sRef.current, scene };
        }
        return;
      }
      const hit = hitPlane(scene, at[0], at[1]) ?? scene.planes.filter((p) => p.status === "invalid" && inPolygon(p.quad, at[0], at[1])).map((plane) => ({ plane }))[0];
      setSelPlane(hit?.plane.id ?? null);
      if (hit && !hit.plane.parent) {
        checkpoint();
        drag.current = { kind: "movePlane", id: hit.plane.id, start: at, from: sRef.current, scene };
      }
      return;
    }

    if (active === "marquee" || active === "transform") {
      if (floatOp) {
        const h = floatHandle(floatOp, at);
        if (h && (h.kind === "move" || active === "transform")) {
          checkpoint();
          if (h.kind === "move") {
            const start = surf(scene, floatOp.group, at);
            if (start) drag.current = { kind: "moveFloat", op: floatOp, start };
          } else if (h.kind === "scale") drag.current = { kind: "scaleFloat", op: floatOp, hx: h.hx, hy: h.hy };
          else {
            const p = surf(scene, floatOp.group, at);
            if (p) drag.current = { kind: "rotateFloat", op: floatOp, start: Math.atan2(p[1] - floatOp.center[1], p[0] - floatOp.center[0]) };
          }
          return;
        }
        if (active === "transform") return;
        // Clicking away sets the floating selection down.
        setFloatId(null);
      } else if (active === "transform") return setStatus("Nothing is floating: Alt-drag a marquee to copy it, or paste a picture, then transform it.");
      const hit = hitPlane(scene, at[0], at[1]);
      const m = marqueeRef.current;
      const inside = m && hit && hit.plane.group === m.group && hit.x >= m.rect[0] && hit.x <= m.rect[2] && hit.y >= m.rect[1] && hit.y <= m.rect[3];
      if (m && hit && inside) {
        if (e.altKey) {
          const op = floatOf(m);
          if (!addOp(op)) return;
          setFloatId(op.id);
          drag.current = { kind: "moveFloat", op, start: [hit.x, hit.y], plane: hit.plane.id };
        } else if (ctrl || optRef.current.moveMode === "source") {
          const op = floatOf(m);
          if (!addOp(op)) return;
          setFloatId(null);
          drag.current = { kind: "fillFrom", op, start: [hit.x, hit.y], plane: hit.plane.id };
        } else drag.current = { kind: "moveMarquee", group: m.group, plane: hit.plane.id, start: [hit.x, hit.y], rect: m.rect };
        return;
      }
      setMarquee(null);
      if (hit) drag.current = { kind: "newMarquee", group: hit.plane.group, plane: hit.plane.id, anchor: [hit.x, hit.y] };
      else if (!scene.planes.length) setStatus("Draw a plane first, with the Create Plane tool (C).");
      return;
    }

    if (active === "stamp" || active === "brush") return startStroke(at, e);
    if (active === "eyedropper") {
      eyedrop(at);
      drag.current = { kind: "eyedrop" };
      return;
    }
    if (active === "measure") {
      if (optRef.current.showMeasurements) {
        for (const m of sRef.current.measures) {
          for (const end of ["a", "b"] as const) {
            const p = surfacePoint(scene, m.group, m[end][0], m[end][1]);
            if (p && near(p, at)) {
              checkpoint();
              setSelMeasure(m.id);
              const on = hitPlane(scene, at[0], at[1], m.group);
              drag.current = { kind: "measureEnd", id: m.id, end, plane: on?.plane.id ?? m.group };
              return;
            }
          }
        }
      }
      const hit = hitPlane(scene, at[0], at[1]);
      if (!hit) return setStatus("Measure on a plane: drag from one point to another.");
      setLiveMeasure({ group: hit.plane.group, a: [hit.x, hit.y], b: [hit.x, hit.y] });
      drag.current = { kind: "measureNew", group: hit.plane.group, plane: hit.plane.id };
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const at = toRef(e.clientX, e.clientY);
    setPointer(at);
    const d = drag.current;
    if (!d) return;
    const shift = e.shiftKey;
    switch (d.kind) {
      case "pan": {
        const el = stageRef.current;
        if (el) {
          el.scrollLeft = d.left - (e.clientX - d.x);
          el.scrollTop = d.top - (e.clientY - d.y);
        }
        return;
      }
      case "corner":
        return put(moveCorner(d.from, d.scene, d.id, d.corner, at));
      case "edge":
        return put(stretchEdge(d.from, d.scene, d.id, d.edge, at));
      case "tear":
        return put(stretchEdge(sRef.current, sceneNow(), d.id, d.edge, at));
      case "angle": {
        const angle = Math.round(Math.min(VP_LIMITS.angle.max, Math.max(VP_LIMITS.angle.min, d.angle + (at[0] - d.start[0]) * (layout?.k ?? 1) * 0.5)));
        return put({ ...sRef.current, planes: sRef.current.planes.map((p) => (p.id === d.id && isChildPlane(p) ? { ...p, angle } : p)) });
      }
      case "movePlane":
        return put(movePlane(d.from, d.scene, d.id, at[0] - d.start[0], at[1] - d.start[1]));
      case "newMarquee": {
        const p = surf(scene, d.group, at, d.plane);
        if (!p) return;
        let b = p;
        // Shift: a square.
        if (shift) {
          const side = Math.max(Math.abs(p[0] - d.anchor[0]), Math.abs(p[1] - d.anchor[1]));
          b = [d.anchor[0] + Math.sign(p[0] - d.anchor[0]) * side, d.anchor[1] + Math.sign(p[1] - d.anchor[1]) * side];
        }
        return setMarquee({ group: d.group, rect: rectOf(d.anchor, b) });
      }
      case "moveMarquee": {
        const p = surf(scene, d.group, at, d.plane);
        if (!p) return;
        const dx = p[0] - d.start[0];
        const dy = p[1] - d.start[1];
        return setMarquee({ group: d.group, rect: [d.rect[0] + dx, d.rect[1] + dy, d.rect[2] + dx, d.rect[3] + dy] });
      }
      case "moveFloat": {
        // Onto a plane of another surface: it goes over, keeping its size on screen.
        const hit = hitPlane(scene, at[0], at[1]);
        if (hit && hit.plane.group !== d.op.group) {
          const f = scaleAt(scene, d.op.group, d.op.center[0], d.op.center[1]) / (surfaceScale(hit.plane, hit.x, hit.y) || 1);
          const moved = d.op.type === "paste" ? { ...d.op, group: hit.plane.group, center: [hit.x, hit.y] as [number, number], width: d.op.width * f, height: d.op.height * f } : { ...d.op, group: hit.plane.group, center: [hit.x, hit.y] as [number, number], scaleX: d.op.scaleX * f, scaleY: d.op.scaleY * f };
          d.op = moved;
          d.start = [hit.x, hit.y];
          d.plane = hit.plane.id;
          return put({ ...sRef.current, ops: sRef.current.ops.map((o) => (o.id === moved.id ? moved : o)) });
        }
        const p = surf(scene, d.op.group, at, d.plane);
        if (!p) return;
        let dx = p[0] - d.start[0];
        let dy = p[1] - d.start[1];
        if (shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        return patchOp(d.op.id, { center: [d.op.center[0] + dx, d.op.center[1] + dy] });
      }
      case "fillFrom": {
        const p = surf(scene, d.op.group, at, d.plane);
        if (!p) return;
        let dx = p[0] - d.start[0];
        let dy = p[1] - d.start[1];
        if (shift) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const r = d.op.srcRect;
        return patchOp(d.op.id, { srcRect: [r[0] + dx, r[1] + dy, r[2] + dx, r[3] + dy] });
      }
      case "scaleFloat": {
        const p = surf(scene, d.op.group, at);
        if (!p) return;
        const op = d.op;
        const w = op.type === "paste" ? op.width : Math.abs(op.srcRect[2] - op.srcRect[0]);
        const h = op.type === "paste" ? op.height : Math.abs(op.srcRect[3] - op.srcRect[1]);
        const a = (op.rotation * Math.PI) / 180;
        const ox = p[0] - op.center[0];
        const oy = p[1] - op.center[1];
        // The pointer in the selection's own frame; the side opposite the handle stays where it is.
        const lx = ox * Math.cos(a) + oy * Math.sin(a);
        const ly = -ox * Math.sin(a) + oy * Math.cos(a);
        const min = 2;
        let sx = op.scaleX;
        let sy = op.scaleY;
        if (d.hx) sx = Math.max(min, d.hx * (lx + (d.hx * w * op.scaleX) / 2)) / w;
        if (d.hy) sy = Math.max(min, d.hy * (ly + (d.hy * h * op.scaleY) / 2)) / h;
        if (shift && d.hx && d.hy) {
          const f = Math.max(sx / op.scaleX, sy / op.scaleY);
          sx = op.scaleX * f;
          sy = op.scaleY * f;
        }
        sx = Math.min(VP_LIMITS.scale.max, Math.max(VP_LIMITS.scale.min, sx));
        sy = Math.min(VP_LIMITS.scale.max, Math.max(VP_LIMITS.scale.min, sy));
        const cx = d.hx ? (d.hx * w * (sx - op.scaleX)) / 2 : 0;
        const cy = d.hy ? (d.hy * h * (sy - op.scaleY)) / 2 : 0;
        return patchOp(op.id, { scaleX: sx, scaleY: sy, center: [op.center[0] + cx * Math.cos(a) - cy * Math.sin(a), op.center[1] + cx * Math.sin(a) + cy * Math.cos(a)] });
      }
      case "rotateFloat": {
        const p = surf(scene, d.op.group, at);
        if (!p) return;
        let rotation = d.op.rotation + ((Math.atan2(p[1] - d.op.center[1], p[0] - d.op.center[0]) - d.start) * 180) / Math.PI;
        if (shift) rotation = Math.round(rotation / 15) * 15;
        rotation = ((((rotation + 180) % 360) + 360) % 360) - 180;
        return patchOp(d.op.id, { rotation: Math.round(rotation * 10) / 10 });
      }
      case "stroke": {
        const cur = liveRef.current;
        const p = surf(scene, d.group, at, d.plane);
        if (!cur || !p || cur.points.length >= VP_LIMITS.strokePoints * 2) return;
        const n = cur.points.length;
        if (Math.hypot(p[0] - cur.points[n - 2], p[1] - cur.points[n - 1]) < Math.max(0.5, cur.diameter * 0.08)) return;
        return setLive({ ...cur, points: [...cur.points, p[0], p[1]] });
      }
      case "measureNew": {
        const p = surf(scene, d.group, at, d.plane);
        if (p) setLiveMeasure((m) => (m ? { ...m, b: p } : m));
        return;
      }
      case "measureEnd": {
        const m = sRef.current.measures.find((x) => x.id === d.id);
        const p = m ? surf(scene, m.group, at, d.plane) : null;
        if (m && p) put({ ...sRef.current, measures: sRef.current.measures.map((x) => (x.id === d.id ? { ...x, [d.end]: p } : x)) });
        return;
      }
      case "eyedrop":
        return eyedrop(at);
    }
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.kind === "stroke") {
      const op = liveRef.current;
      setLive(null);
      liveRef.current = null;
      if (op) {
        const n = op.points.length;
        strokeEnd.current = { group: op.group, at: [op.points[n - 2], op.points[n - 1]] };
        addOp(op);
      }
    } else if (d.kind === "newMarquee") {
      const m = marqueeRef.current;
      if (m && (m.rect[2] - m.rect[0] < 1 || m.rect[3] - m.rect[1] < 1)) setMarquee(null);
    } else if (d.kind === "measureNew") {
      const m = liveMeasure;
      setLiveMeasure(null);
      if (m && Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]) > 1) {
        if (sRef.current.measures.length >= VP_LIMITS.measures) return setStatus(`A Vanishing Point holds up to ${VP_LIMITS.measures} measurements.`);
        const made: VpMeasure = { id: vpId("m"), ...m };
        change({ ...sRef.current, measures: [...sRef.current.measures, made] });
        setSelMeasure(made.id);
        if (!optRef.current.showMeasurements) setOpt({ showMeasurements: true });
      }
    } else if (d.kind === "tear") {
      const plane = sRef.current.planes.find((p) => p.id === d.id);
      // Barely pulled out: give it a size that can be seen and grabbed.
      if (plane && isChildPlane(plane) && plane.length < 12) {
        const parent = scene.byId.get(plane.parent);
        const side = parent ? Math.min(parent.rect[2] - parent.rect[0], parent.rect[3] - parent.rect[1]) : 80;
        put({ ...sRef.current, planes: sRef.current.planes.map((p) => (p.id === d.id ? { ...plane, length: Math.max(12, side / 2) } : p)) });
      }
    }
  };

  /* ---------- keys, copy and paste ---------- */

  const finish = () => {
    const cur = sRef.current;
    const used = new Set(cur.ops.flatMap((o) => (o.type === "paste" ? [o.image] : [])));
    onOk({ ...cur, images: cur.images.filter((i) => used.has(i.id)) });
  };
  const okRef = useRef(finish);
  okRef.current = finish;

  const deleteSelected = () => {
    if (creating.length) return setCreating(creating.slice(0, -1));
    if (floatRef.current) {
      const id = floatRef.current;
      setFloatId(null);
      return change({ ...sRef.current, ops: sRef.current.ops.filter((o) => o.id !== id) });
    }
    if (tool === "measure" && selMeasure) {
      change({ ...sRef.current, measures: sRef.current.measures.filter((m) => m.id !== selMeasure) });
      return setSelMeasure(null);
    }
    if ((tool === "editPlane" || tool === "createPlane") && selPlane) deletePlane(selPlane);
  };

  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    // The target may be the window itself, which is not an element.
    const t = e.target instanceof Element ? e.target : null;
    const tag = t?.tagName;
    const kind = t?.getAttribute("type");
    const typing = (tag === "INPUT" && kind !== "checkbox" && kind !== "range") || tag === "TEXTAREA" || tag === "SELECT";
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      if (creating.length) return setCreating([]);
      if (menuOpen) return setMenuOpen(false);
      onCancel();
      return;
    }
    if (e.key === "Enter" && tag !== "BUTTON" && tag !== "TEXTAREA") {
      e.preventDefault();
      okRef.current();
      return;
    }
    if (typing) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === "z" || k === "y") {
        e.preventDefault();
        step(k === "y" || e.shiftKey ? "redo" : "undo");
      } else if (k === "d") {
        e.preventDefault();
        deselect();
      } else if (k === "c") {
        if (marqueeRef.current) {
          e.preventDefault();
          copied.current = marqueeRef.current;
          setStatus("Copied the selection. Ctrl+V pastes it as a floating selection.");
        }
      } else if (k === "0") {
        e.preventDefault();
        setZoom("fit");
      } else if (k === "1") {
        e.preventDefault();
        setZoom(1);
      } else if (k === "=" || k === "+") {
        e.preventDefault();
        zoomBy(1);
      } else if (k === "-") {
        e.preventDefault();
        zoomBy(-1);
      }
      return;
    }
    if (e.altKey) return;
    if (e.key === " ") {
      e.preventDefault();
      return setSpaceDown(true);
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return deleteSelected();
    }
    if (e.key === "[" || e.key === "]") {
      const cur = optRef.current.diameter;
      const by = cur < 10 ? 1 : cur < 100 ? 5 : 25;
      return setOpt({ diameter: Math.min(VP_LIMITS.diameter.max, Math.max(VP_LIMITS.diameter.min, cur + (e.key === "]" ? by : -by))) });
    }
    if (k === "p") return setPreview((v) => !v);
    const hit = VP_TOOLS.find((d) => d.key.toLowerCase() === k);
    if (hit) setTool(hit.tool);
  };
  const pasteCopiedRef = useRef(pasteCopied);
  pasteCopiedRef.current = pasteCopied;
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    const onUp = (e: KeyboardEvent) => e.key === " " && setSpaceDown(false);
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.tagName === "INPUT" || el?.tagName === "TEXTAREA") return;
      const file = Array.from(e.clipboardData?.files ?? []).find(isImageFile);
      // The editor behind must not paste it as a layer as well.
      e.stopPropagation();
      e.preventDefault();
      if (file) void pasteRef.current(file);
      else if (!pasteCopiedRef.current()) setStatus("Nothing to paste: copy a picture, or a marquee here with Ctrl+C.");
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("paste", onPaste, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("paste", onPaste, true);
      previous?.focus?.();
    };
  }, []);

  /* ---------- export ---------- */

  const download = (data: BlobPart, name: string, type: string) => {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  /* ---------- layout ---------- */

  const def = vpToolDef(tool);
  const shownTool: VpTool = spaceDown ? "hand" : tool;
  const mod = typeof navigator !== "undefined" && navigator.platform?.includes("Mac") ? "⌘" : "Ctrl+";
  const zoomPct = layout ? Math.round(layout.scale * 100) : 100;
  const fileRef = useRef<HTMLInputElement>(null);
  const measure = s.measures.find((m) => m.id === selMeasure) ?? null;
  const measured = measure ? measureOf(measure, s.measureScale) : null;
  const anyBad = scene.planes.some((p) => p.status !== "ok");

  // The brush's outline, in perspective, under the pointer.
  const brushOutline = useMemo(() => {
    if (!pointer || (shownTool !== "stamp" && shownTool !== "brush")) return null;
    const hit = hitPlane(scene, pointer[0], pointer[1]);
    return hit ? surfaceCircle(scene, hit.plane.group, hit.x, hit.y, opt.diameter / 2, hit.plane) : null;
  }, [pointer, shownTool, scene, opt.diameter]);

  const setFloatOption = (patch: { feather?: number; opacity?: number; heal?: VpHeal }) => {
    setOpt(patch);
    if (floatOp) patchOp(floatOp.id, patch, true);
  };

  const options = (): ReactNode => {
    switch (tool) {
      case "editPlane":
      case "createPlane": {
        const child = selected && isChildPlane(selected) ? selected : null;
        return (
          <>
            <Opt label="Grid Size" value={s.gridSize} min={VP_LIMITS.gridSize.min} max={VP_LIMITS.gridSize.max} onChange={(gridSize) => put({ ...sRef.current, gridSize: Math.round(gridSize) })} />
            <Opt
              label="Angle"
              value={child?.angle ?? 90}
              min={VP_LIMITS.angle.min}
              max={VP_LIMITS.angle.max}
              suffix="°"
              disabled={!child}
              onChange={(angle) => child && put({ ...sRef.current, planes: sRef.current.planes.map((p) => (p.id === child.id ? ({ ...child, angle: Math.round(angle) } as VpChildPlane) : p)) })}
            />
            <Button variant="danger" disabled={!selected} onClick={() => selPlane && deletePlane(selPlane)} title="Delete the selected plane (Backspace)">
              Delete plane
            </Button>
            {selected3 && selected3.status !== "ok" && <span className="text-[11px] text-[var(--danger)]">{selected3.status === "approx" ? "Yellow: not a true rectangle in perspective — move a corner." : "Red: not a plane — uncross its corners."}</span>}
          </>
        );
      }
      case "marquee":
        return (
          <>
            <Opt label="Feather" value={floatOp ? floatOp.feather : opt.feather} min={VP_LIMITS.feather.min} max={VP_LIMITS.feather.max} onChange={(feather) => setFloatOption({ feather: Math.round(feather) })} />
            <Opt label="Opacity" value={floatOp ? floatOp.opacity : opt.opacity} min={0} max={100} suffix="%" onChange={(opacity) => setFloatOption({ opacity: Math.round(opacity) })} />
            <Pick label="Heal" value={floatOp ? floatOp.heal : opt.heal} options={VP_HEAL} onChange={(heal) => setFloatOption({ heal })} />
            <Pick
              label="Move Mode"
              value={opt.moveMode}
              options={[
                { value: "destination", label: "Destination" },
                { value: "source", label: "Source" },
              ]}
              onChange={(moveMode) => setOpt({ moveMode })}
            />
            <Button variant="ghost" disabled={!marquee && !floatOp} onClick={deselect} title={`Deselect (${mod}D)`}>
              Deselect
            </Button>
          </>
        );
      case "transform":
        return (
          <>
            <Check label="Flip" checked={!!floatOp?.flip} onChange={(flip) => floatOp && patchOp(floatOp.id, { flip }, true)} title="Mirror the floating selection left to right" />
            <Check label="Flop" checked={!!floatOp?.flop} onChange={(flop) => floatOp && patchOp(floatOp.id, { flop }, true)} title="Mirror the floating selection top to bottom" />
            {floatOp ? (
              <>
                <Opt label="W" value={floatOp.scaleX * 100} min={1} max={1000} suffix="%" onChange={(v) => patchOp(floatOp.id, { scaleX: v / 100 }, true)} />
                <Opt label="H" value={floatOp.scaleY * 100} min={1} max={1000} suffix="%" onChange={(v) => patchOp(floatOp.id, { scaleY: v / 100 }, true)} />
                <Opt label="Rotate" value={floatOp.rotation} min={-180} max={180} suffix="°" onChange={(rotation) => patchOp(floatOp.id, { rotation }, true)} />
              </>
            ) : (
              <span className="text-[11px] text-[var(--text-faint)]">Nothing is floating: Alt-drag a marquee, or paste a picture.</span>
            )}
          </>
        );
      case "stamp":
        return (
          <>
            <Opt label="Diameter" value={opt.diameter} min={VP_LIMITS.diameter.min} max={VP_LIMITS.diameter.max} onChange={(diameter) => setOpt({ diameter: Math.round(diameter) })} />
            <Opt label="Hardness" value={opt.hardness} min={0} max={100} onChange={(hardness) => setOpt({ hardness: Math.round(hardness) })} />
            <Opt label="Opacity" value={opt.stampOpacity} min={0} max={100} suffix="%" onChange={(stampOpacity) => setOpt({ stampOpacity: Math.round(stampOpacity) })} />
            <Pick label="Heal" value={opt.stampHeal} options={VP_HEAL} onChange={(stampHeal) => setOpt({ stampHeal })} />
            <Check label="Aligned" checked={opt.aligned} onChange={(v) => (setOpt({ aligned: v }), (aligned.current = null))} title="Each stroke carries on from where the last left off; off, every stroke starts again from the source point" />
            {!stampSource && <span className="text-[11px] text-[var(--text-faint)]">Alt-click a plane to set the source.</span>}
          </>
        );
      case "brush":
      case "eyedropper":
        return (
          <>
            {tool === "brush" && (
              <>
                <Opt label="Diameter" value={opt.diameter} min={VP_LIMITS.diameter.min} max={VP_LIMITS.diameter.max} onChange={(diameter) => setOpt({ diameter: Math.round(diameter) })} />
                <Opt label="Hardness" value={opt.hardness} min={0} max={100} onChange={(hardness) => setOpt({ hardness: Math.round(hardness) })} />
                <Opt label="Opacity" value={opt.brushOpacity} min={0} max={100} suffix="%" onChange={(brushOpacity) => setOpt({ brushOpacity: Math.round(brushOpacity) })} />
                <Pick label="Heal" value={opt.brushHeal} options={VP_HEAL} onChange={(brushHeal) => setOpt({ brushHeal })} />
              </>
            )}
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]">
              Brush Color
              <input type="color" aria-label="Brush Color" value={opt.brushColor} onChange={(e) => setOpt({ brushColor: e.target.value.toLowerCase() })} className="h-5 w-8" />
              <span className="tabular-nums text-[var(--text-faint)]">{opt.brushColor}</span>
            </label>
          </>
        );
      case "measure":
        return (
          <>
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]" title="Type the real length of the selected measurement: every measurement is scaled to it">
              Length
              <input
                type="number"
                aria-label="Length"
                min={0}
                step="any"
                disabled={!measure}
                value={measured ? Math.round(measured.length * 100) / 100 : ""}
                onChange={(e) => {
                  const v = e.target.valueAsNumber;
                  const raw = measure ? measureOf(measure).length : 0;
                  if (measure && Number.isFinite(v) && v > 0 && raw > 0) put({ ...sRef.current, measureScale: v / raw });
                }}
                className="w-20 rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 py-0.5 text-right text-[11px] tabular-nums"
              />
            </label>
            <span className="text-[11px] tabular-nums text-[var(--text-dim)]">Angle {measured ? `${measured.angle.toFixed(1)}°` : "—"}</span>
            <Button variant="ghost" disabled={s.measureScale === 1} onClick={() => put({ ...sRef.current, measureScale: 1 })} title="Measure in surface pixels again">
              Reset scale
            </Button>
            <Button variant="danger" disabled={!measure} onClick={deleteSelected}>
              Delete measurement
            </Button>
          </>
        );
      default:
        return <span className="text-[11px] text-[var(--text-faint)]">{def.description}</span>;
    }
  };

  return (
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label="Vanishing Point" tabIndex={-1} className="fixed inset-0 z-[70] flex flex-col bg-[var(--bg)] text-[var(--text)] outline-none">
      <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
        <h2 className="text-[13px] font-semibold">
          Vanishing Point <span className="font-normal text-[var(--text-dim)]">({def.label})</span>
        </h2>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-faint)]">{target}</span>
        <div className="relative">
          <Button variant="ghost" onClick={() => setMenuOpen((v) => !v)} title="Settings and commands for Vanishing Point">
            ☰ Menu
          </Button>
          {menuOpen && (
            <div role="menu" aria-label="Vanishing Point menu" className="absolute right-0 top-full z-10 mt-1 flex w-64 flex-col gap-2 rounded border border-[var(--border)] bg-[var(--surface)] p-3 shadow-xl">
              <Check label="Show Edges" checked={opt.showEdges} onChange={(showEdges) => setOpt({ showEdges })} title="The planes' outlines and grids, here in the workspace" />
              <Check label="Show Measurements" checked={opt.showMeasurements} onChange={(showMeasurements) => setOpt({ showMeasurements })} />
              <Check label="Render Grids" checked={s.renderGrids} onChange={(renderGrids) => change({ ...sRef.current, renderGrids })} title="Draw the planes' grids into the result" />
              <Check label="Render Measurements" checked={s.renderMeasurements} onChange={(renderMeasurements) => change({ ...sRef.current, renderMeasurements })} title="Draw the measurements into the result" />
              <div className="flex flex-wrap gap-1 border-t border-[var(--border)] pt-2">
                <Button onClick={() => fileRef.current?.click()} title={`A picture to lay on a plane (or ${mod}V)`}>
                  Paste picture…
                </Button>
                <Button disabled={!scene.planes.some((p) => p.status !== "invalid")} onClick={() => download(exportDxf(scene), "vanishing-point.dxf", "application/dxf")} title="The planes as 3D faces, for a CAD or 3D program">
                  Export DXF…
                </Button>
                <Button disabled={!scene.planes.some((p) => p.status !== "invalid")} onClick={() => download(export3ds(scene), "vanishing-point.3ds", "application/octet-stream")} title="The planes as 3D meshes with texture coordinates">
                  Export 3DS…
                </Button>
              </div>
              <div className="flex flex-wrap gap-1 border-t border-[var(--border)] pt-2">
                <Button
                  variant="danger"
                  disabled={!s.ops.length}
                  onClick={() => {
                    deselect();
                    change({ ...sRef.current, ops: [], images: [] });
                  }}
                  title="Take every stroke, moved selection and pasted picture away; the planes stay"
                >
                  Clear all edits ({s.ops.length})
                </Button>
              </div>
            </div>
          )}
        </div>
        <Button variant="ghost" onClick={() => step("undo")} disabled={!history.current.undo.length} title={`Undo (${mod}Z)`}>
          Undo
        </Button>
        <Button variant="ghost" onClick={() => step("redo")} disabled={!history.current.redo.length} title={`Redo (${mod}Shift+Z)`}>
          Redo
        </Button>
        <Check label="Preview (P)" checked={preview} onChange={setPreview} />
        <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]">
          Zoom
          <select aria-label="Zoom" value={zoom === "fit" ? "fit" : String(zoom)} onChange={(e) => setZoom(e.target.value === "fit" ? "fit" : Number(e.target.value))} className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[11px]">
            <option value="fit">Fit in View</option>
            {ZOOM_STEPS.map((z) => (
              <option key={z} value={z}>
                {z * 100} %
              </option>
            ))}
          </select>
          <span className="tabular-nums text-[var(--text-faint)]">{zoomPct} %</span>
        </label>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" onClick={() => okRef.current()}>
          OK
        </Button>
      </header>
      <div role="toolbar" aria-label={`${def.label} options`} className="flex min-h-[38px] flex-wrap items-center gap-x-4 gap-y-1 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-1.5">
        {options()}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        aria-label="Paste a picture file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          setMenuOpen(false);
          if (file) void pastePicture(file);
        }}
      />
      <div className="flex min-h-0 flex-1">
        <div role="toolbar" aria-label="Vanishing Point tools" aria-orientation="vertical" className="flex w-11 shrink-0 flex-col items-center gap-0.5 border-r border-[var(--border)] bg-[var(--surface)] py-2">
          {VP_TOOLS.map((t) => (
            <button
              key={t.tool}
              type="button"
              aria-label={t.label}
              aria-pressed={tool === t.tool}
              title={`${t.label} (${t.key})\n${t.description}`}
              onClick={() => setTool(t.tool)}
              className={`flex h-8 w-8 items-center justify-center rounded ${tool === t.tool ? "bg-[var(--accent-soft)] text-[var(--text)] ring-1 ring-[var(--accent)]" : "text-[var(--text-dim)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"}`}
            >
              <ToolGlyph tool={t.tool} />
            </button>
          ))}
        </div>
        <div ref={stageRef} className="relative flex min-w-0 flex-1 overflow-auto" style={{ background: "var(--canvas-bg)" }}>
          <div className="m-auto p-8">
            {sample && layout ? (
              <div
                ref={frameRef}
                role="img"
                aria-label="Vanishing Point preview"
                className="relative shrink-0 touch-none select-none shadow-xl"
                style={{ width: layout.dw, height: layout.dh, ...CHECKER, cursor: shownTool === "hand" ? "grab" : shownTool === "zoom" ? "zoom-in" : shownTool === "editPlane" ? "default" : "crosshair" }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onPointerLeave={() => setPointer(null)}
                onDoubleClick={(e) => {
                  // Double-click a plane with the Marquee: select all of it.
                  if (tool !== "marquee") return;
                  const at = toRef(e.clientX, e.clientY);
                  const hit = hitPlane(scene, at[0], at[1]);
                  if (hit) {
                    setFloatId(null);
                    setMarquee({ group: hit.plane.group, rect: hit.plane.rect });
                  }
                }}
              >
                <canvas ref={canvasRef} aria-hidden="true" width={sample.width} height={sample.height} style={{ position: "absolute", inset: 0, width: layout.dw, height: layout.dh, imageRendering: zoomPct > 150 ? "pixelated" : undefined }} />
                <Overlay
                  scene={scene}
                  settings={s}
                  scale={layout.k}
                  width={layout.dw}
                  height={layout.dh}
                  showEdges={opt.showEdges || tool === "editPlane" || tool === "createPlane"}
                  showMeasurements={opt.showMeasurements || tool === "measure"}
                  selectedPlane={selPlane}
                  editing={tool === "editPlane" || tool === "createPlane"}
                  creating={creating}
                  pointer={tool === "createPlane" ? pointer : null}
                  marquee={marquee}
                  floating={floatOp}
                  transforming={tool === "transform"}
                  selectedMeasure={selMeasure}
                  liveMeasure={liveMeasure}
                  stampSource={tool === "stamp" ? stampSource : null}
                  brush={brushOutline}
                />
              </div>
            ) : (
              <p className="px-6 text-center text-[11px] text-[var(--text-faint)]">Loading the layer… (or its pixels can't be read in this browser)</p>
            )}
          </div>
          <div role="status" className="pointer-events-none sticky bottom-2 left-3 self-end text-[10.5px] text-[var(--text-faint)]">
            {sample && !base
              ? "Preparing the layer…"
              : status ||
                (tool === "createPlane" && creating.length
                  ? `Corner ${creating.length + 1} of 4 — Backspace takes the last one back, Esc starts over.`
                  : !s.planes.length
                    ? "Start with the Create Plane tool: click the four corners of something flat and rectangular in the picture."
                    : anyBad && (tool === "editPlane" || tool === "createPlane")
                      ? "Blue planes are good. Yellow: the corners don't make a rectangle in perspective. Red: they cross over."
                      : def.description)}
          </div>
        </div>
      </div>
      <footer className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[10px] text-[var(--text-faint)]">
        <span>
          {s.planes.length} plane{s.planes.length === 1 ? "" : "s"} · {s.ops.length} edit{s.ops.length === 1 ? "" : "s"}
          {selected ? ` · selected: ${isRootPlane(selected) ? "a plane of its own" : `torn off, ${Math.round(selected.angle)}°`}${planeRoot(s.planes, selected.id) !== selected.id ? " (shares its surface)" : ""}` : ""}
        </span>
        <span className="ml-auto">
          Space: hand · [ ] diameter · {mod}D deselect · {mod}C/{mod}V copy, paste · Backspace delete · {mod}Z undo · P preview · Enter OK · Esc cancel
        </span>
      </footer>
    </div>
  );
};

export default VanishingPoint;
