import { describe, expect, it } from "vitest";
import { decodeText, detectDelimiter, parseCsv, readCsvFile } from "./csv";

describe("parseCsv", () => {
  it("reads plain rows", () => {
    expect(parseCsv("name,batch\nLemon,A1\nOrange,B2\n")).toEqual([
      ["name", "batch"],
      ["Lemon", "A1"],
      ["Orange", "B2"],
    ]);
  });

  it("keeps separators, line breaks and doubled quotes inside quoted cells", () => {
    expect(parseCsv('name,note\n"Peel, dried","line one\nline two"\n"6"" jar",x')).toEqual([
      ["name", "note"],
      ["Peel, dried", "line one\nline two"],
      ['6" jar', "x"],
    ]);
  });

  it("handles Windows and old Mac line endings and a byte-order mark", () => {
    expect(parseCsv("﻿a,b\r\n1,2\r3,4")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("drops empty rows and pads short ones", () => {
    expect(parseCsv("a,b,c\n\n1\n,,\n2,3,4\n\n")).toEqual([
      ["a", "b", "c"],
      ["1", "", ""],
      ["2", "3", "4"],
    ]);
  });

  it("trims unquoted cells but not quoted ones", () => {
    expect(parseCsv('a , b\n" x ", y ')).toEqual([
      ["a", "b"],
      [" x ", "y"],
    ]);
  });

  it("detects semicolons, tabs and pipes", () => {
    expect(detectDelimiter("a;b;c\n1,5;2;3\n")).toBe(";");
    expect(detectDelimiter("a\tb\n1\t2\n")).toBe("\t");
    expect(detectDelimiter("a|b\n1|2\n")).toBe("|");
    expect(parseCsv("name;price\nLemon;1,50\n")).toEqual([
      ["name", "price"],
      ["Lemon", "1,50"],
    ]);
  });

  it("reads a single column", () => {
    expect(parseCsv("code\nA1\nB2")).toEqual([["code"], ["A1"], ["B2"]]);
  });

  it("stops at the row limit", () => {
    const text = Array.from({ length: 100 }, (_, i) => `r${i},x`).join("\n");
    expect(parseCsv(text, 10)).toHaveLength(10);
  });

  it("reads thousands of rows quickly", () => {
    const text = Array.from({ length: 5000 }, (_, i) => `Product ${i},"Batch, ${i}",2026-12-08`).join("\n");
    const start = performance.now();
    const rows = parseCsv(text);
    expect(rows).toHaveLength(5000);
    expect(rows[4999]).toEqual(["Product 4999", "Batch, 4999", "2026-12-08"]);
    expect(performance.now() - start).toBeLessThan(500);
  });
});

describe("reading files", () => {
  it("falls back to Windows-1252 when the bytes are not UTF-8", () => {
    // "Kräuter" as Excel on Windows saves it.
    const bytes = new Uint8Array([0x4b, 0x72, 0xe4, 0x75, 0x74, 0x65, 0x72]);
    expect(decodeText(bytes.buffer)).toBe("Kräuter");
    expect(decodeText(new TextEncoder().encode("Kräuter").buffer as ArrayBuffer)).toBe("Kräuter");
  });

  it("reads a file", async () => {
    const file = new File(["a,b\n1,2\n"], "labels.csv", { type: "text/csv" });
    expect(await readCsvFile(file)).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("explains what to do with a workbook, and refuses an empty file", async () => {
    await expect(readCsvFile(new File(["PK"], "labels.xlsx"))).rejects.toThrow(/Save it as CSV/);
    await expect(readCsvFile(new File(["\n\n"], "empty.csv"))).rejects.toThrow(/no rows/);
  });
});
