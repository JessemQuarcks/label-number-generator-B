import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { DEFAULT_TYPOGRAPHY } from "./lib/defaults";
import type { AppState, LabelDesign, PerspectiveWarpSettings, PuppetWarpSettings, SmartObjectElement } from "./types";
import { defaultPuppetWarp, packPuppetMesh } from "./lib/filters/puppetWarp";

/**
 * Edit ▸ Puppet Warp and Edit ▸ Perspective Warp in the editor, end to end:
 * in the Edit menu beside the transforms, as smart filters that re-open, and
 * saved with the design. (What the workspaces themselves do is tested with
 * them: PuppetWarp.test.tsx, PerspectiveWarp.test.tsx.)
 */
const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const doc = () => saved()?.designs.find((d) => d.id === "d1");
const el = (name: string) => doc()?.elements.find((e) => e.name === name);
const filters = () => (el("Box A") as SmartObjectElement | undefined)?.filters;

const puppet: PuppetWarpSettings = {
  ...defaultPuppetWarp(),
  mode: "rigid",
  pins: [
    { id: "a", x: 0.25, y: 0.5, tx: 0.25, ty: 0.5, rotate: "auto", angle: 0, depth: 0 },
    { id: "b", x: 0.75, y: 0.5, tx: 0.75, ty: 0.8, rotate: "auto", angle: 0, depth: 0 },
  ],
  mesh: packPuppetMesh({ rest: Float32Array.from([0, 0, 1, 0, 1, 1, 0, 1]), pos: Float32Array.from([0, 0, 1, 0.3, 1, 1.3, 0, 1]), tris: Uint16Array.from([0, 1, 2, 0, 2, 3]) }),
};
const perspective: PerspectiveWarpSettings = {
  kind: "perspectiveWarp",
  points: [
    { x: 0.2, y: 0.2, wx: 0.3, wy: 0.1 },
    { x: 0.8, y: 0.2, wx: 0.8, wy: 0.2 },
    { x: 0.8, y: 0.8, wx: 0.8, wy: 0.8 },
    { x: 0.2, y: 0.8, wx: 0.2, wy: 0.8 },
  ],
  quads: [[0, 1, 2, 3]],
  locks: [],
  showGrid: true,
};

const seed = (patch: (d: LabelDesign) => LabelDesign = (d) => d) => {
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
      { id: "box", type: "shape", name: "Box A", x: 10, y: 10, width: 30, height: 20, rotation: 0, visible: true, fill: "#336699", border: { style: "solid", width: 0.5, color: "#000000", radius: 1 } },
      { id: "title", type: "text", name: "Title", x: 50, y: 5, width: 40, height: 10, rotation: 0, visible: true, text: "Hello", typography: { ...DEFAULT_TYPOGRAPHY } },
    ],
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, designs: [patch(design)], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } }));
};
const withFilters = (d: LabelDesign): LabelDesign => ({
  ...d,
  smartObjects: [{ id: "src", name: "Box A", width: 30, height: 20, elements: [{ ...d.elements[0], x: 0, y: 0 }] }],
  elements: [
    {
      id: "box",
      type: "smart",
      name: "Box A",
      x: 10,
      y: 10,
      width: 30,
      height: 20,
      rotation: 0,
      visible: true,
      sourceId: "src",
      filters: [
        { id: "f1", enabled: true, blendMode: "normal", opacity: 100, settings: puppet },
        { id: "f2", enabled: true, blendMode: "normal", opacity: 100, settings: perspective },
      ],
    } as SmartObjectElement,
    d.elements[1],
  ],
});

const layersList = () => screen.getByRole("list", { name: "Layers" });
const row = (name: string) => within(layersList()).getByRole("button", { name });
const menu = async (...path: string[]) => {
  for (const label of path) await userEvent.click(screen.getByRole("menuitem", { name: label }));
};

vi.setConfig({ testTimeout: 30_000 });
afterEach(() => vi.restoreAllMocks());

describe("Edit ▸ Puppet Warp and Edit ▸ Perspective Warp", () => {
  it("are in the Edit menu, right after Transform, for one layer at a time", async () => {
    seed();
    render(<App />);
    await menu("Edit");
    let items = screen.getAllByRole("menuitem").map((m) => m.textContent ?? "");
    const at = (name: string) => items.findIndex((t) => t.startsWith(name));
    expect(at("Puppet Warp")).toBe(at("Transform") + 1);
    expect(at("Perspective Warp")).toBe(at("Puppet Warp") + 1);
    expect(screen.getByRole("menuitem", { name: "Puppet Warp" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    await userEvent.click(row("Box A"));
    await menu("Edit");
    items = screen.getAllByRole("menuitem").map((m) => m.textContent ?? "");
    expect(screen.getByRole("menuitem", { name: "Puppet Warp" })).not.toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitem", { name: "Perspective Warp" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("ask to convert a shape first, then open their workspace on the smart object", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Edit", "Puppet Warp");
    const ask = await screen.findByRole("dialog", { name: "Smart object or rasterize?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Convert to Smart Object" }));
    const dlg = await screen.findByRole("dialog", { name: "Puppet Warp" });
    expect(within(dlg).getByText(/A smart filter on "Box A"/)).toBeInTheDocument();
    expect(within(dlg).getByRole("toolbar", { name: "Puppet Warp options" })).toBeInTheDocument();
    // Committed with no pin moved: nothing is added to the layer.
    await userEvent.click(within(dlg).getByRole("button", { name: "OK" }));
    expect(screen.queryByRole("dialog", { name: "Puppet Warp" })).toBeNull();
    expect(filters() ?? []).toHaveLength(0);

    await menu("Edit", "Perspective Warp");
    const warp = await screen.findByRole("dialog", { name: "Perspective Warp" });
    expect(within(warp).getByRole("toolbar", { name: "Perspective Warp options" })).toBeInTheDocument();
    await userEvent.click(within(warp).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Perspective Warp" })).toBeNull();
    // A smart object's panel offers both too.
    const group = await screen.findByRole("group", { name: "Add a Liquify or Vanishing Point filter" });
    await userEvent.click(within(group).getByRole("button", { name: /Perspective Warp/ }));
    await screen.findByRole("dialog", { name: "Perspective Warp" });
  });

  it("are saved with the design as smart filters, listed with what they hold, and re-open for editing", async () => {
    seed(withFilters);
    render(<App />);
    await userEvent.click(row("Box A"));
    await waitFor(() => expect(within(layersList()).getByText("Puppet Warp")).toBeInTheDocument());
    expect(within(layersList()).getByText("Perspective Warp")).toBeInTheDocument();
    expect(screen.getByText(/2 pins · Rigid/)).toBeInTheDocument();
    expect(screen.getByText(/^1 plane$/)).toBeInTheDocument();

    await userEvent.dblClick(within(layersList()).getByText("Puppet Warp"));
    const edit = await screen.findByRole("dialog", { name: "Puppet Warp" });
    expect(within(edit).getByText(/Editing the smart filter on "Box A"/)).toBeInTheDocument();
    expect(within(within(edit).getByRole("toolbar", { name: "Puppet Warp options" })).getByLabelText("Mode")).toHaveValue("rigid");
    await userEvent.click(within(edit).getByRole("button", { name: "OK" }));
    // Nothing was touched: the filter is exactly as it was saved.
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Puppet Warp" })).toBeNull());
    expect(filters()).toHaveLength(2);
    expect(filters()![0].settings).toEqual(puppet);
    expect(filters()![1].settings).toEqual(perspective);

    await userEvent.dblClick(within(layersList()).getByText("Perspective Warp"));
    const warp = await screen.findByRole("dialog", { name: "Perspective Warp" });
    // A warp re-opens on its Warp step.
    expect(within(within(warp).getByRole("group", { name: "Step" })).getByRole("button", { name: "Warp" })).toHaveAttribute("aria-pressed", "true");
  });
});
