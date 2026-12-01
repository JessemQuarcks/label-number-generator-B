import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { VanishingPointSettings, VpBrushOp, VpChildPlane, VpFloatOp, VpRootPlane, VpStampOp } from "../types";
import { VanishingPoint } from "./VanishingPoint";
import { defaultVanishingPoint } from "../lib/filters/vanishingPoint";
import { buildScene } from "../lib/filters/vpGeometry";

const W = 200;
const H = 150;
/** The picture is shown at this many screen pixels to one of its own (it is fitted into the 900 × 600 stage). */
const K = (600 - 64) / H;

const sample = () => {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < data.length; i += 4) data.set([(i / 4) % 200, 90, 30, 255], i);
  return { width: W, height: H, data };
};

/** A plane facing the camera, from (20, 15) to (180, 135): its surface is 160 × 120. */
const plane: VpRootPlane = { id: "p", quad: [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.1, y: 0.9 }] };
const withPlane = (): VanishingPointSettings => ({ ...defaultVanishingPoint(), refWidth: W, refHeight: H, planes: [plane] });

const setup = async (settings: VanishingPointSettings = defaultVanishingPoint(), extra: Partial<Parameters<typeof VanishingPoint>[0]> = {}) => {
  const onChange = vi.fn();
  const onOk = vi.fn();
  const onCancel = vi.fn();
  render(<VanishingPoint settings={settings} target="A smart filter on “Room”" sample={sample()} sampleScale={1} color="#3366cc" onChange={onChange} onOk={onOk} onCancel={onCancel} {...extra} />);
  const dialog = screen.getByRole("dialog", { name: "Vanishing Point" });
  await waitFor(() => expect(within(dialog).queryByText("Preparing the layer…")).toBeNull());
  const last = (): VanishingPointSettings => onChange.mock.calls.at(-1)?.[0] ?? settings;
  const picture = within(dialog).getByRole("img", { name: "Vanishing Point preview" });
  const tools = within(dialog).getByRole("toolbar", { name: "Vanishing Point tools" });
  const tool = (name: string) => within(tools).getByRole("button", { name });
  const options = () => within(dialog).getByRole("toolbar", { name: /options$/ });
  /** Pointer events at a position on the picture, in its own pixels. */
  const at = (x: number, y: number, init: Partial<PointerEventInit> = {}) => ({ clientX: x * K, clientY: y * K, pointerId: 1, ...init });
  const click = (x: number, y: number, init: Partial<PointerEventInit> = {}) => {
    fireEvent.pointerDown(picture, at(x, y, { button: 0, ...init }));
    fireEvent.pointerUp(picture, at(x, y, init));
  };
  const drag = (from: [number, number], to: [number, number], init: Partial<PointerEventInit> = {}) => {
    fireEvent.pointerDown(picture, at(from[0], from[1], { button: 0, ...init }));
    fireEvent.pointerMove(picture, at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { buttons: 1, ...init }));
    fireEvent.pointerMove(picture, at(to[0], to[1], { buttons: 1, ...init }));
    fireEvent.pointerUp(picture, at(to[0], to[1], init));
  };
  return { onChange, onOk, onCancel, last, dialog, picture, tool, options, click, drag };
};

describe("Vanishing Point workspace", () => {
  it("lays out Photoshop's ten tools, and starts on Create Plane when there are no planes", async () => {
    const { dialog, tool, last } = await setup();
    expect(within(within(dialog).getByRole("toolbar", { name: "Vanishing Point tools" })).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Edit Plane Tool",
      "Create Plane Tool",
      "Marquee Tool",
      "Stamp Tool",
      "Brush Tool",
      "Transform Tool",
      "Eyedropper Tool",
      "Measure Tool",
      "Hand Tool",
      "Zoom Tool",
    ]);
    expect(tool("Create Plane Tool")).toHaveAttribute("aria-pressed", "true");
    // The geometry is tied to the layer's size from the start.
    expect(last()).toMatchObject({ refWidth: W, refHeight: H });
    for (const [key, name] of [["m", "Marquee Tool"], ["s", "Stamp Tool"], ["b", "Brush Tool"], ["t", "Transform Tool"], ["i", "Eyedropper Tool"], ["r", "Measure Tool"], ["h", "Hand Tool"], ["z", "Zoom Tool"], ["v", "Edit Plane Tool"], ["c", "Create Plane Tool"]]) {
      fireEvent.keyDown(window, { key });
      expect(tool(name)).toHaveAttribute("aria-pressed", "true");
    }
  });

  it("creates a plane from four clicked corners; Backspace takes a corner back", async () => {
    const { click, last, tool, dialog } = await setup();
    click(40, 30);
    click(160, 30);
    click(100, 100);
    expect(within(dialog).getByText(/Corner 4 of 4/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(within(dialog).getByText(/Corner 3 of 4/)).toBeInTheDocument();
    click(160, 120);
    expect(last().planes).toHaveLength(0);
    click(40, 120);
    expect(last().planes).toHaveLength(1);
    const p = last().planes[0] as VpRootPlane;
    expect(p.quad.map((q) => [Math.round(q.x * W), Math.round(q.y * H)])).toEqual([[40, 30], [160, 30], [160, 120], [40, 120]]);
    expect(tool("Edit Plane Tool")).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByText(/Plane created/)).toBeInTheDocument();
  });

  it("orders the corners clockwise whichever way they were clicked, and flags a plane that can't be", async () => {
    const { click, last, dialog } = await setup();
    for (const [x, y] of [[40, 30], [40, 120], [160, 120], [160, 30]]) click(x, y);
    expect((last().planes[0] as VpRootPlane).quad.map((q) => [Math.round(q.x * W), Math.round(q.y * H)])).toEqual([[40, 30], [160, 30], [160, 120], [40, 120]]);
    // A second one whose corners cross over.
    fireEvent.keyDown(window, { key: "c" });
    for (const [x, y] of [[50, 40], [150, 110], [150, 40], [50, 110]]) click(x, y);
    expect(last().planes).toHaveLength(2);
    expect(within(dialog).getByText(/Red: the corners cross over/)).toBeInTheDocument();
    expect(buildScene(last().planes, W, H).planes[1].status).toBe("invalid");
  });

  it("Edit Plane: drags a corner, stretches an edge, tears a plane off and swings it", async () => {
    const { drag, last, options, dialog } = await setup(withPlane());
    drag([180, 135], [170, 140]);
    const q = (last().planes[0] as VpRootPlane).quad;
    expect([Math.round(q[2].x * W), Math.round(q[2].y * H)]).toEqual([170, 140]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    expect((last().planes[0] as VpRootPlane).quad).toEqual(plane.quad);

    // The bottom edge's handle, dragged down: the plane grows, its corners stay a rectangle's.
    drag([100, 135], [100, 145]);
    expect((last().planes[0] as VpRootPlane).extent![3]).toBeCloseTo(130, 0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Undo" }));

    // Ctrl-drag the right edge: a new plane, at right angles, hinged there.
    drag([180, 75], [195, 75], { ctrlKey: true });
    expect(last().planes).toHaveLength(2);
    const child = last().planes[1] as VpChildPlane;
    expect(child).toMatchObject({ parent: "p", edge: 1, angle: 90 });
    expect(child.length).toBeGreaterThan(10);
    // It is selected: Angle swings it.
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "Angle" }), { target: { value: "120" } });
    expect((last().planes[1] as VpChildPlane).angle).toBe(120);
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "Grid Size" }), { target: { value: "20" } });
    expect(last().gridSize).toBe(20);
    // One plane to an edge.
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(last().planes).toHaveLength(1);
  });

  it("Brush: paints a stroke on the plane, in the colour and size picked", async () => {
    const { drag, last, tool, options, dialog } = await setup(withPlane());
    await userEvent.click(tool("Brush Tool"));
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "Diameter" }), { target: { value: "24" } });
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "Hardness" }), { target: { value: "80" } });
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "Opacity" }), { target: { value: "70" } });
    await userEvent.selectOptions(within(options()).getByRole("combobox", { name: "Heal" }), "luminance");
    drag([60, 60], [120, 60]);
    expect(last().ops).toHaveLength(1);
    const op = last().ops[0] as VpBrushOp;
    expect(op).toMatchObject({ type: "brush", group: "p", color: "#3366cc", diameter: 24, hardness: 80, opacity: 70, heal: "luminance" });
    // On the plane's surface: (60, 60) on the picture is (40, 45) there.
    expect(op.points.slice(0, 2).map(Math.round)).toEqual([40, 45]);
    expect(op.points.slice(-2).map(Math.round)).toEqual([100, 45]);
    // Off the planes there is nothing to paint on.
    drag([5, 5], [8, 8]);
    expect(last().ops).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    expect(last().ops).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Redo" }));
    expect(last().ops).toHaveLength(1);
  });

  it("Stamp: Alt-click sets the source, strokes clone from it — aligned, they keep their offset", async () => {
    const { drag, click, last, tool, dialog, options } = await setup(withPlane());
    await userEvent.click(tool("Stamp Tool"));
    drag([60, 60], [80, 60]);
    expect(last().ops).toHaveLength(0);
    expect(within(dialog).getByText(/Alt-click on a plane first/)).toBeInTheDocument();
    click(140, 100, { altKey: true });
    drag([60, 60], [80, 60]);
    const first = last().ops[0] as VpStampOp;
    expect(first).toMatchObject({ type: "stamp", group: "p", srcGroup: "p" });
    expect(first.offset.map(Math.round)).toEqual([80, 40]);
    drag([70, 90], [90, 90]);
    expect((last().ops[1] as VpStampOp).offset.map(Math.round)).toEqual([80, 40]);
    // Not aligned: every stroke starts again from the source point.
    await userEvent.click(within(options()).getByRole("checkbox", { name: "Aligned" }));
    drag([70, 90], [90, 90]);
    expect((last().ops[2] as VpStampOp).offset.map(Math.round)).toEqual([70, 10]);
  });

  it("Marquee: selects on the plane, Alt-drag copies, and the copy can be transformed and deleted", async () => {
    const { drag, last, tool, options, dialog } = await setup(withPlane());
    await userEvent.click(tool("Marquee Tool"));
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "Feather" }), { target: { value: "4" } });
    drag([40, 30], [80, 60]);
    expect(within(dialog).getByLabelText("Selection")).toBeInTheDocument();
    expect(last().ops).toHaveLength(0);
    drag([60, 45], [120, 95], { altKey: true });
    const op = last().ops[0] as VpFloatOp;
    expect(op).toMatchObject({ type: "float", group: "p", srcGroup: "p", feather: 4, opacity: 100, heal: "off" });
    expect(op.srcRect.map(Math.round)).toEqual([20, 15, 60, 45]);
    expect(op.center.map(Math.round)).toEqual([100, 80]);
    expect(within(dialog).getByLabelText("Floating selection")).toBeInTheDocument();
    // Its options follow it.
    await userEvent.selectOptions(within(options()).getByRole("combobox", { name: "Heal" }), "on");
    expect((last().ops[0] as VpFloatOp).heal).toBe("on");

    await userEvent.click(tool("Transform Tool"));
    await userEvent.click(within(options()).getByRole("checkbox", { name: "Flip" }));
    await userEvent.click(within(options()).getByRole("checkbox", { name: "Flop" }));
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "Rotate" }), { target: { value: "30" } });
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "W" }), { target: { value: "150" } });
    expect(last().ops[0]).toMatchObject({ flip: true, flop: true, rotation: 30, scaleX: 1.5, scaleY: 1 });
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(last().ops).toHaveLength(0);
  });

  it("Transform: the handles scale from the opposite side and turn the selection", async () => {
    const float: VpFloatOp = { id: "f", type: "float", group: "p", srcGroup: "p", srcRect: [20, 15, 60, 45], center: [100, 80], scaleX: 1, scaleY: 1, rotation: 0, flip: false, flop: false, feather: 0, opacity: 100, heal: "off" };
    const { drag, click, last, tool } = await setup(withPlane());
    await userEvent.click(tool("Marquee Tool"));
    drag([40, 30], [80, 60]);
    drag([60, 45], [120, 95], { altKey: true });
    expect((last().ops[0] as VpFloatOp).center.map(Math.round)).toEqual(float.center);
    await userEvent.click(tool("Transform Tool"));
    // The copy sits at 80…120 × 65…95 on the surface: its right edge's handle is at the picture's (140, 95).
    drag([140, 95], [160, 95]);
    const wide = last().ops[0] as VpFloatOp;
    expect(wide.scaleX).toBeCloseTo(1.5, 1);
    expect(wide.scaleY).toBe(1);
    // The left side stayed where it was.
    expect(wide.center[0] - (40 * wide.scaleX) / 2).toBeCloseTo(80, 0);
    // Inside: move. Shift keeps it to one direction.
    drag([120, 95], [120, 105]);
    expect((last().ops[0] as VpFloatOp).center[1]).toBeCloseTo(90, 0);
    // Clicking away with the Marquee sets it down; it stays in the result.
    await userEvent.click(tool("Marquee Tool"));
    click(30, 125);
    expect(last().ops).toHaveLength(1);
  });

  it("Marquee: Ctrl-drag (or Move Mode: Source) fills the selection from somewhere else", async () => {
    const { drag, last, tool, options } = await setup(withPlane());
    await userEvent.click(tool("Marquee Tool"));
    drag([40, 30], [80, 60]);
    drag([60, 45], [110, 85], { ctrlKey: true });
    const op = last().ops[0] as VpFloatOp;
    // It stays where the selection is, and shows what lies 50 across and 40 down.
    expect(op.center.map(Math.round)).toEqual([40, 30]);
    expect(op.srcRect.map(Math.round)).toEqual([70, 55, 110, 85]);
    await userEvent.selectOptions(within(options()).getByRole("combobox", { name: "Move Mode" }), "source");
    drag([60, 45], [70, 45]);
    expect(last().ops).toHaveLength(2);
    expect((last().ops[1] as VpFloatOp).srcRect.map(Math.round)).toEqual([30, 15, 70, 45]);
    await userEvent.selectOptions(within(options()).getByRole("combobox", { name: "Move Mode" }), "destination");
  });

  it("copies a marquee and pastes it as a floating selection; Ctrl+D deselects", async () => {
    const { drag, last, tool, dialog } = await setup(withPlane());
    await userEvent.click(tool("Marquee Tool"));
    drag([40, 30], [80, 60]);
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    fireEvent.paste(window, { clipboardData: { files: [] } });
    expect(last().ops).toHaveLength(1);
    expect(last().ops[0]).toMatchObject({ type: "float", group: "p" });
    expect((last().ops[0] as VpFloatOp).srcRect.map(Math.round)).toEqual([20, 15, 60, 45]);
    expect(within(dialog).getByLabelText("Floating selection")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "d", ctrlKey: true });
    expect(within(dialog).queryByLabelText("Floating selection")).toBeNull();
    expect(last().ops).toHaveLength(1);
  });

  it("confines a stroke to the marquee it is painted in", async () => {
    const { drag, last, tool } = await setup(withPlane());
    await userEvent.click(tool("Marquee Tool"));
    drag([40, 30], [80, 60]);
    await userEvent.click(tool("Brush Tool"));
    drag([50, 40], [150, 40]);
    expect((last().ops[0] as VpBrushOp).clip!.map(Math.round)).toEqual([20, 15, 60, 45]);
  });

  it("Measure: drags a measurement on the plane, and a typed length scales them all", async () => {
    const { drag, last, tool, options, dialog } = await setup(withPlane());
    await userEvent.click(tool("Measure Tool"));
    drag([40, 60], [120, 60]);
    expect(last().measures).toHaveLength(1);
    expect(last().measures[0]).toMatchObject({ group: "p" });
    expect(within(options()).getByRole("spinbutton", { name: "Length" })).toHaveValue(80);
    expect(within(options()).getByText("Angle 0.0°")).toBeInTheDocument();
    fireEvent.change(within(options()).getByRole("spinbutton", { name: "Length" }), { target: { value: "2" } });
    expect(last().measureScale).toBeCloseTo(0.025, 6);
    expect(within(dialog).getByText("2.0 · 0.0°")).toBeInTheDocument();
    // Drag one end: the measurement follows.
    drag([120, 60], [120, 120]);
    expect(last().measures[0].b.map(Math.round)).toEqual([100, 105]);
    await userEvent.click(within(options()).getByRole("button", { name: "Delete measurement" }));
    expect(last().measures).toHaveLength(0);
  });

  it("the menu shows and renders grids and measurements, exports the planes and clears the edits", async () => {
    const brush: VpBrushOp = { id: "b", type: "brush", group: "p", points: [10, 10, 30, 10], diameter: 10, hardness: 100, opacity: 100, heal: "off", color: "#ff0000" };
    const { last, dialog } = await setup({ ...withPlane(), ops: [brush] });
    await userEvent.click(within(dialog).getByRole("button", { name: "☰ Menu" }));
    const menu = within(dialog).getByRole("menu", { name: "Vanishing Point menu" });
    expect(within(menu).getByRole("checkbox", { name: "Show Edges" })).toBeChecked();
    expect(within(menu).getByRole("checkbox", { name: "Show Measurements" })).toBeChecked();
    await userEvent.click(within(menu).getByRole("checkbox", { name: "Render Grids" }));
    await userEvent.click(within(menu).getByRole("checkbox", { name: "Render Measurements" }));
    expect(last()).toMatchObject({ renderGrids: true, renderMeasurements: true });
    for (const name of ["Paste picture…", "Export DXF…", "Export 3DS…"]) expect(within(menu).getByRole("button", { name })).toBeEnabled();
    await userEvent.click(within(menu).getByRole("button", { name: "Clear all edits (1)" }));
    expect(last().ops).toHaveLength(0);
    expect(last().planes).toHaveLength(1);
  });

  it("deleting a plane with edits on it asks first", async () => {
    const brush: VpBrushOp = { id: "b", type: "brush", group: "p", points: [10, 10, 30, 10], diameter: 10, hardness: 100, opacity: 100, heal: "off", color: "#ff0000" };
    const { last, options } = await setup({ ...withPlane(), ops: [brush] });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await userEvent.click(within(options()).getByRole("button", { name: "Delete plane" }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("1 edit"));
    expect(last().planes).toHaveLength(1);
    confirm.mockReturnValue(true);
    await userEvent.click(within(options()).getByRole("button", { name: "Delete plane" }));
    expect(last().planes).toHaveLength(0);
    expect(last().ops).toHaveLength(0);
    confirm.mockRestore();
  });

  it("OK hands back the planes and edits; Enter is OK and Escape cancels", async () => {
    const { drag, tool, onOk, onCancel, dialog } = await setup(withPlane());
    await userEvent.click(tool("Brush Tool"));
    drag([60, 60], [120, 60]);
    await userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
    expect(onOk).toHaveBeenCalledTimes(1);
    expect(onOk.mock.calls[0][0]).toMatchObject({ kind: "vanishingPoint", refWidth: W, refHeight: H });
    expect(onOk.mock.calls[0][0].ops).toHaveLength(1);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onOk).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
