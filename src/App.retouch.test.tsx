import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { normalizeWorkspace, WORKSPACE_KEY } from "./lib/workspace";
import type { AppState, LabelDesign, LabelElement } from "./types";

/**
 * The Clone Stamp and Spot Healing Brush in the editor: picking them, their
 * options, where they paint and Alt-click for the clone source. jsdom has
 * no 2D canvas, so the pixels themselves are covered by lib/retouch's tests.
 */

const photo = (extra: Partial<LabelElement> = {}): LabelElement =>
  ({
    id: "photo",
    type: "raster",
    name: "Photo",
    x: 0,
    y: 0,
    width: 40,
    height: 20,
    rotation: 0,
    visible: true,
    src: "",
    pxWidth: 40,
    pxHeight: 20,
    ...extra,
  }) as LabelElement;

const art = (): LabelElement =>
  ({
    id: "art",
    type: "shape",
    name: "Art",
    x: 50,
    y: 0,
    width: 10,
    height: 10,
    rotation: 0,
    visible: true,
    fill: "#ff0000",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
  }) as LabelElement;

const seed = (elements: LabelElement[]) => {
  const design: LabelDesign = {
    id: "d1",
    name: "Retouch",
    width: 100,
    height: 50,
    unit: "mm",
    background: "#ffffff",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    fonts: [],
    elements,
  };
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } })
  );
};

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const savedWs = () => normalizeWorkspace(JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "null"));
const viewport = () => document.querySelector(".canvas-viewport") as HTMLElement;
const toolButton = (label: string) => screen.getByRole("button", { name: `${label} tool` });
const options = (tool: string) => screen.getByRole("toolbar", { name: `${tool} tool options` });
const openMenu = async (...path: (string | RegExp)[]) => {
  for (const name of path) await userEvent.click(await screen.findByRole("menuitem", { name }));
};
const press = (extra: Partial<PointerEventInit> = {}) => {
  fireEvent.pointerDown(viewport(), { button: 0, clientX: 10, clientY: 10, ...extra });
  fireEvent.pointerUp(window);
};

describe("retouching tools", () => {
  it("S picks the Clone Stamp, J the Spot Healing Brush, and both have a slot on the tool strip", async () => {
    seed([photo()]);
    render(<App />);
    await userEvent.keyboard("s");
    expect(toolButton("Clone stamp")).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("j");
    expect(toolButton("Spot healing brush")).toHaveAttribute("aria-pressed", "true");
    // The status bar says how to use it.
    expect(screen.getByText(/Paint over a blemish/)).toBeInTheDocument();
  });

  it("the Clone Stamp shows the brush tip and its own options, and keeps them", async () => {
    seed([photo()]);
    render(<App />);
    await userEvent.keyboard("s");
    const bar = options("Clone stamp");
    for (const label of ["Size", "Hardness", "Opacity", "Flow", "Mode", "Sample"]) {
      expect(within(bar).getByLabelText(label)).toBeInTheDocument();
    }
    // [ and ] size the shared brush.
    const size = within(bar).getByLabelText("Size") as HTMLInputElement;
    fireEvent.keyDown(window, { key: "]", code: "BracketRight" });
    expect(size.value).toBe("35");

    await userEvent.click(within(bar).getByRole("switch", { name: "Aligned" }));
    await userEvent.selectOptions(within(bar).getByLabelText("Sample"), "all");
    await userEvent.selectOptions(within(bar).getByLabelText("Mode"), "lighten");
    // Sampling more than the layer offers to leave adjustment layers out.
    expect(within(bar).getByRole("button", { name: /Ignore adjustment layers/ })).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(within(bar).getByRole("button", { name: /Clone source/ }));
    const panel = screen.getByRole("dialog", { name: "Clone source" });
    const w = within(panel).getByLabelText("W") as HTMLInputElement;
    await userEvent.clear(w);
    await userEvent.type(w, "150{Enter}");
    await userEvent.click(within(panel).getByRole("button", { name: "Flip horizontal" }));
    await userEvent.click(within(panel).getByRole("switch", { name: "Clipped to the brush" }));

    await waitFor(() =>
      expect(savedWs().toolDefaults.clone).toMatchObject({
        aligned: false,
        sample: "all",
        mode: "lighten",
        // Linked: the height follows.
        scaleX: 150,
        scaleY: 150,
        flipX: true,
        overlayClipped: false,
      })
    );
    expect(savedWs().toolDefaults.brush.size).toBe(35);
  });

  it("the Spot Healing Brush has Mode, Type, Sample all layers and Diffusion", async () => {
    seed([photo()]);
    render(<App />);
    await userEvent.keyboard("j");
    const bar = options("Spot healing brush");
    expect(within(bar).getByRole("radio", { name: "Content-aware" })).toHaveAttribute("aria-checked", "true");
    await userEvent.click(within(bar).getByRole("radio", { name: "Proximity match" }));
    await userEvent.selectOptions(within(bar).getByLabelText("Mode"), "replace");
    await userEvent.click(within(bar).getByRole("switch", { name: "Sample all layers" }));
    const diffusion = within(bar).getByLabelText("Diffusion") as HTMLInputElement;
    await userEvent.clear(diffusion);
    await userEvent.type(diffusion, "2{Enter}");
    await waitFor(() =>
      expect(savedWs().toolDefaults.heal).toEqual({ type: "proximity", mode: "replace", sampleAll: true, diffusion: 2 })
    );
  });

  it("Alt-click sets the clone source; painting before that says how", async () => {
    seed([photo()]);
    render(<App />);
    await userEvent.click(within(screen.getByRole("list", { name: "Layers" })).getByRole("button", { name: "Photo" }));
    await userEvent.keyboard("s");
    press();
    expect(await screen.findByText(/Alt-click to set where the Clone Stamp copies from/)).toBeInTheDocument();
    expect(document.querySelector("[data-clone-source]")).toBeNull();

    press({ altKey: true, clientX: 30, clientY: 20 });
    await waitFor(() => expect(document.querySelector("[data-clone-source]")).not.toBeNull());
    // Holding Alt shows a target to pick the source with.
    fireEvent.keyDown(document.body, { key: "Alt", altKey: true });
    await waitFor(() => expect(viewport().style.cursor).toBe("crosshair"));
    fireEvent.keyUp(document.body, { key: "Alt" });
    await waitFor(() => expect(viewport().style.cursor).toBe("none"));
  });

  it("works on pixels: asks for a pixel layer (or Sample all layers) and never paints over other kinds", async () => {
    seed([art()]);
    render(<App />);
    await userEvent.keyboard("j");
    // Nothing selected and only the current layer sampled: nothing to heal.
    press();
    expect(await screen.findByText(/Select a pixel layer to retouch/)).toBeInTheDocument();
    expect(saved()?.designs[0].elements).toHaveLength(1);

    // A shape selected: rasterize it first.
    await userEvent.click(within(screen.getByRole("list", { name: "Layers" })).getByRole("button", { name: "Art" }));
    press();
    expect(await screen.findByText(/rasterize "Art" first/)).toBeInTheDocument();
    expect(saved()?.designs[0].elements).toHaveLength(1);
  });

  it("with Sample all layers and nothing selected, heals onto a new empty layer", async () => {
    seed([art()]);
    render(<App />);
    await userEvent.keyboard("j");
    await userEvent.click(within(options("Spot healing brush")).getByRole("switch", { name: "Sample all layers" }));
    press();
    expect(await screen.findByText(/Painting on a new pixel layer/)).toBeInTheDocument();
    await waitFor(() => expect(saved()?.designs[0].elements.some((e) => e.type === "raster")).toBe(true));
  });

  it("stays on a targeted layer mask, and says so", async () => {
    seed([photo()]);
    render(<App />);
    const layers = screen.getByRole("list", { name: "Layers" });
    await userEvent.click(within(layers).getByRole("button", { name: "Photo" }));
    await openMenu("Layer", "Layer mask", "Reveal all");
    await userEvent.keyboard("j");
    const thumb = await within(layers).findByRole("button", { name: "Mask of Photo" });
    await userEvent.click(thumb);
    expect(thumb).toHaveAttribute("aria-pressed", "true");
    // Targeting the mask keeps the retouching tool rather than switching to the Brush.
    expect(toolButton("Spot healing brush")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByText(/Retouching the mask of "Photo"/).length).toBeGreaterThan(0);
    await userEvent.keyboard("s");
    expect(screen.getAllByText(/Retouching the mask of "Photo" · Alt-click to set the source/).length).toBeGreaterThan(0);
  });
});
