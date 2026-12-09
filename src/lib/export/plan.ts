/**
 * File ▸ Export image or PDF…: everything about an export that can be worked
 * out without drawing — what is exported, how many pixels it is, where each
 * label sits on a sheet, what the files are called and roughly how big they
 * will be. The drawing itself is in `render.ts`.
 *
 * Sizes are physical first: a design is millimetres, so an export is
 * "millimetres at a resolution". Scale is the same number said another way —
 * 100 % is one pixel per CSS pixel, i.e. 96 DPI, the size on screen at 100 %
 * zoom.
 */
import type { LabelDesign, PrintSettings } from "../../types";
import type { Selection } from "../selection/mask";
import { sampleGray, selectionBounds } from "../selection/mask";
import type { Rgba } from "../selection/wand";
import { numberSeries } from "../numbering";
import type { Paper } from "../printData";
import { PAGE_MARGIN, PAPERS, activeData, applyRow, sheetLayout } from "../printData";

export type ExportFormat = "png" | "jpeg" | "webp" | "pdf";
export type ExportSource = "composite" | "selection" | "sheet";

export interface ExportSettings {
  format: ExportFormat;
  source: ExportSource;
  /** Output pixels per physical inch of the design. */
  dpi: number;
  /** 1–100, for the lossy formats (JPEG, WebP, and the pages of a PDF). */
  quality: number;
  /** Keep transparent areas transparent (PNG and WebP). Off: on white. */
  transparent: boolean;
  /** The paper a print sheet is laid out on (see `PAPERS`). */
  paperId: string;
}

/** What the editor has open, as the export sees it. */
export interface ExportJob {
  design: LabelDesign;
  /** The serial number the flattened label shows (the one on the canvas). */
  number: number;
  print: PrintSettings;
  /** The pixel selection (marching ants), if there is one. */
  selection: Selection | null;
  /** The selected layers, groups expanded to their members. */
  layerIds: string[];
}

export const FORMATS: { value: ExportFormat; label: string; extension: string; mime: string }[] = [
  { value: "png", label: "PNG", extension: "png", mime: "image/png" },
  { value: "jpeg", label: "JPEG", extension: "jpg", mime: "image/jpeg" },
  { value: "webp", label: "WebP", extension: "webp", mime: "image/webp" },
  { value: "pdf", label: "PDF", extension: "pdf", mime: "application/pdf" },
];

export const formatInfo = (format: ExportFormat) => FORMATS.find((f) => f.value === format) ?? FORMATS[0];

/** Formats with a quality setting. A PDF's pages are stored as JPEG. */
export const isLossy = (format: ExportFormat) => format !== "png";
/** Formats that can hold transparency. */
export const hasAlpha = (format: ExportFormat) => format === "png" || format === "webp";
/** Whether this export is drawn on white rather than left transparent. */
export const isOpaque = (s: Pick<ExportSettings, "format" | "transparent">) => !hasAlpha(s.format) || !s.transparent;

/** One CSS pixel per pixel: what "100 %" means. */
export const SCREEN_DPI = 96;
export const PRINT_DPI = 300;
export const MIN_DPI = 10;
export const MAX_DPI = 2400;
export const DPI_PRESETS = [96, 150, 300, 600];

export const scaleToDpi = (percent: number) => (percent / 100) * SCREEN_DPI;
export const dpiToScale = (dpi: number) => (dpi / SCREEN_DPI) * 100;
export const pxPerMmAt = (dpi: number) => dpi / 25.4;

export const DEFAULT_EXPORT: ExportSettings = {
  format: "png",
  source: "composite",
  dpi: PRINT_DPI,
  quality: 90,
  transparent: true,
  paperId: PAPERS[0].id,
};

/** Settings read back from storage: anything unusable falls back to the default. */
export const sanitizeSettings = (raw: unknown): ExportSettings => {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const num = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
  return {
    format: FORMATS.some((f) => f.value === r.format) ? (r.format as ExportFormat) : DEFAULT_EXPORT.format,
    source: r.source === "selection" || r.source === "sheet" ? r.source : "composite",
    dpi: num(r.dpi, MIN_DPI, MAX_DPI, DEFAULT_EXPORT.dpi),
    quality: Math.round(num(r.quality, 1, 100, DEFAULT_EXPORT.quality)),
    transparent: typeof r.transparent === "boolean" ? r.transparent : DEFAULT_EXPORT.transparent,
    paperId: PAPERS.some((p) => p.id === r.paperId) ? (r.paperId as string) : DEFAULT_EXPORT.paperId,
  };
};

export const paperOf = (settings: Pick<ExportSettings, "paperId">): Paper =>
  PAPERS.find((p) => p.id === settings.paperId) ?? PAPERS[0];

/* -------------------------------------------------------------------------
 * What "the selection" is
 * ---------------------------------------------------------------------- */

/**
 * The pixel selection wins when there is one — it is the more specific thing
 * to have made. Otherwise the selected layers, on their own.
 */
export const selectionKind = (job: Pick<ExportJob, "selection" | "layerIds">): "pixels" | "layers" | null =>
  job.selection && selectionBounds(job.selection) ? "pixels" : job.layerIds.length > 0 ? "layers" : null;

export interface PxRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The box of a pixel selection in output pixels: every pixel it touches, within the label. */
export const selectionRectPx = (sel: Selection, pxPerMm: number, width: number, height: number): PxRect | null => {
  const b = selectionBounds(sel);
  if (!b) return null;
  const k = pxPerMm / sel.pxPerMm;
  const x0 = Math.min(width - 1, Math.max(0, Math.floor(b.x0 * k)));
  const y0 = Math.min(height - 1, Math.max(0, Math.floor(b.y0 * k)));
  const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil(b.x1 * k)));
  const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil(b.y1 * k)));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
};

/**
 * `rect` cut out of a picture of the whole label, with the selection as its
 * alpha: soft (feathered) edges stay soft.
 */
export const cropToSelection = (img: Rgba, sel: Selection, rect: PxRect, pxPerMm: number): Rgba => {
  const out = new Uint8ClampedArray(rect.width * rect.height * 4);
  const k = sel.pxPerMm / pxPerMm;
  for (let y = 0; y < rect.height; y += 1) {
    const from = ((rect.y + y) * img.width + rect.x) * 4;
    out.set(img.data.subarray(from, from + rect.width * 4), y * rect.width * 4);
    const sy = (rect.y + y + 0.5) * k - 0.5;
    for (let x = 0; x < rect.width; x += 1) {
      const at = (y * rect.width + x) * 4 + 3;
      if (out[at] === 0) continue;
      const cover = sampleGray(sel.data, sel.width, sel.height, (rect.x + x + 0.5) * k - 0.5, sy);
      out[at] = Math.round((out[at] * cover) / 255);
    }
  }
  return { width: rect.width, height: rect.height, data: out };
};

/** The smallest box holding every pixel that is not fully transparent, or null if there is none. */
export const opaqueBounds = (img: Rgba): PxRect | null => {
  const { width, height, data } = img;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4 + 3;
    let first = -1;
    let last = -1;
    for (let x = 0; x < width; x += 1) {
      if (data[row + x * 4] !== 0) {
        if (first < 0) first = x;
        last = x;
      }
    }
    if (first < 0) continue;
    if (first < x0) x0 = first;
    if (last > x1) x1 = last;
    if (y < y0) y0 = y;
    y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
};

/* -------------------------------------------------------------------------
 * The print sheet
 * ---------------------------------------------------------------------- */

export interface SheetLabel {
  design: LabelDesign;
  number: number;
}

/**
 * The run as the print sheet prints it: `count` labels numbered from
 * `startNumber`, or one per row of the CSV attached to this design.
 */
export const sheetLabels = (design: LabelDesign, print: PrintSettings): SheetLabel[] => {
  const data = activeData(print, design);
  const designs = data ? data.rows.map((row) => applyRow(design, data.mapping, row)) : null;
  return numberSeries(designs ? { ...print, count: designs.length } : print).map((number, i) => ({
    design: designs?.[i] ?? design,
    number,
  }));
};

export interface SheetPlan {
  paper: Paper;
  columns: number;
  rows: number;
  perPage: number;
  pages: number;
}

export const sheetPlan = (
  label: { width: number; height: number },
  gap: number,
  paper: Paper,
  count: number
): SheetPlan => {
  const layout = sheetLayout(label, gap, paper);
  return { paper, ...layout, pages: Math.max(1, Math.ceil(count / layout.perPage)) };
};

/**
 * Where the first `count` labels of a page go, in output pixels — the same
 * flow as the print stylesheet: left to right, wrapping, `gap` apart, inside
 * the page margin.
 */
export const sheetPlacements = (
  label: { width: number; height: number },
  gap: number,
  plan: Pick<SheetPlan, "columns" | "perPage">,
  pxPerMm: number,
  count: number
): PxRect[] => {
  const width = Math.max(1, Math.round(label.width * pxPerMm));
  const height = Math.max(1, Math.round(label.height * pxPerMm));
  return Array.from({ length: Math.min(count, plan.perPage) }, (_, i) => ({
    x: Math.round((PAGE_MARGIN + (i % plan.columns) * (label.width + gap)) * pxPerMm),
    y: Math.round((PAGE_MARGIN + Math.floor(i / plan.columns) * (label.height + gap)) * pxPerMm),
    width,
    height,
  }));
};

/* -------------------------------------------------------------------------
 * How big it comes out
 * ---------------------------------------------------------------------- */

export interface ExportSize {
  /** Pixels of each image written. */
  width: number;
  height: number;
  /** The same, on paper. */
  widthMm: number;
  heightMm: number;
  /** Images written: the sheet's pages, otherwise one. */
  pages: number;
  /** The largest picture drawn on the way (a selection is cut from the whole label). */
  renderWidth: number;
  renderHeight: number;
  /** True when the size is an upper bound: selected layers are trimmed to what they draw. */
  upTo: boolean;
}

const px = (mm: number, pxPerMm: number) => Math.max(1, Math.round(mm * pxPerMm));

/** The size of what these settings export, or null when there is nothing to export (no selection). */
export const exportSize = (job: ExportJob, settings: ExportSettings): ExportSize | null => {
  const k = pxPerMmAt(settings.dpi);
  const { design } = job;
  const whole = { width: px(design.width, k), height: px(design.height, k) };
  if (settings.source === "sheet") {
    const paper = paperOf(settings);
    const plan = sheetPlan(design, job.print.gap, paper, sheetLabels(design, job.print).length);
    const page = { width: px(paper.width, k), height: px(paper.height, k) };
    return {
      ...page,
      widthMm: paper.width,
      heightMm: paper.height,
      pages: plan.pages,
      renderWidth: page.width,
      renderHeight: page.height,
      upTo: false,
    };
  }
  const full = {
    ...whole,
    widthMm: design.width,
    heightMm: design.height,
    pages: 1,
    renderWidth: whole.width,
    renderHeight: whole.height,
    upTo: false,
  };
  if (settings.source === "composite") return full;
  const kind = selectionKind(job);
  if (kind === "layers") return { ...full, upTo: true };
  const rect = kind === "pixels" && job.selection ? selectionRectPx(job.selection, k, whole.width, whole.height) : null;
  if (!rect) return null;
  return { ...full, width: rect.width, height: rect.height, widthMm: rect.width / k, heightMm: rect.height / k };
};

/** The most a browser canvas reliably holds. */
export const MAX_SIDE_PX = 16384;
export const MAX_AREA_PX = 64_000_000;

/** The highest resolution at which a picture of this physical size still fits a canvas. */
export const maxDpiFor = (widthMm: number, heightMm: number): number => {
  const bySide = (MAX_SIDE_PX * 25.4) / Math.max(widthMm, heightMm, 1e-6);
  const byArea = Math.sqrt(MAX_AREA_PX / Math.max(widthMm * heightMm, 1e-6)) * 25.4;
  return Math.floor(Math.min(bySide, byArea));
};

/** Why this size cannot be drawn, or null when it can. */
export const sizeProblem = (job: ExportJob, settings: ExportSettings, size: ExportSize): string | null => {
  const fits =
    size.renderWidth <= MAX_SIDE_PX && size.renderHeight <= MAX_SIDE_PX && size.renderWidth * size.renderHeight <= MAX_AREA_PX;
  if (fits) return null;
  const drawn = settings.source === "sheet" ? paperOf(settings) : job.design;
  const what = settings.source === "sheet" ? "A page this size" : "This label";
  return `${what} is too many pixels for the browser at ${formatNumber(settings.dpi)} DPI. The most it can draw is ${maxDpiFor(drawn.width, drawn.height)} DPI.`;
};

/* -------------------------------------------------------------------------
 * How big the file is
 * ---------------------------------------------------------------------- */

export interface Sample {
  pixels: number;
  bytes: number;
}

/**
 * The size of the full picture, from the same picture encoded small. With
 * two samples the growth is fitted (bytes ∝ pixelsᵖ): flat artwork grows
 * with its edges, p ≈ ½; photographs with their area, p ≈ 1. With one, p is
 * taken as 1.
 */
export const extrapolateBytes = (big: Sample, small: Sample | null, pixels: number): number => {
  if (big.pixels <= 0 || big.bytes <= 0) return 0;
  if (pixels <= big.pixels) return big.bytes * (pixels / big.pixels);
  let p = 1;
  if (small && small.bytes > 0 && small.pixels > 0 && small.pixels < big.pixels) {
    const fitted = Math.log(big.bytes / small.bytes) / Math.log(big.pixels / small.pixels);
    if (Number.isFinite(fitted)) p = Math.min(1, Math.max(0.5, fitted));
  }
  return big.bytes * (pixels / big.pixels) ** p;
};

/**
 * A guess from the pixel count alone, for where nothing can be drawn to
 * measure: typical bytes per pixel for label artwork.
 */
export const guessBytes = (format: ExportFormat, quality: number, pixels: number): number => {
  const q = Math.min(100, Math.max(1, quality)) / 100;
  const jpeg = 0.03 + 0.4 * q ** 3;
  const perPixel = format === "png" ? 0.4 : format === "webp" ? jpeg * 0.7 : jpeg;
  return Math.round(pixels * perPixel + 600);
};

const formatNumber = (n: number) => String(Math.round(n * 100) / 100);

export const formatBytes = (bytes: number): string => {
  if (bytes < 1000) return `${Math.max(0, Math.round(bytes))} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value >= 99.5 ? Math.round(value) : value >= 9.95 ? value.toFixed(1) : value.toFixed(2)} ${units[unit]}`;
};

/* -------------------------------------------------------------------------
 * File names
 * ---------------------------------------------------------------------- */

const safeName = (name: string) => name.replace(/[^\w\- ]+/g, "").trim() || "label";

export interface ExportNames {
  /** The file downloaded. */
  file: string;
  /** With several page images: the name of each inside the zip. */
  pages: string[];
}

/**
 * One file per export. A PDF holds every page; page images of a sheet that
 * runs to several pages go into one zip.
 */
export const exportNames = (designName: string, settings: Pick<ExportSettings, "format" | "source">, pages: number): ExportNames => {
  const ext = formatInfo(settings.format).extension;
  const suffix = settings.source === "selection" ? "-selection" : settings.source === "sheet" ? "-sheet" : "";
  const base = `${safeName(designName)}${suffix}`;
  if (pages <= 1 || settings.format === "pdf") return { file: `${base}.${ext}`, pages: [] };
  const digits = Math.max(2, String(pages).length);
  return {
    file: `${base}-${ext}.zip`,
    pages: Array.from({ length: pages }, (_, i) => `${base}-${String(i + 1).padStart(digits, "0")}.${ext}`),
  };
};
