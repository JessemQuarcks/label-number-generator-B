/**
 * Filter ▸ Filter Gallery: the workspace, laid out as in Photoshop — the
 * preview on the left, the filters by folder in the middle, the chosen
 * filter's settings and the effect layers on the right.
 *
 *  - Click a filter to put it on the selected effect layer; Shift-click to
 *    add it as a new layer on top. Its settings appear on the right.
 *  - Effect layers apply bottom to top. The eye hides one; drag (or the
 *    arrows) to reorder; New duplicates the selected layer.
 *  - Beyond Photoshop: thumbnails show your own picture, filters can be
 *    searched, each layer has an opacity and blend mode, and Split compares
 *    before and after side by side.
 *  - Keys: P preview, \ split view, Delete removes the selected layer,
 *    Ctrl+Z / Ctrl+Shift+Z undo and redo, Enter OK, Esc cancel.
 *
 * The preview renders in the filter worker: a quick draft as soon as
 * anything changes, then the full preview once it settles.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BlendMode, FilterGallerySettings, FilterSettings, GalleryCategory, GalleryEffect, GalleryFilterId, GalleryParams } from "../types";
import type { Pixels } from "../lib/filters";
import { fitPixels } from "../lib/filters/blur";
import { runFilters } from "../lib/filters/runner";
import { context2d } from "../lib/selection/pixels";
import type { GalleryControl } from "../lib/filters/galleryCatalog";
import { GALLERY_CATEGORIES, GALLERY_FILTERS, defaultParams, galleryCategoryLabel, galleryFilterDef } from "../lib/filters/galleryCatalog";
import { GALLERY_EFFECT_MAX, newGalleryEffect } from "../lib/filters/filterGallery";
import { BLEND_MODE_GROUPS } from "../lib/layerStyle";
import { grayHex } from "../lib/colorMode";
import { newSeed } from "../lib/filters";
import { Button, ColorInput, Select, Slider } from "./controls";
import { Icon } from "./icons";

/** The draft preview, rendered while settings change: small enough for a frame or two. */
const DRAFT_MAX = 420;
/** Thumbnails: the picture fitted into this box. */
const THUMB_W = 88;
const THUMB_H = 64;
/**
 * Thumbnails show each filter at this many buffer px per document px, so a
 * filter's strokes, tiles and grain are visible in a small picture.
 */
const THUMB_SCALE = 0.5;

const ZOOMS: { value: string; label: string }[] = [
  { value: "fit", label: "Fit in View" },
  { value: "0.25", label: "25 %" },
  { value: "0.5", label: "50 %" },
  { value: "1", label: "100 %" },
  { value: "2", label: "200 %" },
  { value: "4", label: "400 %" },
];

const BLEND_OPTIONS = BLEND_MODE_GROUPS.flat().map((m) => ({ value: m.mode, label: m.label }));

const ALPHABETICAL = [...GALLERY_FILTERS].sort((a, b) => a.label.localeCompare(b.label));

const CHECKER: React.CSSProperties = {
  backgroundImage:
    "linear-gradient(45deg,#ccc 25%,transparent 25%),linear-gradient(-45deg,#ccc 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#ccc 75%),linear-gradient(-45deg,transparent 75%,#ccc 75%)",
  backgroundSize: "16px 16px",
  backgroundPosition: "0 0,0 8px,8px -8px,-8px 0",
  backgroundColor: "#fff",
};

const drawTo = (canvas: HTMLCanvasElement | null, px: Pixels) => {
  if (!canvas) return;
  if (canvas.width !== px.width) canvas.width = px.width;
  if (canvas.height !== px.height) canvas.height = px.height;
  const ctx = context2d(canvas);
  if (!ctx) return;
  const data = ctx.createImageData(px.width, px.height);
  data.data.set(px.data);
  ctx.putImageData(data, 0, 0);
};

/** A thumbnail: the filter on your picture. */
const Thumb = ({ px, gray }: { px: Pixels | undefined; gray: boolean }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (px) drawTo(ref.current, px);
  }, [px]);
  return (
    <span className="block overflow-hidden rounded-sm border border-[var(--border)]" style={{ width: THUMB_W, height: THUMB_H, ...CHECKER }}>
      {px ? (
        <canvas ref={ref} aria-hidden="true" style={{ display: "block", width: "100%", height: "100%", objectFit: "cover", filter: gray ? "grayscale(1)" : undefined }} />
      ) : (
        <span className="block h-full w-full animate-pulse bg-[var(--surface-3)]" />
      )}
    </span>
  );
};

/** One setting of the selected filter, as its control describes it. */
const ControlField = ({ c, value, gray, onChange }: { c: GalleryControl; value: GalleryParams[string]; gray: boolean; onChange: (v: number | string | boolean, coalesce?: boolean) => void }) => {
  switch (c.type) {
    case "range":
      return <Slider label={c.label} value={Number(value)} min={c.min} max={c.max} step={c.step ?? 1} suffix={c.suffix} resetTo={c.default} onChange={(v) => onChange(v)} />;
    case "select":
      return <Select label={c.label} value={String(value)} options={c.options} onChange={(v) => onChange(v, false)} />;
    case "checkbox":
      return (
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
          <input type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked, false)} />
          {c.label}
        </label>
      );
    case "color":
      return <ColorInput label={c.label} value={String(value)} onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && onChange(gray ? grayHex(v) : v.toLowerCase())} />;
  }
};

export interface FilterGalleryProps {
  settings: FilterGallerySettings;
  /** Where it applies, for the subtitle. */
  target: string;
  /** The whole layer, shrunk to a size the workspace can render quickly. Null while loading or where pixels can't be read. */
  sample: Pixels | null;
  /** Sample pixels per document pixel. */
  sampleScale?: number;
  /** Filters beneath this one, applied to the picture first. */
  below?: FilterSettings[];
  /** The document is in Grayscale mode: show, and pick colours, in grey. */
  grayscale?: boolean;
  /** The document's foreground and background colours, for "Use document colours". */
  docColors?: { foreground: string; background: string };
  onChange: (settings: FilterGallerySettings) => void;
  onOk: (settings: FilterGallerySettings) => void;
  onCancel: () => void;
}

interface Base {
  px: Pixels;
  scale: number;
}

export const FilterGallery = ({ settings: initial, target, sample, sampleScale = 1, below, grayscale = false, docColors, onChange, onOk, onCancel }: FilterGalleryProps) => {
  const [s, setS] = useState<FilterGallerySettings>(initial);
  const sRef = useRef(s);
  sRef.current = s;
  const [selId, setSelId] = useState<string | null>(initial.effects.at(-1)?.id ?? null);
  const [preview, setPreview] = useState(true);
  const [split, setSplit] = useState(false);
  const [splitAt, setSplitAt] = useState(0.5);
  const [zoom, setZoom] = useState("fit");
  const [showBrowser, setShowBrowser] = useState(true);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  /** How far along the render in the worker is, in whole percent — null until it says. */
  const [progress, setProgress] = useState<number | null>(null);
  const onProgress = useCallback((fraction: number) => setProgress(Math.round(fraction * 100)), []);
  const sel = s.effects.find((e) => e.id === selId) ?? s.effects.at(-1) ?? null;
  const [open, setOpen] = useState<Set<GalleryCategory>>(() => new Set([galleryFilterDef(sel?.filter ?? "coloredPencil").category]));
  /** Last settings per filter in this session, as Photoshop brings them back when you pick a filter again. */
  const lastParams = useRef(new Map<GalleryFilterId, GalleryParams>(initial.effects.map((e) => [e.filter, e.params])));

  /* ---------- changing settings, with undo ---------- */

  const history = useRef<{ undo: FilterGallerySettings[]; redo: FilterGallerySettings[]; at: number }>({ undo: [], redo: [], at: 0 });

  const update = (next: FilterGallerySettings, coalesce = true) => {
    const h = history.current;
    const now = Date.now();
    // Changes within half a second (a slider drag) are one step.
    if (!(coalesce && now - h.at < 500 && h.undo.length)) {
      h.undo.push(sRef.current);
      if (h.undo.length > 100) h.undo.shift();
    }
    h.at = coalesce ? now : 0;
    h.redo = [];
    sRef.current = next;
    setS(next);
    onChange(next);
  };

  const step = (from: "undo" | "redo") => {
    const h = history.current;
    const prev = h[from].pop();
    if (!prev) return;
    h[from === "undo" ? "redo" : "undo"].push(sRef.current);
    h.at = 0;
    sRef.current = prev;
    setS(prev);
    onChange(prev);
  };

  const patchEffect = (id: string, patch: Partial<GalleryEffect>, coalesce = true) => {
    const cur = sRef.current;
    update({ ...cur, effects: cur.effects.map((e) => (e.id === id ? { ...e, ...patch } : e)) }, coalesce);
  };

  const setParam = (key: string, v: number | string | boolean, coalesce = true) => {
    if (!sel) return;
    const params = { ...sel.params, [key]: v };
    lastParams.current.set(sel.filter, params);
    patchEffect(sel.id, { params }, coalesce);
  };

  const paramsFor = (id: GalleryFilterId) => lastParams.current.get(id) ?? defaultParams(id);

  /** Click a filter: it replaces the selected layer's; Shift-click adds a layer. */
  const pickFilter = (id: GalleryFilterId, asNew = false) => {
    const cur = sRef.current;
    const target = cur.effects.find((e) => e.id === selId) ?? cur.effects.at(-1);
    if (asNew || !target) {
      if (cur.effects.length >= GALLERY_EFFECT_MAX) return;
      const fx = newGalleryEffect(id, paramsFor(id));
      update({ ...cur, effects: [...cur.effects, fx] }, false);
      setSelId(fx.id);
      return;
    }
    if (target.filter === id) return;
    update({ ...cur, effects: cur.effects.map((e) => (e.id === target.id ? { ...e, filter: id, params: paramsFor(id) } : e)) }, false);
  };

  /** New effect layer: a copy of the selected one, above it. */
  const addLayer = () => {
    const cur = sRef.current;
    if (cur.effects.length >= GALLERY_EFFECT_MAX) return;
    const src = cur.effects.find((e) => e.id === selId) ?? cur.effects.at(-1);
    const fx = src ? { ...newGalleryEffect(src.filter, src.params), opacity: src.opacity, blendMode: src.blendMode } : newGalleryEffect("coloredPencil");
    const at = src ? cur.effects.indexOf(src) + 1 : cur.effects.length;
    update({ ...cur, effects: [...cur.effects.slice(0, at), fx, ...cur.effects.slice(at)] }, false);
    setSelId(fx.id);
  };

  const removeLayer = (id = sel?.id) => {
    const cur = sRef.current;
    if (!id || cur.effects.length <= 1) return;
    const i = cur.effects.findIndex((e) => e.id === id);
    const effects = cur.effects.filter((e) => e.id !== id);
    update({ ...cur, effects }, false);
    setSelId(effects[Math.max(0, i - 1)]?.id ?? null);
  };

  /** Move a layer to stack position `to` (0 = bottom). */
  const moveLayer = (id: string, to: number) => {
    const cur = sRef.current;
    const from = cur.effects.findIndex((e) => e.id === id);
    if (from < 0) return;
    const t = Math.max(0, Math.min(cur.effects.length - 1, to));
    if (t === from) return;
    const effects = [...cur.effects];
    const [fx] = effects.splice(from, 1);
    effects.splice(t, 0, fx);
    update({ ...cur, effects }, false);
  };

  const setColors = (patch: Partial<Pick<FilterGallerySettings, "foreground" | "background">>) => {
    const fix = (v: string | undefined) => (v === undefined ? undefined : grayscale ? grayHex(v) : v.toLowerCase());
    const next = { ...sRef.current };
    if (patch.foreground !== undefined) next.foreground = fix(patch.foreground) as string;
    if (patch.background !== undefined) next.background = fix(patch.background) as string;
    update(next);
  };

  /* ---------- the preview ---------- */

  // What the gallery works on: the layer with the filters beneath this one, at full and draft size.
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

  const afterRef = useRef<HTMLCanvasElement>(null);
  const beforeRef = useRef<HTMLCanvasElement>(null);
  const shownFull = useRef<FilterGallerySettings | null>(null);

  // Before: the picture as it is (the base).
  useEffect(() => {
    const px = bases?.full.px ?? sample;
    if (!px) return;
    drawTo(beforeRef.current, px);
    if (!bases) drawTo(afterRef.current, px);
  }, [bases, sample, split]);

  // One render at a time: while one runs, only the newest waits for it.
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

  useEffect(() => {
    if (!bases) return;
    if (!preview) {
      drawTo(afterRef.current, bases.full.px);
      shownFull.current = null;
      setBusy(false);
      return;
    }
    let live = true;
    // A render of settings that have since changed is work nobody will see: it is cancelled with them.
    const stop = new AbortController();
    const settings = s;
    const render = (base: Base, full: boolean) => async () => {
      if (!live) return;
      setBusy(true);
      setProgress(null);
      try {
        const out = await runFilters(
          { img: base.px, stack: [{ settings, blendMode: "normal", opacity: 100 }], mask: null, pxScale: base.scale },
          { priority: "interactive", signal: stop.signal, onProgress: full ? onProgress : undefined }
        );
        // A draft never covers the full preview of the same settings.
        if (live && (full || shownFull.current !== settings)) {
          drawTo(afterRef.current, out);
          if (full) shownFull.current = settings;
        }
      } catch {
        // Leave the last picture up.
      } finally {
        if (live) setBusy(false);
      }
    };
    const hasDraft = bases.draft.px !== bases.full.px;
    if (hasDraft) schedule(render(bases.draft, false));
    const timer = window.setTimeout(() => schedule(render(bases.full, true)), hasDraft ? 260 : 30);
    return () => {
      live = false;
      stop.abort();
      window.clearTimeout(timer);
    };
  }, [bases, s, preview, schedule, onProgress]);

  /* ---------- thumbnails ---------- */

  const [thumbs, setThumbs] = useState<Map<string, Pixels>>(() => new Map());
  const thumbBase = useMemo(() => {
    if (!bases) return null;
    const src = bases.draft.px;
    const f = Math.min(THUMB_W / src.width, THUMB_H / src.height, 1);
    return fitPixels(src, Math.max(1, Math.round(Math.max(src.width, src.height) * f))).img;
  }, [bases]);
  const thumbKey = (id: GalleryFilterId) => `${id}|${s.foreground}|${s.background}`;
  const visibleCats = useMemo(() => {
    const q = query.trim().toLowerCase();
    return GALLERY_CATEGORIES.map(({ category, label }) => ({
      category,
      label,
      filters: GALLERY_FILTERS.filter((f) => f.category === category && (!q || f.label.toLowerCase().includes(q) || label.toLowerCase().includes(q) || f.description.toLowerCase().includes(q))),
    })).filter((c) => c.filters.length);
  }, [query]);
  const searching = query.trim().length > 0;
  const wanted = useMemo(
    () => (showBrowser ? visibleCats.filter((c) => searching || open.has(c.category)).flatMap((c) => c.filters.map((f) => f.id)) : []),
    [visibleCats, open, searching, showBrowser]
  );
  useEffect(() => {
    if (!thumbBase) return;
    let live = true;
    const stop = new AbortController();
    const todo = wanted.filter((id) => !thumbs.has(thumbKey(id)));
    if (!todo.length) return;
    const fg = s.foreground;
    const bg = s.background;
    void (async () => {
      for (const id of todo) {
        if (!live) return;
        const one: FilterGallerySettings = { kind: "filterGallery", effects: [{ ...newGalleryEffect(id), id: "thumb" }], foreground: fg, background: bg, seed: 7 };
        try {
          // After the preview itself, before anything in the background.
          const px = await runFilters({ img: thumbBase, stack: [{ settings: one, blendMode: "normal", opacity: 100 }], mask: null, pxScale: THUMB_SCALE }, { priority: "user", signal: stop.signal });
          if (!live) return;
          setThumbs((m) => new Map(m).set(`${id}|${fg}|${bg}`, px));
        } catch {
          // No thumbnail; the name still shows.
        }
      }
    })();
    return () => {
      live = false;
      stop.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumbBase, wanted, s.foreground, s.background]);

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

  const view = useMemo(() => {
    if (!sample) return null;
    // Zoom is in document pixels: 100 % shows one document pixel per screen pixel.
    const docW = sample.width / sampleScale;
    const fit = Math.min((stage.w - 48) / sample.width, (stage.h - 48) / sample.height, 4) * sample.width;
    const dw = zoom === "fit" ? Math.max(40, fit) : Math.max(8, docW * Number(zoom));
    return { dw, dh: (dw * sample.height) / sample.width, pct: Math.round((dw / docW) * 100) };
  }, [sample, sampleScale, stage, zoom]);

  /* ---------- split view ---------- */

  const frameRef = useRef<HTMLDivElement>(null);
  const splitDrag = (e: React.PointerEvent) => {
    const box = frameRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0) return;
    setSplitAt(Math.round(Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * 1000) / 1000);
  };

  /* ---------- keys ---------- */

  const okRef = useRef(() => onOk(sRef.current));
  okRef.current = () => onOk(sRef.current);
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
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
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
      e.preventDefault();
      step(e.key.toLowerCase() === "y" || e.shiftKey ? "redo" : "undo");
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeLayer();
    } else if (e.key.toLowerCase() === "p") setPreview((v) => !v);
    else if (e.key === "\\") setSplit((v) => !v);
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

  /* ---------- layout ---------- */

  const dragId = useRef<string | null>(null);
  const def = sel ? galleryFilterDef(sel.filter) : null;
  const gray = grayscale ? "grayscale(1)" : undefined;
  const mod = typeof navigator !== "undefined" && navigator.platform?.includes("Mac") ? "⌘" : "Ctrl+";
  const layersTopFirst = [...s.effects].reverse();
  const anyColors = s.effects.some((e) => e.visible && galleryFilterDef(e.filter).usesColors);

  return (
    <div
      ref={rootRef}
      role="dialog"
      aria-modal="true"
      aria-label="Filter Gallery"
      tabIndex={-1}
      className="fixed inset-0 z-[70] flex flex-col bg-[var(--bg)] text-[var(--text)] outline-none"
    >
      <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2">
        <h2 className="text-[13px] font-semibold">Filter Gallery{def ? <span className="font-normal text-[var(--text-dim)]"> ({def.label})</span> : null}</h2>
        <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--text-faint)]">
          {target}
          {grayscale ? " · Grayscale mode" : ""}
        </span>
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]">
          <input type="checkbox" checked={preview} onChange={(e) => setPreview(e.target.checked)} />
          Preview (P)
        </label>
        <label className="flex items-center gap-2 text-[11px] text-[var(--text-dim)]" title="Compare before and after: drag the divider">
          <input type="checkbox" checked={split} onChange={(e) => setSplit(e.target.checked)} />
          Split view (\)
        </label>
        <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-dim)]">
          Zoom
          <select aria-label="Zoom" value={zoom} onChange={(e) => setZoom(e.target.value)} className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 text-[11px]">
            {ZOOMS.map((z) => (
              <option key={z.value} value={z.value}>
                {z.label}
              </option>
            ))}
          </select>
          {view && <span className="tabular-nums text-[var(--text-faint)]">{view.pct} %</span>}
        </label>
        <Button variant="ghost" onClick={() => setShowBrowser((v) => !v)} title="Show or hide the filter thumbnails, for a larger preview">
          {showBrowser ? "Hide thumbnails" : "Show thumbnails"}
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
        <Button variant="primary" onClick={() => okRef.current()}>
          OK
        </Button>
      </header>
      <div className="flex min-h-0 flex-1">
        {/* ---------- preview ---------- */}
        <div ref={stageRef} className="relative flex min-w-0 flex-1 overflow-auto" style={{ background: "var(--canvas-bg)" }}>
          <div className="m-auto p-6">
            {sample && view ? (
              <div ref={frameRef} className="relative shrink-0 shadow-xl" style={{ width: view.dw, height: view.dh, ...CHECKER }}>
                <canvas
                  ref={beforeRef}
                  aria-hidden="true"
                  width={sample.width}
                  height={sample.height}
                  style={{ position: "absolute", inset: 0, width: view.dw, height: view.dh, filter: gray, imageRendering: view.pct > 150 ? "pixelated" : undefined, visibility: split ? "visible" : "hidden" }}
                />
                <canvas
                  ref={afterRef}
                  role="img"
                  aria-label="Filter Gallery preview"
                  width={sample.width}
                  height={sample.height}
                  style={{
                    position: "relative",
                    display: "block",
                    width: view.dw,
                    height: view.dh,
                    filter: gray,
                    imageRendering: view.pct > 150 ? "pixelated" : undefined,
                    clipPath: split ? `inset(0 0 0 ${Math.round(splitAt * 1000) / 10}%)` : undefined,
                  }}
                />
                {split && (
                  <div
                    role="slider"
                    aria-label="Before and after divider"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(splitAt * 100)}
                    tabIndex={0}
                    className="absolute inset-y-0 z-10 w-4 -translate-x-1/2 cursor-ew-resize touch-none"
                    style={{ left: `${Math.round(splitAt * 1000) / 10}%` }}
                    onPointerDown={(e) => {
                      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                      splitDrag(e);
                    }}
                    onPointerMove={(e) => e.buttons & 1 && splitDrag(e)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowLeft") setSplitAt((v) => Math.max(0, Math.round((v - 0.05) * 100) / 100));
                      if (e.key === "ArrowRight") setSplitAt((v) => Math.min(1, Math.round((v + 0.05) * 100) / 100));
                    }}
                  >
                    <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,.5)]" />
                    <span className="absolute left-1/2 top-2 -translate-x-[calc(100%+6px)] rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">Before</span>
                    <span className="absolute left-1/2 top-2 translate-x-[6px] rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white">After</span>
                  </div>
                )}
              </div>
            ) : (
              <p className="px-6 text-center text-[11px] text-[var(--text-faint)]">
                {sample === null ? "Loading the layer… (or its pixels can't be read in this browser — the result still applies on OK)" : ""}
              </p>
            )}
          </div>
          <div className="pointer-events-none sticky bottom-2 left-3 self-end text-[10.5px] text-[var(--text-faint)]">
            {sample && !bases ? "Preparing the layer…" : busy ? (progress !== null && progress > 0 ? `Rendering… ${progress} %` : "Rendering…") : preview ? "" : "Preview off"}
          </div>
        </div>

        {/* ---------- the filters, by folder ---------- */}
        {showBrowser && (
          <nav className="flex w-[300px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--surface)]" aria-label="Filters">
            <div className="border-b border-[var(--border)] p-2">
              <input
                type="search"
                aria-label="Search filters"
                placeholder="Search filters…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1.5 text-[11px] outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {visibleCats.length === 0 && <p className="p-3 text-[11px] text-[var(--text-faint)]">No filter matches “{query}”.</p>}
              {visibleCats.map(({ category, label, filters }) => {
                const expanded = searching || open.has(category);
                return (
                  <section key={category} aria-label={label} className="border-b border-[var(--border)]">
                    <button
                      type="button"
                      aria-expanded={expanded}
                      onClick={() =>
                        setOpen((cur) => {
                          const next = new Set(cur);
                          if (next.has(category)) next.delete(category);
                          else next.add(category);
                          return next;
                        })
                      }
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-[11px] font-semibold text-[var(--text)] hover:bg-[var(--surface-2)]"
                    >
                      <span aria-hidden="true" className="inline-block w-3 text-[var(--text-faint)]">
                        {expanded ? "▾" : "▸"}
                      </span>
                      {label}
                      <span aria-hidden="true" className="ml-auto text-[10px] font-normal text-[var(--text-faint)]">
                        {filters.length}
                      </span>
                    </button>
                    {expanded && (
                      <ul className="grid grid-cols-3 gap-x-1 gap-y-2 px-2 pb-3">
                        {filters.map((f) => {
                          const on = sel?.filter === f.id;
                          return (
                            <li key={f.id}>
                              <button
                                type="button"
                                aria-pressed={on}
                                aria-label={f.label}
                                title={`${f.description}\nShift-click: add as a new effect layer`}
                                onClick={(e) => pickFilter(f.id, e.shiftKey)}
                                className={`flex w-full flex-col items-center gap-1 rounded p-0.5 text-center text-[10px] leading-tight ${on ? "bg-[var(--accent-soft)] text-[var(--text)] ring-2 ring-[var(--accent)]" : "text-[var(--text-dim)] hover:bg-[var(--surface-2)]"}`}
                              >
                                <Thumb px={thumbs.get(thumbKey(f.id))} gray={grayscale} />
                                <span>{f.label}</span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                );
              })}
            </div>
          </nav>
        )}

        {/* ---------- settings and effect layers ---------- */}
        <aside className="flex w-72 shrink-0 flex-col border-l border-[var(--border)] bg-[var(--surface)]" aria-label="Filter settings">
          <div className="min-h-0 flex-1 overflow-y-auto">
            {sel && def ? (
              <div className="flex flex-col gap-3 p-3">
                <Select<GalleryFilterId> label="Filter" value={sel.filter} options={ALPHABETICAL.map((f) => ({ value: f.id, label: f.label }))} onChange={(id) => pickFilter(id)} />
                <p className="text-[10.5px] leading-relaxed text-[var(--text-faint)]">
                  <span className="font-medium text-[var(--text-dim)]">{galleryCategoryLabel(def.category)}.</span> {def.description}
                </p>
                <div role="group" aria-label={`${def.label} settings`} className="flex flex-col gap-3">
                  {def.controls.map((c) => (
                    <ControlField key={`${sel.id}:${c.key}`} c={c} value={sel.params[c.key] ?? c.default} gray={grayscale} onChange={(v, coalesce) => setParam(c.key, v, coalesce)} />
                  ))}
                </div>
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant="ghost"
                    onClick={() => {
                      lastParams.current.delete(sel.filter);
                      patchEffect(sel.id, { params: defaultParams(sel.filter) }, false);
                    }}
                  >
                    Reset {def.label}
                  </Button>
                  <Button variant="ghost" onClick={() => update({ ...sRef.current, seed: newSeed() }, false)} title="Lay the grain, strokes, cells and fibres out afresh">
                    New pattern
                  </Button>
                </div>

                {(def.usesColors || anyColors) && (
                  <section aria-label="Colours" className="flex flex-col gap-2 rounded border border-[var(--border)] p-2">
                    <p className="text-[10.5px] text-[var(--text-faint)]">
                      {def.usesColors ? `${def.label} draws with these:` : "Some effect layers draw with these:"} ink in the foreground colour, paper in the background{grayscale ? " (greys, in Grayscale mode)" : ""}.
                    </p>
                    <ColorInput label="Foreground" value={s.foreground} onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && setColors({ foreground: v })} />
                    <ColorInput label="Background" value={s.background} onChange={(v) => /^#[0-9a-f]{6}$/i.test(v) && setColors({ background: v })} />
                    <div className="flex flex-wrap gap-1">
                      <Button variant="ghost" onClick={() => setColors({ foreground: s.background, background: s.foreground })}>
                        Swap
                      </Button>
                      <Button variant="ghost" onClick={() => setColors({ foreground: "#000000", background: "#ffffff" })}>
                        Black &amp; white
                      </Button>
                      {docColors && (
                        <Button variant="ghost" onClick={() => setColors(docColors)} title="The foreground and background colours from the toolbar">
                          Use document colours
                        </Button>
                      )}
                    </div>
                  </section>
                )}

                <section aria-label="Layer blending" className="flex flex-col gap-3 border-t border-[var(--border)] pt-3">
                  <Slider label="Opacity" value={sel.opacity} min={0} max={100} suffix=" %" resetTo={100} onChange={(opacity) => patchEffect(sel.id, { opacity: Math.round(opacity) })} />
                  <Select<BlendMode> label="Blend mode" value={sel.blendMode} options={BLEND_OPTIONS} onChange={(blendMode) => patchEffect(sel.id, { blendMode }, false)} />
                </section>
              </div>
            ) : (
              <p className="p-3 text-[11px] text-[var(--text-faint)]">No effect layers. Add one, then pick a filter.</p>
            )}
          </div>

          {/* ---------- effect layers ---------- */}
          <section aria-label="Effect layers" className="border-t border-[var(--border)]">
            <h3 className="px-3 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.07em] text-[var(--text-faint)]">Effect layers · top applies last</h3>
            <ul role="listbox" aria-label="Effect layer stack" className="max-h-48 overflow-y-auto px-2">
              {layersTopFirst.map((fx) => {
                const index = s.effects.indexOf(fx);
                const d = galleryFilterDef(fx.filter);
                const on = sel?.id === fx.id;
                return (
                  <li
                    key={fx.id}
                    role="option"
                    aria-selected={on}
                    draggable
                    onDragStart={() => {
                      dragId.current = fx.id;
                    }}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragId.current) moveLayer(dragId.current, index);
                      dragId.current = null;
                    }}
                    className={`group flex items-center gap-1 rounded px-1 py-1 text-[11px] ${on ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface-2)]"}`}
                  >
                    <button
                      type="button"
                      aria-label={`${fx.visible ? "Hide" : "Show"} ${d.label}`}
                      aria-pressed={fx.visible}
                      onClick={() => patchEffect(fx.id, { visible: !fx.visible }, false)}
                      className={`flex w-5 justify-center ${fx.visible ? "text-[var(--text)]" : "text-[var(--text-faint)]"}`}
                    >
                      <Icon name={fx.visible ? "eye" : "eyeOff"} size={12} />
                    </button>
                    <button type="button" onClick={() => setSelId(fx.id)} className={`min-w-0 flex-1 truncate text-left ${fx.visible ? "" : "text-[var(--text-faint)] line-through"}`}>
                      {d.label}
                      {(fx.opacity < 100 || fx.blendMode !== "normal") && (
                        <span className="ml-1 text-[10px] text-[var(--text-faint)]">
                          {fx.opacity < 100 ? `${fx.opacity} %` : ""} {fx.blendMode !== "normal" ? BLEND_OPTIONS.find((b) => b.value === fx.blendMode)?.label : ""}
                        </span>
                      )}
                    </button>
                    <button type="button" aria-label={`Move ${d.label} up`} disabled={index === s.effects.length - 1} onClick={() => moveLayer(fx.id, index + 1)} className="px-1 text-[var(--text-faint)] hover:text-[var(--text)] disabled:opacity-30">
                      ▲
                    </button>
                    <button type="button" aria-label={`Move ${d.label} down`} disabled={index === 0} onClick={() => moveLayer(fx.id, index - 1)} className="px-1 text-[var(--text-faint)] hover:text-[var(--text)] disabled:opacity-30">
                      ▼
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="flex gap-1 p-2">
              <Button onClick={addLayer} disabled={s.effects.length >= GALLERY_EFFECT_MAX} title="New effect layer: a copy of the selected one, above it">
                New effect layer
              </Button>
              <Button variant="danger" onClick={() => removeLayer()} disabled={s.effects.length <= 1} title="Delete the selected effect layer">
                Delete
              </Button>
            </div>
            <p className="border-t border-[var(--border)] px-3 py-2 text-[10px] leading-relaxed text-[var(--text-faint)]">
              Shift-click a filter to add it as a layer · P preview · \ split · Delete removes a layer · {mod}Z undo · Enter OK · Esc cancel
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
};

export default FilterGallery;
