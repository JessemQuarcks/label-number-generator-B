/**
 * Filter ▸ Blur Gallery: the workspace. The layer fills the window with the
 * blurs' pins on top, as in Photoshop:
 *
 *  - Click the picture to add a pin of the active blur; drag a pin to move
 *    it; drag the ring round a pin to set its blur.
 *  - Iris and Spin: drag the ellipse's handles to size and turn it, the
 *    square knob to make it rounder, the inner dots to set the feather.
 *  - Tilt-Shift: the inner handles set the sharp band, the outer ones the
 *    fade, the ones on the centre line turn it.
 *  - Path Blur: click to place points, double-click or Enter to finish;
 *    drag a point to move it, click a selected path to add a point; the red
 *    arrows at the ends set each end's speed.
 *  - Delete removes the selected pin (or point), P toggles the preview, H
 *    hides the pins, Ctrl+Z steps back, Enter applies, Esc cancels.
 *
 * The preview renders in the filter worker, at reduced size while dragging
 * so it keeps up, and in full once the pointer is let go.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type {
  BlurGalleryNoiseType,
  BlurGallerySettings,
  BlurGalleryTool,
  FieldBlurPin,
  FilterSettings,
  GalleryPoint,
  IrisBlurPin,
  PathBlurPath,
  SpinBlurPin,
  TiltShiftPin,
} from "../types";
import type { Pixels } from "../lib/filters";
import { fitPixels } from "../lib/filters/blur";
import {
  BLUR_GALLERY_TOOLS,
  defaultBlurGallery,
  GALLERY_LIMITS,
  galleryToolLabel,
  newFieldPin,
  newIrisPin,
  newPath,
  newSpinPin,
  newTiltShiftPin,
  pathPolyline,
  pinsOf,
} from "../lib/filters/blurGallery";
import { runFilters } from "../lib/filters/runner";
import { context2d } from "../lib/selection/pixels";
import { Button, SegmentedControl, Select, Slider } from "./controls";

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
/** The draft preview, used while dragging: small enough to render in a frame or two. */
const DRAFT_MAX = 360;

type ListKey = "field" | "iris" | "tiltShift" | "paths" | "spin";
const LIST: Record<BlurGalleryTool, ListKey> = { field: "field", iris: "iris", tiltShift: "tiltShift", path: "paths", spin: "spin" };

type AnyPin = FieldBlurPin | IrisBlurPin | TiltShiftPin | PathBlurPath | SpinBlurPin;

export interface PinRef {
  tool: BlurGalleryTool;
  id: string;
  /** Path Blur: the selected point. */
  point?: number;
}

/* -------------------------------------------------------------------------
 * Geometry on screen
 * ---------------------------------------------------------------------- */

interface View {
  /** Display size of the layer, CSS px. */
  dw: number;
  dh: number;
  /** Display px of one gallery size unit (the layer's longer side). */
  L: number;
  /** Display px per document pixel. */
  k: number;
}

const toScreen = (v: View, p: GalleryPoint) => ({ x: p.x * v.dw, y: p.y * v.dh });
const toLayer = (v: View, x: number, y: number): GalleryPoint => ({ x: x / v.dw, y: y / v.dh });

/** An ellipse's own axes on screen (y down): unit vectors along its x and y. */
const axes = (rotation: number) => {
  const r = rotation * RAD;
  return { ex: { x: Math.cos(r), y: -Math.sin(r) }, ey: { x: Math.sin(r), y: Math.cos(r) } };
};

/** Angle (degrees, anticlockwise, y down) of a screen vector. */
const angleOf = (dx: number, dy: number) => Math.atan2(-dy, dx) * DEG;
const norm360 = (a: number) => Math.round((((a % 360) + 540) % 360) - 180);

const superK = (roundness: number) => 2 + (clamp(roundness, 0, 100) / 100) * 22;

/** The outline of a (super)ellipse as an SVG path. */
const ellipsePath = (c: { x: number; y: number }, a: number, b: number, rotation: number, k = 2, scale = 1) => {
  const { ex, ey } = axes(rotation);
  const pts: string[] = [];
  const N = 72;
  for (let i = 0; i <= N; i += 1) {
    const t = (i / N) * 2 * Math.PI;
    const cu = Math.cos(t);
    const su = Math.sin(t);
    const n = k === 2 ? 1 : (Math.abs(cu) ** k + Math.abs(su) ** k) ** (1 / k);
    const u = (cu / n) * a * scale;
    const w = (su / n) * b * scale;
    pts.push(`${(c.x + ex.x * u + ey.x * w).toFixed(1)},${(c.y + ex.y * u + ey.y * w).toFixed(1)}`);
  }
  return `M${pts.join("L")}Z`;
};

/** A point in an ellipse's own frame, put on screen. */
const local = (c: { x: number; y: number }, rotation: number, u: number, w: number) => {
  const { ex, ey } = axes(rotation);
  return { x: c.x + ex.x * u + ey.x * w, y: c.y + ex.y * u + ey.y * w };
};

/** A screen point in an ellipse's own frame. */
const unlocal = (c: { x: number; y: number }, rotation: number, x: number, y: number) => {
  const { ex, ey } = axes(rotation);
  const dx = x - c.x;
  const dy = y - c.y;
  return { u: dx * ex.x + dy * ex.y, w: dx * ey.x + dy * ey.y };
};

/* -------------------------------------------------------------------------
 * The ring round a pin: drag it round to set the blur
 * ---------------------------------------------------------------------- */

const RING = 22;

/** Blur ↔ how far round the ring (0–1). Squared, so small blurs get most of the ring. */
const ringOf = (tool: BlurGalleryTool, pin: AnyPin) =>
  tool === "spin" ? (pin as SpinBlurPin).angle / 360 : Math.sqrt(clamp((pin as FieldBlurPin).blur / GALLERY_LIMITS.blur.max, 0, 1));
const ringValue = (tool: BlurGalleryTool, frac: number) =>
  tool === "spin" ? Math.round(clamp(frac, 0, 1) * 360) : Math.round(clamp(frac, 0, 1) ** 2 * GALLERY_LIMITS.blur.max);

/* -------------------------------------------------------------------------
 * Dragging
 * ---------------------------------------------------------------------- */

type Handle =
  | "move"
  | "ring"
  | "rx"
  | "ry"
  | "round"
  | "feather"
  | "focus"
  | "fade"
  | "rotate"
  | "point"
  | "startSpeed"
  | "endSpeed";

interface Drag {
  ref: PinRef;
  handle: Handle;
  /** For "move": where on the pin the pointer took hold. */
  offset?: { x: number; y: number };
  /** For "rotate": which end of the centre line. */
  sign?: number;
}

interface HandleBind {
  onPointerDown: (e: React.PointerEvent) => void;
  style: React.CSSProperties;
}

/** A handle on the canvas: a round dot, or a square knob. */
const Dot = ({ x, y, r = 4, label, square = false, color = "#fff", ...rest }: { x: number; y: number; r?: number; label: string; square?: boolean; color?: string } & HandleBind) =>
  square ? (
    <rect x={x - r} y={y - r} width={2 * r} height={2 * r} fill={color} stroke="#000" strokeWidth={1} aria-label={label} role="button" {...rest} />
  ) : (
    <circle cx={x} cy={y} r={r} fill={color} stroke="#000" strokeWidth={1} aria-label={label} role="button" {...rest} />
  );

/* -------------------------------------------------------------------------
 * Panel controls
 * ---------------------------------------------------------------------- */

const Check = ({ label, checked, onChange, title }: { label: string; checked: boolean; onChange: (on: boolean) => void; title?: string }) => (
  <label className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]" title={title}>
    <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    {label}
  </label>
);

const Range = ({
  label,
  value,
  min,
  max,
  step = 1,
  suffix,
  resetTo,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  resetTo?: number;
  onChange: (v: number) => void;
}) => (
  <Slider
    label={label}
    value={value}
    min={min}
    max={max}
    step={step}
    suffix={suffix}
    resetTo={resetTo}
    onChange={(v) => onChange(step >= 1 ? Math.round(v) : Math.round(v * 1000) / 1000)}
  />
);

const ToolSection = ({
  tool,
  active,
  enabled,
  count,
  onActivate,
  onToggle,
  children,
}: {
  tool: BlurGalleryTool;
  active: boolean;
  enabled: boolean;
  count: number;
  onActivate: () => void;
  onToggle: (on: boolean) => void;
  children: ReactNode;
}) => {
  const label = galleryToolLabel(tool);
  return (
    <section className={`border-b border-[var(--border)] ${active ? "bg-[var(--surface-2)]" : ""}`} aria-label={label}>
      <header className="flex items-center gap-2 px-3 py-2">
        <input type="checkbox" checked={enabled} aria-label={`Enable ${label}`} onChange={(e) => onToggle(e.target.checked)} />
        <button
          type="button"
          aria-expanded={active}
          onClick={onActivate}
          className={`flex flex-1 items-center justify-between text-left text-[11px] font-semibold ${active ? "text-[var(--text)]" : "text-[var(--text-dim)]"}`}
        >
          <span>{label}</span>
          <span className="text-[10px] font-normal text-[var(--text-faint)]">{count ? `${count} ${tool === "path" ? (count > 1 ? "paths" : "path") : count > 1 ? "pins" : "pin"}` : ""}</span>
        </button>
      </header>
      {active && <div className={`flex flex-col gap-3 px-3 pb-3 ${enabled ? "" : "opacity-50"}`}>{children}</div>}
    </section>
  );
};

/* -------------------------------------------------------------------------
 * The workspace
 * ---------------------------------------------------------------------- */

export interface BlurGalleryProps {
  settings: BlurGallerySettings;
  /** The blur picked from the menu: active first. */
  tool?: BlurGalleryTool;
  /** Where it applies, for the subtitle. */
  target: string;
  /** The whole layer, shrunk to a size the workspace can render quickly. Null while loading or where pixels can't be read. */
  sample: Pixels | null;
  /** Sample pixels per document pixel. */
  sampleScale?: number;
  /** Filters beneath this one, applied to the picture first. */
  below?: FilterSettings[];
  onChange: (settings: BlurGallerySettings) => void;
  onOk: (settings: BlurGallerySettings) => void;
  onCancel: () => void;
}

interface Base {
  px: Pixels;
  scale: number;
}

export const BlurGallery = ({ settings: initial, tool: initialTool, target, sample, sampleScale = 1, below, onChange, onOk, onCancel }: BlurGalleryProps) => {
  const [s, setS] = useState<BlurGallerySettings>(initial);
  const firstTool = initialTool ?? BLUR_GALLERY_TOOLS.find((t) => pinsOf(initial, t.tool).length)?.tool ?? "field";
  const [tool, setTool] = useState<BlurGalleryTool>(firstTool);
  const [sel, setSel] = useState<PinRef | null>(() => {
    const pins = pinsOf(initial, firstTool);
    return pins.length ? { tool: firstTool, id: pins[pins.length - 1].id } : null;
  });
  const [tab, setTab] = useState<"effects" | "motion" | "noise">("effects");
  const [preview, setPreview] = useState(true);
  const [showPins, setShowPins] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  /** How far along the render in the worker is, in whole percent — null until it says. */
  const [progress, setProgress] = useState<number | null>(null);
  const onProgress = useCallback((fraction: number) => setProgress(Math.round(fraction * 100)), []);
  /** Path Blur: the path being drawn, point by point. */
  const [drawing, setDrawing] = useState<string | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const history = useRef<{ list: BlurGallerySettings[]; at: number }>({ list: [], at: 0 });
  const drag = useRef<Drag | null>(null);
  const sRef = useRef(s);
  sRef.current = s;

  /* ---------- changing settings ---------- */

  /** Record a step to go back to (Ctrl+Z). Changes within half a second (a slider drag) are one step. */
  const remember = (prev: BlurGallerySettings, coalesce: boolean) => {
    const h = history.current;
    const now = Date.now();
    if (coalesce && now - h.at < 500 && h.list.length) {
      h.at = now;
      return;
    }
    h.list.push(prev);
    if (h.list.length > 100) h.list.shift();
    h.at = coalesce ? now : 0;
  };

  const update = (next: BlurGallerySettings, coalesce = true) => {
    remember(sRef.current, coalesce);
    sRef.current = next;
    setS(next);
    onChange(next);
  };

  const undo = () => {
    const prev = history.current.list.pop();
    if (!prev) return;
    history.current.at = 0;
    sRef.current = prev;
    setS(prev);
    onChange(prev);
    setSel((cur) => (cur && pinsOf(prev, cur.tool).some((p) => p.id === cur.id) ? cur : null));
  };

  const listOf = (st: BlurGallerySettings, t: BlurGalleryTool) => st[LIST[t]] as AnyPin[];

  const patchPin = (ref: PinRef, patch: Partial<AnyPin>, coalesce = true) => {
    const cur = sRef.current;
    const list = listOf(cur, ref.tool).map((p) => (p.id === ref.id ? ({ ...p, ...patch } as AnyPin) : p));
    update({ ...cur, [LIST[ref.tool]]: list } as BlurGallerySettings, coalesce);
  };

  const findPin = (ref: PinRef | null): AnyPin | null => (ref ? listOf(s, ref.tool).find((p) => p.id === ref.id) ?? null : null);

  /** The pin the panel shows for a tool: the selected one, else that tool's newest. */
  const panelPin = <T extends AnyPin>(t: BlurGalleryTool): T | null => {
    const list = listOf(s, t);
    if (sel?.tool === t) return (list.find((p) => p.id === sel.id) as T) ?? null;
    return (list[list.length - 1] as T) ?? null;
  };

  const addPin = (t: BlurGalleryTool, at: GalleryPoint = { x: 0.5, y: 0.5 }) => {
    const cur = sRef.current;
    if (listOf(cur, t).length >= GALLERY_LIMITS.pins) return;
    // A new pin starts with the blur of the one selected, as in Photoshop.
    const like = findPin(sel?.tool === t ? sel : null) as (AnyPin & { blur?: number }) | null;
    const blur = like && "blur" in like && typeof like.blur === "number" ? like.blur : 15;
    const pin: AnyPin =
      t === "field" ? newFieldPin(at, blur) : t === "iris" ? { ...newIrisPin(at, blur), ...(like && "rx" in like ? pick(like as IrisBlurPin) : {}) } : t === "tiltShift" ? newTiltShiftPin(at, blur) : t === "spin" ? newSpinPin(at) : newPath();
    update({ ...cur, enabled: { ...cur.enabled, [t]: true }, [LIST[t]]: [...listOf(cur, t), pin] } as BlurGallerySettings, false);
    setTool(t);
    setSel({ tool: t, id: pin.id });
  };

  const removeSelected = () => {
    if (!sel) return;
    const cur = sRef.current;
    if (sel.tool === "path" && sel.point !== undefined) {
      const path = cur.paths.find((p) => p.id === sel.id);
      if (path && path.points.length > 2) {
        patchPin(sel, { points: path.points.filter((_, i) => i !== sel.point) } as Partial<PathBlurPath>, false);
        setSel({ tool: "path", id: sel.id });
        return;
      }
    }
    update({ ...cur, [LIST[sel.tool]]: listOf(cur, sel.tool).filter((p) => p.id !== sel.id) } as BlurGallerySettings, false);
    if (drawing === sel.id) setDrawing(null);
    setSel(null);
  };

  const removeAll = () => {
    const cur = sRef.current;
    update({ ...cur, field: [], iris: [], tiltShift: [], paths: [], spin: [] }, false);
    setSel(null);
    setDrawing(null);
  };

  /** Finish drawing a path: one with fewer than two points is dropped. */
  const finishPath = () => {
    if (!drawing) return;
    const cur = sRef.current;
    let p = cur.paths.find((x) => x.id === drawing);
    // A double-click to finish lands its clicks on the last point too: drop points on top of the one before.
    if (p) {
      const pts = p.points.filter((q, i) => i === 0 || Math.hypot(q.x - p!.points[i - 1].x, q.y - p!.points[i - 1].y) > 0.004);
      if (pts.length !== p.points.length) {
        const id = p.id;
        p = { ...p, points: pts };
        const next = { ...cur, paths: cur.paths.map((x) => (x.id === id ? p! : x)) };
        sRef.current = next;
        setS(next);
        onChange(next);
      }
    }
    if (p && p.points.length < 2) {
      update({ ...sRef.current, paths: sRef.current.paths.filter((x) => x.id !== drawing) }, false);
      setSel(null);
    }
    setDrawing(null);
  };

  /* ---------- the preview ---------- */

  // What the blurs work on: the layer with the filters beneath this one, at full and draft size.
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

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draw = useCallback((px: Pixels) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== px.width) canvas.width = px.width;
    if (canvas.height !== px.height) canvas.height = px.height;
    const ctx = context2d(canvas);
    if (!ctx) return;
    const data = ctx.createImageData(px.width, px.height);
    data.data.set(px.data);
    ctx.putImageData(data, 0, 0);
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
    if (sample && !bases) draw(sample);
  }, [sample, bases, draw]);

  useEffect(() => {
    if (!bases) return;
    const base = dragging ? bases.draft : bases.full;
    if (!preview) {
      draw(base.px);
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
              { img: base.px, stack: [{ settings: s, blendMode: "normal", opacity: 100 }], mask: null, pxScale: base.scale },
              { priority: "interactive", signal: stop.signal, onProgress: dragging ? undefined : onProgress }
            );
            if (live) draw(out);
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
  }, [bases, s, preview, dragging, draw, schedule, onProgress]);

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

  const view = useMemo<View | null>(() => {
    if (!sample) return null;
    const margin = 48;
    const z = Math.min((stage.w - margin) / sample.width, (stage.h - margin) / sample.height, 4);
    const dw = Math.max(40, sample.width * Math.max(z, 0.05));
    const dh = (dw * sample.height) / sample.width;
    return { dw, dh, L: Math.max(dw, dh), k: (dw * sampleScale) / sample.width };
  }, [sample, sampleScale, stage]);

  /* ---------- pointer ---------- */

  const svgRef = useRef<SVGSVGElement>(null);
  const pointer = (e: React.PointerEvent) => {
    const box = svgRef.current?.getBoundingClientRect();
    return box ? { x: e.clientX - box.left, y: e.clientY - box.top } : { x: 0, y: 0 };
  };

  const startDrag = (e: React.PointerEvent, ref: PinRef, handle: Handle, extra: Partial<Drag> = {}) => {
    e.stopPropagation();
    e.preventDefault();
    if (!view) return;
    svgRef.current?.setPointerCapture?.(e.pointerId);
    remember(sRef.current, false);
    history.current.at = Date.now();
    setSel(ref);
    setTool(ref.tool);
    const pin = listOf(sRef.current, ref.tool).find((p) => p.id === ref.id);
    let offset: { x: number; y: number } | undefined;
    if (handle === "move" && pin && "x" in pin) {
      const c = toScreen(view, pin);
      const p = pointer(e);
      offset = { x: p.x - c.x, y: p.y - c.y };
    }
    drag.current = { ref, handle, offset, ...extra };
    setDragging(true);
  };

  /** Apply a drag to the settings (no history step: the drag's start was one). */
  const dragTo = (x: number, y: number) => {
    const d = drag.current;
    if (!d || !view) return;
    const cur = sRef.current;
    const pin = listOf(cur, d.ref.tool).find((p) => p.id === d.ref.id);
    if (!pin) return;
    const set = (patch: Partial<AnyPin>) => {
      const list = listOf(cur, d.ref.tool).map((p) => (p.id === d.ref.id ? ({ ...p, ...patch } as AnyPin) : p));
      const next = { ...cur, [LIST[d.ref.tool]]: list } as BlurGallerySettings;
      sRef.current = next;
      setS(next);
      onChange(next);
    };
    if (d.ref.tool === "path") {
      const path = pin as PathBlurPath;
      if (d.handle === "point" && d.ref.point !== undefined) {
        const pts = path.points.map((q, i) => (i === d.ref.point ? toLayer(view, x, y) : q));
        set({ points: pts } as Partial<PathBlurPath>);
      } else if (d.handle === "startSpeed" || d.handle === "endSpeed") {
        const end = d.handle === "startSpeed" ? path.points[0] : path.points[path.points.length - 1];
        const c = toScreen(view, end);
        const per = view.k * (cur.path.speed / 100);
        if (per > 0) set({ [d.handle]: Math.round(clamp(Math.hypot(x - c.x, y - c.y) / per, 0, GALLERY_LIMITS.endSpeed.max)) } as Partial<PathBlurPath>);
      }
      return;
    }
    const p = pin as Exclude<AnyPin, PathBlurPath>;
    const c = toScreen(view, p);
    const dx = x - c.x;
    const dy = y - c.y;
    switch (d.handle) {
      case "move":
        set(toLayer(view, x - (d.offset?.x ?? 0), y - (d.offset?.y ?? 0)));
        return;
      case "ring": {
        // 0 at the top, growing clockwise.
        let a = Math.atan2(dx, -dy) / (2 * Math.PI);
        if (a < 0) a += 1;
        const prev = ringOf(d.ref.tool, p);
        // Don't wrap from full to empty when dragged past the top.
        if (prev > 0.85 && a < 0.15) a = 1;
        else if (prev < 0.15 && a > 0.85) a = 0;
        set(d.ref.tool === "spin" ? ({ angle: ringValue("spin", a) } as Partial<SpinBlurPin>) : ({ blur: ringValue(d.ref.tool, a) } as Partial<FieldBlurPin>));
        return;
      }
      case "rx":
        set({ rx: clamp(Math.hypot(dx, dy) / view.L, 0.005, 4), rotation: Math.round(angleOf(dx, dy)) } as Partial<IrisBlurPin>);
        return;
      case "ry":
        set({ ry: clamp(Math.hypot(dx, dy) / view.L, 0.005, 4), rotation: norm360(angleOf(dx, dy) + 90) } as Partial<IrisBlurPin>);
        return;
      case "round": {
        const q = p as IrisBlurPin;
        const l = unlocal(c, q.rotation, x, y);
        const sAvg = (Math.abs(l.u) / (q.rx * view.L) + Math.abs(l.w) / (q.ry * view.L)) / 2;
        const sv = clamp(sAvg, Math.SQRT1_2 + 1e-3, 0.97);
        const kk = -Math.LN2 / Math.log(sv);
        set({ roundness: Math.round(clamp(((kk - 2) / 22) * 100, 0, 100)) } as Partial<IrisBlurPin>);
        return;
      }
      case "feather": {
        const q = p as IrisBlurPin | SpinBlurPin;
        const l = unlocal(c, q.rotation, x, y);
        const kk = "roundness" in q ? superK(q.roundness) : 2;
        const u = Math.abs(l.u) / (q.rx * view.L);
        const w = Math.abs(l.w) / (q.ry * view.L);
        const dist = kk === 2 ? Math.hypot(u, w) : (u ** kk + w ** kk) ** (1 / kk);
        set({ feather: Math.round(clamp((1 - dist) * 100, 0, 100)) } as Partial<IrisBlurPin>);
        return;
      }
      case "focus": {
        const q = p as TiltShiftPin;
        const n = { x: Math.sin(q.angle * RAD), y: Math.cos(q.angle * RAD) };
        set({ focus: clamp(Math.abs(dx * n.x + dy * n.y) / view.L, 0, 4) } as Partial<TiltShiftPin>);
        return;
      }
      case "fade": {
        const q = p as TiltShiftPin;
        const n = { x: Math.sin(q.angle * RAD), y: Math.cos(q.angle * RAD) };
        set({ feather: clamp(Math.abs(dx * n.x + dy * n.y) / view.L - q.focus, 0, 4) } as Partial<TiltShiftPin>);
        return;
      }
      case "rotate":
        set({ angle: norm360(angleOf(dx, dy) + ((d.sign ?? 1) < 0 ? 180 : 0)) } as Partial<TiltShiftPin>);
        return;
      default:
    }
  };

  const onStageDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0 || !view) return;
    const p = pointer(e);
    const at = toLayer(view, p.x, p.y);
    if (tool === "path") {
      const cur = sRef.current;
      if (drawing) {
        const path = cur.paths.find((x) => x.id === drawing);
        if (path && path.points.length < GALLERY_LIMITS.points) {
          patchPin({ tool: "path", id: drawing }, { points: [...path.points, at] } as Partial<PathBlurPath>, false);
          setSel({ tool: "path", id: drawing, point: path.points.length });
        }
        return;
      }
      if (cur.paths.length >= GALLERY_LIMITS.pins) return;
      const path: PathBlurPath = { ...newPath([at]) };
      update({ ...cur, enabled: { ...cur.enabled, path: true }, paths: [...cur.paths, path] }, false);
      setSel({ tool: "path", id: path.id, point: 0 });
      setDrawing(path.id);
      return;
    }
    addPin(tool, at);
  };

  const onStageMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const p = pointer(e);
    if (drag.current) dragTo(p.x, p.y);
    else if (drawing) setHover(p);
  };

  const onStageUp = () => {
    if (!drag.current) return;
    drag.current = null;
    setDragging(false);
  };

  /** Clicking a selected path's line adds a point there. */
  const onPathLineDown = (e: React.PointerEvent, path: PathBlurPath) => {
    if (!view || drawing) return;
    e.stopPropagation();
    if (sel?.tool !== "path" || sel.id !== path.id) {
      setSel({ tool: "path", id: path.id });
      setTool("path");
      return;
    }
    const p = pointer(e);
    // Insert after the point whose stretch of the curve is nearest.
    let best = 0;
    let bestD = Infinity;
    for (let i = 0; i < path.points.length - 1; i += 1) {
      const a = toScreen(view, path.points[i]);
      const b = toScreen(view, path.points[i + 1]);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / Math.max(1e-6, dx * dx + dy * dy), 0, 1);
      const d = Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (path.points.length >= GALLERY_LIMITS.points) return;
    const pts = [...path.points.slice(0, best + 1), toLayer(view, p.x, p.y), ...path.points.slice(best + 1)];
    patchPin({ tool: "path", id: path.id }, { points: pts } as Partial<PathBlurPath>, false);
    const ref = { tool: "path" as const, id: path.id, point: best + 1 };
    setSel(ref);
    startDrag(e, ref, "point");
  };

  /* ---------- keys ---------- */

  const okRef = useRef(() => onOk(sRef.current));
  okRef.current = () => {
    finishPath();
    // A path still being drawn with one point is dropped.
    const cur = sRef.current;
    onOk({ ...cur, paths: cur.paths.filter((p) => p.points.length >= 2) });
  };
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    const typing = !!t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA");
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      if (drawing) finishPath();
      else onCancel();
      return;
    }
    if (e.key === "Enter" && !(t && t.tagName === "BUTTON")) {
      e.preventDefault();
      if (drawing) finishPath();
      else okRef.current();
      return;
    }
    if (typing && t?.getAttribute("type") !== "checkbox" && t?.getAttribute("type") !== "range") return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
      e.preventDefault();
      undo();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeSelected();
    } else if (e.key.toLowerCase() === "p") {
      setPreview((v) => !v);
    } else if (e.key.toLowerCase() === "h") {
      setShowPins((v) => !v);
    }
  };
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    rootRef.current?.focus();
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      previous?.focus?.();
    };
  }, []);

  /* ---------- drawing the pins ---------- */

  const handleProps = (ref: PinRef, handle: Handle, extra?: Partial<Drag>): HandleBind => ({
    onPointerDown: (e: React.PointerEvent) => startDrag(e, ref, handle, extra),
    style: { cursor: handle === "move" ? "move" : handle === "ring" || handle === "rotate" ? "grab" : "pointer" },
  });

  /** A pin's centre and the ring round it. */
  const pinCentre = (t: BlurGalleryTool, pin: Exclude<AnyPin, PathBlurPath>, index: number) => {
    if (!view) return null;
    const c = toScreen(view, pin);
    const ref = { tool: t, id: pin.id };
    const selected = sel?.tool === t && sel.id === pin.id;
    const label = `${galleryToolLabel(t)} pin ${index + 1}`;
    const frac = ringOf(t, pin);
    const circ = 2 * Math.PI * RING;
    const value = t === "spin" ? `${(pin as SpinBlurPin).angle}°` : `${(pin as FieldBlurPin).blur} px`;
    return (
      <g>
        {selected && (
          <>
            <circle cx={c.x} cy={c.y} r={RING} fill="none" stroke="rgba(0,0,0,.55)" strokeWidth={6} />
            <circle
              cx={c.x}
              cy={c.y}
              r={RING}
              fill="none"
              stroke="rgba(255,255,255,.35)"
              strokeWidth={4}
              aria-label={`${label} ${t === "spin" ? "blur angle" : "blur"} ring, ${value}`}
              role="slider"
              aria-valuenow={t === "spin" ? (pin as SpinBlurPin).angle : (pin as FieldBlurPin).blur}
              {...handleProps(ref, "ring")}
            />
            <circle
              cx={c.x}
              cy={c.y}
              r={RING}
              fill="none"
              stroke="#fff"
              strokeWidth={4}
              strokeDasharray={`${frac * circ} ${circ}`}
              transform={`rotate(-90 ${c.x} ${c.y})`}
              pointerEvents="none"
            />
            <text x={c.x} y={c.y - RING - 8} textAnchor="middle" fontSize={11} fill="#fff" stroke="#000" strokeWidth={3} paintOrder="stroke" pointerEvents="none">
              {value}
            </text>
          </>
        )}
        <circle
          cx={c.x}
          cy={c.y}
          r={selected ? 7 : 6}
          fill={selected ? "var(--accent, #3b82f6)" : "rgba(255,255,255,.9)"}
          stroke="#000"
          strokeWidth={1.5}
          role="button"
          aria-label={label}
          aria-pressed={selected}
          {...handleProps(ref, "move")}
        />
        <circle cx={c.x} cy={c.y} r={2} fill={selected ? "#fff" : "#000"} pointerEvents="none" />
      </g>
    );
  };

  const overlay = (): ReactNode => {
    if (!view || !showPins) return null;
    const off = (t: BlurGalleryTool) => !s.enabled[t];
    const nodes: ReactNode[] = [];
    // Shapes first, centres on top.
    s.iris.forEach((pin, i) => {
      const c = toScreen(view, pin);
      const a = pin.rx * view.L;
      const b = pin.ry * view.L;
      const kk = superK(pin.roundness);
      const selected = sel?.tool === "iris" && sel.id === pin.id;
      const ref = { tool: "iris" as const, id: pin.id };
      const inner = 1 - pin.feather / 100;
      const sv = 2 ** (-1 / kk);
      nodes.push(
        <g key={`iris-${pin.id}`} opacity={off("iris") ? 0.35 : 1}>
          <path d={ellipsePath(c, a, b, pin.rotation, kk)} fill="none" stroke="#000" strokeOpacity={0.5} strokeWidth={3} pointerEvents="none" />
          <path d={ellipsePath(c, a, b, pin.rotation, kk)} fill="none" stroke="#fff" strokeWidth={selected ? 1.5 : 1} pointerEvents="none" />
          {selected && (
            <>
              <path d={ellipsePath(c, a, b, pin.rotation, kk, inner)} fill="none" stroke="#fff" strokeDasharray="3 4" strokeWidth={1} pointerEvents="none" />
              <Dot {...local(c, pin.rotation, a, 0)} label={`Iris Blur pin ${i + 1} width and rotation`} {...handleProps(ref, "rx")} />
              <Dot {...local(c, pin.rotation, -a, 0)} label={`Iris Blur pin ${i + 1} width and rotation (left)`} {...handleProps(ref, "rx")} />
              <Dot {...local(c, pin.rotation, 0, b)} label={`Iris Blur pin ${i + 1} height and rotation`} {...handleProps(ref, "ry")} />
              <Dot {...local(c, pin.rotation, 0, -b)} label={`Iris Blur pin ${i + 1} height and rotation (top)`} {...handleProps(ref, "ry")} />
              <Dot {...local(c, pin.rotation, a * sv, -b * sv)} square r={4} label={`Iris Blur pin ${i + 1} roundness`} {...handleProps(ref, "round")} />
              {[
                [1, 1],
                [-1, 1],
                [1, -1],
                [-1, -1],
              ].map(([su, sw]) => (
                <Dot
                  key={`${su}${sw}`}
                  {...local(c, pin.rotation, su * a * sv * inner, sw * b * sv * inner)}
                  r={3.5}
                  label={`Iris Blur pin ${i + 1} feather`}
                  {...handleProps(ref, "feather")}
                />
              ))}
            </>
          )}
        </g>
      );
    });
    s.spin.forEach((pin, i) => {
      const c = toScreen(view, pin);
      const a = pin.rx * view.L;
      const b = pin.ry * view.L;
      const selected = sel?.tool === "spin" && sel.id === pin.id;
      const ref = { tool: "spin" as const, id: pin.id };
      const inner = 1 - pin.feather / 100;
      nodes.push(
        <g key={`spin-${pin.id}`} opacity={off("spin") ? 0.35 : 1}>
          <path d={ellipsePath(c, a, b, pin.rotation)} fill="none" stroke="#000" strokeOpacity={0.5} strokeWidth={3} pointerEvents="none" />
          <path d={ellipsePath(c, a, b, pin.rotation)} fill="none" stroke="#fff" strokeWidth={selected ? 1.5 : 1} pointerEvents="none" />
          {selected && (
            <>
              <path d={ellipsePath(c, a, b, pin.rotation, 2, inner)} fill="none" stroke="#fff" strokeDasharray="3 4" strokeWidth={1} pointerEvents="none" />
              <Dot {...local(c, pin.rotation, a, 0)} label={`Spin Blur pin ${i + 1} width and rotation`} {...handleProps(ref, "rx")} />
              <Dot {...local(c, pin.rotation, -a, 0)} label={`Spin Blur pin ${i + 1} width and rotation (left)`} {...handleProps(ref, "rx")} />
              <Dot {...local(c, pin.rotation, 0, b)} label={`Spin Blur pin ${i + 1} height and rotation`} {...handleProps(ref, "ry")} />
              <Dot {...local(c, pin.rotation, 0, -b)} label={`Spin Blur pin ${i + 1} height and rotation (top)`} {...handleProps(ref, "ry")} />
              {[45, 135, 225, 315].map((deg) => (
                <Dot
                  key={deg}
                  {...local(c, pin.rotation, Math.cos(deg * RAD) * a * inner, Math.sin(deg * RAD) * b * inner)}
                  r={3.5}
                  label={`Spin Blur pin ${i + 1} feather`}
                  {...handleProps(ref, "feather")}
                />
              ))}
            </>
          )}
        </g>
      );
    });
    s.tiltShift.forEach((pin, i) => {
      const c = toScreen(view, pin);
      const t = { x: Math.cos(pin.angle * RAD), y: -Math.sin(pin.angle * RAD) };
      const n = { x: Math.sin(pin.angle * RAD), y: Math.cos(pin.angle * RAD) };
      const far = Math.hypot(view.dw, view.dh) * 1.5;
      const line = (d: number, dash: boolean, key: string) => (
        <g key={key} pointerEvents="none">
          <line x1={c.x + n.x * d - t.x * far} y1={c.y + n.y * d - t.y * far} x2={c.x + n.x * d + t.x * far} y2={c.y + n.y * d + t.y * far} stroke="#000" strokeOpacity={0.5} strokeWidth={3} />
          <line
            x1={c.x + n.x * d - t.x * far}
            y1={c.y + n.y * d - t.y * far}
            x2={c.x + n.x * d + t.x * far}
            y2={c.y + n.y * d + t.y * far}
            stroke="#fff"
            strokeWidth={1}
            strokeDasharray={dash ? "6 5" : undefined}
          />
        </g>
      );
      const f = pin.focus * view.L;
      const e = (pin.focus + pin.feather) * view.L;
      const selected = sel?.tool === "tiltShift" && sel.id === pin.id;
      const ref = { tool: "tiltShift" as const, id: pin.id };
      const R = 60;
      nodes.push(
        <g key={`tilt-${pin.id}`} opacity={off("tiltShift") ? 0.35 : 1}>
          {line(f, false, "f+")}
          {line(-f, false, "f-")}
          {line(e, true, "e+")}
          {line(-e, true, "e-")}
          {selected && (
            <>
              <Dot x={c.x + n.x * f} y={c.y + n.y * f} label={`Tilt-Shift pin ${i + 1} focus band`} {...handleProps(ref, "focus")} />
              <Dot x={c.x - n.x * f} y={c.y - n.y * f} label={`Tilt-Shift pin ${i + 1} focus band (top)`} {...handleProps(ref, "focus")} />
              <Dot x={c.x + n.x * e} y={c.y + n.y * e} r={3.5} label={`Tilt-Shift pin ${i + 1} feather`} {...handleProps(ref, "fade")} />
              <Dot x={c.x - n.x * e} y={c.y - n.y * e} r={3.5} label={`Tilt-Shift pin ${i + 1} feather (top)`} {...handleProps(ref, "fade")} />
              <Dot x={c.x + t.x * R} y={c.y + t.y * R} square label={`Tilt-Shift pin ${i + 1} rotation`} {...handleProps(ref, "rotate", { sign: 1 })} />
              <Dot x={c.x - t.x * R} y={c.y - t.y * R} square label={`Tilt-Shift pin ${i + 1} rotation (left)`} {...handleProps(ref, "rotate", { sign: -1 })} />
            </>
          )}
        </g>
      );
    });
    s.paths.forEach((path, i) => {
      const pts = path.points.map((q) => toScreen(view, q));
      const poly = pathPolyline(pts, 12);
      const d = poly.length ? `M${poly.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join("L")}` : "";
      const selected = sel?.tool === "path" && sel.id === path.id;
      const label = `Path Blur path ${i + 1}`;
      // The arrow at the end shows which way things move.
      const last = poly[poly.length - 1];
      const prev = poly[Math.max(0, poly.length - 2)];
      const ang = last && prev ? Math.atan2(last.y - prev.y, last.x - prev.x) : 0;
      const arrow = (q: { x: number; y: number }, a: number, size: number) =>
        `M${q.x + Math.cos(a) * size},${q.y + Math.sin(a) * size}L${q.x + Math.cos(a + 2.5) * size},${q.y + Math.sin(a + 2.5) * size}L${q.x + Math.cos(a - 2.5) * size},${q.y + Math.sin(a - 2.5) * size}Z`;
      const per = view.k * (s.path.speed / 100);
      const ends: { handle: "startSpeed" | "endSpeed"; at: { x: number; y: number }; dir: number; len: number }[] = [];
      if (pts.length >= 2 && poly.length >= 2) {
        const a0 = Math.atan2(poly[1].y - poly[0].y, poly[1].x - poly[0].x);
        ends.push({ handle: "startSpeed", at: pts[0], dir: a0, len: path.startSpeed * per });
        ends.push({ handle: "endSpeed", at: pts[pts.length - 1], dir: ang, len: path.endSpeed * per });
      }
      const ref = { tool: "path" as const, id: path.id };
      nodes.push(
        <g key={`path-${path.id}`} opacity={off("path") ? 0.35 : 1}>
          <path d={d} fill="none" stroke="#000" strokeOpacity={0.5} strokeWidth={3} pointerEvents="none" />
          <path d={d} fill="none" stroke={selected ? "#fff" : "rgba(255,255,255,.85)"} strokeWidth={selected ? 2 : 1.25} pointerEvents="none" />
          <path d={d} fill="none" stroke="transparent" strokeWidth={12} role="button" aria-label={label} onPointerDown={(e) => onPathLineDown(e, path)} style={{ cursor: selected ? "copy" : "pointer" }} />
          {last && pts.length >= 2 && <path d={arrow(last, ang, 9)} fill="#fff" stroke="#000" strokeWidth={1} pointerEvents="none" />}
          {selected &&
            ends.map((e) => {
              const tip = { x: e.at.x + Math.cos(e.dir) * e.len, y: e.at.y + Math.sin(e.dir) * e.len };
              return (
                <g key={e.handle}>
                  <line x1={e.at.x} y1={e.at.y} x2={tip.x} y2={tip.y} stroke="#ff3b30" strokeWidth={2} pointerEvents="none" />
                  <Dot x={tip.x} y={tip.y} r={4} color="#ff3b30" label={`${label} ${e.handle === "startSpeed" ? "start" : "end"} point speed`} {...handleProps(ref, e.handle)} />
                </g>
              );
            })}
          {(selected || drawing === path.id) &&
            pts.map((q, k) => (
              <Dot
                key={k}
                x={q.x}
                y={q.y}
                r={sel?.point === k ? 5 : 4}
                color={sel?.point === k ? "var(--accent, #3b82f6)" : "#fff"}
                label={`${label} point ${k + 1}`}
                {...handleProps({ tool: "path", id: path.id, point: k }, "point")}
              />
            ))}
          {!selected && drawing !== path.id && pts[0] && (
            <circle cx={pts[0].x} cy={pts[0].y} r={3} fill="#fff" stroke="#000" pointerEvents="none" />
          )}
          {drawing === path.id && hover && pts.length > 0 && (
            <line x1={pts[pts.length - 1].x} y1={pts[pts.length - 1].y} x2={hover.x} y2={hover.y} stroke="#fff" strokeDasharray="4 4" pointerEvents="none" />
          )}
        </g>
      );
    });
    s.field.forEach((pin, i) => nodes.push(<g key={`field-${pin.id}`} opacity={off("field") ? 0.35 : 1}>{pinCentre("field", pin, i)}</g>));
    s.iris.forEach((pin, i) => nodes.push(<g key={`irisc-${pin.id}`} opacity={off("iris") ? 0.35 : 1}>{pinCentre("iris", pin, i)}</g>));
    s.tiltShift.forEach((pin, i) => nodes.push(<g key={`tiltc-${pin.id}`} opacity={off("tiltShift") ? 0.35 : 1}>{pinCentre("tiltShift", pin, i)}</g>));
    s.spin.forEach((pin, i) => nodes.push(<g key={`spinc-${pin.id}`} opacity={off("spin") ? 0.35 : 1}>{pinCentre("spin", pin, i)}</g>));
    return nodes;
  };

  /* ---------- the panel ---------- */

  const toggleTool = (t: BlurGalleryTool, on: boolean) => update({ ...s, enabled: { ...s.enabled, [t]: on } }, false);
  const activate = (t: BlurGalleryTool) => {
    finishPath();
    setTool(t);
    const pins = listOf(s, t);
    if (sel?.tool !== t) setSel(pins.length ? { tool: t, id: pins[pins.length - 1].id } : null);
  };

  const pinButtons = (t: BlurGalleryTool, pin: AnyPin | null) => (
    <div className="flex gap-1.5">
      <Button variant="ghost" onClick={() => addPin(t)} title={t === "path" ? "Add a path across the middle" : "Add a pin in the middle (or click the picture)"}>
        {t === "path" ? "Add path" : "Add pin"}
      </Button>
      {pin && (
        <Button
          variant="ghost"
          onClick={() => {
            const cur = sRef.current;
            update({ ...cur, [LIST[t]]: listOf(cur, t).filter((p) => p.id !== pin.id) } as BlurGallerySettings, false);
            setSel(null);
          }}
        >
          {t === "path" ? "Delete path" : "Delete pin"}
        </Button>
      )}
    </div>
  );

  const hint = (text: string) => <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">{text}</p>;
  const sizePct = (v: number) => Math.round(v * 1000) / 10;

  const fieldPin = panelPin<FieldBlurPin>("field");
  const irisPin = panelPin<IrisBlurPin>("iris");
  const tiltPin = panelPin<TiltShiftPin>("tiltShift");
  const pathSel = panelPin<PathBlurPath>("path");
  const spinPin = panelPin<SpinBlurPin>("spin");
  const ref = (t: BlurGalleryTool, pin: AnyPin): PinRef => ({ tool: t, id: pin.id });
  const d = defaultBlurGallery();

  const sections: Record<BlurGalleryTool, ReactNode> = {
    field: fieldPin ? (
      <>
        <Range label="Blur" value={fieldPin.blur} {...GALLERY_LIMITS.blur} suffix=" px" resetTo={15} onChange={(blur) => patchPin(ref("field", fieldPin), { blur })} />
        {hint("Add more pins and give each its own blur: the blur blends between them. Set a pin to 0 px to keep that spot sharp.")}
        {pinButtons("field", fieldPin)}
      </>
    ) : (
      <>
        {hint("Click the picture to add a pin.")}
        {pinButtons("field", null)}
      </>
    ),
    iris: irisPin ? (
      <>
        <Range label="Blur" value={irisPin.blur} {...GALLERY_LIMITS.blur} suffix=" px" resetTo={15} onChange={(blur) => patchPin(ref("iris", irisPin), { blur })} />
        <Range label="Focus" value={irisPin.focus} min={0} max={100} suffix=" %" resetTo={100} onChange={(focus) => patchPin(ref("iris", irisPin), { focus })} />
        <Range label="Feather" value={irisPin.feather} min={0} max={100} suffix=" %" resetTo={45} onChange={(feather) => patchPin(ref("iris", irisPin), { feather })} />
        <Range label="Roundness" value={irisPin.roundness} min={0} max={100} suffix=" %" resetTo={0} onChange={(roundness) => patchPin(ref("iris", irisPin), { roundness })} />
        <Range label="Width" value={sizePct(irisPin.rx)} min={0.5} max={100} step={0.1} suffix=" %" onChange={(v) => patchPin(ref("iris", irisPin), { rx: v / 100 })} />
        <Range label="Height" value={sizePct(irisPin.ry)} min={0.5} max={100} step={0.1} suffix=" %" onChange={(v) => patchPin(ref("iris", irisPin), { ry: v / 100 })} />
        <Range label="Rotation" value={irisPin.rotation} min={-180} max={180} suffix="°" resetTo={0} onChange={(rotation) => patchPin(ref("iris", irisPin), { rotation })} />
        {pinButtons("iris", irisPin)}
      </>
    ) : (
      <>
        {hint("Click the picture to place an iris where the subject is.")}
        {pinButtons("iris", null)}
      </>
    ),
    tiltShift: tiltPin ? (
      <>
        <Range label="Blur" value={tiltPin.blur} {...GALLERY_LIMITS.blur} suffix=" px" resetTo={15} onChange={(blur) => patchPin(ref("tiltShift", tiltPin), { blur })} />
        <Range label="Distortion" value={tiltPin.distortion} {...GALLERY_LIMITS.distortion} suffix=" %" resetTo={0} onChange={(distortion) => patchPin(ref("tiltShift", tiltPin), { distortion })} />
        <Check label="Symmetric Distortion" checked={tiltPin.symmetric} onChange={(symmetric) => patchPin(ref("tiltShift", tiltPin), { symmetric }, false)} />
        <Range label="Angle" value={tiltPin.angle} min={-180} max={180} suffix="°" resetTo={0} onChange={(angle) => patchPin(ref("tiltShift", tiltPin), { angle })} />
        <Range label="Focus band" value={sizePct(tiltPin.focus)} min={0} max={100} step={0.1} suffix=" %" onChange={(v) => patchPin(ref("tiltShift", tiltPin), { focus: v / 100 })} />
        <Range label="Feather" value={sizePct(tiltPin.feather)} min={0} max={100} step={0.1} suffix=" %" onChange={(v) => patchPin(ref("tiltShift", tiltPin), { feather: v / 100 })} />
        {pinButtons("tiltShift", tiltPin)}
      </>
    ) : (
      <>
        {hint("Click the picture to place the sharp band.")}
        {pinButtons("tiltShift", null)}
      </>
    ),
    path: (
      <>
        <Select
          label="Mode"
          value={s.path.flash}
          onChange={(flash) => update({ ...s, path: { ...s.path, flash } }, false)}
          options={[
            { label: "Basic Blur", value: "basic" },
            { label: "Rear Sync Flash", value: "rearSync" },
          ]}
        />
        <Range label="Speed" value={s.path.speed} {...GALLERY_LIMITS.speed} suffix=" %" resetTo={d.path.speed} onChange={(speed) => update({ ...s, path: { ...s.path, speed } })} />
        <Range label="Taper" value={s.path.taper} min={0} max={100} suffix=" %" resetTo={0} onChange={(taper) => update({ ...s, path: { ...s.path, taper } })} />
        <Check label="Centered Blur" checked={s.path.centered} onChange={(centered) => update({ ...s, path: { ...s.path, centered } }, false)} title="Blur both ways from each pixel, rather than only behind it" />
        {pathSel ? (
          <>
            <Range label="Start Point Speed" value={pathSel.startSpeed} {...GALLERY_LIMITS.endSpeed} suffix=" px" resetTo={60} onChange={(startSpeed) => patchPin(ref("path", pathSel), { startSpeed })} />
            <Range label="End Point Speed" value={pathSel.endSpeed} {...GALLERY_LIMITS.endSpeed} suffix=" px" resetTo={60} onChange={(endSpeed) => patchPin(ref("path", pathSel), { endSpeed })} />
          </>
        ) : null}
        {hint(
          drawing
            ? "Click to add points. Double-click, or press Enter, to finish the path."
            : "Click the picture to draw a path. Drag its points to reshape it; click a selected path to add a point; drag the red arrows to set each end's speed."
        )}
        {pinButtons("path", pathSel)}
      </>
    ),
    spin: spinPin ? (
      <>
        <Range label="Blur Angle" value={spinPin.angle} {...GALLERY_LIMITS.spinAngle} suffix="°" resetTo={15} onChange={(angle) => patchPin(ref("spin", spinPin), { angle })} />
        <Range label="Feather" value={spinPin.feather} min={0} max={100} suffix=" %" resetTo={12} onChange={(feather) => patchPin(ref("spin", spinPin), { feather })} />
        <Range label="Width" value={sizePct(spinPin.rx)} min={0.5} max={100} step={0.1} suffix=" %" onChange={(v) => patchPin(ref("spin", spinPin), { rx: v / 100 })} />
        <Range label="Height" value={sizePct(spinPin.ry)} min={0.5} max={100} step={0.1} suffix=" %" onChange={(v) => patchPin(ref("spin", spinPin), { ry: v / 100 })} />
        <Range label="Rotation" value={spinPin.rotation} min={-180} max={180} suffix="°" resetTo={0} onChange={(rotation) => patchPin(ref("spin", spinPin), { rotation })} />
        {pinButtons("spin", spinPin)}
      </>
    ) : (
      <>
        {hint("Click the picture to place a spin over a wheel or fan; squash and turn the ellipse to match its perspective.")}
        {pinButtons("spin", null)}
      </>
    ),
  };

  const fx = s.effects;
  const mo = s.motion;
  const nz = s.noise;
  const lensOn = (s.enabled.field && s.field.length > 0) || (s.enabled.iris && s.iris.length > 0) || (s.enabled.tiltShift && s.tiltShift.length > 0);
  const motionOn = (s.enabled.path && s.paths.length > 0) || (s.enabled.spin && s.spin.length > 0);

  const tabs: Record<typeof tab, ReactNode> = {
    effects: (
      <>
        {!lensOn && hint("Effects apply to Field Blur, Iris Blur and Tilt-Shift.")}
        <Range label="Light Bokeh" value={fx.bokeh} min={0} max={100} suffix=" %" resetTo={0} onChange={(bokeh) => update({ ...s, effects: { ...fx, bokeh } })} />
        <Range label="Bokeh Color" value={fx.bokehColor} min={0} max={100} suffix=" %" resetTo={0} onChange={(bokehColor) => update({ ...s, effects: { ...fx, bokehColor } })} />
        <Range label="Light Range (from)" value={fx.lightLow} {...GALLERY_LIMITS.levels} resetTo={191} onChange={(lightLow) => update({ ...s, effects: { ...fx, lightLow: Math.min(lightLow, fx.lightHigh) } })} />
        <Range label="Light Range (to)" value={fx.lightHigh} {...GALLERY_LIMITS.levels} resetTo={255} onChange={(lightHigh) => update({ ...s, effects: { ...fx, lightHigh: Math.max(lightHigh, fx.lightLow) } })} />
        <div
          aria-hidden="true"
          className="relative h-2 rounded"
          style={{ background: "linear-gradient(to right, #000, #fff)" }}
        >
          <span className="absolute top-0 h-2 border-x-2 border-[var(--accent)]" style={{ left: `${(fx.lightLow / 255) * 100}%`, width: `${((fx.lightHigh - fx.lightLow) / 255) * 100}%` }} />
        </div>
      </>
    ),
    motion: (
      <>
        {!motionOn && hint("Motion Effects apply to Path Blur and Spin Blur.")}
        <Range label="Strobe Strength" value={mo.strobeStrength} min={0} max={100} suffix=" %" resetTo={0} onChange={(strobeStrength) => update({ ...s, motion: { ...mo, strobeStrength } })} />
        <Range label="Strobe Flashes" value={mo.strobeFlashes} {...GALLERY_LIMITS.flashes} resetTo={2} onChange={(strobeFlashes) => update({ ...s, motion: { ...mo, strobeFlashes } })} />
        <Range label="Strobe Flash Duration" value={mo.strobeDuration} {...GALLERY_LIMITS.duration} suffix="°" resetTo={10} onChange={(strobeDuration) => update({ ...s, motion: { ...mo, strobeDuration } })} />
      </>
    ),
    noise: (
      <>
        <SegmentedControl<BlurGalleryNoiseType>
          label="Type"
          value={nz.type}
          onChange={(type) => update({ ...s, noise: { ...nz, type } }, false)}
          options={[
            { label: "Uniform", value: "uniform" },
            { label: "Gaussian", value: "gaussian" },
            { label: "Grain", value: "grain" },
          ]}
        />
        <Range label="Amount" value={nz.amount} min={0} max={100} suffix=" %" resetTo={0} onChange={(amount) => update({ ...s, noise: { ...nz, amount } })} />
        <Range label="Size" value={nz.size} min={0} max={100} suffix=" %" resetTo={25} onChange={(size) => update({ ...s, noise: { ...nz, size } })} />
        <Range label="Roughness" value={nz.roughness} min={0} max={100} suffix=" %" resetTo={50} onChange={(roughness) => update({ ...s, noise: { ...nz, roughness } })} />
        <Range label="Color" value={nz.color} min={0} max={100} suffix=" %" resetTo={0} onChange={(color) => update({ ...s, noise: { ...nz, color } })} />
        <Range label="Highlights" value={nz.highlights} min={0} max={100} suffix=" %" resetTo={100} onChange={(highlights) => update({ ...s, noise: { ...nz, highlights } })} />
        {hint("Grain goes only where the picture is blurred, so blurred areas match the grain of the sharp ones.")}
      </>
    ),
  };

  const cursor = tool === "path" ? "crosshair" : "copy";

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Blur Gallery"
      tabIndex={-1}
      className="fixed inset-0 z-[70] flex flex-col bg-[var(--bg)] text-[var(--text)] outline-none"
    >
      <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
        <h2 className="text-[13px] font-semibold">Blur Gallery</h2>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-faint)]">{target}</span>
        <Check label="Preview (P)" checked={preview} onChange={setPreview} />
        <Check label="Show pins (H)" checked={showPins} onChange={setShowPins} />
        <Check label="High Quality" checked={s.highQuality} onChange={(highQuality) => update({ ...s, highQuality }, false)} title="More blur levels and motion samples: smoother, slower" />
        <Button variant="ghost" onClick={removeAll} title="Remove every pin and path">
          Remove All Pins
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" onClick={() => okRef.current()}>
          OK
        </Button>
      </header>
      <div className="flex min-h-0 flex-1">
        <div ref={stageRef} className="relative flex min-w-0 flex-1 items-center justify-center overflow-hidden" style={{ background: "var(--canvas-bg)" }}>
          {sample && view ? (
            <div
              className="relative shrink-0 shadow-xl"
              style={{
                width: view.dw,
                height: view.dh,
                backgroundImage:
                  "linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)",
                backgroundSize: "16px 16px",
                backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
                backgroundColor: "#fff",
              }}
            >
              <canvas
                ref={canvasRef}
                width={sample.width}
                height={sample.height}
                role="img"
                aria-label="Blur Gallery preview"
                style={{ display: "block", width: view.dw, height: view.dh }}
              />
              <svg
                ref={svgRef}
                width={view.dw}
                height={view.dh}
                className="absolute inset-0 touch-none overflow-visible"
                style={{ cursor }}
                role="application"
                aria-label={`Blur Gallery pins — click to add ${tool === "path" ? "a path point" : `a ${galleryToolLabel(tool)} pin`}`}
                onPointerDown={onStageDown}
                onPointerMove={onStageMove}
                onPointerUp={onStageUp}
                onPointerCancel={onStageUp}
                onPointerLeave={() => setHover(null)}
                onDoubleClick={() => drawing && finishPath()}
              >
                <rect width={view.dw} height={view.dh} fill="transparent" />
                {overlay()}
              </svg>
            </div>
          ) : (
            <p className="px-6 text-center text-[11px] text-[var(--text-faint)]">
              {sample === null ? "Loading the layer… (or its pixels can't be read in this browser — the result still applies on OK)" : ""}
            </p>
          )}
          <div className="pointer-events-none absolute bottom-2 left-3 text-[10.5px] text-[var(--text-faint)]">
            {sample && !bases ? "Preparing the layer…" : busy ? (dragging ? "Rendering draft…" : progress !== null && progress > 0 ? `Rendering… ${progress} %` : "Rendering…") : preview ? "" : "Preview off"}
          </div>
        </div>
        <aside className="flex w-72 shrink-0 flex-col overflow-y-auto border-l border-[var(--border)] bg-[var(--surface)]" aria-label="Blur Tools">
          <h3 className="px-3 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">Blur Tools</h3>
          {BLUR_GALLERY_TOOLS.map(({ tool: t, description }) => (
            <ToolSection
              key={t}
              tool={t}
              active={tool === t}
              enabled={s.enabled[t]}
              count={listOf(s, t).length}
              onActivate={() => activate(t)}
              onToggle={(on) => toggleTool(t, on)}
            >
              {hint(description)}
              {sections[t]}
            </ToolSection>
          ))}
          <div role="tablist" aria-label="Blur effects" className="mt-2 flex gap-0.5 border-b border-[var(--border)] px-3">
            {(
              [
                ["effects", "Effects"],
                ["motion", "Motion Effects"],
                ["noise", "Noise"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`-mb-px border-b-2 px-2 py-1.5 text-[11px] font-medium ${tab === id ? "border-[var(--accent)] text-[var(--text)]" : "border-transparent text-[var(--text-dim)] hover:text-[var(--text)]"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <div role="tabpanel" aria-label={tab === "effects" ? "Effects" : tab === "motion" ? "Motion Effects" : "Noise"} className="flex flex-col gap-3 p-3">
            {tabs[tab]}
          </div>
          <p className="mt-auto border-t border-[var(--border)] p-3 text-[10px] leading-relaxed text-[var(--text-faint)]">
            Delete removes the selected pin · P preview · H hide pins · {navigator.platform?.includes("Mac") ? "⌘" : "Ctrl+"}Z undo · Enter OK · Esc cancel
          </p>
        </aside>
      </div>
    </div>
  );
};

/** What a new iris copies from the selected one: its shape, not its place. */
const pick = (p: IrisBlurPin): Partial<IrisBlurPin> => ({ rx: p.rx, ry: p.ry, rotation: p.rotation, roundness: p.roundness, feather: p.feather, focus: p.focus });

export default BlurGallery;
