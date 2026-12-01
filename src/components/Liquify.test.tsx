import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { LiquifySettings } from "../types";
import { Liquify } from "./Liquify";
import { defaultLiquify, emptyField, faceFromBox, packMesh, unpackFreeze, unpackMesh } from "../lib/filters/liquify";

const sample = () => {
  const data = new Uint8ClampedArray(120 * 80 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([(i / 4) % 255, 80, 160, i / 4 < 120 * 40 ? 255 : 0], i);
  return { width: 120, height: 80, data };
};

/** The picture is shown 480 × 320 (4 screen pixels to one of the sample's). */
const setup = async (settings: LiquifySettings = defaultLiquify(), extra: Partial<Parameters<typeof Liquify>[0]> = {}) => {
  const onChange = vi.fn();
  const onOk = vi.fn();
  const onCancel = vi.fn();
  render(<Liquify settings={settings} target="A smart filter on “Portrait”" sample={sample()} sampleScale={1} onChange={onChange} onOk={onOk} onCancel={onCancel} {...extra} />);
  const dialog = screen.getByRole("dialog", { name: "Liquify" });
  await waitFor(() => expect(within(dialog).queryByText("Preparing the layer…")).toBeNull());
  const last = (): LiquifySettings => onChange.mock.calls.at(-1)?.[0] ?? settings;
  const picture = within(dialog).getByRole("img", { name: "Liquify preview" });
  const tools = within(dialog).getByRole("toolbar", { name: "Liquify tools" });
  const panel = within(dialog).getByRole("complementary", { name: "Liquify properties" });
  const tool = (name: string) => within(tools).getByRole("button", { name });
  const drag = (from: [number, number], to: [number, number], init: Partial<PointerEventInit> = {}) => {
    fireEvent.pointerDown(picture, { clientX: from[0], clientY: from[1], button: 0, pointerId: 1, ...init });
    fireEvent.pointerMove(picture, { clientX: (from[0] + to[0]) / 2, clientY: (from[1] + to[1]) / 2, buttons: 1, pointerId: 1, ...init });
    fireEvent.pointerMove(picture, { clientX: to[0], clientY: to[1], buttons: 1, pointerId: 1, ...init });
    fireEvent.pointerUp(picture, { clientX: to[0], clientY: to[1], pointerId: 1, ...init });
  };
  const open = async (name: string) => {
    const head = within(panel).getByRole("button", { name });
    if (head.getAttribute("aria-expanded") !== "true") await userEvent.click(head);
    return within(panel).getByRole("region", { name });
  };
  return { onChange, onOk, onCancel, last, dialog, picture, tools, panel, tool, drag, open };
};

/** The mesh's offset at the middle of the layer. */
const centre = (s: LiquifySettings) => {
  const f = unpackMesh(s.mesh);
  if (!f) return null;
  const i = Math.floor(f.rows / 2) * f.cols + Math.floor(f.cols / 2);
  return { x: f.dx[i], y: f.dy[i] };
};

describe("Liquify workspace", () => {
  it("lays out Photoshop's twelve tools and six groups of options", async () => {
    const { tools, panel, tool } = await setup();
    expect(within(tools).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Forward Warp Tool",
      "Reconstruct Tool",
      "Smooth Tool",
      "Twirl Clockwise Tool",
      "Pucker Tool",
      "Bloat Tool",
      "Push Left Tool",
      "Freeze Mask Tool",
      "Thaw Mask Tool",
      "Face Tool",
      "Hand Tool",
      "Zoom Tool",
    ]);
    expect(tool("Forward Warp Tool")).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Brush Tool Options", "Face-Aware Liquify", "Load Mesh Options", "Mask Options", "View Options", "Brush Reconstruct Options"]) {
      expect(within(panel).getByRole("region", { name })).toBeInTheDocument();
    }
    for (const name of ["Size", "Density", "Pressure", "Rate"]) expect(within(panel).getByRole("slider", { name })).toBeInTheDocument();
    expect(within(panel).getByRole("checkbox", { name: "Stylus Pressure" })).not.toBeChecked();
    expect(within(panel).getByRole("checkbox", { name: "Pin Edges" })).toBeChecked();
  });

  it("picks tools with Photoshop's keys, and sizes the brush with [ and ]", async () => {
    const { tool, last } = await setup();
    for (const [key, name] of [["r", "Reconstruct Tool"], ["e", "Smooth Tool"], ["c", "Twirl Clockwise Tool"], ["s", "Pucker Tool"], ["b", "Bloat Tool"], ["o", "Push Left Tool"], ["f", "Freeze Mask Tool"], ["d", "Thaw Mask Tool"], ["a", "Face Tool"], ["h", "Hand Tool"], ["z", "Zoom Tool"], ["w", "Forward Warp Tool"]]) {
      fireEvent.keyDown(window, { key });
      expect(tool(name)).toHaveAttribute("aria-pressed", "true");
    }
    fireEvent.keyDown(window, { key: "]" });
    expect(last().brush.size).toBe(125);
    fireEvent.keyDown(window, { key: "[" });
    expect(last().brush.size).toBe(100);
    // Shift takes bigger steps.
    fireEvent.keyDown(window, { key: "{", shiftKey: true });
    expect(last().brush.size).toBe(80);
  });

  it("Forward Warp: a drag pushes the picture, and it can be undone and redone", async () => {
    const { drag, last, dialog } = await setup({ ...defaultLiquify(), brush: { ...defaultLiquify().brush, size: 40 } });
    expect(last().mesh).toBeNull();
    drag([240, 160], [300, 160]);
    // Pushed right: the middle now shows what was to its left.
    expect(centre(last())!.x).toBeLessThan(-0.02);
    expect(Math.abs(centre(last())!.y)).toBeLessThan(0.005);
    await userEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    expect(last().mesh).toBeNull();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(centre(last())!.x).toBeLessThan(-0.02);
  });

  it("Push Left pushes across the drag; Alt pushes the other way", async () => {
    const { drag, last, tool, dialog } = await setup({ ...defaultLiquify(), brush: { ...defaultLiquify().brush, size: 40 } });
    await userEvent.click(tool("Push Left Tool"));
    drag([240, 200], [240, 120]);
    // Dragged up: pixels go left, so the middle shows what was to its right.
    expect(centre(last())!.x).toBeGreaterThan(0.02);
    await userEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    drag([240, 200], [240, 120], { altKey: true });
    expect(centre(last())!.x).toBeLessThan(-0.02);
  });

  it("Twirl, Pucker and Bloat work while the pointer is held still", async () => {
    const { picture, last, tool } = await setup({ ...defaultLiquify(), brush: { ...defaultLiquify().brush, size: 60 } });
    for (const name of ["Twirl Clockwise Tool", "Pucker Tool", "Bloat Tool"]) {
      await userEvent.click(tool(name));
      const before = last().mesh?.data;
      fireEvent.pointerDown(picture, { clientX: 240, clientY: 160, button: 0, pointerId: 1 });
      await act(() => new Promise((r) => setTimeout(r, 160)));
      fireEvent.pointerUp(picture, { clientX: 240, clientY: 160, pointerId: 1 });
      expect(last().mesh).not.toBeNull();
      expect(last().mesh?.data).not.toBe(before);
    }
  });

  it("Freeze paints a mask the other tools leave alone; Thaw and Mask Options change it", async () => {
    const { drag, last, tool, open } = await setup({ ...defaultLiquify(), brush: { ...defaultLiquify().brush, size: 60, density: 100 } });
    await userEvent.click(tool("Freeze Mask Tool"));
    drag([230, 160], [250, 160]);
    const grid = last().freeze!;
    const frozen = unpackFreeze(grid)!;
    expect(frozen[Math.floor(grid.rows / 2) * grid.cols + Math.floor(grid.cols / 2)]).toBe(1);
    expect(frozen[0]).toBe(0);
    expect(last().mesh).toBeNull();
    await userEvent.click(tool("Forward Warp Tool"));
    drag([240, 160], [300, 160]);
    expect(centre(last()) ?? { x: 0 }).toMatchObject({ x: 0 });

    const mask = await open("Mask Options");
    await userEvent.click(within(mask).getByRole("button", { name: "None" }));
    expect(last().freeze).toBeNull();
    await userEvent.click(within(mask).getByRole("button", { name: "Mask All" }));
    expect(unpackFreeze(last().freeze)!.every((v) => v === 1)).toBe(true);
    await userEvent.click(within(mask).getByRole("button", { name: "Invert All" }));
    expect(last().freeze).toBeNull();
    // From the layer's transparency: the sample's top half is opaque.
    await userEvent.click(within(mask).getByRole("button", { name: "Replace" }));
    const t = unpackFreeze(last().freeze)!;
    expect(t[5]).toBe(1);
    expect(t[t.length - 5]).toBe(0);
  });

  it("freezes from the selection and the layer mask when there is one", async () => {
    const selection = new Uint8ClampedArray(120 * 80);
    selection.fill(255, 0, 120 * 10);
    const { last, open } = await setup(defaultLiquify(), { maskSources: { selection } });
    const mask = await open("Mask Options");
    expect(within(mask).getByRole("option", { name: "Layer Mask (none)" })).toBeInTheDocument();
    await userEvent.selectOptions(within(mask).getByRole("combobox", { name: "From" }), "selection");
    await userEvent.click(within(mask).getByRole("button", { name: "Add" }));
    const f = unpackFreeze(last().freeze)!;
    expect(f[3]).toBe(1);
    expect(f[f.length - 3]).toBe(0);
    await userEvent.selectOptions(within(mask).getByRole("combobox", { name: "From" }), "layerMask");
    expect(within(mask).getByRole("button", { name: "Add" })).toBeDisabled();
  });

  it("Face-Aware Liquify: add a face, then every slider of Eyes, Nose, Mouth and Face Shape", async () => {
    const { last, panel, tool } = await setup();
    const face = within(panel).getByRole("region", { name: "Face-Aware Liquify" });
    await userEvent.click(within(face).getByRole("button", { name: "Add face" }));
    expect(last().faces).toHaveLength(1);
    expect(tool("Face Tool")).toHaveAttribute("aria-pressed", "true");
    for (const group of ["Eyes", "Nose", "Mouth", "Face Shape"]) expect(within(face).getByRole("group", { name: group })).toBeInTheDocument();
    for (const name of ["Eye Size", "Eye Height", "Eye Width", "Eye Tilt", "Eye Distance", "Nose Height", "Nose Width", "Smile", "Upper Lip", "Lower Lip", "Mouth Width", "Mouth Height", "Forehead", "Chin Height", "Jawline", "Face Width"]) {
      expect(within(face).getByRole("slider", { name })).toBeInTheDocument();
    }
    fireEvent.change(within(face).getByRole("slider", { name: "Smile" }), { target: { value: "60" } });
    fireEvent.change(within(face).getByRole("slider", { name: "Eye Size" }), { target: { value: "-30" } });
    expect(last().faces[0].adjust).toMatchObject({ smile: 60, eyeSizeL: -30, eyeSizeR: -30 });
    // Unlinked, each eye has its own slider.
    await userEvent.click(within(face).getByRole("checkbox", { name: "Link the two eyes" }));
    fireEvent.change(within(face).getByRole("slider", { name: "Eye Size (right)" }), { target: { value: "45" } });
    expect(last().faces[0].adjust).toMatchObject({ eyeSizeL: -30, eyeSizeR: 45 });
    await userEvent.click(within(face).getByRole("button", { name: "Reset" }));
    expect(last().faces[0].adjust).toMatchObject({ smile: 0, eyeSizeL: 0, eyeSizeR: 0 });
    await userEvent.click(within(face).getByRole("button", { name: "Remove face" }));
    expect(last().faces).toHaveLength(0);
  });

  it("the Face tool's handles drag a feature, and Place features puts the dots on the face", async () => {
    const start = { ...defaultLiquify(), faces: [faceFromBox({ x: 0.25, y: 0.2, width: 0.5, height: 0.6 })] };
    const { last, dialog, panel, tool } = await setup(start);
    await userEvent.click(tool("Face Tool"));
    const jaw = within(dialog).getAllByRole("button", { name: "Jawline" })[1];
    fireEvent.pointerDown(jaw, { clientX: 300, clientY: 200, button: 0, pointerId: 1 });
    fireEvent.pointerMove(jaw, { clientX: 320, clientY: 200, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(jaw, { clientX: 320, clientY: 200, pointerId: 1 });
    expect(last().faces[0].adjust.jawline).toBeGreaterThan(20);

    await userEvent.click(within(panel).getByRole("checkbox", { name: /Place features/ }));
    const nose = within(dialog).getByRole("button", { name: "Nose position" });
    fireEvent.pointerDown(nose, { clientX: 240, clientY: 180, button: 0, pointerId: 1 });
    fireEvent.pointerMove(nose, { clientX: 264, clientY: 196, buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(nose, { clientX: 264, clientY: 196, pointerId: 1 });
    expect(last().faces[0].nose.x).toBeCloseTo(start.faces[0].nose.x + 24 / 480, 5);
    expect(last().faces[0].nose.y).toBeCloseTo(start.faces[0].nose.y + 16 / 320, 5);
  });

  it("finds faces with the detector it is given", async () => {
    const detectFaces = vi.fn().mockResolvedValue([{ x: 0.1, y: 0.1, width: 0.3, height: 0.5 }]);
    const { last, panel } = await setup(defaultLiquify(), { detectFaces });
    await userEvent.click(within(panel).getByRole("button", { name: "Detect faces" }));
    await waitFor(() => expect(last().faces).toHaveLength(1));
    expect(last().faces[0].center).toEqual({ x: 0.25, y: 0.35 });
    expect(detectFaces).toHaveBeenCalledTimes(1);
  });

  it("Reconstruct… takes the distortion back by an amount; Restore All takes it all", async () => {
    const { drag, last, panel } = await setup({ ...defaultLiquify(), brush: { ...defaultLiquify().brush, size: 40 } });
    drag([240, 160], [300, 160]);
    const full = centre(last())!.x;
    const group = within(panel).getByRole("region", { name: "Brush Reconstruct Options" });
    await userEvent.click(within(group).getByRole("button", { name: "Reconstruct…" }));
    fireEvent.change(within(group).getByRole("slider", { name: "Amount" }), { target: { value: "50" } });
    await userEvent.click(within(group).getByRole("button", { name: "Apply" }));
    expect(centre(last())!.x).toBeCloseTo(full / 2, 3);
    await userEvent.click(within(group).getByRole("button", { name: "Restore All" }));
    expect(last().mesh).toBeNull();
    expect(within(group).getByRole("button", { name: "Reconstruct…" })).toBeDisabled();
  });

  it("changes the brush options, and keeps them with the filter", async () => {
    const { last, panel } = await setup();
    const group = within(panel).getByRole("region", { name: "Brush Tool Options" });
    fireEvent.change(within(group).getByRole("slider", { name: "Density" }), { target: { value: "80" } });
    fireEvent.change(within(group).getByRole("slider", { name: "Pressure" }), { target: { value: "35" } });
    fireEvent.change(within(group).getByRole("slider", { name: "Rate" }), { target: { value: "10" } });
    fireEvent.change(within(group).getByRole("spinbutton", { name: "Brush size in pixels" }), { target: { value: "9000" } });
    await userEvent.click(within(group).getByRole("checkbox", { name: "Stylus Pressure" }));
    await userEvent.click(within(group).getByRole("checkbox", { name: "Pin Edges" }));
    expect(last().brush).toEqual({ size: 9000, density: 80, pressure: 35, rate: 10, stylusPressure: true, pinEdges: false });
  });

  it("loads the last mesh, and shows the mesh, mask and backdrop options", async () => {
    const f = emptyField(33, 23);
    f.dx[300] = 0.1;
    const lastMesh = { mesh: packMesh(f), freeze: null, faces: [] };
    const { last, open } = await setup(defaultLiquify(), { lastMesh });
    const load = await open("Load Mesh Options");
    await userEvent.click(within(load).getByRole("button", { name: "Load Last Mesh" }));
    expect(last().mesh).toEqual(lastMesh.mesh);
    expect(within(load).getByRole("button", { name: "Save Mesh…" })).toBeEnabled();

    const view = await open("View Options");
    for (const name of ["Show Image", "Show Face Overlay", "Show Mesh", "Show Mask", "Show Backdrop"]) expect(within(view).getByRole("checkbox", { name })).toBeInTheDocument();
    await userEvent.click(within(view).getByRole("checkbox", { name: "Show Mesh" }));
    expect(within(view).getByRole("combobox", { name: "Mesh Size" })).toHaveValue("medium");
    expect(within(view).getByRole("textbox", { name: "Mesh Color" })).toBeInTheDocument();
    // No other layers were offered here.
    expect(within(view).getByRole("checkbox", { name: "Show Backdrop" })).toBeDisabled();
    await userEvent.click(within(view).getByRole("checkbox", { name: "Show Mesh" }));
  });

  it("offers the other layers as a backdrop when there are some", async () => {
    const renderBackdrop = vi.fn().mockResolvedValue(sample());
    const { open } = await setup(defaultLiquify(), { backdrop: { layers: [{ id: "bg", name: "Background" }], render: renderBackdrop } });
    const view = await open("View Options");
    await userEvent.click(within(view).getByRole("checkbox", { name: "Show Backdrop" }));
    expect(within(view).getByRole("combobox", { name: "Use" })).toHaveValue("all");
    await waitFor(() => expect(renderBackdrop).toHaveBeenCalledWith("all"));
    await userEvent.selectOptions(within(view).getByRole("combobox", { name: "Use" }), "bg");
    await waitFor(() => expect(renderBackdrop).toHaveBeenCalledWith("bg"));
    expect(within(view).getByRole("combobox", { name: "Mode" })).toHaveValue("behind");
    expect(within(view).getByRole("slider", { name: "Opacity" })).toBeInTheDocument();
    await userEvent.click(within(view).getByRole("checkbox", { name: "Show Backdrop" }));
  });

  it("OK hands back the warp; Enter is OK and Escape cancels", async () => {
    const { drag, onOk, onCancel, dialog } = await setup({ ...defaultLiquify(), brush: { ...defaultLiquify().brush, size: 40 } });
    drag([240, 160], [300, 160]);
    await userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
    expect(onOk).toHaveBeenCalledTimes(1);
    expect(onOk.mock.calls[0][0].mesh).not.toBeNull();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onOk).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("re-opens a saved warp to carry on with it", async () => {
    const f = emptyField(33, 23);
    f.dx[300] = 0.1;
    const saved = { ...defaultLiquify(), mesh: packMesh(f) };
    const { onOk, dialog, panel } = await setup(saved);
    expect(within(within(panel).getByRole("region", { name: "Brush Reconstruct Options" })).getByRole("button", { name: "Restore All" })).toBeEnabled();
    await userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
    expect(onOk.mock.calls[0][0].mesh).toEqual(saved.mesh);
  });
});
