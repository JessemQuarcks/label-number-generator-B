/**
 * File ▸ Export image or PDF…: drawing what `plan.ts` describes and writing
 * the file.
 *
 * Every picture is drawn by the design rasteriser at the pixel size asked
 * for — the label's own markup laid out again at that size, not the screen's
 * pixels stretched — so 300 DPI is 300 DPI of real detail. A print sheet is
 * its pages at paper size with each label drawn where the print stylesheet
 * puts it.
 *
 * The size estimate runs the same code small: the same picture, encoded the
 * same way, at up to `SAMPLE_PX` on its long side (see `extrapolateBytes`).
 * An export that small is simply measured.
 */
import type { LabelDesign } from "../../types";
import { NO_BORDER } from "../defaults";
import { waitForDesignFonts } from "../fontLoader";
import { context2d, cropRgba, makeCanvas, rgbaToCanvas } from "../selection/pixels";
import type { Rgba } from "../selection/wand";
import { ensureSmartRenders, rasterizeDesign } from "../smartRender";
import { findSource, isSmartObject, usesNumber } from "../smartObjects";
import { pdfParts, withJpegDpi, withPngDpi, zipParts } from "./files";
import type { ExportJob, ExportSettings, Sample } from "./plan";
import {
  cropToSelection,
  exportNames,
  exportSize,
  extrapolateBytes,
  formatInfo,
  guessBytes,
  isOpaque,
  opaqueBounds,
  paperOf,
  pxPerMmAt,
  selectionKind,
  selectionRectPx,
  sheetLabels,
  sheetPlacements,
  sheetPlan,
  sizeProblem,
} from "./plan";

/** Something the user can act on: shown as it is. */
export class ExportError extends Error {}

export const isAbort = (error: unknown): boolean => error instanceof DOMException && error.name === "AbortError";

const check = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException("Export cancelled", "AbortError");
};

const inBrowser = () => typeof document !== "undefined" && !/jsdom/i.test(navigator.userAgent);

/** Whether pictures can be drawn here at all (not in tests, which have no canvas). */
export const canDraw = (): boolean => inBrowser() && !!context2d(makeCanvas(1, 1));

let webp: boolean | undefined;
/** Whether this browser's canvas writes WebP (Safari before 17 does not). */
export const supportsWebp = (): boolean => {
  if (webp === undefined) {
    try {
      webp = inBrowser() && makeCanvas(1, 1).toDataURL("image/webp").startsWith("data:image/webp");
    } catch {
      webp = false;
    }
  }
  return webp;
};

/* -------------------------------------------------------------------------
 * Drawing
 * ---------------------------------------------------------------------- */

const pixels = async (design: LabelDesign, number: number, width: number, height: number): Promise<Rgba> => {
  // Filtered smart objects are pictures of their own: they have to exist first.
  await ensureSmartRenders(design, number);
  const px = await rasterizeDesign(design, { width, height, number });
  if (!px) throw new ExportError("This browser could not draw the design as a picture.");
  return px;
};

const toCanvas = (img: Rgba): HTMLCanvasElement => {
  const canvas = rgbaToCanvas(img);
  if (!canvas) throw new ExportError("This browser could not draw the design as a picture.");
  return canvas;
};

const blank = (width: number, height: number, white: boolean) => {
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ExportError("The browser could not make a picture this large. Try a lower resolution.");
  if (white) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  return { canvas, ctx };
};

const onWhite = (picture: HTMLCanvasElement): HTMLCanvasElement => {
  const { canvas, ctx } = blank(picture.width, picture.height, true);
  ctx.drawImage(picture, 0, 0);
  return canvas;
};

/** Whether each label of a run of this design differs by its number. */
const showsNumber = (design: LabelDesign): boolean =>
  design.elements.some((e) => {
    if (e.type === "number") return true;
    const source = isSmartObject(e) ? findSource(design.smartObjects, e.sourceId) : null;
    return !!source && usesNumber(source, design.smartObjects);
  });

/**
 * Label pictures already drawn, newest last. A run of identical labels is
 * drawn once; the estimate keeps its small ones between settings changes.
 * Holds the newest picture and as many older ones as fit in `maxPixels`.
 */
interface Store {
  maxPixels: number;
  pictures: Map<string, HTMLCanvasElement>;
}

const ids = new WeakMap<object, number>();
let lastId = 0;
const idOf = (o: object) => {
  let id = ids.get(o);
  if (!id) ids.set(o, (id = lastId += 1));
  return id;
};

const labelPicture = async (design: LabelDesign, number: number, width: number, height: number, store: Store) => {
  const key = `${idOf(design)}|${showsNumber(design) ? number : ""}|${width}x${height}`;
  const hit = store.pictures.get(key);
  if (hit) return hit;
  const picture = toCanvas(await pixels(design, number, width, height));
  store.pictures.set(key, picture);
  let held = 0;
  for (const p of store.pictures.values()) held += p.width * p.height;
  for (const [oldKey, old] of store.pictures) {
    if (held <= store.maxPixels || old === picture) break;
    store.pictures.delete(oldKey);
    held -= old.width * old.height;
  }
  return picture;
};

/** The selected layers and nothing else: no background, no border. */
const layersOnly = (design: LabelDesign, layerIds: string[]): LabelDesign => {
  const keep = new Set(layerIds);
  return {
    ...design,
    background: "transparent",
    border: { ...NO_BORDER },
    elements: design.elements.filter((e) => keep.has(e.id)),
  };
};

interface DrawOptions {
  store: Store;
  signal?: AbortSignal;
  /** Called after each label of a sheet is drawn. */
  onLabel?: () => void;
}

interface Drawn {
  canvas: HTMLCanvasElement;
  /** Labels on it (a sheet page), else 1. */
  labels: number;
}

/** One image of the export — page `page` of a sheet, otherwise the only one — at `pxPerMm`. */
const draw = async (job: ExportJob, settings: ExportSettings, pxPerMm: number, page: number, opts: DrawOptions): Promise<Drawn> => {
  const { design } = job;
  const opaque = isOpaque(settings);
  const width = Math.max(1, Math.round(design.width * pxPerMm));
  const height = Math.max(1, Math.round(design.height * pxPerMm));
  check(opts.signal);

  if (settings.source === "sheet") {
    const paper = paperOf(settings);
    const run = sheetLabels(design, job.print);
    const plan = sheetPlan(design, job.print.gap, paper, run.length);
    const onPage = run.slice(page * plan.perPage, (page + 1) * plan.perPage);
    const places = sheetPlacements(design, job.print.gap, plan, pxPerMm, onPage.length);
    const { canvas, ctx } = blank(paper.width * pxPerMm, paper.height * pxPerMm, opaque);
    for (let i = 0; i < onPage.length; i += 1) {
      check(opts.signal);
      const at = places[i];
      ctx.drawImage(await labelPicture(onPage[i].design, onPage[i].number, at.width, at.height, opts.store), at.x, at.y);
      opts.onLabel?.();
    }
    return { canvas, labels: onPage.length };
  }

  let picture: HTMLCanvasElement;
  if (settings.source === "composite") {
    picture = await labelPicture(design, job.number, width, height, opts.store);
  } else {
    const kind = selectionKind(job);
    if (kind === "pixels" && job.selection) {
      const rect = selectionRectPx(job.selection, pxPerMm, width, height);
      if (!rect) throw new ExportError("Nothing is selected.");
      const whole = await pixels(design, job.number, width, height);
      check(opts.signal);
      picture = toCanvas(cropToSelection(whole, job.selection, rect, pxPerMm));
    } else if (kind === "layers") {
      const alone = await pixels(layersOnly(design, job.layerIds), job.number, width, height);
      const box = opaqueBounds(alone);
      if (!box) throw new ExportError("The selected layers draw nothing on their own, so there is nothing to export.");
      picture = toCanvas(cropRgba(alone, box.x, box.y, box.x + box.width, box.y + box.height));
    } else {
      throw new ExportError("Nothing is selected.");
    }
  }
  check(opts.signal);
  return { canvas: opaque ? onWhite(picture) : picture, labels: 1 };
};

/* -------------------------------------------------------------------------
 * Encoding
 * ---------------------------------------------------------------------- */

/** How the pixels are stored: a PDF's pages are JPEG. */
const pixelMime = (settings: ExportSettings) => (settings.format === "pdf" ? "image/jpeg" : formatInfo(settings.format).mime);

const encode = async (canvas: HTMLCanvasElement, settings: ExportSettings): Promise<Blob> => {
  const mime = pixelMime(settings);
  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      canvas.toBlob(resolve, mime, mime === "image/png" ? undefined : settings.quality / 100);
    } catch {
      resolve(null);
    }
  });
  if (!blob) throw new ExportError("The browser could not write a picture this large. Try a lower resolution.");
  // A browser that cannot write a format quietly writes PNG instead.
  if (blob.type !== mime) throw new ExportError(`This browser cannot write ${formatInfo(settings.format).label} files.`);
  return blob;
};

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

/** The picture file as saved: with its resolution written inside where the format has a place for it. */
const withDpi = async (blob: Blob, settings: ExportSettings): Promise<Uint8Array> => {
  const bytes = await bytesOf(blob);
  if (settings.format === "png") return withPngDpi(bytes, settings.dpi);
  if (settings.format === "jpeg") return withJpegDpi(bytes, settings.dpi);
  return bytes;
};

/* -------------------------------------------------------------------------
 * Estimate
 * ---------------------------------------------------------------------- */

/** The long side of the picture an estimate is measured from, in pixels. */
export const SAMPLE_PX = 1024;

export interface Estimate {
  /** The whole export, in bytes. */
  bytes: number;
  /** Measured from the picture itself; false when it is a guess from the pixel count. */
  measured: boolean;
  /** Each image's pixels (selected layers are only known once drawn). */
  width: number;
  height: number;
  /** The first image, small, as it will be encoded — an object URL the caller revokes. */
  preview: string | null;
}

/** A PDF's own bytes around its pictures. */
const pdfOverhead = (pages: number) => 400 + pages * 420;

const sampleStore: Store = { maxPixels: 8_000_000, pictures: new Map() };

/** Let go of the estimate's pictures (when the dialog closes). */
export const clearSamples = () => sampleStore.pictures.clear();

/**
 * Roughly how big the export will be, and a small preview of it. Null when
 * there is nothing to export. Throws `ExportError` for what the export
 * itself would refuse.
 */
export const estimateExport = async (job: ExportJob, settings: ExportSettings, signal?: AbortSignal): Promise<Estimate | null> => {
  const size = exportSize(job, settings);
  if (!size) return null;
  const count = settings.source === "sheet" ? sheetLabels(job.design, job.print).length : 1;
  const extra = settings.format === "pdf" ? pdfOverhead(size.pages) : 0;
  const guess = (): Estimate => ({
    bytes: guessBytes(settings.format, settings.quality, size.width * size.height) * size.pages + extra,
    measured: false,
    width: size.width,
    height: size.height,
    preview: null,
  });
  if (!canDraw() || count === 0) return guess();
  try {
    const k = pxPerMmAt(settings.dpi);
    const scale = Math.min(1, SAMPLE_PX / Math.max(size.renderWidth, size.renderHeight));
    const opts: DrawOptions = { store: sampleStore, signal };
    const big = await draw(job, settings, k * scale, 0, opts);
    const bigBlob = await encode(big.canvas, settings);
    const bigSample: Sample = { pixels: big.canvas.width * big.canvas.height, bytes: bigBlob.size };
    let smallSample: Sample | null = null;
    if (scale < 1) {
      const small = await draw(job, settings, (k * scale) / 2, 0, opts);
      smallSample = { pixels: small.canvas.width * small.canvas.height, bytes: (await encode(small.canvas, settings)).size };
    }
    check(signal);
    // What was drawn, at full size: for selected layers this is where the trimmed size comes from.
    const width = size.upTo ? Math.max(1, Math.round(big.canvas.width / scale)) : size.width;
    const height = size.upTo ? Math.max(1, Math.round(big.canvas.height / scale)) : size.height;
    const perImage = scale === 1 ? bigBlob.size : extrapolateBytes(bigSample, smallSample, width * height);
    // Pages hold bytes in proportion to their labels: the last one may be part full.
    return {
      bytes: Math.round((perImage * count) / big.labels) + extra,
      measured: true,
      width,
      height,
      preview: URL.createObjectURL(bigBlob),
    };
  } catch (error) {
    if (isAbort(error) || error instanceof ExportError) throw error;
    return guess();
  }
};

/* -------------------------------------------------------------------------
 * Export
 * ---------------------------------------------------------------------- */

export interface ExportResult {
  blob: Blob;
  filename: string;
  /** Images written. */
  pages: number;
}

export interface ExportProgress {
  done: number;
  total: number;
}

export const runExport = async (
  job: ExportJob,
  settings: ExportSettings,
  { signal, onProgress }: { signal?: AbortSignal; onProgress?: (progress: ExportProgress) => void } = {}
): Promise<ExportResult> => {
  const size = exportSize(job, settings);
  if (!size) throw new ExportError("Nothing is selected.");
  const problem = sizeProblem(job, settings, size);
  if (problem) throw new ExportError(problem);
  const sheet = settings.source === "sheet";
  const total = sheet ? sheetLabels(job.design, job.print).length : 1;
  if (total === 0) throw new ExportError("The print run has no labels.");

  // As for printing: text drawn before its font loads wraps differently.
  await waitForDesignFonts(job.design);
  check(signal);

  const k = pxPerMmAt(settings.dpi);
  let done = 0;
  onProgress?.({ done, total });
  const opts: DrawOptions = {
    store: { maxPixels: 0, pictures: new Map() },
    signal,
    onLabel: () => onProgress?.({ done: (done += 1), total }),
  };

  const images: { blob: Blob; width: number; height: number }[] = [];
  for (let page = 0; page < size.pages; page += 1) {
    const { canvas } = await draw(job, settings, k, page, opts);
    images.push({ blob: await encode(canvas, settings), width: canvas.width, height: canvas.height });
    // Give the pixels back now rather than whenever the canvas is collected.
    if (sheet) canvas.width = canvas.height = 0;
  }
  check(signal);

  const names = exportNames(job.design.name, settings, images.length);
  let blob: Blob;
  if (settings.format === "pdf") {
    const parts = pdfParts(
      images.map((image) => ({
        jpeg: image.blob,
        width: image.width,
        height: image.height,
        // A sheet's page is the paper exactly; anything else is its pixels at this resolution.
        widthMm: sheet ? size.widthMm : image.width / k,
        heightMm: sheet ? size.heightMm : image.height / k,
      }))
    );
    blob = new Blob(parts as BlobPart[], { type: "application/pdf" });
  } else if (images.length > 1) {
    const entries = [];
    for (let i = 0; i < images.length; i += 1) entries.push({ name: names.pages[i], data: await withDpi(images[i].blob, settings) });
    blob = new Blob(zipParts(entries) as BlobPart[], { type: "application/zip" });
  } else {
    blob = new Blob([(await withDpi(images[0].blob, settings)) as BlobPart], { type: formatInfo(settings.format).mime });
  }
  if (!sheet) onProgress?.({ done: 1, total: 1 });
  return { blob, filename: names.file, pages: images.length };
};

/** Hand a file to the browser to save. */
export const saveBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // The download reads the URL after the click returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
