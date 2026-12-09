import { describe, expect, it } from "vitest";
import type { LabelDesign, NumberElement, PrintSettings, TextElement } from "../types";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "./defaults";
import { PAPERS, activeData, applyRow, buildPrintData, guessMapping, dataLayers, runLength, sheetLayout, toTable } from "./printData";
import { normalizeState } from "./storage";

const base = { x: 0, y: 0, width: 40, height: 8, rotation: 0, visible: true, typography: { ...DEFAULT_TYPOGRAPHY } };
const product: TextElement = { ...base, id: "t-product", type: "text", name: "Product", text: "Name here" };
const batch: TextElement = { ...base, id: "t-batch", type: "text", name: "Batch code", text: "B000" };
const serial: NumberElement = { ...base, id: "n-serial", type: "number", name: "Serial number", prefix: "GH", suffix: "", padTo: 4 };
const design: LabelDesign = {
  id: "d1",
  name: "Jar",
  width: 60,
  height: 30,
  unit: "mm",
  background: "#ffffff",
  border: { ...NO_BORDER },
  elements: [product, batch, serial],
};

describe("applyRow", () => {
  it("replaces mapped text and leaves every other layer the same object", () => {
    const out = applyRow(design, { "t-product": 1 }, ["x", "Dried lemon"]);
    expect((out.elements[0] as TextElement).text).toBe("Dried lemon");
    expect(out.elements[1]).toBe(batch);
    expect(out.elements[2]).toBe(serial);
    expect(design.elements[0]).toBe(product);
  });

  it("returns the design itself when the row changes nothing", () => {
    expect(applyRow(design, {}, ["a"])).toBe(design);
    expect(applyRow(design, { "t-product": 0 }, ["Name here"])).toBe(design);
    expect(applyRow(design, { gone: 0 }, ["a"])).toBe(design);
  });

  it("shows a mapped serial number's cell as written", () => {
    const out = applyRow(design, { "n-serial": 0 }, ["LOT-77"]);
    expect(out.elements[2]).toMatchObject({ id: "n-serial", type: "text", text: "LOT-77" });
  });

  it("prints a missing cell blank", () => {
    expect((applyRow(design, { "t-product": 5 }, ["a"]).elements[0] as TextElement).text).toBe("");
  });
});

describe("tables and mapping", () => {
  it("takes column names from the first row, or numbers them", () => {
    const raw = [["Product", ""], ["Lemon", "A1"]];
    expect(toTable(raw, true)).toEqual({ columns: ["Product", "Column 2"], rows: [["Lemon", "A1"]] });
    expect(toTable(raw, false)).toEqual({ columns: ["Column 1", "Column 2"], rows: raw });
  });

  it("guesses columns named like the layers", () => {
    expect(guessMapping(dataLayers(design), ["batch_code", "Notes", "PRODUCT"])).toEqual({ "t-product": 2, "t-batch": 0 });
  });

  it("keeps only the columns in use, re-indexed", () => {
    const table = toTable([["a", "b", "c"], ["1", "2", "3"], ["4", "5", "6"]], true);
    const data = buildPrintData(design, "x.csv", table, { "t-product": 2, "t-batch": -1, "n-serial": 2, gone: 0 });
    expect(data).toEqual({
      fileName: "x.csv",
      designId: "d1",
      columns: ["c"],
      rows: [["3"], ["6"]],
      mapping: { "t-product": 0, "n-serial": 0 },
    });
  });
});

describe("the run", () => {
  const print: PrintSettings = {
    startNumber: 1,
    count: 50,
    gap: 4,
    data: { fileName: "x.csv", designId: "d1", columns: ["c"], rows: [["1"], ["2"], ["3"]], mapping: { "t-product": 0 } },
  };

  it("is one label per row for the design the data belongs to", () => {
    expect(runLength(print, design)).toBe(3);
    expect(activeData(print, design)).toBe(print.data);
  });

  it("is the plain numbered run for other designs, and without data", () => {
    expect(runLength(print, { ...design, id: "other" })).toBe(50);
    expect(runLength({ startNumber: 1, count: 12, gap: 4 }, design)).toBe(12);
  });
});

describe("sheetLayout", () => {
  it("fits labels inside the print margin with the gap between them", () => {
    // A4 less 8 mm margins is 194 × 281 mm.
    expect(sheetLayout({ width: 60, height: 30 }, 4, PAPERS[0])).toEqual({ columns: 3, rows: 8, perPage: 24 });
    expect(sheetLayout({ width: 97, height: 30 }, 0, PAPERS[0]).columns).toBe(2);
    expect(sheetLayout({ width: 400, height: 400 }, 4, PAPERS[0]).perPage).toBe(1);
  });
});

describe("stored data", () => {
  const stored = (data: unknown) =>
    normalizeState({ version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 5, gap: 4, data } })?.print;

  it("survives a reload", () => {
    const data = { fileName: "x.csv", designId: "d1", columns: ["c"], rows: [["1"], ["2"]], mapping: { "t-product": 0 } };
    expect(stored(data)?.data).toEqual(data);
  });

  it("is repaired or dropped when malformed", () => {
    expect(stored({ fileName: "x.csv", designId: "d1", columns: ["c"], rows: "no" })?.data).toBeUndefined();
    expect(stored({ designId: "d1", columns: ["c"], rows: [] })?.data).toBeUndefined();
    expect(
      stored({ designId: "d1", columns: ["a", "b"], rows: [["1"], [2, "x", "extra"]], mapping: { ok: 1, bad: 7, worse: "0" } })?.data
    ).toEqual({ fileName: "data.csv", designId: "d1", columns: ["a", "b"], rows: [["1", ""], ["", "x"]], mapping: { ok: 1 } });
    expect(stored(undefined)).toEqual({ startNumber: 1, count: 5, gap: 4 });
  });
});
