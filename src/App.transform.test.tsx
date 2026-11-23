import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { PX_PER_MM } from "./lib/units";
import type { AppState, LabelDesign, ShapeElement } from "./types";

/**
 * The Move tool's options (auto-select, transform controls), its right-click
 * layer picker, and Free Transform (Ctrl+T) in the running app.
 */

const saved = () => {
  const raw = localStorage.getItem(STORAGE_KEY);
  return raw ? (JSON.parse(raw) as AppState) : null;
};
const savedElement = (name: string) => saved()?.designs[0].elements.find((e) => e.name === name);

const box = (id: string, name: string, x: number, y: number, width: number, height: number): ShapeElement => ({
  id,
  type: "shape",
  name,
  x,
  y,
  width,
  height,
  rotation: 0,
  visible: true,
  fill: "#cccccc",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
});

/** A 100 × 50 mm label: a full-size backdrop with a badge on top. */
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
    elements: [box("back", "Back", 0, 0, 100, 50), box("badge", "Badge", 30, 10, 40, 10)],
  };
  const state: AppState = { version: 1, designs: [design], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
};

const mm = (v: number) => v * PX_PER_MM;
const hit = (name: string) => screen.getByRole("button", { name: `Select ${name}` });
const viewport = () => document.querySelector(".canvas-viewport") as HTMLElement;
/** A menu entry, plain or checkable. */
const item = (menu: HTMLElement, name: string | RegExp) =>
  within(menu).queryByRole("menuitem", { name }) ?? within(menu).getByRole("menuitemcheckbox", { name });

/** Zoom to 100% so 1 mm is exactly PX_PER_MM screen pixels. */
const start = async () => {
  seed();
  render(<App />);
  await userEvent.keyboard("{Control>}1{/Control}");
};

const drag = (target: Element, from: { x: number; y: number }, to: { x: number; y: number }, init: object = {}) => {
  fireEvent.pointerDown(target, { clientX: mm(from.x), clientY: mm(from.y), ...init });
  fireEvent.pointerMove(window, { clientX: mm(to.x), clientY: mm(to.y) });
  fireEvent.pointerUp(window);
};

describe("move tool: auto-select", () => {
  it("with auto-select off, keeps the selection and drags it from anywhere", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.click(screen.getByRole("switch", { name: "Auto-select" }));

    // A click on another layer, and on the backdrop, leaves the badge selected…
    await userEvent.click(hit("Back"));
    expect(hit("Badge")).toHaveAttribute("aria-pressed", "true");
    expect(hit("Back")).toHaveAttribute("aria-pressed", "false");

    // …and dragging from the backdrop moves the badge, not the backdrop.
    drag(hit("Back"), { x: 80, y: 40 }, { x: 90, y: 45 });
    await waitFor(() => expect(savedElement("Badge")).toMatchObject({ x: 40, y: 15 }));
    expect(savedElement("Back")).toMatchObject({ x: 0, y: 0 });
  });

  it("with auto-select off, Ctrl-click still picks a layer", async () => {
    await start();
    await userEvent.click(screen.getByRole("switch", { name: "Auto-select" }));
    drag(hit("Back"), { x: 80, y: 40 }, { x: 80, y: 40 }, { ctrlKey: true });
    expect(hit("Back")).toHaveAttribute("aria-pressed", "true");
  });

  it("with auto-select on, a click picks the layer under the pointer", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.click(hit("Back"));
    expect(hit("Back")).toHaveAttribute("aria-pressed", "true");
    expect(hit("Badge")).toHaveAttribute("aria-pressed", "false");
  });

  it("remembers the setting", async () => {
    await start();
    await userEvent.click(screen.getByRole("switch", { name: "Auto-select" }));
    expect(JSON.parse(localStorage.getItem("label-number-generator:workspace:v1") ?? "{}").moveTool.autoSelect).toBe(false);
  });
});

describe("move tool: right-click layer picker", () => {
  it("lists every layer under the pointer and selects the one picked", async () => {
    await start();
    await userEvent.click(screen.getByRole("switch", { name: "Auto-select" }));
    fireEvent.contextMenu(hit("Badge"), { clientX: mm(40), clientY: mm(15) });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByText("Select layer")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Badge" })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Back" }));
    expect(hit("Back")).toHaveAttribute("aria-pressed", "true");
    expect(hit("Badge")).toHaveAttribute("aria-pressed", "false");
  });

  it("lists only what is under the pointer", async () => {
    await start();
    fireEvent.contextMenu(viewport(), { clientX: mm(90), clientY: mm(45) });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Back" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitemcheckbox", { name: "Badge" })).toBeNull();
  });
});

describe("move tool: transform controls", () => {
  it("hides the outline and handles around the selection when switched off", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    expect(screen.getAllByRole("button", { name: /^Resize Badge/ })).toHaveLength(8);
    expect(document.querySelector("[data-selection-outline]")).not.toBeNull();

    await userEvent.click(screen.getByRole("switch", { name: "Show transform controls" }));
    expect(screen.queryAllByRole("button", { name: /^Resize Badge/ })).toHaveLength(0);
    expect(document.querySelector("[data-selection-outline]")).toBeNull();
    // The layer is still selected.
    expect(hit("Badge")).toHaveAttribute("aria-pressed", "true");
  });

  it("no longer tints the selected layer", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    expect(hit("Badge").style.background).toBe("transparent");
  });
});

describe("Free Transform", () => {
  it("shows its frame on Ctrl+T even with transform controls off", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.click(screen.getByRole("switch", { name: "Show transform controls" }));
    await userEvent.keyboard("{Control>}t{/Control}");
    const frame = screen.getByRole("group", { name: "Free transform" });
    expect(within(frame).getAllByRole("button", { name: /^Transform handle/ })).toHaveLength(8);
    expect(within(frame).getByRole("button", { name: "Rotate" })).toBeInTheDocument();
  });

  it("also starts from Ctrl+Alt+T, for browsers that keep Ctrl+T", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}{Alt>}t{/Alt}{/Control}");
    expect(screen.getByRole("group", { name: "Free transform" })).toBeInTheDocument();
  });

  it("previews a scale, applies it with Enter as one undo step", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}t{/Control}");
    drag(screen.getByRole("button", { name: "Transform handle (e)" }), { x: 0, y: 0 }, { x: 10, y: 0 });
    // Only previewed so far.
    expect(savedElement("Badge")?.width).toBe(40);

    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(savedElement("Badge")?.width).toBeCloseTo(50));
    expect(screen.queryByRole("group", { name: "Free transform" })).toBeNull();

    await userEvent.keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(savedElement("Badge")?.width).toBe(40));
  });

  it("throws the transform away with Esc", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}t{/Control}");
    drag(screen.getByRole("button", { name: "Transform handle (e)" }), { x: 0, y: 0 }, { x: 10, y: 0 });
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Free transform" })).toBeNull();
    expect(savedElement("Badge")?.width).toBe(40);
    // The layer stays selected; only the transform was cancelled.
    expect(hit("Badge")).toHaveAttribute("aria-pressed", "true");
  });

  it("rotates when dragged outside the frame", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}t{/Control}");
    // Centre (50, 15): from due east to due south is +90°.
    drag(viewport(), { x: 90, y: 15 }, { x: 50, y: 45 });
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(savedElement("Badge")?.rotation).toBeCloseTo(90));
  });

  it("offers skew, distort, perspective, warp, rotate and flip on right-click", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}t{/Control}");
    fireEvent.contextMenu(viewport(), { clientX: mm(50), clientY: mm(15) });
    const menu = await screen.findByRole("menu", { name: "Transform options" });
    for (const name of ["Skew", "Distort", "Perspective", "Warp", "Rotate 90° clockwise", "Flip horizontal", "Apply", "Cancel"]) {
      expect(item(menu, new RegExp(`^${name}`))).toBeInTheDocument();
    }
    await userEvent.click(item(menu, "Flip horizontal"));
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(savedElement("Badge")).toMatchObject({ flipX: true, x: 30, width: 40 }));
  });

  it("switches mode from the menu and skews from a side handle", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}t{/Control}");
    fireEvent.contextMenu(viewport(), { clientX: mm(50), clientY: mm(15) });
    await userEvent.click(item(await screen.findByRole("menu"), "Skew"));
    expect(screen.getByRole("group", { name: "Free transform" })).toHaveAttribute("data-transform-mode", "skew");
    drag(screen.getByRole("button", { name: "Transform handle (n)" }), { x: 0, y: 0 }, { x: 5, y: 0 });
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(savedElement("Badge")?.distort).toHaveLength(8));
    expect(savedElement("Badge")?.width).toBeCloseTo(40);
  });

  it("warps with a preset from the options bar", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}t{/Control}");
    await userEvent.click(screen.getByRole("button", { name: "Warp" }));
    expect(screen.getAllByRole("button", { name: /^Warp point/ })).toHaveLength(16);
    await userEvent.selectOptions(screen.getByLabelText("Warp"), "arch");
    await userEvent.click(screen.getByRole("button", { name: /Apply/ }));
    await waitFor(() => expect(savedElement("Badge")?.warp?.style).toBe("arch"));
  });

  it("sets an exact angle from the options bar", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}t{/Control}");
    fireEvent.change(screen.getByLabelText("Angle"), { target: { value: "30" } });
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(savedElement("Badge")?.rotation).toBeCloseTo(30));
  });

  it("applies Edit ▸ Transform ▸ Rotate 90° straight away", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Transform" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Rotate 90° clockwise" }));
    await waitFor(() => expect(savedElement("Badge")).toMatchObject({ rotation: 90, x: 30, width: 40 }));
    expect(screen.queryByRole("group", { name: "Free transform" })).toBeNull();
  });

  it("is applied when another layer is selected", async () => {
    await start();
    await userEvent.click(hit("Badge"));
    await userEvent.keyboard("{Control>}t{/Control}");
    drag(screen.getByRole("button", { name: "Transform handle (e)" }), { x: 0, y: 0 }, { x: 10, y: 0 });
    await userEvent.click(screen.getByRole("button", { name: /^Back/ }));
    await waitFor(() => expect(savedElement("Badge")?.width).toBeCloseTo(50));
    expect(screen.queryByRole("group", { name: "Free transform" })).toBeNull();
  });
});
