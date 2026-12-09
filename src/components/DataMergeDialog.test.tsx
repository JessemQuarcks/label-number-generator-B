import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DataMergeDialog from "./DataMergeDialog";
import type { LabelDesign, NumberElement, PrintData, PrintSettings, TextElement } from "../types";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "../lib/defaults";

const base = { x: 0, y: 0, width: 40, height: 8, rotation: 0, visible: true, typography: { ...DEFAULT_TYPOGRAPHY } };
const product: TextElement = { ...base, id: "t-product", type: "text", name: "Product", text: "Name here" };
const batch: TextElement = { ...base, id: "t-batch", type: "text", name: "Batch", text: "B000" };
const serial: NumberElement = { ...base, id: "n-serial", type: "number", name: "Serial", prefix: "GH", suffix: "", padTo: 3 };
/** 60 × 30 mm: 3 × 8 = 24 to an A4 sheet at a 4 mm gap. */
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
const print: PrintSettings = { startNumber: 1, count: 50, gap: 4 };

const csv = (n: number, header = "Product,Lot,Notes") =>
  new File([[header, ...Array.from({ length: n }, (_, i) => `Item ${i + 1},L${i + 1},n`)].join("\n")], "run.csv", { type: "text/csv" });

const open = (props: Partial<Parameters<typeof DataMergeDialog>[0]> = {}) => {
  const onApply = vi.fn<(data: PrintData) => void>();
  const onClose = vi.fn();
  render(<DataMergeDialog design={design} print={print} onApply={onApply} onClose={onClose} {...props} />);
  return { onApply, onClose };
};

const preview = () => screen.getByTestId("sheet-preview");
const previewLabels = () => Array.from(preview().children) as HTMLElement[];
const texts = (label: HTMLElement) => Array.from(label.querySelectorAll("span")).map((s) => s.textContent);
const choose = (file: File) => userEvent.upload(screen.getByLabelText("CSV file"), file);

describe("Labels from CSV dialog", () => {
  it("starts empty and cannot be applied", () => {
    open();
    expect(previewLabels()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Use these rows" })).toBeDisabled();
  });

  it("matches columns to layers by name and previews the filled sheet", async () => {
    open();
    await choose(csv(5));
    expect(await screen.findByTestId("csv-summary")).toHaveTextContent("run.csv · 5 rows");
    // "Product" matched its column by name; nothing is called "Lot".
    expect(screen.getByLabelText("Product")).toHaveValue("0");
    expect(screen.getByLabelText("Batch")).toHaveValue("-1");
    expect(previewLabels()).toHaveLength(5);
    expect(texts(previewLabels()[4])).toEqual(["Item 5", "B000", "GH005"]);
  });

  it("points a chosen column at a chosen layer, and keeps nothing until applied", async () => {
    const { onApply, onClose } = open();
    await choose(csv(3));
    await screen.findByTestId("csv-summary");
    await userEvent.selectOptions(screen.getByLabelText("Batch"), "Lot");
    expect(texts(previewLabels()[1])).toEqual(["Item 2", "L2", "GH002"]);
    expect(onApply).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Use these 3 rows" }));
    expect(onApply).toHaveBeenCalledWith({
      fileName: "run.csv",
      designId: "d1",
      columns: ["Product", "Lot"],
      rows: [["Item 1", "L1"], ["Item 2", "L2"], ["Item 3", "L3"]],
      mapping: { "t-product": 0, "t-batch": 1 },
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("cancels without applying", async () => {
    const { onApply, onClose } = open();
    await choose(csv(3));
    await screen.findByTestId("csv-summary");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("draws one sheet at a time however many rows there are", async () => {
    open();
    await choose(csv(500));
    expect(await screen.findByTestId("csv-summary")).toHaveTextContent("500 rows");
    expect(previewLabels()).toHaveLength(24);
    expect(screen.getByText("Sheet 1 of 21 · rows 1–24")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(screen.getByText("Sheet 2 of 21 · rows 25–48")).toBeInTheDocument();
    expect(previewLabels()).toHaveLength(24);
    expect(texts(previewLabels()[0])).toEqual(["Item 25", "B000", "GH025"]);
    expect(screen.getByRole("button", { name: "Use these 500 rows" })).toBeEnabled();
  });

  it("treats the first row as data when asked", async () => {
    open();
    await choose(csv(2, "Alpha,Beta,Gamma"));
    await screen.findByTestId("csv-summary");
    await userEvent.click(screen.getByRole("switch", { name: "First row is column names" }));
    expect(screen.getByTestId("csv-summary")).toHaveTextContent("3 rows");
    await userEvent.selectOptions(screen.getByLabelText("Product"), "Column 1");
    expect(texts(previewLabels()[0])[0]).toBe("Alpha");
  });

  it("lets a column replace the serial number", async () => {
    open();
    await choose(csv(2));
    await screen.findByTestId("csv-summary");
    await userEvent.selectOptions(screen.getByLabelText("Serial (serial number)"), "Lot");
    expect(texts(previewLabels()[1])).toEqual(["Item 2", "B000", "L2"]);
  });

  it("says what is wrong with a file it cannot use", async () => {
    open();
    // The picker's filter does not apply to a dropped file.
    await userEvent.upload(screen.getByLabelText("CSV file"), new File(["PK"], "run.xlsx"), { applyAccept: false });
    expect(await screen.findByRole("alert")).toHaveTextContent(/Save it as CSV/);
    expect(previewLabels()).toHaveLength(0);
  });

  it("reopens on the run's current data", () => {
    const data: PrintData = { fileName: "old.csv", designId: "d1", columns: ["Lot"], rows: [["L1"], ["L2"]], mapping: { "t-batch": 0 } };
    open({ print: { ...print, data } });
    expect(screen.getByTestId("csv-summary")).toHaveTextContent("old.csv · 2 rows");
    expect(screen.getByLabelText("Batch")).toHaveValue("0");
    expect(within(preview()).getByText("L2")).toBeInTheDocument();
  });
});
