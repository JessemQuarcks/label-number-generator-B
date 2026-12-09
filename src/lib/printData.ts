/**
 * Print runs driven by a spreadsheet: every row is one label, and the columns
 * pointed at text layers replace what those layers say. Without data a run is
 * the plain numbered series (see `numbering`).
 */
import type { LabelDesign, LabelElement, PrintData, PrintSettings, TextElement } from "../types";

/** Columns a run can keep — each needs a layer to show it, so more is never useful. */
export const MAX_DATA_COLUMNS = 40;
export const MAX_CELL_LENGTH = 2000;

/** A layer a column can be pointed at. */
export type DataLayer = Extract<LabelElement, { type: "text" | "number" }>;

export const dataLayers = (design: LabelDesign): DataLayer[] =>
  design.elements.filter((e): e is DataLayer => e.type === "text" || e.type === "number");

/** The data driving this design's run, or null when it prints the numbered series. */
export const activeData = (print: PrintSettings, design: LabelDesign): PrintData | null =>
  print.data && print.data.designId === design.id && print.data.rows.length > 0 ? print.data : null;

/** How many labels the run prints: one per row with data, else `count`. */
export const runLength = (print: PrintSettings, design: LabelDesign): number =>
  activeData(print, design)?.rows.length ?? print.count;

/**
 * The design as one row prints it. A mapped text layer says what its cell
 * says; a mapped serial-number layer shows its cell as written, in place of
 * the counted number. Every other layer is the same object as before, so a
 * label redraws only what the row changed.
 */
export const applyRow = (
  design: LabelDesign,
  mapping: Record<string, number>,
  row: readonly string[]
): LabelDesign => {
  let changed = false;
  const elements = design.elements.map((el): LabelElement => {
    if (el.type !== "text" && el.type !== "number") return el;
    const column = mapping[el.id];
    if (column === undefined || column < 0) return el;
    const text = row[column] ?? "";
    if (el.type === "text" && el.text === text) return el;
    changed = true;
    if (el.type === "text") return { ...el, text };
    // Drawn as text: same box and typography, the cell instead of the count.
    const asText: TextElement = { ...el, type: "text", text };
    return asText;
  });
  return changed ? { ...design, elements } : design;
};

export interface DataTable {
  columns: string[];
  rows: string[][];
}

/** Splits parsed CSV rows into column names and data rows. */
export const toTable = (raw: string[][], hasHeader: boolean): DataTable => {
  const width = raw[0]?.length ?? 0;
  const numbered = Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  if (!hasHeader) return { columns: numbered, rows: raw };
  return {
    columns: numbered.map((fallback, i) => raw[0][i] || fallback),
    rows: raw.slice(1),
  };
};

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * A first guess at which column feeds which layer: a column named like the
 * layer ("Batch" → the layer "Batch"), or like what the layer says.
 */
export const guessMapping = (layers: DataLayer[], columns: string[]): Record<string, number> => {
  const mapping: Record<string, number> = {};
  const names = columns.map(norm);
  const taken = new Set<number>();
  for (const layer of layers) {
    const wanted = [norm(layer.name), layer.type === "text" ? norm(layer.text) : ""].filter(Boolean);
    const index = names.findIndex((name, i) => name !== "" && !taken.has(i) && wanted.includes(name));
    if (index >= 0) {
      mapping[layer.id] = index;
      taken.add(index);
    }
  }
  return mapping;
};

/**
 * The run's data, ready to keep: only the columns some layer of the design
 * shows, re-indexed, and mappings to layers that no longer exist dropped.
 */
export const buildPrintData = (
  design: LabelDesign,
  fileName: string,
  table: DataTable,
  mapping: Record<string, number>
): PrintData => {
  const ids = new Set(dataLayers(design).map((l) => l.id));
  const used: number[] = [];
  const kept: Record<string, number> = {};
  for (const [id, column] of Object.entries(mapping)) {
    if (!ids.has(id) || column < 0 || column >= table.columns.length) continue;
    let at = used.indexOf(column);
    if (at < 0) {
      if (used.length >= MAX_DATA_COLUMNS) continue;
      at = used.push(column) - 1;
    }
    kept[id] = at;
  }
  return {
    fileName,
    designId: design.id,
    columns: used.map((c) => table.columns[c]),
    rows: table.rows.map((row) => used.map((c) => (row[c] ?? "").slice(0, MAX_CELL_LENGTH))),
    mapping: kept,
  };
};

export interface Paper {
  id: string;
  label: string;
  /** mm */
  width: number;
  height: number;
}

export const PAPERS: Paper[] = [
  { id: "a4", label: "A4", width: 210, height: 297 },
  { id: "letter", label: "US Letter", width: 215.9, height: 279.4 },
  { id: "a4-landscape", label: "A4 landscape", width: 297, height: 210 },
  { id: "letter-landscape", label: "US Letter landscape", width: 279.4, height: 215.9 },
];

/** The page margin the print stylesheet sets (`@page` in index.css), in mm. */
export const PAGE_MARGIN = 8;

/**
 * How the print sheet fills a page: labels flow left to right and wrap, `gap`
 * apart, inside the page margin. A label larger than the page still gets a
 * page to itself.
 */
export const sheetLayout = (
  label: { width: number; height: number },
  gap: number,
  paper: Paper
): { columns: number; rows: number; perPage: number } => {
  // A hair of slack: 3 × 70 mm must fit a 210 mm page however the sums round.
  const fit = (space: number, size: number) => Math.max(1, Math.floor((space + gap + 1e-6) / (size + gap)));
  const columns = fit(paper.width - 2 * PAGE_MARGIN, label.width);
  const rows = fit(paper.height - 2 * PAGE_MARGIN, label.height);
  return { columns, rows, perPage: columns * rows };
};
