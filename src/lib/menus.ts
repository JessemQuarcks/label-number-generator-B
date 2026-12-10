import type { FillContents } from "./fill/settings";
import type { ImageFit, LabelDesign, LabelElement, LayerColorTag } from "../types";
import { COLOR_TAGS } from "./layerPanel";
import type { MenuDef, MenuEntry } from "../components/Menu";
import type { Alignment, Distribution } from "./align";
import { ALIGNMENTS, DISTRIBUTIONS } from "./align";
import type { Preset } from "./defaults";
import type { ToolId } from "./tools";
import { TOOLS } from "./tools";
import type { CategoryId } from "./properties";
import type { DockSide, OptionsBarOverflow, PanelId, WorkspacePrefs } from "./workspace";
import { PANEL_TITLES } from "./workspace";
import { allWorkspaces, workspaceModified } from "./workspaces";
import { ZOOM_PRESETS } from "./zoom";
import { isCropped } from "./imageEdit";
import { EFFECT_DEFS, EFFECT_PRESETS, supportsEffects } from "./effects";
import type { ShapeKind } from "../types";
import { SHAPES } from "./shapes";
import type { AdjustmentKind } from "../types";
import { ADJUSTMENT_GROUPS, FILL_DEFS, isAdjustmentLayer } from "./adjustments";
import type { ModifyKind } from "./selection/useSelection";
import type { AddMaskKind } from "./layerOps";
import type { Capability } from "./ai/types";
import { TOOL_FAMILIES } from "./tools";
import type { TransformMode } from "./freeTransform";
import { TRANSFORM_MODES } from "./freeTransform";
import type { WarpStyle } from "../types";
import { WARP_STYLES } from "./transform";
import type { MemoryTab } from "./memory";
import type { BlurGalleryTool, FilterKind, SmartObjectSource } from "../types";
import { FILTER_DEFS, FILTER_GROUPS, filterLabel } from "./filters";
import { BLUR_GALLERY_TOOLS } from "./filters/blurGallery";
import { filterTarget } from "./filterOps";
import type { ColorMode, GalleryFilterId } from "../types";
import { GALLERY_CATEGORIES, GALLERY_FILTERS } from "./filters/galleryCatalog";
import { BIT_DEPTHS, COLOR_MODELS, colorModeOf, galleryAllowed } from "./colorMode";
import { isSmartTransformed } from "./smartObjects";
import type { Unit } from "../types";

import { shortcutLabel as sc, toolShortcut } from "./shortcuts";

export type BarKey = "showToolbar" | "showOptionsBar" | "showTabs" | "showStatusBar";

/** Everything a menu can do. Built once per render in App. */
export interface MenuCommands {
  /** Back to the Home screen. */
  home: () => void;
  /** The New project dialog: size and settings first. */
  newProject: () => void;
  newDesign: (preset: Preset) => void;
  openDesign: (id: string) => void;
  closeTab: (id: string) => void;
  placeEmbedded: () => void;
  importFile: () => void;
  exportAll: () => void;
  exportActive: () => void;
  /** File ▸ Export image or PDF… */
  exportImage: () => void;
  /** File ▸ Save project…: everything open, as one project file. */
  saveProject: () => void;
  /** File ▸ Open project…: a project file in place of what is open. */
  openProject: () => void;
  /** File ▸ Autosave & recovery… */
  autosave: () => void;
  duplicateDesign: () => void;
  deleteDesign: () => void;
  print: () => void;
  /** File ▸ Labels from CSV… */
  dataMerge: () => void;

  undo: () => void;
  redo: () => void;
  duplicate: () => void;
  deleteSelection: () => void;
  selectAll: () => void;
  deselect: () => void;
  appearance: () => void;

  crop: () => void;
  clearCrop: () => void;
  /** Open the Effects category for the selected layer. */
  effects: () => void;
  addEffect: (kind: (typeof EFFECT_DEFS)[number]["kind"]) => void;
  applyEffectPreset: (key: string) => void;
  clearEffects: () => void;
  flip: (axis: "x" | "y") => void;
  replaceImage: () => void;
  setFit: (fit: ImageFit) => void;

  addLayer: (type: "text" | "number" | "shape") => void;
  newPixelLayer: () => void;
  /** Add a fill or adjustment layer above the selection. */
  newAdjustmentLayer: (kind: AdjustmentKind) => void;
  /** Toggle "clip to layer below" on the selected adjustment layer. */
  toggleClip: () => void;
  group: () => void;
  ungroup: () => void;
  setShapeKind: (kind: ShapeKind) => void;
  arrange: (to: "front" | "back") => void;
  reorder: (direction: 1 | -1) => void;
  align: (alignment: Alignment) => void;
  alignToLabel: (alignment: Alignment) => void;
  distribute: (direction: Distribution) => void;
  toggleVisible: () => void;
  /** Colour-label the selected layers and groups in the Layers panel; null clears it. */
  setColorTag: (tag: LayerColorTag | null) => void;
  properties: (category?: CategoryId) => void;
  /** Open the Layer Style dialog on Blending Options. */
  blendingOptions: () => void;

  zoomIn: () => void;
  zoomOut: () => void;
  fit: () => void;
  actualSize: () => void;
  /** Zoom to a percentage, about the middle of the view. */
  zoomTo: (percent: number) => void;
  toggleGrid: () => void;
  toggleSnap: () => void;

  // Rulers and guides (View menu).
  toggleRulers: () => void;
  toggleGuides: () => void;
  toggleLockGuides: () => void;
  toggleSnapGuides: () => void;
  /** New Guide… dialog. */
  newGuide: () => void;
  /** New Guide Layout… dialog. */
  newGuideLayout: () => void;
  /** Guides on the edges and centre of each selected layer. */
  guidesFromShape: () => void;
  /** Every guide. */
  clearGuides: () => void;
  /** Guides placed on the canvas: everything but the ones made from layers. */
  clearCanvasGuides: () => void;
  /** Guides made from the selected layers. */
  clearLayerGuides: () => void;
  guideOptions: () => void;
  editGuide: (id: string) => void;
  deleteGuide: (id: string) => void;
  setRulerUnit: (unit: Unit) => void;
  /** Distraction-free mode: everything but the canvas tucked away (F). */
  toggleFocus: () => void;
  togglePanel: (id: PanelId) => void;
  toggleBar: (key: BarKey) => void;
  /** Dock the tool strip on this edge of the window. */
  setToolbarSide: (side: DockSide) => void;
  /** When the tool options don't fit: wrap onto more rows, or scroll sideways. */
  setOptionsOverflow: (mode: OptionsBarOverflow) => void;
  /** Fold docks to icons while the window is too narrow for them. */
  toggleAutoCompact: () => void;
  resetWorkspace: () => void;
  /** Window ▸ Workspace: show a preset's or a saved workspace's arrangement. */
  switchWorkspace: (id: string) => void;
  /** Put the workspace in use back as it was saved. */
  resetLayout: () => void;
  /** Save the arrangement on screen over the saved workspace in use. */
  saveWorkspaceChanges: () => void;
  /** Ask for a name and save the arrangement on screen under it. */
  newWorkspace: () => void;
  /** Rename and delete saved workspaces. */
  manageWorkspaces: () => void;
  shortcuts: () => void;
  /** Edit ▸ Preset library… */
  presetLibrary: () => void;
  /** Edit ▸ Find and replace… */
  findReplace: () => void;
  /** Link the selected layers (or, with `all`, every layer) with the same layer on the other designs. */
  linkMatching: (all: boolean) => void;
  /** Take the selected layers out of their links. */
  unlinkLayers: () => void;
  /** Go to the same layer on the next (or previous) design. */
  stepLinked: (direction: 1 | -1) => void;
  /** Whether an edit to a linked layer reaches the others, and whether moves and resizes do. */
  setLinkSync: (patch: { sync?: boolean; geometry?: boolean }) => void;
  /** Memory & scratch disks, on one of its pages. */
  memory: (tab: MemoryTab) => void;
  /** Forget every undo/redo step, freeing the memory and scratch space they hold. */
  clearHistory: () => void;
  setTool: (tool: ToolId) => void;

  // Pixel selection (Select menu).
  selectAllPixels: () => void;
  deselectPixels: () => void;
  reselect: () => void;
  inverse: () => void;
  selectSubject: () => void;
  selectBackground: () => void;
  selectSky: () => void;
  selectByDescription: () => void;
  selectAndMask: () => void;
  modifySelection: (kind: ModifyKind) => void;
  loadLayerPixels: () => void;
  loadLayerMask: () => void;
  layerViaCopy: () => void;

  // Layer masks.
  addMask: (kind: AddMaskKind) => void;
  toggleMask: () => void;
  invertMask: () => void;
  applyMask: () => void;
  deleteMask: () => void;
  editMask: () => void;

  // Free Transform.
  /** Start Free Transform on the selection, in a mode (or switch mode mid-transform). */
  transform: (mode: TransformMode) => void;
  /** Rotate the selection (or the running transform) by 90/-90/180 degrees. */
  transformRotate: (deg: number) => void;
  transformFlip: (axis: "x" | "y") => void;
  applyTransform: () => void;
  cancelTransform: () => void;
  resetTransform: () => void;
  warpStyle: (style: WarpStyle) => void;

  // Fills (Edit ▸ Fill…, the quick-fill keys, Define Pattern).
  /** The Fill dialog, optionally starting on a kind of contents. */
  fill: (contents?: FillContents) => void;
  /** Fill the selection (or layer) with the foreground or background colour at once. */
  quickFill: (contents: "foreground" | "background") => void;
  /** Edit ▸ Define Pattern…: the selection's pixels as a pattern tile. */
  definePattern: () => void;

  // Generative AI.
  generativeFill: () => void;
  generativeRemove: () => void;
  generativeExpand: () => void;
  removeBackground: () => void;
  generateSimilar: () => void;
  generateImage: () => void;
  /** Hardware-based model recommendations, downloads and setup. */
  aiModels: () => void;

  // Smart objects (Layer ▸ Smart Objects).
  convertToSmartObject: () => void;
  smartObjectViaCopy: () => void;
  editContents: () => void;
  replaceContents: () => void;
  exportContents: () => void;
  resetSmartTransform: () => void;
  convertToLayers: () => void;
  /** Layer ▸ Rasterize: the selected layer as a pixel layer. */
  rasterize: () => void;

  // Filters (Filter menu).
  /** Run a filter on the selected layer: a smart filter on a smart object, on the pixels otherwise. */
  filter: (kind: FilterKind) => void;
  /** Filter ▸ Blur Gallery ▸ …: open the gallery with a pin of that blur. */
  blurGallery: (tool: BlurGalleryTool) => void;
  /** Filter ▸ Filter Gallery… — or, from Filter ▸ Artistic ▸ … and the like, the gallery open on that filter. */
  filterGallery: (filter?: GalleryFilterId) => void;
  /** Image ▸ Mode ▸ … */
  setColorMode: (mode: ColorMode) => void;
  /** Filter ▸ Last Filter: the last filter again, with the same settings. */
  lastFilter: () => void;
  /** Filter ▸ Convert for Smart Filters. */
  convertForSmartFilters: () => void;

  // Paths (Pen tools, Paths panel, vector masks).
  /** Make Selection… from the active path. */
  pathMakeSelection: () => void;
  /** Fill Path… / Stroke Path… on the active path. */
  pathFill: () => void;
  pathStroke: () => void;
  /** Make Work Path… from the pixel selection. */
  makeWorkPath: () => void;
  newPath: () => void;
  /** Layer ▸ Vector Mask ▸ Reveal All / Hide All / Current Path. */
  vectorMask: (kind: "reveal" | "hide" | "path") => void;
  toggleVectorMask: () => void;
  deleteVectorMask: () => void;
  /** Bake the vector mask into the pixel mask. */
  rasterizeVectorMask: () => void;
}

export interface MenuContext {
  /** The selected group, if the primary selection is a group. */
  groupSelected: boolean;
  designs: LabelDesign[];
  activeDesign: LabelDesign;
  openIds: string[];
  presets: Preset[];
  selected: LabelElement | null;
  selectedCount: number;
  /** Every selected layer and group id. */
  selectedIds: string[];
  canUndo: boolean;
  canRedo: boolean;
  /** What Undo and Redo would undo and redo ("Brush Tool"), for the menu. */
  undoLabel?: string;
  redoLabel?: string;
  showGrid: boolean;
  /** The canvas zoom, as a whole percentage, and whether it is following Fit on screen. */
  zoomPercent: number;
  zoomIsFit: boolean;
  snap: boolean;
  workspace: WorkspacePrefs;
  tool: ToolId;
  cmd: MenuCommands;
  /** A pixel selection exists. */
  hasPixelSelection: boolean;
  /** The running Free Transform, if any. */
  transform: { mode: TransformMode; canWarp: boolean; warpStyle: WarpStyle | null } | null;
  canReselect: boolean;
  /** Whether the local AI server can do this right now. */
  aiCan: (capability: Capability) => boolean;
  /** The layer whose mask the brush is painting on. */
  maskTarget: string | null;
  /** The selected smart object's contents, if a smart object is selected. */
  smartSource?: SmartObjectSource | null;
  /** The last filter run, for Filter ▸ Last Filter. */
  lastFilter?: FilterKind | null;
  /** A path is active (shown in the Paths panel and on the canvas). */
  hasActivePath?: boolean;
  /** Linked layers: the syncing switches, and what the selection has to do with links. */
  link?: {
    sync: boolean;
    geometry: boolean;
    /** A selected layer is linked to a layer on another design. */
    selectedLinked: boolean;
    /** There is another design to link with. */
    otherDesigns: boolean;
  };
}

const sep: MenuEntry = { kind: "separator" };

/** View ▸ Guides: everything for making and clearing guides. */
export const guideItems = (ctx: MenuContext): MenuEntry[] => {
  const { cmd } = ctx;
  const guides = ctx.activeDesign.guides ?? [];
  const canvasGuides = guides.filter((g) => !g.layerId).length;
  const layerGuides = guides.filter((g) => g.layerId && ctx.selectedIds.includes(g.layerId)).length;
  return [
    { label: "New guide…", onSelect: cmd.newGuide },
    { label: "New guide layout…", onSelect: cmd.newGuideLayout },
    {
      label: "New guides from shape",
      onSelect: cmd.guidesFromShape,
      disabled: ctx.selectedCount === 0,
    },
    sep,
    { label: "Clear selected layer guides", onSelect: cmd.clearLayerGuides, disabled: layerGuides === 0 },
    { label: "Clear canvas guides", onSelect: cmd.clearCanvasGuides, disabled: canvasGuides === 0 },
    { label: "Clear guides", onSelect: cmd.clearGuides, disabled: guides.length === 0, danger: guides.length > 0 },
    sep,
    { label: "Guide options…", onSelect: cmd.guideOptions },
  ];
};

/** Show / lock / snap toggles for rulers and guides. */
export const guideToggleItems = (ctx: MenuContext): MenuEntry[] => {
  const g = ctx.workspace.guides;
  const { cmd } = ctx;
  return [
    { label: "Rulers", shortcut: sc("view.rulers"), checked: g.showRulers, onSelect: cmd.toggleRulers },
    { label: "Guides", shortcut: sc("view.guides"), checked: g.showGuides, onSelect: cmd.toggleGuides },
    { label: "Lock guides", shortcut: sc("view.lockGuides"), checked: g.locked, onSelect: cmd.toggleLockGuides },
    { label: "Snap to guides", shortcut: sc("view.snapGuides"), checked: g.snap, onSelect: cmd.toggleSnapGuides },
  ];
};

/** Right-click on a ruler. */
export const rulerMenuItems = (ctx: MenuContext): MenuEntry[] => [
  { kind: "heading", label: "Ruler units" },
  { label: "Millimetres", checked: ctx.activeDesign.unit === "mm", onSelect: () => ctx.cmd.setRulerUnit("mm") },
  { label: "Centimetres", checked: ctx.activeDesign.unit === "cm", onSelect: () => ctx.cmd.setRulerUnit("cm") },
  sep,
  ...guideToggleItems(ctx),
  sep,
  ...guideItems(ctx),
];

/** Right-click on a guide. */
export const guideMenuItems = (ctx: MenuContext, id: string): MenuEntry[] => {
  const locked = ctx.workspace.guides.locked;
  return [
    { label: "Edit guide…", onSelect: () => ctx.cmd.editGuide(id), disabled: locked },
    { label: "Delete guide", onSelect: () => ctx.cmd.deleteGuide(id), disabled: locked, danger: !locked },
    sep,
    { label: "Lock guides", checked: locked, onSelect: ctx.cmd.toggleLockGuides },
    { label: "Snap to guides", checked: ctx.workspace.guides.snap, onSelect: ctx.cmd.toggleSnapGuides },
    sep,
    { label: "Clear guides", onSelect: ctx.cmd.clearGuides },
    { label: "Guide options…", onSelect: ctx.cmd.guideOptions },
  ];
};

export const newDesignItems = (ctx: MenuContext): MenuEntry[] => [
  { label: "New project…", onSelect: ctx.cmd.newProject },
  sep,
  { kind: "heading", label: "New design" },
  ...ctx.presets.map((preset) => ({ label: preset.label, onSelect: () => ctx.cmd.newDesign(preset) })),
  ...(ctx.designs.length > ctx.openIds.length
    ? [
        sep,
        { kind: "heading" as const, label: "Reopen" },
        ...ctx.designs
          .filter((d) => !ctx.openIds.includes(d.id))
          .map((d) => ({ label: d.name, onSelect: () => ctx.cmd.openDesign(d.id) })),
      ]
    : []),
];

const arrangeItems = (ctx: MenuContext, disabled: boolean): MenuEntry[] => [
  { label: "Bring to front", shortcut: sc("layer.front"), onSelect: () => ctx.cmd.arrange("front"), disabled },
  {
    label: "Bring forward",
    shortcut: sc("layer.forward"),
    onSelect: () => ctx.cmd.reorder(1),
    disabled: disabled || ctx.selectedCount !== 1,
  },
  {
    label: "Send backward",
    shortcut: sc("layer.backward"),
    onSelect: () => ctx.cmd.reorder(-1),
    disabled: disabled || ctx.selectedCount !== 1,
  },
  { label: "Send to back", shortcut: sc("layer.back"), onSelect: () => ctx.cmd.arrange("back"), disabled },
];

const alignItems = (ctx: MenuContext, toLabel: boolean, disabled: boolean): MenuEntry[] => [
  ...ALIGNMENTS.map((a) => ({
    label: a.label,
    disabled,
    onSelect: () => (toLabel ? ctx.cmd.alignToLabel(a.key) : ctx.cmd.align(a.key)),
  })),
  ...(toLabel
    ? []
    : [
        sep,
        ...DISTRIBUTIONS.map((d) => ({
          label: d.label,
          disabled: ctx.selectedCount < 2,
          onSelect: () => ctx.cmd.distribute(d.key),
        })),
      ]),
];

/** Effects work on images and pixel layers. */
/** Photoshop's "New Fill Layer" entries. */
export const fillLayerItems = (cmd: MenuCommands): MenuEntry[] =>
  FILL_DEFS.map((d) => ({ label: `${d.label}…`, onSelect: () => cmd.newAdjustmentLayer(d.kind) }));

/** Photoshop's "New Adjustment Layer" entries, in its groups. */
export const adjustmentLayerItems = (cmd: MenuCommands): MenuEntry[] =>
  ADJUSTMENT_GROUPS.flatMap((group, i) => [
    ...(i > 0 ? [sep] : []),
    ...group.map((d) => ({ label: `${d.label}…`, onSelect: () => cmd.newAdjustmentLayer(d.kind) })),
  ]);

/** Both, as the Layers panel's half-circle button shows them. */
export const fillOrAdjustmentItems = (cmd: MenuCommands): MenuEntry[] => [
  ...fillLayerItems(cmd),
  sep,
  ...adjustmentLayerItems(cmd),
];

const effectItems = (ctx: MenuContext): MenuEntry[] => {
  const layer = ctx.selected && supportsEffects(ctx.selected) && ctx.selectedCount === 1 ? ctx.selected : null;
  const none = !layer;
  return [
    {
      kind: "submenu",
      label: "Add effect",
      disabled: none,
      items: EFFECT_DEFS.map((d) => ({ label: d.label, onSelect: () => ctx.cmd.addEffect(d.kind) })),
    },
    {
      kind: "submenu",
      label: "Quick looks",
      disabled: none,
      items: EFFECT_PRESETS.map((p) => ({ label: p.label, onSelect: () => ctx.cmd.applyEffectPreset(p.key) })),
    },
    { label: "Effects…", onSelect: ctx.cmd.effects, disabled: none },
    { label: "Remove all effects", onSelect: ctx.cmd.clearEffects, disabled: none || !layer?.effects?.length },
  ];
};

/** The Shape tool's shapes; right-click on the tool, or Shift+U to cycle. */
export const shapeItems = (ctx: MenuContext, current: ShapeKind): MenuEntry[] => [
  { kind: "heading", label: "Shapes · Shift+U cycles" },
  ...SHAPES.filter((s) => s.group === "basic").map((s) => ({
    label: s.label,
    checked: current === s.kind,
    onSelect: () => ctx.cmd.setShapeKind(s.kind),
  })),
  { kind: "separator" },
  { kind: "heading", label: "Custom shapes" },
  ...SHAPES.filter((s) => s.group === "custom").map((s) => ({
    label: s.label,
    checked: current === s.kind,
    onSelect: () => ctx.cmd.setShapeKind(s.kind),
  })),
];

/** Layer ▸ Layer Mask. */
const maskItems = (ctx: MenuContext): MenuEntry[] => {
  const { cmd, selected, selectedCount, hasPixelSelection } = ctx;
  const layer = selectedCount === 1 ? selected : null;
  const mask = layer?.mask;
  return [
    { label: "Reveal all", onSelect: () => cmd.addMask("reveal-all"), disabled: !layer },
    { label: "Hide all", onSelect: () => cmd.addMask("hide-all"), disabled: !layer },
    { label: "Reveal selection", onSelect: () => cmd.addMask("reveal-selection"), disabled: !layer || !hasPixelSelection },
    { label: "Hide selection", onSelect: () => cmd.addMask("hide-selection"), disabled: !layer || !hasPixelSelection },
    sep,
    {
      label: "Paint on mask",
      checked: !!layer && ctx.maskTarget === layer.id,
      onSelect: cmd.editMask,
      disabled: !mask,
    },
    { label: mask?.enabled === false ? "Enable" : "Disable", onSelect: cmd.toggleMask, disabled: !mask },
    { label: "Invert mask", onSelect: cmd.invertMask, disabled: !mask },
    { label: "Load as selection", onSelect: cmd.loadLayerMask, disabled: !mask },
    { label: "Apply", onSelect: cmd.applyMask, disabled: !mask || layer?.type !== "raster" },
    { label: "Delete", onSelect: cmd.deleteMask, disabled: !mask, danger: true },
  ];
};

/** Layer ▸ Vector mask. */
export const vectorMaskItems = (ctx: MenuContext): MenuEntry[] => {
  const { cmd } = ctx;
  const layer = ctx.selectedCount === 1 ? ctx.selected : null;
  const vm = layer?.vectorMask;
  return [
    { label: "Reveal all", onSelect: () => cmd.vectorMask("reveal"), disabled: !layer },
    { label: "Hide all", onSelect: () => cmd.vectorMask("hide"), disabled: !layer },
    { label: "Current path", onSelect: () => cmd.vectorMask("path"), disabled: !layer || !ctx.hasActivePath },
    sep,
    { label: vm?.enabled === false ? "Enable" : "Disable", onSelect: cmd.toggleVectorMask, disabled: !vm },
    { label: "Rasterize (into the layer mask)", onSelect: cmd.rasterizeVectorMask, disabled: !vm },
    { label: "Delete", onSelect: cmd.deleteVectorMask, disabled: !vm, danger: true },
  ];
};

/** AI actions on the selected layer's pixels. */
const generativeLayerItems = (ctx: MenuContext): MenuEntry[] => {
  const layer = ctx.selectedCount === 1 && ctx.selected && (ctx.selected.type === "image" || ctx.selected.type === "raster") ? ctx.selected : null;
  return [
    { label: "Remove background", onSelect: ctx.cmd.removeBackground, disabled: !layer || !ctx.aiCan("subject") },
    { label: "Generate similar", onSelect: ctx.cmd.generateSimilar, disabled: !layer || !ctx.aiCan("variations") },
    {
      label: "Generative expand…",
      onSelect: ctx.cmd.generativeExpand,
      disabled: layer?.type !== "image" || (!ctx.aiCan("inpaint") && !ctx.aiCan("remove")),
    },
  ];
};

const imageItems = (ctx: MenuContext): MenuEntry[] => {
  const image = ctx.selected?.type === "image" ? ctx.selected : null;
  const none = !image || ctx.selectedCount !== 1;
  const noSrc = none || !image?.src;
  return [
    { label: "Crop", shortcut: toolShortcut("crop"), onSelect: ctx.cmd.crop, disabled: noSrc },
    { label: "Clear crop", onSelect: ctx.cmd.clearCrop, disabled: none || !isCropped(image?.crop) },
    sep,
    ...effectItems(ctx),
    sep,
    { label: "Flip horizontal", onSelect: () => ctx.cmd.flip("x"), disabled: none, checked: !!image?.flipX },
    { label: "Flip vertical", onSelect: () => ctx.cmd.flip("y"), disabled: none, checked: !!image?.flipY },
    {
      kind: "submenu",
      label: "Fit in box",
      disabled: none,
      items: (
        [
          ["contain", "Contain — show it all"],
          ["cover", "Cover — fill and trim"],
          ["fill", "Stretch"],
        ] as [ImageFit, string][]
      ).map(([fit, label]) => ({ label, checked: image?.fit === fit, onSelect: () => ctx.cmd.setFit(fit) })),
    },
    sep,
    { label: image?.src ? "Replace image…" : "Choose image…", onSelect: ctx.cmd.replaceImage, disabled: none },
    sep,
    ...generativeLayerItems(ctx),
  ];
};

/**
 * Transform commands, as in Photoshop's Edit ▸ Transform: the modes start
 * Free Transform (or switch it), rotations and flips apply straight away.
 */
export const transformItems = (ctx: MenuContext): MenuEntry[] => {
  const { cmd } = ctx;
  const none = ctx.selectedCount === 0 && !ctx.transform;
  const multi = ctx.selectedCount > 1 || ctx.groupSelected;
  return [
    ...TRANSFORM_MODES.filter((m) => m.value !== "free").map((m) => ({
      label: m.label,
      onSelect: () => cmd.transform(m.value),
      checked: ctx.transform ? ctx.transform.mode === m.value : undefined,
      disabled: none || (m.value === "warp" && (ctx.transform ? !ctx.transform.canWarp : multi)),
    })),
    sep,
    { label: "Rotate 180°", onSelect: () => cmd.transformRotate(180), disabled: none },
    { label: "Rotate 90° clockwise", onSelect: () => cmd.transformRotate(90), disabled: none },
    { label: "Rotate 90° counter-clockwise", onSelect: () => cmd.transformRotate(-90), disabled: none },
    sep,
    { label: "Flip horizontal", onSelect: () => cmd.transformFlip("x"), disabled: none },
    { label: "Flip vertical", onSelect: () => cmd.transformFlip("y"), disabled: none },
  ];
};

/** Right-click while Free Transform is running. */
export const buildTransformMenu = (ctx: MenuContext): MenuEntry[] => {
  const { cmd } = ctx;
  const t = ctx.transform;
  if (!t) return [];
  return [
    { kind: "heading", label: "Transform" },
    ...TRANSFORM_MODES.map((m) => ({
      label: m.label,
      onSelect: () => cmd.transform(m.value),
      checked: t.mode === m.value,
      disabled: m.value === "warp" && !t.canWarp,
    })),
    ...(t.mode === "warp"
      ? [
          {
            kind: "submenu" as const,
            label: "Warp style",
            items: WARP_STYLES.map((w) => ({
              label: w.label,
              checked: (t.warpStyle ?? "custom") === w.value,
              onSelect: () => cmd.warpStyle(w.value),
            })),
          },
        ]
      : []),
    sep,
    { label: "Rotate 180°", onSelect: () => cmd.transformRotate(180) },
    { label: "Rotate 90° clockwise", onSelect: () => cmd.transformRotate(90) },
    { label: "Rotate 90° counter-clockwise", onSelect: () => cmd.transformRotate(-90) },
    sep,
    { label: "Flip horizontal", onSelect: () => cmd.transformFlip("x") },
    { label: "Flip vertical", onSelect: () => cmd.transformFlip("y") },
    sep,
    { label: "Reset", onSelect: cmd.resetTransform },
    { label: "Apply", shortcut: "Enter", onSelect: cmd.applyTransform },
    { label: "Cancel", shortcut: "Esc", onSelect: cmd.cancelTransform },
  ];
};

/** The Move tool's layer picker: every layer under the pointer, topmost first. */
export const layerPickerItems = (
  layers: { id: string; name: string }[],
  selectedIds: string[],
  onPick: (id: string) => void
): MenuEntry[] =>
  layers.length === 0
    ? []
    : [
        { kind: "heading", label: "Select layer" },
        ...layers.map((l) => ({
          label: l.name || "Untitled layer",
          checked: selectedIds.includes(l.id),
          onSelect: () => onPick(l.id),
        })),
      ];


/** Layer ▸ Smart Objects. */
export const smartObjectItems = (ctx: MenuContext): MenuEntry[] => {
  const { cmd, selected, selectedCount, groupSelected } = ctx;
  const smart = selectedCount === 1 && selected?.type === "smart" ? selected : null;
  const canConvert = selectedCount > 0 || groupSelected;
  return [
    { label: "Convert to Smart Object", onSelect: cmd.convertToSmartObject, disabled: !canConvert },
    { label: "New Smart Object via Copy", onSelect: cmd.smartObjectViaCopy, disabled: !smart },
    sep,
    { label: "Edit Contents", onSelect: cmd.editContents, disabled: !smart },
    { label: "Replace Contents…", onSelect: cmd.replaceContents, disabled: !smart },
    { label: "Export Contents…", onSelect: cmd.exportContents, disabled: !smart },
    sep,
    {
      label: "Reset Transform",
      onSelect: cmd.resetSmartTransform,
      disabled: !smart || !isSmartTransformed(smart, ctx.smartSource ?? null),
    },
    { label: "Convert to Layers", onSelect: cmd.convertToLayers, disabled: !smart },
    { label: "Rasterize", onSelect: cmd.rasterize, disabled: !smart },
  ];
};

/** Layer ▸ Rasterize: each kind of layer that has no pixels of its own. */
export const rasterizeItems = (ctx: MenuContext): MenuEntry[] => {
  const el = ctx.selectedCount === 1 ? ctx.selected : null;
  const t = el?.type;
  const fill = el?.type === "adjustment" && !isAdjustmentLayer(el);
  return [
    { label: "Type", onSelect: ctx.cmd.rasterize, disabled: t !== "text" && t !== "number" },
    { label: "Shape", onSelect: ctx.cmd.rasterize, disabled: t !== "shape" },
    { label: "Fill Content", onSelect: ctx.cmd.rasterize, disabled: !fill },
    { label: "Smart Object", onSelect: ctx.cmd.rasterize, disabled: t !== "smart" },
    sep,
    {
      label: "Layer",
      onSelect: ctx.cmd.rasterize,
      disabled: !el || !(t === "text" || t === "number" || t === "shape" || t === "smart" || fill),
    },
  ];
};

/** The Filter menu. */
export const filterItems = (ctx: MenuContext): MenuEntry[] => {
  const { cmd } = ctx;
  const el = ctx.selectedCount === 1 ? ctx.selected : null;
  const target = filterTarget(el);
  const none = target === "none";
  const galleryOk = galleryAllowed(colorModeOf(ctx.activeDesign));
  return [
    {
      label: ctx.lastFilter ? `Last Filter (${filterLabel(ctx.lastFilter)})` : "Last Filter",
      shortcut: sc("filter.last"),
      onSelect: cmd.lastFilter,
      disabled: !ctx.lastFilter || none,
    },
    sep,
    {
      label: "Convert for Smart Filters",
      onSelect: cmd.convertForSmartFilters,
      disabled: !el || target === "smart" || none,
    },
    sep,
    {
      label: "Camera Raw Filter…",
      shortcut: sc("filter.cameraRaw"),
      onSelect: () => cmd.filter("cameraRaw"),
      disabled: none,
    },
    sep,
    {
      label: galleryOk ? "Filter Gallery…" : "Filter Gallery… (needs RGB/8)",
      onSelect: () => cmd.filterGallery(),
      disabled: none,
    },
    {
      label: "Liquify…",
      shortcut: sc("filter.liquify"),
      onSelect: () => cmd.filter("liquify"),
      disabled: none,
    },
    {
      label: "Vanishing Point…",
      shortcut: sc("filter.vanishingPoint"),
      onSelect: () => cmd.filter("vanishingPoint"),
      disabled: none,
    },
    sep,
    // Photoshop's folders in its order: the Filter Gallery's six among Blur and Noise, and Other last.
    // Distort is one folder: its own nine filters, then the Filter Gallery's.
    ...[...FILTER_GROUPS.filter((g) => g.group !== "distort").map((g) => ({ ...g, gallery: false })), ...GALLERY_CATEGORIES.map((c) => ({ group: c.category, label: c.label, gallery: true }))]
      .sort((a, b) => Number(a.group === "other") - Number(b.group === "other") || a.label.localeCompare(b.label))
      .flatMap(({ group, label, gallery }): MenuEntry[] =>
        gallery
          ? [
              {
                kind: "submenu",
                label,
                disabled: none,
                items: [
                  ...(group === "distort"
                    ? [
                        ...FILTER_DEFS.filter((d) => d.group === "distort").map((d) => ({
                          label: d.hasDialog ? `${d.label}…` : d.label,
                          onSelect: () => cmd.filter(d.kind),
                        })),
                        sep,
                      ]
                    : []),
                  ...GALLERY_FILTERS.filter((f) => f.category === group).map((f) => ({
                    label: `${f.label}…${galleryOk ? "" : " (needs RGB/8)"}`,
                    onSelect: () => cmd.filterGallery(f.id),
                  })),
                ],
              },
            ]
          : [
              {
                kind: "submenu",
                label,
                disabled: none,
                items: FILTER_DEFS.filter((d) => d.group === group).map((d) => ({
                  label: d.hasDialog ? `${d.label}…` : d.label,
                  onSelect: () => cmd.filter(d.kind),
                })),
              },
              // Filter ▸ Blur Gallery: the on-canvas blurs, each opening the gallery workspace with a pin of its own.
              ...(group === "blur"
                ? [
                    {
                      kind: "submenu" as const,
                      label: "Blur Gallery",
                      disabled: none,
                      items: BLUR_GALLERY_TOOLS.map((t) => ({ label: `${t.label}…`, onSelect: () => cmd.blurGallery(t.tool) })),
                    },
                  ]
                : []),
            ]
      ),
  ];
};

/** Image ▸ Mode: the design's colour model and bit depth. */
export const modeItems = (ctx: MenuContext): MenuEntry[] => {
  const mode = colorModeOf(ctx.activeDesign);
  return [
    ...COLOR_MODELS.map((m) => ({ label: m.label, checked: mode.model === m.model, onSelect: () => ctx.cmd.setColorMode({ ...mode, model: m.model }) })),
    sep,
    ...BIT_DEPTHS.map((b) => ({ label: b.label, checked: mode.depth === b.depth, onSelect: () => ctx.cmd.setColorMode({ ...mode, depth: b.depth }) })),
  ];
};

/** Right-click on a smart filter row (or, with no filter, on the "Smart Filters" row). */
export const buildSmartFilterMenu = (
  actions: {
    blending?: () => void;
    edit?: () => void;
    toggle?: () => void;
    remove?: () => void;
    toggleAll: () => void;
    toggleMask: () => void;
    addMask: () => void;
    deleteMask: () => void;
    invertMask: () => void;
    clear: () => void;
  },
  state: { enabled?: boolean; allEnabled: boolean; hasMask: boolean; maskEnabled: boolean }
): MenuEntry[] => [
  ...(actions.edit
    ? [
        { label: "Edit Smart Filter Blending Options…", onSelect: actions.blending ?? (() => {}) },
        { label: "Edit Smart Filter…", onSelect: actions.edit },
        { label: state.enabled ? "Disable Smart Filter" : "Enable Smart Filter", onSelect: actions.toggle ?? (() => {}) },
        { label: "Delete Smart Filter", onSelect: actions.remove ?? (() => {}), danger: true },
        sep,
      ]
    : [{ label: state.allEnabled ? "Disable Smart Filters" : "Enable Smart Filters", onSelect: actions.toggleAll }, sep]),
  ...(state.hasMask
    ? [
        { label: state.maskEnabled ? "Disable Filter Mask" : "Enable Filter Mask", onSelect: actions.toggleMask },
        { label: "Invert Filter Mask", onSelect: actions.invertMask },
        { label: "Delete Filter Mask", onSelect: actions.deleteMask },
      ]
    : [{ label: "Add Filter Mask (from the selection, if any)", onSelect: actions.addMask }]),
  sep,
  { label: "Clear Smart Filters", onSelect: actions.clear, danger: true },
];

/** The Select menu. */
const selectItems = (ctx: MenuContext): MenuEntry[] => {
  const { cmd, hasPixelSelection } = ctx;
  const layer = ctx.selectedCount === 1 ? ctx.selected : null;
  return [
    { label: "All", shortcut: sc("select.all"), onSelect: cmd.selectAllPixels },
    { label: "Deselect", shortcut: sc("select.deselect"), onSelect: cmd.deselectPixels, disabled: !hasPixelSelection },
    { label: "Reselect", shortcut: sc("select.reselect"), onSelect: cmd.reselect, disabled: !ctx.canReselect },
    { label: "Inverse", shortcut: sc("select.inverse"), onSelect: cmd.inverse },
    sep,
    { kind: "heading", label: "AI" },
    { label: "Subject", onSelect: cmd.selectSubject, disabled: !ctx.aiCan("subject") },
    { label: "Background", onSelect: cmd.selectBackground, disabled: !ctx.aiCan("subject") },
    { label: "Sky", onSelect: cmd.selectSky, disabled: !ctx.aiCan("segment_text") },
    { label: "Objects by description…", onSelect: cmd.selectByDescription, disabled: !ctx.aiCan("segment_text") },
    sep,
    { label: "Select and Mask…", shortcut: sc("select.refine"), onSelect: cmd.selectAndMask, disabled: !hasPixelSelection },
    {
      kind: "submenu",
      label: "Modify",
      disabled: !hasPixelSelection,
      items: [
        { label: "Border…", onSelect: () => cmd.modifySelection("border") },
        { label: "Smooth…", onSelect: () => cmd.modifySelection("smooth") },
        { label: "Expand…", onSelect: () => cmd.modifySelection("expand") },
        { label: "Contract…", onSelect: () => cmd.modifySelection("contract") },
        { label: "Feather…", shortcut: sc("select.feather"), onSelect: () => cmd.modifySelection("feather") },
      ],
    },
    sep,
    { label: "Load from layer pixels", onSelect: cmd.loadLayerPixels, disabled: !layer },
    { label: "Load from layer mask", onSelect: cmd.loadLayerMask, disabled: !layer?.mask },
    { label: "Load from path…", shortcut: sc("select.fromPath"), onSelect: cmd.pathMakeSelection, disabled: !ctx.hasActivePath },
    { label: "Make work path from selection…", onSelect: cmd.makeWorkPath, disabled: !hasPixelSelection },
    sep,
    { kind: "heading", label: "Tools" },
    ...TOOL_FAMILIES.filter((f) => ["marquee", "lasso", "select"].includes(f.id)).flatMap((f) => f.tools).map((id) => {
      const t = TOOLS.find((x) => x.id === id);
      return { label: t?.label ?? id, shortcut: toolShortcut(id), checked: ctx.tool === id, onSelect: () => cmd.setTool(id) };
    }),
  ];
};

/**
 * Window ▸ Workspace, and the menu bar's workspace switcher: the presets and
 * the saved workspaces to switch between, and what can be done with the one in use.
 */
export const workspaceItems = (ctx: Pick<MenuContext, "workspace" | "cmd">): MenuEntry[] => {
  const ws = ctx.workspace;
  const list = allWorkspaces(ws);
  const active = list.find((w) => w.id === ws.activeWorkspace) ?? list[0];
  const saved = list.filter((w) => !w.preset);
  const changed = workspaceModified(ws);
  return [
    ...list
      .filter((w) => w.preset)
      .map((w) => ({ label: w.name, checked: w.id === active.id, onSelect: () => ctx.cmd.switchWorkspace(w.id) })),
    ...(saved.length ? [sep, ...saved.map((w) => ({ label: w.name, checked: w.id === active.id, onSelect: () => ctx.cmd.switchWorkspace(w.id) }))] : []),
    sep,
    { label: `Reset “${active.name}”`, disabled: !changed, onSelect: ctx.cmd.resetLayout },
    ...(active.preset ? [] : [{ label: `Save changes to “${active.name}”`, disabled: !changed, onSelect: ctx.cmd.saveWorkspaceChanges }]),
    { label: "New workspace…", onSelect: ctx.cmd.newWorkspace },
    { label: "Manage workspaces…", disabled: !saved.length, onSelect: ctx.cmd.manageWorkspaces },
  ];
};

/** Which edge the tool strip docks on (Window ▸ Layout ▸ Tools, and right-click on the strip). */
export const toolbarSideItems = (ctx: MenuContext): MenuEntry[] =>
  (["left", "right"] as const).map((side) => ({
    label: `Dock on the ${side}`,
    checked: ctx.workspace.toolbarSide === side,
    onSelect: () => ctx.cmd.setToolbarSide(side),
  }));

/** Wrap or scroll the options bar (Window ▸ Layout, and right-click on the bar). */
export const optionsOverflowItems = (ctx: MenuContext): MenuEntry[] => [
  { label: "Wrap onto more rows", checked: ctx.workspace.optionsBarOverflow === "wrap", onSelect: () => ctx.cmd.setOptionsOverflow("wrap") },
  { label: "Scroll sideways", checked: ctx.workspace.optionsBarOverflow === "scroll", onSelect: () => ctx.cmd.setOptionsOverflow("scroll") },
];

/** Right-click on the tool strip's background. */
export const toolbarStripMenu = (ctx: MenuContext): MenuEntry[] => [
  ...toolbarSideItems(ctx),
  sep,
  { label: "Hide tools", onSelect: () => ctx.cmd.toggleBar("showToolbar") },
  { label: "Distraction-free mode", shortcut: sc("view.focus"), onSelect: ctx.cmd.toggleFocus },
];

/** Right-click on the options bar's background. */
export const optionsBarMenu = (ctx: MenuContext): MenuEntry[] => [
  { kind: "heading", label: "When the options don't fit" },
  ...optionsOverflowItems(ctx),
  sep,
  { label: "Hide tool options bar", onSelect: () => ctx.cmd.toggleBar("showOptionsBar") },
];

export const buildMenuBar = (ctx: MenuContext): MenuDef[] => {
  const { cmd, selected, selectedCount, workspace: ws } = ctx;
  const nothing = selectedCount === 0;
  return [
    {
      label: "File",
      items: [
        { label: "Home", onSelect: cmd.home },
        { label: "New project…", onSelect: cmd.newProject },
        { kind: "submenu", label: "New design", items: ctx.presets.map((p) => ({ label: p.label, onSelect: () => cmd.newDesign(p) })) },
        {
          kind: "submenu",
          label: "Open design",
          items: ctx.designs.map((d) => ({
            label: d.name,
            checked: d.id === ctx.activeDesign.id,
            onSelect: () => cmd.openDesign(d.id),
          })),
        },
        {
          label: "Close tab",
          onSelect: () => cmd.closeTab(ctx.activeDesign.id),
          disabled: ctx.openIds.length <= 1,
        },
        sep,
        { label: "Open project…", onSelect: cmd.openProject },
        { label: "Save project…", shortcut: sc("file.save"), onSelect: cmd.saveProject },
        { label: "Autosave & recovery…", onSelect: cmd.autosave },
        sep,
        { label: "Place Embedded…", onSelect: cmd.placeEmbedded },
        { label: "Import…", shortcut: sc("file.import"), onSelect: cmd.importFile },
        { label: "Export image or PDF…", shortcut: sc("file.export"), onSelect: cmd.exportImage },
        { label: "Export this design…", onSelect: cmd.exportActive },
        { label: "Export all designs…", onSelect: cmd.exportAll },
        sep,
        { label: "Duplicate design", onSelect: cmd.duplicateDesign },
        { label: "Delete design…", onSelect: cmd.deleteDesign, disabled: ctx.designs.length <= 1, danger: true },
        sep,
        { label: "Labels from CSV…", onSelect: cmd.dataMerge },
        { label: "Print…", shortcut: sc("file.print"), onSelect: cmd.print },
      ],
    },
    {
      label: "Edit",
      items: [
        { label: ctx.canUndo && ctx.undoLabel ? `Undo ${ctx.undoLabel}` : "Undo", shortcut: sc("edit.undo"), onSelect: cmd.undo, disabled: !ctx.canUndo },
        { label: ctx.canRedo && ctx.redoLabel ? `Redo ${ctx.redoLabel}` : "Redo", shortcut: sc("edit.redo"), onSelect: cmd.redo, disabled: !ctx.canRedo },
        sep,
        { label: "Duplicate", shortcut: sc("edit.duplicate"), onSelect: cmd.duplicate, disabled: nothing },
        { label: "Delete", shortcut: sc("edit.delete"), onSelect: cmd.deleteSelection, disabled: nothing },
        sep,
        { label: "Select all layers", shortcut: sc("edit.selectAllLayers"), onSelect: cmd.selectAll },
        { label: "Deselect", shortcut: "Esc", onSelect: cmd.deselect, disabled: nothing },
        sep,
        { label: "Find and replace…", shortcut: sc("edit.findReplace"), onSelect: cmd.findReplace },
        sep,
        {
          label: "Free Transform",
          shortcut: sc("edit.transform"),
          onSelect: () => cmd.transform("free"),
          disabled: nothing && !ctx.transform,
          checked: ctx.transform ? ctx.transform.mode === "free" : undefined,
        },
        { kind: "submenu", label: "Transform", items: transformItems(ctx), disabled: nothing && !ctx.transform },
        // As in Photoshop, the two mesh warps sit with the transforms. On a smart object each is a smart filter.
        { label: "Puppet Warp", onSelect: () => cmd.filter("puppetWarp"), disabled: ctx.selectedCount !== 1 || ctx.groupSelected },
        { label: "Perspective Warp", onSelect: () => cmd.filter("perspectiveWarp"), disabled: ctx.selectedCount !== 1 || ctx.groupSelected },
        sep,
        { label: "Fill…", shortcut: sc("edit.fill"), onSelect: () => cmd.fill() },
        { label: "Fill with foreground colour", shortcut: sc("edit.fillForeground"), onSelect: () => cmd.quickFill("foreground") },
        { label: "Fill with background colour", shortcut: sc("edit.fillBackground"), onSelect: () => cmd.quickFill("background") },
        { label: "Content-Aware Fill…", onSelect: () => cmd.fill("content-aware"), disabled: !ctx.hasPixelSelection },
        { label: "Define Pattern…", onSelect: cmd.definePattern },
        sep,
        { kind: "heading", label: "Generative AI" },
        {
          label: "Generative fill…",
          onSelect: cmd.generativeFill,
          disabled: !ctx.hasPixelSelection || (!ctx.aiCan("inpaint") && !ctx.aiCan("remove")),
        },
        {
          label: "Remove selected (no prompt)",
          onSelect: cmd.generativeRemove,
          disabled: !ctx.hasPixelSelection || (!ctx.aiCan("remove") && !ctx.aiCan("inpaint")),
        },
        { label: "Generate image…", onSelect: cmd.generateImage },
        { label: "AI models…", onSelect: cmd.aiModels },
        sep,
        { label: "Clear undo history", onSelect: cmd.clearHistory, disabled: !ctx.canUndo && !ctx.canRedo },
        { label: "Memory & scratch disks…", onSelect: () => cmd.memory("usage") },
        { label: "Preset library…", onSelect: cmd.presetLibrary },
        { label: "Appearance & workspace…", onSelect: cmd.appearance },
      ],
    },
    { label: "Image", items: [{ kind: "submenu", label: "Mode", items: modeItems(ctx) }, sep, ...imageItems(ctx)] },
    {
      label: "Layer",
      items: [
        {
          kind: "submenu",
          label: "New layer",
          items: [
            { label: "Text", shortcut: toolShortcut("text"), onSelect: () => cmd.addLayer("text") },
            { label: "Serial number", shortcut: toolShortcut("number"), onSelect: () => cmd.addLayer("number") },
            { label: "Shape", shortcut: toolShortcut("shape"), onSelect: () => cmd.addLayer("shape") },
            { label: "Pixel layer", onSelect: cmd.newPixelLayer },
            { label: "Image (Place Embedded…)", onSelect: cmd.placeEmbedded },
            sep,
            { label: "Layer via copy", shortcut: sc("layer.viaCopy"), onSelect: cmd.layerViaCopy, disabled: !ctx.hasPixelSelection },
          ],
        },
        { kind: "submenu", label: "New fill layer", items: fillLayerItems(cmd) },
        { kind: "submenu", label: "New adjustment layer", items: adjustmentLayerItems(cmd) },
        { kind: "submenu", label: "Layer mask", items: maskItems(ctx), disabled: selectedCount !== 1 },
        { kind: "submenu", label: "Vector mask", items: vectorMaskItems(ctx), disabled: selectedCount !== 1 },
        { label: "Group layers", shortcut: sc("layer.group"), onSelect: cmd.group, disabled: nothing },
        { label: "Ungroup", shortcut: sc("layer.ungroup"), onSelect: cmd.ungroup, disabled: !ctx.groupSelected },
        sep,
        { kind: "submenu", label: "Smart Objects", items: smartObjectItems(ctx) },
        { kind: "submenu", label: "Linked layers", items: linkedItems(ctx) },
        { kind: "submenu", label: "Rasterize", items: rasterizeItems(ctx), disabled: selectedCount !== 1 },
        sep,
        ...effectItems(ctx),
        { label: "Blending options…", onSelect: () => cmd.blendingOptions(), disabled: selectedCount !== 1 },
        { label: "Layer properties…", onSelect: () => cmd.properties(), disabled: selectedCount !== 1 },
        {
          label: selected?.visible === false ? "Show layer" : "Hide layer",
          onSelect: cmd.toggleVisible,
          disabled: selectedCount !== 1,
        },
        sep,
        { kind: "submenu", label: "Arrange", items: arrangeItems(ctx, nothing), disabled: nothing },
        {
          kind: "submenu",
          label: selectedCount > 1 ? "Align selection" : "Align to label",
          items: alignItems(ctx, false, nothing),
          disabled: nothing,
        },
      ],
    },
    { label: "Select", items: selectItems(ctx) },
    { label: "Filter", items: filterItems(ctx) },
    {
      label: "View",
      items: [
        { label: "Zoom in", shortcut: sc("view.zoomIn"), onSelect: cmd.zoomIn },
        { label: "Zoom out", shortcut: sc("view.zoomOut"), onSelect: cmd.zoomOut },
        { label: "Fit on screen", shortcut: sc("view.fit"), checked: ctx.zoomIsFit, onSelect: cmd.fit },
        { label: "Actual size", shortcut: sc("view.actualSize"), onSelect: cmd.actualSize },
        {
          kind: "submenu",
          label: "Zoom to",
          items: ZOOM_PRESETS.map((pct) => ({
            label: `${pct}%`,
            checked: !ctx.zoomIsFit && ctx.zoomPercent === pct,
            onSelect: () => cmd.zoomTo(pct),
          })),
        },
        {
          label: "Navigator",
          checked: ws.panels.navigator.visible && !ws.focusMode,
          onSelect: () => cmd.togglePanel("navigator"),
        },
        sep,
        { label: "Grid", shortcut: sc("view.grid"), checked: ctx.showGrid, onSelect: cmd.toggleGrid },
        { label: "Snap to grid", checked: ctx.snap, onSelect: cmd.toggleSnap },
        sep,
        ...guideToggleItems(ctx),
        { kind: "submenu", label: "Guides", items: guideItems(ctx) },
        {
          kind: "submenu",
          label: "Ruler units",
          items: [
            { label: "Millimetres", checked: ctx.activeDesign.unit === "mm", onSelect: () => cmd.setRulerUnit("mm") },
            { label: "Centimetres", checked: ctx.activeDesign.unit === "cm", onSelect: () => cmd.setRulerUnit("cm") },
          ],
        },
        sep,
        { label: "Distraction-free mode", shortcut: sc("view.focus"), checked: ws.focusMode, onSelect: cmd.toggleFocus },
      ],
    },
    {
      label: "Window",
      items: [
        { kind: "submenu", label: "Workspace", items: workspaceItems(ctx) },
        sep,
        { kind: "heading", label: "Panels" },
        ...(Object.keys(PANEL_TITLES) as PanelId[]).map((id) => ({
          label: PANEL_TITLES[id],
          checked: ws.panels[id].visible && !ws.focusMode,
          onSelect: () => cmd.togglePanel(id),
        })),
        sep,
        { kind: "heading", label: "Bars" },
        { label: "Tools", checked: ws.showToolbar, onSelect: () => cmd.toggleBar("showToolbar") },
        { label: "Tool options", checked: ws.showOptionsBar, onSelect: () => cmd.toggleBar("showOptionsBar") },
        { label: "Document tabs", checked: ws.showTabs, onSelect: () => cmd.toggleBar("showTabs") },
        { label: "Status bar", checked: ws.showStatusBar, onSelect: () => cmd.toggleBar("showStatusBar") },
        sep,
        { kind: "heading", label: "Layout" },
        { kind: "submenu", label: "Tools", items: toolbarSideItems(ctx) },
        { kind: "submenu", label: "Tool options that don't fit", items: optionsOverflowItems(ctx) },
        {
          label: "Fold docks in narrow windows",
          checked: ws.autoCompact,
          onSelect: cmd.toggleAutoCompact,
        },
        { label: "Distraction-free mode", shortcut: sc("view.focus"), checked: ws.focusMode, onSelect: cmd.toggleFocus },
        sep,
        // Resetting the panels is Workspace ▸ Reset “…” (above); the full reset, appearance and all, is in this dialog.
        { label: "Appearance & workspace…", onSelect: cmd.appearance },
      ],
    },
    {
      label: "Help",
      items: [
        { label: "Keyboard shortcuts", shortcut: sc("help.shortcuts"), onSelect: cmd.shortcuts },
        { label: "Reduce memory use…", onSelect: () => cmd.memory("tips") },
        sep,
        { kind: "heading", label: "Tools" },
        ...TOOLS.map((t) => ({
          label: `${t.label} tool`,
          shortcut: toolShortcut(t.id),
          checked: ctx.tool === t.id,
          onSelect: () => cmd.setTool(t.id),
        })),
      ],
    },
  ];
};

/** Right-click on one or more layers. */
/** Colour labels for the selected rows of the Layers panel, as Photoshop's layer colours. */
export const colorTagItems = (ctx: MenuContext): MenuEntry[] => {
  const id = ctx.selectedCount === 1 ? ctx.selectedIds[0] : undefined;
  const one = id
    ? (ctx.activeDesign.elements.find((e) => e.id === id) ?? ctx.activeDesign.groups?.find((g) => g.id === id))?.colorTag
    : undefined;
  return [
    { label: "No colour", checked: ctx.selectedCount === 1 && !one, onSelect: () => ctx.cmd.setColorTag(null) },
    sep,
    ...COLOR_TAGS.map((c) => ({ label: c.label, checked: one === c.tag, onSelect: () => ctx.cmd.setColorTag(c.tag) })),
  ];
};

export const buildLayerMenu = (ctx: MenuContext): MenuEntry[] => {
  const { cmd, selected, selectedCount, groupSelected } = ctx;
  if (!selected && !groupSelected) return [];
  const multi = selectedCount > 1;
  const typeItems: MenuEntry[] = [];
  if (!multi && selected) {
    if (selected.type === "text") {
      typeItems.push(
        { label: "Edit text…", onSelect: () => cmd.properties("text") },
        { label: "Character…", onSelect: () => cmd.properties("character") },
        { label: "Paragraph…", onSelect: () => cmd.properties("paragraph") },
        sep
      );
    } else if (selected.type === "number") {
      typeItems.push(
        { label: "Numbering…", onSelect: () => cmd.properties("numbering") },
        { label: "Character…", onSelect: () => cmd.properties("character") },
        sep
      );
    } else if (selected.type === "shape") {
      typeItems.push(
        { label: "Shape…", onSelect: () => cmd.properties("shape") },
        { label: "Fill…", onSelect: () => cmd.properties("fill") },
        { label: "Stroke…", onSelect: () => cmd.properties("border") },
        sep
      );
    } else if (selected.type === "image") {
      typeItems.push({ kind: "submenu", label: "Image", items: imageItems(ctx) }, sep);
    } else if (selected.type === "raster") {
      typeItems.push(...effectItems(ctx), sep, ...generativeLayerItems(ctx), sep);
    } else if (selected.type === "smart") {
      typeItems.push(
        { label: "Edit Contents", onSelect: cmd.editContents },
        { label: "New Smart Object via Copy", onSelect: cmd.smartObjectViaCopy },
        { label: "Replace Contents…", onSelect: cmd.replaceContents },
        { label: "Export Contents…", onSelect: cmd.exportContents },
        {
          label: "Reset Transform",
          onSelect: cmd.resetSmartTransform,
          disabled: !isSmartTransformed(selected, ctx.smartSource ?? null),
        },
        { label: "Convert to Layers", onSelect: cmd.convertToLayers },
        { label: "Rasterize Layer", onSelect: cmd.rasterize },
        { kind: "submenu", label: "Filter", items: filterItems(ctx) },
        sep
      );
    } else if (selected.type === "adjustment") {
      typeItems.push(
        { label: "Edit adjustment…", onSelect: () => cmd.properties("adjustment") },
        ...(isAdjustmentLayer(selected)
          ? [{ label: "Clip to layer below", checked: !!selected.clip, onSelect: () => cmd.toggleClip() }]
          : []),
        sep
      );
    }
    const kindOfLayer = selected.type;
    const fillLayer = selected.type === "adjustment" && !isAdjustmentLayer(selected);
    if (kindOfLayer === "text" || kindOfLayer === "number" || kindOfLayer === "shape" || fillLayer) {
      typeItems.push({
        label: kindOfLayer === "shape" ? "Rasterize Shape" : fillLayer ? "Rasterize Fill" : "Rasterize Type",
        onSelect: cmd.rasterize,
      });
    }
    if (selected.type === "image" || selected.type === "raster") {
      typeItems.push({ kind: "submenu", label: "Filter", items: filterItems(ctx) });
    }
    typeItems.push(
      { label: "Blending options…", onSelect: () => cmd.blendingOptions() },
      { kind: "submenu", label: "Layer mask", items: maskItems(ctx) },
      { kind: "submenu", label: "Vector mask", items: vectorMaskItems(ctx) },
      sep
    );
  }
  const visibleLabel = groupSelected ? "Show / hide group" : selected?.visible ? "Hide layer" : "Show layer";
  return [
    ...(multi ? [{ kind: "heading" as const, label: `${selectedCount} items` }] : []),
    ...typeItems,
    ...(!multi
      ? [
          {
            label: groupSelected ? "Group properties…" : "Layer properties…",
            onSelect: () => cmd.properties(groupSelected ? "group" : "layer"),
          },
        ]
      : []),
    { label: "Duplicate", shortcut: sc("edit.duplicate"), onSelect: cmd.duplicate },
    { label: "Delete", shortcut: sc("edit.delete"), onSelect: cmd.deleteSelection, danger: true },
    ...(!multi ? [{ label: visibleLabel, onSelect: cmd.toggleVisible }] : []),
    { kind: "submenu", label: "Colour", items: colorTagItems(ctx) },
    sep,
    { label: "Free Transform", shortcut: sc("edit.transform"), onSelect: () => cmd.transform("free") },
    { kind: "submenu", label: "Transform", items: transformItems(ctx) },
    ...(!multi && !groupSelected
      ? [
          { label: "Puppet Warp", onSelect: () => cmd.filter("puppetWarp") },
          { label: "Perspective Warp", onSelect: () => cmd.filter("perspectiveWarp") },
        ]
      : []),
    sep,
    { label: "Group layers", shortcut: sc("layer.group"), onSelect: cmd.group },
    ...(groupSelected ? [{ label: "Ungroup", shortcut: sc("layer.ungroup"), onSelect: cmd.ungroup }] : []),
    ...(selected?.type === "smart" && !multi ? [] : [{ label: "Convert to Smart Object", onSelect: cmd.convertToSmartObject }]),
    { kind: "submenu" as const, label: "Linked layers", items: linkedItems(ctx) },
    sep,
    { kind: "submenu", label: "Arrange", items: arrangeItems(ctx, false) },
    ...(multi
      ? [{ kind: "submenu" as const, label: "Align selection", items: alignItems(ctx, false, false) }]
      : []),
    { kind: "submenu", label: "Align to label", items: alignItems(ctx, true, false) },
  ];
};

/** Layer ▸ Linked layers: the same layer on several designs, kept in step. */
const linkedItems = (ctx: MenuContext): MenuEntry[] => {
  const { cmd, link } = ctx;
  const none = ctx.selectedCount === 0;
  const can = !!link?.otherDesigns;
  return [
    { label: "Link with the same layer on other designs", onSelect: () => cmd.linkMatching(false), disabled: none || !can },
    { label: "Link every layer with its match on other designs", onSelect: () => cmd.linkMatching(true), disabled: !can },
    { label: "Unlink", onSelect: cmd.unlinkLayers, disabled: !link?.selectedLinked },
    sep,
    { label: "Next linked layer", shortcut: sc("layer.nextLinked"), onSelect: () => cmd.stepLinked(1), disabled: !link?.selectedLinked },
    { label: "Previous linked layer", shortcut: sc("layer.prevLinked"), onSelect: () => cmd.stepLinked(-1), disabled: !link?.selectedLinked },
    sep,
    { label: "Sync edits to linked layers", checked: !!link?.sync, onSelect: () => cmd.setLinkSync({ sync: !link?.sync }) },
    { label: "Sync position and size too", checked: !!link?.geometry, onSelect: () => cmd.setLinkSync({ geometry: !link?.geometry }), disabled: !link?.sync },
  ];
};

/** Right-click on an effect row in the Layers panel. */
export const buildEffectMenu = (
  actions: { toggle: () => void; duplicate: () => void; remove: () => void; open: () => void },
  enabled: boolean
): MenuEntry[] => [
  { label: enabled ? "Turn effect off" : "Turn effect on", onSelect: actions.toggle },
  { label: "Duplicate effect", onSelect: actions.duplicate },
  { label: "Delete effect", onSelect: actions.remove, danger: true },
  { kind: "separator" },
  { label: "Edit in Properties…", onSelect: actions.open },
];

/** Right-click on empty canvas. */
export const buildCanvasMenu = (ctx: MenuContext): MenuEntry[] => {
  const { cmd } = ctx;
  const selectionMenu: MenuEntry[] = ctx.hasPixelSelection
    ? [
        { label: "Deselect", onSelect: cmd.deselectPixels },
        { label: "Select inverse", onSelect: cmd.inverse },
        { label: "Select and Mask…", onSelect: cmd.selectAndMask },
        { label: "Feather…", onSelect: () => cmd.modifySelection("feather") },
        { label: "Layer via copy", onSelect: cmd.layerViaCopy },
        { label: "Fill…", onSelect: () => cmd.fill() },
        { label: "Content-Aware Fill…", onSelect: () => cmd.fill("content-aware") },
        { label: "Define Pattern…", onSelect: cmd.definePattern },
        { label: "Generative fill…", onSelect: cmd.generativeFill, disabled: !ctx.aiCan("inpaint") && !ctx.aiCan("remove") },
        { label: "Remove", onSelect: cmd.generativeRemove, disabled: !ctx.aiCan("remove") && !ctx.aiCan("inpaint") },
        sep,
      ]
    : [];
  return [
    ...selectionMenu,
    { label: "Place Embedded…", onSelect: cmd.placeEmbedded },
    {
      kind: "submenu",
      label: "New layer",
      items: [
        { label: "Text", onSelect: () => cmd.addLayer("text") },
        { label: "Serial number", onSelect: () => cmd.addLayer("number") },
        { label: "Shape", onSelect: () => cmd.addLayer("shape") },
        { label: "Pixel layer", onSelect: cmd.newPixelLayer },
      ],
    },
    { kind: "submenu", label: "New fill or adjustment layer", items: fillOrAdjustmentItems(cmd) },
    sep,
    { label: "Select all layers", shortcut: sc("edit.selectAllLayers"), onSelect: cmd.selectAll },
    { label: "Undo", shortcut: sc("edit.undo"), onSelect: cmd.undo, disabled: !ctx.canUndo },
    sep,
    { label: "Fit on screen", shortcut: sc("view.fit"), onSelect: cmd.fit },
    { label: "Actual size", shortcut: sc("view.actualSize"), onSelect: cmd.actualSize },
    { label: "Grid", shortcut: sc("view.grid"), checked: ctx.showGrid, onSelect: cmd.toggleGrid },
    { label: "Snap to grid", checked: ctx.snap, onSelect: cmd.toggleSnap },
    { label: "Rulers", shortcut: sc("view.rulers"), checked: ctx.workspace.guides.showRulers, onSelect: cmd.toggleRulers },
    { kind: "submenu", label: "Guides", items: [...guideToggleItems(ctx).slice(1), sep, ...guideItems(ctx)] },
    sep,
    { label: "Label properties…", onSelect: () => cmd.properties("document") },
  ];
};

/** Right-click on a tool button. */
export const buildToolMenu = (ctx: MenuContext, tool: ToolId, resetDefaults: () => void): MenuEntry[] => {
  const def = TOOLS.find((t) => t.id === tool);
  const hasDefaults = tool === "text" || tool === "number" || tool === "shape" || tool === "brush";
  const family = TOOL_FAMILIES.find((f) => f.tools.includes(tool));
  if (family) {
    return [
      {
        kind: "heading",
        label: sc(`toolCycle.${family.id}`) ? `${family.label} · ${sc(`toolCycle.${family.id}`)} cycles` : family.label,
      },
      ...family.tools.map((id) => {
        const t = TOOLS.find((x) => x.id === id);
        return { label: t?.label ?? id, shortcut: toolShortcut(id), checked: ctx.tool === id, onSelect: () => ctx.cmd.setTool(id) };
      }),
      sep,
      { label: "Show tool options bar", checked: ctx.workspace.showOptionsBar, onSelect: () => ctx.cmd.toggleBar("showOptionsBar") },
    ];
  }
  return [
    { kind: "heading", label: toolShortcut(tool) ? `${def?.label ?? ""} tool · ${toolShortcut(tool)}` : `${def?.label ?? ""} tool` },
    { label: "Use this tool", onSelect: () => ctx.cmd.setTool(tool), checked: ctx.tool === tool },
    ...(hasDefaults ? [{ label: "Reset tool defaults", onSelect: resetDefaults }] : []),
    sep,
    { label: "Show tool options bar", checked: ctx.workspace.showOptionsBar, onSelect: () => ctx.cmd.toggleBar("showOptionsBar") },
    { label: "Keyboard shortcuts…", onSelect: ctx.cmd.shortcuts },
  ];
};

/** Right-click on a layer's mask thumbnail. */
export const buildMaskMenu = (ctx: MenuContext): MenuEntry[] => [
  { kind: "heading", label: "Layer mask" },
  ...maskItems(ctx).filter((item) => !("label" in item) || !["Reveal all", "Hide all"].includes(item.label)),
];
