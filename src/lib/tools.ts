export type ToolId =
  | "move"
  | "hand"
  | "zoom"
  | "marquee-rect"
  | "marquee-ellipse"
  | "lasso"
  | "lasso-poly"
  | "object-select"
  | "quick-select"
  | "magic-wand"
  | "text"
  | "number"
  | "shape"
  | "brush"
  | "eraser"
  | "clone-stamp"
  | "spot-heal"
  | "paint-bucket"
  | "remove"
  | "crop"
  | "pen"
  | "freeform-pen"
  | "content-aware-trace"
  | "curvature-pen"
  | "add-anchor"
  | "delete-anchor"
  | "convert-point"
  | "path-select"
  | "direct-select";

export interface ToolDef {
  id: ToolId;
  label: string;
  /** Single key that selects the tool, shown in tooltips and menus. */
  shortcut: string;
  /** One-line hint for the status bar. */
  hint: string;
}

export const TOOLS: ToolDef[] = [
  {
    id: "move",
    label: "Move",
    shortcut: "V",
    hint: "Click to select · Shift-click to add · drag empty space to marquee · right-click to pick from the layers under the pointer · Ctrl+T to transform",
  },
  {
    id: "hand",
    label: "Hand",
    shortcut: "H",
    hint: "Drag to pan the view · hold Space with any tool to pan",
  },
  {
    id: "zoom",
    label: "Zoom",
    shortcut: "Z",
    hint: "Click to zoom in · Alt-click to zoom out · Alt+scroll zooms with any tool",
  },
  {
    id: "marquee-rect",
    label: "Rectangular marquee",
    shortcut: "M",
    hint: "Drag to select · Shift adds (or squares a new one) · Alt subtracts (or draws from the centre) · Shift+Alt intersects · Shift+M for ellipse",
  },
  {
    id: "marquee-ellipse",
    label: "Elliptical marquee",
    shortcut: "M",
    hint: "Drag to select an ellipse · Shift adds · Alt subtracts · Shift+Alt intersects · Shift+M for rectangle",
  },
  {
    id: "lasso",
    label: "Lasso",
    shortcut: "L",
    hint: "Drag around an area to select it freehand · release to close · Shift adds · Alt subtracts · Shift+L for polygonal",
  },
  {
    id: "lasso-poly",
    label: "Polygonal lasso",
    shortcut: "L",
    hint: "Click to place corners · click the start, double-click or Enter to close · Backspace removes a corner · Esc cancels",
  },
  {
    id: "object-select",
    label: "Object selection",
    shortcut: "W",
    hint: "AI: click an object to select it, or drag a box around one · Shift-click adds more objects · Alt-click subtracts",
  },
  {
    id: "quick-select",
    label: "Quick selection",
    shortcut: "W",
    hint: "Paint over an area to select it · Shift paints more in · Alt paints out · [ ] brush size · AI assist in the options bar",
  },
  {
    id: "magic-wand",
    label: "Magic wand",
    shortcut: "W",
    hint: "Click a colour to select it · Tolerance and Contiguous in the options bar · Shift adds · Alt subtracts",
  },
  {
    id: "text",
    label: "Text",
    shortcut: "T",
    hint: "Click to place text, or drag to draw a text box · click a path to set type along it · click existing text to edit it",
  },
  {
    id: "number",
    label: "Serial number",
    shortcut: "N",
    hint: "Click or drag to place the number that increments on every printed label",
  },
  {
    id: "shape",
    label: "Shape",
    shortcut: "U",
    hint: "Drag to draw · Shift for equal sides · right-click the tool or press Shift+U for more shapes",
  },
  {
    id: "pen",
    label: "Pen",
    shortcut: "P",
    hint: "Click for a corner, drag for a curve · click the first anchor to close · Shift: 45° · Alt-drag a handle to break it · Ctrl: direct select · Enter or Esc finishes · Backspace removes the last anchor",
  },
  {
    id: "freeform-pen",
    label: "Freeform pen",
    shortcut: "P",
    hint: "Drag to draw a path freehand; it is fitted with smooth curves · finish on the start to close · Magnetic (options bar) snaps to edges: click, then move along an edge; double-click or Enter finishes",
  },
  {
    id: "content-aware-trace",
    label: "Content-aware tracing",
    shortcut: "P",
    hint: "Hover an edge in the picture to see it highlighted, click to trace it as a path · Shift-click adds more edges · Detail in the options bar",
  },
  {
    id: "curvature-pen",
    label: "Curvature pen",
    shortcut: "P",
    hint: "Click to place points; the curve flows through them · double-click a point for a corner · drag a point to move it · click a segment to add a point · Delete removes the selected point · Esc finishes",
  },
  {
    id: "add-anchor",
    label: "Add anchor point",
    shortcut: "P",
    hint: "Click a segment of the path to add an anchor (the shape is kept) · drag right away to move it",
  },
  {
    id: "delete-anchor",
    label: "Delete anchor point",
    shortcut: "P",
    hint: "Click an anchor to remove it; its neighbours are joined by a curve as close to the old shape as possible",
  },
  {
    id: "convert-point",
    label: "Convert point",
    shortcut: "P",
    hint: "Click a smooth anchor to make it a corner · drag from an anchor to pull out smooth handles · drag a handle to move it on its own",
  },
  {
    id: "path-select",
    label: "Path selection",
    shortcut: "A",
    hint: "Click a path or shape to select whole components · Shift adds · drag to move · Alt-drag copies · drag on empty space to marquee · Delete removes",
  },
  {
    id: "direct-select",
    label: "Direct selection",
    shortcut: "A",
    hint: "Click or marquee anchors to select them · drag anchors, handles or segments to reshape · Alt-drag a handle breaks it · arrows nudge · Delete removes anchors",
  },
  {
    id: "brush",
    label: "Brush",
    shortcut: "B",
    hint: "Paint on a pixel layer (one is made if needed) · [ ] size · Shift+[ ] hardness · Shift-click draws a straight line · X swaps colours",
  },
  {
    id: "eraser",
    label: "Eraser",
    shortcut: "E",
    hint: "Erase pixels from the selected pixel layer with the current brush · [ ] size",
  },
  {
    id: "clone-stamp",
    label: "Clone stamp",
    shortcut: "S",
    hint: "Alt-click to set the source, then paint to copy it · Aligned keeps the offset between strokes · Sample: current layer, current & below, or all layers · [ ] size · Shift+[ ] hardness",
  },
  {
    id: "spot-heal",
    label: "Spot healing brush",
    shortcut: "J",
    hint: "Paint over a blemish or spot to heal it from its surroundings · Type: content-aware, create texture or proximity match · Sample all layers heals onto an empty layer · [ ] size · Shift+J for Remove",
  },
  {
    id: "paint-bucket",
    label: "Paint bucket",
    shortcut: "G",
    hint: "Click to fill similar colours with the foreground colour or a pattern · Tolerance, Contiguous and All layers in the options bar · stays inside any selection · Shift+F5 opens Fill…",
  },
  {
    id: "remove",
    label: "Remove",
    shortcut: "J",
    hint: "AI: paint over something to remove it — the gap is filled from its surroundings · [ ] brush size",
  },
  {
    id: "crop",
    label: "Crop",
    shortcut: "C",
    hint: "Click an image, drag its handles to crop · Enter applies · Esc cancels",
  },
];

export const toolById = (id: ToolId): ToolDef =>
  TOOLS.find((t) => t.id === id) ?? TOOLS[0];

export const toolForKey = (key: string): ToolId | null =>
  TOOLS.find((t) => t.shortcut.toLowerCase() === key.toLowerCase())?.id ?? null;

/**
 * Tools that share a toolbar slot and a shortcut, as in Photoshop: the slot
 * shows the last one used, its key picks it, Shift+key cycles through them.
 */
export interface ToolFamily {
  id: string;
  label: string;
  tools: ToolId[];
  /** The tools Shift+key cycles through, when not all of them (as Shift+P skips the anchor tools). */
  cycle?: ToolId[];
}

export const TOOL_FAMILIES: ToolFamily[] = [
  { id: "marquee", label: "Marquee tools", tools: ["marquee-rect", "marquee-ellipse"] },
  { id: "lasso", label: "Lasso tools", tools: ["lasso", "lasso-poly"] },
  { id: "select", label: "Selection tools", tools: ["object-select", "quick-select", "magic-wand"] },
  {
    id: "pen",
    label: "Pen tools",
    tools: ["pen", "freeform-pen", "content-aware-trace", "curvature-pen", "add-anchor", "delete-anchor", "convert-point"],
    cycle: ["pen", "freeform-pen", "content-aware-trace", "curvature-pen"],
  },
  { id: "pathSelect", label: "Path selection tools", tools: ["path-select", "direct-select"] },
  { id: "heal", label: "Healing tools", tools: ["spot-heal", "remove"] },
];

/** The retouching tools: they paint with the brush tip but take their pixels from the picture. */
export const RETOUCH_TOOLS: ToolId[] = ["clone-stamp", "spot-heal"];

export const isRetouchTool = (tool: ToolId) => RETOUCH_TOOLS.includes(tool);

export const familyOf = (tool: ToolId): ToolFamily | undefined => TOOL_FAMILIES.find((f) => f.tools.includes(tool));

export const familyForKey = (key: string): ToolFamily | undefined => {
  const tool = toolForKey(key);
  return tool ? familyOf(tool) : undefined;
};

/** The family member after `tool`, wrapping. */
export const nextInFamily = (tool: ToolId): ToolId => {
  const family = familyOf(tool);
  if (!family) return tool;
  const ring = family.cycle ?? family.tools;
  const at = ring.indexOf(tool);
  return ring[(at + 1) % ring.length];
};

/** Tools that make or change the pixel selection. */
export const SELECTION_TOOLS: ToolId[] = [
  "marquee-rect",
  "marquee-ellipse",
  "lasso",
  "lasso-poly",
  "object-select",
  "quick-select",
  "magic-wand",
];

export const isSelectionTool = (tool: ToolId) => SELECTION_TOOLS.includes(tool);

/** The Pen tools and the path selection tools: they draw and edit vector paths. */
export const PATH_TOOLS: ToolId[] = [
  "pen",
  "freeform-pen",
  "content-aware-trace",
  "curvature-pen",
  "add-anchor",
  "delete-anchor",
  "convert-point",
  "path-select",
  "direct-select",
];

export const isPathTool = (tool: ToolId) => PATH_TOOLS.includes(tool);

/** Tools that create path components (and so care about Shape / Path mode). */
export const PATH_DRAWING_TOOLS: ToolId[] = ["pen", "freeform-pen", "content-aware-trace", "curvature-pen"];
