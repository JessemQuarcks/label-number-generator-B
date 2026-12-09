import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "./lib/defaults";
import type { AppState, LabelDesign, NumberElement, TextElement } from "./types";

/** Printing labels from a CSV, end to end: load, preview, apply, print sheet, reload, remove. */

const base = { x: 0, y: 0, width: 40, height: 8, rotation: 0, visible: true, typography: { ...DEFAULT_TYPOGRAPHY } };
const product: TextElement = { ...base, id: "t-product", type: "text", name: "Product", text: "Name here" };
const batch: TextElement = { ...base, id: "t-batch", type: "text", name: "Batch", text: "B000" };
const serial: NumberElement = { ...base, id: "n-serial", type: "number", name: "Serial", prefix: "GH", suffix: "", padTo: 3 };
const design = (id: string, name: string): LabelDesign => ({
  id,
  name,
  width: 60,
  height: 30,
  unit: "mm",
  background: "#ffffff",
  border: { ...NO_BORDER },
  elements: [product, batch, serial],
});

const seed = () => {
  const state: AppState = {
    version: 1,
    designs: [design("d1", "Jar"), design("d2", "Bottle")],
    activeId: "d1",
    print: { startNumber: 10, count: 2, gap: 4 },
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
};

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const printed = () => Array.from(document.querySelector(".print-sheet")!.children) as HTMLElement[];
const texts = (label: HTMLElement) => Array.from(label.querySelectorAll("span")).map((s) => s.textContent);

const csv = (n: number) =>
  new File([["Product,Lot", ...Array.from({ length: n }, (_, i) => `Item ${i + 1},L${i + 1}`)].join("\n")], "run.csv", { type: "text/csv" });

const loadCsv = async (n: number) => {
  await userEvent.click(screen.getByRole("button", { name: "Labels from CSV…" }));
  const dialog = await screen.findByRole("dialog", { name: "Labels from CSV" });
  await userEvent.upload(within(dialog).getByLabelText("CSV file"), csv(n));
  await within(dialog).findByTestId("csv-summary");
  return dialog;
};

describe("labels from a CSV", () => {
  it("prints the plain numbered run when no CSV is loaded", () => {
    seed();
    render(<App />);
    expect(printed().map(texts)).toEqual([
      ["Name here", "B000", "GH010"],
      ["Name here", "B000", "GH011"],
    ]);
    expect(screen.getByRole("button", { name: "Print 2" })).toBeInTheDocument();
    expect(screen.getByLabelText("How many")).toHaveValue(2);
  });

  it("changes nothing until the preview is accepted, then prints a label per row", async () => {
    seed();
    render(<App />);
    const dialog = await loadCsv(300);
    await userEvent.selectOptions(within(dialog).getByLabelText("Batch"), "Lot");

    // Previewing: the run is still the numbered one.
    expect(within(dialog).getByTestId("sheet-preview").children).toHaveLength(24);
    expect(printed()).toHaveLength(2);
    expect(saved()?.print.data).toBeUndefined();

    await userEvent.click(within(dialog).getByRole("button", { name: "Use these 300 rows" }));
    await waitFor(() => expect(printed()).toHaveLength(300));
    expect(texts(printed()[0])).toEqual(["Item 1", "L1", "GH010"]);
    expect(texts(printed()[299])).toEqual(["Item 300", "L300", "GH309"]);
    expect(screen.getByRole("button", { name: "Print 300" })).toBeInTheDocument();
    expect(screen.getByText("300 (one per row)")).toBeInTheDocument();
    // The design itself is untouched: the canvas still shows the template text.
    await waitFor(() => expect(saved()?.print.data?.rows).toHaveLength(300));
    expect((saved()?.designs[0].elements[0] as TextElement).text).toBe("Name here");
  });

  it("leaves the run alone when the dialog is cancelled", async () => {
    seed();
    render(<App />);
    const dialog = await loadCsv(5);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Labels from CSV" })).not.toBeInTheDocument();
    expect(printed()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Print 2" })).toBeInTheDocument();
  });

  it("keeps the data across a reload and goes back to numbering when it is removed", async () => {
    seed();
    const ui = render(<App />);
    const dialog = await loadCsv(4);
    await userEvent.click(within(dialog).getByRole("button", { name: "Use these 4 rows" }));
    await waitFor(() => expect(saved()?.print.data?.rows).toHaveLength(4));

    ui.unmount();
    render(<App />);
    expect(printed()).toHaveLength(4);
    expect(texts(printed()[3])).toEqual(["Item 4", "B000", "GH013"]);

    await userEvent.click(screen.getByRole("button", { name: "Remove data" }));
    await waitFor(() => expect(printed()).toHaveLength(2));
    expect(texts(printed()[1])).toEqual(["Name here", "B000", "GH011"]);
    expect(screen.getByLabelText("How many")).toHaveValue(2);
    await waitFor(() => expect(saved()?.print.data).toBeUndefined());
  });

  it("fills only the design it was loaded for", async () => {
    seed();
    render(<App />);
    const dialog = await loadCsv(4);
    await userEvent.click(within(dialog).getByRole("button", { name: "Use these 4 rows" }));
    await waitFor(() => expect(printed()).toHaveLength(4));

    await userEvent.click(screen.getByRole("tab", { name: /Bottle/ }));
    await waitFor(() => expect(printed()).toHaveLength(2));
    expect(screen.getByText(/run\.csv fills “Jar”/)).toBeInTheDocument();
  });
});
