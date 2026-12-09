import { describe, expect, it } from "vitest";
import type { LabelDesign, NumberElement, PrintSettings, TextElement } from "../../types";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "../defaults";
import { PAPERS } from "../printData";
import type { Selection } from "../selection/mask";
import type { ExportJob, ExportSettings } from "./plan";
import {
  DEFAULT_EXPORT,
  MAX_AREA_PX,
  cropToSelection,
  dpiToScale,
  exportNames,
  exportSize,
  extrapolateBytes,
  formatBytes,
  guessBytes,
  maxDpiFor,
  opaqueBounds,
  pxPerMmAt,
  sanitizeSettings,
  scaleToDpi,
  selectionKind,
  selectionRectPx,
  sheetLabels,
  sheetPlacements,
  sheetPlan,
  sizeProblem,
} from "./plan";

const base = { x: 0, y: 0, width: 40, height: 8, rotation: 0, visible: true, typography: { ...DEFAULT_TYPOGRAPHY } };
const product: TextElement = { ...base, id: "t-product", type: "text", name: "Product", text: "Name here" };
const serial: NumberElement = { ...base, id: "n-serial", type: "number", name: "Serial", prefix: "GH", suffix: "", padTo: 3 };
const design: LabelDesign = {
  id: "d1",
  name: "Jar: 250 g",
  width: 60,
  height: 30,
  unit: "mm",
  background: "#ffffff",
  border: { ...NO_BORDER },
  elements: [product, serial],
};
const print: PrintSettings = { startNumber: 10, count: 50, gap: 4 };

/** A 1 px/mm selection grid over the label with a box selected. */
const boxSelection = (x0: number, y0: number, x1: number, y1: number): Selection => {
  const data = new Uint8ClampedArray(60 * 30);
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) data[y * 60 + x] = 255;
  return { width: 60, height: 30, pxPerMm: 1, data };
};

const job = (over: Partial<ExportJob> = {}): ExportJob => ({ design, number: 10, print, selection: null, layerIds: [], ...over });
const settings = (over: Partial<ExportSettings> = {}): ExportSettings => ({ ...DEFAULT_EXPORT, ...over });

describe("resolution and scale", () => {
  it("are one setting: 100 % is 96 DPI", () => {
    expect(scaleToDpi(100)).toBe(96);
    expect(dpiToScale(300)).toBe(312.5);
    expect(scaleToDpi(dpiToScale(144))).toBeCloseTo(144, 9);
    expect(pxPerMmAt(254)).toBe(10);
  });
});

describe("exportSize", () => {
  it("is the label's millimetres at the resolution asked for", () => {
    expect(exportSize(job(), settings({ dpi: 300 }))).toMatchObject({ width: 709, height: 354, pages: 1, widthMm: 60, heightMm: 30 });
    expect(exportSize(job(), settings({ dpi: 96 }))).toMatchObject({ width: 227, height: 113 });
  });

  it("is the paper at that resolution for the sheet, one image per page", () => {
    const size = exportSize(job(), settings({ source: "sheet", dpi: 300 }));
    // A4 at 300 DPI; 50 labels at 24 to a page.
    expect(size).toMatchObject({ width: 2480, height: 3508, pages: 3, widthMm: 210, heightMm: 297 });
    expect(exportSize(job(), settings({ source: "sheet", dpi: 300, paperId: "letter" }))).toMatchObject({ width: 2550, height: 3300 });
  });

  it("counts a CSV run's rows, not the numbered run", () => {
    const data = { fileName: "run.csv", designId: "d1", columns: ["Product"], rows: Array.from({ length: 25 }, (_, i) => [`Item ${i}`]), mapping: { "t-product": 0 } };
    expect(exportSize(job({ print: { ...print, count: 1, data } }), settings({ source: "sheet" }))?.pages).toBe(2);
  });

  it("is the selection's box, cut from a picture of the whole label", () => {
    const size = exportSize(job({ selection: boxSelection(10, 5, 30, 15) }), settings({ source: "selection", dpi: 254 }));
    expect(size).toMatchObject({ width: 200, height: 100, widthMm: 20, heightMm: 10, renderWidth: 600, renderHeight: 300, upTo: false });
  });

  it("is at most the label for selected layers, and nothing with no selection", () => {
    expect(exportSize(job({ layerIds: ["t-product"] }), settings({ source: "selection", dpi: 254 }))).toMatchObject({ width: 600, height: 300, upTo: true });
    expect(exportSize(job(), settings({ source: "selection" }))).toBeNull();
  });
});

describe("selectionKind", () => {
  it("prefers the pixel selection, then the selected layers", () => {
    expect(selectionKind(job())).toBeNull();
    expect(selectionKind(job({ layerIds: ["a"] }))).toBe("layers");
    expect(selectionKind(job({ layerIds: ["a"], selection: boxSelection(0, 0, 2, 2) }))).toBe("pixels");
    // A selection with nothing in it is no selection.
    expect(selectionKind(job({ layerIds: ["a"], selection: boxSelection(0, 0, 0, 0) }))).toBe("layers");
  });
});

describe("selection pixels", () => {
  it("covers every output pixel the selection touches and stays inside the label", () => {
    expect(selectionRectPx(boxSelection(10, 5, 30, 15), 2.5, 150, 75)).toEqual({ x: 25, y: 12, width: 50, height: 26 });
    expect(selectionRectPx(boxSelection(0, 0, 60, 30), 3, 180, 90)).toEqual({ x: 0, y: 0, width: 180, height: 90 });
    expect(selectionRectPx(boxSelection(0, 0, 0, 0), 3, 180, 90)).toBeNull();
  });

  it("cuts the box out with the selection as its alpha", () => {
    // The whole label, opaque red, at 2 px/mm; the left half of the box selected.
    const whole = { width: 120, height: 60, data: new Uint8ClampedArray(120 * 60 * 4) };
    for (let i = 0; i < 120 * 60; i += 1) whole.data.set([255, 0, 0, 255], i * 4);
    const sel = boxSelection(10, 5, 20, 15);
    const out = cropToSelection(whole, sel, { x: 20, y: 10, width: 40, height: 20 }, 2);
    expect([out.width, out.height]).toEqual([40, 20]);
    const alpha = (x: number, y: number) => out.data[(y * 40 + x) * 4 + 3];
    expect(alpha(5, 10)).toBe(255);
    expect(alpha(30, 10)).toBe(0);
    expect(out.data[(10 * 40 + 5) * 4]).toBe(255);
  });

  it("finds the box of what a picture draws", () => {
    const img = { width: 8, height: 6, data: new Uint8ClampedArray(8 * 6 * 4) };
    expect(opaqueBounds(img)).toBeNull();
    img.data[(2 * 8 + 3) * 4 + 3] = 1;
    img.data[(4 * 8 + 6) * 4 + 3] = 255;
    expect(opaqueBounds(img)).toEqual({ x: 3, y: 2, width: 4, height: 3 });
  });
});

describe("the print sheet", () => {
  it("is the numbered run, or a label per CSV row with its cells filled in", () => {
    const run = sheetLabels(design, { ...print, count: 3 });
    expect(run.map((l) => l.number)).toEqual([10, 11, 12]);
    expect(run.every((l) => l.design === design)).toBe(true);

    const data = { fileName: "run.csv", designId: "d1", columns: ["Product"], rows: [["Lemon"], ["Lime"]], mapping: { "t-product": 0 } };
    const filled = sheetLabels(design, { ...print, data });
    expect(filled.map((l) => l.number)).toEqual([10, 11]);
    expect(filled.map((l) => (l.design.elements[0] as TextElement).text)).toEqual(["Lemon", "Lime"]);
  });

  it("places labels where the print stylesheet does: margin, then label and gap", () => {
    const plan = sheetPlan(design, 4, PAPERS[0], 50);
    expect(plan).toMatchObject({ columns: 3, rows: 8, perPage: 24, pages: 3 });
    const k = pxPerMmAt(254); // 10 px per mm
    const places = sheetPlacements(design, 4, plan, k, 5);
    expect(places).toEqual([
      { x: 80, y: 80, width: 600, height: 300 },
      { x: 720, y: 80, width: 600, height: 300 },
      { x: 1360, y: 80, width: 600, height: 300 },
      { x: 80, y: 420, width: 600, height: 300 },
      { x: 720, y: 420, width: 600, height: 300 },
    ]);
    // Never more than a page holds, and everything stays on the paper.
    const full = sheetPlacements(design, 4, plan, k, 99);
    expect(full).toHaveLength(24);
    expect(Math.max(...full.map((p) => p.x + p.width))).toBeLessThanOrEqual(2100);
    expect(Math.max(...full.map((p) => p.y + p.height))).toBeLessThanOrEqual(2970);
  });
});

describe("what the browser can draw", () => {
  it("refuses a resolution whose picture is too big, and says how far it can go", () => {
    const ok = settings({ source: "sheet", dpi: 600 });
    expect(sizeProblem(job(), ok, exportSize(job(), ok)!)).toBeNull();
    const big = settings({ source: "sheet", dpi: 1200 });
    const limit = maxDpiFor(210, 297);
    expect(sizeProblem(job(), big, exportSize(job(), big)!)).toContain(`${limit} DPI`);
    // The limit itself fits.
    const k = pxPerMmAt(limit);
    expect(Math.round(210 * k) * Math.round(297 * k)).toBeLessThanOrEqual(MAX_AREA_PX);
  });

  it("measures a selection by the whole label it is cut from", () => {
    const s = settings({ source: "selection", dpi: 2400 });
    const wide = { ...design, width: 300, height: 200 };
    const j = job({ design: wide, selection: boxSelection(0, 0, 2, 2) });
    expect(sizeProblem(j, s, exportSize(j, s)!)).toContain("too many pixels");
  });
});

describe("file size", () => {
  it("is the sample itself when the export is no bigger", () => {
    expect(extrapolateBytes({ pixels: 1000, bytes: 500 }, null, 1000)).toBe(500);
  });

  it("fits how the bytes grow from two samples, between edges (½) and area (1)", () => {
    // Bytes grew with the area: 16× the pixels is 16× the bytes.
    expect(extrapolateBytes({ pixels: 4000, bytes: 4000 }, { pixels: 1000, bytes: 1000 }, 64000)).toBeCloseTo(64000);
    // Bytes grew with the edge length: 16× the pixels is 4× the bytes.
    expect(extrapolateBytes({ pixels: 4000, bytes: 2000 }, { pixels: 1000, bytes: 1000 }, 64000)).toBeCloseTo(8000);
    // Never slower than edges nor faster than area, whatever the samples say.
    expect(extrapolateBytes({ pixels: 4000, bytes: 1000 }, { pixels: 1000, bytes: 1000 }, 64000)).toBeCloseTo(4000);
    expect(extrapolateBytes({ pixels: 4000, bytes: 9000 }, { pixels: 1000, bytes: 1000 }, 64000)).toBeCloseTo(144000);
    // One sample: by area.
    expect(extrapolateBytes({ pixels: 4000, bytes: 2000 }, null, 8000)).toBeCloseTo(4000);
  });

  it("guesses more for higher quality and for PNG than for JPEG", () => {
    expect(guessBytes("jpeg", 90, 1e6)).toBeGreaterThan(guessBytes("jpeg", 50, 1e6));
    expect(guessBytes("png", 90, 1e6)).toBeGreaterThan(guessBytes("jpeg", 90, 1e6));
    expect(guessBytes("webp", 90, 1e6)).toBeLessThan(guessBytes("jpeg", 90, 1e6));
  });

  it("reads as a size", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1234)).toBe("1.23 KB");
    expect(formatBytes(45_600)).toBe("45.6 KB");
    expect(formatBytes(1_234_567)).toBe("1.23 MB");
    expect(formatBytes(999_900)).toBe("1.00 MB");
    expect(formatBytes(350_000_000)).toBe("350 MB");
  });
});

describe("file names", () => {
  it("names one file after the design and what was exported", () => {
    expect(exportNames("Jar: 250 g", { format: "png", source: "composite" }, 1)).toEqual({ file: "Jar 250 g.png", pages: [] });
    expect(exportNames("Jar", { format: "jpeg", source: "selection" }, 1).file).toBe("Jar-selection.jpg");
    expect(exportNames("///", { format: "webp", source: "composite" }, 1).file).toBe("label.webp");
  });

  it("puts every page in one PDF, and page images in one zip", () => {
    expect(exportNames("Jar", { format: "pdf", source: "sheet" }, 3)).toEqual({ file: "Jar-sheet.pdf", pages: [] });
    expect(exportNames("Jar", { format: "png", source: "sheet" }, 3)).toEqual({
      file: "Jar-sheet-png.zip",
      pages: ["Jar-sheet-01.png", "Jar-sheet-02.png", "Jar-sheet-03.png"],
    });
    expect(exportNames("Jar", { format: "png", source: "sheet" }, 1).file).toBe("Jar-sheet.png");
  });
});

describe("remembered settings", () => {
  it("keeps what is usable and replaces the rest", () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_EXPORT);
    expect(sanitizeSettings({ format: "jpeg", source: "sheet", dpi: 150, quality: 72.4, transparent: false, paperId: "letter" })).toEqual({
      format: "jpeg",
      source: "sheet",
      dpi: 150,
      quality: 72,
      transparent: false,
      paperId: "letter",
    });
    expect(sanitizeSettings({ format: "tiff", source: "x", dpi: 1e9, quality: -4, transparent: "yes", paperId: "a0" })).toEqual(DEFAULT_EXPORT);
  });
});
