import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PerspectiveWarpSettings } from "../types";
import { PerspectiveWarp } from "./PerspectiveWarp";
import { defaultPerspectiveWarp, perspectiveActive } from "../lib/filters/perspectiveWarp";

const sample = () => {
  const data = new Uint8ClampedArray(120 * 80 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([(i / 4) % 255, 80, 160, 255], i);
  return { width: 120, height: 80, data };
};

const setup = async (settings: PerspectiveWarpSettings = defaultPerspectiveWarp()) => {
  const onChange = vi.fn();
  const onOk = vi.fn();
  const onCancel = vi.fn();
  const { unmount } = render(<PerspectiveWarp settings={settings} target="A smart filter on “Building”" sample={sample()} sampleScale={1} onChange={onChange} onOk={onOk} onCancel={onCancel} />);
  const dialog = screen.getByRole("dialog", { name: "Perspective Warp" });
  await waitFor(() => expect(within(dialog).getByRole("status")).not.toHaveTextContent("Preparing the layer…"));
  const picture = within(dialog).getByRole("application", { name: "Perspective Warp preview" });
  const bar = within(dialog).getByRole("toolbar", { name: "Perspective Warp options" });
  const [bx, by, bw, bh] = (picture.getAttribute("data-box") ?? "").split(",").map(Number);
  const xy = (fx: number, fy: number) => ({ clientX: bx + fx * bw, clientY: by + fy * bh });
  const last = (): PerspectiveWarpSettings => onChange.mock.calls.at(-1)?.[0] ?? settings;
  const drag = (target: Element, from: [number, number], to: [number, number]) => {
    fireEvent.pointerDown(target, { ...xy(from[0], from[1]), button: 0, pointerId: 1 });
    fireEvent.pointerMove(picture, { ...xy((from[0] + to[0]) / 2, (from[1] + to[1]) / 2), buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(picture, { ...xy(to[0], to[1]), buttons: 1, pointerId: 1 });
    fireEvent.pointerUp(picture, { ...xy(to[0], to[1]), pointerId: 1 });
  };
  /** Draw a plane by dragging on the picture. */
  const plane = (from: [number, number], to: [number, number]) => drag(picture, from, to);
  const corner = (n: number) => within(picture).getByRole("button", { name: `Corner ${n}` });
  const corners = () => within(picture).queryAllByRole("button", { name: /^Corner \d+$/ }).length;
  const edge = (n: number) => within(picture).getByRole("button", { name: `Edge ${n}` });
  /** Drag a corner from where it is now to a point of the layer. */
  const dragCorner = (n: number, to: [number, number], warped = false) => {
    const p = last().points[n - 1];
    drag(corner(n), warped ? [p.wx, p.wy] : [p.x, p.y], to);
  };
  const step = (name: "Layout" | "Warp") => within(within(bar).getByRole("group", { name: "Step" })).getByRole("button", { name });
  return { onChange, onOk, onCancel, last, dialog, picture, bar, xy, drag, plane, corner, corners, edge, dragCorner, step, unmount };
};

describe("Perspective Warp workspace", () => {
  it("opens on Layout, with Photoshop's options bar", async () => {
    const { bar, step, dialog } = await setup();
    expect(step("Layout")).toHaveAttribute("aria-pressed", "true");
    expect(step("Warp")).toHaveAttribute("aria-pressed", "false");
    const straighten = within(bar).getByRole("group", { name: "Straighten" });
    expect(within(straighten).getAllByRole("button").map((b) => b.getAttribute("title"))).toEqual([
      "Automatically straighten near vertical lines",
      "Automatically level near horizontal lines",
      "Auto warp to horizontal and vertical",
    ]);
    // The straighten buttons belong to the Warp step.
    for (const b of within(straighten).getAllByRole("button")) expect(b).toBeDisabled();
    expect(within(bar).getByRole("checkbox", { name: "Show Grid" })).toBeChecked();
    expect(within(dialog).getByRole("status")).toHaveTextContent("drag on the picture to draw a plane");
    // There is nothing to warp yet.
    await userEvent.click(step("Warp"));
    expect(step("Layout")).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByRole("status")).toHaveTextContent("Draw a plane");
  });

  it("draws a plane by dragging, and one of a handy size on a click", async () => {
    const { plane, last, corners, picture, xy } = await setup();
    plane([0.2, 0.2], [0.6, 0.8]);
    expect(corners()).toBe(4);
    expect(last().quads).toEqual([[0, 1, 2, 3]]);
    expect(last().points.map((p) => [Number(p.x.toFixed(3)), Number(p.y.toFixed(3))])).toEqual([
      [0.2, 0.2],
      [0.6, 0.2],
      [0.6, 0.8],
      [0.2, 0.8],
    ]);
    // Laid out, not warped: every corner is where it was put.
    expect(perspectiveActive(last())).toBe(false);
    fireEvent.pointerDown(picture, { ...xy(0.85, 0.5), button: 0, pointerId: 1 });
    fireEvent.pointerUp(picture, { ...xy(0.85, 0.5), pointerId: 1 });
    expect(last().quads).toHaveLength(2);
    expect(corners()).toBe(8);
  });

  it("fits a plane to a face: corners drag one at a time, the plane as a whole, and never inside out", async () => {
    const { plane, last, dragCorner, drag, picture } = await setup();
    plane([0.2, 0.2], [0.6, 0.8]);
    dragCorner(1, [0.3, 0.3]);
    expect(last().points[0]).toMatchObject({ x: expect.closeTo(0.3, 3), y: expect.closeTo(0.3, 3), wx: expect.closeTo(0.3, 3), wy: expect.closeTo(0.3, 3) });
    expect(last().points[1].x).toBeCloseTo(0.6, 3);
    // Dragged past the opposite corner the plane would fold: the corner stays put.
    dragCorner(1, [0.9, 0.95]);
    expect(last().points[0].x).toBeLessThan(0.6);
    const before = last().points.map((p) => p.x);
    drag(picture, [0.45, 0.6], [0.55, 0.65]);
    last().points.forEach((p, i) => expect(p.x - before[i]).toBeCloseTo(0.1, 3));
    expect(last().points[2].y).toBeCloseTo(0.85, 3);
  });

  it("joins two planes whose edges are brought together, and moves them as one", async () => {
    const { plane, last, corners, drag, picture } = await setup();
    plane([0.1, 0.2], [0.5, 0.8]);
    plane([0.6, 0.2], [0.9, 0.8]);
    expect(corners()).toBe(8);
    // Drag the second plane left until its left edge is almost on the first one's right edge.
    drag(picture, [0.75, 0.5], [0.66, 0.5]);
    expect(corners()).toBe(6);
    expect(last().quads).toEqual([
      [0, 1, 2, 3],
      [1, 4, 5, 2],
    ]);
    // The joined edge sits where the first plane's edge was.
    expect(last().points[1].x).toBeCloseTo(0.5, 3);
    expect(last().points[4].x).toBeCloseTo(0.81, 2);
    // Joined planes move together.
    drag(picture, [0.3, 0.5], [0.35, 0.5]);
    expect(last().points[0].x).toBeCloseTo(0.15, 3);
    expect(last().points[4].x).toBeCloseTo(0.86, 2);
  });

  it("warps: corners move the picture, not the layout", async () => {
    const { plane, last, dragCorner, step, bar, dialog } = await setup();
    plane([0.2, 0.2], [0.8, 0.8]);
    await userEvent.click(step("Warp"));
    expect(step("Warp")).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByRole("status")).toHaveTextContent("drag the corners to change the perspective");
    dragCorner(1, [0.3, 0.1], true);
    expect(last().points[0]).toMatchObject({ x: expect.closeTo(0.2, 3), y: expect.closeTo(0.2, 3), wx: expect.closeTo(0.3, 3), wy: expect.closeTo(0.1, 3) });
    expect(perspectiveActive(last())).toBe(true);
    // A corner can't cross the plane.
    dragCorner(1, [0.95, 0.95], true);
    expect(last().points[0].wx).toBeCloseTo(0.3, 3);
    await userEvent.click(within(bar).getByRole("button", { name: "Remove Warp" }));
    expect(perspectiveActive(last())).toBe(false);
    expect(last().quads).toHaveLength(1);
  });

  it("straightens with the three buttons", async () => {
    const { plane, last, dragCorner, bar } = await setup();
    plane([0.2, 0.2], [0.8, 0.8]);
    fireEvent.keyDown(window, { key: "w" });
    dragCorner(1, [0.3, 0.24], true);
    dragCorner(2, [0.72, 0.16], true);
    const straighten = within(bar).getByRole("group", { name: "Straighten" });
    await userEvent.click(within(straighten).getByRole("button", { name: /Vertical/ }));
    let p = last().points;
    expect(p[0].wx).toBeCloseTo(p[3].wx, 6);
    expect(p[1].wx).toBeCloseTo(p[2].wx, 6);
    expect(p[0].wy).not.toBeCloseTo(p[1].wy, 2);
    await userEvent.click(within(straighten).getByRole("button", { name: /Horizontal/ }));
    p = last().points;
    expect(p[0].wy).toBeCloseTo(p[1].wy, 6);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await userEvent.click(within(straighten).getByRole("button", { name: /Both/ }));
    p = last().points;
    expect(p[0].wx).toBeCloseTo(p[3].wx, 6);
    expect(p[0].wy).toBeCloseTo(p[1].wy, 6);
    expect(p[3].wy).toBeCloseTo(p[2].wy, 6);
  });

  it("Shift-click stands an edge upright and keeps it so; Shift-click again frees it", async () => {
    const { plane, last, dragCorner, edge, xy, dialog } = await setup();
    plane([0.2, 0.2], [0.8, 0.8]);
    fireEvent.keyDown(window, { key: "w" });
    dragCorner(1, [0.3, 0.2], true);
    // The left edge runs from corner 4 up to corner 1: it leans now.
    const left = edge(4);
    fireEvent.pointerDown(left, { ...xy(0.25, 0.5), button: 0, pointerId: 1 });
    expect(last().locks).toEqual([]);
    expect(within(dialog).getByRole("status")).toHaveTextContent("Shift-click an edge");
    fireEvent.pointerDown(left, { ...xy(0.25, 0.5), button: 0, shiftKey: true, pointerId: 1 });
    expect(last().locks).toEqual([{ a: 0, b: 3, axis: "v" }]);
    expect(last().points[0].wx).toBeCloseTo(0.25, 3);
    expect(last().points[3].wx).toBeCloseTo(0.25, 3);
    expect(left).toHaveAttribute("aria-pressed", "true");
    // Drag one end: the other follows, and the edge stays upright.
    dragCorner(1, [0.35, 0.15], true);
    expect(last().points[0].wx).toBeCloseTo(0.35, 3);
    expect(last().points[3].wx).toBeCloseTo(0.35, 3);
    expect(last().points[3].wy).toBeCloseTo(0.8, 3);
    fireEvent.pointerDown(left, { ...xy(0.35, 0.5), button: 0, shiftKey: true, pointerId: 1 });
    expect(last().locks).toEqual([]);
    dragCorner(1, [0.4, 0.15], true);
    expect(last().points[3].wx).toBeCloseTo(0.35, 3);
  });

  it("goes back to Layout with the warp kept, nudges with the arrows, deletes planes, and toggles the grid", async () => {
    const { plane, last, dragCorner, step, bar, corner, xy, corners } = await setup();
    plane([0.2, 0.2], [0.8, 0.8]);
    fireEvent.keyDown(window, { key: "w" });
    dragCorner(1, [0.3, 0.1], true);
    fireEvent.keyDown(window, { key: "ArrowDown", shiftKey: true });
    // Ten screen pixels of a layer shown 320 tall.
    expect(last().points[0].wy).toBeCloseTo(0.1 + 10 / 320, 4);
    fireEvent.keyDown(window, { key: "l" });
    expect(step("Layout")).toHaveAttribute("aria-pressed", "true");
    // In Layout a corner moves with its warp.
    const offset = last().points[0].wy - last().points[0].y;
    dragCorner(1, [0.25, 0.25]);
    expect(last().points[0].x).toBeCloseTo(0.25, 3);
    expect(last().points[0].wy - last().points[0].y).toBeCloseTo(offset, 4);
    fireEvent.keyDown(window, { key: "h" });
    expect(last().showGrid).toBe(false);
    await userEvent.click(within(bar).getByRole("checkbox", { name: "Show Grid" }));
    expect(last().showGrid).toBe(true);
    fireEvent.pointerDown(corner(1), { ...xy(0.25, 0.25), button: 0, pointerId: 1 });
    fireEvent.pointerUp(corner(1), { ...xy(0.25, 0.25), pointerId: 1 });
    await userEvent.click(within(bar).getByRole("button", { name: "Delete Plane" }));
    expect(corners()).toBe(0);
    expect(last()).toMatchObject({ points: [], quads: [], locks: [] });
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(corners()).toBe(4);
  });

  it("commits on Enter, cancels on Esc, and re-opens a warp on the Warp step", async () => {
    const first = await setup();
    first.plane([0.2, 0.2], [0.8, 0.8]);
    fireEvent.keyDown(window, { key: "w" });
    first.dragCorner(1, [0.3, 0.1], true);
    fireEvent.keyDown(window, { key: "Enter" });
    const saved = first.onOk.mock.calls[0][0] as PerspectiveWarpSettings;
    expect(perspectiveActive(saved)).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(first.onCancel).toHaveBeenCalledTimes(1);
    first.unmount();

    const again = await setup(saved);
    expect(again.step("Warp")).toHaveAttribute("aria-pressed", "true");
    expect(again.corners()).toBe(4);
    again.dragCorner(3, [0.7, 0.9], true);
    expect(again.last().points[2].wy).toBeCloseTo(0.9, 3);
    expect(again.last().points[0].wx).toBeCloseTo(0.3, 3);
  });
});
