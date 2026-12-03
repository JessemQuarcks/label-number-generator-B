import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PuppetWarpSettings } from "../types";
import { PuppetWarp } from "./PuppetWarp";
import { defaultPuppetWarp, puppetActive, unpackPuppetMesh } from "../lib/filters/puppetWarp";
import { meshPointAt, meshPointPosition } from "../lib/filters/puppetWarpEngine";

/** A picture that fills its layer: 120 × 80. */
const sample = () => {
  const data = new Uint8ClampedArray(120 * 80 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([(i / 4) % 255, 80, 160, 255], i);
  return { width: 120, height: 80, data };
};

const setup = async (settings: PuppetWarpSettings = defaultPuppetWarp(), extra: Partial<Parameters<typeof PuppetWarp>[0]> = {}) => {
  const onChange = vi.fn();
  const onOk = vi.fn();
  const onCancel = vi.fn();
  const { unmount } = render(<PuppetWarp settings={settings} target="A smart filter on “Figure”" sample={sample()} sampleScale={1} onChange={onChange} onOk={onOk} onCancel={onCancel} {...extra} />);
  const dialog = screen.getByRole("dialog", { name: "Puppet Warp" });
  await waitFor(() => expect(within(dialog).getByRole("status")).not.toHaveTextContent("Preparing the layer…"));
  const picture = within(dialog).getByRole("application", { name: "Puppet Warp preview" });
  const bar = within(dialog).getByRole("toolbar", { name: "Puppet Warp options" });
  // Where the layer's box is on screen: a point of the layer (fractions) as pointer coordinates.
  const [bx, by, bw, bh] = (picture.getAttribute("data-box") ?? "").split(",").map(Number);
  const xy = (fx: number, fy: number) => ({ clientX: bx + fx * bw, clientY: by + fy * bh });
  const last = (): PuppetWarpSettings => onChange.mock.calls.at(-1)?.[0] ?? settings;
  const click = (fx: number, fy: number) => {
    fireEvent.pointerDown(picture, { ...xy(fx, fy), button: 0, pointerId: 1 });
    fireEvent.pointerUp(picture, { ...xy(fx, fy), pointerId: 1 });
  };
  const pin = (n: number) => within(picture).getByRole("button", { name: `Pin ${n}` });
  const pinCount = () => within(picture).queryAllByRole("button", { name: /^Pin \d+$/ }).length;
  const dragPin = (n: number, to: [number, number], init: Partial<PointerEventInit> = {}) => {
    const p = last().pins[n - 1];
    fireEvent.pointerDown(pin(n), { ...xy(p.tx, p.ty), button: 0, pointerId: 1, ...init });
    fireEvent.pointerMove(picture, { ...xy((p.tx + to[0]) / 2, (p.ty + to[1]) / 2), buttons: 1, pointerId: 1, ...init });
    fireEvent.pointerMove(picture, { ...xy(to[0], to[1]), buttons: 1, pointerId: 1, ...init });
    fireEvent.pointerUp(picture, { ...xy(to[0], to[1]), pointerId: 1, ...init });
  };
  /** Where the saved mesh has taken a point of the layer. */
  const warped = (s: PuppetWarpSettings, fx: number, fy: number) => {
    const g = unpackPuppetMesh(s.mesh)!;
    return meshPointPosition(g.pos, meshPointAt(g.rest, g.tris, fx, fy)!);
  };
  return { onChange, onOk, onCancel, last, dialog, picture, bar, xy, click, pin, pinCount, dragPin, warped, unmount };
};

describe("Puppet Warp workspace", () => {
  it("lays out Photoshop's options bar", async () => {
    const { bar, dialog } = await setup();
    expect(within(bar).getByLabelText("Mode")).toHaveValue("normal");
    expect(within(within(bar).getByLabelText("Mode")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Rigid", "Normal", "Distort"]);
    expect(within(within(bar).getByLabelText("Density")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Fewer Points", "Normal", "More Points"]);
    expect(within(bar).getByLabelText("Expansion")).toHaveValue(2);
    expect(within(bar).getByRole("checkbox", { name: "Show Mesh" })).toBeChecked();
    const depth = within(bar).getByRole("group", { name: "Pin Depth" });
    expect(within(depth).getByRole("button", { name: "Forward" })).toBeDisabled();
    expect(within(depth).getByRole("button", { name: "Backward" })).toBeDisabled();
    expect(within(bar).getByLabelText("Rotate")).toHaveValue("auto");
    expect(within(bar).getByRole("button", { name: "Remove All Pins" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "OK" })).toBeInTheDocument();
    expect(within(dialog).getByText(/A smart filter on “Figure”/)).toBeInTheDocument();
  });

  it("drops a pin where the picture is clicked, and nowhere off the mesh", async () => {
    const { click, last, pin, pinCount, dialog } = await setup();
    click(0.25, 0.5);
    expect(pinCount()).toBe(1);
    expect(pin(1)).toHaveAttribute("aria-pressed", "true");
    expect(last().pins[0]).toMatchObject({ rotate: "auto", angle: 0, depth: 0 });
    expect(last().pins[0].x).toBeCloseTo(0.25, 3);
    expect(last().pins[0].tx).toBeCloseTo(0.25, 3);
    expect(last().mesh).not.toBeNull();
    // A pin that hasn't moved changes nothing.
    expect(puppetActive(last())).toBe(false);
    click(-0.2, -0.2);
    expect(pinCount()).toBe(1);
    expect(within(dialog).getByRole("status")).toHaveTextContent("Pins go on the mesh");
  });

  it("bends the picture between a dragged pin and the pins that hold", async () => {
    const { click, dragPin, last, warped } = await setup();
    click(0.15, 0.5);
    click(0.4, 0.5);
    click(0.85, 0.5);
    dragPin(3, [0.8, 0.9]);
    const s = last();
    expect(s.pins).toHaveLength(3);
    expect(s.pins[2].tx).toBeCloseTo(0.8, 3);
    expect(s.pins[2].ty).toBeCloseTo(0.9, 3);
    expect(s.pins[2].x).toBeCloseTo(0.85, 3);
    expect(puppetActive(s)).toBe(true);
    // The dragged pin's point went with it; the held pins' points stayed.
    expect(warped(s, 0.85, 0.5).y).toBeCloseTo(0.9, 1);
    expect(warped(s, 0.15, 0.5).y).toBeCloseTo(0.5, 1);
    expect(warped(s, 0.4, 0.5).x).toBeCloseTo(0.4, 1);
    // In between, the picture bends: part of the way.
    const mid = warped(s, 0.65, 0.5).y;
    expect(mid).toBeGreaterThan(0.52);
    expect(mid).toBeLessThan(0.88);
  });

  it("drags a new pin in the same press that dropped it", async () => {
    const { click, picture, xy, last } = await setup();
    click(0.2, 0.5);
    fireEvent.pointerDown(picture, { ...xy(0.8, 0.5), button: 0, pointerId: 1 });
    fireEvent.pointerMove(picture, { ...xy(0.8, 0.7), buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(picture, { ...xy(0.8, 0.7), pointerId: 1 });
    expect(last().pins[1].x).toBeCloseTo(0.8, 3);
    expect(last().pins[1].y).toBeCloseTo(0.5, 3);
    expect(last().pins[1].ty).toBeCloseTo(0.7, 3);
  });

  it("selects several pins with Shift, and moves them together", async () => {
    const { click, pin, dragPin, last, xy } = await setup();
    click(0.2, 0.3);
    click(0.5, 0.3);
    click(0.8, 0.3);
    fireEvent.pointerDown(pin(2), { ...xy(0.5, 0.3), button: 0, shiftKey: true, pointerId: 1 });
    expect(pin(2)).toHaveAttribute("aria-pressed", "true");
    expect(pin(3)).toHaveAttribute("aria-pressed", "true");
    expect(pin(1)).toHaveAttribute("aria-pressed", "false");
    dragPin(3, [0.8, 0.6]);
    expect(last().pins[1].ty).toBeCloseTo(0.6, 3);
    expect(last().pins[2].ty).toBeCloseTo(0.6, 3);
    expect(last().pins[0].ty).toBeCloseTo(0.3, 3);
    // Ctrl+A takes them all, Ctrl+D none.
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(pin(1)).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "d", ctrlKey: true });
    expect(pin(1)).toHaveAttribute("aria-pressed", "false");
    expect(pin(3)).toHaveAttribute("aria-pressed", "false");
  });

  it("deletes pins with Alt-click, Delete and Remove All Pins — and the picture goes back", async () => {
    const { click, pin, pinCount, dragPin, last, xy, bar } = await setup();
    click(0.2, 0.5);
    click(0.5, 0.5);
    click(0.8, 0.5);
    dragPin(3, [0.8, 0.8]);
    fireEvent.pointerDown(pin(1), { ...xy(0.2, 0.5), button: 0, altKey: true, pointerId: 1 });
    expect(pinCount()).toBe(2);
    // The dragged pin is still selected: Delete takes it.
    fireEvent.keyDown(window, { key: "Delete" });
    expect(pinCount()).toBe(1);
    expect(puppetActive(last())).toBe(false);
    await userEvent.click(within(bar).getByRole("button", { name: "Remove All Pins" }));
    expect(pinCount()).toBe(0);
    expect(last().pins).toEqual([]);
    expect(last().mesh).toBeNull();
  });

  it("holds a pin at an angle: from the Rotate options, and by Alt-dragging its ring", async () => {
    const { click, last, bar, picture, xy, warped } = await setup();
    click(0.5, 0.5);
    await userEvent.selectOptions(within(bar).getByLabelText("Rotate"), "fixed");
    expect(last().pins[0].rotate).toBe("fixed");
    fireEvent.change(within(bar).getByLabelText("Angle"), { target: { value: "90" } });
    expect(last().pins[0]).toMatchObject({ rotate: "fixed", angle: 90 });
    // No ring until Alt is held.
    expect(within(picture).queryByRole("slider", { name: "Rotate pin 1" })).toBeNull();
    fireEvent.keyDown(window, { key: "Alt", altKey: true });
    const ring = within(picture).getByRole("slider", { name: "Rotate pin 1" });
    // From straight right of the pin to straight below it: another quarter turn clockwise.
    fireEvent.pointerDown(ring, { ...xy(0.55, 0.5), button: 0, altKey: true, pointerId: 1 });
    fireEvent.pointerMove(picture, { ...xy(0.5, 0.575), buttons: 1, altKey: true, pointerId: 1 });
    fireEvent.pointerUp(picture, { ...xy(0.5, 0.575), pointerId: 1 });
    fireEvent.keyUp(window, { key: "Alt" });
    expect(Math.abs(last().pins[0].angle)).toBeCloseTo(180, 0);
    expect(within(picture).queryByRole("slider", { name: "Rotate pin 1" })).toBeNull();
    await userEvent.selectOptions(within(bar).getByLabelText("Rotate"), "auto");
    expect(last().pins[0]).toMatchObject({ rotate: "auto", angle: 0 });
    // Back to Auto with one pin that never moved: the mesh is where it was.
    expect(warped(last(), 0.8, 0.5).x).toBeCloseTo(0.8, 1);
  });

  it("turns the whole piece about a pin held at a quarter turn", async () => {
    const { click, last, bar, onOk, dialog, warped } = await setup();
    click(0.5, 0.5);
    await userEvent.selectOptions(within(bar).getByLabelText("Mode"), "rigid");
    fireEvent.change(within(bar).getByLabelText("Angle"), { target: { value: "90" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
    const s = onOk.mock.calls[0][0] as PuppetWarpSettings;
    expect(s.mode).toBe("rigid");
    // 24 px right of the pin (a fifth of 120) is now 24 px below it (three tenths of 80).
    const tip = warped(s, 0.7, 0.5);
    expect(tip.x).toBeCloseTo(0.5, 1);
    expect(tip.y).toBeCloseTo(0.8, 1);
    expect(last().pins[0].angle).toBe(90);
  });

  it("sets pin depth, nudges with the arrows, and changes mode", async () => {
    const { click, last, bar } = await setup();
    click(0.3, 0.5);
    const depth = within(bar).getByRole("group", { name: "Pin Depth" });
    await userEvent.click(within(depth).getByRole("button", { name: "Forward" }));
    await userEvent.click(within(depth).getByRole("button", { name: "Forward" }));
    await userEvent.click(within(depth).getByRole("button", { name: "Backward" }));
    expect(last().pins[0].depth).toBe(1);
    const before = last().pins[0].tx;
    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    // Ten screen pixels of a layer shown 480 wide.
    expect(last().pins[0].tx - before).toBeCloseTo(10 / 480, 4);
    await userEvent.selectOptions(within(bar).getByLabelText("Mode"), "distort");
    expect(last().mode).toBe("distort");
  });

  it("re-meshes for Density and Expansion, keeping the pins and the warp", async () => {
    const { click, dragPin, last, bar, warped } = await setup();
    click(0.15, 0.5);
    click(0.4, 0.5);
    click(0.85, 0.5);
    dragPin(3, [0.85, 0.85]);
    const coarse = last().mesh!.vertices;
    await userEvent.selectOptions(within(bar).getByLabelText("Density"), "more");
    expect(last().density).toBe("more");
    expect(last().mesh!.vertices).toBeGreaterThan(coarse * 2);
    expect(last().pins).toHaveLength(3);
    expect(warped(last(), 0.85, 0.5).y).toBeCloseTo(0.85, 1);
    expect(warped(last(), 0.15, 0.5).y).toBeCloseTo(0.5, 1);
    const reach = () => Math.max(...Array.from(unpackPuppetMesh(last().mesh)!.rest).filter((_, i) => i % 2 === 0));
    const near = reach();
    fireEvent.change(within(bar).getByLabelText("Expansion"), { target: { value: "20" } });
    expect(last().expansion).toBe(20);
    expect(reach()).toBeGreaterThan(near + 0.05);
  });

  it("undoes and redoes, a step at a time", async () => {
    const { click, dragPin, last, pinCount, dialog } = await setup();
    click(0.2, 0.5);
    click(0.8, 0.5);
    dragPin(2, [0.8, 0.8]);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(last().pins[1].ty).toBeCloseTo(0.5, 3);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(pinCount()).toBe(1);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(pinCount()).toBe(2);
    expect(last().pins[1].ty).toBeCloseTo(0.8, 3);
    await userEvent.click(within(dialog).getByRole("button", { name: "Undo" }));
    expect(last().pins[1].ty).toBeCloseTo(0.5, 3);
  });

  it("hides the mesh with the checkbox and Ctrl+H, and the pins while H is held", async () => {
    const { click, last, bar, pinCount } = await setup();
    click(0.5, 0.5);
    await userEvent.click(within(bar).getByRole("checkbox", { name: "Show Mesh" }));
    expect(last().showMesh).toBe(false);
    fireEvent.keyDown(window, { key: "h", ctrlKey: true });
    expect(last().showMesh).toBe(true);
    fireEvent.keyDown(window, { key: "h" });
    expect(pinCount()).toBe(0);
    fireEvent.keyUp(window, { key: "h" });
    expect(pinCount()).toBe(1);
  });

  it("commits on Enter with the mesh as it stands, cancels on Esc, and re-opens with its pins", async () => {
    const first = await setup();
    first.click(0.2, 0.5);
    first.click(0.8, 0.5);
    first.dragPin(2, [0.8, 0.8]);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(first.onOk).toHaveBeenCalledTimes(1);
    const saved = first.onOk.mock.calls[0][0] as PuppetWarpSettings;
    expect(saved.pins).toHaveLength(2);
    expect(puppetActive(saved)).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(first.onCancel).toHaveBeenCalledTimes(1);
    first.unmount();

    const again = await setup(saved);
    expect(again.pinCount()).toBe(2);
    // The saved warp is still there, and the pins still move it.
    again.dragPin(2, [0.8, 0.3]);
    expect(again.last().pins[1].ty).toBeCloseTo(0.3, 3);
    expect(again.last().mesh!.vertices).toBe(saved.mesh!.vertices);
    expect(again.warped(again.last(), 0.8, 0.5).y).toBeCloseTo(0.3, 1);
  });

  it("says so when the layer is empty", async () => {
    const empty = { width: 40, height: 40, data: new Uint8ClampedArray(40 * 40 * 4) };
    const { dialog, click, pinCount } = await setup(defaultPuppetWarp(), { sample: empty });
    await waitFor(() => expect(within(dialog).getByRole("status")).toHaveTextContent("nothing on this layer to pin"));
    click(0.5, 0.5);
    expect(pinCount()).toBe(0);
  });
});
