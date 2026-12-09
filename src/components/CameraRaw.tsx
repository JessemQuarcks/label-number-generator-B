/**
 * Filter ▸ Camera Raw Filter: the workspace. The layer fills the window,
 * with the histogram and panels on the right and the tool strip beside
 * them, as in Photoshop:
 *
 *  - Edit: Profile, Basic, Curve, Color Mixer, Point Color, Color Grading,
 *    Detail, Optics, Geometry, Effects and Calibration. Each panel has a
 *    changed dot, a reset and an eye that hides it while held.
 *  - Masking: AI masks (with the AI server), Brush, Linear and Radial
 *    Gradients, Color and Luminance Range, each with its local sliders.
 *  - Remove / Heal, Red Eye, Lens Blur and Presets.
 *  - Zoom (Z, Ctrl/⌘ + / −, Ctrl+wheel), Hand (H, or hold Space), the
 *    Color Sampler (S), Before/After (Y cycles, Q swaps, P preview),
 *    clipping warnings (U, O), Ctrl/⌘+Z undo, Enter OK, Esc cancel.
 *
 * The preview renders in the filter worker — at draft size while
 * something is being dragged, in full when it's let go. Overlays and the
 * histogram are worked out afterwards, on the small picture.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { CameraRawMaskComponent, CameraRawMaskKind, CameraRawSettings, FilterSettings, GalleryPoint } from "../types";
import type { Pixels } from "../lib/filters/noise";
import { fitPixels } from "../lib/filters/blur";
import { CAMERA_RAW_LIMITS, CAMERA_RAW_MASK_KINDS, applyPreset, crId, defaultCameraRaw, isIdentity, newEye, newHealSpot, newMask, newMaskComponent, rasterFromMask, resetPanel } from "../lib/filters/cameraRaw";
import { cameraRawHistogram, computeUpright, sourcePoint, depthAt, estimateDepth, findHealSource, geometryOnly, maskCoverage, whiteBalanceFrom } from "../lib/filters/cameraRawRender";
import type { CameraRawAi, CameraRawPanel, CameraRawPresetPatch } from "../lib/filters/cameraRaw";
import type { CameraRawHistogram } from "../lib/filters/cameraRawRender";
import { runFilters } from "../lib/filters/runner";
import { context2d } from "../lib/selection/pixels";
import { Button, ToolButton } from "./controls";
import type { PanelCtx } from "./cameraRaw/context";
import { BasicPanel, CurvePanel, GradingPanel, MixerPanel, PointColorPanel, ProfilePanel } from "./cameraRaw/EditPanels";
import { CalibrationPanel, DetailPanel, EffectsPanel, GeometryPanel, OpticsPanel } from "./cameraRaw/MorePanels";
import { Histogram } from "./cameraRaw/Histogram";
import { MaskingPanel } from "./cameraRaw/MaskingPanel";
import type { BrushSettings, MaskOverlaySettings } from "./cameraRaw/MaskingPanel";
import { CanvasOverlay } from "./cameraRaw/Overlay";
import type { Pt } from "./cameraRaw/Overlay";
import { HealPanel, LensBlurPanel, PresetsPanel, RedEyePanel } from "./cameraRaw/ToolPanels";
import type { AppliedPreset, HealDefaults } from "./cameraRaw/ToolPanels";
import { clipOverlay, depthOverlay, luminanceMapOverlay, pointColorOverlay, sharpenMaskOverlay, spotsOverlay, tintOverlay } from "./cameraRaw/overlays";
import type { Overlay } from "./cameraRaw/overlays";
import type { BeforeAfter, Edit, Picker, S, Tool, View } from "./cameraRaw/util";
import { bandWeights, clamp, GREEN_HUES, hexToRgb, hueToScale, isMac, luma, pixelAt, pixelExact, PURPLE_HUES, regionOf, rgbToHsl, toBox } from "./cameraRaw/util";

/** The draft preview, used while dragging: small enough to render in a frame or two. */
const DRAFT_MAX = 360;
const SAMPLERS_MAX = 9;
const ZOOM_STEPS = [6.25, 8.33, 12.5, 16.67, 25, 33.33, 50, 66.67, 100, 200, 300, 400, 800, 1600];
const LAYOUTS: BeforeAfter[] = ["single", "sideBySide", "topBottom", "split"];
const LAYOUT_LABEL: Record<BeforeAfter, string> = { single: "After only", sideBySide: "Before / After side by side", topBottom: "Before / After top and bottom", split: "Before / After split" };

export interface CameraRawProps {
  settings: CameraRawSettings;
  /** Where it applies, for the subtitle. */
  target: string;
  /** The whole layer, shrunk for the workspace (≤ ~1100 px). Null while loading or if pixels can't be read. */
  sample: Pixels | null;
  /** Sample pixels per document pixel. */
  sampleScale?: number;
  /** Filters beneath this one, applied to the picture first. */
  below?: FilterSettings[];
  /** AI masks (Subject, Sky, Background, People, Objects). Absent or available=false when the AI server is offline. */
  ai?: CameraRawAi;
  onChange: (settings: CameraRawSettings) => void;
  onOk: (settings: CameraRawSettings) => void;
  onCancel: () => void;
}

interface Base {
  px: Pixels;
  scale: number;
}

interface Drag {
  move: (p: Pt, start: Pt, mods: { shift: boolean; alt: boolean; clientX: number; clientY: number }) => void;
  end?: () => void;
  start: Pt;
  /** The settings before the drag, to put back if it is cancelled (Esc). */
  before: S;
}

const PANELS: { id: CameraRawPanel; Comp: (p: { ctx: PanelCtx; open: boolean; onToggle: () => void }) => JSX.Element }[] = [
  { id: "profile", Comp: ProfilePanel },
  { id: "basic", Comp: BasicPanel },
  { id: "curve", Comp: CurvePanel },
  { id: "detail", Comp: DetailPanel },
  { id: "mixer", Comp: MixerPanel },
  { id: "pointColor", Comp: PointColorPanel },
  { id: "grading", Comp: GradingPanel },
  { id: "optics", Comp: OpticsPanel },
  { id: "geometry", Comp: GeometryPanel },
  { id: "effects", Comp: EffectsPanel },
  { id: "calibration", Comp: CalibrationPanel },
];

const geometryIsIdentity = (s: S) => {
  const g = s.geometry;
  return !g.uprightMatrix && !g.vertical && !g.horizontal && !g.rotate && !g.aspect && g.scale === 100 && !g.offsetX && !g.offsetY && !s.optics.distortion;
};

const drawPixels = (canvas: HTMLCanvasElement | null, px: Pixels | Overlay | null) => {
  if (!canvas || !px) return;
  if (canvas.width !== px.width) canvas.width = px.width;
  if (canvas.height !== px.height) canvas.height = px.height;
  const ctx = context2d(canvas);
  if (!ctx) return;
  const data = ctx.createImageData(px.width, px.height);
  data.data.set(px.data);
  ctx.putImageData(data, 0, 0);
};

/* ---------- tool strip icons ---------- */

const Icon = ({ d, fill = false }: { d: string; fill?: boolean }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path d={d} fill={fill ? "currentColor" : "none"} stroke={fill ? "none" : "currentColor"} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const ICONS: Record<Tool, ReactNode> = {
  edit: <Icon d="M2 4h8M12 4h2M2 8h3M7 8h7M2 12h6M10 12h4M10 2.5v3M5 6.5v3M8 10.5v3" />,
  masking: <Icon d="M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13ZM8 1.5v13" />,
  heal: <Icon d="M3 13 11 5l2 2-8 8H3v-2ZM10 3l3 3M2 2l2 2M5 1v2M1 5h2" />,
  redEye: <Icon d="M1.5 8c1.8-3 4-4.5 6.5-4.5S12.7 5 14.5 8c-1.8 3-4 4.5-6.5 4.5S3.3 11 1.5 8ZM8 6a2 2 0 1 0 0 4a2 2 0 0 0 0-4Z" />,
  lensBlur: <Icon d="M8 1.5a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13ZM8 5a3 3 0 1 0 0 6a3 3 0 0 0 0-6Z" />,
  presets: <Icon d="M3 2h10v12H3ZM5.5 5h5M5.5 8h5M5.5 11h3" />,
  zoom: <Icon d="M7 2a5 5 0 1 0 0 10A5 5 0 0 0 7 2ZM10.5 10.5 14 14M5 7h4M7 5v4" />,
  hand: <Icon d="M5 8V3.5a1 1 0 0 1 2 0V7M7 7V2.5a1 1 0 0 1 2 0V7M9 7V3.5a1 1 0 0 1 2 0V8M11 8V5.5a1 1 0 0 1 2 0V10c0 2.5-2 4.5-4.5 4.5S4 13 3 11L2 8.5a1 1 0 0 1 1.8-.9L5 9.5" />,
  sampler: <Icon d="M11 1.5 14.5 5l-2 2-1-1L5 12.5 2 14l1.5-3L10 4.5l-1-1 2-2ZM11.5 12.5h3M13 11v3" />,
};

const TOOLS: { tool: Tool; label: string }[] = [
  { tool: "edit", label: "Edit (E)" },
  { tool: "masking", label: "Masking (M)" },
  { tool: "heal", label: "Remove (B)" },
  { tool: "redEye", label: "Red Eye (Shift+E)" },
  { tool: "lensBlur", label: "Lens Blur" },
  { tool: "presets", label: "Presets (Shift+P)" },
];
const VIEW_TOOLS: { tool: Tool; label: string }[] = [
  { tool: "zoom", label: "Zoom (Z)" },
  { tool: "hand", label: "Hand (H)" },
  { tool: "sampler", label: "Color Sampler (S)" },
];

/* -------------------------------------------------------------------------
 * The workspace
 * ---------------------------------------------------------------------- */

export const CameraRaw = ({ settings: initial, target, sample, sampleScale = 1, below, ai, onChange, onOk, onCancel }: CameraRawProps) => {
  const [s, setS] = useState<S>(initial);
  const sRef = useRef(s);
  sRef.current = s;
  const history = useRef<{ past: S[]; future: S[]; at: number }>({ past: [], future: [], at: 0 });
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  /* ---------- changing settings ---------- */

  /** Record a step to go back to (Ctrl+Z). Changes within half a second (a slider drag) are one step. */
  const remember = (prev: S, coalesce: boolean) => {
    const h = history.current;
    const now = Date.now();
    h.future = [];
    if (coalesce && now - h.at < 500 && h.past.length) {
      h.at = now;
      return;
    }
    h.past.push(prev);
    if (h.past.length > 100) h.past.shift();
    h.at = coalesce ? now : 0;
  };
  const commit = (next: S) => {
    sRef.current = next;
    setS(next);
    onChangeRef.current(next);
  };
  const edit: Edit = (fn, mode = "coalesce") => {
    const cur = sRef.current;
    const next = fn(cur);
    if (next === cur) return;
    if (mode !== "live") remember(cur, mode === "coalesce");
    commit(next);
  };
  const undo = () => {
    const h = history.current;
    const prev = h.past.pop();
    if (!prev) return;
    h.future.push(sRef.current);
    h.at = 0;
    commit(prev);
  };
  const redo = () => {
    const h = history.current;
    const next = h.future.pop();
    if (!next) return;
    h.past.push(sRef.current);
    h.at = 0;
    commit(next);
  };

  /* ---------- workspace state ---------- */

  const [tool, setToolState] = useState<Tool>("edit");
  const [picker, setPicker] = useState<Picker | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({ profile: true, basic: true });
  const [held, setHeld] = useState<CameraRawPanel | null>(null);
  const [hoverPreset, setHoverPreset] = useState<CameraRawPresetPatch | null>(null);
  const [applied, setApplied] = useState<AppliedPreset | null>(null);
  const [preview, setPreview] = useState(true);
  const [layout, setLayout] = useState<BeforeAfter>("single");
  const [beforeS, setBeforeS] = useState<S>(initial);
  const [zoom, setZoom] = useState<number | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [warnShadows, setWarnShadows] = useState(false);
  const [warnHighlights, setWarnHighlights] = useState(false);
  const [hist, setHist] = useState<CameraRawHistogram | null>(null);
  const [readout, setReadout] = useState<{ r: number; g: number; b: number } | null>(null);
  const [samplers, setSamplers] = useState<GalleryPoint[]>([]);
  const [selMask, setSelMask] = useState<string | null>(null);
  const [selComp, setSelComp] = useState<string | null>(null);
  const [adding, setAdding] = useState<CameraRawMaskComponent["mode"] | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [brush, setBrush] = useState<BrushSettings>({ size: 0.05, feather: 50, flow: 100, density: 100, erase: false });
  const [maskOverlay, setMaskOverlay] = useState<MaskOverlaySettings>({ show: true, color: "#ff3b30", opacity: 50 });
  const [lumMap, setLumMap] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [healDefaults, setHealDefaults] = useState<HealDefaults>({ mode: "remove", size: 0.03, feather: 50, opacity: 100 });
  const [selSpot, setSelSpot] = useState<string | null>(null);
  const [visualizeSpots, setVisualizeSpots] = useState(false);
  const [showSpots, setShowSpots] = useState(true);
  const [eyeType, setEyeType] = useState<"red" | "pet">("red");
  const [selEye, setSelEye] = useState<string | null>(null);
  const [visualizeDepth, setVisualizeDepth] = useState(false);
  const [pointSel, setPointSel] = useState<string | null>(null);
  const [visualizeRange, setVisualizeRange] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [activeSlider, setActiveSlider] = useState<string | null>(null);
  const [alt, setAlt] = useState(false);
  const [space, setSpace] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  /** How far along the render in the worker is, in whole percent — null until it says. */
  const [progress, setProgress] = useState<number | null>(null);
  const onProgress = useCallback((fraction: number) => setProgress(Math.round(fraction * 100)), []);
  const [status, setStatus] = useState("");
  const [hover, setHover] = useState<Pt | null>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [line, setLine] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const drag = useRef<Drag | null>(null);

  const notify = useCallback((text: string) => setStatus(text), []);
  useEffect(() => {
    if (!status) return;
    const t = window.setTimeout(() => setStatus(""), 4000);
    return () => window.clearTimeout(t);
  }, [status]);

  const setTool = (t: Tool) => {
    setToolState(t);
    setPicker(null);
    setPending(null);
    setAdding(null);
    setBox(null);
    setLine(null);
    setHoverPreset(null);
  };
  const togglePicker = (p: Picker) => setPicker((cur) => (cur && cur.kind === p.kind && JSON.stringify(cur) === JSON.stringify(p) ? null : p));

  /* ---------- the pictures ---------- */

  // What Camera Raw works on: the layer with the filters beneath this one, at full and draft size.
  const [bases, setBases] = useState<{ full: Base; draft: Base } | null>(null);
  useEffect(() => {
    setBases(null);
    if (!sample) return;
    let live = true;
    // Ahead of background work in the worker pool, and dropped if the workspace closes first.
    const stop = new AbortController();
    const lane = { priority: "interactive" as const, signal: stop.signal };
    const stack = (below ?? []).map((b) => ({ settings: b, blendMode: "normal" as const, opacity: 100 }));
    const small = fitPixels(sample, DRAFT_MAX);
    void Promise.all([
      runFilters({ img: sample, stack, mask: null, pxScale: sampleScale }, lane),
      small.scale < 1 ? runFilters({ img: small.img, stack, mask: null, pxScale: sampleScale * small.scale }, lane) : null,
    ]).then(
      ([full, draft]) => {
        if (!live) return;
        setBases({ full: { px: full, scale: sampleScale }, draft: draft ? { px: draft, scale: sampleScale * small.scale } : { px: full, scale: sampleScale } });
      },
      () => {}
    );
    return () => {
      live = false;
      stop.abort();
    };
  }, [sample, sampleScale, below]);

  // The draft picture as the pins see it (after Geometry): for sampling colours and the overlays.
  const geoKey = JSON.stringify([s.geometry, s.optics.distortion]);
  const geoDraft = useMemo(() => {
    if (!bases) return null;
    const cur = sRef.current;
    if (geometryIsIdentity(cur)) return bases.draft.px;
    try {
      return geometryOnly(bases.draft.px, cur) ?? bases.draft.px;
    } catch {
      return bases.draft.px;
    }
    // geoKey stands for the geometry the picture depends on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bases, geoKey]);
  const analysis = () => bases?.draft.px ?? null;
  const sampleBase = () => geoDraft ?? bases?.draft.px ?? sample;
  /** What goes to the AI server: the full picture where there is no geometry to apply, else the draft. */
  const aiBase = () => (bases ? (geometryIsIdentity(sRef.current) ? bases.full.px : geoDraft) : sample);

  // What the preview shows: the settings, or a panel hidden by its eye, or a preset being hovered.
  const shown = useMemo(() => {
    let v = s;
    if (held) v = resetPanel(v, held);
    if (hoverPreset) v = applyPreset(v, hoverPreset, 100);
    return v;
  }, [s, held, hoverPreset]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const beforeRef = useRef<HTMLCanvasElement>(null);
  const clipRef = useRef<HTMLCanvasElement>(null);
  const infoRef = useRef<HTMLCanvasElement>(null);
  const outRef = useRef<Pixels | null>(null);
  const [outTick, setOutTick] = useState(0);

  const showOut = useCallback((px: Pixels) => {
    outRef.current = px;
    drawPixels(canvasRef.current, px);
    setOutTick((t) => t + 1);
  }, []);

  // One render at a time: while one runs, only the newest settings wait for it.
  const queue = useRef<{ running: boolean; next: (() => Promise<void>) | null }>({ running: false, next: null });
  const schedule = useCallback((job: () => Promise<void>) => {
    const q = queue.current;
    if (q.running) {
      q.next = job;
      return;
    }
    q.running = true;
    void job().finally(() => {
      q.running = false;
      const next = q.next;
      q.next = null;
      if (next) schedule(next);
    });
  }, []);

  // Until the filters beneath are applied, show the layer as it is, rather than nothing.
  useEffect(() => {
    if (sample && !bases) showOut(sample);
  }, [sample, bases, showOut]);

  // The Before picture: the settings Camera Raw opened with.
  const [beforePx, setBeforePx] = useState<Pixels | null>(null);
  useEffect(() => {
    if (!bases) return;
    if (isIdentity(beforeS)) {
      setBeforePx(bases.full.px);
      return;
    }
    let live = true;
    const stop = new AbortController();
    runFilters({ img: bases.full.px, stack: [{ settings: beforeS, blendMode: "normal", opacity: 100 }], mask: null, pxScale: bases.full.scale }, { priority: "user", signal: stop.signal }).then(
      (out) => live && setBeforePx(out && out.data ? out : bases.full.px),
      () => live && setBeforePx(bases.full.px)
    );
    return () => {
      live = false;
      stop.abort();
    };
  }, [bases, beforeS]);

  useEffect(() => {
    if (!bases) return;
    const base = dragging ? bases.draft : bases.full;
    if (!preview) {
      showOut(beforePx ?? base.px);
      setBusy(false);
      return;
    }
    let live = true;
    // A render of settings that have since changed is work nobody will see: it is cancelled with them.
    const stop = new AbortController();
    const timer = window.setTimeout(
      () =>
        schedule(async () => {
          if (!live) return;
          setBusy(true);
          setProgress(null);
          try {
            const out = await runFilters(
              { img: base.px, stack: [{ settings: shown, blendMode: "normal", opacity: 100 }], mask: null, pxScale: base.scale },
              { priority: "interactive", signal: stop.signal, onProgress: dragging ? undefined : onProgress }
            );
            if (live) showOut(out && out.data ? out : base.px);
          } catch {
            // Leave the last picture up.
          } finally {
            if (live) setBusy(false);
          }
        }),
      dragging ? 0 : 40
    );
    return () => {
      live = false;
      stop.abort();
      window.clearTimeout(timer);
    };
  }, [bases, shown, preview, dragging, beforePx, showOut, schedule, onProgress]);

  /* ---------- the histogram and overlays, off the render path ---------- */

  useEffect(() => {
    const t = window.setTimeout(() => {
      const out = outRef.current;
      if (!out) return;
      const small = fitPixels(out, 512).img;
      try {
        setHist(cameraRawHistogram(small));
      } catch {
        setHist(null);
      }
      const clip = clipOverlay(out, warnShadows, warnHighlights);
      if (clipRef.current) {
        clipRef.current.style.display = clip ? "block" : "none";
        drawPixels(clipRef.current, clip);
      }
    }, 120);
    return () => window.clearTimeout(t);
  }, [outTick, warnShadows, warnHighlights]);

  const selectedMask = s.masks.find((m) => m.id === selMask) ?? null;
  const selectedComp = selectedMask?.components.find((c) => c.id === selComp) ?? null;
  const selectedPoint = s.pointColor.find((p) => p.id === pointSel) ?? s.pointColor[s.pointColor.length - 1] ?? null;
  const [info, setInfo] = useState<Overlay | null>(null);
  useEffect(() => {
    const base = geoDraft;
    if (!base) return;
    const t = window.setTimeout(() => {
      let ov: Overlay | null = null;
      try {
        if (alt && activeSlider === "masking") ov = sharpenMaskOverlay(base, s.detail.sharpening.masking);
        else if (tool === "heal" && visualizeSpots) ov = spotsOverlay(base);
        else if (tool === "lensBlur" && visualizeDepth && s.lensBlur.depth) ov = depthOverlay(s.lensBlur.depth, base.width, base.height, s.lensBlur.focalRange);
        else if (tool === "masking" && lumMap && selectedComp?.kind === "luminance") ov = luminanceMapOverlay(base, selectedComp);
        else if (tool === "edit" && visualizeRange && selectedPoint) ov = pointColorOverlay(base, selectedPoint);
        else if (tool === "masking" && maskOverlay.show && selectedMask) ov = tintOverlay(maskCoverage(base, selectedMask), base.width, base.height, hexToRgb(maskOverlay.color), maskOverlay.opacity);
      } catch {
        ov = null;
      }
      setInfo(ov);
    }, 80);
    return () => window.clearTimeout(t);
  }, [geoDraft, alt, activeSlider, tool, visualizeSpots, visualizeDepth, lumMap, visualizeRange, maskOverlay, selectedMask, selectedComp, selectedPoint, s.detail.sharpening.masking, s.lensBlur.depth, s.lensBlur.focalRange]);
  useEffect(() => {
    if (info) drawPixels(infoRef.current, info);
  }, [info, layout]);

  /* ---------- fitting the picture to the stage ---------- */

  const stageRef = useRef<HTMLDivElement>(null);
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

  const pane = layout === "sideBySide" ? { w: stage.w / 2, h: stage.h } : layout === "topBottom" ? { w: stage.w, h: stage.h / 2 } : stage;
  const fitZ = sample ? Math.min((pane.w - 48) / sample.width, (pane.h - 48) / sample.height, 4) : 1;
  const z = Math.max(zoom ?? fitZ, 0.02);
  const view = useMemo<View | null>(() => {
    if (!sample) return null;
    const dw = Math.max(40, sample.width * z);
    const dh = (dw * sample.height) / sample.width;
    return { dw, dh, L: Math.max(dw, dh) };
  }, [sample, z]);
  const zoomPct = (z * sampleScale * 100);

  const zoomTo = (next: number | null, at?: Pt) => {
    if (!sample || !view) return;
    if (next === null) {
      setZoom(null);
      setPan({ x: 0, y: 0 });
      return;
    }
    const nz = clamp(next, 0.02, 64);
    const ndw = sample.width * nz;
    const ndh = (ndw * sample.height) / sample.width;
    const f = at ? { x: at.x / view.dw, y: at.y / view.dh } : { x: 0.5, y: 0.5 };
    setPan((p) => ({ x: p.x + (f.x - 0.5) * (view.dw - ndw), y: p.y + (f.y - 0.5) * (view.dh - ndh) }));
    setZoom(nz);
  };
  const zoomStep = (dir: 1 | -1, at?: Pt) => {
    const pct = zoomPct;
    const steps = dir > 0 ? ZOOM_STEPS.filter((v) => v > pct + 0.01) : ZOOM_STEPS.filter((v) => v < pct - 0.01).reverse();
    const target = steps[0] ?? (dir > 0 ? ZOOM_STEPS[ZOOM_STEPS.length - 1] : ZOOM_STEPS[0]);
    zoomTo(target / 100 / sampleScale, at);
  };

  /* ---------- pointer ---------- */

  const svgRef = useRef<SVGSVGElement>(null);
  const pointer = (e: { clientX: number; clientY: number }): Pt => {
    const r = svgRef.current?.getBoundingClientRect();
    return r ? { x: e.clientX - r.left, y: e.clientY - r.top } : { x: 0, y: 0 };
  };

  /** Start a drag: one undo step for all of it. */
  const begin = (e: React.PointerEvent, move: Drag["move"], end?: () => void, step = true) => {
    e.stopPropagation();
    e.preventDefault();
    svgRef.current?.setPointerCapture?.(e.pointerId);
    const before = sRef.current;
    if (step) {
      remember(before, false);
      history.current.at = Date.now();
    }
    drag.current = { move, end, start: pointer(e), before };
    setDragging(true);
  };

  const endDrag = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    d.end?.();
  };

  const cancelDrag = () => {
    const d = drag.current;
    if (!d) return false;
    drag.current = null;
    setDragging(false);
    setBox(null);
    setLine(null);
    // Put back what the drag changed, and drop its undo step.
    if (sRef.current !== d.before) {
      const h = history.current;
      if (h.past[h.past.length - 1] === d.before) h.past.pop();
      commit(d.before);
    }
    return true;
  };

  const startPan = (e: React.PointerEvent) => {
    const from = { x: e.clientX, y: e.clientY };
    const p0 = pan;
    if (zoom === null) setZoom(fitZ);
    begin(e, (_p, _s, m) => setPan({ x: p0.x + m.clientX - from.x, y: p0.y + m.clientY - from.y }), undefined, false);
  };

  const colourAt = (at: GalleryPoint) => {
    const px = sampleBase();
    return px ? pixelAt(px, at) : null;
  };

  /* ---------- masks ---------- */

  const selectMask = (mask: string | null, comp: string | null = null) => {
    setSelMask(mask);
    setSelComp(comp);
    setPending(null);
  };

  const addComponent = (comp: CameraRawMaskComponent) => {
    const cur = sRef.current;
    const into = adding ? cur.masks.find((m) => m.id === selMask) : null;
    if (into) {
      if (into.components.length >= CAMERA_RAW_LIMITS.components) return;
      edit((c) => ({ ...c, masks: c.masks.map((m) => (m.id === into.id ? { ...m, components: [...m.components, { ...comp, mode: adding ?? "add" } as CameraRawMaskComponent] } : m)) }), "step");
      selectMask(into.id, comp.id);
    } else {
      if (cur.masks.length >= CAMERA_RAW_LIMITS.masks) return notify(`A filter holds up to ${CAMERA_RAW_LIMITS.masks} masks.`);
      const mask = newMask({ ...comp, mode: "add" } as CameraRawMaskComponent, cur.masks.length);
      edit((c) => ({ ...c, masks: [...c.masks, mask] }), "step");
      selectMask(mask.id, comp.id);
    }
    setAdding(null);
  };

  const runAi = async (kind: "subject" | "sky" | "background" | "people" | "objects", boxed?: [number, number, number, number]) => {
    if (!ai?.available) return notify("AI masks need the AI server.");
    const img = aiBase();
    if (!img) return notify("The picture is still loading.");
    setAiBusy(true);
    try {
      const cov = await ai.mask(boxed ? { kind, box: boxed } : { kind }, img);
      if (!cov) {
        notify(`The AI server found no ${CAMERA_RAW_MASK_KINDS.find((k) => k.kind === kind)?.label.toLowerCase() ?? kind} here.`);
        return;
      }
      const raster = rasterFromMask(cov, img.width, img.height);
      addComponent({ id: crId("m"), kind, mode: "add", invert: false, raster });
    } catch {
      notify("The AI server couldn't find the mask.");
    } finally {
      setAiBusy(false);
    }
  };

  const createMask = (kind: CameraRawMaskKind) => {
    if (kind === "subject" || kind === "sky" || kind === "background" || kind === "people") return void runAi(kind);
    if (kind === "objects") {
      setPicker({ kind: "objects" });
      return notify("Drag a box round the object.");
    }
    const comp = newMaskComponent(kind);
    addComponent(comp);
    if (kind === "linear" || kind === "radial") setPending(comp.id);
  };

  const patchSelComp = (fn: (c: CameraRawMaskComponent) => CameraRawMaskComponent, mode: "step" | "live") =>
    edit((cur) => ({ ...cur, masks: cur.masks.map((m) => (m.id === selMask ? { ...m, components: m.components.map((c) => (c.id === selComp ? fn(c) : c)) } : m)) }), mode);

  const maskDown = (e: React.PointerEvent, p: Pt, at: GalleryPoint) => {
    if (!view || !selectedComp) return;
    const c = selectedComp;
    if (pending === c.id && (c.kind === "linear" || c.kind === "radial")) {
      begin(
        e,
        (q) => {
          const b = toBox(view, q.x, q.y);
          if (Math.hypot(q.x - p.x, q.y - p.y) < 3) return;
          patchSelComp(
            (x) =>
              x.kind === "linear"
                ? { ...x, x0: at.x, y0: at.y, x1: b.x, y1: b.y }
                : x.kind === "radial"
                  ? { ...x, x: at.x, y: at.y, rx: clamp(Math.abs(q.x - p.x) / view.L, 0.005, 2), ry: clamp(Math.abs(q.y - p.y) / view.L, 0.005, 2), rotation: 0 }
                  : x,
            "live"
          );
        },
        () => setPending(null)
      );
      return;
    }
    if (c.kind === "brush") {
      if (c.strokes.length >= CAMERA_RAW_LIMITS.strokes) return notify("This brush mask is full; add another brush component.");
      const stroke = { points: [at], size: brush.size, feather: brush.feather, flow: brush.flow, density: brush.density, erase: brush.erase || e.altKey };
      begin(e, () => {}, undefined, true);
      patchSelComp((x) => (x.kind === "brush" ? { ...x, strokes: [...x.strokes, stroke] } : x), "live");
      let last = p;
      drag.current!.move = (q) => {
        if (Math.hypot(q.x - last.x, q.y - last.y) < Math.max(2, brush.size * view.L * 0.2)) return;
        last = q;
        const b = toBox(view, q.x, q.y);
        patchSelComp((x) => {
          if (x.kind !== "brush" || !x.strokes.length) return x;
          const strokes = x.strokes.slice();
          const st = strokes[strokes.length - 1];
          if (st.points.length >= CAMERA_RAW_LIMITS.strokePoints) return x;
          strokes[strokes.length - 1] = { ...st, points: [...st.points, b] };
          return { ...x, strokes };
        }, "live");
      };
      return;
    }
    if (c.kind === "color") {
      const col = colourAt(at);
      if (!col) return;
      patchSelComp((x) => (x.kind === "color" ? { ...x, samples: e.shiftKey ? [...x.samples, col].slice(-CAMERA_RAW_LIMITS.colorSamples) : [col] } : x), "step");
    }
  };

  /* ---------- pickers ---------- */

  const pickDown = (e: React.PointerEvent, pk: Picker, p: Pt, at: GalleryPoint) => {
    if (!view) return;
    switch (pk.kind) {
      case "wb": {
        const c = colourAt(at);
        if (!c) return;
        const wb = whiteBalanceFrom(c.r, c.g, c.b);
        edit((cur) => ({ ...cur, basic: { ...cur.basic, whiteBalance: "custom", temperature: Math.round(wb.temperature), tint: Math.round(wb.tint) } }), "step");
        return;
      }
      case "pointColor": {
        const c = colourAt(at);
        if (!c) return;
        if (sRef.current.pointColor.length >= CAMERA_RAW_LIMITS.pointColors) return notify(`Point Color holds up to ${CAMERA_RAW_LIMITS.pointColors} colours.`);
        const id = crId("p");
        edit((cur) => ({ ...cur, pointColor: [...cur.pointColor, { id, ...c, hueShift: 0, satShift: 0, lumShift: 0, variance: 0, hueRange: 50, satRange: 50, lumRange: 50 }] }), "step");
        setPointSel(id);
        setOpen((o) => ({ ...o, pointColor: true }));
        return;
      }
      case "fringe": {
        const c = colourAt(at);
        if (!c) return;
        const { h, s: sat } = rgbToHsl(c.r, c.g, c.b);
        const around = (v: number): [number, number] => {
          const lo = clamp(Math.round(v - 15), 0, 90);
          return [lo, clamp(Math.max(lo + 10, Math.round(v + 15)), 10, 100)];
        };
        if (sat < 0.08) return notify("That's not a coloured fringe — click a purple or green edge.");
        if (h >= PURPLE_HUES[0] && h <= PURPLE_HUES[1])
          edit((cur) => ({ ...cur, optics: { ...cur.optics, defringe: { ...cur.optics.defringe, purpleHue: around(hueToScale(h, PURPLE_HUES)), purpleAmount: cur.optics.defringe.purpleAmount || 5 } } }), "step");
        else if (h >= GREEN_HUES[0] && h <= GREEN_HUES[1])
          edit((cur) => ({ ...cur, optics: { ...cur.optics, defringe: { ...cur.optics.defringe, greenHue: around(hueToScale(h, GREEN_HUES)), greenAmount: cur.optics.defringe.greenAmount || 5 } } }), "step");
        else notify("That colour isn't a purple or green fringe.");
        return;
      }
      case "focus": {
        const img = analysis();
        let depth = sRef.current.lensBlur.depth;
        if (!depth && img) depth = estimateDepth(img);
        const d = depthAt(depth, at);
        edit((cur) => ({ ...cur, lensBlur: { ...cur.lensBlur, enabled: true, depth, focus: at, focalRange: [clamp(Math.round(d - 10), 0, 100), clamp(Math.round(d + 10), 0, 100)] } }), "step");
        return;
      }
      case "tat": {
        const c = colourAt(at);
        if (!c) return;
        const start = sRef.current;
        const target = pk.target;
        const tone = luma(c.r, c.g, c.b);
        const weights = bandWeights(rgbToHsl(c.r, c.g, c.b).h);
        const region = regionOf(tone, start.curve.parametric.splits);
        begin(e, (q, from) => {
          const delta = (from.y - q.y) * 0.5;
          edit((cur) => {
            if (target === "parametric") {
              const v = clamp(Math.round(start.curve.parametric[region] + delta), -100, 100);
              return { ...cur, curve: { ...cur.curve, parametric: { ...cur.curve.parametric, [region]: v } } };
            }
            const key = target;
            const bands = { ...start.mixer[key] };
            for (const [band, w] of Object.entries(weights)) bands[band as keyof typeof bands] = clamp(Math.round(start.mixer[key][band as keyof typeof bands] + delta * (w ?? 0)), -100, 100);
            return { ...cur, mixer: { ...cur.mixer, [key]: bands } };
          }, "live");
        });
        return;
      }
      case "guided": {
        if (sRef.current.geometry.guides.length >= CAMERA_RAW_LIMITS.guides) return notify(`Up to ${CAMERA_RAW_LIMITS.guides} guides; drag an end to adjust one.`);
        setLine({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        let last = p;
        begin(
          e,
          (q) => {
            last = q;
            setLine({ x0: p.x, y0: p.y, x1: q.x, y1: q.y });
          },
          () => {
            setLine(null);
            if (Math.hypot(last.x - p.x, last.y - p.y) < 10) return;
            const b = toBox(view, last.x, last.y);
            const img = analysis();
            edit((cur) => {
              // Stored on the picture as taken, so they still mean the same lines once it is corrected.
              const a0 = sourcePoint(cur, view.dw, view.dh, at);
              const a1 = sourcePoint(cur, view.dw, view.dh, b);
              const guides = [...cur.geometry.guides, { x0: a0.x, y0: a0.y, x1: a1.x, y1: a1.y }];
              return { ...cur, geometry: { ...cur.geometry, upright: "guided", guides, uprightMatrix: img ? computeUpright(img, "guided", guides) : null } };
            }, "live");
          }
        );
        return;
      }
      case "objects": {
        setBox({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
        let last = p;
        begin(
          e,
          (q) => {
            last = q;
            setBox({ x0: p.x, y0: p.y, x1: q.x, y1: q.y });
          },
          () => {
            setBox(null);
            if (Math.abs(last.x - p.x) < 6 || Math.abs(last.y - p.y) < 6) return notify("Drag a box round the object.");
            const a = toBox(view, Math.min(p.x, last.x), Math.min(p.y, last.y));
            const b = toBox(view, Math.max(p.x, last.x), Math.max(p.y, last.y));
            setPicker(null);
            void runAi("objects", [clamp(a.x, 0, 1), clamp(a.y, 0, 1), clamp(b.x, 0, 1), clamp(b.y, 0, 1)]);
          },
          false
        );
        return;
      }
    }
  };

  /* ---------- healing, red eye, samplers ---------- */

  const healDown = (e: React.PointerEvent, p: Pt, at: GalleryPoint) => {
    if (!view) return;
    if (sRef.current.healing.length >= CAMERA_RAW_LIMITS.healing) return notify(`Up to ${CAMERA_RAW_LIMITS.healing} spots.`);
    const spot = { ...newHealSpot(at, healDefaults.mode, healDefaults.size), feather: healDefaults.feather, opacity: healDefaults.opacity };
    begin(
      e,
      (q) => {
        if (Math.hypot(q.x - p.x, q.y - p.y) < 4) return;
        const b = toBox(view, q.x, q.y);
        edit((cur) => ({
          ...cur,
          healing: cur.healing.map((h) => {
            if (h.id !== spot.id) return h;
            const lastPt = h.points[h.points.length - 1];
            const far = Math.hypot((b.x - lastPt.x) * view.dw, (b.y - lastPt.y) * view.dh) >= Math.max(2, h.size * view.L * 0.3);
            return far && h.points.length < CAMERA_RAW_LIMITS.strokePoints ? { ...h, points: [...h.points, b] } : h;
          }),
        }), "live");
      },
      () => {
        if (spot.mode !== "remove") return;
        const img = sampleBase();
        const cur = sRef.current.healing.find((h) => h.id === spot.id);
        if (!img || !cur) return;
        try {
          const src = findHealSource(img, cur);
          edit((c) => ({ ...c, healing: c.healing.map((h) => (h.id === spot.id ? { ...h, dx: src.dx, dy: src.dy } : h)) }), "live");
        } catch {
          // Keep the default offset.
        }
      }
    );
    edit((cur) => ({ ...cur, healing: [...cur.healing, spot] }), "live");
    setSelSpot(spot.id);
  };

  const eyeDown = (e: React.PointerEvent, p: Pt) => {
    if (!view) return;
    if (sRef.current.redEye.length >= CAMERA_RAW_LIMITS.eyes) return notify(`Up to ${CAMERA_RAW_LIMITS.eyes} eyes.`);
    let last = p;
    setBox({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
    begin(
      e,
      (q) => {
        last = q;
        setBox({ x0: p.x, y0: p.y, x1: q.x, y1: q.y });
      },
      () => {
        setBox(null);
        const w = Math.abs(last.x - p.x);
        const h = Math.abs(last.y - p.y);
        const eye =
          w < 6 || h < 6
            ? newEye(toBox(view, p.x, p.y), eyeType)
            : newEye(toBox(view, (p.x + last.x) / 2, (p.y + last.y) / 2), eyeType, w / 2 / view.L, h / 2 / view.L);
        edit((cur) => ({ ...cur, redEye: [...cur.redEye, eye] }), "live");
        setSelEye(eye.id);
      }
    );
  };

  /* ---------- the stage ---------- */

  const zoomedIn = zoom !== null && view !== null && (view.dw > pane.w || view.dh > pane.h);

  const onStageDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!view) return;
    if (e.button === 1 || (e.button === 0 && (space || tool === "hand"))) return startPan(e);
    if (e.button !== 0) return;
    const p = pointer(e);
    const at = toBox(view, p.x, p.y);
    if (tool === "zoom") return zoomStep(e.altKey ? -1 : 1, p);
    if (picker) return pickDown(e, picker, p, at);
    if (tool === "masking") return maskDown(e, p, at);
    if (tool === "heal") return healDown(e, p, at);
    if (tool === "redEye") return eyeDown(e, p);
    if (tool === "sampler") {
      if (samplers.length >= SAMPLERS_MAX) return notify(`Up to ${SAMPLERS_MAX} colour samplers.`);
      setSamplers((list) => [...list, at]);
      return;
    }
    if (zoomedIn) startPan(e);
  };

  const onStageMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const p = pointer(e);
    const d = drag.current;
    if (d) {
      d.move(p, d.start, { shift: e.shiftKey, alt: e.altKey, clientX: e.clientX, clientY: e.clientY });
      return;
    }
    setHover(p);
    const out = outRef.current;
    if (out && view && p.x >= 0 && p.y >= 0 && p.x < view.dw && p.y < view.dh) setReadout(pixelExact(out, toBox(view, p.x, p.y)));
  };

  // Ctrl/⌘ + wheel zooms about the pointer (a native listener: React's wheel events can't stop the page zooming).
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelRef.current = (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey) || !view) return;
    e.preventDefault();
    zoomTo(z * Math.exp(-e.deltaY * 0.0015), pointer(e));
  };
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const on = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  }, []);

  // A slider (or curve, or wheel) being dragged in the panels renders drafts too.
  useEffect(() => {
    const up = () => {
      if (!drag.current) setDragging(false);
      setActiveSlider(null);
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, []);
  const onPanelPointerDown = (e: React.PointerEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest?.('input[type="range"], [role="slider"], [role="application"]')) setDragging(true);
  };

  /* ---------- keys ---------- */

  const resetAll = () => {
    edit((c) => ({ ...defaultCameraRaw(c.seed) }), "step");
    selectMask(null);
    setSelSpot(null);
    setSelEye(null);
    setApplied(null);
  };

  const removeSelected = () => {
    if (tool === "heal" && selSpot) {
      edit((c) => ({ ...c, healing: c.healing.filter((h) => h.id !== selSpot) }), "step");
      setSelSpot(null);
    } else if (tool === "redEye" && selEye) {
      edit((c) => ({ ...c, redEye: c.redEye.filter((x) => x.id !== selEye) }), "step");
      setSelEye(null);
    } else if (tool === "masking" && selectedMask) {
      if (selectedComp && selectedMask.components.length > 1) {
        edit((c) => ({ ...c, masks: c.masks.map((m) => (m.id === selectedMask.id ? { ...m, components: m.components.filter((x) => x.id !== selectedComp.id) } : m)) }), "step");
        setSelComp(selectedMask.components.find((x) => x.id !== selectedComp.id)?.id ?? null);
      } else {
        edit((c) => ({ ...c, masks: c.masks.filter((m) => m.id !== selectedMask.id) }), "step");
        selectMask(null);
      }
    }
  };

  const resize = (k: number) => {
    if (tool === "masking" && selectedComp?.kind === "brush") setBrush((b) => ({ ...b, size: clamp(b.size * k, 0.005, 0.4) }));
    else if (tool === "heal") {
      const size = clamp(healDefaults.size * k, 0.003, 0.2);
      setHealDefaults((d) => ({ ...d, size }));
      if (selSpot) edit((c) => ({ ...c, healing: c.healing.map((h) => (h.id === selSpot ? { ...h, size } : h)) }));
    }
  };

  const swapBeforeAfter = () => {
    const cur = sRef.current;
    edit(() => beforeS, "step");
    setBeforeS(cur);
  };

  const okRef = useRef(() => onOk(sRef.current));
  okRef.current = () => onOk(sRef.current);
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    const type = t?.getAttribute?.("type");
    const typing = !!t && ((t.tagName === "INPUT" && type !== "checkbox" && type !== "range" && type !== "radio" && type !== "color") || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      if (typing) return void t?.blur();
      if (cancelDrag()) return;
      if (pending) return setPending(null);
      if (picker) return setPicker(null);
      if (adding) return setAdding(null);
      onCancel();
      return;
    }
    if (typing) return;
    if (e.key === "Enter" && !(t && t.tagName === "BUTTON")) {
      e.preventDefault();
      okRef.current();
      return;
    }
    const own = !!t?.closest?.("[data-own-keys]");
    if (own && /^(Delete|Backspace|Arrow\w+|Home|End|PageUp|PageDown)$/.test(e.key)) return;
    if (e.key === "Alt") setAlt(true);
    if (e.key === " ") {
      if (t && t.tagName === "BUTTON") return;
      e.preventDefault();
      setSpace(true);
      return;
    }
    const k = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (k === "y") {
        e.preventDefault();
        redo();
      } else if (k === "=" || k === "+") {
        e.preventDefault();
        zoomStep(1);
      } else if (k === "-") {
        e.preventDefault();
        zoomStep(-1);
      } else if (k === "0") {
        e.preventDefault();
        if (e.altKey) zoomTo(1 / sampleScale);
        else zoomTo(null);
      }
      return;
    }
    if (e.altKey) return;
    if (e.shiftKey) {
      if (k === "p") setTool("presets");
      else if (k === "e") setTool("redEye");
      return;
    }
    switch (k) {
      case "y":
        setLayout((l) => LAYOUTS[(LAYOUTS.indexOf(l) + 1) % LAYOUTS.length]);
        break;
      case "q":
        swapBeforeAfter();
        break;
      case "p":
        setPreview((v) => !v);
        break;
      case "u":
        setWarnShadows((v) => !v);
        break;
      case "o":
        setWarnHighlights((v) => !v);
        break;
      case "z":
        setTool("zoom");
        break;
      case "h":
        setTool("hand");
        break;
      case "e":
        setTool("edit");
        break;
      case "m":
        setTool("masking");
        break;
      case "b":
        setTool("heal");
        break;
      case "s":
        setTool("sampler");
        break;
      case "i":
        setTool("edit");
        setPicker({ kind: "wb" });
        break;
      case "t":
        setTool("edit");
        setPicker({ kind: "tat", target: "parametric" });
        setOpen((o) => ({ ...o, curve: true }));
        break;
      case "[":
        resize(1 / 1.15);
        break;
      case "]":
        resize(1.15);
        break;
      case "delete":
      case "backspace":
        e.preventDefault();
        removeSelected();
        break;
      default:
        return;
    }
  };
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    const onUp = (e: KeyboardEvent) => {
      if (e.key === "Alt") setAlt(false);
      if (e.key === " ") setSpace(false);
    };
    const onBlur = () => {
      setAlt(false);
      setSpace(false);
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

  /* ---------- panels ---------- */

  const ctx: PanelCtx = {
    s,
    edit,
    picker,
    togglePicker,
    hist,
    analysis,
    hold: setHeld,
    setActiveSlider,
    pointSel,
    setPointSel,
    visualizeRange,
    setVisualizeRange,
    showGrid,
    setShowGrid,
    notify,
  };

  const panelBody = () => {
    switch (tool) {
      case "masking":
        return (
          <MaskingPanel
            s={s}
            edit={edit}
            selMask={selMask}
            selComp={selComp}
            select={selectMask}
            adding={adding}
            setAdding={setAdding}
            onCreate={createMask}
            aiAvailable={!!ai?.available}
            aiBusy={aiBusy}
            brush={brush}
            setBrush={setBrush}
            overlay={maskOverlay}
            setOverlay={setMaskOverlay}
            lumMap={lumMap}
            setLumMap={setLumMap}
            objectsPending={picker?.kind === "objects"}
          />
        );
      case "heal":
        return (
          <HealPanel
            s={s}
            edit={edit}
            defaults={healDefaults}
            setDefaults={setHealDefaults}
            sel={selSpot}
            setSel={setSelSpot}
            visualize={visualizeSpots}
            setVisualize={setVisualizeSpots}
            showOverlay={showSpots}
            setShowOverlay={setShowSpots}
          />
        );
      case "redEye":
        return <RedEyePanel s={s} edit={edit} type={eyeType} setType={setEyeType} sel={selEye} setSel={setSelEye} />;
      case "lensBlur":
        return (
          <LensBlurPanel
            s={s}
            edit={edit}
            focusPicking={picker?.kind === "focus"}
            toggleFocus={() => togglePicker({ kind: "focus" })}
            aiAvailable={!!ai?.available}
            busy={aiBusy}
            visualize={visualizeDepth}
            setVisualize={setVisualizeDepth}
            onEstimate={() => {
              const img = analysis();
              if (!img) return notify("The picture is still loading.");
              const depth = estimateDepth(img);
              edit((c) => ({ ...c, lensBlur: { ...c.lensBlur, depth } }), "step");
              notify("Depth estimated.");
            }}
            onSubjectFocus={async () => {
              const img = analysis();
              if (!ai?.available || !img) return;
              setAiBusy(true);
              try {
                const cov = await ai.mask({ kind: "subject" }, img);
                if (!cov) return notify("The AI server found no subject.");
                const depth = estimateDepth(img, { width: img.width, height: img.height, data: Uint8Array.from(cov) });
                // Focus on the subject's middle.
                let sx = 0;
                let sy = 0;
                let n = 0;
                for (let i = 0; i < cov.length; i += 1)
                  if (cov[i] > 127) {
                    sx += i % img.width;
                    sy += Math.floor(i / img.width);
                    n += 1;
                  }
                const focus = n ? { x: (sx / n + 0.5) / img.width, y: (sy / n + 0.5) / img.height } : { x: 0.5, y: 0.5 };
                const d = depthAt(depth, focus);
                edit((c) => ({ ...c, lensBlur: { ...c.lensBlur, enabled: true, depth, focus, focalRange: [clamp(Math.round(d - 10), 0, 100), clamp(Math.round(d + 10), 0, 100)] } }), "step");
              } catch {
                notify("The AI server couldn't find the subject.");
              } finally {
                setAiBusy(false);
              }
            }}
          />
        );
      case "presets":
        return <PresetsPanel s={s} edit={edit} setHover={setHoverPreset} applied={applied} setApplied={setApplied} notify={notify} />;
      default:
        return PANELS.map(({ id, Comp }) => <Comp key={id} ctx={ctx} open={!!open[id]} onToggle={() => setOpen((o) => ({ ...o, [id]: !o[id] }))} />);
    }
  };

  /* ---------- drawing ---------- */

  const cursor = space || tool === "hand" ? (dragging ? "grabbing" : "grab") : tool === "zoom" ? (alt ? "zoom-out" : "zoom-in") : picker ? "crosshair" : tool === "masking" && selectedComp?.kind === "brush" ? "none" : tool === "edit" && zoomedIn ? "grab" : "crosshair";
  const brushCursor =
    tool === "masking" && selectedComp?.kind === "brush" && hover && view && !space ? { at: hover, r: brush.size * view.L, feather: brush.feather, erase: brush.erase || alt } : tool === "heal" && hover && view && !drag.current && !space ? { at: hover, r: healDefaults.size * view.L, feather: 0, erase: false } : null;

  const placeStyle = (v: View): React.CSSProperties => ({
    position: "absolute",
    left: `calc(50% + ${(pan.x - v.dw / 2).toFixed(1)}px)`,
    top: `calc(50% + ${(pan.y - v.dh / 2).toFixed(1)}px)`,
    width: v.dw,
    height: v.dh,
  });
  const checker: React.CSSProperties = {
    backgroundImage:
      "linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)",
    backgroundSize: "16px 16px",
    backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
    backgroundColor: "#fff",
  };

  // The Before canvas is drawn whenever it is shown.
  useEffect(() => {
    if (layout !== "single" && beforePx) drawPixels(beforeRef.current, beforePx);
  }, [layout, beforePx, view]);
  // Keep the main canvas up when the layout changes (it may be re-mounted).
  useEffect(() => {
    if (outRef.current) drawPixels(canvasRef.current, outRef.current);
  }, [layout]);

  const tag = (text: string) => <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white">{text}</span>;
  const after =
    sample && view ? (
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden" aria-label="After">
        <div className="shadow-xl" style={{ ...placeStyle(view), ...checker }}>
          <canvas ref={canvasRef} width={sample.width} height={sample.height} role="img" aria-label="Camera Raw preview" style={{ display: "block", width: view.dw, height: view.dh }} />
          {layout === "split" && beforePx && (
            <canvas ref={beforeRef} aria-hidden="true" className="absolute inset-0" style={{ width: view.dw, height: view.dh, clipPath: "inset(0 50% 0 0)" }} />
          )}
          <canvas ref={clipRef} aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ display: "none", width: view.dw, height: view.dh }} />
          {info && <canvas ref={infoRef} aria-hidden="true" className="pointer-events-none absolute inset-0" style={{ width: view.dw, height: view.dh }} />}
          {layout === "split" && <div className="pointer-events-none absolute inset-y-0 left-1/2 w-px bg-white/80" />}
          <svg
            ref={svgRef}
            width={view.dw}
            height={view.dh}
            className="absolute inset-0 touch-none overflow-visible"
            style={{ cursor }}
            role="application"
            aria-label="Camera Raw picture"
            onPointerDown={onStageDown}
            onPointerMove={onStageMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onPointerLeave={() => {
              setHover(null);
              setReadout(null);
            }}
          >
            <rect width={view.dw} height={view.dh} fill="transparent" />
            <CanvasOverlay
              view={view}
              s={s}
              tool={tool}
              edit={edit}
              grab={(e, move, end) => begin(e, (p, start, m) => move(p, start, m), end)}
              selMask={selMask}
              selComp={selComp}
              selectMask={(m, c) => selectMask(m, c)}
              selSpot={selSpot}
              setSelSpot={setSelSpot}
              showSpots={showSpots}
              selEye={selEye}
              setSelEye={setSelEye}
              guided={s.geometry.upright === "guided" && tool === "edit"}
              uprightFor={(guides) => {
                const img = analysis();
                return img && guides.length ? computeUpright(img, "guided", guides) : null;
              }}
              samplers={samplers}
              setSamplers={setSamplers}
              showGrid={showGrid || picker?.kind === "guided"}
              brush={brushCursor}
              box={box}
              line={line}
            />
          </svg>
        </div>
        {layout === "split" ? (
          <>
            {tag("Before")}
            <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/55 px-1.5 py-0.5 text-[10px] text-white">After</span>
          </>
        ) : layout !== "single" ? (
          tag("After")
        ) : !preview ? (
          tag("Preview off (P)")
        ) : null}
      </div>
    ) : (
      <p className="m-auto px-6 text-center text-[11px] text-[var(--text-faint)]">
        {sample === null ? "Loading the layer… (or its pixels can't be read in this browser — the result still applies on OK)" : ""}
      </p>
    );
  const beforePane =
    sample && view && (layout === "sideBySide" || layout === "topBottom") ? (
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden border-[var(--border)]" aria-label="Before" style={layout === "sideBySide" ? { borderRightWidth: 1 } : { borderBottomWidth: 1 }}>
        <div className="shadow-xl" style={{ ...placeStyle(view), ...checker }}>
          <canvas ref={beforeRef} role="img" aria-label="Before" style={{ display: "block", width: view.dw, height: view.dh }} />
        </div>
        {tag("Before")}
      </div>
    ) : null;

  const mod = isMac() ? "⌘" : "Ctrl+";
  const samplerReadouts = samplers.map((q, i) => {
    const out = outRef.current;
    const c = out ? pixelExact(out, q) : null;
    return (
      <li key={i} className="flex items-center gap-1 rounded bg-[var(--surface-2)] px-1.5 py-0.5 tabular-nums">
        <span className="text-[var(--text-faint)]">{i + 1}</span>
        <span>{c ? `R ${c.r} G ${c.g} B ${c.b}` : "–"}</span>
        <button type="button" aria-label={`Remove color sampler ${i + 1}`} onClick={() => setSamplers((l) => l.filter((_, k) => k !== i))} className="px-0.5 text-[var(--text-faint)] hover:text-[var(--text)]">
          ×
        </button>
      </li>
    );
  });

  return (
    <div ref={rootRef} role="dialog" aria-modal="true" aria-label="Camera Raw" tabIndex={-1} className="fixed inset-0 z-[70] flex flex-col bg-[var(--bg)] text-[var(--text)] outline-none">
      <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
        <h2 className="text-[13px] font-semibold">Camera Raw</h2>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-faint)]">{target}</span>
        <Button variant="ghost" onClick={undo} disabled={!history.current.past.length} title={`Undo (${mod}Z)`}>
          Undo
        </Button>
        <Button variant="ghost" onClick={redo} disabled={!history.current.future.length} title={`Redo (${mod}Shift+Z)`}>
          Redo
        </Button>
        <Button variant="ghost" onClick={resetAll} title="Set everything back to the defaults">
          Reset all
        </Button>
        <Button onClick={alt ? resetAll : onCancel} title={alt ? "Reset everything (release Alt to cancel instead)" : "Close without applying (Esc); hold Alt to reset"}>
          {alt ? "Reset" : "Cancel"}
        </Button>
        <Button variant="primary" onClick={() => okRef.current()}>
          OK
        </Button>
      </header>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden" style={{ background: "var(--canvas-bg)" }}>
            <div className="absolute inset-0 flex" style={{ flexDirection: layout === "topBottom" ? "column" : "row" }}>
              {beforePane}
              {after}
            </div>
            <div className="pointer-events-none absolute bottom-2 left-3 text-[10.5px] text-[var(--text-faint)]" role="status">
              {status || (sample && !bases ? "Preparing the layer…" : busy ? (dragging ? "Rendering draft…" : progress !== null && progress > 0 ? `Rendering… ${progress} %` : "Rendering…") : aiBusy ? "Asking the AI server…" : "")}
            </div>
          </div>
          <footer className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11px]">
            <Button variant="ghost" onClick={() => zoomStep(-1)} title={`Zoom out (${mod}−)`}>
              −
            </Button>
            <select
              aria-label="Zoom"
              value={zoom === null ? "fit" : "custom"}
              onChange={(e) => (e.target.value === "fit" ? zoomTo(null) : e.target.value !== "custom" && zoomTo(Number(e.target.value) / 100 / sampleScale))}
              className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1 py-0.5 text-[11px]"
            >
              <option value="fit">Fit ({Math.round(fitZ * sampleScale * 100)} %)</option>
              {zoom !== null && <option value="custom">{Math.round(zoomPct)} %</option>}
              {[25, 50, 100, 200, 400].map((v) => (
                <option key={v} value={v}>
                  {v} %
                </option>
              ))}
            </select>
            <Button variant="ghost" onClick={() => zoomStep(1)} title={`Zoom in (${mod}+)`}>
              +
            </Button>
            <span className="mx-1 h-4 w-px bg-[var(--border)]" aria-hidden="true" />
            <Button variant="ghost" onClick={() => setLayout((l) => LAYOUTS[(LAYOUTS.indexOf(l) + 1) % LAYOUTS.length])} title="Cycle the Before/After views (Y)">
              {LAYOUT_LABEL[layout]}
            </Button>
            <Button variant="ghost" onClick={swapBeforeAfter} title="Swap the Before and After settings (Q)">
              Swap (Q)
            </Button>
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]">
              <input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} />
              Preview (P)
            </label>
            {samplers.length > 0 && (
              <>
                <span className="mx-1 h-4 w-px bg-[var(--border)]" aria-hidden="true" />
                <ul aria-label="Color samplers" className="flex flex-wrap gap-1 text-[10.5px]">
                  {samplerReadouts}
                </ul>
                <Button variant="ghost" onClick={() => setSamplers([])}>
                  Clear samplers
                </Button>
              </>
            )}
          </footer>
        </div>
        <aside className="flex w-[300px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--surface)]" aria-label="Camera Raw panels" onPointerDownCapture={onPanelPointerDown}>
          <Histogram hist={hist} shadows={warnShadows} highlights={warnHighlights} onShadows={() => setWarnShadows((v) => !v)} onHighlights={() => setWarnHighlights((v) => !v)} readout={readout} />
          <div className="min-h-0 flex-1 overflow-y-auto">{panelBody()}</div>
          <p className="border-t border-[var(--border)] p-2.5 text-[10px] leading-relaxed text-[var(--text-faint)]">
            Y before/after · Q swap · P preview · U/O clipping · Z zoom · H or Space pan · {mod}Z undo · Delete removes the selection · Enter OK · Esc cancel
          </p>
        </aside>
        <nav aria-label="Tools" className="flex w-11 shrink-0 flex-col items-center gap-1 border-l border-[var(--border)] bg-[var(--surface)] py-2">
          {TOOLS.map((t) => (
            <ToolButton key={t.tool} title={t.label} pressed={tool === t.tool} onClick={() => setTool(t.tool)}>
              {ICONS[t.tool]}
            </ToolButton>
          ))}
          <span className="my-1 h-px w-6 bg-[var(--border)]" aria-hidden="true" />
          {VIEW_TOOLS.map((t) => (
            <ToolButton key={t.tool} title={t.label} pressed={tool === t.tool} onClick={() => setTool(t.tool)}>
              {ICONS[t.tool]}
            </ToolButton>
          ))}
        </nav>
      </div>
    </div>
  );
};

export default CameraRaw;
