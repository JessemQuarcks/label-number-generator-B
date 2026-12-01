import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { DEFAULT_TYPOGRAPHY } from "./lib/defaults";
import type { AppState, BlurGallerySettings, CameraRawSettings, FilterGallerySettings, LabelDesign, SmartObjectElement } from "./types";

/**
 * Smart objects and smart filters, end to end: convert, filter with Add
 * Noise, switch it off, edit it, get the original layer back.
 */

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const doc = () => saved()?.designs.find((d) => d.id === "d1");
const el = (name: string) => doc()?.elements.find((e) => e.name === name);
const smartEl = (name: string) => el(name) as SmartObjectElement | undefined;

const seed = () => {
  const design: LabelDesign = {
    id: "d1",
    name: "Seeded",
    width: 100,
    height: 50,
    unit: "mm",
    background: "#ffffff",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    fonts: [],
    elements: [
      {
        id: "box",
        type: "shape",
        name: "Box A",
        x: 10,
        y: 10,
        width: 30,
        height: 20,
        rotation: 0,
        visible: true,
        fill: "#336699",
        border: { style: "solid", width: 0.5, color: "#000000", radius: 1 },
      },
      {
        id: "title",
        type: "text",
        name: "Title",
        x: 50,
        y: 5,
        width: 40,
        height: 10,
        rotation: 0,
        visible: true,
        text: "Hello",
        typography: { ...DEFAULT_TYPOGRAPHY },
      },
    ],
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } }));
};

const layersList = () => screen.getByRole("list", { name: "Layers" });
const row = (name: string) => within(layersList()).getByRole("button", { name });

const menu = async (...path: string[]) => {
  for (const label of path) await userEvent.click(screen.getByRole("menuitem", { name: label }));
};

// These drive whole dialogs through the UI; on a busy machine the 5 s default is too tight.
vi.setConfig({ testTimeout: 30_000 });

afterEach(() => vi.restoreAllMocks());

describe("Smart objects", () => {
  it("converts a layer, keeping the original inside, and converts it back", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Layer", "Smart Objects", "Convert to Smart Object");

    await waitFor(() => expect(el("Box A")?.type).toBe("smart"));
    const smart = smartEl("Box A")!;
    expect(smart).toMatchObject({ x: 10, y: 10, width: 30, height: 20 });
    const source = doc()!.smartObjects!.find((s) => s.id === smart.sourceId)!;
    expect(source.elements[0]).toMatchObject({ type: "shape", name: "Box A", x: 0, y: 0, fill: "#336699" });
    // Its place in the stack is kept: still beneath the title.
    expect(doc()!.elements.map((e) => e.name)).toEqual(["Box A", "Title"]);

    // Scale it up — non-destructively — then take the layer back out.
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await menu("Layer", "Smart Objects", "Convert to Layers");
    await waitFor(() => expect(el("Box A")?.type).toBe("shape"));
    expect(el("Box A")).toMatchObject({ x: 10, y: 10, width: 30, height: 20, fill: "#336699" });
    expect(doc()!.smartObjects).toBeUndefined();
  });

  it("adds Add Noise as a smart filter that can be switched off, edited and deleted", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Layer", "Smart Objects", "Convert to Smart Object");
    await waitFor(() => expect(el("Box A")?.type).toBe("smart"));

    await menu("Filter", "Noise", "Add Noise…");
    const dialog = await screen.findByRole("dialog", { name: "Add Noise" });
    const amount = within(dialog).getByRole("spinbutton", { name: /Amount/ });
    fireEvent.change(amount, { target: { value: "40" } });
    fireEvent.blur(amount);
    await userEvent.click(within(dialog).getByRole("radio", { name: "Gaussian" }));
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Monochromatic" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "OK" }));

    await waitFor(() => expect(smartEl("Box A")?.filters).toHaveLength(1));
    const f = smartEl("Box A")!.filters![0];
    expect(f).toMatchObject({ enabled: true, blendMode: "normal", opacity: 100, settings: { kind: "addNoise", amount: 40, distribution: "gaussian", monochromatic: true } });
    // The contents are untouched.
    const src = doc()!.smartObjects![0];
    expect(src.elements[0]).toMatchObject({ fill: "#336699" });

    // Listed under the layer, with its own eye.
    const filters = screen.getByRole("list", { name: "Smart filters on Box A" });
    await userEvent.click(within(filters).getByRole("button", { name: "Turn off Add Noise" }));
    await waitFor(() => expect(smartEl("Box A")!.filters![0].enabled).toBe(false));
    await userEvent.click(within(filters).getByRole("button", { name: "Turn on Add Noise" }));
    await waitFor(() => expect(smartEl("Box A")!.filters![0].enabled).toBe(true));

    // The "Smart Filters" eye hides them all at once.
    await userEvent.click(within(filters).getByRole("button", { name: "Turn off all smart filters on Box A" }));
    await waitFor(() => expect(smartEl("Box A")!.filtersEnabled).toBe(false));
    await userEvent.click(within(filters).getByRole("button", { name: "Turn on smart filters on Box A" }));
    await waitFor(() => expect(smartEl("Box A")!.filtersEnabled).toBeUndefined());

    // Double-click re-opens it with its settings.
    await userEvent.dblClick(within(filters).getByRole("button", { name: /^Add Noise/ }));
    const again = await screen.findByRole("dialog", { name: "Add Noise" });
    expect(within(again).getByRole("radio", { name: "Gaussian" })).toBeChecked();
    expect(within(again).getByRole("checkbox", { name: "Monochromatic" })).toBeChecked();
    await userEvent.click(within(again).getByRole("radio", { name: "Uniform" }));
    await userEvent.click(within(again).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(smartEl("Box A")!.filters![0].settings).toMatchObject({ distribution: "uniform" }));

    // Blending options.
    await userEvent.click(within(filters).getByRole("button", { name: "Blending options for Add Noise" }));
    const blend = await screen.findByRole("dialog", { name: "Blending Options (Add Noise)" });
    await userEvent.selectOptions(within(blend).getByRole("combobox", { name: "Mode" }), "multiply");
    await userEvent.click(within(blend).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(smartEl("Box A")!.filters![0].blendMode).toBe("multiply"));

    // Delete it from its menu; the layer is a plain smart object again.
    fireEvent.contextMenu(within(filters).getByRole("button", { name: /^Add Noise/ }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Delete Smart Filter" }));
    await waitFor(() => expect(smartEl("Box A")!.filters).toBeUndefined());
  });

  it("stacks other noise filters; Despeckle needs no dialog; undo takes a filter off", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter", "Convert for Smart Filters");
    await waitFor(() => expect(el("Box A")?.type).toBe("smart"));

    await menu("Filter", "Noise", "Despeckle");
    await waitFor(() => expect(smartEl("Box A")!.filters?.map((f) => f.settings.kind)).toEqual(["despeckle"]));

    await menu("Filter", "Noise", "Median…");
    const median = await screen.findByRole("dialog", { name: "Median" });
    const radius = within(median).getByRole("spinbutton", { name: /Radius/ });
    fireEvent.change(radius, { target: { value: "3" } });
    fireEvent.blur(radius);
    await userEvent.click(within(median).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(smartEl("Box A")!.filters?.map((f) => f.settings)).toEqual([{ kind: "despeckle" }, { kind: "median", radius: 3 }]));

    await menu("Filter", "Noise", "Reduce Noise…");
    const reduce = await screen.findByRole("dialog", { name: "Reduce Noise" });
    await userEvent.click(within(reduce).getByRole("checkbox", { name: "Remove JPEG Artifact" }));
    await userEvent.click(within(reduce).getByRole("button", { name: "Advanced" }));
    await userEvent.click(within(reduce).getByRole("button", { name: "Per Channel" }));
    expect(within(reduce).getByRole("combobox", { name: "Channel" })).toHaveValue("blue");
    await userEvent.click(within(reduce).getByRole("button", { name: "OK" }));
    await waitFor(() =>
      expect(smartEl("Box A")!.filters!.at(-1)!.settings).toMatchObject({ kind: "reduceNoise", strength: 6, preserveDetails: 60, reduceColorNoise: 45, sharpenDetails: 25, removeJpegArtifact: true })
    );

    await menu("Filter", "Noise", "Dust & Scratches…");
    const dust = await screen.findByRole("dialog", { name: "Dust & Scratches" });
    await userEvent.click(within(dust).getByRole("button", { name: "Cancel" }));
    expect(smartEl("Box A")!.filters).toHaveLength(3);

    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(smartEl("Box A")!.filters).toHaveLength(2));
  });

  it("asks before filtering a type layer, and keeps it editable as a smart object", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Title"));
    await menu("Filter", "Noise", "Add Noise…");
    const ask = await screen.findByRole("dialog", { name: "Smart object or rasterize?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Convert to Smart Object" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Noise" });
    await userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(smartEl("Title")?.filters?.[0].settings.kind).toBe("addNoise"));
    const src = doc()!.smartObjects!.find((s) => s.id === smartEl("Title")!.sourceId)!;
    expect(src.elements[0]).toMatchObject({ type: "text", text: "Hello" });
  });

  it("Edit Contents opens the original layers in a tab; changes there update the smart object", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Layer", "Smart Objects", "Convert to Smart Object");
    await waitFor(() => expect(el("Box A")?.type).toBe("smart"));
    await menu("Layer", "Smart Objects", "Edit Contents");

    await screen.findByRole("tab", { name: /Box A \(contents\)/ });
    // The contents tab shows the original layer — rename it there.
    await userEvent.dblClick(row("Box A"));
    const input = screen.getByRole("textbox", { name: "Rename Box A" });
    await userEvent.clear(input);
    await userEvent.type(input, "Inner box{Enter}");
    await waitFor(() => expect(doc()!.smartObjects![0].elements[0].name).toBe("Inner box"));
    // The smart object layer itself keeps its name and place.
    expect(el("Box A")?.type).toBe("smart");

    // Linked instances: a duplicate shares the same contents.
    await userEvent.click(screen.getByRole("tab", { name: /^Seeded/ }));
    await userEvent.click(row("Box A"));
    await userEvent.keyboard("{Control>}d{/Control}");
    await waitFor(() => expect(doc()!.elements.filter((e) => e.type === "smart")).toHaveLength(2));
    const [a, b] = doc()!.elements.filter((e) => e.type === "smart") as SmartObjectElement[];
    expect(a.sourceId).toBe(b.sourceId);

    // New Smart Object via Copy is independent.
    await menu("Layer", "Smart Objects", "New Smart Object via Copy");
    await waitFor(() => expect(doc()!.smartObjects).toHaveLength(2));
  });
});

describe("Filter ▸ Blur", () => {
  const filters = () => smartEl("Box A")!.filters?.map((f) => f.settings);
  const setNumber = (dialog: HTMLElement, name: RegExp, value: string) => {
    const input = within(dialog).getByRole("spinbutton", { name });
    fireEvent.change(input, { target: { value } });
    fireEvent.blur(input);
  };
  const ok = (dialog: HTMLElement) => userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
  const smartBox = async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter", "Convert for Smart Filters");
    await waitFor(() => expect(el("Box A")?.type).toBe("smart"));
  };

  it("lists every blur, and the five Blur Gallery blurs", async () => {
    await smartBox();
    await menu("Filter", "Blur");
    for (const name of ["Average", "Blur", "Blur More", "Box Blur…", "Gaussian Blur…", "Lens Blur…", "Motion Blur…", "Radial Blur…", "Shape Blur…", "Smart Blur…", "Surface Blur…"]) {
      expect(screen.getByRole("menuitem", { name })).toBeEnabled();
    }
    await userEvent.keyboard("{Escape}{Escape}");
    // The second Escape also deselects the layer — and with nothing to filter, the gallery is off.
    await menu("Filter");
    expect(screen.getByRole("menuitem", { name: "Blur Gallery" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(row("Box A"));
    await menu("Filter", "Blur Gallery");
    for (const name of ["Field Blur…", "Iris Blur…", "Tilt-Shift…", "Path Blur…", "Spin Blur…"]) {
      expect(screen.getByRole("menuitem", { name })).not.toHaveAttribute("aria-disabled", "true");
    }
  });

  it("opens the Blur Gallery from the menu, adds it as one smart filter, and re-opens it to edit", async () => {
    await smartBox();
    await menu("Filter", "Blur Gallery", "Iris Blur…");
    const gallery = await screen.findByRole("dialog", { name: "Blur Gallery" });
    // Opened on Iris, with one pin.
    const iris = within(gallery).getByRole("region", { name: "Iris Blur" });
    expect(within(iris).getByText("1 pin")).toBeInTheDocument();
    fireEvent.change(within(iris).getByRole("slider", { name: "Blur" }), { target: { value: "40" } });
    fireEvent.change(within(iris).getByRole("slider", { name: "Roundness" }), { target: { value: "30" } });
    // Effects and Noise are tabs of their own.
    fireEvent.change(within(gallery).getByRole("slider", { name: "Light Bokeh" }), { target: { value: "25" } });
    await userEvent.click(within(gallery).getByRole("tab", { name: "Noise" }));
    fireEvent.change(within(gallery).getByRole("slider", { name: "Amount" }), { target: { value: "8" } });
    await userEvent.click(within(gallery).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));
    const s = filters()![0] as BlurGallerySettings;
    expect(s.kind).toBe("blurGallery");
    expect(s.iris).toHaveLength(1);
    expect(s.iris[0]).toMatchObject({ blur: 40, roundness: 30, x: 0.5, y: 0.5 });
    expect(s.effects.bokeh).toBe(25);
    expect(s.noise.amount).toBe(8);
    expect([s.field, s.tiltShift, s.paths, s.spin]).toEqual([[], [], [], []]);

    // One row on the layer, named as Photoshop names it.
    await userEvent.dblClick(within(layersList()).getByText("Blur Gallery"));
    const edit = await screen.findByRole("dialog", { name: "Blur Gallery" });
    expect(within(edit).getByRole<HTMLInputElement>("slider", { name: "Blur" }).value).toBe("40");
    // Add a Spin from the panel, then cancel: nothing changes.
    await userEvent.click(within(edit).getByRole("button", { name: "Spin Blur" }));
    await userEvent.click(within(within(edit).getByRole("region", { name: "Spin Blur" })).getByRole("button", { name: "Add pin" }));
    await userEvent.click(within(edit).getByRole("button", { name: "Cancel" }));
    expect((filters()![0] as BlurGallerySettings).spin).toEqual([]);

    // Again, and keep it.
    await userEvent.dblClick(within(layersList()).getByText("Blur Gallery"));
    const again = await screen.findByRole("dialog", { name: "Blur Gallery" });
    await userEvent.click(within(again).getByRole("button", { name: "Spin Blur" }));
    await userEvent.click(within(within(again).getByRole("region", { name: "Spin Blur" })).getByRole("button", { name: "Add pin" }));
    await userEvent.click(within(again).getByRole("button", { name: "OK" }));
    await waitFor(() => expect((filters()![0] as BlurGallerySettings).spin).toHaveLength(1));
    expect(filters()).toHaveLength(1);

    // Last Filter applies the same gallery again, straight away.
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: /Last Filter \(Blur Gallery\)/ }));
    await waitFor(() => expect(filters()).toHaveLength(2));
    expect((filters()![1] as BlurGallerySettings).iris[0].blur).toBe(40);
  });

  it("starts a fresh gallery with the blur picked, carrying over only Effects and Noise", async () => {
    await smartBox();
    await menu("Filter", "Blur Gallery", "Tilt-Shift…");
    const first = await screen.findByRole("dialog", { name: "Blur Gallery" });
    fireEvent.change(within(first).getByRole("slider", { name: "Bokeh Color" }), { target: { value: "50" } });
    await userEvent.click(within(first).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));

    await menu("Filter", "Blur Gallery", "Path Blur…");
    const second = await screen.findByRole("dialog", { name: "Blur Gallery" });
    expect(within(second).getByRole("slider", { name: "Bokeh Color" })).toHaveValue("50");
    await userEvent.click(within(second).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(2));
    const s = filters()![1] as BlurGallerySettings;
    expect(s.tiltShift).toEqual([]);
    expect(s.paths).toHaveLength(1);
    expect(s.paths[0].points.length).toBeGreaterThanOrEqual(2);
  });

  it("asks to convert a shape first, then opens the gallery on the blur picked", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter", "Blur Gallery", "Spin Blur…");
    const ask = await screen.findByRole("dialog", { name: "Smart object or rasterize?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Convert to Smart Object" }));
    const gallery = await screen.findByRole("dialog", { name: "Blur Gallery" });
    expect(within(within(gallery).getByRole("region", { name: "Spin Blur" })).getByText("1 pin")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Blur Gallery" })).not.toBeInTheDocument());
    expect(smartEl("Box A")?.filters ?? []).toEqual([]);
  });

  it("adds blurs as smart filters, each with its own dialog and settings", async () => {
    await smartBox();

    await menu("Filter", "Blur", "Gaussian Blur…");
    const gaussian = await screen.findByRole("dialog", { name: "Gaussian Blur" });
    setNumber(gaussian, /Radius/, "7.5");
    await ok(gaussian);
    await waitFor(() => expect(filters()).toEqual([{ kind: "gaussianBlur", radius: 7.5 }]));

    // No dialog: straight on.
    await menu("Filter", "Blur", "Blur More");
    await waitFor(() => expect(filters()).toHaveLength(2));

    await menu("Filter", "Blur", "Motion Blur…");
    const motion = await screen.findByRole("dialog", { name: "Motion Blur" });
    setNumber(motion, /Angle/, "-30");
    setNumber(motion, /Distance/, "120");
    await ok(motion);
    await waitFor(() => expect(filters()!.at(-1)).toEqual({ kind: "motionBlur", angle: -30, distance: 120 }));

    await menu("Filter", "Blur", "Radial Blur…");
    const radial = await screen.findByRole("dialog", { name: "Radial Blur" });
    setNumber(radial, /Amount/, "35");
    await userEvent.click(within(radial).getByRole("button", { name: "Zoom" }));
    await userEvent.click(within(radial).getByRole("button", { name: "Best" }));
    setNumber(radial, /Across/, "25");
    setNumber(radial, /Down/, "80");
    await ok(radial);
    await waitFor(() => expect(filters()!.at(-1)).toEqual({ kind: "radialBlur", amount: 35, method: "zoom", quality: "best", centerX: 0.25, centerY: 0.8 }));

    await menu("Filter", "Blur", "Shape Blur…");
    const shape = await screen.findByRole("dialog", { name: "Shape Blur" });
    expect(within(shape).getAllByRole("radio")).toHaveLength(12);
    await userEvent.click(within(shape).getByRole("radio", { name: "Heart" }));
    setNumber(shape, /Radius/, "24");
    await ok(shape);
    await waitFor(() => expect(filters()!.at(-1)).toEqual({ kind: "shapeBlur", radius: 24, shape: "heart" }));

    await menu("Filter", "Blur", "Smart Blur…");
    const smartBlur = await screen.findByRole("dialog", { name: "Smart Blur" });
    await userEvent.selectOptions(within(smartBlur).getByRole("combobox", { name: "Quality" }), "high");
    await userEvent.selectOptions(within(smartBlur).getByRole("combobox", { name: "Mode" }), "overlayEdge");
    await ok(smartBlur);
    await waitFor(() => expect(filters()!.at(-1)).toEqual({ kind: "smartBlur", radius: 3, threshold: 25, quality: "high", mode: "overlayEdge" }));

    await menu("Filter", "Blur", "Surface Blur…");
    const surface = await screen.findByRole("dialog", { name: "Surface Blur" });
    setNumber(surface, /Threshold/, "40");
    await ok(surface);
    await waitFor(() => expect(filters()!.at(-1)).toEqual({ kind: "surfaceBlur", radius: 5, threshold: 40 }));

    await menu("Filter", "Blur", "Box Blur…");
    const boxBlur = await screen.findByRole("dialog", { name: "Box Blur" });
    setNumber(boxBlur, /Radius/, "1500");
    await ok(boxBlur);
    await waitFor(() => expect(filters()!.at(-1)).toEqual({ kind: "boxBlur", radius: 1500 }));

    await menu("Filter", "Blur", "Lens Blur…");
    const lens = await screen.findByRole("dialog", { name: "Lens Blur" });
    await userEvent.selectOptions(within(lens).getByRole("combobox", { name: "Shape" }), "8");
    await userEvent.selectOptions(within(lens).getByRole("combobox", { name: "Source" }), "transparency");
    fireEvent.change(within(lens).getByRole("slider", { name: "Blur Focal Distance" }), { target: { value: "128" } });
    fireEvent.change(within(lens).getByRole("slider", { name: "Brightness" }), { target: { value: "60" } });
    await userEvent.click(within(lens).getByRole("checkbox", { name: "Monochromatic" }));
    await ok(lens);
    await waitFor(() =>
      expect(filters()!.at(-1)).toMatchObject({ kind: "lensBlur", blades: 8, radius: 15, depthSource: "transparency", focalDistance: 128, brightness: 60, noiseMonochromatic: true })
    );

    await menu("Filter", "Blur", "Average");
    await waitFor(() => expect(filters()!.map((f) => f.kind)).toEqual(["gaussianBlur", "blurMore", "motionBlur", "radialBlur", "shapeBlur", "smartBlur", "surfaceBlur", "boxBlur", "lensBlur", "average"]));

    // They are ordinary smart filters: listed on the layer, and Last Filter repeats one.
    expect(within(layersList()).getByText("Gaussian Blur")).toBeInTheDocument();
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: /Last Filter \(Average\)/ }));
    await waitFor(() => expect(filters()).toHaveLength(11));
    });

  it("re-opens a blur with its settings to edit, and cancelling leaves it alone", async () => {
    await smartBox();
    await menu("Filter", "Blur", "Gaussian Blur…");
    const first = await screen.findByRole("dialog", { name: "Gaussian Blur" });
    setNumber(first, /Radius/, "4");
    await ok(first);
    await waitFor(() => expect(filters()).toEqual([{ kind: "gaussianBlur", radius: 4 }]));

    await userEvent.dblClick(within(layersList()).getByText("Gaussian Blur"));
    const edit = await screen.findByRole("dialog", { name: "Gaussian Blur" });
    expect(within(edit).getByRole<HTMLInputElement>("spinbutton", { name: /Radius/ }).value).toBe("4");
    setNumber(edit, /Radius/, "9");
    await userEvent.click(within(edit).getByRole("button", { name: "Cancel" }));
    expect(filters()).toEqual([{ kind: "gaussianBlur", radius: 4 }]);

    await userEvent.dblClick(within(layersList()).getByText("Gaussian Blur"));
    const again = await screen.findByRole("dialog", { name: "Gaussian Blur" });
    setNumber(again, /Radius/, "9");
    // Reset goes back to the factory radius; typing after it still counts.
    await userEvent.click(within(again).getByRole("button", { name: "Reset" }));
    expect(within(again).getByRole<HTMLInputElement>("spinbutton", { name: /Radius/ }).value).toBe("2");
    setNumber(again, /Radius/, "11");
    await ok(again);
    await waitFor(() => expect(filters()).toEqual([{ kind: "gaussianBlur", radius: 11 }]));
  });

  it("asks to convert or rasterize a shape first, then carries on with the blur", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter", "Blur", "Gaussian Blur…");
    const ask = await screen.findByRole("dialog", { name: "Smart object or rasterize?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Convert to Smart Object" }));
    const dialog = await screen.findByRole("dialog", { name: "Gaussian Blur" });
    await ok(dialog);
    await waitFor(() => expect(filters()).toEqual([{ kind: "gaussianBlur", radius: 2 }]));
  });
});

describe("Filter ▸ Camera Raw Filter", () => {
  const filters = () => smartEl("Box A")!.filters?.map((f) => f.settings);
  const smartBox = async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter", "Convert for Smart Filters");
    await waitFor(() => expect(el("Box A")?.type).toBe("smart"));
  };

  it("opens from the menu, adds one smart filter, and re-opens it to edit", async () => {
    await smartBox();
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: /^Camera Raw Filter…/ }));
    const cr = await screen.findByRole("dialog", { name: "Camera Raw" });
    fireEvent.change(within(cr).getByRole("slider", { name: "Exposure" }), { target: { value: "1.5" } });
    fireEvent.change(within(cr).getByRole("slider", { name: "Contrast" }), { target: { value: "25" } });
    await userEvent.click(within(cr).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));
    const s = filters()![0] as CameraRawSettings;
    expect(s.kind).toBe("cameraRaw");
    expect(s.basic).toMatchObject({ exposure: 1.5, contrast: 25 });

    // One row on the layer; double-click to edit with the settings kept.
    await userEvent.dblClick(within(layersList()).getByText("Camera Raw Filter"));
    const edit = await screen.findByRole("dialog", { name: "Camera Raw" });
    expect(within(edit).getByRole<HTMLInputElement>("slider", { name: "Exposure" }).value).toBe("1.5");
    fireEvent.change(within(edit).getByRole("slider", { name: "Contrast" }), { target: { value: "-40" } });
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Camera Raw" })).not.toBeInTheDocument());
    expect((filters()![0] as CameraRawSettings).basic.contrast).toBe(25);
  });

  it("opens with Shift+Ctrl+A, on a clean slate each time", async () => {
    await smartBox();
    await userEvent.keyboard("{Control>}{Shift>}a{/Shift}{/Control}");
    const first = await screen.findByRole("dialog", { name: "Camera Raw" });
    fireEvent.change(within(first).getByRole("slider", { name: "Exposure" }), { target: { value: "2" } });
    await userEvent.click(within(first).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: /^Camera Raw Filter…/ }));
    const second = await screen.findByRole("dialog", { name: "Camera Raw" });
    expect(within(second).getByRole<HTMLInputElement>("slider", { name: "Exposure" }).value).toBe("0");
  });

  it("asks to convert a shape first", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: /^Camera Raw Filter…/ }));
    const ask = await screen.findByRole("dialog", { name: "Smart object or rasterize?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Convert to Smart Object" }));
    await screen.findByRole("dialog", { name: "Camera Raw" });
  });
});

describe("Filter ▸ Filter Gallery", () => {
  const filters = () => smartEl("Box A")!.filters;
  const gallery = (i = 0) => filters()![i].settings as FilterGallerySettings;
  const smartBox = async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter", "Convert for Smart Filters");
    await waitFor(() => expect(el("Box A")?.type).toBe("smart"));
  };

  it("lists the six folders among Photoshop's filter submenus, with every filter", async () => {
    await smartBox();
    await menu("Filter");
    const subs = screen.getAllByRole("menuitem").map((m) => m.textContent ?? "");
    const order = ["Artistic", "Blur", "Brush Strokes", "Distort", "Noise", "Sketch", "Stylize", "Texture"].map((n) => subs.findIndex((t) => t.startsWith(n)));
    expect(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1]))).toBe(true);
    await userEvent.click(screen.getByRole("menuitem", { name: "Sketch" }));
    for (const name of ["Bas Relief…", "Chalk & Charcoal…", "Halftone Pattern…", "Torn Edges…", "Water Paper…"]) expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
  });

  it("opens from the menu, adds one smart filter of stacked effects, and re-opens it to edit", async () => {
    await smartBox();
    await menu("Filter", "Filter Gallery…");
    const dlg = await screen.findByRole("dialog", { name: "Filter Gallery" });
    expect(within(dlg).getByText(/A smart filter on "Box A"/)).toBeInTheDocument();
    const browser = within(dlg).getByRole("navigation", { name: "Filters" });
    await userEvent.click(within(browser).getByRole("button", { name: "Dry Brush" }));
    fireEvent.change(within(dlg).getByRole("slider", { name: "Brush Size" }), { target: { value: "6" } });
    await userEvent.click(within(dlg).getByRole("button", { name: "New effect layer" }));
    await userEvent.click(within(within(browser).getByRole("region", { name: "Texture" })).getByRole("button", { name: "Texture" }));
    await userEvent.click(within(browser).getByRole("button", { name: "Craquelure" }));
    await userEvent.click(within(dlg).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));
    expect(gallery().kind).toBe("filterGallery");
    expect(gallery().effects.map((e) => [e.filter, e.params.brushSize ?? e.params.crackSpacing])).toEqual([
      ["dryBrush", 6],
      ["craquelure", 15],
    ]);

    // One row on the layer; double-click edits it, Cancel leaves it alone.
    await userEvent.dblClick(within(layersList()).getByText("Filter Gallery"));
    const edit = await screen.findByRole("dialog", { name: "Filter Gallery" });
    expect(within(edit).getByText(/Editing the smart filter/)).toBeInTheDocument();
    expect(within(within(edit).getByRole("listbox", { name: "Effect layer stack" })).getAllByRole("option")).toHaveLength(2);
    await userEvent.click(within(edit).getByRole("button", { name: "Delete" }));
    await userEvent.click(within(edit).getByRole("button", { name: "Cancel" }));
    expect(gallery().effects).toHaveLength(2);

    // A new gallery opens with the layers used last, like Photoshop's.
    await menu("Filter", "Filter Gallery…");
    const again = await screen.findByRole("dialog", { name: "Filter Gallery" });
    expect(within(within(again).getByRole("listbox", { name: "Effect layer stack" })).getAllByRole("option").map((o) => within(o).getAllByRole("button")[1].textContent)).toEqual([
      "Craquelure",
      "Dry Brush",
    ]);
    await userEvent.click(within(again).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(2));
    expect(gallery(1).seed).not.toBe(gallery(0).seed);
  });

  it("Filter ▸ Artistic ▸ Watercolor… opens the gallery on that filter, from the smart object panel too", async () => {
    await smartBox();
    await menu("Filter", "Artistic", "Watercolor…");
    const dlg = await screen.findByRole("dialog", { name: "Filter Gallery" });
    expect(within(dlg).getByRole("heading", { name: /Filter Gallery \(Watercolor\)/ })).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));
    expect(gallery().effects.map((e) => e.filter)).toEqual(["watercolor"]);
    expect(gallery().foreground).toMatch(/^#[0-9a-f]{6}$/);

    await userEvent.click(screen.getByRole("button", { name: /Filter Gallery…/ }));
    await screen.findByRole("dialog", { name: "Filter Gallery" });
  });

  it("asks to convert a shape first, then opens the gallery on the filter picked", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter", "Sketch", "Stamp…");
    const ask = await screen.findByRole("dialog", { name: "Smart object or rasterize?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Convert to Smart Object" }));
    const dlg = await screen.findByRole("dialog", { name: "Filter Gallery" });
    expect(within(dlg).getByRole("heading", { name: /\(Stamp\)/ })).toBeInTheDocument();
  });

  it("needs 8-bit RGB or Grayscale: other modes switch its smart filters off and offer to convert", async () => {
    await smartBox();
    await menu("Filter", "Artistic", "Cutout…");
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Filter Gallery" })).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));

    // Grayscale keeps it, and the design shows in grey.
    const mode = async (name: string) => {
      await menu("Image", "Mode");
      await userEvent.click(screen.getByRole("menuitemcheckbox", { name }));
    };
    await mode("Grayscale");
    await waitFor(() => expect(doc()?.colorMode).toEqual({ model: "grayscale", depth: 8 }));
    expect(filters()![0].enabled).toBe(true);
    expect(screen.getByRole("tab", { name: "Seeded" }).textContent).toContain("(Gray/8)");

    // CMYK can't run it: confirm, and it's switched off.
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await mode("CMYK Color");
    await waitFor(() => expect(doc()?.colorMode).toEqual({ model: "cmyk", depth: 8 }));
    expect(confirm.mock.calls[0][0]).toMatch(/switched off/);
    expect(filters()![0].enabled).toBe(false);

    // Switching it back on asks to go to RGB; declining leaves everything as it was.
    confirm.mockReturnValue(false);
    const list = screen.getByRole("list", { name: "Smart filters on Box A" });
    await userEvent.click(within(list).getByRole("button", { name: "Turn on Filter Gallery" }));
    expect(filters()![0].enabled).toBe(false);
    expect(doc()?.colorMode?.model).toBe("cmyk");

    // The menu says what it needs; accepting converts to RGB/8 and opens the gallery.
    confirm.mockReturnValue(true);
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: "Filter Gallery… (needs RGB/8)" }));
    await screen.findByRole("dialog", { name: "Filter Gallery" });
    await waitFor(() => expect(doc()?.colorMode).toBeUndefined());
    expect(confirm.mock.calls.at(-1)?.[0]).toMatch(/Convert this design to RGB Color, 8 bits\/channel/);
  });
});
