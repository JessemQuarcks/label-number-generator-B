import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { DEFAULT_TYPOGRAPHY } from "./lib/defaults";
import type { AppState, LabelDesign, SmartObjectElement } from "./types";
import { emptyField, packMesh } from "./lib/filters/liquify";

/**
 * Filter ▸ Liquify and Filter ▸ Vanishing Point in the editor, end to end:
 * in the Filter menu, on their shortcuts, as smart filters that re-open, and
 * saved with the design. (What the workspaces themselves do is tested with
 * them: Liquify.test.tsx, VanishingPoint.test.tsx.)
 */
const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const doc = () => saved()?.designs.find((d) => d.id === "d1");
const el = (name: string) => doc()?.elements.find((e) => e.name === name);
const filters = () => (el("Box A") as SmartObjectElement | undefined)?.filters;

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

const layersList = () => screen.getByRole("list", { name: "Layers" });
const row = (name: string) => within(layersList()).getByRole("button", { name });
const menu = async (...path: string[]) => {
  for (const label of path) await userEvent.click(screen.getByRole("menuitem", { name: label }));
};
const smartBox = async () => {
  seed();
  render(<App />);
  await userEvent.click(row("Box A"));
  await menu("Filter", "Convert for Smart Filters");
  await waitFor(() => expect(el("Box A")?.type).toBe("smart"));
};

vi.setConfig({ testTimeout: 30_000 });
afterEach(() => vi.restoreAllMocks());

describe("Filter ▸ Liquify and Filter ▸ Vanishing Point", () => {
  it("are in the Filter menu, under the Filter Gallery, with Photoshop's shortcuts", async () => {
    await smartBox();
    await menu("Filter");
    const items = screen.getAllByRole("menuitem").map((m) => m.textContent ?? "");
    const at = (name: string) => items.findIndex((t) => t.startsWith(name));
    expect(at("Filter Gallery…")).toBeGreaterThan(-1);
    expect(at("Liquify…")).toBe(at("Filter Gallery…") + 1);
    expect(at("Vanishing Point…")).toBe(at("Liquify…") + 1);
    expect(items[at("Liquify…")]).toMatch(/Shift\+X|⇧X/);
    expect(items[at("Vanishing Point…")]).toMatch(/Alt\+V|⌥V/);
  });

  it("Liquify adds one smart filter that re-opens from the Layers panel", async () => {
    await smartBox();
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: /^Liquify…/ }));
    const dlg = await screen.findByRole("dialog", { name: "Liquify" });
    expect(within(dlg).getByText(/A smart filter on "Box A"/)).toBeInTheDocument();
    expect(within(dlg).getByRole("toolbar", { name: "Liquify tools" })).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));
    expect(filters()![0].settings).toMatchObject({ kind: "liquify", mesh: null, faces: [] });
    expect(screen.queryByRole("dialog", { name: "Liquify" })).toBeNull();

    await userEvent.dblClick(within(layersList()).getByText("Liquify"));
    const edit = await screen.findByRole("dialog", { name: "Liquify" });
    expect(within(edit).getByText(/Editing the smart filter on "Box A"/)).toBeInTheDocument();
    await userEvent.click(within(edit).getByRole("button", { name: "Cancel" }));
    expect(filters()).toHaveLength(1);
  });

  it("Vanishing Point adds one smart filter that re-opens from the Layers panel", async () => {
    await smartBox();
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: /^Vanishing Point…/ }));
    const dlg = await screen.findByRole("dialog", { name: "Vanishing Point" });
    expect(within(dlg).getByRole("toolbar", { name: "Vanishing Point tools" })).toBeInTheDocument();
    await userEvent.click(within(dlg).getByRole("button", { name: "OK" }));
    await waitFor(() => expect(filters()).toHaveLength(1));
    expect(filters()![0].settings).toMatchObject({ kind: "vanishingPoint", planes: [], ops: [] });

    await userEvent.dblClick(within(layersList()).getByText("Vanishing Point"));
    const edit = await screen.findByRole("dialog", { name: "Vanishing Point" });
    expect(within(edit).getByText(/Editing the smart filter on "Box A"/)).toBeInTheDocument();
  });

  it("open on Shift+Ctrl+X and Alt+Ctrl+V", async () => {
    await smartBox();
    await userEvent.keyboard("{Control>}{Shift>}x{/Shift}{/Control}");
    const liquify = await screen.findByRole("dialog", { name: "Liquify" });
    await userEvent.click(within(liquify).getByRole("button", { name: "Cancel" }));
    await userEvent.keyboard("{Control>}{Alt>}v{/Alt}{/Control}");
    await screen.findByRole("dialog", { name: "Vanishing Point" });
  });

  it("ask to convert a shape first, and are offered on a smart object's panel", async () => {
    seed();
    render(<App />);
    await userEvent.click(row("Box A"));
    await menu("Filter");
    await userEvent.click(screen.getByRole("menuitem", { name: /^Liquify…/ }));
    const ask = await screen.findByRole("dialog", { name: "Smart object or rasterize?" });
    await userEvent.click(within(ask).getByRole("button", { name: "Convert to Smart Object" }));
    const dlg = await screen.findByRole("dialog", { name: "Liquify" });
    await userEvent.click(within(dlg).getByRole("button", { name: "Cancel" }));
    const group = await screen.findByRole("group", { name: "Add a Liquify or Vanishing Point filter" });
    await userEvent.click(within(group).getByRole("button", { name: /Vanishing Point…/ }));
    await screen.findByRole("dialog", { name: "Vanishing Point" });
  });

  it("are saved with the design, and listed with what they hold", async () => {
    const f = emptyField(17, 17);
    f.dx[100] = 0.1;
    seed((d) => ({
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
            { id: "f1", enabled: true, blendMode: "normal", opacity: 100, settings: { kind: "liquify", mesh: packMesh(f), freeze: null, faces: [], brush: { size: 100, density: 50, pressure: 100, rate: 80, stylusPressure: false, pinEdges: true } } },
            {
              id: "f2",
              enabled: true,
              blendMode: "normal",
              opacity: 100,
              settings: {
                kind: "vanishingPoint",
                refWidth: 354,
                refHeight: 236,
                planes: [{ id: "p", quad: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }] }],
                ops: [{ id: "o", type: "brush", group: "p", points: [10, 10, 60, 10], diameter: 20, hardness: 50, opacity: 100, heal: "off", color: "#ff0000" }],
                images: [],
                measures: [],
                gridSize: 64,
                measureScale: 1,
                renderGrids: false,
                renderMeasurements: false,
              },
            },
          ],
        } as SmartObjectElement,
        d.elements[1],
      ],
    }));
    render(<App />);
    await userEvent.click(row("Box A"));
    // Loading keeps both, exactly.
    await waitFor(() => expect(within(layersList()).getByText("Liquify")).toBeInTheDocument());
    expect(within(layersList()).getByText("Vanishing Point")).toBeInTheDocument();
    expect(screen.getByText(/Warp mesh/)).toBeInTheDocument();
    expect(screen.getByText(/1 plane · 1 brush stroke/)).toBeInTheDocument();
  });
});
