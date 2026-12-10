import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ImageElement, LabelElement, LayerColorTag, NumberElement, TextElement, Typography } from "./types";
import { isPathText, isPointText, measurePointText } from "./lib/textLayout";
import { patchTypography } from "./lib/typography";
import { Button, NumberInput, PrintSheet } from "./components";
import Canvas from "./components/Canvas";
import type { CreatableType, CropSession, PaintTarget } from "./components/Canvas";
import AiPanel from "./components/AiPanel";
import TaskBar from "./components/TaskBar";
import { DescribeDialog, ExpandDialog, ModifyDialog, SelectAndMaskPanel } from "./components/AiDialogs";
import type { RefineOutput } from "./components/AiDialogs";
import LayerList from "./components/LayerList";
import Properties from "./components/Properties";
import Toolbar from "./components/Toolbar";
import OptionsBar from "./components/OptionsBar";
import DocumentTabs from "./components/DocumentTabs";
import StatusBar from "./components/StatusBar";
import ActivityIndicator from "./components/ActivityIndicator";
import { usePanelLayout } from "./components/usePanelLayout";
import type { PanelChrome } from "./components/Dock";
import { ContextMenu, MenuBar } from "./components/Menu";
import type { ContextMenuState } from "./components/Menu";
import { AppearanceDialog } from "./components/Dialogs";
import ShortcutsDialog from "./components/ShortcutsDialog";
import { ManageWorkspacesDialog, SaveWorkspaceDialog, WorkspaceSwitcher } from "./components/WorkspaceDialogs";
import { useSavedWorkspaces } from "./lib/workspaces";
import { DistractionFreeExit } from "./components/DistractionFree";
import { Icon } from "./components/icons";
import FontManager from "./components/FontManager";
import FontWarnings from "./components/FontWarnings";
import { useDesigns } from "./lib/useDesigns";
import { createElement, createImageOverlayPreset, DEFAULT_TYPOGRAPHY, PRESETS } from "./lib/defaults";
import type { Preset } from "./lib/defaults";
import { MAX_COUNT, MAX_DESIGNS } from "./lib/storage";
import { activeData, runLength } from "./lib/printData";
import type { ExportJob } from "./lib/export/plan";
import type { AutosaveDisk } from "./lib/autosave/disks";
import { defaultAutosaveDisk } from "./lib/autosave/disks";
import { formatWhen, useAutosave } from "./lib/autosave/useAutosave";
import { ProjectError, parseProject, projectFileName, projectName, serializeProject } from "./lib/project/format";
import { PX_PER_MM } from "./lib/units";
import { useTheme } from "./lib/theme";
import { lastNumber } from "./lib/numbering";
import { waitForDesignFonts } from "./lib/fontLoader";
import { useFontsReady } from "./lib/useFontsReady";
import { findMissingFonts, fontSignature } from "./lib/fontAvailability";
import { FONT_OPTIONS } from "./lib/fonts";
import type { ToolId } from "./lib/tools";
import { familyOf, isSelectionTool, nextInFamily, TOOL_FAMILIES, TOOLS, toolById } from "./lib/tools";
import { actionsFor, eventToBinding, getKeymap, useKeymap } from "./lib/shortcuts";
import { useAi } from "./lib/ai/useAi";
import { cameraRawAi } from "./lib/cameraRawAi";
import { liquifyFaceFinder } from "./lib/liquifyAi";
import type { ColorMode } from "./types";
import { colorModeLabel, colorModeOf, convertColorMode, enabledGalleryFilters, galleryAllowed } from "./lib/colorMode";
import { useModelManager } from "./lib/ai/useModelManager";
import { AutosaveDialog, DataMergeDialog, ExportDialog, HomeSettingsDialog, LayerStyleDialog, MemoryDialog, ModelManagerDialog, FindReplaceDialog, NewProjectDialog, PresetLibraryDialog } from "./components/lazy";
import LinkedLayerBar from "./components/LinkedLayerBar";
import ActionsPanel from "./components/ActionsPanel";
import type { ActionCommand, ActionDef, StepOp } from "./lib/actions/model";
import { isUnsupported, layerTypeName, playable } from "./lib/actions/model";
import { toSteps } from "./lib/actions/recorder";
import { editPatches, resolveTarget, selectionFor } from "./lib/actions/apply";
import { appendSteps, createAction } from "./lib/actions/store";
import { newId } from "./lib/units";
import type { ReplaceOutcome } from "./lib/findReplace";
import { linkFamily, linkMatching, linkSizes as countLinks, setLinkPrefs, stepLinked, unlinkLayers, useLinkPrefs } from "./lib/linkedLayers";
import type { LayerStyleDraft, LayerStylePage } from "./components/LayerStyleDialog";
import { DEFAULT_GLOBAL_LIGHT, tidyStyle } from "./lib/layerStyle";
import { useGenerative } from "./lib/ai/useGenerative";
import { SKY_PROMPT, useSelection } from "./lib/selection/useSelection";
import type { ModifyKind } from "./lib/selection/useSelection";
import type { AddMaskKind } from "./lib/layerOps";
import {
  applyMaskToRaster,
  buildMask,
  clearRasterPixels,
  hideSelectionInMask,
  invertMask as invertMaskOf,
  layerViaCopy as copySelectedPixels,
} from "./lib/layerOps";
import { maskFrame, maskPixelSize, toGrey } from "./lib/masks";
import type { PanelId, ToolDefaults } from "./lib/workspace";
import { DEFAULT_TOOL_DEFAULTS, useWorkspace } from "./lib/workspace";
import type { CategoryId } from "./lib/properties";
import { kindOf, resolveCategory } from "./lib/properties";
import type { Alignment, Distribution } from "./lib/align";
import { align, alignReference, distribute } from "./lib/align";
import {
  applyCrop,
  centredCropForRatio,
  clearCrop,
  fullFrame,
  NO_CROP,
} from "./lib/imageEdit";
import type { Rect } from "./lib/imageEdit";
import {
  imageNameOf,
  isImageFile,
  isJsonFile,
  measureImage,
  placementFor,
  readImageFile,
  UNSUPPORTED_IMAGE,
} from "./lib/imageFiles";
import type { MenuCommands, MenuContext } from "./lib/menus";
import { buildEffectMenu, fillOrAdjustmentItems, guideMenuItems, optionsBarMenu, rulerMenuItems, shapeItems, toolbarStripMenu, workspaceItems } from "./lib/menus";
import type { Guide } from "./types";
import type { GuidePrefs } from "./lib/guides";
import { applyLayout, guidesFromBox, makeGuide, mergeGuides } from "./lib/guides";
import { outlineOf } from "./lib/transform";
import { GuideLayoutDialog, GuideOptionsDialog, NewGuideDialog } from "./components/GuideDialogs";
import { adjustmentDef, createAdjustment, isAdjustmentLayer } from "./lib/adjustments";
import type { Histogram } from "./lib/histogram";
import { computeHistogram, equalizeLut } from "./lib/histogram";
import { composeRgba } from "./lib/selection/compose";
import BrushPanel from "./components/BrushPanel";
import type { AdjustmentKind, EffectKind, LayerEffect, RasterElement } from "./types";
import { createEffect, duplicateEffect, presetEffects, supportsEffects } from "./lib/effects";
import { expandSelection, itemBounds, membersOf, topLevelItems } from "./lib/layers";
import { nextShape, shapeDef } from "./lib/shapes";
import type { TransformMode, TransformSession } from "./lib/freeTransform";
import {
  beginTransform,
  canWarp,
  flipSession,
  isChanged,
  previewElements,
  resetSession,
  rotateSession,
  setWarpStyle,
  TRANSFORM_MODES,
  transformPatches,
} from "./lib/freeTransform";
import type { MoveToolPrefs } from "./lib/workspace";
import HomeScreen from "./components/HomeScreen";
import { useSmartFilters } from "./useSmartFilters";
import { exportState } from "./lib/storage";
import { isContentsDesign } from "./lib/smartObjects";
import { ensureSmartRenders } from "./lib/smartRender";
import type { MemoryTab } from "./lib/memory";
import { editorBytes, formatBytes } from "./lib/memory";
import type { TipAction } from "./lib/memoryTips";
import { buildTips } from "./lib/memoryTips";
import { useMemoryChecks } from "./lib/useMemoryChecks";
import { ScratchStore } from "./lib/scratch/store";
import { useScratch } from "./lib/scratch/useScratch";
import type { PresetChoice } from "./components/NewProjectDialog";
import { useHomePrefs, useSavedPresets } from "./lib/home";
import type { LabelDesign } from "./types";
import type { PathOp, VectorPath } from "./types";
import type { MenuEntry } from "./components/Menu";
import { releaseFromPath, typeOnPathPatch, typePathAt, usePaths } from "./lib/paths/usePaths";
import type { PathTarget } from "./lib/paths/targets";
import { nextPathName, readTarget, sameTarget } from "./lib/paths/targets";
import { pathToSelection, selectionToPath } from "./lib/paths/region";
import { rasterizeVectorMask as rasterizeVectorMaskOf, strokePathPixels } from "./lib/paths/paint";
import { useFill } from "./lib/fill/useFill";
import { selectionCoverage } from "./lib/fill/engine";
import type { RetouchBegin } from "./components/Retouch";
import type { FillContents, FillSettings } from "./lib/fill/settings";
import FillDialog, { DefinePatternDialog } from "./components/FillDialog";
import type { EdgeMap } from "./lib/paths/edges";
import { edgeMap } from "./lib/paths/edges";
import { arrangeComponents, componentKeys, componentsOf, deleteAnchors, deleteComponents, parseKey, setOps, toCorner, toSmooth, updatePoint } from "./lib/paths/edit";
import type { CanvasPaths } from "./components/PathTools";
import PathsPanel from "./components/PathsPanel";
import CharacterPanel from "./components/CharacterPanel";
import Navigator from "./components/Navigator";
import { clampZoom, nextZoomStep } from "./lib/zoom";
import HistoryPanel from "./components/HistoryPanel";
import { MakeSelectionDialog, MakeWorkPathDialog, PathNameDialog, StrokePathDialog } from "./components/PathDialogs";
import type { StrokePathOptions } from "./components/PathDialogs";
import { featherSelection } from "./lib/selection/morph";
import type { SelectionMode } from "./lib/selection/mask";
import { isPathTool } from "./lib/tools";
import type { Rgba } from "./lib/selection/wand";

const shapeLabel = (kind: Parameters<typeof shapeDef>[0]) => shapeDef(kind).label;
import { stepBrushSize } from "./lib/brush";
import type { BrushSettings } from "./lib/brush";
import {
  buildCanvasMenu,
  buildLayerMenu,
  buildMaskMenu,
  buildMenuBar,
  buildToolMenu,
  buildTransformMenu,
  layerPickerItems,
  newDesignItems,
} from "./lib/menus";

type Status = { tone: "info" | "error"; message: string } | null;


const isTypingTarget = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
};

function App({ autosaveDisk }: { /** Where autosaves go; left out, the build's own (browser storage, or files on desktop). */ autosaveDisk?: AutosaveDisk | null } = {}) {
  /** Where old undo steps go to free memory; configured from the workspace below. */
  const [scratchStore] = useState(() => new ScratchStore());
  const designs = useDesigns(scratchStore);
  const {
    state,
    activeDesign,
    selected,
    selectedIds,
    selectedGroup,
    layerState,
    groupSelection,
    ungroupSelection,
    patchGroup,
    moveLayers,
    updateEffects,
    convertSelectionToSmartObject,
    smartObjectViaCopy,
    smartObjectToLayers,
    replaceSmartSource,
    updateElement,
    replaceElement,
    openSmartContents,
    closeSmartContents,
    setSelectedId,
    selectElement,
    setSelection,
    selectAll,
    patchDesign,
    editDesigns,
    updateDesign,
    setGuides,
    patchElement,
    patchElements,
    patchElementAndDesign,
    addElement,
    deleteElement,
    deleteElements,
    duplicateElement,
    duplicateElements,
    reorderElement,
    arrangeElements,
    toggleVisible,
    setVisibility,
    soloVisible,
    selectDesign,
    addDesign,
    duplicateDesign,
    deleteDesign,
    setPrint,
    addFont,
    removeFont,
    importJson,
    exportJson,
    undo,
    redo,
    canUndo,
    canRedo,
    saveFailed,
    historyMemory,
    clearHistory,
    batch,
  } = designs;

  const fontsReady = useFontsReady(activeDesign);

  // Re-measured once fonts are ready, so a just-uploaded family is not
  // reported missing while its file is still decoding.
  // Keyed on what the check reads (families and layer names), so moving or
  // restyling a layer does not measure text again.
  const fontKey = fontSignature(activeDesign);
  const missingFonts = useMemo(
    () => (fontsReady ? findMissingFonts(activeDesign) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fontKey, fontsReady]
  );

  const theme = useTheme();
  const { prefs: ws, update: updateWs, patchPanel, revealPanel, togglePanel, movePanel, dropPanel, dropGroup, resetWorkspace } =
    useWorkspace();
  /** Window ▸ Workspace: the presets and saved panel arrangements. */
  const workspaces = useSavedWorkspaces(ws, updateWs);

  /* ---------- Home screen ---------- */
  const home = useHomePrefs();
  const savedPresets = useSavedPresets();
  /** The landing page, or the editor. Home opens first unless switched off in Home settings. */
  const [view, setView] = useState<"home" | "editor">(() => (home.prefs.showOnStartup ? "home" : "editor"));
  const viewRef = useRef(view);
  viewRef.current = view;
  /** The New project dialog, and the preset it opened on. */
  const [newProject, setNewProject] = useState<{ initial?: PresetChoice } | null>(null);
  const [homeSettings, setHomeSettings] = useState(false);
  // Menus show the user's shortcuts, so they rebuild when the keymap changes (here or in another tab).
  useKeymap();

  const [tool, setToolState] = useState<ToolId>("move");
  const [spaceHeld, setSpaceHeld] = useState(false);
  // 0 means "fit the label to the work area".
  const [zoom, setZoom] = useState(0);
  const [fitScale, setFitScale] = useState(1);
  const [zoomOutMode, setZoomOutMode] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [snap, setSnap] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [printing, setPrinting] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [dialog, setDialog] = useState<
    | "appearance"
    | "shortcuts"
    | "presets"
    | "describe"
    | { kind: "modify"; modify: ModifyKind }
    | { kind: "expand"; id: string }
    | { kind: "layerStyle"; id: string; page?: LayerStylePage }
    | { kind: "newGuide"; editId?: string }
    | "guideLayout"
    | "guideOptions"
    | "dataMerge"
    | "autosave"
    | { kind: "export"; job: ExportJob }
    | { kind: "makeSelection"; target: PathTarget }
    | { kind: "fillPath"; target: PathTarget }
    | { kind: "fill"; contents?: FillContents }
    | "definePattern"
    | { kind: "strokePath"; target: PathTarget }
    | "makeWorkPath"
    | { kind: "pathName"; id: string; title: string; initial: string }
    | "newWorkspace"
    | "manageWorkspaces"
    | null
  >(null);
  /** Guides an open guide dialog is previewing on the canvas. */
  const [guidePreview, setGuidePreview] = useState<Guide[] | null>(null);
  /** What the open Layer Style dialog is showing on the canvas, before OK. */
  const [stylePreview, setStylePreview] = useState<{ id: string; draft: LayerStyleDraft } | null>(null);
  /** The tool each family slot (marquees, lassos, selection tools) shows. */
  const [familyTools, setFamilyTools] = useState<Record<string, ToolId>>(() =>
    Object.fromEntries(TOOL_FAMILIES.map((f) => [f.id, f.tools[0]]))
  );
  /** The layer whose mask (rather than pixels) the brush paints on. */
  const [maskTarget, setMaskTarget] = useState<string | null>(null);
  const [crop, setCrop] = useState<CropSession | null>(null);
  const [cropRatioKey, setCropRatioKey] = useState("free");
  const [focusContentNonce, setFocusContentNonce] = useState(0);
  /** The running Free Transform (Ctrl+T), if any. */
  const [transform, setTransform] = useState<TransformSession | null>(null);

  const importRef = useRef<HTMLInputElement>(null);
  const placeRef = useRef<HTMLInputElement>(null);
  const projectRef = useRef<HTMLInputElement>(null);
  /** When set, the next placed file replaces this image layer's source. */
  const replaceTarget = useRef<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const statusTimer = useRef<number | undefined>(undefined);

  const effectiveTool: ToolId = spaceHeld ? "hand" : tool;
  const scale = zoom === 0 ? fitScale : zoom;
  const selectedCount = selectedIds.length;

  /** While an action plays, messages are collected for its report instead of flashing past. */
  const playbackRef = useRef<{ notes: { tone: "info" | "error"; message: string }[] } | null>(null);
  const notify = useCallback((tone: "info" | "error", message: string) => {
    if (playbackRef.current) {
      playbackRef.current.notes.push({ tone, message });
      return;
    }
    setStatus({ tone, message });
    window.clearTimeout(statusTimer.current);
    statusTimer.current = window.setTimeout(() => setStatus(null), tone === "error" ? 6000 : 3500);
  }, []);

  /* ---------------------------------------------------------------------
   * Find and Replace, and linked layers
   * ------------------------------------------------------------------ */

  /** Find and Replace is a floating window, not a modal: the canvas stays live beside it. */
  const [findOpen, setFindOpen] = useState(false);
  /** The layer marked on the canvas: Find and Replace's current match… */
  const [findMark, setFindMark] = useState<{ designId: string; elementId: string } | null>(null);
  /** …or, for a moment, a linked layer just gone to. */
  const [linkMark, setLinkMark] = useState<{ designId: string; elementId: string } | null>(null);
  const linkMarkTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(linkMarkTimer.current), []);
  const linkPrefs = useLinkPrefs();
  const linkCounts = useMemo(() => countLinks(state.designs), [state.designs]);

  /* ---------------------------------------------------------------------
   * AI, pixel selection and generative editing
   * ------------------------------------------------------------------ */

  const ai = useAi(ws.ai);
  const aiModels = useModelManager(ai);
  const [modelsOpen, setModelsOpen] = useState(false);
  const setAiPrefs = (patch: Partial<typeof ws.ai>) => updateWs((p) => ({ ai: { ...p.ai, ...patch } }));
  const sel = useSelection({
    design: activeDesign,
    layer: selectedCount === 1 ? selected : null,
    prefs: ws.toolDefaults.select,
    ai,
    previewNumber: state.print.startNumber,
    notify,
    store: designs.selections,
    commit: designs.setSelectionOf,
    asCommand: designs.asCommand,
  });
  const gen = useGenerative({
    design: activeDesign,
    layer: selectedCount === 1 ? selected : null,
    selection: sel.hasSelection ? sel.selection : null,
    ai,
    prefs: ws.ai,
    previewNumber: state.print.startNumber,
    addElement: (type, overrides) => addElement(type, overrides),
    patchElement,
    batch,
    notify,
  });

  /* ---------- memory and scratch disks ---------- */

  const scratch = useScratch(scratchStore, ws.scratch, ai.status === "online", ws.ai.endpoint);
  useEffect(() => scratchStore.onError((message) => notify("error", message)), [scratchStore, notify]);

  // Autosave and recovery: the project, written by itself to browser storage (or to files, on desktop).
  const [disk] = useState(() => (autosaveDisk !== undefined ? autosaveDisk : defaultAutosaveDisk()));
  const autosave = useAutosave({
    disk,
    prefs: ws.autosave,
    state,
    selections: designs.selections,
    revision: designs.revision,
    loadProject: designs.loadProject,
    isUntouched: designs.isUntouched,
    notify,
  });
  const [memoryTab, setMemoryTab] = useState<MemoryTab | null>(null);
  const memory = useMemoryChecks({
    designs: state.designs,
    activeId: state.activeId,
    history: historyMemory,
    variations: gen.variations,
    saveFailed,
    scratchUsage: () => scratchStore.usage(),
    server: ai.status === "online" ? scratch.api.system : null,
  });
  /** Open the Memory dialog: every opening is a fresh check. */
  const openMemory = (tab: MemoryTab) => {
    setMemoryTab(tab);
    void memory.check();
  };
  /** Re-measure once React has applied whatever an action just changed. */
  const recheckMemory = () => window.setTimeout(() => void memory.check(), 0);
  const purgeHistory = () => {
    clearHistory();
    notify("info", "Undo history cleared.");
  };
  const undoLabel = designs.history.items[designs.history.cursor]?.label;
  const redoLabel = designs.history.items[designs.history.cursor + 1]?.label;
  const designNames = useMemo(() => Object.fromEntries(state.designs.map((d) => [d.id, d.name])), [state.designs]);
  const runMemoryAction = async (kind: TipAction) => {
    if (kind === "scratchSettings") return setMemoryTab("scratch");
    if (kind === "clearHistory") purgeHistory();
    if (kind === "clearAlternatives") {
      gen.clearAlternatives();
      notify("info", "Cleared the unused AI results. The ones you picked stay on their layers.");
    }
    if (kind === "unloadModels") {
      const loaded = memory.current?.server?.loadedModels ?? [];
      const results = await Promise.allSettled(loaded.map((m) => scratch.api.unloadModel(m.id)));
      const failed = results.filter((r) => r.status === "rejected").length;
      if (failed) notify("error", `Couldn't unload ${failed} of ${loaded.length} models.`);
      else notify("info", `Unloaded ${loaded.length} model${loaded.length === 1 ? "" : "s"}.`);
      ai.refresh();
    }
    recheckMemory();
  };
  const onScratchDisks = scratch.views.filter((v) => v.enabled);
  const memoryTips = memory.current
    ? buildTips(memory.current, {
        scratchOn: onScratchDisks.length > 0,
        scratchAllFull: onScratchDisks.length > 0 && onScratchDisks.every((v) => v.full),
        keepRecent: ws.scratch.keepRecent,
      })
    : [];

  // Painting on a mask only lasts while that layer is the one selected.
  const maskLayer =
    maskTarget && selected?.id === maskTarget && selectedCount === 1 && selected.mask ? selected : null;
  useEffect(() => {
    if (maskTarget && !maskLayer) setMaskTarget(null);
  }, [maskTarget, maskLayer]);

  /* ---------- paths: the Pen tools, the Paths panel, vector masks ---------- */

  const paths = usePaths({
    design: activeDesign,
    selected: selectedCount === 1 ? selected : null,
    updateDesign,
    addElement: (type, overrides) => addElement(type, overrides),
    selectLayer: setSelectedId,
    shapeDefaults: ws.toolDefaults.shape,
    pen: ws.toolDefaults.pen,
    notify,
  });

  /* ---------------------------------------------------------------------
   * Zoom & viewport
   * ------------------------------------------------------------------ */

  // Recompute "fit" whenever the work area or the label size changes, so the
  // whole label stays visible at any window size.
  useEffect(() => {
    const node = viewportRef.current;
    if (!node) return;
    const recompute = () => {
      const pad = 96;
      const w = (node.clientWidth - pad) / (activeDesign.width * PX_PER_MM);
      const h = (node.clientHeight - pad) / (activeDesign.height * PX_PER_MM);
      setFitScale(Math.max(0.1, Math.min(w, h, 2)));
    };
    recompute();
    const observer = new ResizeObserver(recompute);
    observer.observe(node);
    return () => observer.disconnect();
  }, [activeDesign.width, activeDesign.height, view]);

  /** The label point under the cursor, kept there across a zoom change. */
  const zoomAnchor = useRef<{ mmX: number; mmY: number; clientX: number; clientY: number } | null>(null);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  /**
   * Zoom to `next`, keeping the label point at (atX, atY) where it is.
   * Without a point — a menu, a key, a typed percentage, the Navigator's
   * slider — the middle of the work area stays put, so zooming never loses
   * the spot being looked at.
   */
  const zoomTo = useCallback((next: number, atX?: number, atY?: number) => {
    const target = clampZoom(next);
    const viewport = viewportRef.current;
    const surface = viewport?.querySelector("[data-label-surface]");
    let clientX = atX;
    let clientY = atY;
    if (viewport && (clientX === undefined || clientY === undefined)) {
      const box = viewport.getBoundingClientRect();
      clientX = box.left + viewport.clientLeft + (viewport.clientWidth || box.width) / 2;
      clientY = box.top + viewport.clientTop + (viewport.clientHeight || box.height) / 2;
    }
    if (surface && clientX !== undefined && clientY !== undefined && !zoomAnchor.current) {
      const rect = surface.getBoundingClientRect();
      const s = scaleRef.current;
      zoomAnchor.current = {
        mmX: (clientX - rect.left) / (PX_PER_MM * s),
        mmY: (clientY - rect.top) / (PX_PER_MM * s),
        clientX,
        clientY,
      };
    }
    scaleRef.current = target;
    setZoom(target);
  }, []);

  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const viewport = viewportRef.current;
    const surface = viewport?.querySelector("[data-label-surface]");
    if (!anchor || !viewport || !surface) return;
    const rect = surface.getBoundingClientRect();
    viewport.scrollLeft += rect.left - (anchor.clientX - anchor.mmX * PX_PER_MM * scale);
    viewport.scrollTop += rect.top - (anchor.clientY - anchor.mmY * PX_PER_MM * scale);
  }, [scale]);

  const stepZoom = useCallback(
    (direction: 1 | -1, clientX?: number, clientY?: number) => {
      const next = nextZoomStep(scaleRef.current, direction);
      if (next) zoomTo(next, clientX, clientY);
    },
    [zoomTo]
  );

  const zoomBy = useCallback(
    (factor: number, clientX: number, clientY: number) => zoomTo(scaleRef.current * factor, clientX, clientY),
    [zoomTo]
  );

  /* ---------------------------------------------------------------------
   * Tabs: which designs are open
   * ------------------------------------------------------------------ */

  const openIds = useMemo(() => {
    const existing = new Set(state.designs.map((d) => d.id));
    let ids = ws.openDesignIds.filter((id) => existing.has(id));
    if (ids.length === 0) ids = state.designs.map((d) => d.id);
    if (!ids.includes(activeDesign.id)) ids = [...ids, activeDesign.id];
    return ids;
  }, [ws.openDesignIds, state.designs, activeDesign.id]);

  useEffect(() => {
    if (openIds.join() !== ws.openDesignIds.join()) updateWs({ openDesignIds: openIds });
  }, [openIds, ws.openDesignIds, updateWs]);

  const openTabs = openIds
    .map((id) => state.designs.find((d) => d.id === id))
    .filter((d): d is NonNullable<typeof d> => !!d);

  const closeTab = (id: string) => {
    // A smart object's contents tab: its edits are already on the document.
    if (state.designs.find((d) => d.id === id)?.smartContentOf) {
      updateWs({ openDesignIds: openIds.filter((x) => x !== id) });
      closeSmartContents(id);
      return;
    }
    if (openIds.length <= 1) return;
    const at = openIds.indexOf(id);
    const rest = openIds.filter((x) => x !== id);
    updateWs({ openDesignIds: rest });
    if (id === activeDesign.id) selectDesign(rest[Math.min(at, rest.length - 1)]);
  };

  /* ---------------------------------------------------------------------
   * Properties category, per kind of selection
   * ------------------------------------------------------------------ */

  const kind = kindOf(selectedCount, selected, !!selectedGroup);
  const category = resolveCategory(kind, ws.propertiesTab[kind]);
  const setCategory = (next: CategoryId, forKind = kind) =>
    updateWs((p) => ({ propertiesTab: { ...p.propertiesTab, [forKind]: next } }));

  /** Show the Properties panel on a given category. */
  const openProperties = (next?: CategoryId, forKind = kind) => {
    if (next) setCategory(next, forKind);
    revealPanel("properties");
  };

  /* ---------------------------------------------------------------------
   * Crop
   * ------------------------------------------------------------------ */

  const cropElement = crop
    ? (activeDesign.elements.find((e) => e.id === crop.id && e.type === "image") as ImageElement | undefined)
    : undefined;

  // A crop whose image vanished (deleted, undone, other design) just ends.
  useEffect(() => {
    if (crop && !cropElement) setCrop(null);
  }, [crop, cropElement]);

  const commitCrop = useCallback(() => {
    if (!crop || !cropElement) return;
    patchElement(cropElement.id, applyCrop(cropElement, crop.crop) as Partial<LabelElement>, "Crop");
    setCrop(null);
  }, [crop, cropElement, patchElement]);

  const startCrop = (id: string) => {
    const el = activeDesign.elements.find((e) => e.id === id);
    if (!el || el.type !== "image" || !el.src) {
      notify("info", "Select an image layer with a picture to crop.");
      return;
    }
    if (crop && crop.id !== id) commitCrop();
    setSelectedId(id);
    setToolState("crop");
    setCropRatioKey("free");
    setCrop({ id, crop: el.crop ?? { ...NO_CROP }, ratio: null });
  };

  const setCropRatio = (key: string) => {
    setCropRatioKey(key);
    if (!crop || !cropElement) return;
    const frame = fullFrame(cropElement);
    const ratio = key === "free" ? null : key === "original" ? frame.width / frame.height : Number(key);
    setCrop({
      ...crop,
      ratio,
      crop: ratio ? centredCropForRatio(frame, ratio) : crop.crop,
    });
  };

  /** The Paths panel opens the first time a path tool is picked in a session. */
  const pathsPanelShown = useRef(false);
  const setTool = (next: ToolId) => {
    if (isPathTool(next) && !pathsPanelShown.current) {
      pathsPanelShown.current = true;
      if (!ws.panels.paths.visible) revealPanel("paths");
    }
    const family = familyOf(next);
    if (family) setFamilyTools((f) => (f[family.id] === next ? f : { ...f, [family.id]: next }));
    if (next === tool) return;
    // Leaving the crop tool keeps the crop, as switching tools does in
    // desktop editors; Esc is the way to throw it away. Free Transform too.
    if (tool === "crop" && crop) commitCrop();
    if (transform) commitTransform();
    setToolState(next);
    setContextMenu(null);
    if (next === "crop" && selected?.type === "image" && selected.src && selectedCount === 1) {
      setCropRatioKey("free");
      setCrop({ id: selected.id, crop: selected.crop ?? { ...NO_CROP }, ratio: null });
    }
  };

  /* ---------------------------------------------------------------------
   * Free Transform (Ctrl+T)
   * ------------------------------------------------------------------ */

  const moveTool = ws.moveTool;
  const setMoveTool = (patch: Partial<MoveToolPrefs>) => updateWs((p) => ({ moveTool: { ...p.moveTool, ...patch } }));
  const selectionKey = `${activeDesign.id}:${selectedIds.join("|")}`;

  /** Write a session's result to the design as one undo step, and end it. */
  const commitTransform = useCallback(
    (session: TransformSession | null = transform) => {
      if (!session) return;
      setTransform(null);
      if (session.designId !== activeDesign.id) return;
      // Layers that vanished meanwhile (deleted, undone) are left alone.
      const live = new Set(activeDesign.elements.map((e) => e.id));
      const patches = Object.fromEntries(Object.entries(transformPatches(session)).filter(([id]) => live.has(id)));
      if (isChanged(session) && Object.keys(patches).length) {
        const label = TRANSFORM_MODES.find((m) => m.value === session.mode)?.label ?? "Free Transform";
        patchElements(patches, `transform:${Date.now()}`, label);
      }
    },
    [transform, activeDesign, patchElements]
  );

  const cancelTransform = () => setTransform(null);

  /** History panel: go to a step. A running Free Transform is thrown away first, as Undo does. */
  const jumpToStep = (id: number) => {
    if (transform) cancelTransform();
    designs.jumpTo(id);
  };

  /** A session on the current selection, or null (with a message) if there is nothing to transform. */
  const newSession = (mode: TransformMode): TransformSession | null => {
    const ids = expandSelection(selectedIds, layerState);
    if (ids.length === 0) {
      notify("info", "Select a layer to transform.");
      return null;
    }
    const session = beginTransform(activeDesign.elements, ids, { designId: activeDesign.id, selectionKey, mode });
    if (!session) notify("info", "Adjustment layers have no box to transform — select another layer.");
    return session;
  };

  /** Start Free Transform, or switch the running one to another mode. */
  const startTransform = (mode: TransformMode = "free") => {
    if (transform) {
      if (mode === "warp" && !canWarp(transform)) {
        notify("info", "Warp works on one layer at a time.");
        return;
      }
      setTransform(mode === "warp" && !transform.warp ? setWarpStyle({ ...transform, mode }, "custom") : { ...transform, mode });
      return;
    }
    if (crop) commitCrop();
    const session = newSession(mode);
    if (!session) return;
    if (mode === "warp" && session.originals.length > 1) notify("info", "Warp works on one layer at a time.");
    setToolState("move");
    setContextMenu(null);
    setTransform(session.mode === "warp" && !session.warp ? setWarpStyle(session, "custom") : session);
  };

  /**
   * Rotate or flip: inside a transform it joins the session; otherwise it
   * applies straight away, as Edit ▸ Transform ▸ Rotate 90° does.
   */
  const transformNow = (op: (s: TransformSession) => TransformSession) => {
    if (transform) {
      setTransform(op(transform));
      return;
    }
    const session = newSession("free");
    if (session) commitTransform(op(session));
  };

  // Free Transform belongs to one selection in one design: picking other
  // layers applies it (as in Photoshop); switching designs drops it.
  useEffect(() => {
    if (!transform) return;
    if (transform.designId !== activeDesign.id) setTransform(null);
    else if (transform.selectionKey !== selectionKey) commitTransform();
  }, [transform, activeDesign.id, selectionKey, commitTransform]);

  /** The design as the canvas should show it: with the transform, or the Layer Style dialog, previewed. */
  const canvasDesign = useMemo(() => {
    const design = transform ? { ...activeDesign, elements: previewElements(activeDesign.elements, transform) } : activeDesign;
    if (!stylePreview) return design;
    const { id, draft } = stylePreview;
    return {
      ...design,
      globalLight: draft.globalLight,
      elements: design.elements.map((e) =>
        e.id === id ? { ...e, opacity: draft.opacity === 100 ? undefined : draft.opacity, layerStyle: draft.layerStyle } : e
      ),
    };
  }, [activeDesign, transform, stylePreview]);

  /** Open the Layer Style dialog for a layer, on Blending Options or a style's page. */
  const openLayerStyle = (id: string | undefined = selected?.id, page?: LayerStylePage) => {
    if (!id || !activeDesign.elements.some((e) => e.id === id)) return;
    if (transform) commitTransform();
    if (crop) commitCrop();
    setDialog({ kind: "layerStyle", id, page });
  };

  /* ---------------------------------------------------------------------
   * Creating layers
   * ------------------------------------------------------------------ */

  /** A new layer styled from the tool defaults, at `rect` or centred on `at`. */
  /** A fresh layer of `type` and the tool defaults that style it. */
  const styledLayer = (type: CreatableType) => {
    const d = ws.toolDefaults;
    const base = createElement(type, activeDesign);
    let overrides: Partial<LabelElement> = {};
    if (type === "text") {
      overrides = {
        typography: { ...DEFAULT_TYPOGRAPHY, ...d.text, verticalAlign: "middle" },
      } as Partial<LabelElement>;
    } else if (type === "number") {
      const typography = (base as NumberElement).typography;
      overrides = {
        prefix: d.number.prefix,
        padTo: d.number.padTo,
        typography: { ...typography, fontSize: d.number.fontSize, color: d.number.color },
      } as Partial<LabelElement>;
    } else {
      overrides = {
        fill: d.shape.fill,
        border: { ...d.shape.border },
        ...(d.shape.kind !== "rectangle" ? { shape: d.shape.kind, name: shapeLabel(d.shape.kind) } : {}),
        ...(d.shape.kind === "polygon" || d.shape.kind === "star" ? { sides: d.shape.sides } : {}),
        ...(d.shape.kind === "star" || d.shape.kind === "burst" ? { innerRadius: d.shape.innerRadius } : {}),
      } as Partial<LabelElement>;
    }
    return { base, overrides };
  };

  /** What a draw tool is dragging out, for the canvas to show while it is drawn. */
  const makeDraft = (type: CreatableType, rect: Rect): LabelElement => {
    const { base, overrides } = styledLayer(type);
    return { ...base, ...overrides, ...rect, id: "draft" } as LabelElement;
  };

  /** How close, in screen px, a Type tool click must be to a path to set type on it. */
  const TYPE_PATH_HIT_PX = 7;

  /**
   * A new type layer running along `path` (label mm), anchored `offset`
   * percent of the way along it. The layer takes a copy of the path as its
   * own, so the path it came from is left as it was.
   */
  const setTypeOnPath = (path: VectorPath, offset?: number) => {
    const { base, overrides } = styledLayer("text");
    const typography = { ...(overrides as Partial<TextElement>).typography!, verticalAlign: "top" as const };
    // Left-aligned type starts where the path was clicked. Centred or
    // right-aligned type anchored there would run off the path's end, so it
    // keeps to the path's middle or end until Position on path says otherwise.
    const anchored = typography.align === "left" || typography.align === "justify" ? offset : undefined;
    const patch = typeOnPathPatch({ ...(base as TextElement), typography }, path, anchored);
    const id = addElement("text", { typography, ...patch } as Partial<LabelElement>);
    if (!id) {
      notify("error", "This design has reached its layer limit.");
      return;
    }
    // The layer's own path is the one on show from here on: reshape it and the type reflows.
    paths.setActive({ kind: "type", id });
    setCategory(resolveCategory("text"), "text");
    revealPanel("properties");
    setFocusContentNonce((n) => n + 1);
  };

  /**
   * The path under a Type tool click. Only the path on show counts — the
   * active one — so a click never lands on a path that cannot be seen. A
   * type layer's own path is skipped: clicking that layer edits it instead.
   */
  const typePathUnder = (at: { x: number; y: number }) => {
    const active = paths.active;
    if (!active || active.target.kind === "type") return null;
    return typePathAt(active.path, at, TYPE_PATH_HIT_PX / (PX_PER_MM * scale));
  };

  /** A new layer styled from the tool defaults, at `rect` or centred on `at`. */
  const createLayer = (type: CreatableType, rect: Rect | null, at?: { x: number; y: number }) => {
    if (type === "text" && !rect && at) {
      // A click on a path with the Type tool sets type along it, as in Photoshop.
      const hit = typePathUnder(at);
      if (hit) {
        setTypeOnPath(hit.path, hit.offset);
        return;
      }
    }
    const styled = styledLayer(type);
    const { base } = styled;
    let { overrides } = styled;
    let box = rect ?? {
      width: base.width,
      height: base.height,
      x: at ? at.x - base.width / 2 : base.x,
      y: at ? at.y - base.height / 2 : base.y,
    };
    if (type === "text" && !rect && at) {
      // A click with the Text tool starts point text, as in Photoshop: no
      // box to fill, it just runs on from where you clicked.
      const typography = { ...(overrides as Partial<TextElement>).typography!, verticalAlign: "top" as const };
      overrides = { typography, textMode: "point" } as Partial<LabelElement>;
      const size = measurePointText((base as TextElement).text, typography);
      if (size) {
        const x = typography.align === "center" ? at.x - size.width / 2 : typography.align === "right" ? at.x - size.width : at.x;
        box = { x, y: at.y - size.height / 2, ...size };
      }
    }
    const id = addElement(type, { ...overrides, ...box });
    if (!id) {
      notify("error", "This design has reached its layer limit.");
      return;
    }
    const defaultTab = resolveCategory(type);
    setCategory(defaultTab, type);
    revealPanel("properties");
    if (type === "text") setFocusContentNonce((n) => n + 1);
  };

  const setToolDefaults = <K extends keyof ToolDefaults>(key: K, patch: Partial<ToolDefaults[K]>) =>
    updateWs((p) => ({
      toolDefaults: { ...p.toolDefaults, [key]: { ...p.toolDefaults[key], ...patch } },
    }));

  /* ---------------------------------------------------------------------
   * Images: place, drop, paste, replace, import
   * ------------------------------------------------------------------ */

  const placeFiles = async (files: File[], at?: { x: number; y: number }, targetId?: string | null) => {
    let placed = 0;
    let last = "";
    for (const file of files) {
      try {
        if (isJsonFile(file)) {
          const added = importJson(await file.text());
          notify("info", `Imported ${added} design${added === 1 ? "" : "s"}.`);
          continue;
        }
        if (!isImageFile(file)) {
          notify("error", UNSUPPORTED_IMAGE);
          continue;
        }
        const src = await readImageFile(file);
        const name = imageNameOf(file);
        const target = targetId ? activeDesign.elements.find((e) => e.id === targetId) : undefined;
        // Dropping onto an empty image slot fills it rather than stacking.
        if (placed === 0 && target?.type === "image" && !target.src) {
          patchElement(target.id, { src } as Partial<LabelElement>);
          setSelectedId(target.id);
        } else {
          const natural = await measureImage(src);
          const offset = placed * 4;
          const point = at ? { x: at.x + offset, y: at.y + offset } : undefined;
          const box = placementFor(natural, activeDesign, point);
          addElement("image", { name, src, fit: "contain", ...box } as Partial<LabelElement>);
        }
        placed += 1;
        last = name;
      } catch (error) {
        notify("error", error instanceof Error ? error.message : "Could not place that file.");
      }
    }
    if (placed > 0) {
      setToolState("move");
      setCategory("image", "image");
      notify("info", placed === 1 ? `Placed "${last}".` : `Placed ${placed} images.`);
    }
  };

  const replaceImageSource = async (id: string, file: File) => {
    try {
      const src = await readImageFile(file);
      const el = activeDesign.elements.find((e) => e.id === id);
      if (!el || el.type !== "image") return;
      // A different picture has different content, so an old crop is
      // meaningless against it — grow back to the full frame first.
      const reset = el.crop ? clearCrop(el) : {};
      patchElement(id, { ...reset, src } as Partial<LabelElement>);
      notify("info", `Replaced the image in "${el.name}".`);
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Could not read that image.");
    }
  };

  const openPlaceDialog = (replaceId: string | null = null) => {
    replaceTarget.current = replaceId;
    placeRef.current?.click();
  };

  /** File ▸ Save project…: everything open — designs, print run, selections — as one file. */
  const saveProject = () => {
    const doc = { state, selections: designs.selections };
    const name = projectFileName(projectName(state));
    download(serializeProject(doc, { revision: designs.revision }), name);
    notify("info", `Saved the project as ${name}.`);
  };

  /** File ▸ Open project…: a project file in place of what is open (kept as an autosave version, and one Undo away). */
  const openProjectFile = async (file: File) => {
    try {
      const project = parseProject(await file.text());
      const count = state.designs.filter((d) => !d.smartContentOf).length;
      const proceed = window.confirm(
        `Open "${project.meta.name}"? It replaces the ${count} design${count === 1 ? "" : "s"} open now.\n\n` +
          (autosave.protecting
            ? "What is open now is kept as an autosave version first, and Undo brings its designs back."
            : "Undo brings back the designs open now, but not the print run settings. Save the project first to keep everything.")
      );
      if (!proceed) return;
      await autosave.checkpoint(`Before opening ${file.name}`);
      designs.loadProject({ state: project.state, selections: project.selections }, { label: "Open Project", history: "step" });
      notify(
        "info",
        project.intact
          ? `Opened "${project.meta.name}".`
          : `Opened "${project.meta.name}". The file was changed outside the editor or is damaged, so check that everything is there.`
      );
    } catch (error) {
      notify("error", error instanceof ProjectError ? error.message : "That project could not be opened.");
    }
  };

  const handleImport = async (file: File) => {
    try {
      if (isJsonFile(file)) {
        const added = importJson(await file.text());
        notify("info", `Imported ${added} design${added === 1 ? "" : "s"}.`);
        return;
      }
      const src = await readImageFile(file);
      const imageName = imageNameOf(file) || "Imported image";
      addDesign(createImageOverlayPreset(src, `${imageName} + number`, "contain"));
      notify("info", `Imported "${imageName}" as a new design with a serial number.`);
    } catch (error) {
      notify("error", error instanceof Error ? error.message : "Import failed.");
    }
  };

  const download = (json: string, filename: string) => {
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  /* ---------------------------------------------------------------------
   * Print
   * ------------------------------------------------------------------ */

  /**
   * Print only once every font the design uses is loaded. Printing early
   * renders text in a fallback at the wrong advance width, which changes where
   * lines wrap — on paper, at a size that cannot be undone.
   */
  /** A CSV attached to this design drives its run; otherwise it is the plain numbered series. */
  const runData = activeData(state.print, activeDesign);
  const runCount = runLength(state.print, activeDesign);

  const handlePrint = useCallback(async () => {
    if (printing) return;

    // A missing family cannot be fixed by waiting, and the substitution is
    // invisible on screen. Confirm before committing a run to paper.
    if (missingFonts.length > 0) {
      const names = missingFonts.map((w) => w.requested).join(", ");
      const proceed = window.confirm(
        `${names} ${missingFonts.length === 1 ? "is" : "are"} not installed on this machine.\n\n` +
          `These labels will print in a substitute font with different letter widths, ` +
          `so text may wrap differently than it looks here.\n\n` +
          `Print ${runCount} label${runCount === 1 ? "" : "s"} anyway?`
      );
      if (!proceed) return;
    }

    setPrinting(true);
    try {
      const { timedOut } = await waitForDesignFonts(activeDesign);
      if (timedOut) {
        notify("error", "Some fonts did not load in time — printing with fallbacks.");
      }
      // Smart filters render asynchronously: finish them before paper. Labels
      // whose smart objects don't show the serial number share one render.
      const run = Array.from({ length: Math.min(runCount, 60) }, (_, i) => state.print.startNumber + i);
      for (const n of run) await ensureSmartRenders(activeDesign, n);
      await new Promise((resolve) => window.setTimeout(resolve, 50));
      window.print();
    } finally {
      setPrinting(false);
    }
  }, [activeDesign, notify, printing, missingFonts, runCount, state.print.startNumber]);

  /**
   * File ▸ Export image or PDF…: the dialog works on the design as it stands
   * now — the label with the number the canvas shows, the pixel selection,
   * the selected layers (groups as their members) and the print run.
   */
  const openExport = () =>
    setDialog({
      kind: "export",
      job: {
        design: activeDesign,
        number: state.print.startNumber,
        print: state.print,
        selection: sel.hasSelection ? sel.selection : null,
        layerIds: expandSelection(selectedIds, layerState),
      },
    });

  /* ---------------------------------------------------------------------
   * Selection-wide commands
   * ------------------------------------------------------------------ */

  /** Selected items as alignable boxes — a group is one box, moved as a unit. */
  const topItems = topLevelItems(selectedIds, layerState);
  const alignBoxes = topItems
    .map((id) => itemBounds(id, layerState))
    .filter((b): b is NonNullable<typeof b> => !!b);

  /** Move each item (and, for groups, every member) to its new box position. */
  const applyItemMoves = (moves: Record<string, { x: number; y: number }>, key: string) => {
    const patches: Record<string, Partial<LabelElement>> = {};
    for (const box of alignBoxes) {
      const to = moves[box.id];
      if (!to) continue;
      const dx = to.x - box.x;
      const dy = to.y - box.y;
      for (const id of expandSelection([box.id], layerState)) {
        const el = activeDesign.elements.find((e) => e.id === id);
        if (el) patches[id] = { x: Math.round((el.x + dx) * 1000) / 1000, y: Math.round((el.y + dy) * 1000) / 1000 };
      }
    }
    patchElements(patches, key);
  };

  /** An edit that is a recordable command: while recording an action, its step replays as `cmd`. */
  const rec = designs.asCommand;

  const alignSelection = (alignment: Alignment, target = ws.alignTarget) => {
    const ref = alignReference(alignBoxes, target, activeDesign);
    if (!ref) return;
    rec({ type: "align", alignment, target }, () => applyItemMoves(align(alignBoxes, alignment, ref), `align:${Date.now()}`));
  };

  const distributeSelection = (direction: Distribution) => {
    const target = alignBoxes.length < 2 ? "canvas" : ws.alignTarget;
    const ref = alignReference(alignBoxes, target, activeDesign);
    if (!ref) return;
    rec({ type: "distribute", direction }, () => applyItemMoves(distribute(alignBoxes, direction, ref), `distribute:${Date.now()}`));
  };

  /* ---------- layer order and copies, recordable ---------- */

  const duplicateSelected = () => rec({ type: "duplicateLayers" }, () => duplicateElements(selectedIds));
  const arrangeSelected = (to: "front" | "back") => rec({ type: "arrange", to }, () => arrangeElements(selectedIds, to));
  const reorderSelected = (direction: 1 | -1) => {
    const target = selected ?? selectedGroup;
    if (target) rec({ type: "reorder", direction }, () => reorderElement(target.id, direction));
  };

  /* ---------------------------------------------------------------------
   * Effects, groups, pixel layers, brush
   * ------------------------------------------------------------------ */

  const effectTarget = selected && supportsEffects(selected) && selectedCount === 1 ? selected : null;

  const addEffect = (kind: EffectKind, id = effectTarget?.id) => {
    if (!id) return;
    updateEffects(id, (list) => [...list, createEffect(kind)], "Add Effect");
    openProperties("effects", activeDesign.elements.find((e) => e.id === id)?.type);
  };
  const applyEffectPreset = (key: string, id = effectTarget?.id) => {
    if (!id) return;
    updateEffects(id, (list) => [...list, ...presetEffects(key)], "Effect Preset");
  };
  const patchEffect = (id: string, effectId: string, patch: Partial<LayerEffect>) =>
    updateEffects(id, (list) => list.map((e) => (e.id === effectId ? { ...e, ...patch } : e)), "Effect Settings");
  /** Toggle one effect, or (effectId null) the whole stack. */
  const toggleEffect = (id: string, effectId: string | null) =>
    updateEffects(id, (list) => {
      if (effectId) return list.map((e) => (e.id === effectId ? { ...e, enabled: !e.enabled } : e));
      const anyOn = list.some((e) => e.enabled);
      return list.map((e) => ({ ...e, enabled: !anyOn }));
    }, "Show/Hide Effect");
  const removeEffect = (id: string, effectId: string) =>
    updateEffects(id, (list) => list.filter((e) => e.id !== effectId), "Delete Effect");
  const copyEffect = (id: string, effectId: string) => updateEffects(id, (list) => duplicateEffect(list, effectId), "Duplicate Effect");
  const openEffects = (id: string) => {
    setSelectedId(id);
    const el = activeDesign.elements.find((e) => e.id === id);
    if (el) openProperties("effects", el.type);
  };

  const groupSelected = () => {
    if (selectedIds.length === 0) return;
    rec({ type: "groupLayers" }, () => groupSelection(selectedIds));
    openProperties("group", "group");
  };
  const ungroupSelected = () => rec({ type: "ungroupLayers" }, () => ungroupSelection(selectedIds));

  /**
   * The layer a stroke or fill made for itself, and its undo step: the
   * pixels, when they arrive, join that step, so one undo takes both.
   */
  const autoLayer = useRef<{ id: string; entry: number | null } | null>(null);

  /** A new, empty pixel layer. `auto`: made by a stroke or fill to land on (see autoLayer). */
  const newPixelLayer = (auto = false): RasterElement | null => {
    const n = activeDesign.elements.filter((e) => e.type === "raster").length + 1;
    const id = addElement("raster", { name: `Layer ${n}` } as Partial<LabelElement>);
    if (!id) {
      notify("error", "This design has reached its layer limit.");
      return null;
    }
    autoLayer.current = auto ? { id, entry: designs.mark() } : null;
    const base = createElement("raster", activeDesign) as RasterElement;
    return { ...base, id, name: `Layer ${n}` };
  };

  /**
   * The histogram of what an adjustment layer sees: the visible layers
   * beneath it (just the one directly beneath, when clipped), or the whole
   * label for a layer not yet added.
   */
  const sampleBelow = async (id?: string): Promise<Histogram | null> => {
    const design = activeDesign;
    const index = id ? design.elements.findIndex((e) => e.id === id) : design.elements.length;
    if (index < 0) return null;
    const self = design.elements[index];
    const clipped = self?.type === "adjustment" && self.clip;
    const pxPerMm = Math.min(4, 600 / Math.max(design.width, design.height, 1));
    const rgba = await composeRgba(design, {
      pxPerMm,
      number: state.print.startNumber,
      background: !clipped,
      include: (_el, i) => (clipped ? i === index - 1 : i < index),
    });
    return rgba ? computeHistogram(rgba.data) : null;
  };

  /** A fill or adjustment layer above the selection, opened for editing. */
  const newAdjustmentLayer = async (adjustmentKind: AdjustmentKind) => {
    const def = adjustmentDef(adjustmentKind);
    let adjustment = createAdjustment(adjustmentKind);
    if (adjustment.kind === "equalize") {
      // Equalize is computed from what it sits on.
      const h = await sampleBelow();
      if (h && h.total) adjustment = { ...adjustment, lut: equalizeLut(h) };
    }
    const n = activeDesign.elements.filter((e) => e.type === "adjustment" && e.adjustment.kind === adjustmentKind).length + 1;
    const name = n > 1 ? `${def.label} ${n}` : def.label;
    const id = addElement("adjustment", { name, adjustment } as Partial<LabelElement>);
    if (!id) {
      notify("error", "This design has reached its layer limit.");
      return;
    }
    openProperties("adjustment", "adjustment");
  };

  const brush = ws.toolDefaults.brush;
  const setBrush = (patch: Partial<typeof brush>) => setToolDefaults("brush", patch);

  /**
   * What a stroke paints on: the targeted layer mask (in greys — white
   * reveals, black hides, the eraser paints the background colour), the
   * selected pixel layer, or a new one.
   */
  const beginPaint = (erase: boolean, retouch?: RetouchBegin): PaintTarget | null => {
    if (maskLayer?.mask) {
      const frame = maskFrame(maskLayer);
      const grey = toGrey(erase ? brush.secondaryColor : brush.color);
      const settings: BrushSettings = { ...brush, color: grey, secondaryColor: grey, blendMode: "normal", protectTransparency: false, fgBgJitter: 0, hueJitter: 0, saturationJitter: 0, brightnessJitter: 0 };
      // Paint at full mask resolution, even on a small uniform "Reveal all" mask.
      const { pxWidth, pxHeight } = maskPixelSize(frame);
      return { kind: "mask", element: maskLayer, frame, pxWidth, pxHeight, src: maskLayer.mask.src, settings };
    }
    if (selected?.type === "raster" && selectedCount === 1) {
      if (!isLayerShown(selected)) {
        notify("error", `"${selected.name}" is hidden — show it to paint on it.`);
        return null;
      }
      return { kind: "layer", element: selected };
    }
    if (erase) {
      notify("info", "Select a pixel layer to erase from.");
      return null;
    }
    if (retouch) {
      const name = retouch.tool === "clone-stamp" ? "Clone Stamp" : "Spot Healing Brush";
      if (selectedCount === 1 && selected && selected.type !== "raster") {
        notify(
          "info",
          `The ${name} works on pixels: rasterize "${selected.name}" first (Layer ▸ Rasterize), or select an empty pixel layer and sample all layers.`
        );
        return null;
      }
      if (!retouch.sampleAll) {
        notify(
          "info",
          `Select a pixel layer to retouch, or ${retouch.tool === "clone-stamp" ? "set Sample to All layers" : "turn on Sample all layers"} to retouch onto a new layer.`
        );
        return null;
      }
    }
    const created = newPixelLayer(true);
    if (created) notify("info", `Painting on a new pixel layer, "${created.name}".`);
    return created ? { kind: "layer", element: created } : null;
  };

  /** Write a stroke's or fill's pixels, as one undo step called `label`. */
  const commitPaint = (target: PaintTarget, src: string, label = "Brush Tool") => {
    const write = () => {
      if (target.kind === "layer") {
        patchElement(target.element.id, { src } as Partial<LabelElement>);
        return;
      }
      const current = designs.liveElement(target.element.id);
      if (current?.mask) {
        patchElement(current.id, { mask: { ...current.mask, src, pxWidth: target.pxWidth, pxHeight: target.pxHeight } });
      }
    };
    const auto = autoLayer.current;
    autoLayer.current = null;
    // Painting on the layer it just made: the layer and the pixels are one step.
    if (auto && target.kind === "layer" && auto.id === target.element.id) designs.extend(auto.entry, label, write);
    else batch(label, write);
  };

  /* ---------- fills ---------- */

  const fillSettings = ws.toolDefaults.fill;
  const fills = useFill({
    design: activeDesign,
    previewNumber: state.print.startNumber,
    sel,
    settings: fillSettings,
    setSettings: (patch: Partial<FillSettings>) => setToolDefaults("fill", patch),
    colors: { foreground: brush.color, background: brush.secondaryColor },
    beginPaint: () => beginPaint(false),
    commitPaint,
    newPixelLayer: () => newPixelLayer(true),
    notify,
    aiRemove: ai.can("remove") || ai.can("inpaint") ? () => void gen.remove() : null,
    asCommand: designs.asCommand,
  });

  /** What a fill would land on, in words, for the Fill dialog. */
  const fillTargetLabel = (area: "selection" | "path") => {
    const where = area === "path" ? "the path's area on" : sel.hasSelection ? "the selection on" : "all of";
    if (maskLayer) return `${where} the mask of “${maskLayer.name}”`;
    if (selected?.type === "raster" && selectedCount === 1) return `${where} “${selected.name}”`;
    return `${where} a new pixel layer`;
  };

  const openFill = (contents?: FillContents) => setDialog({ kind: "fill", contents });

  /* ---------- layer masks ---------- */

  const maskTargetLayer = () => (selectedCount === 1 ? selected : null);

  const addMask = async (kind: AddMaskKind) => {
    const el = maskTargetLayer();
    if (!el) return notify("info", "Select one layer to mask.");
    const mask = await buildMask(el, kind, sel.hasSelection ? sel.selection : null);
    if (!mask) return notify("info", "Make a selection first.");
    rec({ type: "addMask", mask: kind }, () =>
      batch("Add Layer Mask", () => {
        patchElement(el.id, { mask });
        if (kind === "reveal-selection" || kind === "hide-selection") sel.deselect();
      })
    );
  };

  /** The Layers panel's mask button: from the selection if there is one, else reveal all. */
  const addMaskQuick = () => void addMask(sel.hasSelection ? "reveal-selection" : "reveal-all");

  const toggleMask = (id = maskTargetLayer()?.id) => {
    const el = activeDesign.elements.find((e) => e.id === id);
    if (el?.mask) patchElement(el.id, { mask: { ...el.mask, enabled: !el.mask.enabled } }, el.mask.enabled ? "Disable Layer Mask" : "Enable Layer Mask");
  };

  const invertMask = async () => {
    const el = maskTargetLayer();
    if (!el?.mask) return;
    const mask = await invertMaskOf(el);
    if (mask) rec({ type: "invertMask" }, () => patchElement(el.id, { mask }, "Invert Mask"));
  };

  const applyMask = async () => {
    const el = maskTargetLayer();
    if (el?.type !== "raster" || !el.mask) return;
    const src = await applyMaskToRaster(el);
    if (!src) return notify("error", "Couldn't apply the mask in this browser.");
    rec({ type: "applyMask" }, () => patchElement(el.id, { src, mask: undefined } as Partial<LabelElement>, "Apply Layer Mask"));
    setMaskTarget(null);
  };

  const deleteMask = () => {
    const el = maskTargetLayer();
    if (!el?.mask) return;
    rec({ type: "deleteMask" }, () => patchElement(el.id, { mask: undefined }, "Delete Layer Mask"));
    setMaskTarget(null);
  };

  const editMask = (id = maskTargetLayer()?.id) => {
    const el = activeDesign.elements.find((e) => e.id === id);
    if (!el?.mask) return;
    setSelectedId(el.id);
    setMaskTarget(el.id);
    // The retouching tools work on a mask too; anything else switches to the Brush.
    if (tool !== "brush" && tool !== "eraser" && tool !== "clone-stamp" && tool !== "spot-heal") setTool("brush");
    notify("info", `Painting on the mask of "${el.name}": white reveals, black hides. Click the layer's name to paint pixels again.`);
  };

  /** Delete with a pixel selection: clear pixels on a pixel layer, hide them (via the mask) on anything else. */
  const clearSelectedPixels = async () => {
    const el = maskTargetLayer();
    const s = sel.selection;
    if (!el || !s) return notify("info", "Select one layer to delete pixels from.");
    if (el.type === "raster" && !maskLayer) {
      const src = await clearRasterPixels(el, s);
      if (src) rec({ type: "clearPixels" }, () => patchElement(el.id, { src } as Partial<LabelElement>, "Clear"));
      return;
    }
    const mask = await hideSelectionInMask(el, s);
    rec({ type: "clearPixels" }, () => patchElement(el.id, { mask }, "Clear"));
  };

  const layerViaCopy = async () => {
    if (!sel.selection || !sel.hasSelection) return;
    const overrides = await copySelectedPixels(activeDesign, sel.selection, selectedCount === 1 ? selected : null, state.print.startNumber);
    if (!overrides) return notify("error", "Couldn't copy those pixels in this browser.");
    if (!rec({ type: "layerViaCopy" }, () => batch("Layer via Copy", () => addElement("image", overrides as Partial<LabelElement>)))) notify("error", "This design has reached its layer limit.");
  };

  /* ---------- path commands ---------- */

  const pathOf = (target: PathTarget | null | undefined): VectorPath | null => (target ? readTarget(activeDesign, target) : null);
  const hasSegments = (path: VectorPath | null): path is VectorPath => !!path && path.subpaths.some((sp) => sp.points.length >= 2);

  /** Load a path as a selection: Make Selection, Ctrl+Enter, Ctrl-click in the Paths panel. */
  const loadPathSelection = (target: PathTarget, mode: SelectionMode = "new", feather = 0, antiAlias = true) => {
    const path = pathOf(target);
    if (!hasSegments(path)) return notify("info", "That path has no area to select yet.");
    let shape = pathToSelection(path, sel.size, { antiAlias });
    if (feather > 0) shape = featherSelection(shape, feather * shape.pxPerMm);
    sel.apply(shape, mode, "Make Selection");
  };

  const fillPath = async (target: PathTarget, settings: FillSettings, featherMm: number, antiAlias: boolean) => {
    const path = pathOf(target);
    if (!hasSegments(path)) return notify("info", "That path has no area to fill yet.");
    setToolDefaults("fill", settings);
    await fills.run(settings, { kind: "path", path, featherMm, antiAlias }, "Fill path");
  };

  const strokePath = async (target: PathTarget, o: StrokePathOptions) => {
    const path = pathOf(target);
    if (!hasSegments(path)) return notify("info", "That path has no segments to stroke yet.");
    const paintTarget = beginPaint(o.tool === "eraser");
    if (!paintTarget) return;
    const settings = paintTarget.kind === "mask" ? paintTarget.settings : brush;
    const src = await strokePathPixels(paintTarget, path, settings, { erase: o.tool === "eraser", simulatePressure: o.simulatePressure });
    if (!src) return notify("error", "Couldn't stroke the path in this browser.");
    commitPaint(paintTarget, src, "Stroke Path");
  };

  /** Make Work Path from the pixel selection; the selection gives way to the path, as in Photoshop. */
  const makeWorkPath = (tolerance: number) => {
    if (!sel.selection || !sel.hasSelection) return notify("info", "Make a selection first.");
    const path = selectionToPath(sel.selection, tolerance);
    if (path.subpaths.length === 0) return notify("info", "The selection is too small to trace.");
    batch("Make Work Path", () => {
      paths.create(path, `work-from-selection:${Date.now()}`, "path");
      sel.deselect();
    });
    revealPanel("paths");
  };

  const rasterizeVectorMask = async () => {
    const el = maskTargetLayer();
    if (!el?.vectorMask) return;
    const mask = await rasterizeVectorMaskOf(el);
    if (!mask) return notify("error", "Couldn't rasterize the vector mask in this browser.");
    const { vectorMask: _vm, ...rest } = { ...el, mask };
    void _vm;
    replaceElement(el.id, rest as LabelElement, "rasterize-vector-mask");
    if (paths.active?.target.kind === "vmask" && paths.active.target.id === el.id) paths.setActive(null);
  };

  /** Edit the selected anchors or components of the active path. */
  const editActive = (f: (path: VectorPath, keys: string[]) => VectorPath, key: string, clear = false) => {
    const a = paths.active;
    if (!a) return;
    paths.write(a.target, f(a.path, paths.anchors), key);
    if (clear) paths.setAnchors([]);
  };
  const convertAnchors = (to: "corner" | "smooth") =>
    editActive(
      (path, keys) =>
        keys.map(parseKey).reduce((p, { sub, index }) => updatePoint(p, sub, index, (pt) => (to === "corner" ? toCorner(pt) : toSmooth(p.subpaths[sub], index))), path),
      `convert-anchors:${Date.now()}`
    );
  const setComponentOps = (op: PathOp) => editActive((path, keys) => setOps(path, componentsOf(keys), op), `ops:${Date.now()}`);
  const arrangeSelectedComponents = (to: "front" | "back") => {
    const a = paths.active;
    if (!a || paths.anchors.length === 0) return;
    const { path, moved } = arrangeComponents(a.path, componentsOf(paths.anchors), to);
    paths.write(a.target, path, `arrange:${Date.now()}`);
    paths.setAnchors([...componentKeys(path, moved)]);
  };
  const deleteSelectedPathParts = () =>
    editActive(
      (path, keys) => (tool === "path-select" ? deleteComponents(path, componentsOf(keys)) : deleteAnchors(path, keys)),
      `delete-parts:${Date.now()}`,
      true
    );

  /** The operation all selected components share, or null when they differ. */
  const selectedOp = (() => {
    const a = paths.active;
    if (!a || paths.anchors.length === 0) return null;
    const ops = new Set(componentsOf(paths.anchors).map((i) => a.path.subpaths[i]?.op));
    return ops.size === 1 ? [...ops][0] ?? null : null;
  })();

  /** The label's edges for Magnetic and Content-Aware Tracing, cached per composed picture. */
  const edgeCache = useRef<{ rgba: Rgba; map: EdgeMap } | null>(null);
  const labelEdges = async () => {
    const rgba = await sel.fullRgba();
    if (!rgba) return null;
    if (edgeCache.current?.rgba !== rgba) edgeCache.current = { rgba, map: edgeMap(rgba) };
    return { map: edgeCache.current.map, pxPerMm: sel.size.pxPerMm };
  };

  /** The Paths context menu: on the canvas with a path tool, or on a row of the Paths panel. */
  const pathMenuItems = (target: PathTarget | null = paths.active?.target ?? null): MenuEntry[] => {
    const entry = target ? paths.entries.find((e) => sameTarget(e.target, target)) : undefined;
    const items: MenuEntry[] = [];
    if (entry) {
      const t = entry.target;
      if (entry.kind === "work") {
        items.push({ label: "Save Path…", onSelect: () => setDialog({ kind: "pathName", id: t.id, title: "Save Path", initial: nextPathName(activeDesign) }) });
      }
      if (entry.kind === "saved") {
        items.push({ label: "Rename Path…", onSelect: () => setDialog({ kind: "pathName", id: t.id, title: "Rename Path", initial: entry.name }) });
      }
      items.push({ label: "Duplicate Path", onSelect: () => paths.duplicate(t) });
      if (entry.kind === "type") items.push({ label: "Release Type from Path", onSelect: () => paths.remove(t) });
      else if (entry.kind !== "shape") items.push({ label: "Delete Path", danger: true, onSelect: () => paths.remove(t) });
      if (entry.kind !== "type") {
        // Along the path's first component that has a segment, from its start.
        const start = entry.path.subpaths.find((sp) => sp.points.length > 1)?.points[0];
        const along = start ? typePathAt(entry.path, start, 1e-6) : null;
        items.push({ label: "Set Type on Path", disabled: !along, onSelect: () => along && setTypeOnPath(along.path) });
      }
      items.push(
        { kind: "separator" },
        { label: "Make Selection…", shortcut: "Ctrl+Enter", onSelect: () => setDialog({ kind: "makeSelection", target: t }) },
        { label: "Fill Path…", onSelect: () => setDialog({ kind: "fillPath", target: t }) },
        { label: "Stroke Path…", onSelect: () => setDialog({ kind: "strokePath", target: t }) }
      );
      if (entry.kind !== "vmask") {
        items.push({ label: "Create Vector Mask", disabled: selectedCount !== 1, onSelect: () => paths.addVectorMask("path") });
      }
      if (entry.kind !== "shape") items.push({ label: "Make Shape Layer", onSelect: paths.toShapeLayer });
      items.push({ kind: "separator" });
    }
    items.push(
      { label: "Make Work Path…", disabled: !sel.hasSelection, onSelect: () => setDialog("makeWorkPath") },
      { label: "New Path", onSelect: paths.newPath }
    );
    if (paths.active && paths.anchors.length > 0) {
      items.push(
        { kind: "separator" },
        { kind: "heading", label: `${paths.anchors.length} anchor${paths.anchors.length === 1 ? "" : "s"} selected` },
        { label: "Corner points", onSelect: () => convertAnchors("corner") },
        { label: "Smooth points", onSelect: () => convertAnchors("smooth") },
        {
          kind: "submenu",
          label: "Path operation",
          items: (["combine", "subtract", "intersect", "exclude"] as PathOp[]).map((op) => ({
            label: { combine: "Combine shapes", subtract: "Subtract front shape", intersect: "Intersect shape areas", exclude: "Exclude overlapping" }[op],
            checked: selectedOp === op,
            onSelect: () => setComponentOps(op),
          })),
        },
        { label: "Bring components to front", onSelect: () => arrangeSelectedComponents("front") },
        { label: "Send components to back", onSelect: () => arrangeSelectedComponents("back") },
        { label: tool === "path-select" ? "Delete components" : "Delete anchors", danger: true, onSelect: deleteSelectedPathParts }
      );
    }
    return items;
  };

  /** Path selection tools can pick any visible shape layer's outline or type layer's path, topmost first. */
  const pickablePaths = (): { target: PathTarget; path: VectorPath }[] =>
    [...activeDesign.elements]
      .reverse()
      .filter((e) => (e.type === "shape" || isPathText(e)) && isLayerShown(e))
      .flatMap((e) => {
        const target: PathTarget = { kind: e.type === "shape" ? "shape" : "type", id: e.id };
        const path = readTarget(activeDesign, target);
        return path ? [{ target, path }] : [];
      });

  const canvasPaths: CanvasPaths = {
    active: paths.active,
    anchors: paths.anchors,
    pen: ws.toolDefaults.pen,
    pickable: pickablePaths,
    onAnchors: paths.setAnchors,
    onActivate: paths.setActive,
    onWrite: paths.write,
    onCreate: (path, key) => paths.create(path, key),
    onSelectLayer: (id) => {
      setMaskTarget(null);
      setSelectedId(id);
    },
    edges: labelEdges,
    edgesKey: activeDesign.elements,
    onContextMenu: (event) => openContextMenu(event, pathMenuItems(), "Path actions"),
  };

  /** Select and Mask ▸ OK. */
  const finishRefine = async (output: RefineOutput) => {
    const result = sel.closeRefine(true);
    if (!result) return;
    const el = maskTargetLayer();
    if (output === "selection" || !el) {
      sel.setSelection(result, "Select and Mask");
      return;
    }
    if (output === "mask") {
      const mask = await buildMask(el, "reveal-selection", result);
      batch("Select and Mask", () => {
        if (mask) patchElement(el.id, { mask });
        sel.deselect();
      });
      return;
    }
    const overrides = await copySelectedPixels(activeDesign, result, el, state.print.startNumber);
    batch("Select and Mask", () => {
      if (overrides) addElement("image", overrides as Partial<LabelElement>);
      sel.deselect();
    });
  };

  const selectedPixelLayer = selectedCount === 1 && selected && (selected.type === "image" || selected.type === "raster") ? selected : null;

  const isLayerShown = (el: LabelElement) => {
    if (!el.visible) return false;
    const chain: string[] = [];
    let g = el.groupId;
    while (g && !chain.includes(g)) {
      chain.push(g);
      const grp = (activeDesign.groups ?? []).find((x) => x.id === g);
      if (grp && !grp.visible) return false;
      g = grp?.parentId;
    }
    return true;
  };

  const patchSelectedImage = (fn: (el: ImageElement) => Partial<ImageElement>) => {
    if (selected?.type !== "image") return;
    patchElement(selected.id, fn(selected) as Partial<LabelElement>);
  };

  const deleteSelection = () => {
    if (crop) setCrop(null);
    // Deleting a group takes its contents too; say how much is going.
    const count = expandSelection(selectedIds, layerState).length;
    if (selectedGroup && count > 1 && !window.confirm(`Delete "${selectedGroup.name}" and the ${count} layers in it?`)) {
      return;
    }
    deleteElements(selectedIds);
  };

  const editElement = (id: string) => {
    const el = activeDesign.elements.find((e) => e.id === id);
    if (!el) return;
    setSelectedId(id);
    const tab: CategoryId =
      el.type === "text"
        ? "text"
        : el.type === "number"
          ? "numbering"
          : el.type === "image" || el.type === "raster"
            ? "effects"
            : el.type === "smart"
              ? "smart"
              : "shape";
    openProperties(tab, el.type);
    if (el.type === "text") setFocusContentNonce((n) => n + 1);
  };

  /* ---------------------------------------------------------------------
   * Menus
   * ------------------------------------------------------------------ */

  /* ---------- Home: open, create, leave ---------- */

  const openProject = (id: string) => {
    if (!openIds.includes(id)) updateWs({ openDesignIds: [...openIds, id] });
    selectDesign(id);
    setView("editor");
  };

  /** Go to a layer on any design: open the design if need be, and select the layer. */
  const goToLayer = (designId: string, elementId: string) => {
    if (designId !== activeDesign.id) openProject(designId);
    setSelection([elementId]);
  };

  /** One undo step that swaps in designs worked out beforehand (a replace, a link). */
  const commitDesigns = (next: LabelDesign[], label: string, opts?: { localIds?: ReadonlySet<string>; sync?: boolean }) => {
    const byId = new Map(next.map((d) => [d.id, d]));
    return editDesigns((d) => byId.get(d.id) ?? d, `${label}:${Date.now()}`, label, opts);
  };

  const applyFindReplace = (outcome: ReplaceOutcome, label: string) => commitDesigns(outcome.designs, label, { localIds: outcome.localIds });

  const isLinked = (el: LabelElement | null | undefined) => !!el?.linkId && (linkCounts.get(el.linkId) ?? 0) > 1;

  /** The same layer on the next (or previous) design. */
  const stepLinkedLayer = (direction: 1 | -1, fromId = selected?.id) => {
    const next = fromId ? stepLinked(state.designs, activeDesign.id, fromId, direction) : null;
    if (!next) {
      notify("info", "This layer isn’t linked to a layer on another design. Layer ▸ Linked layers links it.");
      return;
    }
    goToLayer(next.member.designId, next.member.elementId);
    setLinkMark({ designId: next.member.designId, elementId: next.member.elementId });
    window.clearTimeout(linkMarkTimer.current);
    linkMarkTimer.current = window.setTimeout(() => setLinkMark(null), 3000);
    notify("info", `“${next.member.elementName}” on “${next.member.designName}” — ${next.index + 1} of ${next.total} linked layers.`);
  };

  /** Link the selected layers — or every layer — with the same layer on the other designs. */
  const linkLayers = (all: boolean) => {
    if (isContentsDesign(activeDesign)) return notify("info", "Layers inside a smart object can’t be linked across designs.");
    const ids = all ? null : designs.selectedElements.map((e) => e.id);
    if (ids && ids.length === 0) return;
    const out = linkMatching(state.designs, activeDesign.id, ids);
    if (out.searched === 0) return notify("info", "There is no other design to link with yet.");
    const missed = out.unmatched.length
      ? ` No match for ${out.unmatched.slice(0, 3).map((n) => `“${n}”`).join(", ")}${out.unmatched.length > 3 ? ` and ${out.unmatched.length - 3} more` : ""}.`
      : "";
    if (out.linked === 0) {
      return notify(
        "info",
        out.matched > 0
          ? `Already linked.${missed}`
          : `No layer of the same kind and name on the other designs.${all ? "" : missed} Layers are matched by name, so give them the same name first.`
      );
    }
    commitDesigns(out.designs, "Link Layers", { sync: false });
    notify(
      "info",
      `Linked ${out.matched} ${out.matched === 1 ? "layer" : "layers"} with ${out.linked} on other designs.${missed} ` +
        (linkPrefs.sync ? "From now on an edit to one changes the others; what differs today is kept." : "Syncing is off, so edits stay local until it is switched on.")
    );
  };

  const unlinkSelected = () => {
    const ids = designs.selectedElements.filter((e) => e.linkId).map((e) => e.id);
    if (ids.length === 0) return;
    commitDesigns(unlinkLayers(state.designs, activeDesign.id, ids), "Unlink Layers", { sync: false });
    notify("info", ids.length === 1 ? "Unlinked. This layer now changes on its own." : `Unlinked ${ids.length} layers.`);
  };

  const createProject = (design: LabelDesign) => {
    if (state.designs.length >= MAX_DESIGNS) {
      notify("error", `You have ${MAX_DESIGNS} projects, the most this browser keeps. Delete one to make room.`);
      return;
    }
    addDesign(design);
    setNewProject(null);
    setView("editor");
    notify("info", `Created "${design.name}" (${design.width} × ${design.height} mm).`);
  };

  const goHome = () => {
    // Pending crops and transforms are kept, as switching tools keeps them.
    if (transform) commitTransform();
    if (crop) commitCrop();
    setContextMenu(null);
    setSpaceHeld(false);
    setView("home");
  };

  const deleteProject = (id: string) => {
    const d = state.designs.find((x) => x.id === id);
    if (!d || state.designs.length <= 1) return;
    if (window.confirm(`Delete "${d.name}"? This removes the project, not just its preview.`)) deleteDesign(id);
  };

  const openAiPanel = () => {
    revealPanel("ai");
    if (ai.status === "offline") notify("info", "Start the local AI server to use generative tools — see the Generative AI panel.");
  };

  /** Real documents — not smart object contents open in a tab. */
  const documents = state.designs.filter((d) => !isContentsDesign(d));

  const smart = useSmartFilters({
    design: activeDesign,
    selected,
    selectedCount,
    selectedIds,
    number: state.print.startNumber,
    selection: sel.hasSelection ? sel.selection : null,
    loadMaskAsSelection: (el, mode) => void sel.loadLayerMask(el, mode),
    designs: {
      patchElement,
      updateElement,
      convertSelectionToSmartObject,
      smartObjectViaCopy,
      smartObjectToLayers,
      replaceSmartSource,
      replaceElement,
      openSmartContents,
    },
    notify,
    exportDesign: (d) => {
      const safe = d.name.replace(/[^\w\- ]+/g, "").trim() || "smart-object";
      download(exportState([d], state.print), `${safe}.json`);
      notify("info", `Exported the contents of "${d.name}" — import the file to open them as a design.`);
    },
    openMenu: (e, items, label) => openContextMenu(e, items, label),
    cameraRawAi: cameraRawAi(ai),
    detectFaces: liquifyFaceFinder(ai),
    colors: { foreground: brush.color, background: brush.secondaryColor },
    setColorMode: (mode) => setColorMode(mode),
    asCommand: designs.asCommand,
    settle: () => {
      if (transform) commitTransform();
      if (crop) commitCrop();
    },
  });

  /**
   * Image ▸ Mode. Nothing is thrown away: Grayscale shows the design in grey
   * and RGB brings its colour back. A mode the Filter Gallery can't run in
   * switches its smart filters off (they stay in the Layers panel).
   */
  function setColorMode(mode: ColorMode, confirmed = false) {
    const cur = colorModeOf(activeDesign);
    if (cur.model === mode.model && cur.depth === mode.depth) return;
    const off = !galleryAllowed(mode) ? enabledGalleryFilters(activeDesign) : 0;
    if (off && !confirmed && !window.confirm(`${colorModeLabel(mode)} can't run the Filter Gallery. ${off === 1 ? "Its smart filter" : `${off} Filter Gallery smart filters`} will be switched off — switch back to RGB or Grayscale to turn ${off === 1 ? "it" : "them"} on again. Continue?`)) return;
    rec({ type: "colorMode", mode }, () => batch(colorModeLabel(mode), () => patchDesign(convertColorMode(activeDesign, mode))));
    notify("info", `Mode: ${colorModeLabel(mode)}.${mode.model === "grayscale" ? " The design shows and prints in grey; RGB Color brings the colour back." : ""}`);
  }

  /* ---------------------------------------------------------------------
   * Rulers and guides
   * ------------------------------------------------------------------ */

  const designGuides = activeDesign.guides ?? [];
  const setGuidePrefs = (patch: Partial<GuidePrefs>) => updateWs((p) => ({ guides: { ...p.guides, ...patch } }));
  const toggleGuidePref = (key: "showRulers" | "showGuides" | "locked" | "snap", label: string) => {
    const on = !ws.guides[key];
    setGuidePrefs({ [key]: on });
    notify("info", `${label}: ${on ? "on" : "off"}.`);
  };
  /** View ▸ Guides ▸ New Guides from Shape: edges and centres of each selected layer (or group). */
  const guidesFromShape = () => {
    if (selectedIds.length === 0) return notify("info", "Select a layer to make guides from.");
    const made: Guide[] = [];
    for (const id of selectedIds) {
      const ids = expandSelection([id], layerState);
      const pts = activeDesign.elements.filter((e) => ids.includes(e.id)).flatMap((e) => outlineOf(e));
      if (pts.length === 0) continue;
      const xs = pts.map((p) => p.x);
      const ys = pts.map((p) => p.y);
      const x = Math.min(...xs);
      const y = Math.min(...ys);
      made.push(...guidesFromBox({ x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }, id));
    }
    const next = mergeGuides(designGuides, made);
    if (next.length === designGuides.length) return notify("info", "Those guides are already there.");
    setGuides(next, "guide-shape");
    if (!ws.guides.showGuides) setGuidePrefs({ showGuides: true });
  };

  /* ---------------------------------------------------------------------
   * Actions: recording and playing
   * ------------------------------------------------------------------ */

  /** Where the steps being recorded go: a new action, or the end of one already there. */
  const recordTarget = useRef<{ kind: "new"; name: string } | { kind: "append"; id: string; name: string } | null>(null);
  const [playing, setPlaying] = useState<{ name: string; step: number; total: number; label: string } | null>(null);
  const stopRequested = useRef(false);

  // Playing waits for the editor to show each step before the next: the
  // commands read what is selected, and what is selected is the render's.
  const [, setRenderTick] = useState(0);
  const renderWaiters = useRef<(() => void)[]>([]);
  useEffect(() => {
    if (renderWaiters.current.length === 0) return;
    const waiting = renderWaiters.current;
    renderWaiters.current = [];
    waiting.forEach((resolve) => resolve());
  });
  const nextRender = () =>
    new Promise<void>((resolve) => {
      renderWaiters.current.push(resolve);
      setRenderTick((t) => t + 1);
    });

  const startRecording = (target: { kind: "new"; name: string } | { kind: "append"; id: string; name: string }) => {
    if (playing) return;
    recordTarget.current = target;
    designs.startRecording();
    notify("info", `Recording “${target.name}”. Work as usual — each step is listed in the Actions panel. Stop when you’re done.`);
  };

  /** Stop recording; `keep: false` throws the steps away. */
  const stopRecording = (keep = true) => {
    const items = designs.stopRecording();
    const target = recordTarget.current;
    recordTarget.current = null;
    if (!keep || !target) {
      notify("info", "Recording cancelled — nothing was saved.");
      return;
    }
    const steps = toSteps(items);
    if (steps.length === 0) {
      notify("info", `Nothing was recorded, so “${target.name}” wasn’t ${target.kind === "new" ? "saved" : "changed"}.`);
      return;
    }
    const result = target.kind === "new" ? createAction(target.name, steps) : appendSteps(target.id, steps);
    const skipped = steps.filter(isUnsupported).length;
    if (!result.ok) {
      notify("error", result.message);
      return;
    }
    notify(
      skipped ? "error" : "info",
      `Saved “${target.name}”: ${steps.length} ${steps.length === 1 ? "step" : "steps"}.` +
        (skipped ? ` ${skipped} can’t be played back and ${skipped === 1 ? "is" : "are"} marked in the list — delete ${skipped === 1 ? "it" : "them"} or leave ${skipped === 1 ? "it" : "them"} off.` : "")
    );
  };

  /** One command of a step, run through the same code as the menus. The reason it couldn't run, or null. */
  const runCommand = async (c: ActionCommand): Promise<string | null> => {
    const one = selectedCount === 1 ? selected : null;
    const needsLayer = "it needs one selected layer";
    const needsPixels = "it needs a pixel selection, and there is none";
    switch (c.type) {
      case "filter":
        return smart.applyRecorded(one, c.settings);
      case "fill":
        return (await fills.run(c.settings)) ? null : "the fill didn’t apply";
      case "selectAll":
        sel.selectAll();
        return null;
      case "deselect":
        sel.deselect();
        return null;
      case "invertSelection":
        sel.invert();
        return null;
      case "reselect":
        if (!sel.canReselect) return "there is no earlier selection to bring back";
        sel.reselect();
        return null;
      case "modifySelection":
        if (!sel.hasSelection) return needsPixels;
        sel.modify(c.modify, c.amount);
        return null;
      case "selectShape":
        await sel.handleGesture({ kind: c.shape, rect: c.rect, mode: c.mode });
        return null;
      case "selectLasso":
        await sel.handleGesture({ kind: "lasso", points: c.points, mode: c.mode });
        return null;
      case "addMask":
        if (!one) return needsLayer;
        if ((c.mask === "reveal-selection" || c.mask === "hide-selection") && !sel.hasSelection) return needsPixels;
        await addMask(c.mask);
        return null;
      case "invertMask":
      case "applyMask":
      case "deleteMask":
        if (!one) return needsLayer;
        if (!one.mask) return `“${one.name}” has no layer mask`;
        if (c.type === "applyMask" && one.type !== "raster") return `only pixel layers can have their mask applied, and “${one.name}” is a ${layerTypeName(one.type)} layer`;
        if (c.type === "invertMask") await invertMask();
        else if (c.type === "applyMask") await applyMask();
        else deleteMask();
        return null;
      case "clearPixels":
        if (!one) return needsLayer;
        if (!sel.hasSelection) return needsPixels;
        await clearSelectedPixels();
        return null;
      case "layerViaCopy":
        if (!sel.hasSelection) return needsPixels;
        await layerViaCopy();
        return null;
      case "rasterize":
        if (!one) return needsLayer;
        if (one.type === "image" || one.type === "raster") return null;
        return (await smart.rasterize(one)) ? null : `“${one.name}” couldn’t be rasterized`;
      case "convertToSmartObject":
        if (selectedIds.length === 0) return "it needs selected layers";
        smart.commands.convertToSmartObject();
        return null;
      case "duplicateLayers":
        if (selectedIds.length === 0) return "it needs selected layers";
        duplicateSelected();
        return null;
      case "groupLayers":
        if (selectedIds.length === 0) return "it needs selected layers";
        groupSelected();
        return null;
      case "ungroupLayers":
        if (!selectedGroup) return "it needs a selected group";
        ungroupSelected();
        return null;
      case "arrange":
        if (selectedIds.length === 0) return "it needs selected layers";
        arrangeSelected(c.to);
        return null;
      case "reorder":
        if (!selected && !selectedGroup) return "it needs a selected layer";
        reorderSelected(c.direction);
        return null;
      case "align":
        if (selectedIds.length === 0) return "it needs selected layers";
        alignSelection(c.alignment, c.target);
        return null;
      case "distribute":
        if (selectedIds.length < 2) return "it needs at least two selected layers";
        distributeSelection(c.direction);
        return null;
      case "colorMode":
        setColorMode(c.mode, true);
        return null;
    }
  };

  /** One op of a step on the document showing now. The reason it couldn't, or null. */
  const runOp = async (op: StepOp): Promise<string | null> => {
    const design = activeDesign;
    switch (op.op) {
      case "command":
        return runCommand(op.command);
      case "editLayers": {
        const ids = resolveTarget(design, selectedIds, op.target);
        if (!ids.ok) return ids.error;
        const patches = editPatches(design, ids.value, op);
        if (!patches.ok) return patches.error;
        patchElements(patches.value, `action:${Date.now()}`);
        return null;
      }
      case "addLayer":
        return addElement(op.element.type, structuredClone(op.element) as Partial<LabelElement>) ? null : "this design has reached its layer limit";
      case "deleteLayers": {
        const ids = resolveTarget(design, selectedIds, op.target);
        if (!ids.ok) return ids.error;
        deleteElements(ids.value);
        return null;
      }
      case "selectLayers": {
        const ids = selectionFor(design, op);
        if (!ids.ok) return ids.error;
        setSelection(ids.value);
        return null;
      }
      case "setDocument":
        patchDesign(op.patch);
        return null;
      case "addGuides":
        setGuides([...designGuides, ...op.guides.map((g) => ({ ...g, id: newId() }))], `action-guides:${Date.now()}`);
        return null;
      case "clearGuides":
        if (designGuides.length) setGuides([], `action-guides:${Date.now()}`);
        return null;
      case "unsupported":
        return op.reason;
    }
  };
  /** The steps recorded so far, for the Actions panel to show as they come. */
  const liveSteps = useMemo(() => (designs.recording ? toSteps(designs.recorded) : []), [designs.recording, designs.recorded]);

  /** The newest render's runOp: what is selected changes as the steps play. */
  const runOpRef = useRef(runOp);
  runOpRef.current = runOp;

  /**
   * Play an action on the document showing now: every step that is switched
   * on, in order, through the same code as doing it by hand — as one undo
   * step. If a step can't apply, playing stops and what it had done is
   * undone, so a document is never left half done.
   */
  const playAction = async (action: ActionDef) => {
    if (playing || designs.recording) return;
    const steps = action.steps.filter(playable);
    if (steps.length === 0) {
      notify("info", `“${action.name}” has no steps switched on.`);
      return;
    }
    if (transform) commitTransform();
    if (crop) commitCrop();
    const before = designs.mark();
    stopRequested.current = false;
    playbackRef.current = { notes: [] };
    const end = designs.beginGroup(`Action: ${action.name}`);
    let failure: { index: number; label: string; error: string } | null = null;
    let done = 0;
    try {
      for (const [index, step] of steps.entries()) {
        if (stopRequested.current) break;
        setPlaying({ name: action.name, step: index + 1, total: steps.length, label: step.label });
        await nextRender();
        for (const op of step.ops) {
          const notes = playbackRef.current;
          if (notes) notes.notes = [];
          let error: string | null;
          try {
            error = await runOpRef.current(op);
          } catch (e) {
            error = e instanceof Error ? e.message : "something went wrong";
          }
          error ??= playbackRef.current?.notes.find((n) => n.tone === "error")?.message ?? null;
          if (error) {
            failure = { index, label: step.label, error };
            break;
          }
          await nextRender();
        }
        if (failure) break;
        done++;
      }
    } finally {
      end();
      playbackRef.current = null;
      setPlaying(null);
    }
    const changed = designs.mark() !== before;
    if (failure) {
      if (changed) designs.undo();
      notify(
        "error",
        `“${action.name}” stopped at step ${failure.index + 1}, “${failure.label}”: ${failure.error.replace(/\.$/, "")}. ` +
          (changed ? "The steps before it were undone, so the document is as it was." : "Nothing was changed.")
      );
    } else if (done < steps.length) {
      notify("info", `Stopped “${action.name}” after ${done} of ${steps.length} steps. Undo takes back what it did.`);
    } else {
      notify("info", changed ? `Played “${action.name}” (${done} ${done === 1 ? "step" : "steps"}). Undo takes it all back in one step.` : `Played “${action.name}” — it changed nothing here.`);
    }
  };

  const cmd: MenuCommands = {
    ...smart.commands,
    setColorMode,
    home: goHome,
    newProject: () => setNewProject({}),
    newDesign: (preset: Preset) => {
      addDesign(preset.create());
      notify("info", `Added "${preset.label}".`);
    },
    openDesign: (id) => {
      if (!openIds.includes(id)) updateWs({ openDesignIds: [...openIds, id] });
      selectDesign(id);
    },
    closeTab,
    placeEmbedded: () => openPlaceDialog(null),
    importFile: () => importRef.current?.click(),
    exportAll: () => {
      download(exportJson("all"), "label-designs.json");
      notify("info", "Exported all designs.");
    },
    exportActive: () => {
      const safe = activeDesign.name.replace(/[^\w\- ]+/g, "").trim() || "label-design";
      download(exportJson("active"), `${safe}.json`);
      notify("info", `Exported "${activeDesign.name}".`);
    },
    duplicateDesign,
    deleteDesign: () => {
      if (state.designs.length <= 1) return;
      if (window.confirm(`Delete "${activeDesign.name}"? You can undo this with ${"Ctrl+Z"}.`)) {
        deleteDesign(activeDesign.id);
      }
    },
    print: () => void handlePrint(),
    dataMerge: () => setDialog("dataMerge"),
    exportImage: openExport,
    saveProject,
    openProject: () => projectRef.current?.click(),
    autosave: () => setDialog("autosave"),

    // Undo during Free Transform throws the transform away first.
    undo: () => (transform ? cancelTransform() : undo()),
    redo: () => (transform ? cancelTransform() : redo()),
    duplicate: duplicateSelected,
    deleteSelection,
    selectAll,
    deselect: () => setSelection([]),
    appearance: () => setDialog("appearance"),

    crop: () => selected && startCrop(selected.id),
    clearCrop: () => patchSelectedImage((el) => clearCrop(el)),
    effects: () => effectTarget && openEffects(effectTarget.id),
    addEffect: (kind) => addEffect(kind),
    applyEffectPreset: (key) => applyEffectPreset(key),
    clearEffects: () => effectTarget && updateEffects(effectTarget.id, () => [], "Clear Effects"),
    flip: (axis) => patchSelectedImage((el) => (axis === "x" ? { flipX: !el.flipX } : { flipY: !el.flipY })),
    replaceImage: () => selected?.type === "image" && openPlaceDialog(selected.id),
    setFit: (fit) => patchSelectedImage(() => ({ fit })),

    addLayer: (type) => createLayer(type, null),
    newPixelLayer: () => void newPixelLayer(),
    newAdjustmentLayer: (k) => void newAdjustmentLayer(k),
    toggleClip: () => {
      if (selected?.type === "adjustment")
        patchElement(selected.id, { clip: selected.clip ? undefined : true } as Partial<LabelElement>, selected.clip ? "Release Clipping Mask" : "Create Clipping Mask");
    },
    group: groupSelected,
    ungroup: ungroupSelected,
    setShapeKind: (shapeKind) => {
      setToolDefaults("shape", { kind: shapeKind });
      setTool("shape");
    },
    arrange: arrangeSelected,
    reorder: reorderSelected,
    align: (a) => alignSelection(a),
    alignToLabel: (a) => alignSelection(a, "canvas"),
    distribute: distributeSelection,
    toggleVisible: () => (selected || selectedGroup) && toggleVisible((selected ?? selectedGroup)!.id),
    setColorTag: (tag) =>
      updateDesign((d) => {
        const paint = <T extends { id: string; colorTag?: LayerColorTag }>(item: T): T => {
          if (!selectedIds.includes(item.id)) return item;
          const { colorTag: _old, ...rest } = item;
          void _old;
          return (tag ? { ...rest, colorTag: tag } : rest) as T;
        };
        return { ...d, elements: d.elements.map(paint), ...(d.groups ? { groups: d.groups.map(paint) } : {}) };
      }, `color-tag:${Date.now()}`),
    properties: (next) => openProperties(next),
    blendingOptions: () => openLayerStyle(),

    zoomIn: () => stepZoom(1),
    zoomOut: () => stepZoom(-1),
    fit: () => setZoom(0),
    actualSize: () => zoomTo(1),
    zoomTo: (percent) => zoomTo(percent / 100),
    toggleGrid: () => setShowGrid((g) => !g),
    toggleSnap: () => setSnap((s) => !s),
    toggleRulers: () => toggleGuidePref("showRulers", "Rulers"),
    toggleGuides: () => toggleGuidePref("showGuides", "Guides"),
    toggleLockGuides: () => toggleGuidePref("locked", "Guides locked"),
    toggleSnapGuides: () => toggleGuidePref("snap", "Snap to guides"),
    newGuide: () => setDialog({ kind: "newGuide" }),
    newGuideLayout: () => setDialog("guideLayout"),
    guidesFromShape,
    clearGuides: () => {
      if (designGuides.length) setGuides([], "guide-clear");
    },
    clearCanvasGuides: () => setGuides(designGuides.filter((g) => g.layerId), "guide-clear-canvas"),
    clearLayerGuides: () =>
      setGuides(designGuides.filter((g) => !g.layerId || !selectedIds.includes(g.layerId)), "guide-clear-layer"),
    guideOptions: () => setDialog("guideOptions"),
    editGuide: (id) => !ws.guides.locked && setDialog({ kind: "newGuide", editId: id }),
    deleteGuide: (id) => !ws.guides.locked && setGuides(designGuides.filter((g) => g.id !== id), "guide-delete"),
    setRulerUnit: (unit) => activeDesign.unit !== unit && patchDesign({ unit }),
    toggleFocus: () => updateWs((p) => ({ focusMode: !p.focusMode })),
    togglePanel,
    toggleBar: (key) => updateWs((p) => ({ [key]: !p[key] })),
    setToolbarSide: (toolbarSide) => updateWs({ toolbarSide }),
    setOptionsOverflow: (optionsBarOverflow) => updateWs({ optionsBarOverflow }),
    toggleAutoCompact: () => updateWs((p) => ({ autoCompact: !p.autoCompact })),
    resetWorkspace,
    switchWorkspace: workspaces.switchTo,
    resetLayout: workspaces.reset,
    saveWorkspaceChanges: workspaces.saveChanges,
    newWorkspace: () => setDialog("newWorkspace"),
    manageWorkspaces: () => setDialog("manageWorkspaces"),
    shortcuts: () => setDialog("shortcuts"),
    presetLibrary: () => setDialog("presets"),
    findReplace: () => setFindOpen(true),
    linkMatching: linkLayers,
    unlinkLayers: unlinkSelected,
    stepLinked: (direction) => stepLinkedLayer(direction),
    setLinkSync: setLinkPrefs,
    memory: openMemory,
    clearHistory: purgeHistory,
    setTool,

    selectAllPixels: sel.selectAll,
    deselectPixels: sel.deselect,
    reselect: sel.reselect,
    inverse: sel.invert,
    selectSubject: () => sel.selectSubject("new"),
    selectBackground: () => sel.selectSubject("new", true),
    selectSky: () => sel.selectByText(SKY_PROMPT, "new"),
    selectByDescription: () => setDialog("describe"),
    selectAndMask: () => void sel.openRefine(),
    modifySelection: (modify) => sel.hasSelection && setDialog({ kind: "modify", modify }),
    loadLayerPixels: () => selected && void sel.loadLayerPixels(selected),
    loadLayerMask: () => selected && void sel.loadLayerMask(selected),
    layerViaCopy: () => void layerViaCopy(),

    addMask: (kind) => void addMask(kind),
    toggleMask: () => toggleMask(),
    invertMask: () => void invertMask(),
    applyMask: () => void applyMask(),
    deleteMask,
    editMask: () => (maskLayer ? setMaskTarget(null) : editMask()),

    transform: (mode) => startTransform(mode),
    transformRotate: (deg) => transformNow((s) => rotateSession(s, deg)),
    transformFlip: (axis) => transformNow((s) => flipSession(s, axis)),
    applyTransform: () => commitTransform(),
    cancelTransform,
    resetTransform: () => transform && setTransform(resetSession(transform)),
    warpStyle: (style) => transform && setTransform(setWarpStyle({ ...transform, mode: "warp" }, style)),

    fill: (contents) => openFill(contents),
    quickFill: (contents) => void fills.quickFill(contents, false),
    definePattern: () => setDialog("definePattern"),
    generativeFill: () => openAiPanel(),
    generativeRemove: () => void gen.remove(),
    generativeExpand: () => selected?.type === "image" && setDialog({ kind: "expand", id: selected.id }),
    removeBackground: () => selectedPixelLayer && void gen.removeBackground(selectedPixelLayer),
    generateSimilar: () => selectedPixelLayer && void gen.similar(selectedPixelLayer),
    generateImage: () => openAiPanel(),
    aiModels: () => setModelsOpen(true),

    pathMakeSelection: () => paths.active && setDialog({ kind: "makeSelection", target: paths.active.target }),
    pathFill: () => paths.active && setDialog({ kind: "fillPath", target: paths.active.target }),
    pathStroke: () => paths.active && setDialog({ kind: "strokePath", target: paths.active.target }),
    makeWorkPath: () => (sel.hasSelection ? setDialog("makeWorkPath") : notify("info", "Make a selection first.")),
    newPath: paths.newPath,
    vectorMask: (kind) => paths.addVectorMask(kind),
    toggleVectorMask: () => paths.toggleVectorMask(),
    deleteVectorMask: () => selected?.vectorMask && paths.remove({ kind: "vmask", id: selected.id }),
    rasterizeVectorMask: () => void rasterizeVectorMask(),
  };

  const menuCtx: MenuContext = {
    selectedIds,
    groupSelected: !!selectedGroup,
    designs: documents,
    smartSource: smart.smartSource,
    lastFilter: smart.lastFilter,
    activeDesign,
    openIds,
    presets: PRESETS,
    selected,
    selectedCount,
    canUndo,
    canRedo,
    undoLabel,
    redoLabel,
    showGrid,
    zoomPercent: Math.round(scale * 100),
    zoomIsFit: zoom === 0,
    snap,
    workspace: ws,
    tool,
    cmd,
    hasPixelSelection: sel.hasSelection,
    canReselect: sel.canReselect,
    aiCan: ai.can,
    maskTarget: maskLayer?.id ?? null,
    hasActivePath: !!paths.active,
    link: {
      sync: linkPrefs.sync,
      geometry: linkPrefs.geometry,
      selectedLinked: designs.selectedElements.some(isLinked),
      otherDesigns: documents.length > 1 && !isContentsDesign(activeDesign),
    },
    transform: transform
      ? { mode: transform.mode, canWarp: canWarp(transform), warpStyle: transform.warp?.style ?? null }
      : null,
  };

  const openContextMenu = (event: React.MouseEvent, items: ContextMenuState["items"], label: string) => {
    if (items.length === 0) return;
    setContextMenu({ x: event.clientX, y: event.clientY, items, label });
  };

  // The context menu reads the selection after onSelect has run, so build it
  // on the next render rather than from this render's (stale) closure.
  const [pendingMenu, setPendingMenu] = useState<{
    x: number;
    y: number;
    target: "layer" | "canvas" | "mask" | "transform";
    /** Move tool: the layers under the pointer, offered as a picker. */
    hits?: string[];
  } | null>(null);
  useEffect(() => {
    if (!pendingMenu) return;
    const actions =
      pendingMenu.target === "transform"
        ? buildTransformMenu(menuCtx)
        : pendingMenu.target === "layer"
          ? buildLayerMenu(menuCtx)
          : pendingMenu.target === "mask"
            ? buildMaskMenu(menuCtx)
            : buildCanvasMenu(menuCtx);
    const picker = layerPickerItems(
      (pendingMenu.hits ?? [])
        .map((id) => activeDesign.elements.find((e) => e.id === id))
        .filter((e): e is LabelElement => !!e),
      selectedIds,
      (id) => {
        setMaskTarget(null);
        setSelection([id]);
      }
    );
    const items = picker.length && actions.length ? [...picker, { kind: "separator" as const }, ...actions] : [...picker, ...actions];
    setPendingMenu(null);
    if (items.length) {
      setContextMenu({
        x: pendingMenu.x,
        y: pendingMenu.y,
        items,
        label:
          pendingMenu.target === "transform"
            ? "Transform options"
            : pendingMenu.target === "layer"
              ? "Layer actions"
              : pendingMenu.target === "mask"
                ? "Mask actions"
                : "Canvas actions",
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingMenu]);

  /* ---------------------------------------------------------------------
   * Keyboard
   * ------------------------------------------------------------------ */

  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (event: KeyboardEvent) => {
    if (dialog || newProject || homeSettings || smart.dialogOpen || playing) return; // the dialog (or a playing action) owns the keyboard
    const binding = eventToBinding(event);
    // On Home, only the actions marked for Home (opening a file) mean anything;
    // editor shortcuts would act on a hidden design.
    if (viewRef.current === "home") {
      if (!binding || isTypingTarget(event.target)) return;
      for (const action of actionsFor(getKeymap(), binding, { selectionTool: false, home: true })) {
        if (runShortcut(action.id)) {
          event.preventDefault();
          return;
        }
      }
      return;
    }
    if (isTypingTarget(event.target)) {
      // Esc leaves a field, so tool shortcuts work again straight away.
      if (event.key === "Escape") (event.target as HTMLElement).blur();
      return;
    }
    if ((event.target as HTMLElement | null)?.closest?.('[role="menu"]')) return;
    const mod = event.ctrlKey || event.metaKey;
    const key = event.key;

    // Free Transform owns Enter (apply), Esc (cancel) and Delete while it runs.
    if (transform && !mod) {
      if (key === "Enter") {
        event.preventDefault();
        commitTransform();
        return;
      }
      if (key === "Escape") {
        if (contextMenu) setContextMenu(null);
        else cancelTransform();
        return;
      }
      if (key === "Delete" || key === "Backspace") return;
    }
    // Esc and Enter are fixed keys (see FIXED_SHORTCUTS): they can't be rebound.
    if (key === "Escape" && !mod) {
      if (contextMenu) setContextMenu(null);
      else if (sel.refine) sel.closeRefine(false);
      else if (ai.job) ai.cancel();
      else if (crop) setCrop(null);
      else if (sel.hasSelection) sel.deselect();
      else setSelection([]);
      return;
    }
    if (key === "Enter" && !mod && crop) {
      event.preventDefault();
      commitCrop();
      return;
    }

    if (!binding) return;
    // Everything else goes through the keymap, which the user can change in
    // Keyboard shortcuts. Several actions may share keys in different
    // contexts (Ctrl+A with or without a selection tool); the first that
    // applies takes the key.
    for (const action of actionsFor(getKeymap(), binding, { selectionTool: isSelectionTool(tool) })) {
      if (event.repeat && !action.repeat) {
        event.preventDefault();
        return;
      }
      if (runShortcut(action.id)) {
        event.preventDefault();
        return;
      }
    }
  };

  /** Run a keyboard action. False when it doesn't apply right now, so the next action on the same keys can. */
  const runShortcut = (id: string): boolean => {
    const bracket = (dir: 1 | -1, hardness: boolean): boolean => {
      if (tool === "quick-select" || tool === "remove") {
        if (hardness) return false;
        const field = tool === "remove" ? "removeSize" : "size";
        const current = ws.toolDefaults.select[field];
        const next = Math.min(100, Math.max(0.2, Math.round(current * (dir > 0 ? 1.25 : 0.8) * 10) / 10));
        setToolDefaults("select", { [field]: next });
        return true;
      }
      if (tool === "brush" || tool === "eraser" || tool === "clone-stamp" || tool === "spot-heal") {
        if (hardness) setBrush({ hardness: Math.min(Math.max(brush.hardness + dir * 25, 0), 100) });
        else setBrush({ size: stepBrushSize(brush.size, dir) });
        return true;
      }
      return false;
    };
    const reorder = (dir: 1 | -1) => {
      if (selectedCount === 0) return false;
      if (selected) reorderSelected(dir);
      return true;
    };
    const arrange = (to: "front" | "back") => {
      if (selectedCount === 0) return false;
      arrangeSelected(to);
      return true;
    };
    const pathSelection = (mode: "new" | "add" | "subtract") => {
      if (!paths.active) return false;
      loadPathSelection(paths.active.target, mode);
      return true;
    };
    const run = (fn: () => unknown) => (fn(), true);

    if (id.startsWith("toolCycle.") || id.startsWith("tool.")) {
      const cycle = id.startsWith("toolCycle.");
      const name = id.slice(id.indexOf(".") + 1);
      const family = TOOL_FAMILIES.find((f) => f.id === name);
      if (family) {
        const current = familyOf(tool)?.id === family.id ? tool : familyTools[family.id] ?? family.tools[0];
        setTool(cycle ? nextInFamily(current) : current);
        return true;
      }
      if (name === "nextShape") {
        const next = nextShape(ws.toolDefaults.shape.kind);
        setToolDefaults("shape", { kind: next });
        setTool("shape");
        notify("info", `Shape tool: ${shapeLabel(next)}`);
        return true;
      }
      const def = TOOLS.find((t) => t.id === name);
      if (!def) return false;
      setTool(def.id);
      return true;
    }

    switch (id) {
      case "file.import":
        return run(() => importRef.current?.click());
      case "file.save":
        return run(saveProject);
      case "file.export":
        return run(openExport);
      case "file.print":
        return run(() => void handlePrint());
      // While transforming, undo and redo leave the transform instead.
      case "edit.undo":
        return run(transform ? cancelTransform : undo);
      case "edit.redo":
        return run(transform ? cancelTransform : redo);
      case "edit.duplicate":
        return run(() => selectedCount > 0 && duplicateSelected());
      case "edit.selectAllLayers":
        return run(selectAll);
      case "edit.delete":
        // With pixels selected, Delete works on pixels, never on whole layers.
        if (sel.hasSelection) return run(() => void clearSelectedPixels());
        if (selectedCount > 0) return run(deleteSelection);
        return false;
      case "edit.transform":
        return run(() => startTransform("free"));
      case "edit.fill":
        return run(() => openFill());
      case "edit.fillForeground":
        return run(() => void fills.quickFill("foreground", false));
      case "edit.fillForegroundPreserve":
        return run(() => void fills.quickFill("foreground", true));
      case "edit.fillBackground":
        return run(() => void fills.quickFill("background", false));
      case "edit.fillBackgroundPreserve":
        return run(() => void fills.quickFill("background", true));
      case "edit.findReplace":
        return run(() => setFindOpen(true));
      case "layer.nextLinked":
        return selected && isLinked(selected) ? run(() => stepLinkedLayer(1)) : false;
      case "layer.prevLinked":
        return selected && isLinked(selected) ? run(() => stepLinkedLayer(-1)) : false;
      case "edit.swapColors":
        return run(() => setBrush({ color: brush.secondaryColor, secondaryColor: brush.color }));
      case "edit.defaultColors":
        return run(() => setBrush({ color: "#000000", secondaryColor: "#ffffff" }));
      case "select.all":
        return run(sel.selectAll);
      case "select.deselect":
        return run(sel.deselect);
      case "select.reselect":
        return run(sel.reselect);
      case "select.inverse":
        return run(sel.invert);
      case "select.refine":
        return run(() => void sel.openRefine());
      case "select.feather":
        return run(() => sel.hasSelection && setDialog({ kind: "modify", modify: "feather" }));
      case "select.fromPath":
        return pathSelection("new");
      case "select.addPath":
        return pathSelection("add");
      case "select.subtractPath":
        return pathSelection("subtract");
      case "layer.viaCopy":
        return run(() => void layerViaCopy());
      case "layer.group":
        return run(groupSelected);
      case "layer.ungroup":
        return run(ungroupSelected);
      case "layer.forward":
        return reorder(1);
      case "layer.backward":
        return reorder(-1);
      case "layer.front":
        return arrange("front");
      case "layer.back":
        return arrange("back");
      case "filter.last":
        return run(cmd.lastFilter);
      case "filter.cameraRaw":
        return run(() => cmd.filter("cameraRaw"));
      case "filter.liquify":
        return run(() => cmd.filter("liquify"));
      case "filter.vanishingPoint":
        return run(() => cmd.filter("vanishingPoint"));
      case "view.zoomIn":
        return run(() => stepZoom(1));
      case "view.zoomOut":
        return run(() => stepZoom(-1));
      case "view.fit":
        return run(() => setZoom(0));
      case "view.actualSize":
        return run(() => zoomTo(1));
      case "view.grid":
        return run(() => setShowGrid((g) => !g));
      case "view.rulers":
        return run(cmd.toggleRulers);
      case "view.guides":
        return run(cmd.toggleGuides);
      case "view.lockGuides":
        return run(cmd.toggleLockGuides);
      case "view.snapGuides":
        return run(cmd.toggleSnapGuides);
      case "view.focus":
        return run(() => updateWs((p) => ({ focusMode: !p.focusMode })));
      case "brush.smaller":
        return bracket(-1, false);
      case "brush.larger":
        return bracket(1, false);
      case "brush.softer":
        return bracket(-1, true);
      case "brush.harder":
        return bracket(1, true);
      case "help.shortcuts":
        return run(() => setDialog("shortcuts"));
      default:
        return false;
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Hold Space for a temporary Hand tool, as in most design apps.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== "Space" || isTypingTarget(e.target) || viewRef.current === "home") return;
      const t = e.target as HTMLElement | null;
      if (t && t !== document.body && !viewportRef.current?.contains(t)) return;
      e.preventDefault();
      if (!e.repeat) setSpaceHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    const blur = () => setSpaceHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  // Paste an image straight onto the label.
  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => {});
  pasteRef.current = (event: ClipboardEvent) => {
    if (isTypingTarget(event.target) || view === "home") return;
    const files = Array.from(event.clipboardData?.files ?? []).filter(isImageFile);
    if (files.length === 0) return;
    event.preventDefault();
    void placeFiles(files);
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => pasteRef.current(e);
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  // Embedded pictures and AI results can outgrow the browser's storage. Say
  // so at once: otherwise the work is silently gone after a reload.
  // With autosave working the project is safe anyway: that copy has no such limit.
  const unsaved = saveFailed && !autosave.protecting;
  useEffect(() => {
    if (unsaved) {
      notify(
        "error",
        "This browser's storage is full, so recent changes are not saved. Save the project to a file (File ▸ Save project…), turn autosave on, or delete unused image layers."
      );
    }
  }, [unsaved, notify]);
  // Nothing holds the latest changes: closing or reloading now would lose them, so the browser asks first.
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  // Missing fonts are easy to overlook, so surface the Fonts panel when one
  // appears. It stays collapsible afterwards.
  const hasMissingFonts = missingFonts.length > 0;
  useEffect(() => {
    if (hasMissingFonts) patchPanel("fonts", { collapsed: false });
  }, [hasMissingFonts, patchPanel]);

  /* ---------------------------------------------------------------------
   * Panels
   * ------------------------------------------------------------------ */

  /** The selected text and serial-number layers: what the Character panel edits. */
  const typeLayers = expandSelection(selectedIds, layerState)
    .map((eid) => activeDesign.elements.find((e) => e.id === eid))
    .filter((e): e is TextElement | NumberElement => e?.type === "text" || e?.type === "number");

  /** Character panel: restyle every selected type layer in one undo step, or the Type tool's defaults. */
  const changeType = (patch: Partial<Typography>) => {
    if (typeLayers.length === 0) {
      const { verticalAlign: _v, ...defaults } = patch;
      void _v;
      setToolDefaults("text", defaults);
      return;
    }
    patchElements(
      Object.fromEntries(typeLayers.map((el) => [el.id, { typography: patchTypography(el.typography, patch) } as Partial<LabelElement>])),
      `type:${Object.keys(patch).sort().join()}`,
      "Type settings"
    );
  };

  /** Take a type layer off its path: it becomes point text where the path began. */
  const releaseTextPath = (eid: string) =>
    updateDesign(
      (d) => ({ ...d, elements: d.elements.map((e) => (e.id === eid ? releaseFromPath(e) : e)) }),
      `path:type-release:${eid}`
    );

  const fontOptions = useMemo(
    () => [
      ...(activeDesign.fonts ?? []).map((font) => ({
        label: `${font.family} (uploaded)`,
        value: `"${font.family}", sans-serif`,
      })),
      ...FONT_OPTIONS,
    ],
    [activeDesign.fonts]
  );

  const alignProps = {
    target: ws.alignTarget,
    onTargetChange: (alignTarget: "selection" | "canvas") => updateWs({ alignTarget }),
    onAlign: (a: Alignment) => alignSelection(a),
    onDistribute: distributeSelection,
  };

  const runEnd = lastNumber({ ...state.print, count: runCount });
  /** Layers the run's columns point at that are no longer in the design. */
  const lostDataLayers = runData
    ? Object.keys(runData.mapping).filter((id) => !activeDesign.elements.some((e) => e.id === id && (e.type === "text" || e.type === "number"))).length
    : 0;
  const dataElsewhere = state.print.data && !runData ? state.designs.find((d) => d.id === state.print.data?.designId) : undefined;

  const panelBody = (id: PanelId): PanelChrome => {
    const p = ws.panels[id];
    switch (id) {
      case "actions":
        return {
          id,
          collapsed: p.collapsed,
          subtitle: designs.recording ? "recording" : playing ? "playing" : undefined,
          content: (
            <ActionsPanel
              recording={
                designs.recording && recordTarget.current
                  ? { name: recordTarget.current.name, appendTo: recordTarget.current.kind === "append" ? recordTarget.current.id : null, steps: liveSteps }
                  : null
              }
              playing={!!playing}
              onRecordNew={(name) => startRecording({ kind: "new", name })}
              onRecordMore={(aid, name) => startRecording({ kind: "append", id: aid, name })}
              onStopRecording={stopRecording}
              onPlay={(action) => void playAction(action)}
              onSaveFile={download}
            />
          ),
        };
      case "layers":
        return {
          id,
          collapsed: p.collapsed,
          content: (
            <LayerList
              elements={activeDesign.elements}
              groups={activeDesign.groups ?? []}
              design={activeDesign}
              previewNumber={state.print.startNumber}
              linkSizes={linkCounts}
              onStepLinked={(eid) => stepLinkedLayer(1, eid)}
              options={ws.layersPanel}
              onOptions={(patch) => updateWs((w) => ({ layersPanel: { ...w.layersPanel, ...patch } }))}
              onOpacity={(eid, opacity) => patchElement(eid, { opacity: opacity === 100 ? undefined : opacity })}
              onBlendMode={(eid, blendMode) => {
                const el = activeDesign.elements.find((x) => x.id === eid);
                if (el) patchElement(eid, { layerStyle: tidyStyle({ ...el.layerStyle, blendMode }) }, "Blending Change");
              }}
              selectedIds={selectedIds}
              onSelectIds={(ids) => {
                setMaskTarget(null);
                setSelection(ids);
              }}
              onToggleVisible={toggleVisible}
              onSetVisible={setVisibility}
              onSoloVisible={soloVisible}
              onToggleCollapse={(gid) => {
                const g = (activeDesign.groups ?? []).find((x) => x.id === gid);
                if (g) patchGroup(gid, { collapsed: !g.collapsed });
              }}
              onRename={(eid, name) =>
                (activeDesign.groups ?? []).some((g) => g.id === eid)
                  ? patchGroup(eid, { name })
                  : patchElement(eid, { name })
              }
              onMove={moveLayers}
              onContextMenu={(e, eid) => {
                e.preventDefault();
                if (!selectedIds.includes(eid)) setSelection([eid]);
                setPendingMenu({ x: e.clientX, y: e.clientY, target: "layer" });
              }}
              onGroup={groupSelected}
              onNewPixelLayer={() => void newPixelLayer()}
              onNewAdjustment={(e) => openContextMenu(e, fillOrAdjustmentItems(cmd), "New fill or adjustment layer")}
              onDelete={deleteSelection}
              onEffectToggle={toggleEffect}
              onEffectDuplicate={copyEffect}
              onEffectDelete={removeEffect}
              onEffectOpen={openEffects}
              maskTarget={maskLayer?.id ?? null}
              onMaskClick={(eid, e) => {
                const el = activeDesign.elements.find((x) => x.id === eid);
                if (!el?.mask) return;
                if (e.shiftKey) return toggleMask(eid);
                if (e.ctrlKey || e.metaKey) return void sel.loadLayerMask(el, e.altKey ? "subtract" : "new");
                editMask(eid);
              }}
              onMaskContextMenu={(e, eid) => {
                if (!selectedIds.includes(eid) || selectedIds.length !== 1) setSelection([eid]);
                setPendingMenu({ x: e.clientX, y: e.clientY, target: "mask" });
              }}
              onAddMask={addMaskQuick}
              onBlendingOptions={() => openLayerStyle()}
              {...smart.layerListProps}
              onEffectContextMenu={(e, eid, fxId) => {
                const el = activeDesign.elements.find((x) => x.id === eid);
                const fx = el && supportsEffects(el) ? el.effects?.find((f) => f.id === fxId) : undefined;
                openContextMenu(
                  e,
                  buildEffectMenu(
                    {
                      toggle: () => toggleEffect(eid, fxId),
                      duplicate: () => copyEffect(eid, fxId),
                      remove: () => removeEffect(eid, fxId),
                      open: () => openEffects(eid),
                    },
                    fx?.enabled ?? true
                  ),
                  "Effect actions"
                );
              }}
            />
          ),
        };
      case "properties":
        return {
          id,
          collapsed: p.collapsed,
          subtitle:
            selectedCount > 1 ? `${selectedCount} items` : selectedGroup ? "Group" : selected ? undefined : "Label",
          content: (
            <Properties
              smart={smart.smartPanel}
              onSampleBelow={sampleBelow}
              onBlendingOptions={openLayerStyle}
              design={activeDesign}
              selected={selected}
              selectedCount={selectedCount}
              category={category}
              onCategoryChange={(c) => setCategory(c)}
              onDesignChange={patchDesign}
              onElementChange={patchElement}
              onDeleteElement={deleteElement}
              onDuplicateElement={duplicateElement}
              onReorderElement={reorderElement}
              onArrange={arrangeSelected}
              align={alignProps}
              onReplaceImage={(eid) => openPlaceDialog(eid)}
              onStartCrop={startCrop}
              onClearCrop={(eid) => {
                const el = activeDesign.elements.find((e) => e.id === eid);
                if (el?.type === "image") patchElement(eid, clearCrop(el) as Partial<LabelElement>);
              }}
              focusContentNonce={focusContentNonce}
              onReleaseTextPath={releaseTextPath}
              selectedGroup={selectedGroup}
              groupMemberCount={selectedGroup ? membersOf(selectedGroup.id, layerState).length : 0}
              onGroupChange={patchGroup}
              onUngroup={(gid) => ungroupSelection([gid])}
              onDeleteGroup={() => deleteSelection()}
              onDuplicateGroup={(gid) => duplicateElements([gid])}
              effects={{
                onAdd: (k) => selected && addEffect(k, selected.id),
                onPreset: (key) => selected && applyEffectPreset(key, selected.id),
                onPatch: (fxId, patch) => selected && patchEffect(selected.id, fxId, patch),
                onToggle: (fxId) => selected && toggleEffect(selected.id, fxId),
                onDuplicate: (fxId) => selected && copyEffect(selected.id, fxId),
                onRemove: (fxId) => selected && removeEffect(selected.id, fxId),
                onClear: () => selected && updateEffects(selected.id, () => []),
              }}
            />
          ),
        };
      case "brush":
        return {
          id,
          collapsed: p.collapsed,
          content: <BrushPanel brush={brush} onChange={setBrush} onManagePresets={() => setDialog("presets")} />,
        };
      case "paths":
        return {
          id,
          collapsed: p.collapsed,
          content: (
            <PathsPanel
              entries={paths.entries}
              active={paths.active?.target ?? null}
              labelSize={{ width: activeDesign.width, height: activeDesign.height }}
              hasPixelSelection={sel.hasSelection}
              canMask={selectedCount === 1}
              onActivate={paths.setActive}
              onRename={paths.rename}
              onFill={(target) => setDialog({ kind: "fillPath", target })}
              onStroke={(target) => setDialog({ kind: "strokePath", target })}
              onLoadSelection={(target, mode) => loadPathSelection(target, mode)}
              onMakeWorkPath={() => setDialog("makeWorkPath")}
              onAddMask={() => paths.addVectorMask("path")}
              onNew={paths.newPath}
              onDelete={paths.remove}
              onContextMenu={(event, target) => openContextMenu(event, pathMenuItems(target), "Path actions")}
            />
          ),
        };
      case "character":
        return {
          id,
          collapsed: p.collapsed,
          subtitle: typeLayers.length > 1 ? `${typeLayers.length} layers` : typeLayers[0]?.name,
          content: (
            <CharacterPanel
              typography={typeLayers[0]?.typography ?? { ...DEFAULT_TYPOGRAPHY, ...ws.toolDefaults.text }}
              target={
                typeLayers.length
                  ? { kind: "layers", count: typeLayers.length, name: typeLayers[0].name }
                  : { kind: "defaults" }
              }
              mode={!typeLayers[0] ? "paragraph" : isPathText(typeLayers[0]) ? "path" : isPointText(typeLayers[0]) ? "point" : "paragraph"}
              fontOptions={fontOptions}
              onChange={changeType}
              textPath={typeLayers.length === 1 && isPathText(typeLayers[0]) ? typeLayers[0].textPath : undefined}
              onPathChange={(patch) => {
                const el = typeLayers[0];
                if (el && isPathText(el)) patchElement(el.id, { textPath: { ...el.textPath, ...patch } } as Partial<LabelElement>);
              }}
              onReleasePath={() => typeLayers[0] && releaseTextPath(typeLayers[0].id)}
            />
          ),
        };
      case "navigator":
        return {
          id,
          collapsed: p.collapsed,
          subtitle: `${Math.round(scale * 100)}%`,
          content: (
            <Navigator
              design={canvasDesign}
              number={state.print.startNumber}
              scale={scale}
              isFit={zoom === 0}
              viewportRef={viewportRef}
              onZoom={(z) => zoomTo(z)}
              onStep={(d) => stepZoom(d)}
              onFit={() => setZoom(0)}
            />
          ),
        };
      case "history":
        return {
          id,
          collapsed: p.collapsed,
          content: (
            <HistoryPanel
              items={designs.history.items}
              cursor={designs.history.cursor}
              activeId={activeDesign.id}
              designNames={designNames}
              canUndo={canUndo}
              canRedo={canRedo}
              onJump={jumpToStep}
              onUndo={cmd.undo}
              onRedo={cmd.redo}
              onClear={() => {
                if (window.confirm("Clear the undo history? Every step is forgotten and can't be undone.")) purgeHistory();
              }}
            />
          ),
        };
      case "ai":
        return {
          id,
          collapsed: p.collapsed,
          subtitle: ai.job ? ai.job.label : ai.status === "online" ? undefined : ai.status === "checking" ? "connecting" : "offline",
          content: (
            <AiPanel
              ai={ai}
              gen={gen}
              prefs={ws.ai}
              onPrefs={setAiPrefs}
              hasSelection={sel.hasSelection}
              selected={selectedCount === 1 ? selected : null}
              labelAspect={activeDesign.width / activeDesign.height}
              onExpand={(eid) => setDialog({ kind: "expand", id: eid })}
              onSelectSubject={() => sel.selectSubject("new")}
              manager={aiModels}
              onManageModels={() => setModelsOpen(true)}
            />
          ),
        };
      case "fonts":
        return {
          id,
          collapsed: p.collapsed,
          subtitle: hasMissingFonts ? `${missingFonts.length} missing` : undefined,
          content: (
            <div className="flex flex-col gap-3 p-3.5">
              <FontWarnings warnings={missingFonts} />
              <FontManager
                fonts={activeDesign.fonts ?? []}
                onAdd={addFont}
                onRemove={removeFont}
                onError={(message) => notify("error", message)}
              />
            </div>
          ),
        };
      case "print":
        return {
          id,
          collapsed: p.collapsed,
          content: (
            <div className="flex flex-col gap-3 p-3.5">
              <div className="grid grid-cols-2 gap-2">
                <NumberInput
                  label="Start at"
                  value={state.print.startNumber}
                  min={0}
                  max={10 ** 9}
                  step={1}
                  integer
                  allowMin
                  onChange={(startNumber) => setPrint({ startNumber })}
                />
                {runData ? (
                  <div className="flex flex-col gap-1.5">
                    <span className="text-[11px] font-medium text-[var(--text-dim)]">How many</span>
                    <span className="px-0.5 py-1.5 text-xs text-[var(--text)]" title="One label per row of the CSV">
                      {runCount} (one per row)
                    </span>
                  </div>
                ) : (
                  <NumberInput
                    label="How many"
                    value={state.print.count}
                    min={1}
                    max={MAX_COUNT}
                    step={1}
                    integer
                    allowMin
                    onChange={(count) => setPrint({ count })}
                  />
                )}
              </div>
              <NumberInput
                label="Gap between labels"
                suffix="mm"
                value={state.print.gap}
                min={0}
                max={200}
                step={0.5}
                allowMin
                onChange={(gap) => setPrint({ gap })}
              />
              <div className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2">
                {runData ? (
                  <>
                    <p className="text-[11px] leading-snug text-[var(--text-dim)]">
                      <strong className="font-semibold text-[var(--text)]">{runData.fileName}</strong> · {runCount} row
                      {runCount === 1 ? "" : "s"} · fills {runData.columns.join(", ")}
                    </p>
                    {lostDataLayers > 0 && (
                      <p className="text-[11px] leading-snug text-[var(--danger)]">
                        {lostDataLayers === 1 ? "A layer" : `${lostDataLayers} layers`} the file filled{" "}
                        {lostDataLayers === 1 ? "is" : "are"} no longer in the design. Choose columns again.
                      </p>
                    )}
                    <div className="flex gap-2">
                      <Button onClick={() => setDialog("dataMerge")}>Change…</Button>
                      <Button variant="danger" onClick={() => setPrint({ data: undefined })} title="Go back to plain sequential numbering">
                        Remove data
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-[11px] leading-snug text-[var(--text-faint)]">
                      {dataElsewhere
                        ? `${state.print.data?.fileName} fills “${dataElsewhere.name}”. This design prints the plain numbered run.`
                        : "Or print one label per row of a spreadsheet, with its columns in your text layers."}
                    </p>
                    <div className="flex gap-2">
                      <Button onClick={() => setDialog("dataMerge")}>Labels from CSV…</Button>
                    </div>
                  </>
                )}
              </div>
              <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-2">
                <p className="text-[11px] text-[var(--text-dim)]">
                  Numbers{" "}
                  <strong className="font-semibold text-[var(--text)]">{state.print.startNumber}</strong> →{" "}
                  <strong className="font-semibold text-[var(--text)]">{runEnd}</strong>
                </p>
                <p className="mt-1 text-[11px] leading-snug text-[var(--text-faint)]">
                  Match your browser's paper size and margins to your stock.
                </p>
              </div>
            </div>
          ),
        };
    }
  };

  const panelLayout = usePanelLayout(ws, panelBody, { update: updateWs, patchPanel, movePanel, dropPanel, dropGroup });

  const hint = transform
    ? transform.mode === "warp"
      ? "Warp: drag the points to bend the layer, or pick a style in the options bar · Enter applies · Esc cancels"
      : "Drag a handle to scale (Shift: free, Alt: from centre) · drag outside to rotate · Ctrl-drag a corner to distort, a side to skew · right-click for more · Enter applies · Esc cancels"
    : crop
    ? "Drag the handles to crop · drag inside to reposition · Enter applies · Esc cancels"
    : maskLayer && (effectiveTool === "brush" || effectiveTool === "eraser")
      ? `Painting on the mask of "${maskLayer.name}" · white (brush colour) reveals, black hides · X swaps · click the layer name to paint pixels`
      : maskLayer && (effectiveTool === "clone-stamp" || effectiveTool === "spot-heal")
        ? `Retouching the mask of "${maskLayer.name}" · ${effectiveTool === "clone-stamp" ? "Alt-click to set the source, then paint" : "paint over a spot to heal it"} · click the layer name to retouch its pixels`
      : effectiveTool === "move" && !moveTool.autoSelect
        ? "Auto-select is off: drag anywhere to move the selected layers · Ctrl-click picks a layer · right-click lists the layers under the pointer · Ctrl+T transforms"
        : toolById(effectiveTool).hint;

  /** Autosave in the status bar: where things stand, in a word or two. */
  const autosaveLabel = ((): { label: string; title: string; alert: boolean } | null => {
    const { state: at, savedAt, error } = autosave.status;
    const more = "Autosave & recovery: settings and earlier versions";
    if (at === "unavailable") return null;
    if (at === "off") return { label: "Autosave off", title: `Nothing is being saved for you. ${more}`, alert: false };
    if (at === "error") return { label: "Autosave failed", title: `${error ?? "The last autosave failed."} ${more}`, alert: true };
    if (at === "saving" || at === "pending") return { label: "Saving…", title: more, alert: false };
    return savedAt ? { label: `Saved ${formatWhen(savedAt)}`, title: `Autosaved at ${formatWhen(savedAt)}. ${more}`, alert: false } : { label: "Autosave on", title: more, alert: false };
  })();

  /** Distraction-free: only the canvas. Everything else is hidden, never moved, so it all comes back as it was. */
  const bare = ws.focusMode;
  const toolbar = ws.showToolbar && !bare ? (

            <Toolbar
              tool={tool}
              familyTools={familyTools}
              shapeKind={ws.toolDefaults.shape.kind}
              colors={{
                foreground: brush.color,
                background: brush.secondaryColor,
                onForeground: (color) => setBrush({ color }),
                onBackground: (secondaryColor) => setBrush({ secondaryColor }),
                onSwap: () => setBrush({ color: brush.secondaryColor, secondaryColor: brush.color }),
                onReset: () => setBrush({ color: "#000000", secondaryColor: "#ffffff" }),
              }}
              onSelect={setTool}
              side={ws.toolbarSide}
              onStripMenu={(e) => openContextMenu(e, toolbarStripMenu(menuCtx), "Tools")}
              onContextMenu={(e, t) =>
                openContextMenu(
                  e,
                  // Right-clicking the Shape tool lists every shape it can draw.
                  t === "shape"
                    ? [
                        ...shapeItems(menuCtx, ws.toolDefaults.shape.kind),
                        { kind: "separator" as const },
                        { label: "Reset tool defaults", onSelect: () => setToolDefaults("shape", DEFAULT_TOOL_DEFAULTS.shape) },
                      ]
                    : buildToolMenu(menuCtx, t, () =>
                        t === "text" || t === "number" || t === "brush"
                          ? setToolDefaults(t, DEFAULT_TOOL_DEFAULTS[t])
                          : undefined
                      ),
                  t === "shape" ? "Shapes" : familyOf(t)?.label ?? "Tool actions"
                )
              }
            />
  ) : null;

  return (
    <>
      {/* ---------- Screen UI (hidden when printing) ---------- */}
      <div className="screen-only flex h-screen flex-col bg-[var(--bg)] text-[var(--text)]">
        {/* Hidden inputs. Import comes first: it is the long-standing entry point. */}
        <input
          ref={importRef}
          type="file"
          aria-label="Import designs or an image as a new design"
          accept="application/json,.json,.labelproj,image/*"
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void handleImport(file);
            event.target.value = "";
          }}
        />
        <input
          ref={projectRef}
          type="file"
          aria-label="Open a project file"
          accept=".labelproj,application/json,.json"
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void openProjectFile(file);
          }}
        />
        <input
          ref={placeRef}
          type="file"
          aria-label="Choose images to place"
          accept="image/*"
          multiple
          className="sr-only"
          tabIndex={-1}
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            const replaceId = replaceTarget.current;
            replaceTarget.current = null;
            if (files.length === 0) return;
            if (replaceId) void replaceImageSource(replaceId, files[0]);
            else void placeFiles(files);
          }}
        />

        {view === "home" ? (
          <HomeScreen
            designs={documents}
            activeDesign={activeDesign}
            previewNumber={state.print.startNumber}
            prefs={home.prefs}
            onPrefs={(next) => home.update(next)}
            saved={savedPresets.presets}
            onOpen={openProject}
            onNewProject={(initial) => setNewProject({ initial })}
            onImport={() => importRef.current?.click()}
            onDelete={deleteProject}
            onSettings={() => setHomeSettings(true)}
            onContinue={() => openProject(activeDesign.id)}
            onMenu={(x, y, items, label) => setContextMenu({ x, y, items, label })}
          />
        ) : (
        <>
        {/* ---------- Menu bar ---------- */}
        {bare && <DistractionFreeExit onExit={cmd.toggleFocus} />}
        {!bare && (
        <header className="relative z-30 flex h-9 shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-2">
          <span
            aria-hidden="true"
            className="flex h-5 w-5 items-center justify-center rounded-[5px] bg-[var(--accent)] text-[10px] font-bold text-[var(--accent-text)]"
          >
            #
          </span>
          <h1 className="sr-only">Label Studio</h1>
          <button
            type="button"
            title="Home — recent projects and new project"
            aria-label="Home"
            onClick={goHome}
            className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
          >
            <Icon name="home" />
          </button>
          <MenuBar menus={buildMenuBar(menuCtx)} />

          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              title={canUndo && undoLabel ? `Undo ${undoLabel} (Ctrl+Z)` : "Undo (Ctrl+Z)"}
              aria-label="Undo"
              disabled={!canUndo && !transform}
              onClick={cmd.undo}
              className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)] disabled:opacity-30"
            >
              <Icon name="undo" />
            </button>
            <button
              type="button"
              title={canRedo && redoLabel ? `Redo ${redoLabel} (Ctrl+Shift+Z)` : "Redo (Ctrl+Shift+Z)"}
              aria-label="Redo"
              disabled={!canRedo && !transform}
              onClick={cmd.redo}
              className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)] disabled:opacity-30"
            >
              <Icon name="redo" />
            </button>
            <span aria-hidden="true" className="mx-1 h-5 w-px bg-[var(--border)]" />
            <button
              type="button"
              title={theme.prefs.mode === "dark" ? "Switch to light" : "Switch to dark"}
              aria-label={theme.prefs.mode === "dark" ? "Switch to light" : "Switch to dark"}
              onClick={theme.toggleMode}
              className="flex h-7 w-7 items-center justify-center rounded-[5px] text-[var(--text-dim)] hover:bg-[var(--surface-3)] hover:text-[var(--text)]"
            >
              {theme.prefs.mode === "dark" ? "☀" : "☾"}
            </button>
            <WorkspaceSwitcher prefs={ws} items={workspaceItems(menuCtx)} />
            <Button variant="ghost" onClick={() => setDialog("appearance")} title="Appearance & workspace">
              Appearance
            </Button>
            <Button variant="primary" disabled={printing} onClick={() => void handlePrint()}>
              {printing ? "Preparing…" : `Print ${runCount}`}
            </Button>
          </div>
        </header>
        )}

        {ws.showOptionsBar && !bare && (
          <OptionsBar
            overflow={ws.optionsBarOverflow}
            onBarMenu={(e) => openContextMenu(e, optionsBarMenu(menuCtx), "Tool options bar")}
            tool={tool}
            selected={selected}
            selectedCount={alignBoxes.length}
            fontOptions={fontOptions}
            moveTool={moveTool}
            onMoveTool={setMoveTool}
            onFreeTransform={() => startTransform("free")}
            transform={
              transform
                ? {
                    session: transform,
                    onChange: setTransform,
                    onMode: (m) => startTransform(m),
                    onWarpStyle: (style, bend) => setTransform(setWarpStyle({ ...transform, mode: "warp" }, style, bend)),
                    onRotate: (deg) => setTransform(rotateSession(transform, deg)),
                    onFlip: (axis) => setTransform(flipSession(transform, axis)),
                    onReset: () => setTransform(resetSession(transform)),
                    onApply: () => commitTransform(),
                    onCancel: cancelTransform,
                  }
                : null
            }
            onShowBrushPanel={() => revealPanel("brush")}
            onShowCharacterPanel={() => revealPanel("character")}
            toolDefaults={ws.toolDefaults}
            onToolDefaults={setToolDefaults}
            onElementChange={patchElement}
            onOpenProperties={(c) => openProperties(c)}
            align={alignProps}
            zoom={{
              scale,
              isFit: zoom === 0,
              zoomOut: zoomOutMode,
              onZoomOutChange: setZoomOutMode,
              onFit: () => setZoom(0),
              onActual: () => zoomTo(1),
              onStep: (d) => stepZoom(d),
              onZoom: (z) => zoomTo(z),
            }}
            crop={{
              session: crop,
              ratioKey: cropRatioKey,
              onRatio: setCropRatio,
              onApply: commitCrop,
              onCancel: () => setCrop(null),
              onReset: () => {
                setCropRatioKey("free");
                if (crop) setCrop({ ...crop, ratio: null, crop: { ...NO_CROP } });
              },
              onClear: () => patchSelectedImage((el) => clearCrop(el)),
            }}
            view={{ grid: showGrid, snap, onGrid: setShowGrid, onSnap: setSnap }}
            select={{
              hasSelection: sel.hasSelection,
              busy: sel.busy,
              canSubject: ai.can("subject"),
              canSegment: ai.can("segment"),
              onSelectSubject: () => sel.selectSubject("new"),
              onSelectAndMask: () => void sel.openRefine(),
              onDeselect: sel.deselect,
            }}
            fill={{ patterns: fills.patterns, busy: fills.busy, onOpenDialog: () => openFill() }}
            paths={{
              pen: ws.toolDefaults.pen,
              onPen: (patch) => setToolDefaults("pen", patch),
              shapeDefaults: ws.toolDefaults.shape,
              onShapeDefaults: (patch) => setToolDefaults("shape", patch),
              shape: (() => {
                const t = paths.active?.target;
                const el = t?.kind === "shape" ? activeDesign.elements.find((e) => e.id === t.id) : undefined;
                return el?.type === "shape" ? el : null;
              })(),
              onShapeChange: (patch) => {
                const t = paths.active?.target;
                if (t?.kind === "shape") patchElement(t.id, patch as Partial<LabelElement>);
              },
              hasActivePath: !!paths.active && paths.active.path.subpaths.length > 0,
              selectedAnchors: paths.anchors.length,
              selectedOp,
              onSetOp: setComponentOps,
              onArrange: arrangeSelectedComponents,
              onConvert: convertAnchors,
              onDeleteSelected: deleteSelectedPathParts,
              onMakeSelection: () => paths.active && setDialog({ kind: "makeSelection", target: paths.active.target }),
              onMakeMask: () => paths.addVectorMask("path"),
              onMakeShape: paths.toShapeLayer,
              canMask: selectedCount === 1,
            }}
          />
        )}

        <div className="flex min-h-0 flex-1">
          {ws.toolbarSide === "left" && toolbar}
          {panelLayout.left}

          {/* ---------- Canvas ---------- */}
          <main data-panel-area className="flex min-w-0 flex-1 flex-col">
            {ws.showTabs && !bare && (
              <DocumentTabs
                tabs={openTabs}
                activeId={activeDesign.id}
                onSelect={selectDesign}
                onClose={closeTab}
                newMenu={newDesignItems(menuCtx)}
              />
            )}
            <div className="relative min-h-0 flex-1">
              <Canvas
                design={smart.applyPreview(canvasDesign)}
                previewNumber={state.print.startNumber}
                highlightId={
                  (findOpen && findMark?.designId === activeDesign.id ? findMark.elementId : null) ??
                  (linkMark?.designId === activeDesign.id ? linkMark.elementId : null)
                }
                selectedIds={selectedIds}
                scale={scale}
                showGrid={showGrid}
                snap={snap}
                fontsReady={fontsReady}
                tool={effectiveTool}
                backdrop={ws.canvasBackdrop}
                viewportRef={viewportRef}
                crop={crop}
                onCropChange={(next) => crop && setCrop({ ...crop, crop: next })}
                onSelect={selectElement}
                onSetSelection={setSelection}
                onPatch={patchElements}
                onCreate={(type, rect, at) => createLayer(type, rect, at)}
                makeDraft={makeDraft}
                onEditElement={editElement}
                onStartCrop={startCrop}
                onZoomStep={(direction, x, y) => stepZoom(zoomOutMode ? (-direction as 1 | -1) : direction, x, y)}
                onZoomBy={zoomBy}
                onContextMenu={(e, id, hits) =>
                  setPendingMenu({ x: e.clientX, y: e.clientY, target: id ? "layer" : "canvas", hits })
                }
                onDropFiles={(files, at, targetId) => void placeFiles(files, at, targetId)}
                moveOptions={moveTool}
                transform={transform}
                onTransformChange={setTransform}
                onTransformMenu={(e) => setPendingMenu({ x: e.clientX, y: e.clientY, target: "transform" })}
                brush={brush}
                onBeginPaint={beginPaint}
                onCommitPaint={commitPaint}
                selection={{
                  outline: sel.outline,
                  grid: { width: sel.size.width, height: sel.size.height },
                  busy: !!sel.busy,
                  refine: sel.refine
                    ? { selection: sel.refine.preview, view: sel.refine.view, opacity: sel.refine.opacity }
                    : null,
                }}
                selectOptions={{
                  mode: ws.toolDefaults.select.mode,
                  size: ws.toolDefaults.select.size,
                  removeSize: ws.toolDefaults.select.removeSize,
                }}
                onSelectionGesture={(g) => void sel.handleGesture(g)}
                onRemoveStroke={(points, diameterMm) => void gen.remove({ points, diameterMm })}
                onBucket={(at) => void fills.bucket(at)}
                retouch={{
                  clone: ws.toolDefaults.clone,
                  heal: ws.toolDefaults.heal,
                  clip: (target) => (sel.hasSelection && sel.selection ? selectionCoverage(target, sel.selection) : null),
                  notify,
                }}
                paths={canvasPaths}
                guides={{
                  prefs: ws.guides,
                  preview: guidePreview,
                  onChange: setGuides,
                  onShow: () => setGuidePrefs({ showGuides: true }),
                  onEdit: (id) => setDialog({ kind: "newGuide", editId: id }),
                  onGuideMenu: (e, id) => openContextMenu(e, guideMenuItems(menuCtx, id), "Guide"),
                  onRulerMenu: (e) => openContextMenu(e, rulerMenuItems(menuCtx), "Rulers"),
                }}
              />
              {/* What is rendering in the background, over a corner of the canvas — never over a panel. */}
              <ActivityIndicator />
              {sel.refine && (
                <SelectAndMaskPanel
                  session={sel.refine}
                  canMatte={ai.can("matte")}
                  busy={!!sel.busy || !!ai.job}
                  hasLayer={selectedCount === 1 && !!selected}
                  onChange={sel.patchRefine}
                  onRefineHair={() => void sel.refineHair()}
                  onCancel={() => sel.closeRefine(false)}
                  onApply={(output) => void finishRefine(output)}
                />
              )}
              {designs.recording && recordTarget.current && (
                <div
                  role="status"
                  aria-label="Recording an action"
                  className="pointer-events-auto absolute left-3 top-3 z-30 flex items-center gap-1.5 rounded-[10px] border border-[var(--danger)] bg-[var(--surface)] py-1 pl-2.5 pr-1 shadow-2xl"
                >
                  <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-[var(--danger)]" />
                  <span className="text-[11px] font-medium text-[var(--text)]">
                    Recording “{recordTarget.current.name}” · {liveSteps.length} {liveSteps.length === 1 ? "step" : "steps"}
                  </span>
                  <button
                    type="button"
                    onClick={() => stopRecording(true)}
                    className="inline-flex h-6 items-center gap-1 rounded-[6px] bg-[var(--accent)] px-2 text-[11px] font-medium text-[var(--accent-text)] hover:brightness-110"
                  >
                    <Icon name="stop" size={9} /> Stop
                  </button>
                </div>
              )}
              {selectedCount === 1 && selected && isLinked(selected) && !transform && !crop && (() => {
                const family = linkFamily(state.designs, selected.linkId);
                const at = family.findIndex((m) => m.designId === activeDesign.id && m.elementId === selected.id);
                return (
                  <LinkedLayerBar
                    index={Math.max(at, 0)}
                    total={family.length}
                    designName={activeDesign.name}
                    sync={linkPrefs.sync}
                    geometry={linkPrefs.geometry}
                    onStep={stepLinkedLayer}
                    onSync={(sync) => setLinkPrefs({ sync })}
                    onGeometry={(geometry) => setLinkPrefs({ geometry })}
                    onUnlink={unlinkSelected}
                  />
                );
              })()}
              {!sel.refine && (
                <TaskBar
                  ai={ai}
                  hasSelection={sel.hasSelection}
                  busy={sel.busy ?? fills.busy}
                  selected={selectedCount === 1 ? selected : null}
                  onFillDialog={() => openFill()}
                  onContentAwareFill={() => openFill("content-aware")}
                  onFill={(prompt) => void gen.fill(prompt, "fill")}
                  onRemove={() => void gen.remove()}
                  onRefine={() => void sel.openRefine()}
                  onInvert={sel.invert}
                  onMask={() => void addMask("reveal-selection")}
                  onDeselect={sel.deselect}
                  onSelectSubject={() => sel.selectSubject("new")}
                  onRemoveBackground={() => selectedPixelLayer && void gen.removeBackground(selectedPixelLayer)}
                  onSimilar={() => selectedPixelLayer && void gen.similar(selectedPixelLayer)}
                  onExpand={() => selected?.type === "image" && setDialog({ kind: "expand", id: selected.id })}
                />
              )}
            </div>
          </main>

          {panelLayout.right}
          {ws.toolbarSide === "right" && toolbar}
        </div>
        {panelLayout.floating}

        {ws.showStatusBar && !bare && (
          <StatusBar
            hint={hint}
            unit={activeDesign.unit}
            selected={selected}
            selectedCount={selectedCount}
            zoom={{
              scale,
              isFit: zoom === 0,
              onZoom: (z) => zoomTo(z),
              onStep: (d) => stepZoom(d),
              onFit: () => setZoom(0),
            }}
            previewNumber={state.print.startNumber}
            missingFonts={missingFonts.length}
            onShowFonts={() => revealPanel("fonts")}
            memory={memory.current ? formatBytes(editorBytes(memory.current).bytes) : null}
            onMemory={() => openMemory("usage")}
            autosave={autosaveLabel}
            onAutosave={() => setDialog("autosave")}
          />
        )}
        </>
        )}

        {newProject && (
          <NewProjectDialog
            initial={newProject.initial}
            saved={savedPresets.presets}
            templates={PRESETS}
            onSavePreset={(label, settings) => {
              const preset = savedPresets.save(label, settings);
              notify("info", `Saved the preset "${preset.label}".`);
              return preset;
            }}
            onDeletePreset={savedPresets.remove}
            onCreate={createProject}
            onClose={() => setNewProject(null)}
          />
        )}
        {homeSettings && (
          <HomeSettingsDialog
            designs={documents}
            prefs={home.prefs}
            onPrefs={(next) => home.update(next)}
            onShortcuts={() => {
              setHomeSettings(false);
              setDialog("shortcuts");
            }}
            onClose={() => setHomeSettings(false)}
          />
        )}

        {status && (
          <div
            role="status"
            className={`pointer-events-none fixed bottom-10 left-1/2 z-[80] -translate-x-1/2 rounded-[var(--radius)] border px-3 py-2 text-[11.5px] shadow-2xl ${
              status.tone === "error"
                ? "border-[var(--danger)] bg-[var(--surface)] text-[var(--danger)]"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"
            }`}
          >
            {status.message}
          </div>
        )}

        {contextMenu && <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />}

        {dialog === "newWorkspace" && (
          <SaveWorkspaceDialog
            prefs={ws}
            onSave={(name) => {
              workspaces.saveAs(name);
              notify("info", `Saved the panels as the workspace “${name}”. Switch back to it from Window ▸ Workspace or the menu bar.`);
            }}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "manageWorkspaces" && (
          <ManageWorkspacesDialog prefs={ws} onRename={workspaces.rename} onDelete={workspaces.remove} onClose={() => setDialog(null)} />
        )}

        {dialog === "appearance" && (
          <AppearanceDialog
            theme={theme.prefs}
            onMode={theme.setMode}
            onAccent={theme.setAccent}
            onCustomAccent={theme.setCustomAccent}
            workspace={ws}
            onWorkspace={updateWs}
            onTogglePanel={togglePanel}
            onReset={resetWorkspace}
            onShortcuts={() => setDialog("shortcuts")}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "shortcuts" && <ShortcutsDialog onClose={() => setDialog(null)} />}
        {playing && (
          // Playing: the editor waits, so nothing done meanwhile lands in the middle of the action.
          <div className="fixed inset-0 z-[90] flex items-start justify-center bg-black/10 pt-24" onPointerDown={(e) => e.preventDefault()}>
            <div role="dialog" aria-label="Playing an action" className="flex min-w-[18rem] flex-col gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] p-3 shadow-2xl">
              <span className="flex items-center gap-2 text-[12px] font-semibold text-[var(--text)]">
                <span aria-hidden="true" className="ai-spinner" />
                Playing “{playing.name}”
              </span>
              <span role="status" className="text-[11px] text-[var(--text-dim)]">
                Step {playing.step} of {playing.total}: {playing.label}
              </span>
              <div className="h-1 overflow-hidden rounded-full bg-[var(--surface-3)]">
                <div className="h-full bg-[var(--accent)] transition-[width]" style={{ width: `${(playing.step / playing.total) * 100}%` }} />
              </div>
              <span className="flex justify-end">
                <Button onClick={() => (stopRequested.current = true)}>Stop after this step</Button>
              </span>
            </div>
          </div>
        )}
        {findOpen && view === "editor" && (
          <FindReplaceDialog
            designs={state.designs}
            activeId={activeDesign.id}
            print={state.print}
            onJump={goToLayer}
            onHighlight={setFindMark}
            onApply={applyFindReplace}
            onClose={() => setFindOpen(false)}
          />
        )}
        {dialog === "presets" && <PresetLibraryDialog onClose={() => setDialog(null)} onSaveFile={download} />}
        {typeof dialog === "object" &&
          dialog?.kind === "newGuide" &&
          (() => {
            const editing = dialog.editId ? designGuides.find((g) => g.id === dialog.editId) : undefined;
            if (dialog.editId && !editing) return null;
            return (
              <NewGuideDialog
                key={dialog.editId ?? "new"}
                unit={activeDesign.unit}
                guide={editing}
                onPreview={setGuidePreview}
                onApply={({ orientation, position, color }) => {
                  if (editing) {
                    const { color: _old, ...rest } = editing;
                    void _old;
                    setGuides(
                      designGuides.map((g) =>
                        g.id === editing.id ? { ...rest, orientation, position, ...(color ? { color } : {}) } : g
                      ),
                      "guide-edit"
                    );
                  } else {
                    setGuides(mergeGuides(designGuides, [makeGuide(orientation, position, { color })]), "guide-new");
                    if (!ws.guides.showGuides) setGuidePrefs({ showGuides: true });
                  }
                }}
                onClose={() => setDialog(null)}
              />
            );
          })()}
        {dialog === "autosave" && (
          <AutosaveDialog
            autosave={autosave}
            prefs={ws.autosave}
            onPrefs={(patch) => updateWs((p) => ({ autosave: { ...p.autosave, ...patch } }))}
            onSaveFile={download}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "dataMerge" && (
          <DataMergeDialog
            design={activeDesign}
            print={state.print}
            onApply={(data) => {
              setPrint({ data });
              notify("info", `${data.rows.length} label${data.rows.length === 1 ? "" : "s"} from ${data.fileName}. Nothing prints until you press Print.`);
            }}
            onClose={() => setDialog(null)}
          />
        )}
        {typeof dialog === "object" && dialog?.kind === "export" && (
          <ExportDialog job={dialog.job} notify={notify} onClose={() => setDialog(null)} />
        )}
        {dialog === "guideLayout" && (
          <GuideLayoutDialog
            unit={activeDesign.unit}
            width={activeDesign.width}
            height={activeDesign.height}
            onPreview={setGuidePreview}
            onApply={(layout) => {
              setGuides(applyLayout(designGuides, layout, activeDesign.width, activeDesign.height), "guide-layout");
              if (!ws.guides.showGuides) setGuidePrefs({ showGuides: true });
            }}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "guideOptions" && (
          <GuideOptionsDialog
            prefs={ws.guides}
            unit={activeDesign.unit}
            onChange={setGuidePrefs}
            onUnit={(unit) => cmd.setRulerUnit(unit)}
            onClose={() => setDialog(null)}
          />
        )}
        {smart.dialogs}
        {modelsOpen && (
          <ModelManagerDialog
            ai={ai}
            mgr={aiModels}
            prefs={ws.ai}
            onPrefs={setAiPrefs}
            onClose={() => setModelsOpen(false)}
          />
        )}
        {memoryTab && (
          <MemoryDialog
            tab={memoryTab}
            onTab={(tab) => {
              setMemoryTab(tab);
              if (tab === "scratch") scratch.refresh();
            }}
            report={memory.current}
            previous={memory.previous}
            measuring={memory.measuring}
            onRefresh={() => void memory.check()}
            scratch={scratch}
            prefs={ws.scratch}
            onPrefs={(next) => updateWs({ scratch: next })}
            aiOnline={ai.status === "online"}
            tips={memoryTips}
            onAction={(kind) => void runMemoryAction(kind)}
            onClose={() => setMemoryTab(null)}
          />
        )}
        {typeof dialog === "object" && dialog?.kind === "makeSelection" && (
          <MakeSelectionDialog
            hasSelection={sel.hasSelection}
            onApply={(o) => loadPathSelection(dialog.target, o.mode, o.feather, o.antiAlias)}
            onClose={() => setDialog(null)}
          />
        )}
        {typeof dialog === "object" && dialog?.kind === "fillPath" && (
          <FillDialog
            title="Fill Path"
            path
            initial={fillSettings}
            colors={{ foreground: brush.color, background: brush.secondaryColor }}
            patterns={fills.patterns}
            targetLabel={fillTargetLabel("path")}
            maskTarget={!!maskLayer}
            hasSelection={sel.hasSelection}
            canAi={ai.can("remove") || ai.can("inpaint")}
            onDefinePattern={fills.definePattern}
            onDeletePattern={fills.deletePattern}
            onApply={(o, extras) => void fillPath(dialog.target, o, extras.featherMm, extras.antiAlias)}
            onClose={() => setDialog(null)}
          />
        )}
        {typeof dialog === "object" && dialog?.kind === "fill" && (
          <FillDialog
            initial={dialog.contents ? { ...fillSettings, contents: dialog.contents } : fillSettings}
            colors={{ foreground: brush.color, background: brush.secondaryColor }}
            patterns={fills.patterns}
            targetLabel={fillTargetLabel("selection")}
            maskTarget={!!maskLayer}
            hasSelection={sel.hasSelection}
            canAi={ai.can("remove") || ai.can("inpaint")}
            onDefinePattern={fills.definePattern}
            onDeletePattern={fills.deletePattern}
            onApply={(o) => void fills.fill(o)}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "definePattern" && (
          <DefinePatternDialog
            hasSelection={sel.hasSelection}
            count={fills.patterns.length}
            onDefine={(name) => void fills.definePattern(name)}
            onClose={() => setDialog(null)}
          />
        )}
        {typeof dialog === "object" && dialog?.kind === "strokePath" && (
          <StrokePathDialog onApply={(o) => void strokePath(dialog.target, o)} onClose={() => setDialog(null)} />
        )}
        {dialog === "makeWorkPath" && <MakeWorkPathDialog onApply={makeWorkPath} onClose={() => setDialog(null)} />}
        {typeof dialog === "object" && dialog?.kind === "pathName" && (
          <PathNameDialog
            title={dialog.title}
            initial={dialog.initial}
            onApply={(name) => paths.rename(dialog.id, name)}
            onClose={() => setDialog(null)}
          />
        )}
        {dialog === "describe" && (
          <DescribeDialog onSelect={(prompt) => sel.selectByText(prompt, "new")} onClose={() => setDialog(null)} />
        )}
        {typeof dialog === "object" && dialog?.kind === "modify" && (
          <ModifyDialog kind={dialog.modify} onApply={sel.modify} onClose={() => setDialog(null)} />
        )}
        {typeof dialog === "object" &&
          dialog?.kind === "layerStyle" &&
          (() => {
            const el = activeDesign.elements.find((e) => e.id === dialog.id);
            if (!el) return null;
            return (
              <LayerStyleDialog
                key={el.id}
                layerName={el.name}
                initial={{ opacity: el.opacity ?? 100, layerStyle: el.layerStyle, globalLight: activeDesign.globalLight ?? DEFAULT_GLOBAL_LIGHT }}
                initialPage={dialog.page}
                advanced={!isAdjustmentLayer(el)}
                inGroup={!!el.groupId}
                onPreview={(draft) => setStylePreview(draft ? { id: el.id, draft } : null)}
                onApply={(draft) =>
                  patchElementAndDesign(
                    el.id,
                    { opacity: draft.opacity === 100 ? undefined : draft.opacity, layerStyle: draft.layerStyle },
                    // Left unset while it is the default, so saves stay as they were.
                    {
                      globalLight:
                        draft.globalLight.angle === DEFAULT_GLOBAL_LIGHT.angle && draft.globalLight.altitude === DEFAULT_GLOBAL_LIGHT.altitude
                          ? undefined
                          : draft.globalLight,
                    }
                  )
                }
                onClose={() => setDialog(null)}
              />
            );
          })()}
        {typeof dialog === "object" &&
          dialog?.kind === "expand" &&
          (() => {
            const el = activeDesign.elements.find((e) => e.id === dialog.id);
            if (el?.type !== "image") return null;
            return (
              <ExpandDialog
                name={el.name}
                size={{ width: el.width, height: el.height }}
                onExpand={(by, prompt) => void gen.expand(el, by, prompt)}
                onClose={() => setDialog(null)}
              />
            );
          })()}
      </div>

      {/* ---------- Print output ---------- */}
      <PrintSheet design={activeDesign} print={state.print} fontsReady={fontsReady} />
    </>
  );
}

export default App;
