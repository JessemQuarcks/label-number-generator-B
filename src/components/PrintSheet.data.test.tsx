import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import PrintSheet from "./PrintSheet";
import type { LabelDesign, NumberElement, PrintSettings, TextElement } from "../types";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "../lib/defaults";

const base = { x: 0, y: 0, width: 40, height: 8, rotation: 0, visible: true, typography: { ...DEFAULT_TYPOGRAPHY } };
const product: TextElement = { ...base, id: "t-product", type: "text", name: "Product", text: "Name here" };
const fixed: TextElement = { ...base, id: "t-fixed", type: "text", name: "Maker", text: "Krauter Mix" };
const serial: NumberElement = { ...base, id: "n-serial", type: "number", name: "Serial number", prefix: "GH", suffix: "", padTo: 3 };
const design: LabelDesign = {
  id: "d1",
  name: "Jar",
  width: 60,
  height: 30,
  unit: "mm",
  background: "#ffffff",
  border: { ...NO_BORDER },
  elements: [product, fixed, serial],
};

const rows = (n: number) => Array.from({ length: n }, (_, i) => [`Product ${i + 1}`]);
const withData = (n: number, designId = "d1"): PrintSettings => ({
  startNumber: 7,
  count: 2,
  gap: 4,
  data: { fileName: "x.csv", designId, columns: ["Product"], rows: rows(n), mapping: { "t-product": 0 } },
});

const labels = () => Array.from(document.querySelector(".print-sheet")!.children) as HTMLElement[];
const texts = (label: HTMLElement) => Array.from(label.querySelectorAll("span")).map((s) => s.textContent);

describe("print sheet driven by a CSV", () => {
  it("prints one label per row, filled from its columns", () => {
    render(<PrintSheet design={design} print={withData(3)} />);
    expect(labels()).toHaveLength(3);
    expect(texts(labels()[0])).toEqual(["Product 1", "Krauter Mix", "GH007"]);
    expect(texts(labels()[2])).toEqual(["Product 3", "Krauter Mix", "GH009"]);
  });

  it("still prints the plain numbered run without data", () => {
    render(<PrintSheet design={design} print={{ startNumber: 7, count: 2, gap: 4 }} />);
    expect(labels().map(texts)).toEqual([
      ["Name here", "Krauter Mix", "GH007"],
      ["Name here", "Krauter Mix", "GH008"],
    ]);
  });

  it("ignores data that belongs to another design", () => {
    render(<PrintSheet design={design} print={withData(3, "elsewhere")} />);
    expect(labels()).toHaveLength(2);
    expect(texts(labels()[0])[0]).toBe("Name here");
  });

  it("lays out hundreds of rows, and a change to the run alone redraws none of them", () => {
    const print = withData(600);
    const ui = render(<PrintSheet design={design} print={print} />);
    expect(labels()).toHaveLength(600);
    expect(texts(labels()[599])).toEqual(["Product 600", "Krauter Mix", "GH606"]);

    const before = labels()[300].querySelector("span");
    ui.rerender(<PrintSheet design={design} print={{ ...print, gap: 6 }} />);
    expect(labels()[300].querySelector("span")).toBe(before);
  });
});
