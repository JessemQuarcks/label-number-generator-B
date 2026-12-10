/**
 * Actions: recorded sequences of edits that can be played back on any
 * document, as in Photoshop's Actions panel.
 *
 * An action is a list of steps; a step is what one undo step did, written
 * so it can be done again somewhere else:
 *
 *  - commands — Gaussian Blur with these settings, Fill, Select All, Add
 *    Layer Mask… — replayed through the same code the menus use;
 *  - layer edits — "set the selected layer's opacity to 60%", "scale it
 *    120%", "add a Black & White adjustment layer" — aimed at the layers
 *    selected when the action plays, or at layers by name;
 *  - steps that can't be replayed (a brush stroke) are kept, marked, and
 *    always skipped, so an action never silently does less than it shows.
 *
 * This file holds the shapes, their descriptions in words, and the checks
 * every action read from storage or a file goes through: whatever an action
 * holds ends up in a design, so it is validated as strictly as a project.
 */
import type { ColorMode, ElementType, FilterSettings, LabelDesign, LabelElement } from "../../types";
import type { FillSettings } from "../fill/settings";
import { normalizeFill } from "../fill/settings";
import type { AddMaskKind } from "../layerOps";
import type { Alignment, AlignTarget, Distribution } from "../align";
import type { ModifyKind } from "../selection/useSelection";
import type { SelectionMode } from "../selection/mask";
import { createElement } from "../defaults";
import { filterLabel } from "../filters";
import { normalizeBorder, normalizeColorMode, normalizeElement, normalizeFilterSettings } from "../storage";
import { normalizeGlobalLight } from "../styleStorage";
import { colorModeLabel } from "../colorMode";
import { createAdjustment } from "../adjustments";
import { defaultStyle, styleLabel, enabledStyles } from "../layerStyle";

/* ---------------------------------------------------------------------
 * Shapes
 * ------------------------------------------------------------------ */

/** Which layers a step works on when it plays. */
export type LayerTarget = { kind: "selected" } | { kind: "named"; names: string[] };

/** A change to some of a layer's settings: values to set, groups of settings to change in part, settings to clear. */
export interface LayerPatch {
  set: Record<string, unknown>;
  merge: Record<string, { set: Record<string, unknown>; remove: string[] }>;
  remove: string[];
}

/** A move, resize and turn, about the layer's centre — so it fits a layer of any size. */
export interface LayerTransform {
  /** Width and height scale, 1 = unchanged. */
  sx: number;
  sy: number;
  /** How far the centre moves, mm. */
  dx: number;
  dy: number;
  /** Degrees added to the rotation. */
  rotate: number;
}

export interface Pt {
  x: number;
  y: number;
}
export interface RectMm {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type ActionCommand =
  | { type: "filter"; settings: FilterSettings }
  | { type: "fill"; settings: FillSettings }
  | { type: "selectAll" }
  | { type: "deselect" }
  | { type: "invertSelection" }
  | { type: "reselect" }
  | { type: "modifySelection"; modify: ModifyKind; amount: number }
  | { type: "selectShape"; shape: "rect" | "ellipse"; rect: RectMm; mode: SelectionMode }
  | { type: "selectLasso"; points: Pt[]; mode: SelectionMode }
  | { type: "addMask"; mask: AddMaskKind }
  | { type: "invertMask" }
  | { type: "applyMask" }
  | { type: "deleteMask" }
  | { type: "clearPixels" }
  | { type: "layerViaCopy" }
  | { type: "rasterize" }
  | { type: "convertToSmartObject" }
  | { type: "duplicateLayers" }
  | { type: "groupLayers" }
  | { type: "ungroupLayers" }
  | { type: "arrange"; to: "front" | "back" }
  | { type: "reorder"; direction: 1 | -1 }
  | { type: "align"; alignment: Alignment; target: AlignTarget }
  | { type: "distribute"; direction: Distribution }
  | { type: "colorMode"; mode: ColorMode };

export type CommandType = ActionCommand["type"];

/** What a document-wide step may change. */
export const DOC_FIELDS = ["width", "height", "unit", "background", "border", "globalLight"] as const;
export type DocField = (typeof DOC_FIELDS)[number];
export type DocPatch = Partial<Pick<LabelDesign, DocField>>;

export interface GuideSpec {
  orientation: "horizontal" | "vertical";
  position: number;
  color?: string;
}

export type StepOp =
  | { op: "command"; command: ActionCommand }
  | { op: "editLayers"; target: LayerTarget; layerType: ElementType; patch?: LayerPatch; transform?: LayerTransform }
  | { op: "addLayer"; element: Partial<LabelElement> & { type: ElementType } }
  | { op: "deleteLayers"; target: LayerTarget }
  | { op: "selectLayers"; all?: boolean; layers: string[]; groups: string[] }
  | { op: "setDocument"; patch: DocPatch }
  | { op: "addGuides"; guides: GuideSpec[] }
  | { op: "clearGuides" }
  | { op: "unsupported"; reason: string };

export interface ActionStep {
  id: string;
  /** What it was called in the History panel: "Gaussian Blur", "Free Transform". */
  label: string;
  /** Off: skipped when the action plays. A step that can't be replayed is always off. */
  enabled: boolean;
  ops: StepOp[];
}

export interface ActionDef {
  id: string;
  name: string;
  steps: ActionStep[];
  /** Ships with the editor: plays, but its steps aren't shown or changed. */
  builtIn?: true;
  created: number;
}

export const ACTION_NAME_MAX = 80;
export const MAX_ACTIONS = 200;
export const MAX_STEPS = 500;
export const MAX_OPS = 200;

/** A step that can't be played: its only op says why. */
export const isUnsupported = (step: ActionStep) => step.ops.some((o) => o.op === "unsupported");
export const playable = (step: ActionStep) => step.enabled && !isUnsupported(step) && step.ops.length > 0;

let counter = 0;
export const newActionId = (prefix = "a") =>
  `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/* ---------------------------------------------------------------------
 * In words
 * ------------------------------------------------------------------ */

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const num = (n: number) => String(Math.round(n * 100) / 100);
const quoteList = (names: string[], max = 3) =>
  names.length <= max ? names.map((n) => `“${n}”`).join(", ") : `${names.slice(0, max).map((n) => `“${n}”`).join(", ")} and ${names.length - max} more`;

export const targetText = (t: LayerTarget) =>
  t.kind === "selected" ? "the selected layer" : t.names.length === 1 ? `the layer “${t.names[0]}”` : `the layers ${quoteList(t.names)}`;

const MASK_TEXT: Record<AddMaskKind, string> = {
  "reveal-all": "reveal all",
  "hide-all": "hide all",
  "reveal-selection": "reveal the selection",
  "hide-selection": "hide the selection",
};
const ALIGN_TEXT: Record<Alignment, string> = {
  left: "left edges",
  hcenter: "horizontal centres",
  right: "right edges",
  top: "top edges",
  vcenter: "vertical centres",
  bottom: "bottom edges",
  center: "centres, both ways",
};
const MODE_TEXT: Record<SelectionMode, string> = { new: "", add: ", added to the selection", subtract: ", taken from the selection", intersect: ", intersected" };

/** A command in a sentence: "Gaussian Blur (radius 2) on the selected layer". */
export const describeCommand = (c: ActionCommand): string => {
  switch (c.type) {
    case "filter": {
      const s = c.settings as unknown as Record<string, unknown>;
      const nums = Object.entries(s)
        .filter(([k, v]) => k !== "seed" && typeof v === "number")
        .slice(0, 3)
        .map(([k, v]) => `${k.replace(/([A-Z])/g, " $1").toLowerCase()} ${num(v as number)}`);
      return `${filterLabel(c.settings)}${nums.length ? ` (${nums.join(", ")})` : ""} on the selected layer`;
    }
    case "fill": {
      const s = c.settings;
      const what = s.contents === "color" ? s.color : s.contents === "pattern" ? "a pattern" : s.contents === "content-aware" ? "Content-Aware" : s.contents;
      return `Fill with ${what}${s.opacity !== 100 ? ` at ${num(s.opacity)}%` : ""}${s.newLayer ? " on a new layer" : ""}`;
    }
    case "selectAll":
      return "Select all pixels";
    case "deselect":
      return "Deselect pixels";
    case "invertSelection":
      return "Invert the pixel selection";
    case "reselect":
      return "Reselect the last pixel selection";
    case "modifySelection":
      return `${c.modify[0].toUpperCase()}${c.modify.slice(1)} the selection by ${num(c.amount)} mm`;
    case "selectShape":
      return `${c.shape === "rect" ? "Rectangular" : "Elliptical"} selection ${num(c.rect.width)} × ${num(c.rect.height)} mm at ${num(c.rect.x)}, ${num(c.rect.y)}${MODE_TEXT[c.mode]}`;
    case "selectLasso":
      return `Lasso selection (${plural(c.points.length, "point")})${MODE_TEXT[c.mode]}`;
    case "addMask":
      return `Add a layer mask (${MASK_TEXT[c.mask]})`;
    case "invertMask":
      return "Invert the layer mask";
    case "applyMask":
      return "Apply the layer mask";
    case "deleteMask":
      return "Delete the layer mask";
    case "clearPixels":
      return "Clear the selected pixels";
    case "layerViaCopy":
      return "Layer via Copy";
    case "rasterize":
      return "Rasterize the selected layer";
    case "convertToSmartObject":
      return "Convert to a smart object";
    case "duplicateLayers":
      return "Duplicate the selected layers";
    case "groupLayers":
      return "Group the selected layers";
    case "ungroupLayers":
      return "Ungroup";
    case "arrange":
      return c.to === "front" ? "Bring to front" : "Send to back";
    case "reorder":
      return c.direction === 1 ? "Bring forward" : "Send backward";
    case "align":
      return `Align ${ALIGN_TEXT[c.alignment]} to the ${c.target === "canvas" ? "label" : "selection"}`;
    case "distribute":
      return `Distribute ${c.direction === "horizontal" ? "horizontally" : "vertically"}`;
    case "colorMode":
      return `Change the mode to ${colorModeLabel(c.mode)}`;
  }
};

/** Settings people know by another name. */
const FIELD_NAMES: Record<string, string> = {
  opacity: "opacity",
  visible: "visibility",
  name: "name",
  text: "text",
  typography: "type",
  layerStyle: "layer style",
  adjustment: "adjustment settings",
  fill: "fill colour",
  border: "border",
  effects: "effects",
  flipX: "flip horizontal",
  flipY: "flip vertical",
  mask: "layer mask",
  filters: "smart filters",
  distort: "distortion",
  warp: "warp",
  crop: "crop",
  fit: "fit",
  prefix: "number prefix",
  suffix: "number suffix",
  padTo: "number digits",
  clip: "clipping",
  colorTag: "colour label",
  textMode: "text mode",
  textPath: "type on a path",
};
const fieldName = (key: string) => FIELD_NAMES[key] ?? key.replace(/([A-Z])/g, " $1").toLowerCase();

const patchText = (p: LayerPatch): string[] => {
  const out: string[] = [];
  for (const [k, v] of Object.entries(p.set)) {
    if (k === "opacity" && typeof v === "number") out.push(`opacity ${num(v)}%`);
    else if (k === "visible") out.push(v ? "show" : "hide");
    else if (k === "text" && typeof v === "string") out.push(`text “${v.length > 30 ? `${v.slice(0, 30)}…` : v}”`);
    else if (k === "name" && typeof v === "string") out.push(`rename to “${v}”`);
    else if (typeof v === "boolean") out.push(`${fieldName(k)} ${v ? "on" : "off"}`);
    else out.push(fieldName(k));
  }
  for (const [k, m] of Object.entries(p.merge)) {
    if (k === "layerStyle") {
      const styles = enabledStyles(m.set as never);
      out.push(styles.length ? `layer style: ${styles.map(styleLabel).join(", ")}` : "layer style");
    } else if (k === "typography") {
      const parts = Object.entries(m.set).map(([t, v]) => (t === "fontSize" ? `${num(v as number)} pt` : t === "color" ? String(v) : t === "fontFamily" ? String(v).split(",")[0].replace(/["']/g, "") : fieldName(t)));
      out.push(`type: ${parts.join(", ") || "changed"}`);
    } else out.push(fieldName(k));
  }
  for (const k of p.remove) {
    if (k === "opacity") out.push("opacity 100%");
    else out.push(`no ${fieldName(k)}`);
  }
  return out;
};

const transformText = (t: LayerTransform): string[] => {
  const out: string[] = [];
  if (Math.abs(t.sx - 1) > 1e-3 || Math.abs(t.sy - 1) > 1e-3) {
    out.push(Math.abs(t.sx - t.sy) < 1e-3 ? `scale ${num(t.sx * 100)}%` : `scale ${num(t.sx * 100)} × ${num(t.sy * 100)}%`);
  }
  if (Math.abs(t.dx) > 1e-3 || Math.abs(t.dy) > 1e-3) out.push(`move ${num(t.dx)}, ${num(t.dy)} mm`);
  if (Math.abs(t.rotate) > 1e-3) out.push(`rotate ${num(t.rotate)}°`);
  return out;
};

const TYPE_NAMES: Record<string, string> = {
  text: "text",
  number: "serial number",
  image: "image",
  shape: "shape",
  raster: "pixel",
  adjustment: "adjustment",
  smart: "smart object",
};
export const layerTypeName = (t: string) => TYPE_NAMES[t] ?? t;

/** One op in a sentence, for the step list. */
export const describeOp = (o: StepOp): string => {
  switch (o.op) {
    case "command":
      return describeCommand(o.command);
    case "editLayers": {
      const parts = [...(o.patch ? patchText(o.patch) : []), ...(o.transform ? transformText(o.transform) : [])];
      return `${targetText(o.target)}: ${parts.join(", ") || "no change"}`.replace(/^./, (c) => c.toUpperCase());
    }
    case "addLayer": {
      const el = o.element as Record<string, unknown>;
      const what =
        o.element.type === "adjustment" && typeof el.adjustment === "object" && el.adjustment
          ? `${String(el.name ?? "adjustment")} adjustment layer`
          : `${layerTypeName(o.element.type)} layer “${String(el.name ?? "Layer")}”`;
      return `Add a ${what}`;
    }
    case "deleteLayers":
      return `Delete ${targetText(o.target)}`;
    case "selectLayers":
      if (o.all) return "Select all layers";
      if (o.layers.length === 0 && o.groups.length === 0) return "Deselect layers";
      return `Select ${[...o.layers.map((n) => `“${n}”`), ...o.groups.map((n) => `group “${n}”`)].join(", ")}`;
    case "setDocument": {
      const p = o.patch;
      const parts: string[] = [];
      if (p.width !== undefined || p.height !== undefined) parts.push(`size ${p.width !== undefined ? num(p.width) : "…"} × ${p.height !== undefined ? num(p.height) : "…"} mm`);
      if (p.background !== undefined) parts.push(`background ${p.background}`);
      if (p.border !== undefined) parts.push("border");
      if (p.unit !== undefined) parts.push(`units ${p.unit}`);
      if (p.globalLight !== undefined) parts.push("global light");
      return `Document: ${parts.join(", ")}`;
    }
    case "addGuides":
      return `Add ${plural(o.guides.length, "guide")}`;
    case "clearGuides":
      return "Clear guides";
    case "unsupported":
      return o.reason;
  }
};

export const describeStep = (s: ActionStep): string => s.ops.map(describeOp).join(" · ");

/* ---------------------------------------------------------------------
 * Checking what is read back
 * ------------------------------------------------------------------ */

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown, fallback: number, lo = -1e6, hi = 1e6) => (typeof v === "number" && Number.isFinite(v) ? Math.min(Math.max(v, lo), hi) : fallback);
const pick = <T extends string>(v: unknown, options: readonly T[]): T | null => (typeof v === "string" && (options as readonly string[]).includes(v) ? (v as T) : null);
const cleanText = (v: unknown, max: number) =>
  // eslint-disable-next-line no-control-regex
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

const ELEMENT_TYPES: readonly ElementType[] = ["text", "number", "image", "shape", "raster", "adjustment", "smart"];
const SELECTION_MODES: readonly SelectionMode[] = ["new", "add", "subtract", "intersect"];
const MASK_KINDS: readonly AddMaskKind[] = ["reveal-all", "hide-all", "reveal-selection", "hide-selection"];
const MODIFY_KINDS: readonly ModifyKind[] = ["expand", "contract", "feather", "smooth", "border"];
const ALIGNMENTS: readonly Alignment[] = ["left", "hcenter", "right", "top", "vcenter", "bottom", "center"];
const SIMPLE_COMMANDS = [
  "selectAll",
  "deselect",
  "invertSelection",
  "reselect",
  "invertMask",
  "applyMask",
  "deleteMask",
  "clearPixels",
  "layerViaCopy",
  "rasterize",
  "convertToSmartObject",
  "duplicateLayers",
  "groupLayers",
  "ungroupLayers",
] as const;

const point = (v: unknown): Pt | null => (isRec(v) && typeof v.x === "number" && typeof v.y === "number" && Number.isFinite(v.x) && Number.isFinite(v.y) ? { x: finite(v.x, 0, -1e4, 1e4), y: finite(v.y, 0, -1e4, 1e4) } : null);

/** A command read back, made safe; null when it isn't one this editor has. */
export const normalizeCommand = (v: unknown): ActionCommand | null => {
  if (!isRec(v) || typeof v.type !== "string") return null;
  const simple = pick(v.type, SIMPLE_COMMANDS);
  if (simple) return { type: simple } as ActionCommand;
  switch (v.type) {
    case "filter": {
      const settings = normalizeFilterSettings(v.settings);
      return settings ? { type: "filter", settings } : null;
    }
    case "fill":
      return isRec(v.settings) ? { type: "fill", settings: normalizeFill(v.settings) } : null;
    case "modifySelection": {
      const modify = pick(v.modify, MODIFY_KINDS);
      return modify ? { type: "modifySelection", modify, amount: finite(v.amount, 1, 0, 500) } : null;
    }
    case "selectShape": {
      const shape = pick(v.shape, ["rect", "ellipse"] as const);
      const mode = pick(v.mode, SELECTION_MODES) ?? "new";
      if (!shape || !isRec(v.rect)) return null;
      const r = v.rect;
      return {
        type: "selectShape",
        shape,
        mode,
        rect: { x: finite(r.x, 0, -1e4, 1e4), y: finite(r.y, 0, -1e4, 1e4), width: finite(r.width, 1, 0, 1e4), height: finite(r.height, 1, 0, 1e4) },
      };
    }
    case "selectLasso": {
      const points = Array.isArray(v.points) ? v.points.slice(0, 5000).map(point).filter((p): p is Pt => !!p) : [];
      return points.length >= 3 ? { type: "selectLasso", points, mode: pick(v.mode, SELECTION_MODES) ?? "new" } : null;
    }
    case "addMask": {
      const mask = pick(v.mask, MASK_KINDS);
      return mask ? { type: "addMask", mask } : null;
    }
    case "arrange": {
      const to = pick(v.to, ["front", "back"] as const);
      return to ? { type: "arrange", to } : null;
    }
    case "reorder":
      return v.direction === 1 || v.direction === -1 ? { type: "reorder", direction: v.direction } : null;
    case "align": {
      const alignment = pick(v.alignment, ALIGNMENTS);
      return alignment ? { type: "align", alignment, target: pick(v.target, ["selection", "canvas"] as const) ?? "canvas" } : null;
    }
    case "distribute": {
      const direction = pick(v.direction, ["horizontal", "vertical"] as const);
      return direction ? { type: "distribute", direction } : null;
    }
    case "colorMode": {
      const mode = normalizeColorMode(v.mode);
      return mode ? { type: "colorMode", mode } : null;
    }
  }
  return null;
};

const NO_DESIGN = { id: "t", name: "t", width: 100, height: 100, unit: "mm", background: "#ffffff", border: { style: "none", width: 0, color: "#000000", radius: 0 }, elements: [] } as unknown as LabelDesign;

/** A layer of `type` with every setting at its default, to check a patch against. */
const templateOf = (type: ElementType): Rec => {
  const el = createElement(type, NO_DESIGN) as unknown as Rec;
  return { ...el, id: "t", ...(type === "smart" ? { sourceId: "s" } : {}) };
};

/** Settings that are the layer's identity, its place, or its box: never in a patch. */
const NOT_PATCHABLE = new Set(["id", "type", "groupId", "linkId", "sourceId", "x", "y", "width", "height", "rotation"]);

/**
 * A patch made safe for layers of `type`: applied to a default layer and
 * read back through the project validator, so a value that couldn't be
 * saved can't be set. A value the validator drops (it is the default) is
 * cleared instead. Null when nothing is left.
 */
export const sanitizeLayerPatch = (type: ElementType, patch: unknown): LayerPatch | null => {
  if (!isRec(patch)) return null;
  const set = isRec(patch.set) ? patch.set : {};
  const merge = isRec(patch.merge) ? patch.merge : {};
  const remove = Array.isArray(patch.remove) ? patch.remove.filter((k): k is string => typeof k === "string") : [];
  const template = templateOf(type);
  const trial: Rec = { ...template };
  for (const [k, v] of Object.entries(set)) if (!NOT_PATCHABLE.has(k)) trial[k] = v;
  const mergeOut: LayerPatch["merge"] = {};
  for (const [k, m] of Object.entries(merge)) {
    if (NOT_PATCHABLE.has(k) || !isRec(m)) continue;
    const mset = isRec(m.set) ? m.set : {};
    const mremove = Array.isArray(m.remove) ? m.remove.filter((x): x is string => typeof x === "string") : [];
    const base = isRec(template[k]) ? (template[k] as Rec) : {};
    trial[k] = { ...base, ...mset };
    for (const r of mremove) delete (trial[k] as Rec)[r];
    mergeOut[k] = { set: mset, remove: mremove };
  }
  const clean = normalizeElement(trial) as unknown as Rec | null;
  if (!clean || clean.type !== type) return null;
  const out: LayerPatch = { set: {}, merge: {}, remove: [] };
  for (const k of Object.keys(set)) {
    if (NOT_PATCHABLE.has(k)) continue;
    if (clean[k] !== undefined) out.set[k] = clean[k];
    else out.remove.push(k);
  }
  for (const [k, m] of Object.entries(mergeOut)) {
    const cleanGroup = clean[k];
    if (!isRec(cleanGroup)) continue;
    const s: Rec = {};
    for (const mk of Object.keys(m.set)) if (cleanGroup[mk] !== undefined) s[mk] = cleanGroup[mk];
    const r = m.remove.filter((mk) => cleanGroup[mk] === undefined);
    if (Object.keys(s).length || r.length) out.merge[k] = { set: s, remove: r };
  }
  for (const k of remove) if (!NOT_PATCHABLE.has(k) && !out.remove.includes(k) && !(k in out.set)) out.remove.push(k);
  return Object.keys(out.set).length || Object.keys(out.merge).length || out.remove.length ? out : null;
};

/** A layer to add, made safe. Adjustment layers keep no box: they take the whole document they land on. */
export const sanitizeNewLayer = (v: unknown): (Partial<LabelElement> & { type: ElementType }) | null => {
  if (!isRec(v)) return null;
  const type = pick(v.type, ELEMENT_TYPES);
  if (!type || type === "smart") return null;
  const clean = normalizeElement({ ...templateOf(type), ...v, id: "t", type }) as unknown as Rec | null;
  if (!clean) return null;
  const { id: _id, groupId: _g, linkId: _l, ...rest } = clean;
  void _id;
  void _g;
  void _l;
  if (type === "adjustment") {
    for (const k of ["x", "y", "width", "height", "rotation"]) delete rest[k];
  }
  return rest as Partial<LabelElement> & { type: ElementType };
};

const sanitizeTransform = (v: unknown): LayerTransform | undefined => {
  if (!isRec(v)) return undefined;
  const t = {
    sx: finite(v.sx, 1, 0.001, 1000),
    sy: finite(v.sy, 1, 0.001, 1000),
    dx: finite(v.dx, 0, -1e4, 1e4),
    dy: finite(v.dy, 0, -1e4, 1e4),
    rotate: finite(v.rotate, 0, -3600, 3600),
  };
  return t.sx === 1 && t.sy === 1 && t.dx === 0 && t.dy === 0 && t.rotate === 0 ? undefined : t;
};

const names = (v: unknown): string[] => (Array.isArray(v) ? v.map((n) => (typeof n === "string" ? n.slice(0, 120) : "")).filter(Boolean).slice(0, 200) : []);

const sanitizeTarget = (v: unknown): LayerTarget | null => {
  if (!isRec(v)) return null;
  if (v.kind === "selected") return { kind: "selected" };
  if (v.kind === "named") {
    const n = names(v.names);
    return n.length ? { kind: "named", names: n } : null;
  }
  return null;
};

const sanitizeDocPatch = (v: unknown): DocPatch | null => {
  if (!isRec(v)) return null;
  const out: DocPatch = {};
  if (v.width !== undefined) out.width = finite(v.width, 100, 1, 2000);
  if (v.height !== undefined) out.height = finite(v.height, 100, 1, 2000);
  if (v.unit === "mm" || v.unit === "cm") out.unit = v.unit;
  if (typeof v.background === "string" && /^(#[0-9a-f]{3,8}|transparent|rgba?\([\d\s.,%]+\))$/i.test(v.background.trim())) out.background = v.background.trim();
  if (v.border !== undefined) out.border = normalizeBorder(v.border);
  if (v.globalLight !== undefined) {
    const light = normalizeGlobalLight(v.globalLight);
    // The default light is stored as unset.
    out.globalLight = light ?? { angle: 120, altitude: 30 };
  }
  return Object.keys(out).length ? out : null;
};

/** One op read back, made safe; an op that can't be read becomes an unsupported one saying so. */
export const normalizeOp = (v: unknown): StepOp => {
  const bad = (why: string): StepOp => ({ op: "unsupported", reason: why });
  if (!isRec(v) || typeof v.op !== "string") return bad("This step couldn’t be read.");
  switch (v.op) {
    case "command": {
      const command = normalizeCommand(v.command);
      return command ? { op: "command", command } : bad("This step uses a command this version of the editor doesn’t have, or its settings couldn’t be read.");
    }
    case "editLayers": {
      const target = sanitizeTarget(v.target);
      const layerType = pick(v.layerType, ELEMENT_TYPES);
      if (!target || !layerType) return bad("This layer edit couldn’t be read.");
      const patch = v.patch === undefined ? undefined : sanitizeLayerPatch(layerType, v.patch) ?? undefined;
      const transform = sanitizeTransform(v.transform);
      return patch || transform ? { op: "editLayers", target, layerType, ...(patch ? { patch } : {}), ...(transform ? { transform } : {}) } : bad("This layer edit had nothing in it that could be read.");
    }
    case "addLayer": {
      const element = sanitizeNewLayer(v.element);
      return element ? { op: "addLayer", element } : bad("The layer this step adds couldn’t be read.");
    }
    case "deleteLayers": {
      const target = sanitizeTarget(v.target);
      return target ? { op: "deleteLayers", target } : bad("This step couldn’t be read.");
    }
    case "selectLayers":
      return { op: "selectLayers", ...(v.all === true ? { all: true } : {}), layers: names(v.layers), groups: names(v.groups) };
    case "setDocument": {
      const patch = sanitizeDocPatch(v.patch);
      return patch ? { op: "setDocument", patch } : bad("This document change couldn’t be read.");
    }
    case "addGuides": {
      const guides = Array.isArray(v.guides)
        ? v.guides
            .slice(0, 200)
            .filter(isRec)
            .map((g): GuideSpec | null => {
              const orientation = pick(g.orientation, ["horizontal", "vertical"] as const);
              if (!orientation || typeof g.position !== "number" || !Number.isFinite(g.position)) return null;
              return { orientation, position: finite(g.position, 0, -2000, 4000), ...(typeof g.color === "string" && /^#[0-9a-f]{6}$/i.test(g.color) ? { color: g.color } : {}) };
            })
            .filter((g): g is GuideSpec => !!g)
        : [];
      return guides.length ? { op: "addGuides", guides } : bad("The guides this step adds couldn’t be read.");
    }
    case "clearGuides":
      return { op: "clearGuides" };
    case "unsupported":
      return bad(cleanText(v.reason, 300) || "This step can’t be played back.");
  }
  return bad("This step uses something this version of the editor doesn’t have.");
};

export const normalizeStep = (v: unknown): ActionStep | null => {
  if (!isRec(v)) return null;
  const ops = Array.isArray(v.ops) ? v.ops.slice(0, MAX_OPS).map(normalizeOp) : [];
  if (ops.length === 0) return null;
  const step: ActionStep = {
    id: typeof v.id === "string" && v.id ? v.id.slice(0, 64) : newActionId("s"),
    label: cleanText(v.label, 120) || "Step",
    enabled: v.enabled !== false,
    ops,
  };
  // A step that can't be played is kept, and off, so the action shows what it held.
  if (isUnsupported(step)) step.enabled = false;
  return step;
};

export const cleanActionName = (v: unknown) => cleanText(v, ACTION_NAME_MAX);

export const normalizeAction = (v: unknown): ActionDef | null => {
  if (!isRec(v)) return null;
  const name = cleanActionName(v.name);
  if (!name) return null;
  const seen = new Set<string>();
  const steps = (Array.isArray(v.steps) ? v.steps.slice(0, MAX_STEPS) : [])
    .map(normalizeStep)
    .filter((s): s is ActionStep => !!s)
    .map((s) => {
      // Step ids only need to be unique within their action.
      let id = s.id;
      while (seen.has(id)) id = `${id}_`;
      seen.add(id);
      return { ...s, id };
    });
  return {
    id: typeof v.id === "string" && v.id ? v.id.slice(0, 64) : newActionId(),
    name,
    steps,
    created: typeof v.created === "number" && Number.isFinite(v.created) ? v.created : 0,
  };
};

/* ---------------------------------------------------------------------
 * Built-in actions
 * ------------------------------------------------------------------ */

const step = (label: string, ...ops: StepOp[]): ActionStep => ({ id: label.toLowerCase().replace(/\W+/g, "-"), label, enabled: true, ops });

/** A few ready to play. Their steps aren't shown: only the user's own actions are opened up. */
export const BUILT_IN_ACTIONS: ActionDef[] = [
  {
    id: "builtin:black-white",
    name: "Black & white look",
    builtIn: true,
    created: 0,
    steps: [step("New Adjustment Layer", { op: "addLayer", element: { type: "adjustment", name: "Black & White", adjustment: createAdjustment("blackWhite") } as Partial<LabelElement> & { type: ElementType } })],
  },
  {
    id: "builtin:soft-shadow",
    name: "Soft drop shadow",
    builtIn: true,
    created: 0,
    steps: [
      step("Layer Style", {
        op: "editLayers",
        target: { kind: "selected" },
        layerType: "shape",
        patch: { set: {}, merge: { layerStyle: { set: { dropShadow: { ...defaultStyle("dropShadow"), opacity: 35, distance: 1.2, size: 2.5 } }, remove: [] } }, remove: [] },
      }),
    ],
  },
  {
    id: "builtin:blur",
    name: "Gaussian blur (2 px)",
    builtIn: true,
    created: 0,
    steps: [step("Gaussian Blur", { op: "command", command: { type: "filter", settings: { kind: "gaussianBlur", radius: 2 } as FilterSettings } })],
  },
  {
    id: "builtin:centre",
    name: "Centre on the label",
    builtIn: true,
    created: 0,
    steps: [step("Align", { op: "command", command: { type: "align", alignment: "center", target: "canvas" } })],
  },
];
