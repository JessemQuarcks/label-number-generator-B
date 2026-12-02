import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import type { AppState, LabelDesign, SmartObjectElement } from "./types";

/** Filter ▸ Distort, end to end: each filter from the menu, through its dialog, onto a smart object — and back from a save. */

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

describe("Filter ▸ Distort", () => {
  it("lists its nine filters in one Distort submenu, ahead of the Filter Gallery's", async () => {
    await start();
    await menu("Filter");
    expect(screen.getAllByRole("menuitem").filter((m) => (m.textContent ?? "").startsWith("Distort"))).toHaveLength(1);
    await menu("Distort");
    const names = ["Displace…", "Pinch…", "Polar Coordinates…", "Ripple…", "Shear…", "Spherize…", "Twirl…", "Wave…", "ZigZag…", "Diffuse Glow…", "Glass…", "Ocean Ripple…"];
    const items = screen.getAllByRole("menuitem").map((m) => m.textContent ?? "");
    const order = names.map((n) => items.findIndex((t) => t.startsWith(n)));
    expect(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1]))).toBe(true);
  });

  it("is a group of its own under Add a smart filter", async () => {
    await start();
    const group = await screen.findByRole("group", { name: "Add a Distort filter" });
    for (const name of ["Displace", "Pinch", "Polar Coordinates", "Ripple", "Shear", "Spherize", "Twirl", "Wave", "ZigZag"]) {
      expect(within(group).getByRole("button", { name })).toBeTruthy();
    }
  });

  it("Pinch, Twirl, Spherize, Ripple and ZigZag take amounts and a style", async () => {
    await start();
    await menu("Filter", "Distort", "Pinch…");
    let dialog = await screen.findByRole("dialog", { name: "Pinch" });
    type(within(dialog).getByRole("spinbutton", { name: /Amount/ }), "-75");
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "pinch", amount: -75 }));

    await menu("Filter", "Distort", "Twirl…");
    dialog = await screen.findByRole("dialog", { name: "Twirl" });
    type(within(dialog).getByRole("spinbutton", { name: /Angle/ }), "240");
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "twirl", angle: 240 }));

    await menu("Filter", "Distort", "Spherize…");
    dialog = await screen.findByRole("dialog", { name: "Spherize" });
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Mode" }), "Horizontal only");
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "spherize", amount: 100, mode: "horizontal" }));

    await menu("Filter", "Distort", "Ripple…");
    dialog = await screen.findByRole("dialog", { name: "Ripple" });
    type(within(dialog).getByRole("spinbutton", { name: /Amount/ }), "350");
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Size" }), "Large");
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "ripple", amount: 350, size: "large" }));

    await menu("Filter", "Distort", "ZigZag…");
    dialog = await screen.findByRole("dialog", { name: "ZigZag" });
    type(within(dialog).getByRole("spinbutton", { name: /Amount/ }), "40");
    type(within(dialog).getByRole("spinbutton", { name: /Ridges/ }), "8");
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Style" }), "Around Center");
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "zigzag", amount: 40, ridges: 8, style: "aroundCenter" }));
    expect(smart()!.filters).toHaveLength(5);
  });

  it("Polar Coordinates converts either way", async () => {
    await start();
    await menu("Filter", "Distort", "Polar Coordinates…");
    const dialog = await screen.findByRole("dialog", { name: "Polar Coordinates" });
    expect((within(dialog).getByRole("radio", { name: "Rectangular to Polar" }) as HTMLInputElement).checked).toBe(true);
    await userEvent.click(within(dialog).getByRole("radio", { name: "Polar to Rectangular" }));
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "polarCoordinates", mode: "polarToRectangular" }));
  });

  it("Shear has a curve to bend: points are added, moved and removed", async () => {
    await start();
    await menu("Filter", "Distort", "Shear…");
    const dialog = await screen.findByRole("dialog", { name: "Shear" });
    const curve = within(dialog).getByRole("group", { name: "Shear curve" });
    expect(within(curve).getAllByRole("slider")).toHaveLength(2);
    vi.spyOn(curve, "getBoundingClientRect").mockReturnValue({ top: 0, left: 0, width: 132, height: 150, right: 132, bottom: 150, x: 0, y: 0, toJSON: () => ({}) });
    // A click half-way down, three quarters of the way across.
    fireEvent.pointerDown(curve, { clientX: 99, clientY: 75, buttons: 1 });
    fireEvent.pointerUp(curve);
    expect(within(curve).getAllByRole("slider")).toHaveLength(3);
    // The top end moves across only.
    const top = within(curve).getByRole("slider", { name: "Point 1 of 3" });
    fireEvent.keyDown(top, { key: "ArrowLeft", shiftKey: true });
    fireEvent.keyDown(within(curve).getByRole("slider", { name: "Point 1 of 3" }), { key: "ArrowDown" });
    await userEvent.click(within(dialog).getByRole("radio", { name: "Repeat Edge Pixels" }));
    await ok(dialog);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "shear", points: [[-0.1, 0], [0.5, 0.5], [0, 1]], undefinedAreas: "repeat" }));

    // Edited again: the middle point is taken away, the ends can't be.
    await userEvent.dblClick(within(screen.getByRole("list", { name: "Layers" })).getByText("Shear"));
    const again = await screen.findByRole("dialog", { name: "Shear" });
    const curve2 = within(again).getByRole("group", { name: "Shear curve" });
    fireEvent.keyDown(within(curve2).getByRole("slider", { name: "Point 2 of 3" }), { key: "Delete" });
    fireEvent.keyDown(within(curve2).getByRole("slider", { name: "Point 1 of 2" }), { key: "Delete" });
    expect(within(curve2).getAllByRole("slider")).toHaveLength(2);
    await ok(again);
    await waitFor(() => expect(lastFilter()).toEqual({ kind: "shear", points: [[-0.1, 0], [0, 1]], undefinedAreas: "repeat" }));
    expect(smart()!.filters).toHaveLength(1);
  });

  it("Wave takes generators, ranges kept in order, a type and a fresh draw", async () => {
    await start();
    await menu("Filter", "Distort", "Wave…");
    const dialog = await screen.findByRole("dialog", { name: "Wave" });
    type(within(dialog).getByRole("spinbutton", { name: /Number of Generators/ }), "3");
    // A least above the most pulls the most up with it.
    type(within(dialog).getByRole("spinbutton", { name: /Wavelength Min/ }), "200");
    type(within(dialog).getByRole("spinbutton", { name: /Amplitude Max/ }), "2");
    type(within(dialog).getByRole("spinbutton", { name: /Scale Vert/ }), "0");
    await userEvent.click(within(within(dialog).getByRole("group", { name: "Type" })).getByRole("button", { name: "Square" }));
    await userEvent.click(within(dialog).getByRole("radio", { name: "Wrap Around" }));
    const before = (lastFilter() as { seed?: number } | undefined)?.seed;
    await userEvent.click(within(dialog).getByRole("button", { name: "Randomize" }));
    await ok(dialog);
    await waitFor(() => expect(lastFilter()?.kind).toBe("wave"));
    const s = lastFilter() as { seed: number };
    expect(s).toMatchObject({
      generators: 3,
      wavelengthMin: 200,
      wavelengthMax: 200,
      amplitudeMin: 2,
      amplitudeMax: 2,
      scaleH: 100,
      scaleV: 0,
      type: "square",
      undefinedAreas: "wrap",
    });
    expect(s.seed).toBeGreaterThan(0);
    expect(s.seed).not.toBe(before);
  });

  it("Displace takes two scales, a map and how to lay it", async () => {
    await start();
    await menu("Filter", "Distort", "Displace…");
    const dialog = await screen.findByRole("dialog", { name: "Displace" });
    type(within(dialog).getByRole("spinbutton", { name: /Horizontal Scale/ }), "25");
    type(within(dialog).getByRole("spinbutton", { name: /Vertical Scale/ }), "-40");
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Map" }), "Blocks");
    await userEvent.click(within(dialog).getByRole("radio", { name: "Tile" }));
    await userEvent.click(within(dialog).getByRole("radio", { name: "Wrap Around" }));
    expect(within(dialog).getByRole("button", { name: "Choose picture…" })).toBeTruthy();
    await ok(dialog);
    await waitFor(() =>
      expect(lastFilter()).toEqual({ kind: "displace", horizontalScale: 25, verticalScale: -40, mapMode: "tile", undefinedAreas: "wrap", map: "blocks" })
    );
  });

  it("come back from a save, with bad values put right", async () => {
    await start();
    const state = saved()!;
    const el = state.designs[0].elements[0] as SmartObjectElement;
    const f = (settings: unknown) => ({ id: `f${Math.random()}`, enabled: true, blendMode: "normal", opacity: 100, settings });
    // Two values, red and green, for each of 2 × 1 cells.
    const data = btoa(String.fromCharCode(200, 128, 60, 128));
    el.filters = [
      f({ kind: "pinch", amount: 900 }),
      f({ kind: "polarCoordinates", mode: "sideways" }),
      f({ kind: "ripple", amount: "lots", size: "huge" }),
      f({ kind: "shear", points: [[4, 0.5], "x", [0.2, 0.1]], undefinedAreas: "mirror" }),
      f({ kind: "spherize", amount: -250, mode: "vertical" }),
      f({ kind: "twirl", angle: 12.6 }),
      f({ kind: "wave", generators: 0, wavelengthMin: 300, wavelengthMax: 20, amplitudeMin: 5, amplitudeMax: 2000, scaleH: 150, scaleV: -5, type: "saw", seed: 77 }),
      f({ kind: "zigzag", amount: 10, ridges: 99, style: "pondRipples" }),
      f({ kind: "displace", horizontalScale: 5000, verticalScale: 10, mapMode: "tile", undefinedAreas: "wrap", map: "image", image: { name: "m.png", width: 2, height: 1, cols: 2, rows: 1, data } }),
      f({ kind: "displace", horizontalScale: 10, verticalScale: 10, mapMode: "skew", map: "image", image: { name: "m.png", width: 2, height: 1, cols: 9, rows: 9, data } }),
    ] as SmartObjectElement["filters"];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    document.body.innerHTML = "";
    render(<App />);
    await userEvent.click(within(screen.getByRole("list", { name: "Layers" })).getByRole("button", { name: "Box A" }));
    // Any change writes the design back out, normalised.
    await menu("Filter", "Distort", "Twirl…");
    await ok(await screen.findByRole("dialog", { name: "Twirl" }));
    await waitFor(() => expect(smart()?.filters).toHaveLength(11));
    expect(smart()!.filters!.map((x) => x.settings).slice(0, 10)).toEqual([
      { kind: "pinch", amount: 100 },
      { kind: "polarCoordinates", mode: "rectangularToPolar" },
      { kind: "ripple", amount: 100, size: "medium" },
      { kind: "shear", points: [[0.2, 0], [0.2, 0.1], [1, 0.5], [1, 1]], undefinedAreas: "wrap" },
      { kind: "spherize", amount: -100, mode: "vertical" },
      { kind: "twirl", angle: 13 },
      { kind: "wave", generators: 1, wavelengthMin: 300, wavelengthMax: 300, amplitudeMin: 5, amplitudeMax: 999, scaleH: 100, scaleV: 0, type: "sine", undefinedAreas: "repeat", seed: 77 },
      { kind: "zigzag", amount: 10, ridges: 20, style: "pondRipples" },
      { kind: "displace", horizontalScale: 999, verticalScale: 10, mapMode: "tile", undefinedAreas: "wrap", map: "image", image: { name: "m.png", width: 2, height: 1, cols: 2, rows: 1, data } },
      { kind: "displace", horizontalScale: 10, verticalScale: 10, mapMode: "stretch", undefinedAreas: "repeat", map: "clouds" },
    ]);
  });
});
