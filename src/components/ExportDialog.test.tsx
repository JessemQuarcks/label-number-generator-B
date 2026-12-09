import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ExportDialog, { EXPORT_SETTINGS_KEY } from "./ExportDialog";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "../lib/defaults";
import type { ExportJob, ExportSettings } from "../lib/export/plan";
import { estimateExport, runExport, saveBlob } from "../lib/export/render";
import type { LabelDesign, TextElement } from "../types";

// Drawing needs a real canvas; here the dialog is what is under test.
vi.mock("../lib/export/render", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/export/render")>();
  return { ...actual, estimateExport: vi.fn(), runExport: vi.fn(), saveBlob: vi.fn(), supportsWebp: () => true };
});

const estimate = vi.mocked(estimateExport);
const run = vi.mocked(runExport);

const text: TextElement = {
  id: "t1",
  type: "text",
  name: "Product",
  text: "Lemon",
  x: 0,
  y: 0,
  width: 40,
  height: 8,
  rotation: 0,
  visible: true,
  typography: { ...DEFAULT_TYPOGRAPHY },
};
const design: LabelDesign = { id: "d1", name: "Jar", width: 60, height: 30, unit: "mm", background: "#ffffff", border: { ...NO_BORDER }, elements: [text] };
const job = (over: Partial<ExportJob> = {}): ExportJob => ({
  design,
  number: 1,
  print: { startNumber: 1, count: 50, gap: 4 },
  selection: null,
  layerIds: [],
  ...over,
});

const open = (over: Partial<ExportJob> = {}) => {
  const onClose = vi.fn();
  const notify = vi.fn();
  render(<ExportDialog job={job(over)} onClose={onClose} notify={notify} />);
  return { onClose, notify };
};
const pixels = () => screen.getByTestId("export-pixels").textContent;
const choose = (name: string) => userEvent.click(screen.getByRole("radio", { name }));
const lastSettings = () => estimate.mock.calls[estimate.mock.calls.length - 1][1];

beforeEach(() => {
  estimate.mockReset();
  run.mockReset();
  vi.mocked(saveBlob).mockReset();
  estimate.mockImplementation(async (_job, settings: ExportSettings) => ({
    bytes: settings.format === "jpeg" ? settings.quality * 1000 : 1_234_567,
    measured: true,
    width: 709,
    height: 354,
    preview: null,
  }));
});

describe("the export dialog", () => {
  it("opens on the flattened label as a PNG at print resolution", async () => {
    open();
    expect(screen.getByRole("radio", { name: "Flattened composite" })).toBeChecked();
    expect(screen.getByLabelText("Format")).toHaveValue("png");
    expect(screen.getByLabelText(/^Resolution/)).toHaveValue(300);
    expect(screen.getByLabelText(/^Scale/)).toHaveValue(312.5);
    expect(pixels()).toBe("709 × 354 px");
    expect(screen.getByTestId("export-file")).toHaveTextContent("Jar.png");
    expect(await screen.findByText("≈ 1.23 MB")).toBeInTheDocument();
  });

  it("keeps scale and resolution in step, whichever is typed", async () => {
    open();
    const scale = screen.getByLabelText(/^Scale/);
    await userEvent.clear(scale);
    await userEvent.type(scale, "100");
    expect(screen.getByLabelText(/^Resolution/)).toHaveValue(96);
    expect(pixels()).toBe("227 × 113 px");

    const dpi = screen.getByLabelText(/^Resolution/);
    await userEvent.clear(dpi);
    await userEvent.type(dpi, "144");
    expect(screen.getByLabelText(/^Scale/)).toHaveValue(150);

    await userEvent.click(screen.getByRole("button", { name: "600 DPI" }));
    expect(screen.getByLabelText(/^Scale/)).toHaveValue(625);
    expect(pixels()).toBe("1417 × 709 px");
  });

  it("offers quality for JPEG and transparency for PNG", async () => {
    open();
    expect(screen.getByRole("switch", { name: "Keep transparency" })).toBeChecked();
    expect(screen.queryByLabelText("Quality")).toBeNull();

    await userEvent.selectOptions(screen.getByLabelText("Format"), "jpeg");
    expect(screen.queryByRole("switch", { name: "Keep transparency" })).toBeNull();
    expect(screen.getByText(/JPEG has no transparency/)).toBeInTheDocument();
    expect(await screen.findByText("≈ 90.0 KB")).toBeInTheDocument();

    // The estimate follows the slider.
    fireEvent.change(screen.getByLabelText("Quality"), { target: { value: "40" } });
    expect(await screen.findByText("≈ 40.0 KB")).toBeInTheDocument();
    expect(lastSettings()).toMatchObject({ format: "jpeg", quality: 40 });

    await userEvent.selectOptions(screen.getByLabelText("Format"), "png");
    await userEvent.click(screen.getByRole("switch", { name: "Keep transparency" }));
    await waitFor(() => expect(lastSettings()).toMatchObject({ format: "png", transparent: false }));
  });

  it("offers the selection only when there is one", async () => {
    open();
    expect(screen.getByRole("radio", { name: "Selection" })).toBeDisabled();
    expect(screen.getByText("Select an area or some layers first.")).toBeInTheDocument();
  });

  it("exports the selected layers when no area is selected", async () => {
    open({ layerIds: ["t1"] });
    await choose("Selection");
    expect(screen.getByText(/The 1 selected layer on its own/)).toBeInTheDocument();
    expect(screen.getByTestId("export-file")).toHaveTextContent("Jar-selection.png");
    // Trimmed to what the layers draw: known once measured.
    expect(pixels()).toBe("up to 709 × 354 px");
    estimate.mockResolvedValue({ bytes: 5000, measured: true, width: 400, height: 80, preview: null });
    await userEvent.click(screen.getByRole("button", { name: "150 DPI" }));
    await waitFor(() => expect(pixels()).toBe("400 × 80 px"));
  });

  it("exports the selected area at its own size", async () => {
    const data = new Uint8ClampedArray(60 * 30);
    for (let y = 5; y < 15; y += 1) for (let x = 10; x < 30; x += 1) data[y * 60 + x] = 255;
    open({ selection: { width: 60, height: 30, pxPerMm: 1, data }, layerIds: ["t1"] });
    await choose("Selection");
    expect(screen.getByText("The selected area, cut out along the selection's edge.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "96 DPI" }));
    // 20 × 10 mm at 96 DPI, out to the pixels its edges touch.
    expect(pixels()).toBe("77 × 39 px");
  });

  it("lays the print sheet out on paper at the resolution asked for", async () => {
    open();
    await choose("Print sheet");
    expect(pixels()).toBe("2480 × 3508 px");
    expect(screen.getByTestId("export-sheet")).toHaveTextContent("50 labels · 3 × 8 per page with the 8 mm print margin · 3 pages");
    expect(screen.getByTestId("export-file")).toHaveTextContent("Jar-sheet-png.zip · 3 PNG files in one zip");

    await userEvent.selectOptions(screen.getByLabelText("Format"), "pdf");
    expect(screen.getByTestId("export-file")).toHaveTextContent("Jar-sheet.pdf · One PDF of 3 pages");
    expect(screen.getByLabelText("Quality")).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("Paper"), "letter");
    expect(pixels()).toBe("2550 × 3300 px");

    await userEvent.click(screen.getByRole("button", { name: "96 DPI" }));
    expect(screen.getByText(/Under 150 DPI a printed sheet looks soft/)).toBeInTheDocument();
  });

  it("refuses a resolution the browser cannot draw", async () => {
    open();
    await choose("Print sheet");
    const dpi = screen.getByLabelText(/^Resolution/);
    await userEvent.clear(dpi);
    await userEvent.type(dpi, "1200");
    expect(screen.getByRole("alert")).toHaveTextContent(/too many pixels.*The most it can draw is \d+ DPI/);
    expect(screen.getByRole("button", { name: "Export" })).toBeDisabled();
    expect(screen.getByTestId("export-estimate")).toHaveTextContent("—");
  });

  it("says a guess is a guess", async () => {
    estimate.mockResolvedValue({ bytes: 200_000, measured: false, width: 709, height: 354, preview: null });
    open();
    expect(await screen.findByText("roughly 200 KB")).toBeInTheDocument();
  });

  it("exports with the settings shown, saves the file and closes", async () => {
    const blob = new Blob(["x".repeat(2048)], { type: "image/jpeg" });
    run.mockResolvedValue({ blob, filename: "Jar.jpg", pages: 1 });
    const { onClose, notify } = open();
    await userEvent.selectOptions(screen.getByLabelText("Format"), "jpeg");
    fireEvent.change(screen.getByLabelText("Quality"), { target: { value: "75" } });
    await userEvent.click(screen.getByRole("button", { name: "150 DPI" }));
    await userEvent.click(screen.getByRole("button", { name: "Export" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(run.mock.calls[0][1]).toMatchObject({ format: "jpeg", source: "composite", dpi: 150, quality: 75 });
    expect(saveBlob).toHaveBeenCalledWith(blob, "Jar.jpg");
    expect(notify).toHaveBeenCalledWith("info", "Exported Jar.jpg (2.05 KB).");
    // Next time the dialog opens as it was left.
    expect(JSON.parse(localStorage.getItem(EXPORT_SETTINGS_KEY)!)).toMatchObject({ format: "jpeg", dpi: 150, quality: 75 });
  });

  it("stays open and says why when the export fails", async () => {
    const { ExportError } = await import("../lib/export/render");
    run.mockRejectedValue(new ExportError("This browser cannot write WebP files."));
    const { onClose } = open();
    await userEvent.click(screen.getByRole("button", { name: "Export" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This browser cannot write WebP files.");
    expect(onClose).not.toHaveBeenCalled();
    expect(saveBlob).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Export" })).toBeEnabled();
  });

  it("reopens with the last settings, but not on a selection that is gone", () => {
    localStorage.setItem(EXPORT_SETTINGS_KEY, JSON.stringify({ format: "jpeg", source: "selection", dpi: 150, quality: 60, transparent: true, paperId: "a4" }));
    open();
    expect(screen.getByRole("radio", { name: "Flattened composite" })).toBeChecked();
    expect(screen.getByLabelText("Format")).toHaveValue("jpeg");
    expect(screen.getByLabelText(/^Resolution/)).toHaveValue(150);
  });
});
