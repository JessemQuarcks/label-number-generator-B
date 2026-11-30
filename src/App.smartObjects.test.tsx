import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { DEFAULT_TYPOGRAPHY } from "./lib/defaults";
import type { AppState, LabelDesign, SmartObjectElement } from "./types";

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
