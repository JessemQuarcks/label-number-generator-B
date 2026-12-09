/**
 * Filter ▸ Liquify: the workspace, laid out as in Photoshop — the tools down
 * the left, the picture in the middle, the Properties on the right (Brush
 * Tool Options, Face-Aware Liquify, Load Mesh Options, Mask Options, View
 * Options, Brush Reconstruct Options).
 *
 *  - Drag on the picture with a tool. Twirl, Pucker, Bloat, Reconstruct and
 *    Smooth also work while the pointer is held still. Alt switches a tool
 *    to its opposite; Shift-click joins the last point with a straight stroke.
 *  - Keys: W R E C S B O F D A H Z pick the tools, [ and ] size the brush
 *    (Shift for bigger steps), Space is the Hand, P the preview, Ctrl+Z /
 *    Ctrl+Shift+Z undo and redo, Ctrl+0 fits, Ctrl + / − zoom, Enter OK,
 *    Esc cancel.
 *
 * The preview is drawn right here, a brush dab at a time, with the same
 * code the filter worker runs for the result.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { FilterSettings, LiquifyBrush, LiquifyFace, LiquifyFaceAdjust, LiquifySettings, LiquifyTool } from "../types";
import type { Pixels } from "../lib/filters";
import { runFilters } from "../lib/filters/runner";
import { context2d } from "../lib/selection/pixels";
import type { LiquifyField } from "../lib/filters/liquify";
import {
  FACE_GROUPS,
  LIQUIFY_FACE_MAX,
  LIQUIFY_LIMITS,
  LIQUIFY_TOOLS,
  cloneField,
  defaultFaceAdjust,
  emptyField,
  faceAdjusted,
  faceFromBox,
  liquifyToolDef,
  meshFile,
  meshSize,
  packFreeze,
  packMesh,
  unpackFreeze,
  unpackMesh,
} from "../lib/filters/liquify";
import type { BrushAction, MaskOp, NodeRect } from "../lib/filters/liquifyEngine";
import { applyDab, applyStroke, combineFreeze, composeFields, faceField, maskOnGrid, reconstructField, unionRect, warpPixels } from "../lib/filters/liquifyEngine";
import { normalizeLiquifyMeshFile } from "../lib/liquifyStorage";
import { Button, ColorInput, Select, Slider } from "./controls";
import { FaceOverlay } from "./liquify/FaceOverlay";

/** A face a detector found: a box, and the features if it knows them (fractions of the picture). */
export interface DetectedFace {
  x: number;
  y: number;
  width: number;
  height: number;
  leftEye?: { x: number; y: number };
  rightEye?: { x: number; y: number };
  nose?: { x: number; y: number };
  mouth?: { x: number; y: number };
}

export interface LiquifyBackdrop {
  /** The other layers that can be shown behind or over the picture. */
  layers: { id: string; name: string }[];
  /** `use`: "all", or a layer's id. The layers, drawn over the layer's own box. */
  render: (use: string) => Promise<Pixels | null>;
}

export interface LiquifyProps {
  settings: LiquifySettings;
  /** Where it applies, for the subtitle. */
  target: string;
  /** The whole layer, shrunk to a size the workspace can warp quickly. Null while loading or where pixels can't be read. */
  sample: Pixels | null;
  /** Sample pixels per document pixel. */
  sampleScale?: number;
  /** Filters beneath this one, applied to the picture first. */
  below?: FilterSettings[];
  /** Mask Options' sources, as 0–255 masks the size of the sample (transparency comes from the sample itself). */
  maskSources?: { selection?: Uint8ClampedArray | null; layerMask?: Uint8ClampedArray | null };
  backdrop?: LiquifyBackdrop;
  /** Finds faces with the AI server, when it can. */
  detectFaces?: (img: Pixels) => Promise<DetectedFace[]>;
  /** The mesh of the last Liquify, for Load Last Mesh. */
  lastMesh?: Pick<LiquifySettings, "mesh" | "freeze" | "faces"> | null;
  onChange: (settings: LiquifySettings) => void;
  onOk: (settings: LiquifySettings) => void;
  onCancel: () => void;
}

const ZOOM_STEPS = [0.125, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8];
const UNDO_MAX = 40;
const TICK_MS = 45;

const CHECKER: React.CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
  backgroundColor: "#fff",
};

type MeshDensity = "small" | "medium" | "large";
type BackdropMode = "front" | "behind" | "blend";

interface ViewOptions {
  showImage: boolean;
  showMesh: boolean;
  meshSize: MeshDensity;
  meshColor: string;
  showMask: boolean;
  maskColor: string;
  showFaces: boolean;
  showBackdrop: boolean;
  backdropUse: string;
  backdropMode: BackdropMode;
  backdropOpacity: number;
}

/** View Options are the workspace's, not the filter's: they carry over to the next Liquify. */
let viewMemory: ViewOptions = {
  showImage: true,
  showMesh: false,
  meshSize: "medium",
  meshColor: "#9aa4b2",
  showMask: true,
  maskColor: "#ff3b30",
  showFaces: true,
  showBackdrop: false,
  backdropUse: "all",
  backdropMode: "behind",
  backdropOpacity: 50,
};

const MESH_STEP: Record<MeshDensity, number> = { small: 4, medium: 8, large: 16 };

const hexRgb = (hex: string): [number, number, number] => {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  const n = m ? parseInt(m[1], 16) : 0xff3b30;
  return [n >> 16, (n >> 8) & 255, n & 255];
};

/** What a tool does on this drag: Alt switches it to its opposite. */
const actionFor = (tool: LiquifyTool, alt: boolean): BrushAction | null => {
  switch (tool) {
    case "forwardWarp":
      return "forwardWarp";
    case "reconstruct":
      return "reconstruct";
    case "smooth":
      return "smooth";
    case "twirl":
      return alt ? "twirlCCW" : "twirlCW";
    case "pucker":
      return alt ? "bloat" : "pucker";
    case "bloat":
      return alt ? "pucker" : "bloat";
    case "pushLeft":
      return alt ? "pushRight" : "pushLeft";
    case "freeze":
      return alt ? "thaw" : "freeze";
    case "thaw":
      return alt ? "freeze" : "thaw";
    default:
      return null;
  }
};

const TIMED: BrushAction[] = ["twirlCW", "twirlCCW", "pucker", "bloat", "reconstruct", "smooth"];

const ToolGlyph = ({ tool }: { tool: LiquifyTool }) => {
  const paths: Record<LiquifyTool, ReactNode> = {
    forwardWarp: <path d="M3 13c1-5 3-8 7-9 M10 4l-3 .2 M10 4l-.6 3 M4 4.5h2 M3 7.5h1.5" />,
    reconstruct: <path d="M3.5 8a4.5 4.5 0 108-2.8 M11.5 2v3.2H8.3 M6 8h4 M8 6v4" />,
    smooth: <path d="M2 10c2-4 4-4 6 0s4 4 6 0 M2 6.5c2-2 4-2 6 0s4 2 6 0" />,
    twirl: <path d="M8 8a1.5 1.5 0 113 0 4 4 0 11-8 0 6 6 0 0110.5-4 M13.5 2v2.5H11" />,
    pucker: <path d="M2 2l3.5 3.5 M14 2l-3.5 3.5 M2 14l3.5-3.5 M14 14l-3.5-3.5 M5.5 3.5v2h-2 M10.5 3.5v2h2 M5.5 12.5v-2h-2 M10.5 12.5v-2h2" />,
    bloat: <path d="M6 6L2.5 2.5 M10 6l3.5-3.5 M6 10l-3.5 3.5 M10 10l3.5 3.5 M2.5 4.5v-2h2 M13.5 4.5v-2h-2 M2.5 11.5v2h2 M13.5 11.5v2h-2" />,
    pushLeft: <path d="M10.5 14V2 M7 8H2 M4 6L2 8l2 2 M13 4.5l-2.5-2.5L8 4.5" />,
    freeze: <path d="M8 2v12 M2.8 5l10.4 6 M13.2 5L2.8 11 M6.5 3l1.5 1.5L9.5 3 M6.5 13l1.5-1.5L9.5 13" />,
    thaw: <path d="M8 2v12 M2.8 5l10.4 6 M13.2 5L2.8 11 M2 14L14 2" />,
    face: <path d="M8 2a5 6 0 100 12A5 6 0 008 2z M6 7v.1 M10 7v.1 M6 10.5c1.2 1 2.8 1 4 0" />,
    hand: <path d="M5.5 8V4a1 1 0 012 0v3 M7.5 7V3a1 1 0 012 0v4 M9.5 7V4a1 1 0 012 0v5.5c0 3-1.5 4.5-4 4.5s-3.6-1.4-5-4.6c-.4-1 .9-1.6 1.5-.7L5.5 10" />,
    zoom: <path d="M7 2.5a4.5 4.5 0 100 9 4.5 4.5 0 000-9z M10.3 10.3l3.2 3.2 M5 7h4 M7 5v4" />,
  };
  return (
    <svg width={18} height={18} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[tool]}
    </svg>
  );
};

const Panel = ({ title, children, defaultOpen = true }: { title: string; children: ReactNode; defaultOpen?: boolean }) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section aria-label={title} className="border-b border-[var(--border)]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] font-semibold text-[var(--text)] hover:bg-[var(--surface-2)]"
      >
        <span aria-hidden="true" className="inline-block w-3 text-[var(--text-faint)]">
          {open ? "▾" : "▸"}
        </span>
        {title}
      </button>
      {open && <div className="flex flex-col gap-3 px-3 pb-3">{children}</div>}
    </section>
  );
};

const Check = ({ label, checked, onChange, disabled, title }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) => (
  <label className={`flex items-center gap-2 text-[11px] ${disabled ? "text-[var(--text-faint)]" : "text-[var(--text-dim)]"}`} title={title}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

interface Snapshot {
  field: LiquifyField;
  freeze: Float32Array;
  faces: LiquifyFace[];
}

type BrowserFaceDetector = { detect: (image: ImageBitmapSource) => Promise<{ boundingBox: DOMRectReadOnly; landmarks?: { type: string; locations: { x: number; y: number }[] }[] }[]> };

/** The browser's own face detector, where it has one (Chromium's Shape Detection). */
const browserFaceDetector = (): BrowserFaceDetector | null => {
  const Ctor = (globalThis as { FaceDetector?: new (o?: { fastMode?: boolean; maxDetectedFaces?: number }) => BrowserFaceDetector }).FaceDetector;
  if (!Ctor) return null;
  try {
    return new Ctor({ fastMode: false, maxDetectedFaces: LIQUIFY_FACE_MAX });
  } catch {
    return null;
  }
};

const LAST_MESH_KEY = "label-number-generator:liquify:last-mesh";

const readLastMesh = (): Pick<LiquifySettings, "mesh" | "freeze" | "faces"> | null => {
  try {
    const text = window.localStorage.getItem(LAST_MESH_KEY);
    return text ? normalizeLiquifyMeshFile(JSON.parse(text)) : null;
  } catch {
    return null;
  }
};

export const Liquify = ({ settings: initial, target, sample, sampleScale = 1, below, maskSources, backdrop, detectFaces, lastMesh, onChange, onOk, onCancel }: LiquifyProps) => {
  const [tool, setTool] = useState<LiquifyTool>("forwardWarp");
  const [brush, setBrushState] = useState<LiquifyBrush>(initial.brush);
  const brushRef = useRef(brush);
  brushRef.current = brush;
  const [faces, setFacesState] = useState<LiquifyFace[]>(initial.faces);
  const facesRef = useRef(faces);
  facesRef.current = faces;
  const [faceId, setFaceId] = useState<string | null>(initial.faces[0]?.id ?? null);
  const [placing, setPlacing] = useState(false);
  const [linked, setLinked] = useState(true);
  const [preview, setPreview] = useState(true);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const [view, setViewState] = useState<ViewOptions>(viewMemory);
  const viewRef = useRef(view);
  viewRef.current = view;
  const setView = (patch: Partial<ViewOptions>) => {
    viewMemory = { ...viewRef.current, ...patch };
    setViewState(viewMemory);
  };
  const [zoom, setZoom] = useState<number | "fit">("fit");
  const [status, setStatus] = useState("");
  const [, setRev] = useState(0);
  const bump = () => setRev((v) => v + 1);
  const [maskSource, setMaskSource] = useState<"selection" | "transparency" | "layerMask">("transparency");
  const [reconstructing, setReconstructing] = useState<{ amount: number; from: LiquifyField } | null>(null);
  const [spaceDown, setSpaceDown] = useState(false);
  const [detecting, setDetecting] = useState(false);

  const aspect = sample ? sample.width / Math.max(1, sample.height) : 1;
  /** Document pixels down the layer: what brush sizes are measured against. */
  const docHeight = sample ? sample.height / sampleScale : 1;

  /* ---------- the warp being worked on ---------- */

  const fieldRef = useRef<LiquifyField | null>(null);
  const freezeRef = useRef<Float32Array | null>(null);
  if (!fieldRef.current && (sample || initial.mesh)) {
    const stored = unpackMesh(initial.mesh);
    const size = stored ?? meshSize(aspect);
    fieldRef.current = stored ?? emptyField(size.cols, size.rows);
    const frozen = initial.freeze && initial.freeze.cols === size.cols && initial.freeze.rows === size.rows ? unpackFreeze(initial.freeze) : null;
    freezeRef.current = frozen ?? new Float32Array(size.cols * size.rows);
  }

  const settingsRef = useRef<LiquifySettings>(initial);
  const current = (): LiquifySettings => {
    const f = fieldRef.current;
    const fr = freezeRef.current;
    return {
      kind: "liquify",
      mesh: f ? packMesh(f) : initial.mesh,
      freeze: f && fr ? packFreeze(fr, f.cols, f.rows) : initial.freeze,
      faces: facesRef.current,
      brush: brushRef.current,
    };
  };
  const commit = () => {
    const s = current();
    settingsRef.current = s;
    onChange(s);
  };

  const setBrush = (patch: Partial<LiquifyBrush>) => {
    const next = { ...brushRef.current, ...patch };
    brushRef.current = next;
    setBrushState(next);
    const s = { ...settingsRef.current, brush: next };
    settingsRef.current = s;
    onChange(s);
  };

  /* ---------- undo ---------- */

  const history = useRef<{ undo: Snapshot[]; redo: Snapshot[] }>({ undo: [], redo: [] });
  const snapshot = (): Snapshot | null => {
    const f = fieldRef.current;
    const fr = freezeRef.current;
    return f && fr ? { field: cloneField(f), freeze: new Float32Array(fr), faces: facesRef.current } : null;
  };
  /** Call before changing anything: the state now becomes an undo step. */
  const checkpoint = () => {
    const snap = snapshot();
    if (!snap) return;
    const h = history.current;
    h.undo.push(snap);
    if (h.undo.length > UNDO_MAX) h.undo.shift();
    h.redo = [];
  };
  const restore = (snap: Snapshot) => {
    fieldRef.current = cloneField(snap.field);
    freezeRef.current = new Float32Array(snap.freeze);
    facesRef.current = snap.faces;
    setFacesState(snap.faces);
    if (!snap.faces.some((f) => f.id === faceId)) setFaceId(snap.faces[0]?.id ?? null);
    redrawAll();
    commit();
  };
  const step = (from: "undo" | "redo") => {
    const h = history.current;
    const snap = h[from].pop();
    const now = snapshot();
    if (!snap || !now) return;
    h[from === "undo" ? "redo" : "undo"].push(now);
    restore(snap);
  };

  /* ---------- the picture ---------- */

  // What Liquify works on: the layer with the filters beneath this one.
  const [base, setBase] = useState<Pixels | null>(null);
  useEffect(() => {
    setBase(null);
    if (!sample) return;
    let live = true;
    const stack = (below ?? []).map((b) => ({ settings: b, blendMode: "normal" as const, opacity: 100 }));
    const stop = new AbortController();
    void runFilters({ img: sample, stack, mask: null, pxScale: sampleScale }, { priority: "interactive", signal: stop.signal }).then(
      (px) => live && setBase(px),
      () => live && setBase(sample)
    );
    return () => {
      live = false;
      stop.abort();
    };
  }, [sample, sampleScale, below]);
  const baseRef = useRef<Pixels | null>(null);
  baseRef.current = base;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const maskRef = useRef<HTMLCanvasElement>(null);
  const meshRef = useRef<HTMLCanvasElement>(null);
  const out = useRef<{ px: Pixels; image: ImageData | null } | null>(null);
  const faceMesh = useRef<{ faces: LiquifyFace[]; field: LiquifyField | null } | null>(null);

  /** The brushes' mesh over the faces'. */
  const combined = (): LiquifyField | null => {
    const f = fieldRef.current;
    if (!f) return null;
    if (faceMesh.current?.faces !== facesRef.current) faceMesh.current = { faces: facesRef.current, field: faceField(facesRef.current, f.cols, f.rows, aspect) };
    return composeFields(f, faceMesh.current.field);
  };

  const drawPicture = (rect: NodeRect | null) => {
    const b = baseRef.current;
    const canvas = canvasRef.current;
    const f = fieldRef.current;
    if (!b || !f) return;
    if (!out.current || out.current.px.width !== b.width || out.current.px.height !== b.height) {
      const ctx = canvas ? context2d(canvas) : null;
      if (canvas && ctx) {
        canvas.width = b.width;
        canvas.height = b.height;
      }
      const image = ctx ? ctx.createImageData(b.width, b.height) : null;
      out.current = { px: { width: b.width, height: b.height, data: image ? image.data : new Uint8ClampedArray(b.data.length) }, image };
      rect = null;
    }
    const o = out.current;
    // A margin of one cell: the pixels between a changed node and its neighbours change too.
    const px: [number, number, number, number] = rect
      ? [
          Math.max(0, Math.floor(((rect[0] - 1) / (f.cols - 1)) * b.width) - 1),
          Math.max(0, Math.floor(((rect[1] - 1) / (f.rows - 1)) * b.height) - 1),
          Math.min(b.width, Math.ceil(((rect[2] + 1) / (f.cols - 1)) * b.width) + 1),
          Math.min(b.height, Math.ceil(((rect[3] + 1) / (f.rows - 1)) * b.height) + 1),
        ]
      : [0, 0, b.width, b.height];
    const field = previewRef.current ? combined() : null;
    if (field) warpPixels(b, field, 0, o.px, px);
    else o.px.data.set(b.data);
    const ctx = canvas ? context2d(canvas) : null;
    if (ctx && o.image) {
      if (field) ctx.putImageData(o.image, 0, 0, px[0], px[1], px[2] - px[0], px[3] - px[1]);
      else ctx.putImageData(o.image, 0, 0);
    }
  };

  const drawMask = () => {
    const canvas = maskRef.current;
    const f = fieldRef.current;
    const fr = freezeRef.current;
    if (!canvas || !f || !fr) return;
    const ctx = context2d(canvas);
    if (!ctx) return;
    if (canvas.width !== f.cols || canvas.height !== f.rows) {
      canvas.width = f.cols;
      canvas.height = f.rows;
    }
    const img = ctx.createImageData(f.cols, f.rows);
    const [r, g, b] = hexRgb(viewRef.current.maskColor);
    for (let i = 0; i < fr.length; i += 1) {
      img.data[i * 4] = r;
      img.data[i * 4 + 1] = g;
      img.data[i * 4 + 2] = b;
      img.data[i * 4 + 3] = fr[i] * 150;
    }
    ctx.putImageData(img, 0, 0);
  };

  const drawMesh = () => {
    const canvas = meshRef.current;
    const f = previewRef.current ? combined() : fieldRef.current;
    if (!canvas || !f) return;
    const ctx = context2d(canvas);
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!viewRef.current.showMesh) return;
    const stepN = MESH_STEP[viewRef.current.meshSize];
    ctx.strokeStyle = viewRef.current.meshColor;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.85;
    // The mesh says where each point of the result is fetched from; the grid shows the other way round —
    // where each point of the picture ends up. To a first order that is the node, less its offset: a
    // closer answer needs the warp inverted, which wanders where a strong warp folds the picture over.
    const at = new Float32Array(2);
    const place = (i: number, j: number) => {
      const k = j * f.cols + i;
      at[0] = i / (f.cols - 1) - f.dx[k];
      at[1] = j / (f.rows - 1) - f.dy[k];
    };
    ctx.beginPath();
    for (let j = 0; j < f.rows; j += stepN) {
      for (let i = 0; i < f.cols; i += 1) {
        place(i, j);
        if (i === 0) ctx.moveTo(at[0] * W, at[1] * H);
        else ctx.lineTo(at[0] * W, at[1] * H);
      }
    }
    for (let i = 0; i < f.cols; i += stepN) {
      for (let j = 0; j < f.rows; j += 1) {
        place(i, j);
        if (j === 0) ctx.moveTo(at[0] * W, at[1] * H);
        else ctx.lineTo(at[0] * W, at[1] * H);
      }
    }
    ctx.stroke();
  };

  const redrawAll = () => {
    drawPicture(null);
    drawMask();
    drawMesh();
    bump();
  };

  // One redraw a frame, of just what the dabs since the last one touched.
  const dirty = useRef<{ rect: NodeRect | null; mask: boolean; frame: number | null }>({ rect: null, mask: false, frame: null });
  const flush = () => {
    const d = dirty.current;
    d.frame = null;
    if (d.rect) drawPicture(d.rect);
    if (d.mask) drawMask();
    if (d.rect && viewRef.current.showMesh) drawMesh();
    d.rect = null;
    d.mask = false;
  };
  const invalidate = (rect: NodeRect | null, mask = false) => {
    const d = dirty.current;
    d.rect = unionRect(d.rect, rect);
    d.mask = d.mask || mask;
    if (d.frame === null) d.frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(flush) : (setTimeout(flush, 0) as unknown as number);
  };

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
    // Zoom is in document pixels: 100 % shows one document pixel per screen pixel.
    const docW = sample.width / sampleScale;
    const fit = Math.max(40, Math.min((stage.w - 48) / sample.width, (stage.h - 48) / sample.height, 4) * sample.width);
    const dw = zoom === "fit" ? fit : Math.max(8, docW * zoom);
    return { dw, dh: (dw * sample.height) / sample.width, scale: dw / docW, fitScale: fit / docW };
  }, [sample, sampleScale, stage, zoom]);

  useEffect(() => {
    redrawAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, preview, view.showMesh, view.meshSize, view.meshColor, view.maskColor, layout?.dw, layout?.dh, faces]);

  const zoomBy = (dir: 1 | -1) => {
    const cur = zoom === "fit" ? layout?.fitScale ?? 1 : zoom;
    const next = dir > 0 ? ZOOM_STEPS.find((z) => z > cur * 1.01) : [...ZOOM_STEPS].reverse().find((z) => z < cur * 0.99);
    if (next) setZoom(next);
  };

  /* ---------- the backdrop ---------- */

  const backdropRef = useRef<HTMLCanvasElement>(null);
  const [backdropOk, setBackdropOk] = useState(true);
  useEffect(() => {
    if (!view.showBackdrop || !backdrop) return;
    let live = true;
    void backdrop.render(view.backdropUse).then(
      (px) => {
        if (!live) return;
        setBackdropOk(!!px);
        const canvas = backdropRef.current;
        const ctx = canvas && px ? context2d(canvas) : null;
        if (!canvas || !px || !ctx) return;
        canvas.width = px.width;
        canvas.height = px.height;
        const img = ctx.createImageData(px.width, px.height);
        img.data.set(px.data);
        ctx.putImageData(img, 0, 0);
      },
      () => live && setBackdropOk(false)
    );
    return () => {
      live = false;
    };
  }, [view.showBackdrop, view.backdropUse, backdrop]);

  /* ---------- the brush on the picture ---------- */

  const toPoint = useCallback(
    (clientX: number, clientY: number) => {
      const r = frameRef.current?.getBoundingClientRect();
      const w = r && r.width > 0 ? r.width : layout?.dw ?? 1;
      const h = r && r.height > 0 ? r.height : layout?.dh ?? 1;
      return { x: (clientX - (r?.left ?? 0)) / w, y: (clientY - (r?.top ?? 0)) / h };
    },
    [layout?.dw, layout?.dh]
  );

  const stroke = useRef<{ action: BrushAction; at: { x: number; y: number }; pen: number; timer: number | null; moved: number } | null>(null);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);

  const dabBase = (action: BrushAction, pen: number) => {
    const b = brushRef.current;
    const timed = TIMED.includes(action);
    const pressure = (b.pressure / 100) * (b.stylusPressure ? pen : 1);
    return {
      action,
      radius: b.size / 2 / docHeight,
      density: b.density / 100,
      strength: timed ? pressure * (0.1 + (0.9 * b.rate) / 100) : pressure,
      pinEdges: b.pinEdges,
    };
  };

  const endStroke = () => {
    const s = stroke.current;
    if (!s) return;
    if (s.timer !== null) window.clearInterval(s.timer);
    stroke.current = null;
    lastPoint.current = s.at;
    if (dirty.current.frame !== null) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(dirty.current.frame);
      flush();
    }
    drawMesh();
    commit();
    bump();
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    // Back from a field of the options to the picture: the tools' keys work again.
    if (document.activeElement instanceof HTMLElement && document.activeElement !== rootRef.current && rootRef.current?.contains(document.activeElement)) rootRef.current.focus();
    const activeTool: LiquifyTool = spaceDown ? "hand" : tool;
    if (activeTool === "hand") {
      const el = stageRef.current;
      if (el) pan.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
      return;
    }
    if (activeTool === "zoom") {
      zoomBy(e.altKey ? -1 : 1);
      return;
    }
    const action = actionFor(activeTool, e.altKey);
    const f = fieldRef.current;
    const fr = freezeRef.current;
    if (!action || !f || !fr || !baseRef.current) return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    checkpoint();
    const at = toPoint(e.clientX, e.clientY);
    const pen = e.pointerType === "pen" && e.pressure > 0 ? e.pressure : 1;
    const masking = action === "freeze" || action === "thaw";
    const s = { action, at, pen, timer: null as number | null, moved: Date.now() };
    stroke.current = s;
    // Shift-click: a straight stroke from where the last one ended.
    if (e.shiftKey && lastPoint.current) invalidate(applyStroke(f, fr, dabBase(action, pen), lastPoint.current, at, aspect), masking);
    else if (action !== "forwardWarp" && action !== "pushLeft" && action !== "pushRight") invalidate(applyDab(f, fr, { ...dabBase(action, pen), x: at.x, y: at.y }, aspect), masking);
    if (TIMED.includes(action)) {
      s.timer = window.setInterval(() => {
        const cur = stroke.current;
        const field = fieldRef.current;
        if (!cur || !field) return;
        // Held still: keep working where the pointer is.
        if (Date.now() - cur.moved < TICK_MS) return;
        invalidate(applyDab(field, freezeRef.current, { ...dabBase(cur.action, cur.pen), x: cur.at.x, y: cur.at.y }, aspect));
      }, TICK_MS);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const at = toPoint(e.clientX, e.clientY);
    setCursor(at);
    if (pan.current) {
      const el = stageRef.current;
      if (el) {
        el.scrollLeft = pan.current.left - (e.clientX - pan.current.x);
        el.scrollTop = pan.current.top - (e.clientY - pan.current.y);
      }
      return;
    }
    const s = stroke.current;
    const f = fieldRef.current;
    if (!s || !f) return;
    if (e.pointerType === "pen" && e.pressure > 0) s.pen = e.pressure;
    const masking = s.action === "freeze" || s.action === "thaw";
    const base0 = dabBase(s.action, s.pen);
    // Along a drag the held-still tools lay lighter dabs: many of them overlap.
    const dab = TIMED.includes(s.action) ? { ...base0, strength: base0.strength * 0.4 } : base0;
    invalidate(applyStroke(f, freezeRef.current, dab, s.at, at, aspect), masking);
    s.at = at;
    s.moved = Date.now();
  };

  const onPointerUp = () => {
    pan.current = null;
    endStroke();
  };

  /* ---------- faces ---------- */

  const selFace = faces.find((f) => f.id === faceId) ?? null;
  const setFaces = (next: LiquifyFace[]) => {
    facesRef.current = next;
    setFacesState(next);
  };
  const patchFace = (id: string, patch: (f: LiquifyFace) => LiquifyFace, save = true) => {
    setFaces(facesRef.current.map((f) => (f.id === id ? patch(f) : f)));
    if (save) commit();
  };
  const slideAt = useRef(0);
  /** A slider: one undo step per drag. */
  const setAdjust = (keys: (keyof LiquifyFaceAdjust)[], value: number) => {
    if (!selFace) return;
    const now = Date.now();
    if (now - slideAt.current > 600) checkpoint();
    slideAt.current = now;
    patchFace(selFace.id, (f) => {
      const adjust = { ...f.adjust };
      for (const k of keys) adjust[k] = Math.round(value);
      return { ...f, adjust };
    });
  };
  const addFaces = (found: DetectedFace[]) => {
    const room = LIQUIFY_FACE_MAX - facesRef.current.length;
    const fresh = found.slice(0, Math.max(0, room)).map((d) => faceFromBox(d, d));
    if (!fresh.length) return 0;
    checkpoint();
    setFaces([...facesRef.current, ...fresh]);
    setFaceId(fresh[0].id);
    commit();
    return fresh.length;
  };
  const addFaceByHand = () => {
    const w = Math.min(0.5, 0.36 / Math.max(aspect, 0.2));
    if (addFaces([{ x: 0.5 - w / 2, y: 0.26, width: w, height: 0.48 }])) {
      setTool("face");
      setPlacing(true);
      setStatus("Face added. Drag the outline and the dots onto the face, then switch Place features off.");
    }
  };

  const detector = useMemo(() => browserFaceDetector(), []);
  const runDetection = async (quiet = false) => {
    const px = baseRef.current;
    if (!px || detecting) return;
    setDetecting(true);
    try {
      let found: DetectedFace[] = [];
      if (detector) {
        const canvas = document.createElement("canvas");
        canvas.width = px.width;
        canvas.height = px.height;
        const ctx = context2d(canvas);
        if (ctx) {
          const img = ctx.createImageData(px.width, px.height);
          img.data.set(px.data);
          ctx.putImageData(img, 0, 0);
          const hits = await detector.detect(canvas);
          found = hits.map((h) => {
            const mark = (type: string) => (h.landmarks ?? []).filter((l) => l.type === type).map((l) => ({ x: l.locations.reduce((n, p) => n + p.x, 0) / l.locations.length / px.width, y: l.locations.reduce((n, p) => n + p.y, 0) / l.locations.length / px.height }));
            const eyes = mark("eye").sort((a, b) => a.x - b.x);
            return {
              x: h.boundingBox.x / px.width,
              y: h.boundingBox.y / px.height,
              width: h.boundingBox.width / px.width,
              height: h.boundingBox.height / px.height,
              leftEye: eyes.length === 2 ? eyes[0] : undefined,
              rightEye: eyes.length === 2 ? eyes[1] : undefined,
              nose: mark("nose")[0],
              mouth: mark("mouth")[0],
            };
          });
        }
      }
      if (!found.length && detectFaces && !quiet) found = await detectFaces(px);
      // Not the ones already there.
      const known = facesRef.current;
      found = found.filter((d) => !known.some((k) => Math.abs(k.center.x - (d.x + d.width / 2)) < d.width / 2 && Math.abs(k.center.y - (d.y + d.height / 2)) < d.height / 2));
      const n = addFaces(found);
      if (!quiet) setStatus(n ? `Found ${n} face${n === 1 ? "" : "s"}. Check the features with Place features if a slider looks off.` : "No new faces found. Add one by hand and put it on the face.");
    } catch (error) {
      if (!quiet) setStatus(error instanceof Error ? error.message : "Couldn't look for faces.");
    } finally {
      setDetecting(false);
    }
  };
  // As Photoshop does, look for faces on opening — where the browser can, without asking anything of the AI server.
  const looked = useRef(false);
  useEffect(() => {
    if (!base || looked.current) return;
    looked.current = true;
    if (detector && !facesRef.current.length) void runDetection(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  /* ---------- meshes, masks, reconstruction ---------- */

  const loadMesh = (m: Pick<LiquifySettings, "mesh" | "freeze" | "faces"> | null, what: string) => {
    const f = fieldRef.current;
    if (!m || !f) return setStatus(`${what}: nothing to load.`);
    const mesh = unpackMesh(m.mesh);
    checkpoint();
    const size = mesh ?? f;
    fieldRef.current = mesh ?? emptyField(f.cols, f.rows);
    const frozen = m.freeze && m.freeze.cols === size.cols && m.freeze.rows === size.rows ? unpackFreeze(m.freeze) : null;
    freezeRef.current = frozen ?? new Float32Array(size.cols * size.rows);
    setFaces(m.faces);
    setFaceId(m.faces[0]?.id ?? null);
    redrawAll();
    commit();
    setStatus(`${what}: loaded.`);
  };
  const fileRef = useRef<HTMLInputElement>(null);
  const onMeshFile = async (file: File) => {
    try {
      const m = normalizeLiquifyMeshFile(JSON.parse(await file.text()));
      if (!m) return setStatus("That file isn't a Liquify mesh saved from here.");
      loadMesh(m, "Load Mesh");
    } catch {
      setStatus("That file isn't a Liquify mesh saved from here.");
    }
  };
  const saveMesh = () => {
    const blob = new Blob([meshFile(current())], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "liquify-mesh.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const last = useMemo(() => lastMesh ?? readLastMesh(), [lastMesh]);

  const setFreeze = (next: Float32Array) => {
    checkpoint();
    freezeRef.current = next;
    drawMask();
    commit();
    bump();
  };
  const sourceMask = (): Float32Array | null => {
    const f = fieldRef.current;
    const px = baseRef.current;
    if (!f || !px) return null;
    if (maskSource === "transparency") return maskOnGrid(px.data, px.width, px.height, f.cols, f.rows, 4, 3);
    const m = maskSource === "selection" ? maskSources?.selection : maskSources?.layerMask;
    return m && m.length === px.width * px.height ? maskOnGrid(m, px.width, px.height, f.cols, f.rows) : null;
  };
  const maskFrom = (op: MaskOp) => {
    const src = sourceMask();
    const fr = freezeRef.current;
    if (!src || !fr) return;
    setFreeze(combineFreeze(fr, src, op));
  };
  const sourceOk = maskSource === "transparency" ? !!base : maskSource === "selection" ? !!maskSources?.selection : !!maskSources?.layerMask;
  const anyFrozen = !!freezeRef.current?.some((v) => v > 0);
  const anyWarp = !!fieldRef.current && (fieldRef.current.dx.some((v) => v !== 0) || fieldRef.current.dy.some((v) => v !== 0));

  const reconstructTo = (amount: number, from: LiquifyField) => {
    const f = cloneField(from);
    reconstructField(f, freezeRef.current, amount / 100);
    fieldRef.current = f;
    redrawAll();
  };
  const restoreAll = () => {
    const f = fieldRef.current;
    if (!f) return;
    checkpoint();
    fieldRef.current = emptyField(f.cols, f.rows);
    redrawAll();
    commit();
  };

  /* ---------- keys ---------- */

  const finish = () => {
    endStroke();
    const s = current();
    try {
      if (s.mesh || s.faces.length) window.localStorage.setItem(LAST_MESH_KEY, meshFile(s));
    } catch {
      // No room to remember the mesh: Load Last Mesh just won't have it.
    }
    onOk(s);
  };
  const okRef = useRef(finish);
  okRef.current = finish;
  const sizeBy = (dir: 1 | -1, big: boolean) => {
    const cur = brushRef.current.size;
    const by = big ? 20 : cur < 10 ? 1 : cur < 100 ? 5 : cur < 500 ? 25 : 100;
    setBrush({ size: Math.min(LIQUIFY_LIMITS.size.max, Math.max(LIQUIFY_LIMITS.size.min, cur + dir * by)) });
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
      setSpaceDown(true);
      return;
    }
    if (e.key === "[" || e.key === "{") return sizeBy(-1, e.shiftKey);
    if (e.key === "]" || e.key === "}") return sizeBy(1, e.shiftKey);
    if (k === "p") return setPreview((v) => !v);
    const hit = LIQUIFY_TOOLS.find((d) => d.key.toLowerCase() === k);
    if (hit) setTool(hit.tool);
  };
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    const onUp = (e: KeyboardEvent) => e.key === " " && setSpaceDown(false);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onUp, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onUp, true);
      previous?.focus?.();
    };
  }, []);
  useEffect(
    () => () => {
      if (stroke.current?.timer != null) window.clearInterval(stroke.current.timer);
    },
    []
  );

  /* ---------- layout ---------- */

  const def = liquifyToolDef(tool);
  const shownTool: LiquifyTool = spaceDown ? "hand" : tool;
  const brushPx = layout ? brush.size * layout.scale : 0;
  const mod = typeof navigator !== "undefined" && navigator.platform?.includes("Mac") ? "⌘" : "Ctrl+";
  const zoomPct = layout ? Math.round(layout.scale * 100) : 100;
  const backdropShown = view.showBackdrop && !!backdrop && backdropOk;
  const pictureOpacity = !view.showImage ? 0 : backdropShown && view.backdropMode === "blend" ? 1 - view.backdropOpacity / 100 : 1;

  return (
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label="Liquify" tabIndex={-1} className="fixed inset-0 z-[70] flex flex-col bg-[var(--bg)] text-[var(--text)] outline-none">
      <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
        <h2 className="text-[13px] font-semibold">
          Liquify <span className="font-normal text-[var(--text-dim)]">({def.label})</span>
        </h2>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-faint)]">{target}</span>
        <Button variant="ghost" onClick={() => step("undo")} disabled={!history.current.undo.length} title={`Undo (${mod}Z)`}>
          Undo
        </Button>
        <Button variant="ghost" onClick={() => step("redo")} disabled={!history.current.redo.length} title={`Redo (${mod}Shift+Z)`}>
          Redo
        </Button>
        <Check label="Preview (P)" checked={preview} onChange={setPreview} />
        <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]">
          Zoom
          <select
            aria-label="Zoom"
            value={zoom === "fit" ? "fit" : String(zoom)}
            onChange={(e) => setZoom(e.target.value === "fit" ? "fit" : Number(e.target.value))}
            className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[11px]"
          >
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
      <div className="flex min-h-0 flex-1">
        {/* ---------- tools ---------- */}
        <div role="toolbar" aria-label="Liquify tools" aria-orientation="vertical" className="flex w-11 shrink-0 flex-col items-center gap-0.5 border-r border-[var(--border)] bg-[var(--surface)] py-2">
          {LIQUIFY_TOOLS.map((t) => (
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

        {/* ---------- the picture ---------- */}
        <div ref={stageRef} className="relative flex min-w-0 flex-1 overflow-auto" style={{ background: "var(--canvas-bg)" }}>
          <div className="m-auto p-6">
            {sample && layout ? (
              <div
                ref={frameRef}
                role="img"
                aria-label="Liquify preview"
                className="relative shrink-0 touch-none select-none shadow-xl"
                style={{ width: layout.dw, height: layout.dh, ...CHECKER, cursor: shownTool === "hand" ? "grab" : shownTool === "zoom" ? "zoom-in" : shownTool === "face" ? "default" : "none" }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                onPointerLeave={() => setCursor(null)}
              >
                {backdrop && (
                  <canvas
                    ref={backdropRef}
                    aria-hidden="true"
                    style={{
                      position: "absolute",
                      inset: 0,
                      width: layout.dw,
                      height: layout.dh,
                      display: backdropShown ? "block" : "none",
                      zIndex: view.backdropMode === "front" ? 2 : 0,
                      opacity: view.backdropMode === "blend" ? 1 : view.backdropOpacity / 100,
                      pointerEvents: "none",
                    }}
                  />
                )}
                <canvas
                  ref={canvasRef}
                  aria-hidden="true"
                  width={sample.width}
                  height={sample.height}
                  style={{ position: "absolute", inset: 0, width: layout.dw, height: layout.dh, zIndex: 1, opacity: pictureOpacity, imageRendering: zoomPct > 150 ? "pixelated" : undefined }}
                />
                <canvas
                  ref={maskRef}
                  aria-hidden="true"
                  style={{ position: "absolute", inset: 0, width: layout.dw, height: layout.dh, zIndex: 3, display: view.showMask ? "block" : "none", pointerEvents: "none" }}
                />
                <canvas
                  ref={meshRef}
                  aria-hidden="true"
                  width={Math.min(2400, Math.round(layout.dw))}
                  height={Math.min(2400, Math.round(layout.dh))}
                  style={{ position: "absolute", inset: 0, width: layout.dw, height: layout.dh, zIndex: 4, display: view.showMesh ? "block" : "none", pointerEvents: "none" }}
                />
                {(view.showFaces || shownTool === "face") && faces.length > 0 && (
                  <div className="absolute inset-0" style={{ zIndex: 5, pointerEvents: "none" }}>
                    <FaceOverlay
                      faces={faces}
                      selectedId={faceId}
                      width={layout.dw}
                      height={layout.dh}
                      aspect={aspect}
                      active={shownTool === "face"}
                      placing={placing}
                      linked={linked}
                      onSelect={setFaceId}
                      onBegin={checkpoint}
                      onChange={(face) => patchFace(face.id, () => face, false)}
                      onEnd={commit}
                      toPoint={toPoint}
                    />
                  </div>
                )}
                {cursor && liquifyToolDef(shownTool).brush && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute rounded-full"
                    style={{
                      zIndex: 6,
                      left: cursor.x * layout.dw - brushPx / 2,
                      top: cursor.y * layout.dh - brushPx / 2,
                      width: brushPx,
                      height: brushPx,
                      boxShadow: "0 0 0 1px rgba(255,255,255,.9), 0 0 0 2px rgba(0,0,0,.6)",
                    }}
                  >
                    <span className="absolute left-1/2 top-1/2 h-1 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow-[0_0_0_1px_rgba(0,0,0,.6)]" />
                  </div>
                )}
              </div>
            ) : (
              <p className="px-6 text-center text-[11px] text-[var(--text-faint)]">Loading the layer… (or its pixels can't be read in this browser)</p>
            )}
          </div>
          <div role="status" className="pointer-events-none sticky bottom-2 left-3 self-end text-[10.5px] text-[var(--text-faint)]">
            {sample && !base ? "Preparing the layer…" : status || def.description}
          </div>
        </div>

        {/* ---------- properties ---------- */}
        <aside className="flex w-72 shrink-0 flex-col overflow-y-auto border-l border-[var(--border)] bg-[var(--surface)]" aria-label="Liquify properties">
          <Panel title="Brush Tool Options">
            <Slider label="Size" value={brush.size} min={1} max={2000} suffix=" px" resetTo={100} onChange={(size) => setBrush({ size: Math.round(size) })} />
            <label className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-dim)]">
              Exact size (1–15000 px)
              <input
                type="number"
                aria-label="Brush size in pixels"
                min={LIQUIFY_LIMITS.size.min}
                max={LIQUIFY_LIMITS.size.max}
                value={brush.size}
                onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setBrush({ size: Math.round(Math.min(LIQUIFY_LIMITS.size.max, Math.max(LIQUIFY_LIMITS.size.min, e.target.valueAsNumber))) })}
                className="w-20 rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-right text-[11px] tabular-nums"
              />
            </label>
            <Slider label="Density" value={brush.density} min={0} max={100} resetTo={50} onChange={(density) => setBrush({ density: Math.round(density) })} />
            <Slider label="Pressure" value={brush.pressure} min={1} max={100} resetTo={100} onChange={(pressure) => setBrush({ pressure: Math.round(pressure) })} />
            <Slider label="Rate" value={brush.rate} min={0} max={100} resetTo={80} onChange={(rate) => setBrush({ rate: Math.round(rate) })} />
            <Check label="Stylus Pressure" checked={brush.stylusPressure} onChange={(stylusPressure) => setBrush({ stylusPressure })} title="A pen's pressure scales the brush's Pressure" />
            <Check label="Pin Edges" checked={brush.pinEdges} onChange={(pinEdges) => setBrush({ pinEdges })} title="The layer's edges stay put, so warping near them never pulls in transparency" />
          </Panel>

          <Panel title="Face-Aware Liquify">
            <div className="flex flex-wrap gap-1">
              {(detector || detectFaces) && (
                <Button onClick={() => void runDetection()} disabled={detecting || !base || faces.length >= LIQUIFY_FACE_MAX} title={detector ? "Look for faces in the picture" : "Look for faces with the AI server"}>
                  {detecting ? "Looking…" : "Detect faces"}
                </Button>
              )}
              <Button onClick={addFaceByHand} disabled={!base || faces.length >= LIQUIFY_FACE_MAX} title="Put a face outline on the picture to place by hand">
                Add face
              </Button>
            </div>
            {faces.length === 0 ? (
              <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                {detector || detectFaces
                  ? "No faces yet. Detect them, or add one and put its outline and dots on the face."
                  : "This browser can't find faces by itself and the AI server isn't running: add a face and put its outline and dots on the eyes, nose and mouth."}
              </p>
            ) : (
              <>
                <Select
                  label="Select Face"
                  value={selFace?.id ?? faces[0].id}
                  options={faces.map((f, i) => ({ value: f.id, label: `Face #${i + 1}${faceAdjusted(f) ? " •" : ""}` }))}
                  onChange={(id) => setFaceId(id)}
                />
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant="ghost"
                    disabled={!selFace || !faceAdjusted(selFace)}
                    onClick={() => {
                      if (!selFace) return;
                      checkpoint();
                      patchFace(selFace.id, (f) => ({ ...f, adjust: defaultFaceAdjust() }));
                    }}
                  >
                    Reset
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={!faces.some(faceAdjusted)}
                    onClick={() => {
                      checkpoint();
                      setFaces(facesRef.current.map((f) => ({ ...f, adjust: defaultFaceAdjust() })));
                      commit();
                    }}
                  >
                    All
                  </Button>
                  <Button
                    variant="danger"
                    disabled={!selFace}
                    onClick={() => {
                      if (!selFace) return;
                      checkpoint();
                      const next = facesRef.current.filter((f) => f.id !== selFace.id);
                      setFaces(next);
                      setFaceId(next[0]?.id ?? null);
                      commit();
                    }}
                  >
                    Remove face
                  </Button>
                </div>
                <Check label="Place features (drag the outline and dots)" checked={placing} onChange={(v) => (setPlacing(v), v && setTool("face"))} title="With the Face tool: move, size and turn the outline, and put the dots on the eyes, nose and mouth" />
                <Check label="Link the two eyes" checked={linked} onChange={setLinked} />
                {selFace &&
                  FACE_GROUPS.map((g) => (
                    <div key={g.group} role="group" aria-label={g.label} className="flex flex-col gap-2 border-t border-[var(--border)] pt-2">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">{g.label}</span>
                      {g.controls.map((c) =>
                        c.pair && !linked ? (
                          <div key={c.key} className="flex flex-col gap-2">
                            <Slider label={`${c.label} (left)`} value={selFace.adjust[c.key]} min={-100} max={100} resetTo={0} onChange={(v) => setAdjust([c.key], v)} />
                            <Slider label={`${c.label} (right)`} value={selFace.adjust[c.pair]} min={-100} max={100} resetTo={0} onChange={(v) => setAdjust([c.pair as keyof LiquifyFaceAdjust], v)} />
                          </div>
                        ) : (
                          <Slider key={c.key} label={c.label} value={selFace.adjust[c.key]} min={-100} max={100} resetTo={0} onChange={(v) => setAdjust(c.pair ? [c.key, c.pair] : [c.key], v)} />
                        )
                      )}
                    </div>
                  ))}
              </>
            )}
          </Panel>

          <Panel title="Load Mesh Options" defaultOpen={false}>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              aria-label="Load a Liquify mesh file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void onMeshFile(file);
              }}
            />
            <div className="flex flex-wrap gap-1">
              <Button onClick={() => fileRef.current?.click()} disabled={!fieldRef.current}>
                Load Mesh…
              </Button>
              <Button onClick={() => loadMesh(last, "Load Last Mesh")} disabled={!last || !fieldRef.current} title="The mesh of the last Liquify you applied">
                Load Last Mesh
              </Button>
              <Button onClick={saveMesh} disabled={!anyWarp && !anyFrozen && !faces.length}>
                Save Mesh…
              </Button>
            </div>
            <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">A mesh fits any layer: it is stretched to the layer it is loaded on.</p>
          </Panel>

          <Panel title="Mask Options" defaultOpen={false}>
            <Select
              label="From"
              value={maskSource}
              options={[
                { value: "transparency", label: "Transparency" },
                { value: "selection", label: maskSources?.selection ? "Selection" : "Selection (none)" },
                { value: "layerMask", label: maskSources?.layerMask ? "Layer Mask" : "Layer Mask (none)" },
              ]}
              onChange={setMaskSource}
            />
            <div className="flex flex-wrap gap-1" role="group" aria-label="Combine with the freeze mask">
              {(
                [
                  ["replace", "Replace", "The frozen area becomes the source"],
                  ["add", "Add", "Freeze the source as well"],
                  ["subtract", "Subtract", "Thaw the source"],
                  ["intersect", "Intersect", "Keep frozen only what is also in the source"],
                  ["invert", "Invert", "Flip the frozen area inside the source"],
                ] as const
              ).map(([op, label, hint]) => (
                <Button key={op} onClick={() => maskFrom(op)} disabled={!sourceOk} title={hint}>
                  {label}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap gap-1">
              <Button onClick={() => freezeRef.current && setFreeze(new Float32Array(freezeRef.current.length))} disabled={!anyFrozen}>
                None
              </Button>
              <Button onClick={() => freezeRef.current && setFreeze(new Float32Array(freezeRef.current.length).fill(1))} disabled={!freezeRef.current}>
                Mask All
              </Button>
              <Button onClick={() => freezeRef.current && setFreeze(freezeRef.current.map((v) => 1 - v))} disabled={!freezeRef.current}>
                Invert All
              </Button>
            </div>
          </Panel>

          <Panel title="View Options" defaultOpen={false}>
            <Check label="Show Image" checked={view.showImage} onChange={(showImage) => setView({ showImage })} />
            <Check label="Show Face Overlay" checked={view.showFaces} onChange={(showFaces) => setView({ showFaces })} />
            <Check label="Show Mesh" checked={view.showMesh} onChange={(showMesh) => setView({ showMesh })} />
            {view.showMesh && (
              <>
                <Select<MeshDensity>
                  label="Mesh Size"
                  value={view.meshSize}
                  options={[
                    { value: "small", label: "Small" },
                    { value: "medium", label: "Medium" },
                    { value: "large", label: "Large" },
                  ]}
                  onChange={(meshSize) => setView({ meshSize })}
                />
                <ColorInput label="Mesh Color" value={view.meshColor} onChange={(meshColor) => /^#[0-9a-f]{6}$/i.test(meshColor) && setView({ meshColor })} />
              </>
            )}
            <Check label="Show Mask" checked={view.showMask} onChange={(showMask) => setView({ showMask })} />
            {view.showMask && <ColorInput label="Mask Color" value={view.maskColor} onChange={(maskColor) => /^#[0-9a-f]{6}$/i.test(maskColor) && setView({ maskColor })} />}
            <Check
              label="Show Backdrop"
              checked={view.showBackdrop && !!backdrop}
              disabled={!backdrop}
              onChange={(showBackdrop) => setView({ showBackdrop })}
              title={backdrop ? "The design's other layers, to judge the warp against" : "Not for a layer that is turned, flipped or warped on the canvas, or an image fitted inside its frame"}
            />
            {view.showBackdrop && backdrop && (
              <>
                <Select label="Use" value={view.backdropUse} options={[{ value: "all", label: "All Layers" }, ...backdrop.layers.map((l) => ({ value: l.id, label: l.name }))]} onChange={(backdropUse) => setView({ backdropUse })} />
                <Select<BackdropMode>
                  label="Mode"
                  value={view.backdropMode}
                  options={[
                    { value: "front", label: "In Front" },
                    { value: "behind", label: "Behind" },
                    { value: "blend", label: "Blend" },
                  ]}
                  onChange={(backdropMode) => setView({ backdropMode })}
                />
                <Slider label="Opacity" value={view.backdropOpacity} min={0} max={100} suffix=" %" resetTo={50} onChange={(backdropOpacity) => setView({ backdropOpacity: Math.round(backdropOpacity) })} />
                {!backdropOk && <p className="text-[10.5px] text-[var(--text-faint)]">The other layers can't be drawn in this browser.</p>}
              </>
            )}
          </Panel>

          <Panel title="Brush Reconstruct Options">
            {reconstructing ? (
              <div role="group" aria-label="Revert Reconstruction" className="flex flex-col gap-2">
                <Slider
                  label="Amount"
                  value={reconstructing.amount}
                  min={0}
                  max={100}
                  onChange={(amount) => {
                    setReconstructing({ ...reconstructing, amount: Math.round(amount) });
                    reconstructTo(100 - amount, reconstructing.from);
                  }}
                />
                <p className="text-[10.5px] text-[var(--text-faint)]">100 keeps the distortion as it is, 0 takes all of it away (frozen areas stay).</p>
                <div className="flex gap-1">
                  <Button
                    variant="primary"
                    onClick={() => {
                      setReconstructing(null);
                      commit();
                    }}
                  >
                    Apply
                  </Button>
                  <Button
                    onClick={() => {
                      fieldRef.current = reconstructing.from;
                      history.current.undo.pop();
                      setReconstructing(null);
                      redrawAll();
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-1">
                <Button
                  disabled={!anyWarp}
                  onClick={() => {
                    const f = fieldRef.current;
                    if (!f) return;
                    checkpoint();
                    setReconstructing({ amount: 100, from: cloneField(f) });
                  }}
                >
                  Reconstruct…
                </Button>
                <Button onClick={restoreAll} disabled={!anyWarp} title="Take every brush distortion away, frozen areas too">
                  Restore All
                </Button>
              </div>
            )}
          </Panel>
          <p className="px-3 py-2 text-[10px] leading-relaxed text-[var(--text-faint)]">
            Alt: a tool's opposite · Shift-click: straight stroke · [ ] brush size · Space: hand · {mod}Z undo · P preview · Enter OK · Esc cancel
          </p>
        </aside>
      </div>
    </div>
  );
};

export default Liquify;
