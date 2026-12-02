import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { PX_PER_MM } from "./lib/units";
import type { AppState, LabelDesign, LabelElement, ShapeElement, VectorPath } from "./types";

/**
 * The Pen tools, the path selection tools, the Paths panel and vector masks,
 * driven through the real editor.
 */

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const savedDesign = () => saved()?.designs[0];
const workPath = () => savedDesign()?.paths?.find((p) => p.work);
const savedEl = (name: string) => savedDesign()?.elements.find((e) => e.name === name);

const box = (name: string, x: number, extra: Partial<LabelElement> = {}): LabelElement =>
  ({
    id: name.replace(/\W/g, "").toLowerCase(),
    type: "shape",
    name,
    x,
    y: 10,
    width: 20,
    height: 20,
    rotation: 0,
    visible: true,
    fill: "#ff0000",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    ...extra,
  }) as LabelElement;

const seed = (elements: LabelElement[] = [], extra: Partial<LabelDesign> = {}) => {
  const design: LabelDesign = {
    id: "d1",
    name: "Paths",
    width: 100,
    height: 60,
    unit: "mm",
    background: "#ffffff",
    border: { style: "none", width: 0, color: "#000000", radius: 0 },
    fonts: [],
    elements,
    ...extra,
  };
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } })
  );
};

const viewport = () => document.querySelector(".canvas-viewport") as HTMLElement;
/** At 100% zoom: 1 mm is PX_PER_MM screen pixels from the label's corner. */
const at = (mm: number) => mm * PX_PER_MM;

const click = (x: number, y: number, init: Record<string, unknown> = {}) => {
  fireEvent.pointerDown(viewport(), { button: 0, clientX: at(x), clientY: at(y), ...init });
  fireEvent.pointerUp(window, { clientX: at(x), clientY: at(y) });
};

const drag = (from: [number, number], to: [number, number], init: Record<string, unknown> = {}) => {
  fireEvent.pointerDown(viewport(), { button: 0, clientX: at(from[0]), clientY: at(from[1]), ...init });
  const steps = 6;
  for (let i = 1; i <= steps; i += 1) {
    const x = from[0] + ((to[0] - from[0]) * i) / steps;
    const y = from[1] + ((to[1] - from[1]) * i) / steps;
    fireEvent.pointerMove(window, { clientX: at(x), clientY: at(y), ...init });
  }
  fireEvent.pointerUp(window, { clientX: at(to[0]), clientY: at(to[1]) });
};

const setup = async (elements?: LabelElement[], extra?: Partial<LabelDesign>) => {
  seed(elements, extra);
  render(<App />);
  await userEvent.keyboard("{Control>}1{/Control}");
};

const toolButton = (name: string) => screen.getByRole("button", { name: `${name} tool` });
const pathsList = () => screen.getByRole("listbox", { name: "Paths" });
const points = (path: VectorPath | undefined, sub = 0) => path?.subpaths[sub]?.points.map((p) => [Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100]);

const openMenu = async (...path: (string | RegExp)[]) => {
  for (const name of path) await userEvent.click(await screen.findByRole("menuitem", { name }));
};
/** Pick a tool from the right-click menu on a tool slot. */
const pickFromSlot = async (slot: string, name: RegExp) => {
  fireEvent.contextMenu(toolButton(slot));
  await userEvent.click(await screen.findByRole("menuitemcheckbox", { name }));
};

afterEach(() => vi.restoreAllMocks());

describe("Pen tool family", () => {
  it("P picks the pen tools and Shift+P cycles Pen, Freeform, Content-Aware Tracing and Curvature; A the path selection tools", async () => {
    await setup();
    await userEvent.keyboard("p");
    expect(toolButton("Pen")).toHaveAttribute("aria-pressed", "true");
    // The Paths panel opens the first time.
    expect(pathsList()).toBeInTheDocument();
    for (const next of ["Freeform pen", "Content-aware tracing", "Curvature pen", "Pen"]) {
      await userEvent.keyboard("{Shift>}P{/Shift}");
      expect(toolButton(next)).toHaveAttribute("aria-pressed", "true");
    }
    await userEvent.keyboard("a");
    expect(toolButton("Path selection")).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("{Shift>}A{/Shift}");
    expect(toolButton("Direct selection")).toHaveAttribute("aria-pressed", "true");
  });

  it("the tool menu lists every pen tool, including the anchor point tools", async () => {
    await setup();
    await userEvent.keyboard("p");
    fireEvent.contextMenu(toolButton("Pen"));
    const menu = await screen.findByRole("menu", { name: "Pen tools" });
    for (const name of ["Pen", "Freeform pen", "Content-aware tracing", "Curvature pen", "Add anchor point", "Delete anchor point", "Convert point"]) {
      expect(within(menu).getByRole("menuitemcheckbox", { name: new RegExp(`^${name}`) })).toBeInTheDocument();
    }
  });
});

describe("Pen tool: drawing paths", () => {
  it("clicks place corners and a click on the first anchor closes the Work Path", async () => {
    await setup();
    await userEvent.keyboard("p");
    click(10, 10);
    click(40, 10);
    click(40, 40);
    click(10, 10);
    await waitFor(() => expect(workPath()?.path.subpaths[0].closed).toBe(true));
    expect(points(workPath()?.path)).toEqual([
      [10, 10],
      [40, 10],
      [40, 40],
    ]);
    expect(within(pathsList()).getByRole("option", { name: "Work Path" })).toHaveAttribute("aria-selected", "true");
  });

  it("a drag pulls out symmetric handles for a smooth curve; Shift keeps 45°", async () => {
    await setup();
    await userEvent.keyboard("p");
    click(10, 30);
    drag([40, 30], [50, 20]);
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(2));
    const p = workPath()!.path.subpaths[0].points[1];
    expect(p.smooth).toBe(true);
    expect(p.out!.x).toBeCloseTo(50, 6);
    expect(p.out!.y).toBeCloseTo(20, 6);
    expect(p.in!.x).toBeCloseTo(30, 6);
    expect(p.in!.y).toBeCloseTo(40, 6);
    // Shift snaps the next anchor onto a 45° line from the last.
    click(60, 26, { shiftKey: true });
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(3));
    const q = workPath()!.path.subpaths[0].points[2];
    expect(q.y).toBeCloseTo(30, 5);
  });

  it("Backspace removes the last anchor while drawing, and never deletes layers", async () => {
    await setup([box("Keep me", 60)]);
    await userEvent.click(within(screen.getByRole("list", { name: "Layers" })).getByText("Keep me"));
    await userEvent.keyboard("p");
    // In Path mode a selected shape layer is left alone: the pen starts the Work Path.
    click(10, 10);
    click(20, 10);
    click(30, 20);
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(3));
    await userEvent.keyboard("{Backspace}");
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(2));
    expect(savedEl("Keep me")).toBeDefined();
    // Esc finishes the open path; the next click starts a second component.
    await userEvent.keyboard("{Escape}");
    click(10, 50);
    await waitFor(() => expect(workPath()?.path.subpaths).toHaveLength(2));
  });

  it("each anchor is one undo step", async () => {
    await setup();
    await userEvent.keyboard("p");
    click(10, 10);
    click(30, 10);
    click(30, 30);
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(3));
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(2));
    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(1));
  });

  it("with Auto add/delete, clicking a segment adds an anchor and clicking an anchor deletes it", async () => {
    await setup();
    await userEvent.keyboard("p");
    click(10, 10);
    click(50, 10);
    await userEvent.keyboard("{Enter}");
    click(30, 10);
    await waitFor(() => expect(points(workPath()?.path)).toEqual([[10, 10], [30, 10], [50, 10]]));
    click(30, 10);
    await waitFor(() => expect(points(workPath()?.path)).toEqual([[10, 10], [50, 10]]));
  });

  it("clicking an open end carries the path on from it", async () => {
    await setup();
    await userEvent.keyboard("p");
    click(10, 10);
    click(30, 10);
    await userEvent.keyboard("{Escape}");
    // From the first anchor: the path is reversed so it can grow from there.
    click(10, 10);
    click(10, 30);
    await waitFor(() => expect(points(workPath()?.path)).toEqual([[30, 10], [10, 10], [10, 30]]));
  });

  it("in Shape mode the pen makes a vector shape layer with the shape fill", async () => {
    await setup();
    await userEvent.keyboard("p");
    await userEvent.selectOptions(screen.getByLabelText("Mode"), "shape");
    click(20, 10);
    click(60, 10);
    click(40, 50);
    click(20, 10);
    await waitFor(() => expect((savedEl("Shape 1") as ShapeElement | undefined)?.path?.subpaths[0].closed).toBe(true));
    const el = savedEl("Shape 1") as ShapeElement;
    expect(el.shape).toBe("path");
    // The box fits the outline; the outline is stored in fractions of it.
    expect(el).toMatchObject({ x: 20, y: 10, width: 40, height: 40 });
    expect(points(el.path)).toEqual([
      [0, 0],
      [1, 0],
      [0.5, 1],
    ]);
    expect(el.fill).toBe("#e5e7eb");
    expect(savedDesign()?.paths ?? []).toHaveLength(0);
    // The layer's path is listed in the Paths panel.
    expect(within(pathsList()).getByRole("option", { name: "Shape 1 Shape Path" })).toBeInTheDocument();

    // New Layer (the default): the next shape gets a layer of its own…
    click(70, 10);
    click(90, 10);
    click(80, 30);
    click(70, 10);
    await waitFor(() => expect(savedEl("Shape 2")).toMatchObject({ shape: "path", x: 70, width: 20 }));
    expect((savedEl("Shape 1") as ShapeElement).path?.subpaths).toHaveLength(1);
    // …while Combine adds a component to the selected shape layer.
    await userEvent.selectOptions(screen.getByLabelText("Path operation"), "combine");
    click(70, 40);
    click(90, 40);
    click(80, 55);
    click(70, 40);
    await waitFor(() => expect((savedEl("Shape 2") as ShapeElement).path?.subpaths).toHaveLength(2));
  });
});

describe("Editing paths", () => {
  const square: VectorPath = {
    subpaths: [
      {
        points: [
          { x: 10, y: 10 },
          { x: 30, y: 10 },
          { x: 30, y: 30 },
          { x: 10, y: 30 },
        ],
        closed: true,
        op: "combine",
      },
    ],
  };
  const withWorkPath = async () => {
    await setup([], { paths: [{ id: "wp", name: "Work Path", work: true, path: square }] });
    await userEvent.keyboard("p");
    await userEvent.click(within(pathsList()).getByRole("option", { name: "Work Path" }));
  };

  it("Direct Selection drags an anchor; Delete removes it and opens the path", async () => {
    await withWorkPath();
    await userEvent.keyboard("{Shift>}A{/Shift}");
    expect(toolButton("Direct selection")).toHaveAttribute("aria-pressed", "true");
    drag([30, 30], [40, 35]);
    await waitFor(() => expect(points(workPath()?.path)).toEqual([[10, 10], [30, 10], [40, 35], [10, 30]]));
    await userEvent.keyboard("{Delete}");
    await waitFor(() => expect(workPath()?.path.subpaths[0].closed).toBe(false));
    expect(points(workPath()?.path)).toEqual([[10, 30], [10, 10], [30, 10]]);
  });

  it("Direct Selection marquees anchors and the arrow keys nudge them", async () => {
    await withWorkPath();
    await userEvent.keyboard("{Shift>}A{/Shift}");
    drag([25, 5], [35, 35]);
    await userEvent.keyboard("{Shift>}{ArrowRight}{/Shift}");
    await waitFor(() => expect(points(workPath()?.path)).toEqual([[10, 10], [31, 10], [31, 30], [10, 30]]));
  });

  it("dragging a straight segment with Direct Selection moves it", async () => {
    await withWorkPath();
    await userEvent.keyboard("{Shift>}A{/Shift}");
    drag([20, 10], [20, 5]);
    await waitFor(() => expect(points(workPath()?.path)).toEqual([[10, 5], [30, 5], [30, 30], [10, 30]]));
  });

  it("Add, Delete and Convert Point tools", async () => {
    await withWorkPath();
    await pickFromSlot("Pen", /^Add anchor point/);
    click(20, 30);
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(5));
    await pickFromSlot("Add anchor point", /^Delete anchor point/);
    click(30, 10);
    await waitFor(() => expect(points(workPath()?.path)).toEqual([[10, 10], [30, 30], [20, 30], [10, 30]]));
    await pickFromSlot("Delete anchor point", /^Convert point/);
    // Drag from a corner: smooth handles come out.
    drag([10, 10], [15, 5]);
    await waitFor(() => expect(workPath()?.path.subpaths[0].points[0].out?.x).toBeCloseTo(15, 6));
    expect(workPath()?.path.subpaths[0].points[0].in?.y).toBeCloseTo(15, 6);
    // A click turns it back into a corner.
    click(10, 10);
    await waitFor(() => expect(workPath()?.path.subpaths[0].points[0].out).toBeUndefined());
  });

  it("Path Selection picks a shape layer's outline by clicking inside, and drags the whole component", async () => {
    await setup([box("Square", 40)]);
    await userEvent.keyboard("a");
    drag([50, 20], [55, 25]);
    await waitFor(() => expect(savedEl("Square")).toMatchObject({ shape: "path", x: 45, y: 15, width: 20, height: 20 }));
    // Alt-drag leaves the original and moves a copy.
    drag([55, 25], [85, 25], { altKey: true });
    await waitFor(() => expect((savedEl("Square") as ShapeElement).path?.subpaths).toHaveLength(2));
    expect(savedEl("Square")).toMatchObject({ x: 45, width: 50 });
  });

  it("the Path operation applies to the selected components", async () => {
    await setup([box("Square", 40)]);
    await userEvent.keyboard("a");
    click(50, 20);
    await userEvent.selectOptions(screen.getByLabelText("Path operation"), "subtract");
    await waitFor(() => expect((savedEl("Square") as ShapeElement).path?.subpaths[0].op).toBe("subtract"));
  });
});

describe("Other pen tools", () => {
  it("the Curvature Pen threads a smooth curve through its points; double-click makes a corner", async () => {
    await setup();
    await userEvent.keyboard("p{Shift>}P{/Shift}{Shift>}P{/Shift}{Shift>}P{/Shift}");
    expect(toolButton("Curvature pen")).toHaveAttribute("aria-pressed", "true");
    click(10, 40);
    click(30, 10);
    click(50, 40);
    await waitFor(() => expect(workPath()?.path.subpaths[0].points).toHaveLength(3));
    const mid = workPath()!.path.subpaths[0].points[1];
    expect(mid).toMatchObject({ auto: true, smooth: true });
    expect(mid.in!.y).toBeCloseTo(10, 5);
    expect(mid.out!.y).toBeCloseTo(10, 5);
    click(30, 10);
    click(30, 10);
    await waitFor(() => expect(workPath()?.path.subpaths[0].points[1].in).toBeUndefined());
  });

  it("the Freeform Pen fits a freehand drag with a few smooth anchors", async () => {
    await setup();
    await userEvent.keyboard("p{Shift>}P{/Shift}");
    expect(toolButton("Freeform pen")).toHaveAttribute("aria-pressed", "true");
    fireEvent.pointerDown(viewport(), { button: 0, clientX: at(10), clientY: at(30) });
    for (let i = 1; i <= 60; i += 1) {
      const a = (i / 60) * Math.PI;
      fireEvent.pointerMove(window, { clientX: at(30 - Math.cos(a) * 20), clientY: at(30 - Math.sin(a) * 20) });
    }
    fireEvent.pointerUp(window, { clientX: at(50), clientY: at(30) });
    await waitFor(() => expect(workPath()).toBeDefined());
    const pts = workPath()!.path.subpaths[0].points;
    expect(pts.length).toBeGreaterThanOrEqual(2);
    expect(pts.length).toBeLessThanOrEqual(5);
    expect(pts.some((p) => p.out || p.in)).toBe(true);
  });
});

describe("Paths panel", () => {
  const triangle: VectorPath = {
    subpaths: [
      {
        points: [
          { x: 10, y: 10 },
          { x: 50, y: 10 },
          { x: 30, y: 40 },
        ],
        closed: true,
        op: "combine",
      },
    ],
  };

  it("double-click the Work Path to save it under a name; New path and Delete", async () => {
    await setup([], { paths: [{ id: "wp", name: "Work Path", work: true, path: triangle }] });
    await userEvent.click(screen.getByRole("menuitem", { name: "Window" }));
    await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Paths" }));
    await userEvent.dblClick(within(pathsList()).getByRole("option", { name: "Work Path" }));
    const input = screen.getByRole("textbox", { name: "Path name" });
    await userEvent.clear(input);
    await userEvent.type(input, "Outline{Enter}");
    await waitFor(() => expect(savedDesign()?.paths).toEqual([{ id: "wp", name: "Outline", path: triangle }]));
    await userEvent.click(screen.getByRole("button", { name: "Create new path" }));
    await waitFor(() => expect(savedDesign()?.paths?.map((p) => p.name)).toEqual(["Outline", "Path 1"]));
    await userEvent.click(screen.getByRole("button", { name: "Delete path" }));
    await waitFor(() => expect(savedDesign()?.paths?.map((p) => p.name)).toEqual(["Outline"]));
  });

  it("Ctrl+Enter loads the path as a selection, and Make work path turns a selection back into a path", async () => {
    await setup([], { paths: [{ id: "wp", name: "Work Path", work: true, path: triangle }] });
    await userEvent.keyboard("p");
    await userEvent.click(within(pathsList()).getByRole("option", { name: "Work Path" }));
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    await userEvent.click(screen.getByRole("menuitem", { name: "Select" }));
    expect(await screen.findByRole("menuitem", { name: /^Deselect/ })).not.toHaveAttribute("aria-disabled", "true");
    await userEvent.keyboard("{Escape}");
    // Back again: the selection becomes the Work Path (replacing the old one).
    await userEvent.click(screen.getByRole("button", { name: "Make work path from selection" }));
    await userEvent.click(await screen.findByRole("button", { name: "OK" }));
    await waitFor(() => expect(workPath()?.path.subpaths[0].points.length).toBeGreaterThanOrEqual(3));
    expect(savedDesign()?.paths).toHaveLength(1);
    const b = workPath()!.path.subpaths[0].points;
    const xs = b.map((p) => p.x);
    expect(Math.min(...xs)).toBeCloseTo(10, 0);
    expect(Math.max(...xs)).toBeCloseTo(50, 0);
  });

  it("Make Shape turns the active path into a vector shape layer", async () => {
    await setup([], { paths: [{ id: "wp", name: "Work Path", work: true, path: triangle }] });
    await userEvent.keyboard("p");
    await userEvent.click(within(pathsList()).getByRole("option", { name: "Work Path" }));
    await userEvent.click(screen.getByRole("button", { name: "Shape" }));
    await waitFor(() => expect(savedEl("Shape 1")).toMatchObject({ type: "shape", shape: "path", x: 10, y: 10, width: 40, height: 30 }));
  });
});

describe("Vector masks", () => {
  const circleish: VectorPath = {
    subpaths: [
      {
        points: [
          { x: 45, y: 15 },
          { x: 55, y: 15 },
          { x: 55, y: 25 },
          { x: 45, y: 25 },
        ],
        closed: true,
        op: "combine",
      },
    ],
  };

  it("Layer ▸ Vector mask ▸ Current path masks the layer with the path, in fractions of its box", async () => {
    await setup([box("Square", 40)], { paths: [{ id: "p1", name: "Path 1", path: circleish }] });
    await userEvent.click(within(screen.getByRole("list", { name: "Layers" })).getByText("Square"));
    await userEvent.keyboard("p");
    await userEvent.click(within(pathsList()).getByRole("option", { name: "Path 1" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Layer" }));
    await openMenu("Vector mask", "Current path");
    await waitFor(() => expect(savedEl("Square")?.vectorMask?.enabled).toBe(true));
    expect(points(savedEl("Square")!.vectorMask!.path)).toEqual([
      [0.25, 0.25],
      [0.75, 0.25],
      [0.75, 0.75],
      [0.25, 0.75],
    ]);
    // It is listed, and drawn with a CSS mask over the layer.
    expect(within(pathsList()).getByRole("option", { name: "Square Vector Mask" })).toBeInTheDocument();
    const masked = [...document.querySelectorAll<HTMLElement>("[data-label-surface] [style]")].filter((n) =>
      (n.getAttribute("style") ?? "").includes("data:image/svg+xml")
    );
    expect(masked.length).toBeGreaterThan(0);
  });

  it("disables, rasterizes into the layer mask, and deletes", async () => {
    await setup([box("Square", 40, { vectorMask: { path: { subpaths: [] }, enabled: true } })]);
    await userEvent.click(within(screen.getByRole("list", { name: "Layers" })).getByText("Square"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Layer" }));
    await openMenu("Vector mask", "Disable");
    await waitFor(() => expect(savedEl("Square")?.vectorMask?.enabled).toBe(false));
    await userEvent.click(screen.getByRole("menuitem", { name: "Layer" }));
    await openMenu("Vector mask", "Enable");
    await waitFor(() => expect(savedEl("Square")?.vectorMask?.enabled).toBe(true));
    await userEvent.click(screen.getByRole("menuitem", { name: "Layer" }));
    await openMenu("Vector mask", "Rasterize (into the layer mask)");
    await waitFor(() => expect(savedEl("Square")?.vectorMask).toBeUndefined());
    expect(savedEl("Square")?.mask?.src).toMatch(/^data:image\/png;base64,/);
  });
});
