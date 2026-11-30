import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BlurGallerySettings } from "../types";
import { BlurGallery } from "./BlurGallery";
import { defaultBlurGallery, withNewPin } from "../lib/filters/blurGallery";

/**
 * The workspace on a 100 × 50 picture. With no layout here the stage keeps
 * its default 900 × 600, so the picture shows at 4× — 400 × 200 CSS px —
 * and the SVG overlay sits at the page's origin.
 */
const sample = () => {
  const data = new Uint8ClampedArray(100 * 50 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([(i / 4) % 255, 80, 160, 255], i);
  return { width: 100, height: 50, data };
};

const setup = (settings: BlurGallerySettings = defaultBlurGallery(3), tool?: Parameters<typeof BlurGallery>[0]["tool"]) => {
  const onChange = vi.fn();
  const onOk = vi.fn();
  const onCancel = vi.fn();
  render(<BlurGallery settings={settings} tool={tool} target="A smart filter on “Logo”" sample={sample()} sampleScale={1} onChange={onChange} onOk={onOk} onCancel={onCancel} />);
  const stage = screen.getByRole("application");
  const last = (): BlurGallerySettings => onChange.mock.calls.at(-1)?.[0] ?? settings;
  return { onChange, onOk, onCancel, stage, last };
};

const down = (el: Element, x: number, y: number) => fireEvent.pointerDown(el, { clientX: x, clientY: y, button: 0, pointerId: 1 });
const move = (el: Element, x: number, y: number) => fireEvent.pointerMove(el, { clientX: x, clientY: y, buttons: 1, pointerId: 1 });
const up = (el: Element) => fireEvent.pointerUp(el, { pointerId: 1 });

describe("Blur Gallery workspace", () => {
  it("clicking the picture adds a pin of the active blur, where it was clicked", () => {
    const { stage, last } = setup(defaultBlurGallery(3), "field");
    down(stage, 100, 50);
    up(stage);
    expect(last().field).toHaveLength(1);
    expect(last().field[0]).toMatchObject({ x: 0.25, y: 0.25, blur: 15 });
    // The next pin starts with the selected pin's blur.
    fireEvent.change(within(screen.getByRole("region", { name: "Field Blur" })).getByRole("slider", { name: "Blur" }), { target: { value: "0" } });
    down(stage, 300, 150);
    expect(last().field.map((p) => p.blur)).toEqual([0, 0]);
  });

  it("drags a pin, its ring sets the blur, Delete removes it and Ctrl+Z brings it back", async () => {
    const s = withNewPin(defaultBlurGallery(3), "iris");
    const { stage, last } = setup(s, "iris");
    const pin = screen.getByRole("button", { name: "Iris Blur pin 1" });
    down(pin, 200, 100);
    move(stage, 240, 120);
    up(stage);
    expect(last().iris[0].x).toBeCloseTo(0.6, 5);
    expect(last().iris[0].y).toBeCloseTo(0.6, 5);

    // Half way round the ring: a quarter of the way up the blur scale (it is squared).
    const ring = screen.getByRole("slider", { name: /Iris Blur pin 1 blur ring/ });
    down(ring, 240, 120 - 22);
    move(stage, 240, 120 + 22);
    up(stage);
    expect(last().iris[0].blur).toBe(125);

    await userEvent.keyboard("{Delete}");
    expect(last().iris).toEqual([]);
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(last().iris).toHaveLength(1);
    expect(last().iris[0].blur).toBe(125);
  });

  it("Iris handles size, turn, round and feather the ellipse", () => {
    const s = withNewPin(defaultBlurGallery(3), "iris");
    const { stage, last } = setup(s, "iris");
    // Centre at (200, 100); the longer side is 400 px.
    down(screen.getByRole("button", { name: "Iris Blur pin 1 width and rotation" }), 0, 0);
    move(stage, 200, 20);
    up(stage);
    expect(last().iris[0].rx).toBeCloseTo(0.2, 5);
    expect(last().iris[0].rotation).toBe(90);

    down(screen.getAllByRole("button", { name: "Iris Blur pin 1 feather" })[0], 0, 0);
    // On the (turned) long axis, a quarter of the way out: 75 % feather.
    move(stage, 200, 80);
    up(stage);
    expect(last().iris[0].feather).toBe(75);

    down(screen.getByRole("button", { name: "Iris Blur pin 1 roundness" }), 0, 0);
    // Far out towards the corner: square.
    const { rx, ry } = last().iris[0];
    move(stage, 200 + 0.99 * ry * 400, 100 - 0.99 * rx * 400);
    up(stage);
    expect(last().iris[0].roundness).toBeGreaterThan(80);
  });

  it("Tilt-Shift handles set the band, the fade and the angle", () => {
    const s = withNewPin(defaultBlurGallery(3), "tiltShift");
    const { stage, last } = setup(s, "tiltShift");
    down(screen.getByRole("button", { name: "Tilt-Shift pin 1 focus band" }), 0, 0);
    move(stage, 260, 140);
    up(stage);
    expect(last().tiltShift[0].focus).toBeCloseTo(0.1, 5);
    down(screen.getByRole("button", { name: "Tilt-Shift pin 1 feather" }), 0, 0);
    move(stage, 200, 180);
    up(stage);
    expect(last().tiltShift[0].feather).toBeCloseTo(0.1, 5);
    down(screen.getByRole("button", { name: "Tilt-Shift pin 1 rotation" }), 0, 0);
    move(stage, 250, 50);
    up(stage);
    expect(last().tiltShift[0].angle).toBe(45);
    fireEvent.change(within(screen.getByRole("region", { name: "Tilt-Shift" })).getByRole("slider", { name: "Distortion" }), { target: { value: "-40" } });
    expect(last().tiltShift[0].distortion).toBe(-40);
  });

  it("draws a path point by point; Enter finishes it; the red arrows set each end's speed", async () => {
    const { stage, last, onOk } = setup(defaultBlurGallery(3), "path");
    down(stage, 40, 100);
    down(stage, 200, 60);
    down(stage, 360, 100);
    await userEvent.keyboard("{Enter}");
    expect(last().paths).toHaveLength(1);
    expect(last().paths[0].points).toEqual([
      { x: 0.1, y: 0.5 },
      { x: 0.5, y: 0.3 },
      { x: 0.9, y: 0.5 },
    ]);
    // Still selected: drag its end arrow out — Speed 50 % at 4 px per document pixel.
    const end = screen.getByRole("button", { name: "Path Blur path 1 end point speed" });
    down(end, 0, 0);
    move(stage, 360 + 100, 100);
    up(stage);
    expect(last().paths[0].endSpeed).toBe(50);
    // Drag a point.
    down(screen.getByRole("button", { name: "Path Blur path 1 point 2" }), 200, 60);
    move(stage, 200, 20);
    up(stage);
    expect(last().paths[0].points[1]).toEqual({ x: 0.5, y: 0.1 });
    // Clicking the selected path's line adds a point there, on the nearest stretch.
    fireEvent.pointerDown(screen.getByRole("button", { name: "Path Blur path 1" }), { clientX: 280, clientY: 60, button: 0, pointerId: 1 });
    up(stage);
    expect(last().paths[0].points).toHaveLength(4);
    expect(last().paths[0].points[2]).toEqual({ x: 0.7, y: 0.3 });
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(onOk).toHaveBeenCalledTimes(1);
    expect(onOk.mock.calls[0][0].paths[0].points).toHaveLength(4);
  });

  it("a path with one point is dropped when finished", async () => {
    const { stage, last } = setup(defaultBlurGallery(3), "path");
    down(stage, 40, 100);
    expect(last().paths).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    expect(last().paths).toEqual([]);
  });

  it("Spin: the ring sets the angle; Motion Effects set the strobe", async () => {
    const s = withNewPin(defaultBlurGallery(3), "spin");
    const { stage, last } = setup(s, "spin");
    const ring = screen.getByRole("slider", { name: /Spin Blur pin 1 blur angle ring/ });
    down(ring, 200, 78);
    // A quarter of the way round, clockwise: 90°.
    move(stage, 222, 100);
    up(stage);
    expect(last().spin[0].angle).toBe(90);
    await userEvent.click(screen.getByRole("tab", { name: "Motion Effects" }));
    fireEvent.change(screen.getByRole("slider", { name: "Strobe Strength" }), { target: { value: "70" } });
    fireEvent.change(screen.getByRole("slider", { name: "Strobe Flashes" }), { target: { value: "4" } });
    expect(last().motion).toMatchObject({ strobeStrength: 70, strobeFlashes: 4 });
  });

  it("switches a blur off without losing its pins; Remove All Pins clears them", async () => {
    const s = withNewPin(withNewPin(defaultBlurGallery(3), "field"), "spin");
    const { last } = setup(s, "field");
    await userEvent.click(screen.getByRole("checkbox", { name: "Enable Spin Blur" }));
    expect(last().enabled.spin).toBe(false);
    expect(last().spin).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Remove All Pins" }));
    expect([last().field, last().spin]).toEqual([[], []]);
  });

  it("P toggles the preview, H the pins; Escape cancels and Enter applies", async () => {
    const s = withNewPin(defaultBlurGallery(3), "field");
    const { onOk, onCancel } = setup(s, "field");
    const preview = screen.getByRole<HTMLInputElement>("checkbox", { name: "Preview (P)" });
    expect(preview.checked).toBe(true);
    await userEvent.keyboard("p");
    expect(preview.checked).toBe(false);
    expect(screen.getByRole("button", { name: "Field Blur pin 1" })).toBeInTheDocument();
    await userEvent.keyboard("h");
    expect(screen.queryByRole("button", { name: "Field Blur pin 1" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(onOk).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("renders the preview through the filter runner", async () => {
    vi.useFakeTimers();
    try {
      const s = withNewPin(defaultBlurGallery(3), "field");
      setup(s, "field");
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(screen.getByRole("img", { name: "Blur Gallery preview" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
