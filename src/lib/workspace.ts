import type { FillSettings } from "./fill/settings";
import { DEFAULT_FILL, normalizeFill } from "./fill/settings";
import { useCallback, useEffect, useState } from "react";
import type { Border, BorderStyle, PathOp, ShapeKind, Typography } from "../types";
import type { BrushSettings } from "./brush";
import { BLEND_MODES, BRUSH_MAX, BRUSH_MIN, BRUSH_TIPS, DEFAULT_BRUSH } from "./brush";
import type { CloneSettings, HealSettings } from "./retouch/settings";
import { DEFAULT_CLONE, DEFAULT_HEAL, normalizeClone, normalizeHeal } from "./retouch/settings";
import { DEFAULT_INNER_RADIUS, DEFAULT_SIDES, SHAPE_KINDS } from "./shapes";
import { asBoolean, asEnum, asNumber, asString, isRecord } from "./sanitize";
import { TEXT_TRANSFORMS, TYPE_LIMITS, typographyExtras } from "./typography";
import type { SelectionMode } from "./selection/mask";
import type { Capability } from "./ai/types";
import { CAPABILITIES } from "./ai/types";
import { DEFAULT_ENDPOINT } from "./ai/http";
import { BROWSER_DISK } from "./scratch/store";
import type { GuidePrefs } from "./guides";
import { DEFAULT_GUIDE_PREFS, normalizeGuidePrefs } from "./guides";

/**
 * The editor's own layout and preferences — which panels are open, where
 * they are docked, tool defaults. Kept apart from label designs, like the
 * theme, so importing a design never rearranges someone's workspace.
 */
export const WORKSPACE_KEY = "label-number-generator:workspace:v1";

export type PanelId = "layers" | "properties" | "brush" | "fonts" | "print" | "ai" | "paths" | "history" | "character" | "navigator" | "actions";
export type DockSide = "left" | "right";

export const PANEL_TITLES: Record<PanelId, string> = {
  layers: "Layers",
  properties: "Properties",
  brush: "Brush settings",
  fonts: "Fonts",
  print: "Print run",
  ai: "Generative AI",
  paths: "Paths",
  history: "History",
  character: "Character",
  navigator: "Navigator",
  actions: "Actions",
};

/**
 * Where a panel lives: in a dock column, as an icon in the strip beside the
 * canvas (click it and the panel flies out), or floating free over the editor.
 */
export type PanelPlacement = "dock" | "icon" | "float";

/** A floating panel's box, in px from the window's top-left. Height 0 = as tall as its content. */
export interface FloatRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PanelPrefs {
  visible: boolean;
  collapsed: boolean;
  /** The side it docks (or sits as an icon) on; remembered while it floats. */
  dock: DockSide;
  placement: PanelPlacement;
  /** Where it floats; remembered while it is docked. */
  float: FloatRect;
  /**
   * The tab group it is stacked in, or null on its own. Panels sharing a group
   * are drawn as one panel with a tab each, wherever the group's first open
   * member is (see `resolveGroups`). Kept while the panel is closed, so it
   * comes back as a tab.
   */
  group: string | null;
}

export const FLOAT_MIN_WIDTH = 200;
export const FLOAT_MAX_WIDTH = 720;
export const FLOAT_MIN_HEIGHT = 120;

export type ThumbSize = "none" | "small" | "medium" | "large";
/** Thumbnail edge, px. */
export const THUMB_PX: Record<ThumbSize, number> = { none: 0, small: 26, medium: 38, large: 60 };
export type ThumbBackground = "checker" | "light" | "dark" | "custom";

/** Layers panel options (Photoshop's Panel Options). */
export interface LayersPanelPrefs {
  thumbSize: ThumbSize;
  /** Thumbnails show just the layer, or the layer where it sits on the whole label. */
  thumbContent: "layer" | "document";
  /** What shows behind a thumbnail's transparent parts. */
  thumbBackground: ThumbBackground;
  /** The colour used when `thumbBackground` is "custom". */
  thumbColor: string;
  /** Blend mode and opacity on every layer's row. */
  showBlending: boolean;
}

export const DEFAULT_LAYERS_PANEL: LayersPanelPrefs = {
  thumbSize: "medium",
  thumbContent: "layer",
  thumbBackground: "checker",
  thumbColor: "#7f8a99",
  showBlending: true,
};

export type CanvasBackdrop = "default" | "light" | "dark" | "checker";
export type Corners = "sharp" | "default" | "round";

/**
 * How the Type tool styles new text. The first five are always set; the rest
 * are whatever the Character panel was left on with no type layer selected.
 */
export type TextToolDefaults = Pick<Typography, "fontFamily" | "fontSize" | "fontWeight" | "color" | "align"> &
  Partial<Omit<Typography, "verticalAlign">>;

export interface ToolDefaults {
  text: TextToolDefaults;
  number: { prefix: string; padTo: number; fontSize: number; color: string };
  shape: {
    kind: ShapeKind;
    sides: number;
    innerRadius: number;
    fill: string;
    border: Pick<Border, "style" | "width" | "color" | "radius">;
  };
  brush: BrushSettings;
  /** Clone Stamp: its own mode, Aligned, Sample and the Clone Source options. Size, hardness, opacity and flow are the brush's. */
  clone: CloneSettings;
  /** Spot Healing Brush: mode, type, Sample All Layers, Diffusion. The tip is the brush's. */
  heal: HealSettings;
  select: SelectToolDefaults;
  pen: PenToolDefaults;
  /** Edit ▸ Fill, the quick-fill keys, Fill Path and the Paint Bucket share these. */
  fill: FillSettings;
}

/** Options shared by the Pen tools (Pen, Freeform, Content-Aware Tracing, Curvature). */
export interface PenToolDefaults {
  /** Shape: each new path is a vector shape layer (fill and stroke from the Shape tool). Path: a path in the Paths panel. */
  mode: "shape" | "path";
  /**
   * How new components combine with the path's others. "new" (New Layer)
   * gives each shape drawn in Shape mode a layer of its own; in Path mode
   * it combines.
   */
  op: PathOp | "new";
  /** Pen: preview the next segment as the pointer moves. */
  rubberBand: boolean;
  /** Pen: over a segment, a click adds an anchor; over an anchor, deletes it. */
  autoAddDelete: boolean;
  /** Freeform: how closely the fitted curves follow the drag, in screen px (0.5–10). */
  curveFit: number;
  /** Freeform: snap to edges in the picture. */
  magnetic: boolean;
  /** Magnetic: how far from the pointer edges are looked for, screen px (1–256). */
  width: number;
  /** Magnetic: the weakest edge it snaps to, % (1–100). */
  contrast: number;
  /** Magnetic: how often anchors are set, 0–100. */
  frequency: number;
  /** Content-Aware Tracing: how faint an edge it still follows, % (0–100). */
  detail: number;
  /** Content-Aware Tracing: how closely the traced path follows the edge. */
  traceMode: "detailed" | "normal" | "simplified";
}

/** Options shared by the selection tools and the Remove tool. */
export interface SelectToolDefaults {
  /** What a plain drag/click does; Shift / Alt override it per gesture. */
  mode: SelectionMode;
  /** Marquee and lasso feather, mm. */
  feather: number;
  antiAlias: boolean;
  /** Magic wand tolerance, 0–255. */
  tolerance: number;
  contiguous: boolean;
  /** Analyse every visible layer rather than just the selected one. */
  sampleAll: boolean;
  /** Quick selection brush diameter, mm. */
  size: number;
  /** Quick selection sends its strokes to the AI segmenter when available. */
  aiAssist: boolean;
  /** Remove tool brush diameter, mm. */
  removeSize: number;
}

/** The local AI server and which of its models to use. */
export interface AiPrefs {
  endpoint: string;
  /** Model per capability; missing = the server's default. */
  models: Partial<Record<Capability, string>>;
  /** Results per generative request (Photoshop shows three). */
  count: number;
  /** Things to keep out of generated images. */
  negativePrompt: string;
}

/**
 * Scratch disks: where old undo steps go to free memory. "browser" is this
 * browser's own storage; anything else is a folder on a drive of this
 * computer, reached through the local AI server.
 */
export interface ScratchPrefs {
  /** Disks in use, in the order they fill up. Empty = keep everything in memory. */
  disks: string[];
  /** Folders added by hand (full paths on the AI server's computer). */
  custom: string[];
  /** A disk counts as full when its free space would drop below this many GB. */
  reserveGb: number;
  /** Undo steps always kept in memory; older ones move to the scratch disks. */
  keepRecent: number;
}

/** Autosave and recovery (File ▸ Autosave & recovery…). */
export interface AutosavePrefs {
  /** Save the project by itself, shortly after every change. */
  enabled: boolean;
  /** At start-up, bring back the newest autosave when it is ahead of what the editor opened with. */
  recover: boolean;
  /** Keep an earlier version at least this many minutes apart. */
  everyMinutes: number;
  /** Earlier versions kept, besides the newest. */
  keep: number;
}

export const AUTOSAVE_MINUTES = [1, 5, 10, 30] as const;
export const AUTOSAVE_KEEP = [5, 10, 20] as const;
export const DEFAULT_AUTOSAVE: AutosavePrefs = { enabled: true, recover: true, everyMinutes: 5, keep: 10 };

export const normalizeAutosave = (value: unknown): AutosavePrefs => {
  if (!isRecord(value)) return { ...DEFAULT_AUTOSAVE };
  const pick = (v: unknown, allowed: readonly number[], fallback: number) => (allowed.includes(v as number) ? (v as number) : fallback);
  return {
    enabled: asBoolean(value.enabled, DEFAULT_AUTOSAVE.enabled),
    recover: asBoolean(value.recover, DEFAULT_AUTOSAVE.recover),
    everyMinutes: pick(value.everyMinutes, AUTOSAVE_MINUTES, DEFAULT_AUTOSAVE.everyMinutes),
    keep: pick(value.keep, AUTOSAVE_KEEP, DEFAULT_AUTOSAVE.keep),
  };
};

export const DEFAULT_SCRATCH: ScratchPrefs = { disks: [BROWSER_DISK], custom: [], reserveGb: 1, keepRecent: 10 };
export const MAX_SCRATCH_DISKS = 16;

/** Move tool options, as in Photoshop's options bar. */
export interface MoveToolPrefs {
  /** Clicking the canvas picks the layer under the pointer. Off: clicks never change the selection. */
  autoSelect: boolean;
  /** What auto-select picks: the layer itself, or its outermost group. */
  autoSelectTarget: "layer" | "group";
  /** Outline and handles around the selected layers. Free Transform always shows its own. */
  showTransformControls: boolean;
}

export const DEFAULT_MOVE_TOOL: MoveToolPrefs = {
  autoSelect: true,
  autoSelectTarget: "layer",
  showTransformControls: true,
};

export interface WorkspacePrefs {
  panels: Record<PanelId, PanelPrefs>;
  /** Top-to-bottom order of panels within whichever dock they sit in. */
  panelOrder: PanelId[];
  /** The tab shown in each tab group (by group id). Missing: its first open member. */
  activeTabs: Record<string, PanelId>;
  /** The icon-strip panel that is flown out, if any. */
  flyout: PanelId | null;
  layersPanel: LayersPanelPrefs;
  dockWidth: Record<DockSide, number>;
  showToolbar: boolean;
  showOptionsBar: boolean;
  showTabs: boolean;
  showStatusBar: boolean;
  /** Which edge of the window the tool strip sits on. */
  toolbarSide: DockSide;
  /** When the tool options don't fit one row: wrap onto more rows, or scroll sideways. */
  optionsBarOverflow: OptionsBarOverflow;
  /**
   * Fold docks to their icon strips while the window is too narrow for them
   * and a usable canvas. Only what is drawn changes: widen the window and
   * they are back, as they were.
   */
  autoCompact: boolean;
  /**
   * Distraction-free: the menu bar, tool strip, options bar, tabs, status bar
   * and every panel tucked away, so only the canvas shows. It hides; it never
   * rearranges, so turning it off brings each thing back where it was. Not
   * kept across a reload — an editor that opens with no menus is a puzzle.
   */
  focusMode: boolean;
  canvasBackdrop: CanvasBackdrop;
  corners: Corners;
  /** Designs shown as tabs. Closing a tab never deletes the design. */
  openDesignIds: string[];
  /** Last properties category used for each kind of selection. */
  propertiesTab: Record<string, string>;
  /** Align against the other selected layers, or against the label. */
  alignTarget: "selection" | "canvas";
  toolDefaults: ToolDefaults;
  ai: AiPrefs;
  moveTool: MoveToolPrefs;
  scratch: ScratchPrefs;
  autosave: AutosavePrefs;
  /** Rulers and guides: visibility, lock, snapping and look. */
  guides: GuidePrefs;
  /** Panel arrangements saved under a name (Window ▸ Workspace). The presets are built in, not stored. */
  workspaces: SavedWorkspace[];
  /** The workspace last picked or saved: a preset's id or a saved one's. */
  activeWorkspace: string;
}

/**
 * What a workspace remembers: where every panel is and how the bars are
 * set — not tool settings, preferences or anything about the designs.
 */
export type PanelLayout = Pick<
  WorkspacePrefs,
  "panels" | "panelOrder" | "activeTabs" | "dockWidth" | "showToolbar" | "showOptionsBar" | "showTabs" | "showStatusBar" | "toolbarSide"
>;

export const LAYOUT_KEYS = ["panels", "panelOrder", "activeTabs", "dockWidth", "showToolbar", "showOptionsBar", "showTabs", "showStatusBar", "toolbarSide"] as const;

export interface SavedWorkspace {
  id: string;
  name: string;
  layout: PanelLayout;
}

/** Saved workspaces, at most. */
export const MAX_WORKSPACES = 30;
export const WORKSPACE_NAME_MAX = 40;
/** The preset the editor starts in. */
export const DEFAULT_WORKSPACE_ID = "essentials";

export type OptionsBarOverflow = "wrap" | "scroll";

export const DOCK_MIN = 200;
export const DOCK_MAX = 520;

export const DEFAULT_TOOL_DEFAULTS: ToolDefaults = {
  text: {
    fontFamily: "Arial, Helvetica, sans-serif",
    fontSize: 10,
    fontWeight: 400,
    color: "#000000",
    align: "center",
  },
  number: { prefix: "", padTo: 3, fontSize: 9, color: "#000000" },
  shape: {
    kind: "rectangle",
    sides: DEFAULT_SIDES,
    innerRadius: DEFAULT_INNER_RADIUS,
    fill: "#e5e7eb",
    border: { style: "none", width: 0.3, color: "#000000", radius: 0 },
  },
  brush: { ...DEFAULT_BRUSH },
  clone: { ...DEFAULT_CLONE },
  heal: { ...DEFAULT_HEAL },
  select: {
    mode: "new",
    feather: 0,
    antiAlias: true,
    tolerance: 32,
    contiguous: true,
    sampleAll: true,
    size: 4,
    aiAssist: true,
    removeSize: 4,
  },
  pen: {
    mode: "path",
    op: "new",
    rubberBand: true,
    autoAddDelete: true,
    curveFit: 2,
    magnetic: false,
    width: 10,
    contrast: 10,
    frequency: 57,
    detail: 50,
    traceMode: "normal",
  },
  fill: DEFAULT_FILL,
};

export const DEFAULT_AI: AiPrefs = {
  endpoint: DEFAULT_ENDPOINT,
  models: {},
  count: 3,
  negativePrompt: "",
};

export const PANEL_IDS: PanelId[] = ["layers", "properties", "brush", "fonts", "print", "ai", "paths", "history", "character", "navigator", "actions"];

/** Where a panel first floats: each a step down and right of the last, so none hides another. */
const defaultFloat = (id: PanelId): FloatRect => {
  const i = PANEL_IDS.indexOf(id);
  return { x: 340 + i * 28, y: 110 + i * 28, width: 280, height: 0 };
};

const docked = (id: PanelId, dock: DockSide, visible = true, collapsed = false): PanelPrefs => ({
  visible,
  collapsed,
  dock,
  placement: "dock",
  float: defaultFloat(id),
  group: null,
});

export const defaultWorkspace = (): WorkspacePrefs => ({
  panels: {
    layers: docked("layers", "left"),
    fonts: docked("fonts", "left", true, true),
    properties: docked("properties", "right"),
    // Opened from the brush options bar ("Brush settings…").
    brush: docked("brush", "right", false),
    print: docked("print", "right"),
    ai: docked("ai", "right", true, true),
    // Window ▸ Paths; it also opens the first time a pen tool is picked.
    paths: docked("paths", "left", false),
    // Window ▸ History: every undo step; click one to go back to it.
    history: docked("history", "right", true, true),
    // Window ▸ Character: character and paragraph settings for type layers
    // (and, with none selected, for the next one the Type tool makes).
    character: docked("character", "right", true, true),
    // Window ▸ Navigator: the whole label in miniature, to pan and zoom from.
    navigator: docked("navigator", "right"),
    // Window ▸ Actions: record steps, and play them back on any document.
    actions: docked("actions", "right", false),
  },
  panelOrder: ["layers", "paths", "fonts", "navigator", "history", "properties", "character", "ai", "brush", "print", "actions"],
  activeTabs: {},
  flyout: null,
  layersPanel: { ...DEFAULT_LAYERS_PANEL },
  dockWidth: { left: 272, right: 304 },
  showToolbar: true,
  showOptionsBar: true,
  showTabs: true,
  showStatusBar: true,
  toolbarSide: "left",
  optionsBarOverflow: "wrap",
  autoCompact: true,
  focusMode: false,
  canvasBackdrop: "default",
  corners: "default",
  openDesignIds: [],
  propertiesTab: {},
  alignTarget: "selection",
  toolDefaults: structuredCloneSafe(DEFAULT_TOOL_DEFAULTS),
  ai: structuredCloneSafe(DEFAULT_AI),
  moveTool: { ...DEFAULT_MOVE_TOOL },
  scratch: structuredCloneSafe(DEFAULT_SCRATCH),
  autosave: { ...DEFAULT_AUTOSAVE },
  guides: { ...DEFAULT_GUIDE_PREFS },
  workspaces: [],
  activeWorkspace: DEFAULT_WORKSPACE_ID,
});

function structuredCloneSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const BORDER_STYLES: BorderStyle[] = [
  "none",
  "solid",
  "dashed",
  "dotted",
  "double",
  "groove",
  "ridge",
];

/** The optional Type tool defaults that were stored, checked and clamped. */
const textStyleDefaults = (text: Record<string, unknown>): Partial<Typography> => {
  const out: Partial<Typography> = {};
  if (typeof text.italic === "boolean") out.italic = text.italic;
  if (typeof text.underline === "boolean") out.underline = text.underline;
  if (typeof text.letterSpacing === "number" && Number.isFinite(text.letterSpacing)) {
    out.letterSpacing = Math.min(Math.max(text.letterSpacing, TYPE_LIMITS.letterSpacing[0]), TYPE_LIMITS.letterSpacing[1]);
  }
  if (typeof text.lineHeight === "number" && text.lineHeight > 0) out.lineHeight = Math.min(text.lineHeight, TYPE_LIMITS.lineHeight[1]);
  if (TEXT_TRANSFORMS.includes(text.textTransform as (typeof TEXT_TRANSFORMS)[number])) {
    out.textTransform = text.textTransform as Typography["textTransform"];
  }
  return { ...out, ...typographyExtras(text) };
};

const GROUP_ID = /^[\w-]{1,40}$/;

/** A stored panel arrangement, checked field by field: anything unknown or broken falls back to `base`'s. */
export const normalizeLayout = (value: unknown, base: PanelLayout = layoutOf(defaultWorkspace())): PanelLayout => {
  const v = isRecord(value) ? value : {};
  const panels = { ...base.panels };
  if (isRecord(v.panels)) {
    for (const id of PANEL_IDS) {
      const p = v.panels[id];
      if (!isRecord(p)) continue;
      const f = isRecord(p.float) ? p.float : {};
      const d = base.panels[id].float;
      const size = (n: unknown, fallback: number, min: number, max: number) =>
        Math.round(Math.min(Math.max(asNumber(n, fallback), min), max));
      const height = size(f.height, d.height, 0, 4000);
      panels[id] = {
        visible: asBoolean(p.visible, base.panels[id].visible),
        collapsed: asBoolean(p.collapsed, base.panels[id].collapsed),
        dock: asEnum(p.dock, ["left", "right"] as const, base.panels[id].dock),
        placement: asEnum(p.placement, ["dock", "icon", "float"] as const, base.panels[id].placement),
        float: {
          x: size(f.x, d.x, -4000, 20000),
          y: size(f.y, d.y, 0, 20000),
          width: size(f.width, d.width, FLOAT_MIN_WIDTH, FLOAT_MAX_WIDTH),
          height: height === 0 ? 0 : Math.max(height, FLOAT_MIN_HEIGHT),
        },
        group: typeof p.group === "string" && GROUP_ID.test(p.group) ? p.group : null,
      };
    }
  }

  const order = Array.isArray(v.panelOrder) ? v.panelOrder.filter((id): id is PanelId => PANEL_IDS.includes(id as PanelId)) : [];
  const panelOrder = [...new Set([...order, ...base.panelOrder])];

  const width = (side: DockSide) => {
    const raw = isRecord(v.dockWidth) ? v.dockWidth[side] : undefined;
    return Math.min(Math.max(asNumber(raw, base.dockWidth[side]), DOCK_MIN), DOCK_MAX);
  };

  const activeTabs: Record<string, PanelId> = {};
  if (isRecord(v.activeTabs)) {
    for (const [g, id] of Object.entries(v.activeTabs)) {
      if (GROUP_ID.test(g) && PANEL_IDS.includes(id as PanelId)) activeTabs[g] = id as PanelId;
    }
  }

  return tidyGroups({
    panels,
    panelOrder,
    activeTabs,
    dockWidth: { left: width("left"), right: width("right") },
    showToolbar: asBoolean(v.showToolbar, base.showToolbar),
    showOptionsBar: asBoolean(v.showOptionsBar, base.showOptionsBar),
    showTabs: asBoolean(v.showTabs, base.showTabs),
    showStatusBar: asBoolean(v.showStatusBar, base.showStatusBar),
    toolbarSide: asEnum(v.toolbarSide, ["left", "right"] as const, base.toolbarSide),
  });
};

/** The panel arrangement part of the prefs. */
export const layoutOf = (p: PanelLayout): PanelLayout => {
  const out = {} as Record<string, unknown>;
  for (const k of LAYOUT_KEYS) out[k] = p[k];
  return structuredCloneSafe(out as unknown as PanelLayout);
};

const normalizeSavedWorkspaces = (value: unknown, base: PanelLayout): SavedWorkspace[] => {
  if (!Array.isArray(value)) return [];
  const out: SavedWorkspace[] = [];
  for (const w of value) {
    if (!isRecord(w) || typeof w.id !== "string" || !/^user:[\w-]{1,40}$/.test(w.id)) continue;
    const name = asString(w.name, "", WORKSPACE_NAME_MAX).trim();
    if (!name || out.some((o) => o.id === w.id)) continue;
    out.push({ id: w.id, name, layout: normalizeLayout(w.layout, base) });
    if (out.length >= MAX_WORKSPACES) break;
  }
  return out;
};

/** Read stored prefs defensively: any unknown or broken field falls back. */
export const normalizeWorkspace = (value: unknown): WorkspacePrefs => {
  const base = defaultWorkspace();
  if (!isRecord(value)) return base;

  const layout = normalizeLayout(value, layoutOf(base));
  const { panels } = layout;

  const td = isRecord(value.toolDefaults) ? value.toolDefaults : {};
  const text = isRecord(td.text) ? td.text : {};
  const number = isRecord(td.number) ? td.number : {};
  const shape = isRecord(td.shape) ? td.shape : {};
  const shapeBorder = isRecord(shape.border) ? shape.border : {};
  const d = base.toolDefaults;
  const hex = (v: unknown, fallback: string) =>
    typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : fallback;
  const between = (v: unknown, fallback: number, min: number, max: number) =>
    Math.min(Math.max(asNumber(v, fallback), min), max);

  const tabs: Record<string, string> = {};
  if (isRecord(value.propertiesTab)) {
    for (const [k, v] of Object.entries(value.propertiesTab)) {
      if (typeof v === "string" && v.length < 40) tabs[k] = v;
    }
  }

  const flyout = PANEL_IDS.find((id) => id === value.flyout);
  const lp = isRecord(value.layersPanel) ? value.layersPanel : {};

  return {
    ...layout,
    flyout: flyout && panels[flyout].visible && panels[flyout].placement === "icon" ? flyout : null,
    layersPanel: {
      thumbSize: asEnum(lp.thumbSize, ["none", "small", "medium", "large"] as const, DEFAULT_LAYERS_PANEL.thumbSize),
      thumbContent: asEnum(lp.thumbContent, ["layer", "document"] as const, DEFAULT_LAYERS_PANEL.thumbContent),
      thumbBackground: asEnum(lp.thumbBackground, ["checker", "light", "dark", "custom"] as const, DEFAULT_LAYERS_PANEL.thumbBackground),
      thumbColor: typeof lp.thumbColor === "string" && /^#[0-9a-f]{6}$/i.test(lp.thumbColor) ? lp.thumbColor : DEFAULT_LAYERS_PANEL.thumbColor,
      showBlending: asBoolean(lp.showBlending, DEFAULT_LAYERS_PANEL.showBlending),
    },
    optionsBarOverflow: asEnum(value.optionsBarOverflow, ["wrap", "scroll"] as const, base.optionsBarOverflow),
    autoCompact: asBoolean(value.autoCompact, base.autoCompact),
    focusMode: false,
    canvasBackdrop: asEnum(
      value.canvasBackdrop,
      ["default", "light", "dark", "checker"] as const,
      base.canvasBackdrop
    ),
    corners: asEnum(value.corners, ["sharp", "default", "round"] as const, base.corners),
    openDesignIds: Array.isArray(value.openDesignIds)
      ? value.openDesignIds.filter((id): id is string => typeof id === "string").slice(0, 100)
      : [],
    propertiesTab: tabs,
    alignTarget: asEnum(value.alignTarget, ["selection", "canvas"] as const, base.alignTarget),
    toolDefaults: {
      text: {
        fontFamily: asString(text.fontFamily, d.text.fontFamily, 200) || d.text.fontFamily,
        fontSize: between(text.fontSize, d.text.fontSize, 1, 400),
        fontWeight: between(text.fontWeight, d.text.fontWeight, 100, 900),
        color: hex(text.color, d.text.color),
        align: asEnum(text.align, ["left", "center", "right", "justify"] as const, d.text.align),
        ...textStyleDefaults(text),
      },
      number: {
        prefix: asString(number.prefix, d.number.prefix, 40),
        padTo: Math.round(between(number.padTo, d.number.padTo, 0, 12)),
        fontSize: between(number.fontSize, d.number.fontSize, 1, 400),
        color: hex(number.color, d.number.color),
      },
      shape: {
        kind: asEnum(shape.kind, SHAPE_KINDS, d.shape.kind),
        sides: Math.round(between(shape.sides, d.shape.sides, 3, 64)),
        innerRadius: between(shape.innerRadius, d.shape.innerRadius, 5, 95),
        fill: shape.fill === "none" ? "none" : hex(shape.fill, d.shape.fill),
        border: {
          style: asEnum(shapeBorder.style, BORDER_STYLES, d.shape.border.style),
          width: between(shapeBorder.width, d.shape.border.width, 0, 100),
          color: hex(shapeBorder.color, d.shape.border.color),
          radius: between(shapeBorder.radius, d.shape.border.radius, 0, 500),
        },
      },
      brush: normalizeBrush(td.brush),
      clone: normalizeClone(td.clone),
      heal: normalizeHeal(td.heal),
      select: normalizeSelect(td.select),
      pen: normalizePen(td.pen),
      fill: normalizeFill(td.fill),
    },
    ai: normalizeAi(value.ai),
    moveTool: normalizeMoveTool(value.moveTool),
    scratch: normalizeScratch(value.scratch),
    autosave: normalizeAutosave(value.autosave),
    guides: normalizeGuidePrefs(value.guides),
    workspaces: normalizeSavedWorkspaces(value.workspaces, layoutOf(base)),
    activeWorkspace: typeof value.activeWorkspace === "string" && /^(user:)?[\w-]{1,40}$/.test(value.activeWorkspace) ? value.activeWorkspace : DEFAULT_WORKSPACE_ID,
  };
};

const paths = (value: unknown): string[] =>
  Array.isArray(value)
    ? [...new Set(value.filter((p): p is string => typeof p === "string" && p.length > 0 && p.length <= 500))].slice(
        0,
        MAX_SCRATCH_DISKS
      )
    : [];

export const normalizeScratch = (value: unknown): ScratchPrefs => {
  if (!isRecord(value)) return structuredCloneSafe(DEFAULT_SCRATCH);
  return {
    disks: Array.isArray(value.disks) ? paths(value.disks) : [...DEFAULT_SCRATCH.disks],
    custom: paths(value.custom),
    reserveGb: Math.min(Math.max(asNumber(value.reserveGb, DEFAULT_SCRATCH.reserveGb), 0), 1000),
    keepRecent: Math.round(Math.min(Math.max(asNumber(value.keepRecent, DEFAULT_SCRATCH.keepRecent), 1), 100)),
  };
};

export const normalizeMoveTool = (value: unknown): MoveToolPrefs => {
  if (!isRecord(value)) return { ...DEFAULT_MOVE_TOOL };
  return {
    autoSelect: asBoolean(value.autoSelect, DEFAULT_MOVE_TOOL.autoSelect),
    autoSelectTarget: asEnum(value.autoSelectTarget, ["layer", "group"] as const, DEFAULT_MOVE_TOOL.autoSelectTarget),
    showTransformControls: asBoolean(value.showTransformControls, DEFAULT_MOVE_TOOL.showTransformControls),
  };
};

export const normalizePen = (value: unknown): PenToolDefaults => {
  const d = DEFAULT_TOOL_DEFAULTS.pen;
  if (!isRecord(value)) return { ...d };
  const num = (k: "curveFit" | "width" | "contrast" | "frequency" | "detail", min: number, max: number) =>
    Math.min(max, Math.max(min, asNumber(value[k], d[k])));
  return {
    mode: asEnum(value.mode, ["shape", "path"] as const, d.mode),
    op: asEnum(value.op, ["new", "combine", "subtract", "intersect", "exclude"] as const, d.op),
    rubberBand: asBoolean(value.rubberBand, d.rubberBand),
    autoAddDelete: asBoolean(value.autoAddDelete, d.autoAddDelete),
    curveFit: num("curveFit", 0.5, 10),
    magnetic: asBoolean(value.magnetic, d.magnetic),
    width: Math.round(num("width", 1, 256)),
    contrast: Math.round(num("contrast", 1, 100)),
    frequency: Math.round(num("frequency", 0, 100)),
    detail: Math.round(num("detail", 0, 100)),
    traceMode: asEnum(value.traceMode, ["detailed", "normal", "simplified"] as const, d.traceMode),
  };
};

export const normalizeSelect = (value: unknown): SelectToolDefaults => {
  const d = DEFAULT_TOOL_DEFAULTS.select;
  if (!isRecord(value)) return { ...d };
  const num = (k: keyof SelectToolDefaults, min: number, max: number) =>
    Math.min(Math.max(asNumber(value[k], d[k] as number), min), max);
  return {
    mode: asEnum(value.mode, ["new", "add", "subtract", "intersect"] as const, d.mode),
    feather: num("feather", 0, 50),
    antiAlias: asBoolean(value.antiAlias, d.antiAlias),
    tolerance: Math.round(num("tolerance", 0, 255)),
    contiguous: asBoolean(value.contiguous, d.contiguous),
    sampleAll: asBoolean(value.sampleAll, d.sampleAll),
    size: num("size", 0.2, 100),
    aiAssist: asBoolean(value.aiAssist, d.aiAssist),
    removeSize: num("removeSize", 0.2, 100),
  };
};

const CAPABILITY_IDS = CAPABILITIES.map((c) => c.id);

export const normalizeAi = (value: unknown): AiPrefs => {
  if (!isRecord(value)) return { ...DEFAULT_AI, models: {} };
  const endpoint = asString(value.endpoint, DEFAULT_AI.endpoint, 300).trim();
  const models: Partial<Record<Capability, string>> = {};
  if (isRecord(value.models)) {
    for (const [k, v] of Object.entries(value.models)) {
      if (CAPABILITY_IDS.includes(k as Capability) && typeof v === "string" && v && v.length <= 100) {
        models[k as Capability] = v;
      }
    }
  }
  return {
    // Only plain http(s) URLs (or host:port) — never a javascript: or data: URL.
    endpoint: /^(https?:\/\/)?[\w.\-[\]:]+(\/[\w.\-/]*)?$/i.test(endpoint) ? endpoint : DEFAULT_AI.endpoint,
    models,
    count: Math.round(Math.min(Math.max(asNumber(value.count, DEFAULT_AI.count), 1), 4)),
    negativePrompt: asString(value.negativePrompt, "", 500),
  };
};

/** Brush settings, field by field: unknown or out-of-range values fall back. */
export const normalizeBrush = (value: unknown): BrushSettings => {
  const d = DEFAULT_BRUSH;
  if (!isRecord(value)) return { ...d };
  const num = (k: keyof BrushSettings, min: number, max: number) =>
    Math.min(Math.max(asNumber(value[k], d[k] as number), min), max);
  const bool = (k: keyof BrushSettings) => asBoolean(value[k], d[k] as boolean);
  const hex = (k: keyof BrushSettings) =>
    typeof value[k] === "string" && /^#[0-9a-f]{6}$/i.test(value[k] as string) ? (value[k] as string) : (d[k] as string);
  const control = (k: keyof BrushSettings) => asEnum(value[k], ["off", "pressure", "fade"] as const, d[k] as "off");
  return {
    tip: asEnum(value.tip, BRUSH_TIPS.map((t) => t.value), d.tip),
    size: num("size", BRUSH_MIN, BRUSH_MAX),
    hardness: num("hardness", 0, 100),
    opacity: num("opacity", 1, 100),
    flow: num("flow", 1, 100),
    spacing: num("spacing", 1, 500),
    angle: num("angle", -180, 180),
    roundness: num("roundness", 1, 100),
    flipX: bool("flipX"),
    flipY: bool("flipY"),
    smoothing: num("smoothing", 0, 100),
    blendMode: asEnum(value.blendMode, BLEND_MODES.map((b) => b.value), d.blendMode),
    color: hex("color"),
    secondaryColor: hex("secondaryColor"),
    sizeJitter: num("sizeJitter", 0, 100),
    sizeControl: control("sizeControl"),
    minDiameter: num("minDiameter", 0, 100),
    fadeSteps: Math.round(num("fadeSteps", 1, 9999)),
    angleJitter: num("angleJitter", 0, 100),
    angleFollowsDirection: bool("angleFollowsDirection"),
    roundnessJitter: num("roundnessJitter", 0, 100),
    minRoundness: num("minRoundness", 1, 100),
    scatter: num("scatter", 0, 1000),
    scatterBothAxes: bool("scatterBothAxes"),
    count: Math.round(num("count", 1, 16)),
    countJitter: num("countJitter", 0, 100),
    opacityJitter: num("opacityJitter", 0, 100),
    opacityControl: control("opacityControl"),
    flowJitter: num("flowJitter", 0, 100),
    flowControl: control("flowControl"),
    fgBgJitter: num("fgBgJitter", 0, 100),
    hueJitter: num("hueJitter", 0, 100),
    saturationJitter: num("saturationJitter", 0, 100),
    brightnessJitter: num("brightnessJitter", 0, 100),
    colorPerTip: bool("colorPerTip"),
    noise: bool("noise"),
    airbrush: bool("airbrush"),
    protectTransparency: bool("protectTransparency"),
  };
};

/* -------------------------------------------------------------------------
 * Moving panels about: dock columns, icon strips and floating windows
 * ---------------------------------------------------------------------- */

/** Where a dragged (or menu-moved) panel ends up. */
export type PanelDrop =
  /** In a dock column, above `before` (or at the bottom). */
  | { kind: "dock"; side: DockSide; before?: PanelId | null }
  /** As an icon in a side strip, above `before` (or at the bottom). */
  | { kind: "icon"; side: DockSide; before?: PanelId | null }
  /** Floating, top-left corner at x, y. */
  | { kind: "float"; x: number; y: number; width?: number }
  /** A tab in `onto`'s panel (stacked with it), left of the tab `before` (or last). */
  | { kind: "tab"; onto: PanelId; before?: PanelId | null };

/* ---------- tab groups ---------- */

/** The key a panel's tab group goes by: its group's id, or its own when it stands alone. */
export const groupKey = (p: Pick<PanelLayout, "panels">, id: PanelId): string => p.panels[id].group ?? id;

/** Every member of a panel's tab group, open or closed, in panel order (just the panel, alone). */
export const groupOf = (p: Pick<PanelLayout, "panels" | "panelOrder">, id: PanelId): PanelId[] => {
  const g = p.panels[id].group;
  return g ? p.panelOrder.filter((x) => p.panels[x].group === g) : [id];
};

/** The tab a group shows: the one picked last if it is open, else its first open member. */
export const activeTab = (p: Pick<PanelLayout, "panels" | "panelOrder" | "activeTabs">, id: PanelId): PanelId => {
  const open = groupOf(p, id).filter((x) => p.panels[x].visible);
  const picked = p.activeTabs[groupKey(p, id)];
  return picked && open.includes(picked) ? picked : open[0] ?? id;
};

/**
 * Groups of one are no groups: their panel stands alone. Active tabs of
 * groups that are gone are forgotten. Call after anything that moves panels
 * between groups.
 */
export const tidyGroups = <T extends PanelLayout>(p: T): T => {
  const count = new Map<string, number>();
  for (const id of PANEL_IDS) {
    const g = p.panels[id].group;
    if (g) count.set(g, (count.get(g) ?? 0) + 1);
  }
  let panels = p.panels;
  for (const id of PANEL_IDS) {
    const g = panels[id].group;
    if (g && (count.get(g) ?? 0) < 2) panels = { ...panels, [id]: { ...panels[id], group: null } };
  }
  const activeTabs: Record<string, PanelId> = {};
  for (const [g, id] of Object.entries(p.activeTabs)) if ((count.get(g) ?? 0) >= 2 && panels[id].group === g) activeTabs[g] = id;
  return { ...p, panels, activeTabs };
};

/**
 * The layout as drawn: every open member of a tab group sits where the
 * group's first open member does — same column, icon strip or float, folded
 * or not. (A closed member keeps its own stale place until it is reopened,
 * when it joins its group again.) Never stored.
 */
export const resolveGroups = <T extends PanelLayout>(p: T): T => {
  let panels = p.panels;
  const done = new Set<string>();
  for (const id of p.panelOrder) {
    const g = p.panels[id].group;
    if (!g || done.has(g) || !p.panels[id].visible) continue;
    done.add(g);
    const lead = p.panels[id];
    for (const m of groupOf(p, id)) {
      if (m === id || !p.panels[m].visible) continue;
      panels = { ...panels, [m]: { ...panels[m], placement: lead.placement, dock: lead.dock, float: lead.float, collapsed: lead.collapsed } };
    }
  }
  return panels === p.panels ? p : { ...p, panels };
};

let groupCounter = 0;
const newGroupId = (p: PanelLayout): string => {
  const used = new Set(PANEL_IDS.map((id) => p.panels[id].group));
  let g: string;
  do {
    groupCounter += 1;
    g = `tabs-${groupCounter.toString(36)}`;
  } while (used.has(g));
  return g;
};

/**
 * Stack `id` as a tab in `onto`'s panel, left of the tab `before` (or last),
 * and show it. It takes on the group's place; its old group carries on
 * without it. Dropped on its own group, it just changes places among the tabs.
 */
export const tabPanel = (p: WorkspacePrefs, id: PanelId, onto: PanelId, before: PanelId | null = null): WorkspacePrefs => {
  if (id === onto && !before) return p;
  const resolved = resolveGroups(p);
  const target = groupOf(p, onto);
  const g = p.panels[onto].group ?? newGroupId(p);
  // Where the group is now: the first open member's place.
  const lead = resolved.panels[target.find((x) => p.panels[x].visible) ?? onto];
  const panels = { ...p.panels };
  for (const m of target) panels[m] = { ...panels[m], group: g };
  panels[id] = { ...panels[id], visible: true, placement: lead.placement, dock: lead.dock, float: lead.float, group: g };
  // The group unfolds to show the tab that arrived.
  for (const m of [...target, id]) if (panels[m].visible) panels[m] = { ...panels[m], collapsed: false };
  const order = p.panelOrder.filter((x) => x !== id);
  const members = order.filter((x) => panels[x].group === g);
  const at = before && before !== id && members.includes(before) ? order.indexOf(before) : order.indexOf(members[members.length - 1]) + 1;
  order.splice(at, 0, id);
  return tidyGroups({ ...p, panels, panelOrder: order, activeTabs: { ...p.activeTabs, [g]: id }, flyout: p.flyout === id ? null : p.flyout });
};

/** Put a panel somewhere. It is shown if it was closed, and leaves any tab group it was in. */
export const placePanel = (p: WorkspacePrefs, id: PanelId, drop: PanelDrop, keepGroup = false): WorkspacePrefs => {
  if (drop.kind === "tab") return tabPanel(p, id, drop.onto, drop.before ?? null);
  const cur = { ...p.panels[id], group: keepGroup ? p.panels[id].group : null };
  if (drop.kind === "float") {
    const width = Math.round(Math.min(Math.max(drop.width ?? cur.float.width, FLOAT_MIN_WIDTH), FLOAT_MAX_WIDTH));
    return tidyGroups({
      ...p,
      flyout: p.flyout === id ? null : p.flyout,
      panels: {
        ...p.panels,
        [id]: { ...cur, visible: true, placement: "float", float: { ...cur.float, x: Math.round(drop.x), y: Math.max(0, Math.round(drop.y)), width } },
      },
    });
  }
  const panels = { ...p.panels, [id]: { ...cur, visible: true, placement: drop.kind, dock: drop.side } };
  const order = p.panelOrder.filter((x) => x !== id);
  const before = drop.before && drop.before !== id ? order.indexOf(drop.before) : -1;
  if (before >= 0) order.splice(before, 0, id);
  else {
    // After the last panel that shares its new home, or at the very end.
    let last = -1;
    order.forEach((x, i) => {
      if (panels[x].dock === drop.side && panels[x].placement === drop.kind) last = i;
    });
    order.splice(last >= 0 ? last + 1 : order.length, 0, id);
  }
  return tidyGroups({ ...p, panels, panelOrder: order, flyout: p.flyout === id ? null : p.flyout });
};

/**
 * Move a whole tab group (a panel alone, if it isn't in one), its tabs in
 * the same order. Dropped on another panel's tabs, every tab joins that
 * group, and the one that was showing still is.
 */
export const placeGroup = (p: WorkspacePrefs, id: PanelId, drop: PanelDrop): WorkspacePrefs => {
  const members = groupOf(p, id);
  if (members.length < 2) return placePanel(p, id, drop);
  if (drop.kind === "tab") {
    if (members.includes(drop.onto)) return p;
    const shown = activeTab(p, id);
    let next = p;
    for (const m of members) if (p.panels[m].visible) next = tabPanel(next, m, drop.onto, drop.before ?? null);
    const g = next.panels[drop.onto].group;
    return g ? { ...next, activeTabs: { ...next.activeTabs, [g]: shown } } : next;
  }
  const before = drop.kind !== "float" && drop.before && members.includes(drop.before) ? null : drop.kind !== "float" ? drop.before : undefined;
  const target: PanelDrop = drop.kind === "float" ? drop : { ...drop, before };
  // Closed members go along, so they come back in the right place.
  let next = p;
  for (const m of members) {
    const wasVisible = p.panels[m].visible;
    next = placePanel(next, m, target, true);
    if (!wasVisible) next = { ...next, panels: { ...next.panels, [m]: { ...next.panels[m], visible: false } } };
  }
  return next;
};

/** Change something about every member of a panel's tab group (folding, say): they are drawn as one. */
export const patchGroup = (p: WorkspacePrefs, id: PanelId, patch: Partial<PanelPrefs>): WorkspacePrefs => {
  const panels = { ...p.panels };
  for (const m of groupOf(p, id)) panels[m] = { ...panels[m], ...patch };
  return { ...p, panels };
};

/** Take a panel out of its tab group, to stand alone just below (or beside) it. */
export const separateTab = (p: WorkspacePrefs, id: PanelId): WorkspacePrefs => {
  const members = groupOf(p, id);
  if (members.length < 2) return p;
  const here = resolveGroups(p).panels[id];
  if (here.placement === "float") {
    return placePanel(p, id, { kind: "float", x: here.float.x + 28, y: here.float.y + 28, width: here.float.width });
  }
  // Before the first panel after the group that shares its column.
  const last = Math.max(...members.map((m) => p.panelOrder.indexOf(m)));
  const next = p.panelOrder.slice(last + 1).find((x) => p.panels[x].visible && p.panels[x].placement === here.placement && p.panels[x].dock === here.dock);
  return placePanel(p, id, { kind: here.placement, side: here.dock, before: next ?? null });
};

/**
 * Move a panel — with its tab group — one place up or down among what
 * shares its column. Groups move whole and come out with their tabs together.
 */
export const movePanelBy = (p: WorkspacePrefs, id: PanelId, direction: -1 | 1): WorkspacePrefs => {
  const r = resolveGroups(p);
  const units: { key: string; members: PanelId[] }[] = [];
  for (const x of p.panelOrder) {
    const key = groupKey(p, x);
    const unit = units.find((u) => u.key === key);
    if (unit) unit.members.push(x);
    else units.push({ key, members: [x] });
  }
  const where = r.panels[id];
  const lead = (u: { members: PanelId[] }) => u.members.find((m) => r.panels[m].visible);
  const siblings = units.filter((u) => {
    const l = lead(u);
    return !!l && r.panels[l].placement === where.placement && r.panels[l].dock === where.dock;
  });
  const at = siblings.findIndex((u) => u.key === groupKey(p, id));
  const other = siblings[at + direction];
  if (at < 0 || !other) return p;
  const i = units.indexOf(siblings[at]);
  const j = units.indexOf(other);
  [units[i], units[j]] = [units[j], units[i]];
  return { ...p, panelOrder: units.flatMap((u) => u.members) };
};

/** Collapse a whole dock column to icons, as Photoshop's « button does. */
export const collapseDock = (p: WorkspacePrefs, side: DockSide): WorkspacePrefs => {
  const panels = { ...p.panels };
  for (const id of PANEL_IDS) {
    if (panels[id].dock === side && panels[id].placement === "dock") panels[id] = { ...panels[id], placement: "icon" };
  }
  return { ...p, panels };
};

/** Open a side's icons back out into its dock column. */
export const expandDock = (p: WorkspacePrefs, side: DockSide): WorkspacePrefs => {
  const panels = { ...p.panels };
  for (const id of PANEL_IDS) {
    if (panels[id].dock === side && panels[id].placement === "icon") panels[id] = { ...panels[id], placement: "dock" };
  }
  return { ...p, panels, flyout: p.flyout && panels[p.flyout].placement !== "icon" ? null : p.flyout };
};

/* -------------------------------------------------------------------------
 * Narrow windows
 * ---------------------------------------------------------------------- */

/** The narrowest canvas worth keeping docks open for, px. */
export const MIN_CANVAS_WIDTH = 480;
/** The tool strip and an icon strip, px (w-11 and w-9). */
export const TOOLBAR_WIDTH = 44;
export const STRIP_WIDTH = 36;

/**
 * The sides whose docks fold to icons in a window `width` px wide, so the
 * canvas keeps at least `MIN_CANVAS_WIDTH`. The wider dock goes first (the
 * right one on a tie: its panels are the ones opened least while drawing),
 * then the other. A side with nothing docked never needs folding.
 */
export const compactSides = (p: WorkspacePrefs, width: number): DockSide[] => {
  if (!p.autoCompact || p.focusMode) return [];
  const sides = (["left", "right"] as const).map((side) => {
    const docked = PANEL_IDS.some((id) => p.panels[id].visible && p.panels[id].placement === "dock" && p.panels[id].dock === side);
    const icons = PANEL_IDS.some((id) => p.panels[id].visible && p.panels[id].placement === "icon" && p.panels[id].dock === side);
    return { side, docked, dock: docked ? p.dockWidth[side] : 0, strip: icons ? STRIP_WIDTH : 0 };
  });
  let used = (p.showToolbar ? TOOLBAR_WIDTH : 0) + sides.reduce((n, s) => n + s.dock + s.strip, 0);
  const out: DockSide[] = [];
  const order = [...sides].filter((s) => s.docked).sort((a, b) => b.dock - a.dock || (a.side === "right" ? -1 : 1));
  for (const s of order) {
    if (width - used >= MIN_CANVAS_WIDTH) break;
    out.push(s.side);
    // The dock goes; an icon strip takes its place unless the side already has one.
    used -= s.dock + s.strip;
    used += STRIP_WIDTH;
  }
  return out;
};

/** The layout as drawn with `sides` folded to icons (never stored). */
export const compactLayout = (p: WorkspacePrefs, sides: DockSide[]): WorkspacePrefs =>
  sides.reduce((acc, side) => collapseDock(acc, side), p);

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What is on screen while a panel is dragged: the columns it can land in. */
export interface PanelGeometry {
  /** Everything between the toolbar and the window's right edge: docks, strips and canvas. */
  area: Box;
  docks: Partial<Record<DockSide, { box: Box; panels: { id: PanelId; box: Box }[] }>>;
  strips: Partial<Record<DockSide, { box: Box; panels: { id: PanelId; box: Box }[] }>>;
  /** Title bars a panel can be dropped on to become a tab: whose they are, and each tab's box. */
  headers?: { id: PanelId; members: PanelId[]; box: Box; tabs: { id: PanelId; box: Box }[] }[];
}

/** How close to a side of the editor a drag must come to dock there. */
export const DOCK_EDGE = 28;

const inside = (b: Box, x: number, y: number) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom;

/**
 * Where a panel dragged to (x, y) would land, and the line to draw there.
 * Null means it stays floating. Over a dock or an icon strip it joins it,
 * above whichever panel the pointer is in the top half of; at a bare edge
 * of the editor it starts a dock there.
 */
export const panelDropAt = (
  x: number,
  y: number,
  geo: PanelGeometry,
  dragging: PanelId | PanelId[]
): { drop: PanelDrop; line: Box } | null => {
  const moving = Array.isArray(dragging) ? dragging : [dragging];
  // Over another panel's title bar: stack it there as a tab. A lone tab over its own group's
  // title bar changes places among its tabs; a whole group over its own title bar stays put.
  for (const h of geo.headers ?? []) {
    if (!inside(h.box, x, y)) continue;
    const own = moving.some((m) => h.members.includes(m));
    if (own && (moving.length > 1 || h.members.length < 2)) break;
    const tabs = h.tabs.filter((t) => !moving.includes(t.id));
    const before = tabs.find((t) => x < (t.box.left + t.box.right) / 2);
    return { drop: { kind: "tab", onto: h.id, before: before?.id ?? null }, line: h.box };
  }
  for (const kind of ["icon", "dock"] as const) {
    for (const side of ["left", "right"] as const) {
      const col = (kind === "icon" ? geo.strips : geo.docks)[side];
      if (!col || !inside(col.box, x, y)) continue;
      const others = col.panels.filter((q) => !moving.includes(q.id));
      const before = others.find((q) => y < (q.box.top + q.box.bottom) / 2);
      const at = before ? before.box.top : others.length ? others[others.length - 1].box.bottom : col.box.top;
      return {
        drop: { kind, side, before: before?.id ?? null },
        line: { left: col.box.left, right: col.box.right, top: at - 1, bottom: at + 2 },
      };
    }
  }
  if (y < geo.area.top || y > geo.area.bottom) return null;
  for (const side of ["left", "right"] as const) {
    const near = side === "left" ? x - geo.area.left : geo.area.right - x;
    if (near < 0 || near > DOCK_EDGE) continue;
    // A side that already has only icons takes the panel as a new dock beside them.
    const edge = side === "left" ? geo.area.left : geo.area.right;
    return {
      drop: { kind: "dock", side, before: null },
      line: { left: side === "left" ? edge : edge - 4, right: side === "left" ? edge + 4 : edge, top: geo.area.top, bottom: geo.area.bottom },
    };
  }
  return null;
};

/** How near two edges must be for a floating panel to snap to them. */
export const SNAP_PX = 10;

/**
 * Nudge a floating panel being dragged so its edges meet the editor's edges
 * and other floating panels', as Photoshop's panels cling to one another.
 */
export const snapFloat = (rect: Box, others: Box[], bounds: Box, threshold = SNAP_PX): { x: number; y: number } => {
  const snapAxis = (lo: number, hi: number, targets: number[]) => {
    let best = 0;
    let dist = threshold + 1;
    for (const t of targets) {
      for (const edge of [lo, hi]) {
        const d = Math.abs(t - edge);
        if (d < dist) {
          dist = d;
          best = t - edge;
        }
      }
    }
    return best;
  };
  const xs = [bounds.left, bounds.right];
  const ys = [bounds.top, bounds.bottom];
  for (const o of others) {
    // Only panels it is actually beside pull it.
    if (o.bottom + threshold >= rect.top && o.top - threshold <= rect.bottom) xs.push(o.left, o.right);
    if (o.right + threshold >= rect.left && o.left - threshold <= rect.right) ys.push(o.top, o.bottom);
  }
  return { x: rect.left + snapAxis(rect.left, rect.right, xs), y: rect.top + snapAxis(rect.top, rect.bottom, ys) };
};

/** Keep a floating panel reachable: its title bar never leaves the window. */
export const clampFloat = (f: FloatRect, viewport: { width: number; height: number }): FloatRect => {
  const width = Math.min(f.width, Math.max(FLOAT_MIN_WIDTH, viewport.width));
  return {
    ...f,
    width,
    x: Math.min(Math.max(f.x, 80 - width), Math.max(0, viewport.width - 80)),
    y: Math.min(Math.max(f.y, 0), Math.max(0, viewport.height - 40)),
  };
};

const loadWorkspace = (): WorkspacePrefs => {
  try {
    const raw = localStorage.getItem(WORKSPACE_KEY);
    return normalizeWorkspace(raw ? JSON.parse(raw) : null);
  } catch {
    return defaultWorkspace();
  }
};

export const RADIUS_PX: Record<Corners, string> = {
  sharp: "2px",
  default: "7px",
  round: "12px",
};

export const useWorkspace = () => {
  const [prefs, setPrefs] = useState<WorkspacePrefs>(loadWorkspace);

  useEffect(() => {
    document.documentElement.style.setProperty("--radius", RADIUS_PX[prefs.corners]);
    try {
      localStorage.setItem(WORKSPACE_KEY, JSON.stringify(prefs));
    } catch {
      // Storage blocked: the layout still applies for this session.
    }
  }, [prefs]);

  const update = useCallback(
    (patch: Partial<WorkspacePrefs> | ((p: WorkspacePrefs) => Partial<WorkspacePrefs>)) =>
      setPrefs((p) => ({ ...p, ...(typeof patch === "function" ? patch(p) : patch) })),
    []
  );

  const patchPanel = useCallback(
    (id: PanelId, patch: Partial<PanelPrefs>) =>
      setPrefs((p) => tidyGroups({ ...p, panels: { ...p.panels, [id]: { ...p.panels[id], ...patch } } })),
    []
  );

  /**
   * Open a panel (and, in a tab group, bring its tab to the front). It
   * comes back where its group is now, which may not be where it was.
   */
  const opened = (p: WorkspacePrefs, id: PanelId): WorkspacePrefs => {
    const r = resolveGroups({ ...p, panels: { ...p.panels, [id]: { ...p.panels[id], visible: true } } });
    const here = r.panels[id];
    const g = p.panels[id].group;
    const next = patchGroup(p, id, { collapsed: false });
    return {
      ...next,
      focusMode: false,
      // A panel kept as an icon flies out rather than leaving its strip.
      flyout: here.placement === "icon" ? id : p.flyout,
      activeTabs: g ? { ...p.activeTabs, [g]: id } : p.activeTabs,
      panels: { ...next.panels, [id]: { ...here, visible: true, collapsed: false } },
    };
  };

  /** Bring a panel into view: shown, expanded, its tab in front, and out of focus mode. */
  const revealPanel = useCallback((id: PanelId) => setPrefs((p) => opened(p, id)), []);

  const togglePanel = useCallback(
    (id: PanelId) =>
      setPrefs((p) => {
        const shown = p.panels[id].visible && !p.focusMode;
        if (!shown) return opened(p, id);
        return { ...p, flyout: p.flyout === id ? null : p.flyout, panels: { ...p.panels, [id]: { ...p.panels[id], visible: false } } };
      }),
    []
  );

  /** Move a panel (with its tab group) one slot up or down among its dock neighbours. */
  const movePanel = useCallback((id: PanelId, direction: -1 | 1) => setPrefs((p) => movePanelBy(p, id, direction)), []);

  const resetWorkspace = useCallback(
    () =>
      setPrefs((p) => ({
        ...defaultWorkspace(),
        // Keep what the user has open and their tool defaults — "reset
        // layout" should not lose work-in-progress context.
        openDesignIds: p.openDesignIds,
        toolDefaults: p.toolDefaults,
        ai: p.ai,
        scratch: p.scratch,
        // Resetting the layout must never switch off what protects the work.
        autosave: p.autosave,
        layersPanel: p.layersPanel,
        // Saved workspaces are the user's own work too.
        workspaces: p.workspaces,
      })),
    []
  );

  const dropPanel = useCallback((id: PanelId, drop: PanelDrop) => setPrefs((p) => placePanel(p, id, drop)), []);
  const dropGroup = useCallback((id: PanelId, drop: PanelDrop) => setPrefs((p) => placeGroup(p, id, drop)), []);
  const patchPanelGroup = useCallback((id: PanelId, patch: Partial<PanelPrefs>) => setPrefs((p) => patchGroup(p, id, patch)), []);

  return { prefs, update, patchPanel, patchGroup: patchPanelGroup, revealPanel, togglePanel, movePanel, dropPanel, dropGroup, resetWorkspace };
};
