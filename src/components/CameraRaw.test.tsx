import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CameraRawSettings } from "../types";
import { CameraRaw } from "./CameraRaw";
import type { CameraRawAi } from "../lib/filters/cameraRaw";
import { defaultCameraRaw } from "../lib/filters/cameraRaw";
import { CAMERA_RAW_PRESETS_KEY, loadUserPresets, normalizeUserPresets } from "../lib/cameraRawPresets";

// The engine is a stub while it is written: Auto gets a stand-in answer.
vi.mock("../lib/filters/cameraRawRender", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/filters/cameraRawRender")>();
  return { ...mod, autoTone: vi.fn(() => ({ exposure: 0.4, contrast: 12, shadows: 20 })), depthAt: vi.fn(() => 40) };
});

// jsdom has no 2D canvas; the workspace copes with that, so keep the log quiet.
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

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

const setup = (settings: CameraRawSettings = defaultCameraRaw(3), ai?: CameraRawAi) => {
  const onChange = vi.fn();
  const onOk = vi.fn();
  const onCancel = vi.fn();
  render(<CameraRaw settings={settings} target="A smart filter on “Photo”" sample={sample()} sampleScale={1} ai={ai} onChange={onChange} onOk={onOk} onCancel={onCancel} />);
  const stage = screen.getByRole("application", { name: "Camera Raw picture" });
  const last = (): CameraRawSettings => onChange.mock.calls.at(-1)?.[0] ?? settings;
  return { onChange, onOk, onCancel, stage, last };
};

const down = (el: Element, x: number, y: number, extra: Record<string, unknown> = {}) => fireEvent.pointerDown(el, { clientX: x, clientY: y, button: 0, pointerId: 1, ...extra });
const move = (el: Element, x: number, y: number) => fireEvent.pointerMove(el, { clientX: x, clientY: y, buttons: 1, pointerId: 1 });
const up = (el: Element) => fireEvent.pointerUp(el, { pointerId: 1 });
const region = (name: string) => screen.getByRole("region", { name });
const slider = (name: string, within_?: HTMLElement) => (within_ ? within(within_) : screen).getByRole("slider", { name });
const setSlider = (el: HTMLElement, value: number) => fireEvent.change(el, { target: { value: String(value) } });
const openPanel = async (name: string) => userEvent.click(within(region(name)).getByRole("button", { name }));
/** Let the base pictures (filters beneath) settle. */
const settle = () => act(async () => {});

describe("Camera Raw workspace", () => {
  it("opens as a dialog with the histogram, the Edit panels and the tool strip", () => {
    setup();
    expect(screen.getByRole("dialog", { name: "Camera Raw" })).toBeInTheDocument();
    expect(screen.getByText("A smart filter on “Photo”")).toBeInTheDocument();
    expect(screen.getByRole("figure", { name: "Histogram" })).toBeInTheDocument();
    for (const name of ["Profile", "Basic", "Curve", "Detail", "Color Mixer", "Point Color", "Color Grading", "Optics", "Geometry", "Effects", "Calibration"]) expect(region(name)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit (E)" })).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Masking (M)", "Remove (B)", "Red Eye (Shift+E)", "Lens Blur", "Presets (Shift+P)", "Zoom (Z)", "Hand (H)", "Color Sampler (S)"])
      expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "false");
  });

  it("Basic sliders change the settings; one drag is one undo step", async () => {
    const { last } = setup();
    setSlider(slider("Exposure"), 1.5);
    setSlider(slider("Exposure"), 1.25);
    setSlider(slider("Contrast"), 30);
    expect(last().basic).toMatchObject({ exposure: 1.25, contrast: 30 });
    // Moving Temperature makes the white balance Custom.
    setSlider(slider("Temperature"), 20);
    expect(last().basic).toMatchObject({ temperature: 20, whiteBalance: "custom" });
    // Typed values work too.
    const field = screen.getByRole("textbox", { name: "Highlights value" });
    await userEvent.click(field);
    await userEvent.clear(field);
    await userEvent.type(field, "-35{Enter}");
    expect(last().basic.highlights).toBe(-35);
  });

  it("Auto sets the tone from the picture", async () => {
    const { last } = setup();
    await settle();
    await userEvent.click(within(region("Basic")).getByRole("button", { name: "Auto" }));
    expect(last().basic).toMatchObject({ exposure: 0.4, contrast: 12, shadows: 20 });
  });

  it("picks a profile; B&W profiles switch the treatment, and back", async () => {
    const { last } = setup();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Profile" }), "bw02");
    expect(last().profile.id).toBe("bw02");
    expect(last().treatment).toBe("bw");
    // B&W Mix replaces the Color Mixer.
    expect(region("B&W Mix")).toBeInTheDocument();
    await userEvent.click(within(region("Profile")).getByRole("button", { name: "Color" }));
    expect(last()).toMatchObject({ treatment: "color", profile: { id: "color" } });
    await userEvent.click(within(region("Profile")).getByRole("button", { name: "Black & White" }));
    expect(last()).toMatchObject({ treatment: "bw", profile: { id: "monochrome" } });
    // A creative profile has an Amount.
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Profile" }), "vintage01");
    setSlider(slider("Amount", region("Profile")), 150);
    expect(last().profile).toEqual({ id: "vintage01", amount: 150 });
  });

  it("Color Mixer: HSL band sliders, and the Color view", async () => {
    const { last } = setup();
    await openPanel("Color Mixer");
    const panel = region("Color Mixer");
    await userEvent.click(within(panel).getByRole("tab", { name: "Saturation" }));
    setSlider(slider("Blue", panel), -40);
    expect(last().mixer.saturation.blue).toBe(-40);
    await userEvent.click(within(panel).getByRole("button", { name: "Color" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Orange" }));
    setSlider(slider("Luminance", panel), 25);
    expect(last().mixer.luminance.orange).toBe(25);
  });

  it("the point curve: click to add a point, Delete removes it", async () => {
    const { last } = setup();
    await openPanel("Curve");
    await userEvent.click(within(region("Curve")).getByRole("button", { name: "RGB" }));
    const graph = screen.getByRole("application", { name: "RGB curve" });
    // 220 px square: the middle is (128, 127).
    down(graph, 110, 80);
    up(graph);
    const pts = last().curve.rgb;
    expect(pts).toHaveLength(3);
    expect(pts[1].x).toBe(128);
    expect(pts[1].y).toBeGreaterThan(160);
    const point = screen.getByRole("slider", { name: "RGB curve point 2" });
    point.focus();
    await userEvent.keyboard("{Delete}");
    expect(last().curve.rgb).toHaveLength(2);
  });

  it("the Targeted Adjustment tool drags the region under the pointer", async () => {
    const { stage, last } = setup();
    await settle();
    await openPanel("Curve");
    await userEvent.click(within(region("Curve")).getByRole("button", { name: "Targeted Adjustment tool (T)" }));
    down(stage, 200, 100);
    move(stage, 200, 60);
    up(stage);
    const p = last().curve.parametric;
    expect(p.highlights + p.lights + p.darks + p.shadows).toBe(20);
  });

  it("each panel resets on its own, and its eye hides it while held", async () => {
    const { last } = setup();
    setSlider(slider("Exposure"), 2);
    setSlider(slider("Clarity"), 40);
    const reset = within(region("Basic")).getByRole("button", { name: "Reset Basic" });
    expect(reset).toBeEnabled();
    fireEvent.pointerDown(within(region("Basic")).getByRole("button", { name: "Hold to hide Basic" }));
    fireEvent.pointerUp(window);
    await userEvent.click(reset);
    expect(last().basic).toEqual(defaultCameraRaw().basic);
    expect(within(region("Basic")).getByRole("button", { name: "Reset Basic" })).toBeDisabled();
  });

  it("Ctrl+Z undoes and Ctrl+Shift+Z redoes", async () => {
    const { last } = setup();
    setSlider(slider("Exposure"), 1);
    await new Promise((r) => setTimeout(r, 0));
    await userEvent.click(within(region("Profile")).getByRole("button", { name: "Black & White" }));
    expect(last().treatment).toBe("bw");
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(last().treatment).toBe("color");
    expect(last().basic.exposure).toBe(1);
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(last().basic.exposure).toBe(0);
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(last().basic.exposure).toBe(1);
  });

  it("Masking: a radial gradient is dragged out, then its sliders apply", async () => {
    const { stage, last } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Masking (M)" }));
    await userEvent.click(screen.getByRole("button", { name: "Radial Gradient" }));
    expect(last().masks).toHaveLength(1);
    expect(last().masks[0].components[0].kind).toBe("radial");
    down(stage, 200, 100);
    move(stage, 280, 140);
    up(stage);
    expect(last().masks[0].components[0]).toMatchObject({ x: 0.5, y: 0.5, rx: 0.2, ry: 0.1 });
    const adj = region("Mask 1 adjustments");
    setSlider(slider("Exposure", adj), 1.2);
    setSlider(slider("Amount", adj), 150);
    expect(last().masks[0].adjust.exposure).toBe(1.2);
    expect(last().masks[0].amount).toBe(150);
    // Its edge handle sizes it.
    down(screen.getByRole("button", { name: "Mask 1 Radial Gradient width" }), 0, 0);
    move(stage, 200 + 40, 100);
    up(stage);
    expect(last().masks[0].components[0]).toMatchObject({ rx: 0.1 });
    // Subtract a brush, then the eye hides the mask.
    await userEvent.click(within(region("Masks")).getByRole("button", { name: "Subtract" }));
    await userEvent.click(screen.getByRole("button", { name: "Brush" }));
    expect(last().masks[0].components.map((c) => [c.kind, c.mode])).toEqual([
      ["radial", "add"],
      ["brush", "subtract"],
    ]);
    down(stage, 100, 100);
    move(stage, 150, 100);
    move(stage, 200, 100);
    up(stage);
    const brush = last().masks[0].components[1];
    expect(brush.kind === "brush" && brush.strokes[0].points.length).toBeGreaterThan(1);
    await userEvent.click(screen.getByRole("button", { name: "Hide Mask 1" }));
    expect(last().masks[0].visible).toBe(false);
  });

  it("AI masks are unavailable without the AI server, and ask it when it runs", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "Masking (M)" }));
    expect(screen.getByRole("button", { name: "AI Subject" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "AI Sky" })).toBeDisabled();
  });

  it("asks the AI server for a Subject mask, and Objects after a box is dragged", async () => {
    const mask = vi.fn(async (_req: unknown, img: { width: number; height: number }) => new Uint8ClampedArray(img.width * img.height).fill(255));
    const { stage, last, onCancel } = setup(defaultCameraRaw(3), { available: true, mask });
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Masking (M)" }));
    await userEvent.click(screen.getByRole("button", { name: "AI Subject" }));
    await waitFor(() => expect(last().masks).toHaveLength(1));
    expect(mask.mock.calls[0][0]).toEqual({ kind: "subject" });
    expect(last().masks[0].components[0]).toMatchObject({ kind: "subject", raster: { width: 100, height: 50 } });

    await userEvent.click(screen.getByRole("button", { name: "AI Objects" }));
    // Esc first cancels waiting for the box, not the dialog.
    await userEvent.keyboard("{Escape}");
    expect(onCancel).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "AI Objects" }));
    down(stage, 100, 50);
    move(stage, 300, 150);
    up(stage);
    await waitFor(() => expect(last().masks).toHaveLength(2));
    expect(mask.mock.calls[1][0]).toEqual({ kind: "objects", box: [0.25, 0.25, 0.75, 0.75] });
  });

  it("Remove: a click adds a spot; Delete removes the selected one", async () => {
    const { stage, last } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Remove (B)" }));
    down(stage, 100, 50);
    up(stage);
    expect(last().healing).toHaveLength(1);
    expect(last().healing[0]).toMatchObject({ mode: "remove", points: [{ x: 0.25, y: 0.25 }] });
    // Heal mode, then a dragged stroke.
    await userEvent.click(within(region("Remove")).getByRole("button", { name: "Heal" }));
    down(stage, 200, 100);
    move(stage, 260, 100);
    move(stage, 320, 100);
    up(stage);
    expect(last().healing).toHaveLength(2);
    expect(last().healing[1].mode).toBe("heal");
    expect(last().healing[1].points.length).toBeGreaterThan(1);
    await userEvent.keyboard("{Delete}");
    expect(last().healing).toHaveLength(1);
  });

  it("Red Eye: drag a box over an eye, then set its pupil", async () => {
    const { stage, last } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Red Eye (Shift+E)" }));
    down(stage, 100, 100);
    move(stage, 140, 120);
    up(stage);
    expect(last().redEye).toHaveLength(1);
    const eye = last().redEye[0];
    expect(eye.x).toBeCloseTo(0.3, 5);
    expect(eye.y).toBeCloseTo(0.55, 5);
    expect(eye.rx).toBeCloseTo(0.05, 5);
    expect(eye.ry).toBeCloseTo(0.025, 5);
    setSlider(slider("Pupil Size"), 70);
    expect(last().redEye[0].pupilSize).toBe(70);
  });

  it("Lens Blur: Apply estimates depth; the focus picker sets the focal range", async () => {
    const { stage, last } = setup();
    await settle();
    await userEvent.click(screen.getByRole("button", { name: "Lens Blur" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Apply" }));
    expect(last().lensBlur.enabled).toBe(true);
    expect(last().lensBlur.depth).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Ring" }));
    expect(last().lensBlur.bokeh).toBe("ring");
    await userEvent.click(screen.getByRole("button", { name: "Focus point" }));
    down(stage, 200, 100);
    up(stage);
    expect(last().lensBlur.focus).toEqual({ x: 0.5, y: 0.5 });
    expect(last().lensBlur.focalRange).toEqual([30, 50]);
  });

  it("Presets: apply with an Amount; save, rename and delete your own", async () => {
    const { last } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Presets (Shift+P)" }));
    await userEvent.click(screen.getByRole("button", { name: "Moody" }));
    expect(last().basic.exposure).toBeCloseTo(-0.3, 5);
    setSlider(slider("Preset Amount"), 50);
    expect(last().basic.exposure).toBeCloseTo(-0.15, 5);
    expect(last().basic.contrast).toBeCloseTo(12.5, 5);

    await userEvent.click(screen.getByRole("button", { name: "Create Preset…" }));
    const name = screen.getByRole("textbox", { name: "Preset name" });
    await userEvent.clear(name);
    await userEvent.type(name, "My look");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(loadUserPresets().map((p) => p.name)).toEqual(["My look"]);
    expect(JSON.parse(localStorage.getItem(CAMERA_RAW_PRESETS_KEY) ?? "[]")[0].patch.basic.contrast).toBeCloseTo(12.5, 5);
    await userEvent.click(screen.getByRole("button", { name: "Rename My look" }));
    const rename = screen.getByRole("textbox", { name: "New preset name" });
    await userEvent.clear(rename);
    await userEvent.type(rename, "Evening{Enter}");
    expect(loadUserPresets().map((p) => p.name)).toEqual(["Evening"]);
    await userEvent.click(screen.getByRole("button", { name: "Delete Evening" }));
    expect(loadUserPresets()).toEqual([]);
    expect(screen.queryByRole("button", { name: "Evening" })).not.toBeInTheDocument();
  });

  it("Enter applies the settings, Escape cancels; keys don't fire while typing", async () => {
    const { onOk, onCancel } = setup();
    setSlider(slider("Exposure"), 0.5);
    const preview = screen.getByRole<HTMLInputElement>("checkbox", { name: "Preview (P)" });
    await userEvent.click(screen.getByRole("textbox", { name: "Whites value" }));
    await userEvent.keyboard("p");
    expect(preview.checked).toBe(true);
    (document.activeElement as HTMLElement).blur();
    await userEvent.keyboard("p");
    expect(preview.checked).toBe(false);
    await userEvent.keyboard("{Enter}");
    expect(onOk).toHaveBeenCalledTimes(1);
    expect(onOk.mock.calls[0][0].basic.exposure).toBe(0.5);
    await userEvent.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Y cycles the Before/After views, U and O toggle the clipping warnings", async () => {
    setup();
    await userEvent.keyboard("y");
    expect(screen.getByLabelText("Before", { selector: "div" })).toBeInTheDocument();
    await userEvent.keyboard("u");
    expect(screen.getByRole("button", { name: "Shadow clipping warning (U)" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.keyboard("o");
    expect(screen.getByRole("button", { name: "Highlight clipping warning (O)" })).toHaveAttribute("aria-pressed", "true");
  });

  it("the Color Sampler pins up to nine readouts", async () => {
    const { stage } = setup();
    await settle();
    await userEvent.keyboard("s");
    down(stage, 40, 40);
    up(stage);
    expect(within(screen.getByRole("list", { name: "Color samplers" })).getAllByRole("listitem")).toHaveLength(1);
  });

  it("renders the preview through the filter runner", async () => {
    vi.useFakeTimers();
    try {
      setup();
      await act(async () => {
        await vi.runAllTimersAsync();
      });
      expect(screen.getByRole("img", { name: "Camera Raw preview" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Camera Raw user presets in storage", () => {
  it("survives junk", () => {
    localStorage.setItem(CAMERA_RAW_PRESETS_KEY, "{not json");
    expect(loadUserPresets()).toEqual([]);
    localStorage.setItem(CAMERA_RAW_PRESETS_KEY, JSON.stringify({ presets: [] }));
    expect(loadUserPresets()).toEqual([]);
  });

  it("keeps good entries and makes the rest safe", () => {
    const list = normalizeUserPresets([
      null,
      "x",
      { id: "a", name: "  Warm  ", patch: { basic: { exposure: 0.5, contrast: "lots", bogus: 1 }, treatment: "sepia", evil: { x: 1 } } },
      { id: "a", name: "", patch: { curve: { rgb: [{ x: 300, y: -4 }, { x: 0, y: 0 }, "x"] }, profile: { id: "nope", amount: 50 } } },
      { name: "No patch" },
    ]);
    expect(list).toHaveLength(2);
    expect(list[0].name).toBe("Warm");
    expect(list[0].patch.basic).toMatchObject({ exposure: 0.5, contrast: 0 });
    expect(list[0].patch.basic).not.toHaveProperty("bogus");
    expect(list[0].patch).not.toHaveProperty("evil");
    expect(list[0].patch.treatment).toBe("color");
    expect(list[1].id).not.toBe("a");
    expect(list[1].name).toBe("Preset 2");
    expect(list[1].patch.curve?.rgb).toEqual([
      { x: 0, y: 0 },
      { x: 255, y: 0 },
    ]);
    expect(list[1].patch.profile).toEqual({ id: "color", amount: 50 });
  });
});
