/**
 * Smart objects and filters in the editor: the commands behind Layer ▸ Smart
 * Objects, Layer ▸ Rasterize and the Filter menu, the filter dialogs with
 * their live preview, and the smart filter rows in the Layers panel.
 *
 * Kept out of App so App only wires it up; everything that changes the
 * design goes through useDesigns, so it is all undoable.
 */
import type { ActionCommand } from "./lib/actions/model";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type {
  BlendMode,
  BlurGallerySettings,
  BlurGalleryTool,
  CameraRawSettings,
  ColorMode,
  FilterGallerySettings,
  FilterKind,
  GalleryFilterId,
  FilterSettings,
  LabelDesign,
  LabelElement,
  LayerMask,
  LiquifySettings,
  PerspectiveWarpSettings,
  PuppetWarpSettings,
  SmartFilter,
  SmartObjectElement,
  VanishingPointSettings,
} from "./types";
import type { useDesigns } from "./lib/useDesigns";
import type { Selection, SelectionMode } from "./lib/selection/mask";
import type { MenuCommands } from "./lib/menus";
import type { MenuEntry } from "./components/Menu";
import type { Pixels } from "./lib/filters";
import { defaultSettings, filterDef, filterLabel, newSeed } from "./lib/filters";
import type { FilterTarget } from "./lib/filterOps";
import { PREVIEW_SIZE, backdropAvailable, backdropPixels, filterLayerPixels, filterMaskFromSelection, filterTarget, newSmartFilter, pxScaleOf, rasterizeLayer, releaseLayerPixels, selectionOnPixels } from "./lib/filterOps";
import { isCancelled } from "./lib/jobs";
import { startActivity, withActivity } from "./lib/jobs/activity";
import { decodePixels } from "./lib/jobs/render";
import { fitPixels } from "./lib/filters/blur";
import { BlurGallery, CameraRaw, ConvertForFilterDialog, FilterDialog, FilterGallery, Liquify, PerspectiveWarp, PuppetWarp, SmartFilterBlendingDialog, VanishingPoint } from "./components/lazy";
import type { CameraRawAi } from "./lib/filters/cameraRaw";
import { defaultCameraRaw } from "./lib/filters/cameraRaw";
import { defaultBlurGallery, withNewPin } from "./lib/filters/blurGallery";
import { defaultFilterGallery, newGalleryEffect } from "./lib/filters/filterGallery";
import { defaultLiquify } from "./lib/filters/liquify";
import { defaultVanishingPoint } from "./lib/filters/vanishingPoint";
import { defaultPuppetWarp, puppetActive } from "./lib/filters/puppetWarp";
import { defaultPerspectiveWarp, perspectiveActive } from "./lib/filters/perspectiveWarp";
import type { FaceBox } from "./lib/liquifyAi";
import { isEmptySelection } from "./lib/selection/mask";
import { colorModeOf, filterGalleryAvailability, grayHex } from "./lib/colorMode";
import {
  contentDesign,
  convertLosses,
  findSource,
  isSmartObject,
  moveFilter,
  resetTransformPatch,
  withFilters,
} from "./lib/smartObjects";
import { renderSize, smartContentPixels } from "./lib/smartRender";
import { decodeToGray } from "./lib/selection/pixels";
import { invertPixels, maskFromPixels, solidMask } from "./lib/masks";
import { isAdjustmentLayer } from "./lib/adjustments";
import { measureImage, readImageFile } from "./lib/imageFiles";
import { newId } from "./lib/units";
import { buildSmartFilterMenu } from "./lib/menus";
import type { SmartPanelActions } from "./components/SmartObjectPanel";

type Designs = ReturnType<typeof useDesigns>;

export interface SmartFiltersDeps {
  design: LabelDesign;
  selected: LabelElement | null;
  selectedCount: number;
  selectedIds: string[];
  /** Serial number for previews. */
  number: number;
  /** The pixel selection, if there is one. */
  selection: Selection | null;
  loadMaskAsSelection: (el: LabelElement, mode?: SelectionMode) => void;
  designs: Pick<
    Designs,
    | "patchElement"
    | "updateElement"
    | "convertSelectionToSmartObject"
    | "smartObjectViaCopy"
    | "smartObjectToLayers"
    | "replaceSmartSource"
    | "replaceElement"
    | "openSmartContents"
  >;
  notify: (tone: "info" | "error", message: string) => void;
  /** Save a design as a file (Export Contents). */
  exportDesign: (design: LabelDesign) => void;
  /** Open a context menu at the pointer. */
  openMenu: (event: React.MouseEvent, items: MenuEntry[], label: string) => void;
  /** Finish anything running on the canvas (a transform, a crop) before a dialog opens. */
  settle: () => void;
  /** Camera Raw's AI masks (Subject, Sky, …), when the AI server can find them. */
  cameraRawAi?: CameraRawAi;
  /** Liquify's face finder, when the AI server can look for faces. */
  detectFaces?: (img: Pixels) => Promise<FaceBox[]>;
  /** The foreground and background colours (the toolbar's), which the Filter Gallery's Sketch filters draw with. */
  colors?: { foreground: string; background: string };
  /** Image ▸ Mode: change the design's colour mode (to RGB, when the Filter Gallery needs it). */
  setColorMode?: (mode: ColorMode) => void;
  /** Run an edit that is a recordable command (see lib/actions). Optional: without it, nothing is recorded. */
  asCommand?: <T>(cmd: ActionCommand, fn: () => T) => T;
}

interface FilterSession {
  id: string;
  target: FilterTarget;
  mode: "add" | "edit";
  /** Editing: which smart filter. */
  filterId?: string;
  draft: FilterSettings;
  preview: boolean;
  /** Blur Gallery: the blur picked from the menu, active first. */
  tool?: BlurGalleryTool;
}

/** The Blur Gallery's and Camera Raw's picture: the whole layer, shrunk to at most this — sharp on a large screen, quick to blur. */
const GALLERY_SAMPLE_MAX = 1100;

const isGallery = (s: FilterSettings | undefined): s is BlurGallerySettings => s?.kind === "blurGallery";
const isCameraRaw = (s: FilterSettings | undefined): s is CameraRawSettings => s?.kind === "cameraRaw";
const isFilterGallery = (s: FilterSettings | undefined): s is FilterGallerySettings => s?.kind === "filterGallery";
/** Filters with a full-window workspace of their own, which previews there rather than on the canvas. */
const isLiquify = (s: FilterSettings | undefined): s is LiquifySettings => s?.kind === "liquify";
const isVanishingPoint = (s: FilterSettings | undefined): s is VanishingPointSettings => s?.kind === "vanishingPoint";
/** Edit ▸ Puppet Warp and Edit ▸ Perspective Warp: workspaces too, with the design's other layers behind the picture. */
const isPuppetWarp = (s: FilterSettings | undefined): s is PuppetWarpSettings => s?.kind === "puppetWarp";
const isPerspectiveWarp = (s: FilterSettings | undefined): s is PerspectiveWarpSettings => s?.kind === "perspectiveWarp";
const isWarp = (s: FilterSettings | undefined) => isPuppetWarp(s) || isPerspectiveWarp(s);
const isWorkspace = (s: FilterSettings | undefined) => isGallery(s) || isCameraRaw(s) || isFilterGallery(s) || isLiquify(s) || isVanishingPoint(s) || isWarp(s);

/** A mask (0–255, `w` × `h`) at another size, nearest pixel. */
const resizeMask = (mask: Uint8ClampedArray, w: number, h: number, toW: number, toH: number): Uint8ClampedArray => {
  if (w === toW && h === toH) return mask;
  const out = new Uint8ClampedArray(toW * toH);
  for (let y = 0; y < toH; y += 1) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) / toH) * h));
    for (let x = 0; x < toW; x += 1) out[y * toW + x] = mask[sy * w + Math.min(w - 1, Math.floor(((x + 0.5) / toW) * w))];
  }
  return out;
};

interface BlendingSession {
  id: string;
  filterId: string;
  mode: BlendMode;
  opacity: number;
  preview: boolean;
}

/** The middle PREVIEW_SIZE square of some pixels. */
const centreCrop = (px: Pixels): Pixels => {
  const w = Math.min(PREVIEW_SIZE, px.width);
  const h = Math.min(PREVIEW_SIZE, px.height);
  const x0 = Math.floor((px.width - w) / 2);
  const y0 = Math.floor((px.height - h) / 2);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y += 1) data.set(px.data.subarray(((y0 + y) * px.width + x0) * 4, ((y0 + y) * px.width + x0 + w) * 4), y * w * 4);
  return { width: w, height: h, data };
};

const kindOfLayer = (el: LabelElement): "type" | "shape" | "fill" =>
  el.type === "shape" ? "shape" : el.type === "adjustment" ? "fill" : "type";

export const useSmartFilters = (deps: SmartFiltersDeps) => {
  const { design, selected, selectedCount, selectedIds, number, selection, designs, notify } = deps;
  const single = selectedCount === 1 ? selected : null;

  const [session, setSession] = useState<FilterSession | null>(null);
  const [blending, setBlending] = useState<BlendingSession | null>(null);
  const [prompt, setPrompt] = useState<{ id: string; kind: FilterKind; tool?: BlurGalleryTool; galleryFilter?: GalleryFilterId } | null>(null);
  /** After converting or rasterising for a filter: run it once the new layer exists. */
  const [pending, setPending] = useState<{
    id: string;
    kind: FilterKind;
    type: "smart" | "raster";
    settings?: FilterSettings;
    tool?: BlurGalleryTool;
    galleryFilter?: GalleryFilterId;
  } | null>(null);
  const colorMode = colorModeOf(design);
  const grayscale = colorMode.model === "grayscale";
  const [lastFilter, setLastFilter] = useState<FilterSettings | null>(null);
  /** Last settings per filter, as Photoshop reopens a dialog with them. */
  const lastSettings = useRef(new Map<FilterKind, FilterSettings>());
  /** The dialog's preview picture, and how many of its pixels make one document pixel. */
  const [sample, setSample] = useState<{ px: Pixels; scale: number; fit: boolean } | null>(null);
  /** Liquify's Mask Options: the selection and the layer mask, the size of the sample. */
  const [maskSources, setMaskSources] = useState<{ selection?: Uint8ClampedArray | null; layerMask?: Uint8ClampedArray | null }>({});
  /** Which layer each workspace filter was last used on (Vanishing Point keeps a layer's planes). */
  const lastLayer = useRef(new Map<FilterKind, string>());
  const [pixelPreview, setPixelPreview] = useState<{ id: string; patch: Partial<LabelElement> } | null>(null);
  const [busy, setBusy] = useState(false);
  /** The canvas preview of a pixel layer that is being filtered right now. */
  const previewJob = useRef<Promise<void> | null>(null);
  const replaceRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<string | null>(null);

  const elementById = (id: string) => design.elements.find((e) => e.id === id) ?? null;
  /** The design as it is now, for work that finishes later (a filter takes a while, and the editor stays usable meanwhile). */
  const designRef = useRef(design);
  designRef.current = design;
  const smartById = (id: string): SmartObjectElement | null => {
    const el = elementById(id);
    return isSmartObject(el) ? el : null;
  };

  /* ---------- running a filter ---------- */

  const remember = (s: FilterSettings) => {
    lastSettings.current.set(s.kind, s);
    setLastFilter(s);
  };

  /** An edit that is the command `cmd`, for recording actions. */
  const rec = <T,>(cmd: ActionCommand, fn: () => T): T => (deps.asCommand ? deps.asCommand(cmd, fn) : fn());

  /** Add a smart filter, or change the pixels — no dialog. True when the filter was applied. */
  const applyNow = async (el: LabelElement, s: FilterSettings): Promise<boolean> => {
    remember(s);
    const target = filterTarget(el);
    if (target === "smart" && isSmartObject(el)) {
      // Filtering with a selection: the filter shows only there (a filter mask from it).
      const mask = !el.filterMask ? filterMaskFromSelection(el, selection) : null;
      rec({ type: "filter", settings: s }, () => designs.updateElement(
        el.id,
        (cur) =>
          isSmartObject(cur)
            ? { filters: [...(cur.filters ?? []), newSmartFilter(s)], ...(mask && !cur.filterMask ? { filterMask: mask } : {}) }
            : null,
        `smart-filter-add:${Date.now()}`,
        filterLabel(s)
      ));
      notify("info", `Added ${filterLabel(s)} as a smart filter on "${el.name}". Switch it off or edit it in the Layers panel.`);
      return true;
    }
    if (target === "pixels" && (el.type === "raster" || el.type === "image")) {
      setBusy(true);
      try {
        // In a worker, with its progress (and Cancel) in the indicator: the editor stays usable while it runs.
        const patch = await withActivity(filterLabel(s), el.name, (io) => filterLayerPixels(el, s, selection, io));
        if (!patch) {
          notify("error", "Couldn't read this layer's pixels in this browser.");
          return false;
        }
        // The layer may have been edited, moved or deleted meanwhile: the result is of a picture that is no longer there.
        const now = designRef.current.elements.find((e) => e.id === el.id);
        if (!now || (now.type !== "raster" && now.type !== "image") || now.src !== el.src || now.x !== el.x || now.y !== el.y || now.width !== el.width || now.height !== el.height) {
          notify("info", `"${el.name}" changed while ${filterLabel(s)} was running, so the filter was not applied.`);
          return false;
        }
        rec({ type: "filter", settings: s }, () => designs.patchElement(el.id, patch as Partial<LabelElement>, filterLabel(s)));
        return true;
      } catch (error) {
        if (isCancelled(error)) notify("info", `${filterLabel(s)} cancelled — "${el.name}" is as it was.`);
        else notify("error", `${filterLabel(s)} failed: ${error instanceof Error ? error.message : "unknown error"}`);
        return false;
      } finally {
        releaseLayerPixels();
        setBusy(false);
      }
    }
    return false;
  };

  /**
   * Playing an action: apply a recorded filter to `el` straight away, with
   * no dialog. The reason it can't, in words, or null when it was applied.
   */
  const applyRecorded = async (el: LabelElement | null, settings: FilterSettings): Promise<string | null> => {
    if (!el) return "it needs one selected layer";
    const target = filterTarget(el);
    if (target === "none") return `“${el.name}” has no pixels for ${filterLabel(settings)} to work on`;
    if (target === "needsConversion") return `“${el.name}” is a ${el.type} layer — record Convert to Smart Object or Rasterize before the filter`;
    if (settings.kind === "filterGallery") {
      const avail = filterGalleryAvailability(colorMode);
      if (!avail.ok) return avail.reason;
    }
    // Each run gets its own grain, as it does from the menu.
    const s = "seed" in settings ? ({ ...settings, seed: newSeed() } as FilterSettings) : settings;
    return (await applyNow(el, s)) ? null : `${filterLabel(settings)} didn’t apply`;
  };

  /**
   * The Filter Gallery runs in 8-bit RGB and Grayscale only, as in
   * Photoshop. In another mode: offer to switch to RGB. True if it can run.
   */
  const galleryReady = (): boolean => {
    const avail = filterGalleryAvailability(colorMode);
    if (avail.ok) return true;
    if (deps.setColorMode && window.confirm(`${avail.reason}\n\nConvert this design to RGB Color, 8 bits/channel, and continue?`)) {
      deps.setColorMode({ model: "rgb", depth: 8 });
      return true;
    }
    notify("info", avail.reason);
    return false;
  };

  /** The foreground and background colours a new Filter Gallery draws with: the toolbar's (grey, in Grayscale mode). */
  const galleryColors = () => {
    const fg = deps.colors?.foreground ?? "#000000";
    const bg = deps.colors?.background ?? "#ffffff";
    const hex = (v: string, fallback: string) => (/^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback);
    const f = hex(fg, "#000000");
    const b = hex(bg, "#ffffff");
    return grayscale ? { foreground: grayHex(f), background: grayHex(b) } : { foreground: f, background: b };
  };

  /**
   * Filter ▸ …: open the filter's dialog (or ask to convert first). `tool`
   * is for Filter ▸ Blur Gallery ▸ …: which blur to start with;
   * `galleryFilter` for Filter ▸ Artistic ▸ … and the like: the Filter
   * Gallery, open on that filter.
   */
  const runFilter = (kind: FilterKind, el: LabelElement | null = single, given?: FilterSettings, tool?: BlurGalleryTool, galleryFilter?: GalleryFilterId) => {
    const target = filterTarget(el);
    if (!el || target === "none") {
      notify("info", el ? `"${el.name}" has no pixels for a filter to work on.` : "Select one layer to filter.");
      return;
    }
    if (kind === "filterGallery" && !galleryReady()) return;
    if (target === "needsConversion") {
      setPrompt({ id: el.id, kind, tool, galleryFilter });
      return;
    }
    if (kind === "filterGallery" && !given) {
      // As in Photoshop, the gallery opens with the effect layers used last —
      // or, from Filter ▸ Artistic ▸ … and the like, on the filter picked —
      // drawing with the current foreground and background colours.
      const last = lastSettings.current.get("filterGallery");
      const prev = isFilterGallery(last) && last.effects.length ? last : defaultFilterGallery();
      const effects = galleryFilter
        ? [newGalleryEffect(galleryFilter)]
        : prev.effects.map((e) => ({ ...newGalleryEffect(e.filter, e.params), visible: e.visible, opacity: e.opacity, blendMode: e.blendMode }));
      deps.settle();
      setSession({ id: el.id, target, mode: "add", draft: { ...prev, ...galleryColors(), effects, seed: newSeed() }, preview: true });
      return;
    }
    if (kind === "blurGallery" && !given) {
      // As in Photoshop, the gallery opens with one pin of the blur picked — no
      // pins carried over — but with the last Effects, Motion Effects and Noise.
      const last = lastSettings.current.get("blurGallery");
      const prev = isGallery(last) ? last : defaultBlurGallery();
      const fresh: BlurGallerySettings = { ...prev, field: [], iris: [], tiltShift: [], paths: [], spin: [], seed: newSeed() };
      const t = tool ?? "field";
      deps.settle();
      setSession({ id: el.id, target, mode: "add", draft: withNewPin(fresh, t), preview: true, tool: t });
      return;
    }
    if (kind === "cameraRaw" && !given) {
      // As in Photoshop, Camera Raw opens on a clean slate each time (presets bring back a look).
      deps.settle();
      setSession({ id: el.id, target, mode: "add", draft: defaultCameraRaw(newSeed()), preview: true });
      return;
    }
    if (kind === "liquify" && !given) {
      // As in Photoshop, Liquify opens with nothing warped, and the brush as it was left.
      const last = lastSettings.current.get("liquify");
      deps.settle();
      setSession({ id: el.id, target, mode: "add", draft: { ...defaultLiquify(), ...(isLiquify(last) ? { brush: last.brush } : {}) }, preview: true });
      return;
    }
    if (kind === "vanishingPoint" && !given) {
      // As in Photoshop, a layer's planes are still there the next time — the edits are not. They come
      // from a Vanishing Point smart filter already on the layer, or from the last one used on it.
      const last = lastSettings.current.get("vanishingPoint");
      const onLayer = isSmartObject(el) ? [...(el.filters ?? [])].reverse().find((f) => isVanishingPoint(f.settings) && f.settings.planes.length > 0)?.settings : undefined;
      const from = isVanishingPoint(onLayer) ? onLayer : isVanishingPoint(last) && lastLayer.current.get("vanishingPoint") === el.id ? last : null;
      const draft: VanishingPointSettings = from
        ? { ...defaultVanishingPoint(), refWidth: from.refWidth, refHeight: from.refHeight, planes: from.planes, gridSize: from.gridSize, measureScale: from.measureScale }
        : { ...defaultVanishingPoint(), ...(isVanishingPoint(last) ? { gridSize: last.gridSize } : {}) };
      deps.settle();
      setSession({ id: el.id, target, mode: "add", draft, preview: true });
      return;
    }
    if (kind === "puppetWarp" && !given) {
      // As in Photoshop, Puppet Warp starts with no pins, and the options as they were left.
      const last = lastSettings.current.get("puppetWarp");
      const kept = isPuppetWarp(last) ? { mode: last.mode, density: last.density, expansion: last.expansion, showMesh: last.showMesh } : {};
      deps.settle();
      setSession({ id: el.id, target, mode: "add", draft: { ...defaultPuppetWarp(), ...kept }, preview: true });
      return;
    }
    if (kind === "perspectiveWarp" && !given) {
      const last = lastSettings.current.get("perspectiveWarp");
      deps.settle();
      setSession({ id: el.id, target, mode: "add", draft: { ...defaultPerspectiveWarp(), ...(isPerspectiveWarp(last) ? { showGrid: last.showGrid } : {}) }, preview: true });
      return;
    }
    const base = given ?? lastSettings.current.get(kind) ?? defaultSettings(kind);
    // Each new filter with noise in it gets its own grain.
    const s = "seed" in base ? { ...base, seed: newSeed() } : base;
    if (given || !filterDef(kind).hasDialog) {
      void applyNow(el, s);
      return;
    }
    deps.settle();
    setSession({ id: el.id, target, mode: "add", draft: s, preview: true });
  };

  // Converted or rasterised for a filter: carry on once the new layer is there.
  useEffect(() => {
    if (!pending) return;
    const el = elementById(pending.id);
    if (!el || el.type !== pending.type) return;
    setPending(null);
    runFilter(pending.kind, el, pending.settings, pending.tool, pending.galleryFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pending, design]);

  const editFilter = (id: string, filterId: string) => {
    const el = smartById(id);
    const f = el?.filters?.find((x) => x.id === filterId);
    if (!el || !f) return;
    if (!filterDef(f.settings.kind).hasDialog) {
      notify("info", `${filterLabel(f.settings)} has no settings to edit.`);
      return;
    }
    if (f.settings.kind === "filterGallery" && !galleryReady()) return;
    deps.settle();
    setSession({ id, target: "smart", mode: "edit", filterId, draft: f.settings, preview: true });
  };

  const finishSession = (s: FilterSettings) => {
    const cur = session;
    setSession(null);
    setPixelPreview(null);
    if (!cur) return;
    const el = elementById(cur.id);
    if (!el) return;
    lastLayer.current.set(s.kind, cur.id);
    // A warp committed with nothing moved changes nothing: no smart filter, no undo step.
    if (cur.mode === "add" && ((isPuppetWarp(s) && !puppetActive(s)) || (isPerspectiveWarp(s) && !perspectiveActive(s)))) {
      remember(s);
      notify("info", isPuppetWarp(s) ? "Puppet Warp: no pin was moved, so the layer is as it was." : "Perspective Warp: no corner was moved in the Warp step, so the layer is as it was.");
      return;
    }
    if (cur.mode === "edit") {
      remember(s);
      designs.updateElement(
        cur.id,
        (e) => (isSmartObject(e) ? { filters: (e.filters ?? []).map((f) => (f.id === cur.filterId ? { ...f, settings: s } : f)) } : null),
        `smart-filter-edit:${Date.now()}`,
        filterLabel(s)
      );
      return;
    }
    void applyNow(el, s);
  };

  // The dialog's preview square: a patch of what the filter works on.
  const sessionKey = session ? `${session.id}:${session.filterId ?? "new"}` : null;
  useEffect(() => {
    setSample(null);
    if (!session) return;
    const el = elementById(session.id);
    if (!el) return;
    let live = true;
    void (async () => {
      let px: Pixels | null = null;
      let pxScale = 1;
      if (isSmartObject(el)) {
        px = await smartContentPixels(el, design, number);
        pxScale = renderSize(el).pxScale;
      } else if (el.type === "raster" && el.src) px = await decodePixels(el.src, el.pxWidth, el.pxHeight);
      else if (el.type === "image" && el.src) px = await decodePixels(el.src);
      if (px && (el.type === "raster" || el.type === "image")) pxScale = pxScaleOf(el, px.width);
      if (!live) return;
      if (!px) return setSample(null);
      if (isWorkspace(session.draft)) {
        const fit = fitPixels(px, GALLERY_SAMPLE_MAX);
        if (isLiquify(session.draft)) {
          // Mask Options can freeze from the selection or the layer mask: both, the size of the picture Liquify shows.
          const { width: w, height: h } = fit.img;
          let sel: Uint8ClampedArray | null = null;
          if (selection && !isEmptySelection(selection)) {
            if (isSmartObject(el)) {
              const m = filterMaskFromSelection(el, selection);
              sel = m ? await decodeToGray(m.src, w, h) : null;
            } else if (el.type === "raster" || el.type === "image") sel = resizeMask(selectionOnPixels(el, selection, px.width, px.height), px.width, px.height, w, h);
          }
          const layerMask = el.mask?.src ? await decodeToGray(el.mask.src, w, h) : null;
          if (!live) return;
          setMaskSources({ selection: sel, layerMask });
        }
        return setSample({ px: fit.img, scale: pxScale * fit.scale, fit: true });
      }
      // A blur depends on the whole layer (its centre, its average, what lies a
      // radius away), a distortion bends all of it and Offset moves all of
      // it, so their previews show the whole layer, shrunk; other filters
      // show a patch at 100 %.
      const whole = filterDef(session.draft.kind).group;
      if (whole === "blur" || whole === "distort" || session.draft.kind === "offset") {
        const fit = fitPixels(px, PREVIEW_SIZE);
        setSample({ px: fit.img, scale: pxScale * fit.scale, fit: true });
      } else {
        setSample({ px: centreCrop(px), scale: pxScale, fit: false });
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  /** Liquify ▸ View Options ▸ Show Backdrop: the design's other layers over this layer's box. */
  const backdrop = useMemo(() => {
    const el = session && (isLiquify(session.draft) || isWarp(session.draft)) ? elementById(session.id) : null;
    if (!el || !sample || !backdropAvailable(el)) return undefined;
    const { width, height } = sample.px;
    return {
      layers: design.elements.filter((e) => e.id !== el.id && e.visible).map((e) => ({ id: e.id, name: e.name })),
      render: (use: string) => backdropPixels(el, design, number, use, width, height),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, sample]);

  /** Smart filters beneath the one being edited (or all, when adding): the preview square applies them first. */
  const below = useMemo(() => {
    if (!session) return undefined;
    const el = smartById(session.id);
    if (!el) return undefined;
    const filters = el.filtersEnabled === false ? [] : el.filters ?? [];
    const upto = session.mode === "edit" ? filters.findIndex((f) => f.id === session.filterId) : filters.length;
    return filters.slice(0, Math.max(0, upto)).filter((f) => f.enabled).map((f) => f.settings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey]);

  // Pixel layers preview on the canvas by filtering a copy (debounced).
  useEffect(() => {
    // The Blur Gallery covers the canvas and previews in its own workspace.
    if (!session || session.target !== "pixels" || !session.preview || isWorkspace(session.draft)) {
      setPixelPreview(null);
      return;
    }
    const el = elementById(session.id);
    if (!el || (el.type !== "raster" && el.type !== "image")) return;
    let live = true;
    // A preview of settings the sliders have left is work nobody will see: it is cancelled when they change.
    const stop = new AbortController();
    // One preview at a time: while one runs, only the newest settings wait for it.
    const start = () => {
      if (!live) return;
      const draft = session.draft;
      const job = withActivity(`${filterLabel(draft)} preview`, el.name, ({ signal, onProgress }) => {
        // Cancel in the indicator stops this preview too.
        signal.addEventListener("abort", () => stop.abort(), { once: true });
        return filterLayerPixels(el, draft, selection, { signal: stop.signal, onProgress, priority: "interactive" });
      }).then(
        (patch) => {
          if (live && patch) setPixelPreview({ id: el.id, patch: patch as Partial<LabelElement> });
        },
        () => {}
      );
      previewJob.current = job;
      void job.then(() => {
        if (previewJob.current === job) previewJob.current = null;
      });
    };
    const timer = window.setTimeout(() => {
      if (previewJob.current) void previewJob.current.then(start);
      else start();
    }, 150);
    return () => {
      live = false;
      stop.abort();
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, session?.draft, session?.preview, session?.target]);

  // The layer's decoded pixels are kept between previews; a closed dialog has no more use for them.
  useEffect(() => {
    if (!sessionKey) releaseLayerPixels();
  }, [sessionKey]);

  /** A filter mask for the filter being added, if it is being added with a selection. */
  const previewMask = useMemo<LayerMask | null>(() => {
    if (!session || session.mode !== "add" || session.target !== "smart") return null;
    const el = smartById(session.id);
    return el && !el.filterMask ? filterMaskFromSelection(el, selection) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionKey, selection]);

  /** The design as the canvas shows it while a dialog previews. */
  const applyPreview = (d: LabelDesign): LabelDesign => {
    // The Blur Gallery covers the canvas: no need to re-render the layer under it on every drag.
    const sessionPreview = !!session?.preview && !isWorkspace(session.draft);
    if (!sessionPreview && !blending?.preview) return d;
    return {
      ...d,
      elements: d.elements.map((e) => {
        if (session && sessionPreview && e.id === session.id) {
          if (isSmartObject(e)) {
            const filters: SmartFilter[] =
              session.mode === "add"
                ? [...(e.filters ?? []), { id: "__preview", enabled: true, settings: session.draft, blendMode: "normal", opacity: 100 }]
                : (e.filters ?? []).map((f) => (f.id === session.filterId ? { ...f, settings: session.draft } : f));
            return { ...e, filters, filtersEnabled: true, ...(previewMask ? { filterMask: previewMask } : {}) };
          }
          if (pixelPreview?.id === e.id) return { ...e, ...pixelPreview.patch } as LabelElement;
        }
        if (blending?.preview && e.id === blending.id && isSmartObject(e)) {
          return {
            ...e,
            filters: (e.filters ?? []).map((f) => (f.id === blending.filterId ? { ...f, blendMode: blending.mode, opacity: blending.opacity } : f)),
          };
        }
        return e;
      }),
    };
  };

  /* ---------- smart filters on a layer ---------- */

  const updateFilters = (id: string, fn: (filters: SmartFilter[], el: SmartObjectElement) => Partial<SmartObjectElement>, key: string) =>
    designs.updateElement(id, (e) => (isSmartObject(e) ? (fn(e.filters ?? [], e) as Partial<LabelElement>) : null), `${key}:${Date.now()}`);

  const toggleFilter = (id: string, filterId: string | null) => {
    // A Filter Gallery smart filter can't be switched on where the mode won't run it.
    const f = filterId ? smartById(id)?.filters?.find((x) => x.id === filterId) : undefined;
    if (f && !f.enabled && f.settings.kind === "filterGallery" && !galleryReady()) return;
    return updateFilters(
      id,
      (filters, el) =>
        filterId === null
          ? { filtersEnabled: el.filtersEnabled === false ? undefined : false }
          : { filters: filters.map((f) => (f.id === filterId ? { ...f, enabled: !f.enabled } : f)) },
      "smart-filter-toggle"
    );
  };

  const removeFilter = (id: string, filterId: string) =>
    updateFilters(id, (filters) => withFilters(filters.filter((f) => f.id !== filterId)), "smart-filter-delete");

  const clearFilters = (id: string) => updateFilters(id, () => withFilters([]), "smart-filter-clear");

  const reorderFilter = (id: string, filterId: string, to: number) =>
    updateFilters(id, (filters) => ({ filters: moveFilter(filters, filterId, to) }), "smart-filter-move");

  const openBlending = (id: string, filterId: string) => {
    const f = smartById(id)?.filters?.find((x) => x.id === filterId);
    if (f) setBlending({ id, filterId, mode: f.blendMode, opacity: f.opacity, preview: true });
  };

  /* ---------- the filter mask ---------- */

  const setFilterMask = (id: string, mask: LayerMask | undefined, key: string) =>
    designs.updateElement(id, (e) => (isSmartObject(e) ? { filterMask: mask } : null), `${key}:${Date.now()}`);

  const toggleFilterMask = (id: string) => {
    const m = smartById(id)?.filterMask;
    if (m) setFilterMask(id, { ...m, enabled: !m.enabled }, "filter-mask-toggle");
  };

  const invertFilterMask = async (id: string) => {
    const m = smartById(id)?.filterMask;
    if (!m) return;
    const px = await decodeToGray(m.src, m.pxWidth, m.pxHeight);
    if (!px) return notify("error", "Couldn't read the filter mask in this browser.");
    setFilterMask(id, { ...maskFromPixels(invertPixels(px), m.pxWidth, m.pxHeight), enabled: m.enabled }, "filter-mask-invert");
  };

  const addFilterMask = (id: string) => {
    const el = smartById(id);
    if (!el) return;
    setFilterMask(id, filterMaskFromSelection(el, selection) ?? solidMask(el, 255), "filter-mask-add");
  };

  const filterMaskClick = (id: string, event: React.MouseEvent) => {
    const el = smartById(id);
    if (!el?.filterMask) return;
    if (event.shiftKey) return toggleFilterMask(id);
    if (event.ctrlKey || event.metaKey) return deps.loadMaskAsSelection({ ...el, mask: el.filterMask }, event.altKey ? "subtract" : "new");
    notify("info", "Filter mask: white shows the smart filters, black hides them. Ctrl-click loads it as a selection; Shift-click disables it.");
  };

  const filterMenu = (event: React.MouseEvent, id: string, filterId: string | null) => {
    const el = smartById(id);
    if (!el) return;
    const f = filterId ? el.filters?.find((x) => x.id === filterId) : undefined;
    deps.openMenu(
      event,
      buildSmartFilterMenu(
        {
          ...(f
            ? {
                blending: () => openBlending(id, f.id),
                edit: () => editFilter(id, f.id),
                toggle: () => toggleFilter(id, f.id),
                remove: () => removeFilter(id, f.id),
              }
            : {}),
          toggleAll: () => toggleFilter(id, null),
          toggleMask: () => toggleFilterMask(id),
          addMask: () => addFilterMask(id),
          deleteMask: () => setFilterMask(id, undefined, "filter-mask-delete"),
          invertMask: () => void invertFilterMask(id),
          clear: () => clearFilters(id),
        },
        { enabled: f?.enabled, allEnabled: el.filtersEnabled !== false, hasMask: !!el.filterMask, maskEnabled: !!el.filterMask?.enabled }
      ),
      f ? "Smart filter actions" : "Smart filters actions"
    );
  };

  /* ---------- Layer ▸ Smart Objects ---------- */

  const selectedSmart = isSmartObject(single) ? single : null;
  const smartSource = selectedSmart ? findSource(design.smartObjects, selectedSmart.sourceId) : null;

  const convertToSmartObject = () => {
    if (!selectedIds.length) return notify("info", "Select the layers to put in a smart object.");
    const id = rec({ type: "convertToSmartObject" }, () => designs.convertSelectionToSmartObject(selectedIds));
    if (id) notify("info", "Converted to a smart object. The original layers are kept inside — Layer ▸ Smart Objects ▸ Edit Contents.");
  };

  const rasterize = async (el: LabelElement | null = single) => {
    if (!el) return notify("info", "Select one layer to rasterize.");
    if (el.type === "image" || el.type === "raster") return notify("info", `"${el.name}" is already pixels.`);
    if (isAdjustmentLayer(el)) return notify("info", "Adjustment layers have no pixels of their own to rasterize.");
    setBusy(true);
    const activity = startActivity("Rasterize", { detail: el.name });
    try {
      const raster = await rasterizeLayer(el, design, number);
      if (!raster) {
        notify("error", "Couldn't rasterize in this browser.");
        return null;
      }
      rec({ type: "rasterize" }, () => designs.replaceElement(el.id, raster, "rasterize"));
      notify("info", `Rasterized "${el.name}" into a pixel layer.`);
      return raster;
    } finally {
      activity.end();
      setBusy(false);
    }
  };

  const convertToLayers = () => {
    if (!selectedSmart) return;
    const losses = convertLosses(selectedSmart);
    if (losses.length && !window.confirm(`Convert "${selectedSmart.name}" to layers? Its ${losses.join(", ")} will be discarded.`)) return;
    if (!designs.smartObjectToLayers(selectedSmart.id)) notify("error", "Couldn't take the layers out (too many layers in this design?).");
  };

  const editContents = (id = selectedSmart?.id) => {
    if (!id) return;
    const el = smartById(id);
    if (designs.openSmartContents(id) && el) {
      notify("info", `Editing the contents of "${el.name}". Every change updates the smart object — close the tab when you're done.`);
    }
  };

  const onReplaceFile = async (file: File) => {
    const id = replaceTarget.current;
    replaceTarget.current = null;
    const el = id ? smartById(id) : null;
    const source = el ? findSource(design.smartObjects, el.sourceId) : null;
    if (!el || !source) return;
    try {
      const src = await readImageFile(file);
      const natural = await measureImage(src);
      const width = source.width;
      const height = natural && natural.width > 0 ? (source.width * natural.height) / natural.width : source.height;
      designs.replaceSmartSource(source.id, {
        width,
        height,
        elements: [
          { id: newId(), type: "image", name: file.name.replace(/\.[^.]+$/, "") || "Image", x: 0, y: 0, width, height, rotation: 0, visible: true, src, fit: "fill" },
        ],
        groups: undefined,
      });
      notify("info", `Replaced the contents of "${el.name}". Its transform and smart filters are kept.`);
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Could not read that image.");
    }
  };

  const commands: Pick<
    MenuCommands,
    | "convertToSmartObject"
    | "smartObjectViaCopy"
    | "editContents"
    | "replaceContents"
    | "exportContents"
    | "resetSmartTransform"
    | "convertToLayers"
    | "rasterize"
    | "filter"
    | "blurGallery"
    | "filterGallery"
    | "lastFilter"
    | "convertForSmartFilters"
  > = {
    convertToSmartObject,
    smartObjectViaCopy: () => selectedSmart && designs.smartObjectViaCopy(selectedSmart.id),
    editContents: () => editContents(),
    replaceContents: () => {
      if (!selectedSmart) return;
      replaceTarget.current = selectedSmart.id;
      replaceRef.current?.click();
    },
    exportContents: () => {
      if (!selectedSmart || !smartSource) return;
      deps.exportDesign({ ...contentDesign(smartSource, design), id: newId(), name: smartSource.name });
    },
    resetSmartTransform: () => selectedSmart && smartSource && designs.patchElement(selectedSmart.id, resetTransformPatch(selectedSmart, smartSource), "Reset Transform"),
    convertToLayers,
    rasterize: () => void rasterize(),
    filter: (kind) => runFilter(kind),
    blurGallery: (tool) => runFilter("blurGallery", single, undefined, tool),
    filterGallery: (filter) => runFilter("filterGallery", single, undefined, undefined, filter),
    lastFilter: () => lastFilter && runFilter(lastFilter.kind, single, lastFilter),
    convertForSmartFilters: () => {
      if (!single || isSmartObject(single)) return;
      if (designs.convertSelectionToSmartObject([single.id])) notify("info", "Converted for smart filters: filters now stay editable.");
    },
  };

  const smartPanel: SmartPanelActions | undefined = selectedSmart
    ? {
        onEditContents: () => editContents(selectedSmart.id),
        onViaCopy: () => designs.smartObjectViaCopy(selectedSmart.id),
        onReplaceContents: commands.replaceContents,
        onExportContents: commands.exportContents,
        onResetTransform: commands.resetSmartTransform,
        onConvertToLayers: convertToLayers,
        onRasterize: () => void rasterize(selectedSmart),
        onAddFilter: (kind) => runFilter(kind, selectedSmart),
        onBlurGallery: (tool) => runFilter("blurGallery", selectedSmart, undefined, tool),
        onFilterGallery: () => runFilter("filterGallery", selectedSmart),
        filterGalleryBlocked: filterGalleryAvailability(colorMode).ok ? undefined : (filterGalleryAvailability(colorMode) as { reason: string }).reason,
        onEditFilter: (fid) => editFilter(selectedSmart.id, fid),
        onToggleFilter: (fid) => toggleFilter(selectedSmart.id, fid),
        onRemoveFilter: (fid) => removeFilter(selectedSmart.id, fid),
      }
    : undefined;

  const layerListProps = {
    onEditContents: (id: string) => editContents(id),
    onSmartFilterToggle: toggleFilter,
    onSmartFilterEdit: editFilter,
    onSmartFilterBlending: openBlending,
    onSmartFilterContextMenu: filterMenu,
    onSmartFilterMove: reorderFilter,
    onFilterMaskClick: filterMaskClick,
  };

  /* ---------- dialogs ---------- */

  const sessionEl = session ? elementById(session.id) : null;
  const blendingFilter = blending ? smartById(blending.id)?.filters?.find((f) => f.id === blending.filterId) : undefined;
  const promptEl = prompt ? elementById(prompt.id) : null;

  const dialogs: ReactNode = (
    <>
      <input
        ref={replaceRef}
        type="file"
        accept="image/*"
        hidden
        aria-label="Replace smart object contents"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) void onReplaceFile(file);
        }}
      />
      {session && sessionEl && isGallery(session.draft) && (
        <BlurGallery
          key={sessionKey ?? ""}
          settings={session.draft}
          tool={session.tool}
          target={
            session.target === "smart"
              ? `${session.mode === "edit" ? "Editing the smart filter" : "A smart filter"} on "${sessionEl.name}" — the contents stay untouched`
              : `Changes the pixels of "${sessionEl.name}"${selection ? " inside the selection" : ""}`
          }
          sample={sample?.px ?? null}
          sampleScale={sample?.scale}
          below={below}
          onChange={(draft) => setSession((s) => (s ? { ...s, draft } : s))}
          onOk={finishSession}
          onCancel={() => {
            setSession(null);
            setPixelPreview(null);
          }}
        />
      )}
      {session && sessionEl && isFilterGallery(session.draft) && (
        <FilterGallery
          key={sessionKey ?? ""}
          settings={session.draft}
          target={
            session.target === "smart"
              ? `${session.mode === "edit" ? "Editing the smart filter" : "A smart filter"} on "${sessionEl.name}" — the contents stay untouched`
              : `Changes the pixels of "${sessionEl.name}"${selection ? " inside the selection" : ""}`
          }
          sample={sample?.px ?? null}
          sampleScale={sample?.scale}
          below={below}
          grayscale={grayscale}
          docColors={galleryColors()}
          onChange={(draft) => setSession((s) => (s ? { ...s, draft } : s))}
          onOk={finishSession}
          onCancel={() => {
            setSession(null);
            setPixelPreview(null);
          }}
        />
      )}
      {session && sessionEl && isLiquify(session.draft) && (
        <Liquify
          key={sessionKey ?? ""}
          settings={session.draft}
          target={
            session.target === "smart"
              ? `${session.mode === "edit" ? "Editing the smart filter" : "A smart filter"} on "${sessionEl.name}" — the contents stay untouched`
              : `Changes the pixels of "${sessionEl.name}"${selection ? " inside the selection" : ""}`
          }
          sample={sample?.px ?? null}
          sampleScale={sample?.scale}
          below={below}
          maskSources={maskSources}
          backdrop={backdrop}
          detectFaces={deps.detectFaces}
          lastMesh={(() => {
            const last = lastSettings.current.get("liquify");
            return isLiquify(last) && (last.mesh || last.faces.length) ? last : null;
          })()}
          onChange={(draft) => setSession((s) => (s ? { ...s, draft } : s))}
          onOk={finishSession}
          onCancel={() => {
            setSession(null);
            setPixelPreview(null);
          }}
        />
      )}
      {session && sessionEl && isVanishingPoint(session.draft) && (
        <VanishingPoint
          key={sessionKey ?? ""}
          settings={session.draft}
          target={
            session.target === "smart"
              ? `${session.mode === "edit" ? "Editing the smart filter" : "A smart filter"} on "${sessionEl.name}" — the contents stay untouched, and every edit can be changed later`
              : `Changes the pixels of "${sessionEl.name}"${selection ? " inside the selection" : ""}`
          }
          sample={sample?.px ?? null}
          sampleScale={sample?.scale}
          below={below}
          color={deps.colors?.foreground}
          onChange={(draft) => setSession((s) => (s ? { ...s, draft } : s))}
          onOk={finishSession}
          onCancel={() => {
            setSession(null);
            setPixelPreview(null);
          }}
        />
      )}
      {session && sessionEl && isPuppetWarp(session.draft) && (
        <PuppetWarp
          key={sessionKey ?? ""}
          settings={session.draft}
          target={
            session.target === "smart"
              ? `${session.mode === "edit" ? "Editing the smart filter" : "A smart filter"} on "${sessionEl.name}" — the contents stay untouched, and the pins can be moved again later`
              : `Changes the pixels of "${sessionEl.name}"${selection ? " inside the selection" : ""}`
          }
          sample={sample?.px ?? null}
          sampleScale={sample?.scale}
          below={below}
          backdrop={backdrop}
          onChange={(draft) => setSession((s) => (s ? { ...s, draft } : s))}
          onOk={finishSession}
          onCancel={() => {
            setSession(null);
            setPixelPreview(null);
          }}
        />
      )}
      {session && sessionEl && isPerspectiveWarp(session.draft) && (
        <PerspectiveWarp
          key={sessionKey ?? ""}
          settings={session.draft}
          target={
            session.target === "smart"
              ? `${session.mode === "edit" ? "Editing the smart filter" : "A smart filter"} on "${sessionEl.name}" — the contents stay untouched, and the planes can be moved again later`
              : `Changes the pixels of "${sessionEl.name}"${selection ? " inside the selection" : ""}`
          }
          sample={sample?.px ?? null}
          sampleScale={sample?.scale}
          below={below}
          backdrop={backdrop}
          onChange={(draft) => setSession((s) => (s ? { ...s, draft } : s))}
          onOk={finishSession}
          onCancel={() => {
            setSession(null);
            setPixelPreview(null);
          }}
        />
      )}
      {session && sessionEl && isCameraRaw(session.draft) && (
        <CameraRaw
          key={sessionKey ?? ""}
          settings={session.draft}
          target={
            session.target === "smart"
              ? `${session.mode === "edit" ? "Editing the smart filter" : "A smart filter"} on "${sessionEl.name}" — the contents stay untouched`
              : `Changes the pixels of "${sessionEl.name}"${selection ? " inside the selection" : ""}`
          }
          sample={sample?.px ?? null}
          sampleScale={sample?.scale}
          below={below}
          ai={deps.cameraRawAi}
          onChange={(draft) => setSession((s) => (s ? { ...s, draft } : s))}
          onOk={finishSession}
          onCancel={() => {
            setSession(null);
            setPixelPreview(null);
          }}
        />
      )}
      {session && sessionEl && !isWorkspace(session.draft) && (
        <FilterDialog
          key={sessionKey ?? ""}
          settings={session.draft}
          target={session.target === "smart" ? `Smart filter on "${sessionEl.name}" — the contents stay untouched` : `Changes the pixels of "${sessionEl.name}"${selection ? " inside the selection" : ""}`}
          sample={sample?.px ?? null}
          sampleScale={sample?.scale}
          sampleFit={sample?.fit}
          below={below}
          preview={session.preview}
          onPreviewChange={(preview) => setSession((s) => (s ? { ...s, preview } : s))}
          onChange={(draft) => setSession((s) => (s ? { ...s, draft } : s))}
          onOk={finishSession}
          onCancel={() => {
            setSession(null);
            setPixelPreview(null);
          }}
        />
      )}
      {blending && blendingFilter && (
        <SmartFilterBlendingDialog
          name={filterLabel(blendingFilter.settings)}
          mode={blending.mode}
          opacity={blending.opacity}
          preview={blending.preview}
          onPreviewChange={(preview) => setBlending((b) => (b ? { ...b, preview } : b))}
          onChange={(mode, opacity) => setBlending((b) => (b ? { ...b, mode, opacity } : b))}
          onOk={(mode, opacity) => {
            const b = blending;
            setBlending(null);
            updateFilters(b.id, (filters) => ({ filters: filters.map((f) => (f.id === b.filterId ? { ...f, blendMode: mode, opacity } : f)) }), "smart-filter-blend");
          }}
          onCancel={() => setBlending(null)}
        />
      )}
      {prompt && promptEl && (
        <ConvertForFilterDialog
          layerKind={kindOfLayer(promptEl)}
          onCancel={() => setPrompt(null)}
          onSmart={() => {
            const p = prompt;
            setPrompt(null);
            const id = designs.convertSelectionToSmartObject([p.id]);
            if (id) setPending({ id, kind: p.kind, type: "smart", tool: p.tool, galleryFilter: p.galleryFilter });
          }}
          onRasterize={() => {
            const p = prompt;
            setPrompt(null);
            const el = elementById(p.id);
            void rasterize(el).then((raster) => {
              if (raster) setPending({ id: raster.id, kind: p.kind, type: "raster", tool: p.tool, galleryFilter: p.galleryFilter });
            });
          }}
        />
      )}
    </>
  );

  return {
    commands,
    lastFilter: lastFilter?.kind ?? null,
    smartSource,
    applyPreview,
    layerListProps,
    smartPanel,
    dialogs,
    dialogOpen: !!session || !!blending || !!prompt,
    busy,
    /** Playing an action: a recorded filter, applied with no dialog. */
    applyRecorded,
    /** Playing an action: rasterize the selected layer, and wait for it. */
    rasterize: (el: LabelElement | null) => rasterize(el),
  };
};
