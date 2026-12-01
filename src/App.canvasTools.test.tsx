import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { PX_PER_MM } from "./lib/units";
import { linkedSize } from "./lib/geometry";
import { fitPointText } from "./lib/textLayout";
import type { AppState, LabelDesign, LabelElement, TextElement } from "./types";

/**
 * Layer visibility (solo, drag down the eyes, hidden layers on the canvas),
 * point and paragraph text, shapes drawn live, and linked width and height.
 */

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const savedDesign = () => saved()?.designs[0];
const savedEl = (name: string) => savedDesign()?.elements.find((e) => e.name === name);
const shown = () => Object.fromEntries((savedDesign()?.elements ?? []).map((e) => [e.name, e.visible]));

const box = (name: string, x: number, extra: Partial<LabelElement> = {}): LabelElement =>
  ({
    id: name.replace(/\W/g, "").toLowerCase(),
    type: "shape",
    name,
    x,
    y: 0,
    width: 10,
    height: 10,
    rotation: 0,
    visible: true,
    fill: "#ff0000",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    ...extra,
  }) as LabelElement;

const baseDesign = (elements: LabelElement[]): LabelDesign => ({
  id: "d1",
  name: "Seeded",
  width: 100,
  height: 50,
  unit: "mm",
  background: "#ffffff",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  fonts: [],
  elements,
});

const seed = (elements: LabelElement[] = [box("Box A", 0), box("Box B", 20), box("Box C", 40)]) =>
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, designs: [baseDesign(elements)], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } })
  );

const layersList = () => screen.getByRole("list", { name: "Layers" });
const eye = (name: string) => within(layersList()).getByRole("button", { name: new RegExp(`^(Hide|Show) ${name}$`) });
const viewport = () => document.querySelector(".canvas-viewport") as HTMLElement;

afterEach(() => vi.restoreAllMocks());

describe("Layer visibility", () => {
  it("Alt-click on an eye shows only that layer; again brings the others back as they were", async () => {
    seed([box("Box A", 0), box("Box B", 20, { visible: false }), box("Box C", 40)]);
    render(<App />);
    fireEvent.pointerDown(eye("Box A"), { button: 0, altKey: true });
    await waitFor(() => expect(shown()).toEqual({ "Box A": true, "Box B": false, "Box C": false }));
    fireEvent.pointerUp(window);
    fireEvent.pointerDown(eye("Box A"), { button: 0, altKey: true });
    // Box B was already off before the solo, and stays off.
    await waitFor(() => expect(shown()).toEqual({ "Box A": true, "Box B": false, "Box C": true }));
  });

  it("dragging down the eyes gives every layer passed the first one's new state, as one undo step", async () => {
    seed();
    render(<App />);
    fireEvent.pointerDown(eye("Box C"), { button: 0, buttons: 1 });
    fireEvent.pointerEnter(eye("Box B"), { buttons: 1 });
    fireEvent.pointerEnter(eye("Box A"), { buttons: 1 });
    fireEvent.pointerUp(window);
    await waitFor(() => expect(shown()).toEqual({ "Box A": false, "Box B": false, "Box C": false }));

    // Passing over an eye with no button held does nothing.
    fireEvent.pointerEnter(eye("Box B"), { buttons: 0 });
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(shown()).toEqual({ "Box A": true, "Box B": true, "Box C": true }));
  });

  it("still toggles from the keyboard", async () => {
    seed();
    render(<App />);
    fireEvent.click(eye("Box A"));
    await waitFor(() => expect(savedEl("Box A")?.visible).toBe(false));
  });

  it("a layer that is switched off cannot be picked on the canvas", async () => {
    seed([box("Box A", 0), box("Box B", 20, { visible: false })]);
    render(<App />);
    expect(screen.getByRole("button", { name: "Select Box A" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Select Box B" })).toBeNull();
  });

  it("the Move tool keeps the ordinary cursor over a layer, and layers have no dotted edges", () => {
    seed();
    render(<App />);
    const hit = screen.getByRole("button", { name: "Select Box A" });
    expect(hit.style.cursor).toBe("default");
    expect(hit.className).not.toContain("layer-hit-edges");
    expect(viewport().style.cursor).toBe("default");
  });
});

describe("Text tool", () => {
  it("a click makes point text; a drag makes a paragraph box that the Text tool can resize", async () => {
    seed([]);
    render(<App />);
    await userEvent.keyboard("t");
    fireEvent.pointerDown(viewport(), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerUp(window, { clientX: 0, clientY: 0 });
    await waitFor(() => expect(savedDesign()?.elements).toHaveLength(1));
    expect((savedDesign()?.elements[0] as TextElement).textMode).toBe("point");
    expect(screen.queryByRole("button", { name: /^Resize Text/ })).toBeNull();

    await userEvent.keyboard("{Escape}");
    fireEvent.pointerDown(viewport(), { button: 0, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(window, { clientX: 500 + 30 * PX_PER_MM, clientY: 500 + 20 * PX_PER_MM });
    fireEvent.pointerUp(window);
    await waitFor(() => expect(savedDesign()?.elements).toHaveLength(2));
    const paragraph = savedDesign()?.elements.find((e) => (e as TextElement).textMode !== "point") as TextElement;
    expect(paragraph.type).toBe("text");
    expect(paragraph.textMode).toBeUndefined();
    // Still on the Text tool, the paragraph's box has its handles.
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Resize Text/ })).toHaveLength(8));
  });
});

describe("Shape tool", () => {
  it("draws the shape itself while it is dragged out", async () => {
    seed([]);
    render(<App />);
    await userEvent.keyboard("u");
    const surface = () => document.querySelector("[data-label-surface]") as HTMLElement;
    const before = surface().innerHTML;
    fireEvent.pointerDown(viewport(), { button: 0, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(window, { clientX: 200, clientY: 100 });
    // Not yet released: nothing saved, but the label already shows the shape.
    await waitFor(() => expect(surface().innerHTML).not.toBe(before));
    expect(savedDesign()?.elements).toHaveLength(0);
    expect(document.querySelector('[data-drawing="shape"]')?.className).not.toContain("border");
    fireEvent.pointerUp(window);
    await waitFor(() => expect(savedDesign()?.elements).toHaveLength(1));
    expect(document.querySelector("[data-drawing]")).toBeNull();
  });
});

describe("Linked width and height", () => {
  it("linkedSize scales the other side only when linked", () => {
    expect(linkedSize({ width: 20, height: 10 }, { width: 40 })).toEqual({ width: 40 });
    expect(linkedSize({ width: 20, height: 10, lockAspect: true }, { width: 40 })).toEqual({ width: 40, height: 20 });
    expect(linkedSize({ width: 20, height: 10, lockAspect: true }, { height: 5 })).toEqual({ width: 10, height: 5 });
    // Neither side passes the limit.
    expect(linkedSize({ width: 20, height: 10, lockAspect: true }, { width: 400 }, 100)).toEqual({ width: 100, height: 50 });
  });

  it("the link in Properties makes a width edit carry the height", async () => {
    seed([box("Box A", 0, { width: 20, height: 10 })]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Select Box A" }));
    await userEvent.click(screen.getByRole("tab", { name: "Layer" }));
    await userEvent.click(await screen.findByRole("button", { name: /Link width and height/ }));
    await waitFor(() => expect(savedEl("Box A")?.lockAspect).toBe(true));
    const width = screen.getAllByLabelText(/^Width/)[0];
    fireEvent.change(width, { target: { value: "40" } });
    fireEvent.blur(width);
    await waitFor(() => {
      expect(savedEl("Box A")?.width).toBeCloseTo(40);
      expect(savedEl("Box A")?.height).toBeCloseTo(20);
    });
  });
});

describe("Point text fitting", () => {
  const text = (extra: Partial<TextElement> = {}): TextElement =>
    ({
      id: "t",
      type: "text",
      name: "Text",
      x: 10,
      y: 10,
      width: 20,
      height: 5,
      rotation: 0,
      visible: true,
      text: "Hi",
      textMode: "point",
      typography: {
        fontFamily: "sans-serif",
        fontSize: 10,
        fontWeight: 400,
        italic: false,
        underline: false,
        color: "#000",
        align: "left",
        verticalAlign: "top",
        letterSpacing: 0,
        lineHeight: 1.2,
        textTransform: "none",
      },
      ...extra,
    }) as TextElement;

  /** Pretend layout: every character is 2mm wide at 10pt, a line 5mm tall. */
  const fakeLayout = () =>
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const scale = parseFloat(this.style.fontSize || "10") / 10;
      const lines = (this.textContent ?? "").split("\n");
      const w = Math.max(...lines.map((l) => l.length)) * 2 * scale * PX_PER_MM;
      const h = lines.length * 5 * scale * PX_PER_MM;
      return { width: w, height: h, x: 0, y: 0, left: 0, top: 0, right: w, bottom: h, toJSON: () => ({}) } as DOMRect;
    });

  it("typing grows the box away from the aligned edge", () => {
    fakeLayout();
    const prev = baseDesign([text()]);
    const left = fitPointText(prev, baseDesign([text({ text: "Hello there" })])).elements[0];
    expect(left.x).toBe(10);
    expect(left.width).toBeCloseTo(22, 1);

    const centred = text({ typography: { ...text().typography, align: "center" } });
    const grown = fitPointText(baseDesign([centred]), baseDesign([{ ...centred, text: "Hello there" }])).elements[0];
    // 20mm wide became 22mm: one more mm each side.
    expect(grown.x).toBeCloseTo(9, 1);
  });

  it("resizing the box scales the type instead of wrapping it", () => {
    fakeLayout();
    const el = text({ text: "Hello", width: 10, height: 5 });
    const out = fitPointText(baseDesign([el]), baseDesign([{ ...el, width: 20 }])).elements[0] as TextElement;
    expect(out.typography.fontSize).toBe(20);
    expect(out.width).toBeCloseTo(20, 1);
    expect(out.height).toBeCloseTo(10, 1);
  });

  it("leaves paragraph text alone", () => {
    fakeLayout();
    const el = text({ textMode: undefined });
    const next = baseDesign([{ ...el, text: "Hello there" }]);
    expect(fitPointText(baseDesign([el]), next)).toBe(next);
  });
});
