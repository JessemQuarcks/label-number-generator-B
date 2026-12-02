import type { Guide } from "../types";
import { asBoolean, asEnum, asNumber, isRecord } from "./sanitize";
import { newId, round } from "./units";

export type GuideOrientation = Guide["orientation"];

/** View ▸ Rulers / Show ▸ Guides and Guide options: how guides look and behave. */
export interface GuidePrefs {
  showRulers: boolean;
  showGuides: boolean;
  /** Locked guides can't be dragged, edited or deleted on the canvas. */
  locked: boolean;
  /** Moving, resizing and drawing layers snap to visible guides. */
  snap: boolean;
  color: string;
  style: "lines" | "dashed";
}

export const DEFAULT_GUIDE_PREFS: GuidePrefs = {
  showRulers: false,
  showGuides: true,
  locked: false,
  snap: true,
  color: "#00c8ff",
  style: "lines",
};

/** Guide colours offered by name, as in Photoshop's Guides preferences. */
export const GUIDE_COLORS: { label: string; value: string }[] = [
  { label: "Cyan", value: "#00c8ff" },
  { label: "Light blue", value: "#4a8cff" },
  { label: "Light red", value: "#ff4f4f" },
  { label: "Green", value: "#2fd65a" },
  { label: "Magenta", value: "#ff3ad8" },
  { label: "Yellow", value: "#ffd400" },
  { label: "Orange", value: "#ff8a1f" },
  { label: "Black", value: "#000000" },
];

const HEX = /^#[0-9a-f]{6}$/i;

export const normalizeGuidePrefs = (value: unknown): GuidePrefs => {
  const d = DEFAULT_GUIDE_PREFS;
  if (!isRecord(value)) return { ...d };
  return {
    showRulers: asBoolean(value.showRulers, d.showRulers),
    showGuides: asBoolean(value.showGuides, d.showGuides),
    locked: asBoolean(value.locked, d.locked),
    snap: asBoolean(value.snap, d.snap),
    color: typeof value.color === "string" && HEX.test(value.color) ? value.color : d.color,
    style: asEnum(value.style, ["lines", "dashed"] as const, d.style),
  };
};

/** Guides may sit off the label, but not absurdly far. */
const GUIDE_LIMIT_MM = 10000;
export const MAX_GUIDES = 500;

/** Stored guides, read defensively: broken entries are dropped. */
export const normalizeGuides = (value: unknown): Guide[] => {
  if (!Array.isArray(value)) return [];
  const out: Guide[] = [];
  for (const raw of value.slice(0, MAX_GUIDES)) {
    if (!isRecord(raw)) continue;
    const position = asNumber(raw.position, Number.NaN);
    if (!Number.isFinite(position)) continue;
    const orientation = asEnum(raw.orientation, ["horizontal", "vertical"] as const, "vertical");
    out.push({
      id: typeof raw.id === "string" && raw.id ? raw.id.slice(0, 100) : newId(),
      orientation,
      position: round(Math.min(Math.max(position, -GUIDE_LIMIT_MM), GUIDE_LIMIT_MM), 3),
      ...(typeof raw.color === "string" && HEX.test(raw.color) ? { color: raw.color } : {}),
      ...(typeof raw.layerId === "string" && raw.layerId ? { layerId: raw.layerId.slice(0, 100) } : {}),
    });
  }
  return out;
};

export const makeGuide = (
  orientation: GuideOrientation,
  position: number,
  extra: Partial<Pick<Guide, "color" | "layerId">> = {}
): Guide => ({
  id: newId(),
  orientation,
  position: round(position, 3),
  ...(extra.color ? { color: extra.color } : {}),
  ...(extra.layerId ? { layerId: extra.layerId } : {}),
});

const sameLine = (a: Guide, b: Guide) => a.orientation === b.orientation && Math.abs(a.position - b.position) < 0.001;

/** `existing` plus `added`, skipping any that would sit on a guide already there. */
export const mergeGuides = (existing: Guide[], added: Guide[]): Guide[] => {
  const out = existing.slice();
  for (const g of added) {
    if (!out.some((o) => sameLine(o, g))) out.push(g);
  }
  return out.slice(0, MAX_GUIDES);
};

/* ------------------------------------------------------------------ *
 * New Guide Layout
 * ------------------------------------------------------------------ */

export interface GuideTrack {
  enabled: boolean;
  count: number;
  /** Column width / row height in mm; 0 means "fill the space". */
  size: number;
  gutter: number;
}

export interface GuideLayout {
  columns: GuideTrack;
  rows: GuideTrack;
  margin: { enabled: boolean; top: number; left: number; bottom: number; right: number };
  /** Centre a fixed-width set of columns (and rows) in the space between the margins. */
  center: boolean;
  /** Replace the guides already on the design. */
  clearExisting: boolean;
}

export const DEFAULT_GUIDE_LAYOUT: GuideLayout = {
  columns: { enabled: true, count: 2, size: 0, gutter: 0 },
  rows: { enabled: false, count: 2, size: 0, gutter: 0 },
  margin: { enabled: false, top: 3, left: 3, bottom: 3, right: 3 },
  center: true,
  clearExisting: false,
};

/** Ready-made layouts for the New Guide Layout dialog. */
export const GUIDE_LAYOUT_PRESETS: { label: string; layout: GuideLayout }[] = [
  { label: "Default", layout: DEFAULT_GUIDE_LAYOUT },
  {
    label: "Centre lines",
    layout: {
      ...DEFAULT_GUIDE_LAYOUT,
      columns: { enabled: true, count: 2, size: 0, gutter: 0 },
      rows: { enabled: true, count: 2, size: 0, gutter: 0 },
    },
  },
  {
    label: "Thirds",
    layout: {
      ...DEFAULT_GUIDE_LAYOUT,
      columns: { enabled: true, count: 3, size: 0, gutter: 0 },
      rows: { enabled: true, count: 3, size: 0, gutter: 0 },
    },
  },
  {
    label: "3 mm safe margin",
    layout: {
      ...DEFAULT_GUIDE_LAYOUT,
      columns: { enabled: false, count: 1, size: 0, gutter: 0 },
      margin: { enabled: true, top: 3, left: 3, bottom: 3, right: 3 },
    },
  },
  {
    label: "4 columns, 4 mm gutter",
    layout: {
      ...DEFAULT_GUIDE_LAYOUT,
      columns: { enabled: true, count: 4, size: 0, gutter: 4 },
      margin: { enabled: true, top: 4, left: 4, bottom: 4, right: 4 },
    },
  },
  {
    label: "12 column grid",
    layout: {
      ...DEFAULT_GUIDE_LAYOUT,
      columns: { enabled: true, count: 12, size: 0, gutter: 2 },
      margin: { enabled: true, top: 5, left: 5, bottom: 5, right: 5 },
    },
  },
];

/** Positions along one axis: the margins, then each track's two edges. */
const trackPositions = (start: number, end: number, track: GuideTrack | null, center: boolean): number[] => {
  const out = [start, end];
  if (!track || track.count < 1) return out;
  const n = Math.round(track.count);
  const space = end - start;
  const gutter = Math.max(0, track.gutter);
  const size = track.size > 0 ? track.size : (space - gutter * (n - 1)) / n;
  if (!(size > 0)) return out;
  const total = size * n + gutter * (n - 1);
  const from = track.size > 0 && center ? start + (space - total) / 2 : start;
  for (let i = 0; i < n; i += 1) {
    const a = from + i * (size + gutter);
    out.push(a, a + size);
  }
  return out;
};

const unique = (values: number[]) => {
  const out: number[] = [];
  for (const v of values.map((x) => round(x, 3))) {
    if (!out.some((o) => Math.abs(o - v) < 0.001)) out.push(v);
  }
  return out.sort((a, b) => a - b);
};

/**
 * The guides a layout makes on a `width` × `height` mm label. Without margins
 * the label's own edges count as the margins, as in Photoshop, so they get
 * guides too — but only when there is something else to frame.
 */
export const layoutGuides = (layout: GuideLayout, width: number, height: number): Guide[] => {
  const m = layout.margin.enabled ? layout.margin : { top: 0, left: 0, bottom: 0, right: 0 };
  const left = Math.max(0, m.left);
  const right = width - Math.max(0, m.right);
  const top = Math.max(0, m.top);
  const bottom = height - Math.max(0, m.bottom);
  const guides: Guide[] = [];
  if (right > left && (layout.columns.enabled || layout.margin.enabled)) {
    const xs = trackPositions(left, right, layout.columns.enabled ? layout.columns : null, layout.center);
    for (const x of unique(xs)) guides.push(makeGuide("vertical", x));
  }
  if (bottom > top && (layout.rows.enabled || layout.margin.enabled)) {
    const ys = trackPositions(top, bottom, layout.rows.enabled ? layout.rows : null, layout.center);
    for (const y of unique(ys)) guides.push(makeGuide("horizontal", y));
  }
  return guides;
};

/** The design's guides after applying a layout. */
export const applyLayout = (existing: Guide[], layout: GuideLayout, width: number, height: number): Guide[] =>
  mergeGuides(layout.clearExisting ? [] : existing, layoutGuides(layout, width, height));

/* ------------------------------------------------------------------ *
 * New Guides from Shape
 * ------------------------------------------------------------------ */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Edges and centre lines of a layer's box: six guides, tagged with the layer. */
export const guidesFromBox = (box: Box, layerId?: string): Guide[] => {
  const extra = layerId ? { layerId } : {};
  return [
    makeGuide("vertical", box.x, extra),
    makeGuide("vertical", box.x + box.width / 2, extra),
    makeGuide("vertical", box.x + box.width, extra),
    makeGuide("horizontal", box.y, extra),
    makeGuide("horizontal", box.y + box.height / 2, extra),
    makeGuide("horizontal", box.y + box.height, extra),
  ];
};

/* ------------------------------------------------------------------ *
 * Snapping
 * ------------------------------------------------------------------ */

/** Screen px within which an edge snaps to a guide. */
export const SNAP_PX = 6;

/**
 * The smallest shift that puts one of `edges` on one of `lines`, if any is
 * within `tolerance` (mm). Used for the left/centre/right (or top/middle/
 * bottom) edges of whatever is being dragged.
 */
export const snapShift = (edges: number[], lines: number[], tolerance: number): number | null => {
  let best: number | null = null;
  for (const e of edges) {
    for (const l of lines) {
      const d = l - e;
      if (Math.abs(d) <= tolerance && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
  }
  return best;
};

/** A single value pulled onto the nearest line within `tolerance`. */
export const snapValue = (value: number, lines: number[], tolerance: number): number => {
  const shift = snapShift([value], lines, tolerance);
  return shift === null ? value : value + shift;
};

export const linesOf = (guides: Guide[], orientation: GuideOrientation): number[] =>
  guides.filter((g) => g.orientation === orientation).map((g) => g.position);

/* ------------------------------------------------------------------ *
 * Rulers
 * ------------------------------------------------------------------ */

const STEPS_MM = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];

/**
 * Ruler tick spacing for a zoom: `major` (mm) between numbered ticks, at
 * least ~50 screen px apart, and `minor` subdivisions at least 4 px apart
 * (or 0 for none). cm rulers number whole and half centimetres first.
 */
export const rulerSteps = (pxPerMm: number, minLabelPx = 50): { major: number; minor: number } => {
  const major = STEPS_MM.find((s) => s * pxPerMm >= minLabelPx) ?? STEPS_MM[STEPS_MM.length - 1];
  const lead = Number(String(major).replace(/[0.]/g, "")[0]);
  const divisions = lead === 5 ? [5] : lead === 2 ? [10, 4, 2] : [10, 5, 2];
  const parts = divisions.find((n) => (major / n) * pxPerMm >= 4);
  return { major, minor: parts ? major / parts : 0 };
};

/** Ruler tick values, in mm, from `fromMm` to `toMm` inclusive. */
export const ticksBetween = (fromMm: number, toMm: number, step: number): number[] => {
  if (!(step > 0) || !(toMm > fromMm)) return [];
  const first = Math.ceil(fromMm / step);
  const last = Math.floor(toMm / step);
  if (last - first > 5000) return [];
  const out: number[] = [];
  for (let i = first; i <= last; i += 1) out.push(round(i * step, 4));
  return out;
};
