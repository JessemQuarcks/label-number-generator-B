/**
 * Filter ▸ Vanishing Point: its settings — the tools, their options, the
 * limits — and the small things the editor needs at startup (a default, a
 * label). vpGeometry.ts works the planes out; vanishingPointRender.ts
 * replays the edits on them.
 */
import type { VanishingPointSettings, VpChildPlane, VpHeal, VpOp, VpPlane, VpRootPlane, VpTool } from "../../types";

export const VP_LIMITS = {
  planes: 24,
  ops: 400,
  images: 12,
  measures: 40,
  /** Points along one stroke (x, y pairs: twice as many numbers). */
  strokePoints: 4000,
  gridSize: { min: 1, max: 1000 },
  angle: { min: 1, max: 359 },
  diameter: { min: 1, max: 500 },
  hardness: { min: 0, max: 100 },
  opacity: { min: 0, max: 100 },
  feather: { min: 0, max: 50 },
  scale: { min: 0.01, max: 100 },
  /** The longer side of a pasted picture, in pixels: bigger ones are shrunk on the way in. */
  imageMax: 1600,
} as const;

export interface VpToolDef {
  tool: VpTool;
  label: string;
  key: string;
  description: string;
}

export const VP_TOOLS: VpToolDef[] = [
  { tool: "editPlane", label: "Edit Plane Tool", key: "V", description: "Select a plane; drag a corner to reshape it, an edge to stretch it. Ctrl-drag an edge to tear off a plane at right angles; Alt-drag a torn-off plane's far edge to swing it." },
  { tool: "createPlane", label: "Create Plane Tool", key: "C", description: "Click the four corners of a flat, rectangular thing in the picture — a wall, a floor, the side of a box. Backspace takes the last corner back." },
  { tool: "marquee", label: "Marquee Tool", key: "M", description: "Drag a selection on a plane. Alt-drag it to copy what's in it somewhere else; Ctrl-drag to fill it from somewhere else. It follows the planes around corners." },
  { tool: "stamp", label: "Stamp Tool", key: "S", description: "Alt-click a plane to set where to copy from, then paint with it — in perspective, on any plane." },
  { tool: "brush", label: "Brush Tool", key: "B", description: "Paint a colour on a plane, in perspective. Heal takes on the shading underneath." },
  { tool: "transform", label: "Transform Tool", key: "T", description: "Move, scale and turn a floating selection (a copy, or something pasted) by its handles. Flip and Flop mirror it." },
  { tool: "eyedropper", label: "Eyedropper Tool", key: "I", description: "Click the picture to take a colour for the Brush." },
  { tool: "measure", label: "Measure Tool", key: "R", description: "Drag on a plane to measure a distance and an angle on it. Type a length you know to scale every measurement." },
  { tool: "hand", label: "Hand Tool", key: "H", description: "Drag to move around the picture. Hold Space with any tool." },
  { tool: "zoom", label: "Zoom Tool", key: "Z", description: "Click to zoom in, Alt-click to zoom out." },
];

export const vpToolDef = (tool: VpTool) => VP_TOOLS.find((t) => t.tool === tool) ?? VP_TOOLS[0];

export const VP_HEAL: { value: VpHeal; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "luminance", label: "Luminance" },
  { value: "on", label: "On" },
];

export const isRootPlane = (p: VpPlane): p is VpRootPlane => "quad" in p;
export const isChildPlane = (p: VpPlane): p is VpChildPlane => "parent" in p;

let counter = 0;
export const vpId = (prefix = "vp") => {
  counter = (counter + 1) % 0x7fffffff;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}`;
};

export const defaultVanishingPoint = (): VanishingPointSettings => ({
  kind: "vanishingPoint",
  refWidth: 0,
  refHeight: 0,
  planes: [],
  ops: [],
  images: [],
  measures: [],
  gridSize: 64,
  measureScale: 1,
  renderGrids: false,
  renderMeasurements: false,
});

/** Does it change the picture at all? */
export const vanishingPointActive = (s: VanishingPointSettings) =>
  s.ops.length > 0 || (s.planes.length > 0 && (s.renderGrids || (s.renderMeasurements && s.measures.length > 0)));

const OP_NAMES: Record<VpOp["type"], [string, string]> = {
  stamp: ["stamp stroke", "stamp strokes"],
  brush: ["brush stroke", "brush strokes"],
  float: ["moved selection", "moved selections"],
  paste: ["pasted picture", "pasted pictures"],
};

/** "2 planes · 3 stamp strokes · 1 pasted picture" */
export const vanishingPointLabel = (s: VanishingPointSettings): string => {
  if (!s.planes.length && !s.ops.length) return "No planes";
  const parts = [`${s.planes.length} plane${s.planes.length === 1 ? "" : "s"}`];
  for (const type of ["stamp", "brush", "float", "paste"] as const) {
    const n = s.ops.filter((o) => o.type === type).length;
    if (n) parts.push(`${n} ${OP_NAMES[type][n === 1 ? 0 : 1]}`);
  }
  if (s.renderGrids) parts.push("grids");
  if (s.renderMeasurements && s.measures.length) parts.push("measurements");
  return parts.join(" · ");
};

/** The planes that hang off `id`, however far down. */
export const planeDescendants = (planes: VpPlane[], id: string): string[] => {
  const out: string[] = [];
  const walk = (parent: string) => {
    for (const p of planes) {
      if (isChildPlane(p) && p.parent === parent && !out.includes(p.id)) {
        out.push(p.id);
        walk(p.id);
      }
    }
  };
  walk(id);
  return out;
};

/** The root plane a plane's surface belongs to. */
export const planeRoot = (planes: VpPlane[], id: string): string | null => {
  let cur = planes.find((p) => p.id === id);
  for (let guard = 0; cur && guard < 64; guard += 1) {
    if (isRootPlane(cur)) return cur.id;
    const parent: string = cur.parent;
    cur = planes.find((p) => p.id === parent);
  }
  return null;
};

/** Delete a plane, the planes torn off it and — for a root — every edit made on its surface. */
export const removePlane = (s: VanishingPointSettings, id: string): VanishingPointSettings => {
  const plane = s.planes.find((p) => p.id === id);
  if (!plane) return s;
  const gone = new Set([id, ...planeDescendants(s.planes, id)]);
  const planes = s.planes.filter((p) => !gone.has(p.id));
  if (!isRootPlane(plane)) return { ...s, planes };
  const ops = s.ops.filter((o) => o.group !== id && !((o.type === "stamp" || o.type === "float") && o.srcGroup === id));
  const used = new Set(ops.flatMap((o) => (o.type === "paste" ? [o.image] : [])));
  return { ...s, planes, ops, images: s.images.filter((i) => used.has(i.id)), measures: s.measures.filter((m) => m.group !== id) };
};

/** How many edits live on a root plane's surface (what deleting it would take with it). */
export const editsOnPlane = (s: VanishingPointSettings, id: string) =>
  s.ops.filter((o) => o.group === id || ((o.type === "stamp" || o.type === "float") && o.srcGroup === id)).length;
