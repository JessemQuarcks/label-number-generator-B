import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import type { AppState, LabelDesign, SmartObjectElement } from "./types";

/** Filter ▸ Other, end to end: each filter from the menu, through its dialog, onto a smart object — and back from a save. */

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const doc = () => saved()?.designs.find((d) => d.id === "d1");
const smart = () => doc()?.elements.find((e) => e.name === "Box A") as SmartObjectElement | undefined;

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
    ],
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } }));
};

const menu = async (...path: string[]) => {
  for (const label of path) await userEvent.click(screen.getByRole("menuitem", { name: label }));
};

const type = (input: HTMLElement, value: string) => {
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
};

const start = async () => {
  seed();
  render(<App />);
  await userEvent.click(within(screen.getByRole("list", { name: "Layers" })).getByRole("button", { name: "Box A" }));
  await menu("Layer", "Smart Objects", "Convert to Smart Object");
  await waitFor(() => expect(smart()?.type).toBe("smart"));
};

const ok = async (dialog: HTMLElement) => userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
const lastFilter = () => smart()?.filters?.at(-1)?.settings;

vi.setConfig({ testTimeout: 30_000 });

afterEach(() => vi.restoreAllMocks());

describe("Filter ▸ Other", () => {
  it("lists its filters last in the Filter menu", async () => {
    await start();
    await menu("Filter");
    const groups = screen.getAllByRole("menuitem").map((m) => m.textContent ?? "");
    expect(groups.findIndex((t) => t.startsWith("Other"))).toBeGreaterThan(groups.findIndex((t) => t.startsWith("Texture")));
    await menu("Other");
    for (const name of ["Convert to Alpha…", "Custom…", "High Pass…", "HSB/HSL…", "Maximum…", "Minimum…", "Offset…"]) {
      expect(screen.getByRole("menuitem", { name })).toBeTruthy();
    }
  });

  it("High Pass, Maximum and Minimum take a radius", async () => {
    await start();
    await menu("Filter", "Other", "High Pass…");
    let dialog = await screen.findByRole("dialog", { name: "High Pass" });
    type(within(dialog).getByRole("spinbutton", { name: /Radius/ }), "4.5");
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "highPass", radius: 4.5 }));

    await menu("Filter", "Other", "Maximum…");
    dialog = await screen.findByRole("dialog", { name: "Maximum" });
    type(within(dialog).getByRole("spinbutton", { name: /Radius/ }), "3");
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Preserve" }), "Roundness");
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "maximum", radius: 3, preserve: "roundness" }));

    await menu("Filter", "Other", "Minimum…");
    dialog = await screen.findByRole("dialog", { name: "Minimum" });
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "minimum", radius: 1, preserve: "squareness" }));
    expect(smart()!.filters).toHaveLength(3);
  });

  it("Offset moves across and down and fills the gap three ways", async () => {
    await start();
    await menu("Filter", "Other", "Offset…");
    const dialog = await screen.findByRole("dialog", { name: "Offset" });
    type(within(dialog).getByRole("spinbutton", { name: /Horizontal/ }), "120");
    type(within(dialog).getByRole("spinbutton", { name: /Vertical/ }), "-40");
    expect((within(dialog).getByRole("radio", { name: "Wrap Around" }) as HTMLInputElement).checked).toBe(true);
    await userEvent.click(within(dialog).getByRole("radio", { name: "Repeat Edge Pixels" }));
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "offset", horizontal: 120, vertical: -40, undefinedAreas: "repeat" }));
  });

  it("Custom takes a grid of weights, Scale and Offset", async () => {
    await start();
    await menu("Filter", "Other", "Custom…");
    const dialog = await screen.findByRole("dialog", { name: "Custom" });
    const cells = within(within(dialog).getByRole("group", { name: "Weights" })).getAllByRole("textbox");
    expect(cells).toHaveLength(25);
    expect((cells[12] as HTMLInputElement).value).toBe("5");
    fireEvent.change(cells[12], { target: { value: "9" } });
    fireEvent.change(cells[0], { target: { value: "-2" } });
    fireEvent.change(cells[7], { target: { value: "" } });
    type(within(dialog).getByRole("spinbutton", { name: /Scale/ }), "3");
    type(within(dialog).getByRole("spinbutton", { name: /Offset/ }), "16");
    await ok(dialog);
    await waitFor(() => expect(lastFilter()?.kind).toBe("custom"));
    const s = lastFilter() as { kernel: number[]; scale: number; offset: number };
    expect(s.kernel).toEqual([-2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 9, -1, 0, 0, 0, -1, 0, 0, 0, 0, 0, 0, 0]);
    expect(s).toMatchObject({ scale: 3, offset: 16 });
  });

  it("HSB/HSL and Convert to Alpha have their own options", async () => {
    await start();
    await menu("Filter", "Other", "HSB/HSL…");
    let dialog = await screen.findByRole("dialog", { name: "HSB/HSL" });
    await userEvent.click(within(within(dialog).getByRole("group", { name: "Row Order" })).getByRole("button", { name: "HSL" }));
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "hsbHsl", input: "rgb", output: "hsl" }));

    await menu("Filter", "Other", "Convert to Alpha…");
    dialog = await screen.findByRole("dialog", { name: "Convert to Alpha" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Colour to remove" }), { target: { value: "#000000" } });
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "convertToAlpha", color: "#000000", transparencyThreshold: 0, opacityThreshold: 100 }));
  });

  it("come back from a save, with bad values put right", async () => {
    await start();
    const state = saved()!;
    const el = state.designs[0].elements[0] as SmartObjectElement;
    const f = (settings: unknown) => ({ id: `f${Math.random()}`, enabled: true, blendMode: "normal", opacity: 100, settings });
    el.filters = [
      f({ kind: "maximum", radius: 9000, preserve: "triangles" }),
      f({ kind: "offset", horizontal: 12.4, vertical: "x", undefinedAreas: "wrap" }),
      f({ kind: "custom", kernel: [1, 2, 3], scale: 0, offset: 99999 }),
      f({ kind: "hsbHsl", input: "cmyk", output: "hsl" }),
      f({ kind: "convertToAlpha", color: "white", transparencyThreshold: 80, opacityThreshold: 20 }),
      f({ kind: "highPass", radius: -4 }),
    ] as SmartObjectElement["filters"];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    document.body.innerHTML = "";
    render(<App />);
    await userEvent.click(within(screen.getByRole("list", { name: "Layers" })).getByRole("button", { name: "Box A" }));
    // Any change writes the design back out, normalised.
    await menu("Filter", "Other", "Minimum…");
    await ok(await screen.findByRole("dialog", { name: "Minimum" }));
    await waitFor(() => expect(smart()?.filters).toHaveLength(7));
    expect(smart()!.filters!.map((x) => x.settings).slice(0, 6)).toEqual([
      { kind: "maximum", radius: 500, preserve: "squareness" },
      { kind: "offset", horizontal: 12, vertical: 0, undefinedAreas: "wrap" },
      { kind: "custom", kernel: [0, 0, 0, 0, 0, 0, 0, -1, 0, 0, 0, -1, 5, -1, 0, 0, 0, -1, 0, 0, 0, 0, 0, 0, 0], scale: 1, offset: 9999 },
      { kind: "hsbHsl", input: "rgb", output: "hsl" },
      { kind: "convertToAlpha", color: "#ffffff", transparencyThreshold: 80, opacityThreshold: 80 },
      { kind: "highPass", radius: 0.1 },
    ]);
  });
});
