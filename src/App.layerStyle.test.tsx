import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import Label from "./components/Label";
import BlendIfSlider from "./components/BlendIfSlider";
import LayerStyleDialog from "./components/LayerStyleDialog";
import type { LayerStyleDraft } from "./components/LayerStyleDialog";
import { STORAGE_KEY } from "./lib/storage";
import { createAdjustment } from "./lib/adjustments";
import { DEFAULT_BLEND_IF_RANGE, DEFAULT_GLOBAL_LIGHT, defaultStyle } from "./lib/layerStyle";
import { STYLE_DEFAULTS_KEY } from "./lib/styleDefaults";
import { PX_PER_MM } from "./lib/units";
import type { AdjustmentElement, AppState, BlendIfRange, LabelDesign, LabelElement, LayerGroup } from "./types";

/**
 * The Layer Style dialog's Blending Options, end to end: the dialog, the
 * split-stop Blend If sliders, and how the label composites the result.
 */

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

const design = (elements: LabelElement[], groups?: LayerGroup[]): LabelDesign => ({
  id: "d1",
  name: "Seeded",
  width: 100,
  height: 50,
  unit: "mm",
  background: "#ffffff",
  border: { style: "none", width: 0, color: "#000000", radius: 0 },
  fonts: [],
  elements,
  ...(groups ? { groups } : {}),
});

const seed = (elements: LabelElement[]) =>
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, designs: [design(elements)], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } })
  );
const savedEls = () => (JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null)?.designs[0].elements ?? [];

const panels = (wrapper: Element) => Array.from(wrapper.children) as HTMLElement[];

describe("Label: blending against the backdrop", () => {
  it("leaves ordinary layers alone", () => {
    const { container } = render(<Label design={design([box("A", 0, { layerStyle: { blendMode: "multiply", fillOpacity: 50 } })])} number={1} />);
    expect(container.querySelector("[data-backdrop-blend]")).toBeNull();
  });

  it("puts the backdrop and the layer side by side under one filter", () => {
    const { container } = render(
      <Label
        design={design([box("Below", 0), box("Top", 5, { layerStyle: { blendMode: "screen", channels: { r: true, g: false, b: false } } }), box("Above", 30)])}
        number={1}
      />
    );
    const wrapper = container.querySelector("[data-backdrop-blend]") as HTMLElement;
    expect(wrapper.style.filter).toMatch(/^url\(#.+-bb-top\)$/);
    const [backdrop, layer, ...rest] = panels(wrapper);
    expect(rest).toHaveLength(0);
    // Panel 0: the paper and the layer beneath. Panel 1: the layer, a whole number of px along.
    expect(backdrop.children).toHaveLength(2);
    expect(backdrop.style.left).toBe("0px");
    expect(Number.parseFloat(layer.style.left)).toBeGreaterThan(100 * (96 / 25.4));
    expect(Number.isInteger(Number.parseFloat(layer.style.left))).toBe(true);
    // The filter does the blending, so the layer carries no CSS blend mode.
    expect((layer.firstElementChild as HTMLElement).style.mixBlendMode).toBe("");
    expect(container.querySelector(`filter[id="${wrapper.style.filter.slice(5, -1)}"] feBlend[mode="screen"]`)).not.toBeNull();
    // The layer above is outside, drawn over the result.
    expect((wrapper.nextElementSibling as HTMLElement).style.left).toBe("30mm");
  });

  it("a deep knockout adds the layer's shape and the bare paper", () => {
    const { container } = render(
      <Label design={design([box("Below", 0), box("Top", 5, { layerStyle: { knockout: "deep", fillOpacity: 0 } })])} number={1} />
    );
    const [, layer, shape, base] = panels(container.querySelector("[data-backdrop-blend]") as HTMLElement);
    // The layer is faded by its fill opacity; the shape that punches through is not.
    expect((layer.firstElementChild as HTMLElement).style.filter).toMatch(/-ls-top\)/);
    expect((shape.firstElementChild as HTMLElement).style.filter).toBe("");
    expect(base.children).toHaveLength(1);
    expect((base.firstElementChild as HTMLElement).style.backgroundColor).toBe("rgb(255, 255, 255)");
  });

  it("a shallow knockout stops below the layer's group", () => {
    const group: LayerGroup = { id: "g", name: "Group", visible: true, collapsed: false };
    const { container } = render(
      <Label
        design={design(
          [box("Under", 0), box("Inside", 5, { groupId: "g" }), box("Top", 10, { groupId: "g", layerStyle: { knockout: "shallow" } })],
          [group]
        )}
        number={1}
      />
    );
    const [backdrop, , , base] = panels(container.querySelector("[data-backdrop-blend]") as HTMLElement);
    expect(backdrop.children).toHaveLength(3); // paper, Under, Inside
    expect(base.children).toHaveLength(2); // paper, Under
    expect((base.children[1] as HTMLElement).style.left).toBe("0mm");
  });

  it("a clipped adjustment above still wraps only the layer", () => {
    const adjustment: AdjustmentElement = {
      id: "adj",
      type: "adjustment",
      name: "Invert",
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      rotation: 0,
      visible: true,
      adjustment: createAdjustment("invert"),
      clip: true,
    };
    const { container } = render(
      <Label design={design([box("Below", 0), box("Top", 5, { layerStyle: { knockout: "deep" } }), adjustment])} number={1} />
    );
    const [backdrop, layer] = panels(container.querySelector("[data-backdrop-blend]") as HTMLElement);
    expect(backdrop.querySelector("[data-adjustment]")).toBeNull();
    const clipped = layer.firstElementChild as HTMLElement;
    expect(clipped.dataset.adjustment).toBe("invert");
    expect(clipped.children).toHaveLength(1);
  });
});

describe("Blend If slider", () => {
  const setup = (value: BlendIfRange = DEFAULT_BLEND_IF_RANGE) => {
    const onChange = vi.fn();
    const view = within(render(<BlendIfSlider label="This Layer" value={value} onChange={onChange} />).container);
    const half = (tone: "shadows" | "highlights", side: "left" | "right") =>
      view.getByRole("slider", { name: `This Layer ${tone}, ${side} half` });
    return { onChange, half };
  };
  // jsdom lays nothing out, so the track counts as 255px wide: 1px per level.

  it("drags a whole stop", () => {
    const { onChange, half } = setup();
    fireEvent.pointerDown(half("shadows", "left"), { button: 0, clientX: 0 });
    fireEvent.pointerMove(window, { clientX: 40 });
    fireEvent.pointerUp(window);
    expect(onChange).toHaveBeenLastCalledWith({ black: [40, 40], white: [255, 255] });
  });

  it("Alt-drag pulls half of a stop away, whichever half was grabbed", () => {
    const { onChange, half } = setup({ black: [40, 40], white: [255, 255] });
    // Grabbing the left half and dragging right still splits: the right half goes.
    fireEvent.pointerDown(half("shadows", "left"), { button: 0, clientX: 100, altKey: true });
    fireEvent.pointerMove(window, { clientX: 130 });
    expect(onChange).toHaveBeenLastCalledWith({ black: [40, 70], white: [255, 255] });
    fireEvent.pointerUp(window);

    const hi = setup();
    fireEvent.pointerDown(hi.half("highlights", "right"), { button: 0, clientX: 300, altKey: true });
    fireEvent.pointerMove(window, { clientX: 250 });
    expect(hi.onChange).toHaveBeenLastCalledWith({ black: [0, 0], white: [205, 255] });
    fireEvent.pointerUp(window);
  });

  it("once split, each half drags on its own", () => {
    const { onChange, half } = setup({ black: [40, 90], white: [255, 255] });
    expect(screen.getByLabelText("This Layer shadows").textContent).toBe("40 / 90");
    fireEvent.pointerDown(half("shadows", "left"), { button: 0, clientX: 0 });
    fireEvent.pointerMove(window, { clientX: 10 });
    expect(onChange).toHaveBeenLastCalledWith({ black: [50, 90], white: [255, 255] });
    fireEvent.pointerUp(window);
    // Released: further movement changes nothing.
    onChange.mockClear();
    fireEvent.pointerMove(window, { clientX: 60 });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("works from the keyboard, Alt splitting", () => {
    const { onChange, half } = setup({ black: [40, 40], white: [255, 255] });
    fireEvent.keyDown(half("shadows", "right"), { key: "ArrowRight" });
    expect(onChange).toHaveBeenLastCalledWith({ black: [41, 41], white: [255, 255] });
    fireEvent.keyDown(half("shadows", "right"), { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(onChange).toHaveBeenLastCalledWith({ black: [40, 50], white: [255, 255] });
  });

  it("resets", async () => {
    const { onChange } = setup({ black: [40, 90], white: [200, 255] });
    await userEvent.click(screen.getByRole("button", { name: "Reset this layer" }));
    expect(onChange).toHaveBeenCalledWith(DEFAULT_BLEND_IF_RANGE);
  });
});

describe("Layer Style dialog", () => {
  const light = DEFAULT_GLOBAL_LIGHT;
  const open = (initial: LayerStyleDraft = { opacity: 100, layerStyle: undefined, globalLight: light }, advanced = true) => {
    const onPreview = vi.fn();
    const onApply = vi.fn();
    const onClose = vi.fn();
    render(
      <LayerStyleDialog layerName="Box A" initial={initial} advanced={advanced} inGroup={false} onPreview={onPreview} onApply={onApply} onClose={onClose} />
    );
    return { onPreview, onApply, onClose, dialog: within(screen.getByRole("dialog", { name: "Layer Style" })) };
  };

  it("edits every blending option and applies them on OK", async () => {
    const { onPreview, onApply, onClose, dialog } = open();
    await userEvent.selectOptions(dialog.getByLabelText("Blend mode"), "multiply");
    fireEvent.change(dialog.getByLabelText("Opacity"), { target: { value: "80" } });
    fireEvent.change(dialog.getByLabelText("Fill opacity"), { target: { value: "25" } });
    await userEvent.click(dialog.getByRole("checkbox", { name: "Green channel" }));
    await userEvent.selectOptions(dialog.getByLabelText(/^Knockout/), "deep");
    // Blend If on the red channel of what lies beneath, with a split shadows stop.
    await userEvent.selectOptions(dialog.getByLabelText("Channel"), "red");
    const stop = dialog.getByRole("slider", { name: "Underlying Layer shadows, right half" });
    fireEvent.pointerDown(stop, { button: 0, clientX: 0, altKey: true });
    fireEvent.pointerMove(window, { clientX: 60 });
    fireEvent.pointerUp(window);

    const expected: LayerStyleDraft = {
      globalLight: light,
      opacity: 80,
      layerStyle: {
        blendMode: "multiply",
        fillOpacity: 25,
        channels: { r: true, g: false, b: true },
        knockout: "deep",
        blendIf: { red: { underlying: { black: [0, 60], white: [255, 255] } } },
      },
    };
    // Shown on the canvas as it changes, written only on OK.
    expect(onPreview).toHaveBeenLastCalledWith(expected);
    expect(onApply).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "OK" }));
    expect(onApply).toHaveBeenCalledWith(expected);
    expect(onClose).toHaveBeenCalled();
  });

  it("Cancel and Esc apply nothing; Preview off shows the saved look", async () => {
    const { onPreview, onApply, onClose, dialog } = open({ opacity: 100, layerStyle: { knockout: "shallow" }, globalLight: light });
    await userEvent.selectOptions(dialog.getByLabelText(/^Knockout/), "none");
    expect(onPreview).toHaveBeenLastCalledWith({ opacity: 100, layerStyle: undefined, globalLight: light });
    await userEvent.click(dialog.getByRole("checkbox", { name: "Preview" }));
    expect(onPreview).toHaveBeenLastCalledWith(null);
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("keeps room for the layer styles still to come", () => {
    const { dialog } = open();
    const nav = within(dialog.getByRole("navigation", { name: "Styles" }));
    expect(nav.getByRole("button", { name: "Blending Options" })).toHaveAttribute("aria-current", "page");
    expect(nav.getByRole("button", { name: "Bevel & Emboss" })).toBeEnabled();
    for (const name of ["Stroke", "Inner Shadow", "Inner Glow"]) expect(nav.getByRole("button", { name })).toBeEnabled();
    for (const name of ["Satin", "Drop Shadow"]) {
      expect(nav.getByRole("button", { name })).toBeDisabled();
    }
  });

  it("offers adjustment layers general blending only", () => {
    const { dialog } = open(undefined, false);
    expect(dialog.getByLabelText("Blend mode")).toBeTruthy();
    expect(dialog.queryByLabelText("Fill opacity")).toBeNull();
    expect(dialog.queryByRole("slider", { name: /This Layer/ })).toBeNull();
    expect(dialog.getByRole("button", { name: "Bevel & Emboss" })).toBeDisabled();
  });
});

describe("Bevel & Emboss page", () => {
  const light = DEFAULT_GLOBAL_LIGHT;
  const open = (initial: LayerStyleDraft = { opacity: 100, layerStyle: undefined, globalLight: light }) => {
    const onPreview = vi.fn();
    const onApply = vi.fn();
    render(
      <LayerStyleDialog layerName="Box A" initial={initial} advanced inGroup={false} initialPage="bevel" onPreview={onPreview} onApply={onApply} onClose={() => {}} />
    );
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    const last = () => (onPreview.mock.calls.at(-1)?.[0] ?? null) as LayerStyleDraft | null;
    return { onApply, dialog, last, bevel: () => last()?.layerStyle?.bevel };
  };
  const set = (el: HTMLElement, value: string | number) => fireEvent.change(el, { target: { value: String(value) } });

  it("opening the page from the sidebar switches the style on, from the defaults", async () => {
    render(<LayerStyleDialog layerName="Box A" initial={{ opacity: 100, layerStyle: undefined, globalLight: light }} advanced inGroup={false} onPreview={() => {}} onApply={() => {}} onClose={() => {}} />);
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    const box = dialog.getByRole("checkbox", { name: "Bevel & Emboss on" });
    expect(box).not.toBeChecked();
    await userEvent.click(dialog.getByRole("button", { name: "Bevel & Emboss" }));
    expect(box).toBeChecked();
    expect(dialog.getByLabelText("Style")).toHaveValue("inner");
    expect(dialog.getByLabelText("Size value")).toHaveValue(5);
    // The checkbox switches it off again without leaving the page.
    await userEvent.click(box);
    expect(box).not.toBeChecked();
    expect(dialog.getByLabelText("Style")).toBeTruthy();
  });

  it("edits structure: style, depth, direction, size and soften in pixels", async () => {
    const { dialog, bevel } = open();
    await userEvent.selectOptions(dialog.getByLabelText("Style"), "Pillow Emboss");
    expect(within(dialog.getByLabelText("Style")).getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Inner Bevel",
      "Outer Bevel",
      "Emboss",
      "Pillow Emboss",
    ]);
    set(dialog.getByLabelText("Depth"), 350);
    await userEvent.click(dialog.getByRole("radio", { name: "Down" }));
    set(dialog.getByLabelText("Size"), 24);
    set(dialog.getByLabelText("Soften value"), 4);
    expect(bevel()).toMatchObject({ enabled: true, style: "pillow", depth: 350, direction: "down" });
    expect(bevel()!.size * PX_PER_MM).toBeCloseTo(24, 6);
    expect(bevel()!.soften * PX_PER_MM).toBeCloseTo(4, 6);
    // The number box and the slider show the same value, clamped to the range.
    expect(dialog.getByLabelText("Size value")).toHaveValue(24);
    set(dialog.getByLabelText("Depth value"), 5000);
    expect(bevel()!.depth).toBe(1000);
  });

  it("global light: on edits the design's light, off edits the layer's own", async () => {
    const { dialog, bevel, last } = open();
    const global = dialog.getByRole("checkbox", { name: "Use Global Light" });
    expect(global).toBeChecked();
    set(dialog.getByLabelText("Angle"), 45);
    set(dialog.getByLabelText("Altitude"), 60);
    expect(last()!.globalLight).toEqual({ angle: 45, altitude: 60 });
    expect(bevel()).toMatchObject({ useGlobalLight: true, angle: 120, altitude: 30 });
    // Off: the light stays where it was, now as this layer's own…
    await userEvent.click(global);
    expect(bevel()).toMatchObject({ useGlobalLight: false, angle: 45, altitude: 60 });
    // …and further changes leave the global light alone.
    set(dialog.getByLabelText("Angle value"), -30);
    fireEvent.keyDown(dialog.getByRole("slider", { name: "Light direction" }), { key: "ArrowUp" });
    expect(bevel()!.angle).toBe(-29);
    expect(last()!.globalLight).toEqual({ angle: 45, altitude: 60 });
  });

  it("offers twelve gloss contours, anti-aliasing and a range", async () => {
    const { dialog, bevel } = open();
    const contours = within(dialog.getByRole("radiogroup", { name: "Gloss contour" })).getAllByRole("radio");
    expect(contours).toHaveLength(12);
    expect(dialog.getByRole("radio", { name: "Linear" })).toBeChecked();
    await userEvent.click(dialog.getByRole("radio", { name: "Ring - Double" }));
    await userEvent.click(dialog.getByRole("checkbox", { name: "Anti-aliased" }));
    set(dialog.getByLabelText("Range"), 40);
    expect(bevel()).toMatchObject({ glossContour: "ringDouble", antiAliased: true, range: 40 });
    expect(dialog.getByRole("radio", { name: "Ring - Double" })).toBeChecked();
  });

  it("sets mode, colour and opacity for highlight and shadow", async () => {
    const { dialog, bevel } = open();
    await userEvent.selectOptions(dialog.getByLabelText("Highlight mode"), "overlay");
    set(dialog.getByLabelText("Highlight colour"), "#ffcc00");
    set(dialog.getByLabelText("Highlight opacity"), 40);
    await userEvent.selectOptions(dialog.getByLabelText("Shadow mode"), "normal");
    set(dialog.getByLabelText("Shadow colour"), "#112233");
    set(dialog.getByLabelText("Shadow opacity value"), 90);
    expect(bevel()).toMatchObject({
      highlightMode: "overlay",
      highlightColor: "#ffcc00",
      highlightOpacity: 40,
      shadowMode: "normal",
      shadowColor: "#112233",
      shadowOpacity: 90,
    });
  });

  it("shows the style on a sample at the right", async () => {
    const { dialog } = open();
    const swatch = dialog.getByRole("img", { name: "Style preview" });
    const before = swatch.querySelector("filter")!.innerHTML;
    expect(before).toContain("feComponentTransfer");
    await userEvent.click(dialog.getByRole("radio", { name: "Cone" }));
    expect(swatch.querySelector("filter")!.innerHTML).not.toBe(before);
    // Switched off, the sample is bare again.
    await userEvent.click(dialog.getByRole("checkbox", { name: "Bevel & Emboss on" }));
    expect(swatch.querySelector("filter")).toBeNull();
  });

  it("Make Default saves the settings; Reset to Default brings them back", async () => {
    const { dialog, bevel } = open();
    set(dialog.getByLabelText("Depth"), 420);
    await userEvent.click(dialog.getByRole("radio", { name: "Sawtooth 1" }));
    await userEvent.click(dialog.getByRole("button", { name: "Make Default" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Saved as the default.");
    expect(JSON.parse(localStorage.getItem(STYLE_DEFAULTS_KEY)!).bevel).toMatchObject({ depth: 420, glossContour: "sawtooth" });

    set(dialog.getByLabelText("Depth"), 10);
    await userEvent.click(dialog.getByRole("radio", { name: "Linear" }));
    await userEvent.click(dialog.getByRole("button", { name: "Reset to Default" }));
    expect(bevel()).toMatchObject({ depth: 420, glossContour: "sawtooth", enabled: true });
    expect(dialog.getByLabelText("Depth value")).toHaveValue(420);

    // The built-in settings are one click away, and become the default again.
    await userEvent.click(dialog.getByRole("button", { name: "Factory settings" }));
    expect(bevel()).toEqual(defaultStyle("bevel"));
    await userEvent.click(dialog.getByRole("button", { name: "Reset to Default" }));
    expect(bevel()).toEqual(defaultStyle("bevel"));
  });

  it("a new bevel on another layer starts from the saved default", async () => {
    localStorage.setItem(STYLE_DEFAULTS_KEY, JSON.stringify({ bevel: { ...defaultStyle("bevel"), style: "emboss", depth: 300, highlightColor: "nope" } }));
    const { dialog } = open();
    expect(dialog.getByLabelText("Style")).toHaveValue("emboss");
    expect(dialog.getByLabelText("Depth value")).toHaveValue(300);
    // Anything unsafe in the stored default is replaced, not trusted.
    expect(dialog.getByLabelText("Highlight colour")).toHaveValue("#ffffff");
  });
});

describe("Inner Shadow and Inner Glow pages", () => {
  const light = DEFAULT_GLOBAL_LIGHT;
  const open = (initialPage: "innerShadow" | "innerGlow", initial: LayerStyleDraft = { opacity: 100, layerStyle: undefined, globalLight: light }) => {
    const onPreview = vi.fn();
    render(
      <LayerStyleDialog layerName="Box A" initial={initial} advanced inGroup={false} initialPage={initialPage} onPreview={onPreview} onApply={() => {}} onClose={() => {}} />
    );
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    const last = () => (onPreview.mock.calls.at(-1)?.[0] ?? null) as LayerStyleDraft | null;
    return { dialog, last };
  };
  const set = (el: HTMLElement, value: string | number) => fireEvent.change(el, { target: { value: String(value) } });

  it("opening Inner Shadow switches it on from Photoshop's defaults", () => {
    const { dialog, last } = open("innerShadow");
    expect(dialog.getByRole("checkbox", { name: "Inner Shadow on" })).toBeChecked();
    expect(last()!.layerStyle!.innerShadow).toEqual(defaultStyle("innerShadow"));
    expect(dialog.getByLabelText("Blend mode")).toHaveValue("multiply");
    expect(dialog.getByLabelText("Distance value")).toHaveValue(5);
    expect(dialog.getByLabelText("Size value")).toHaveValue(5);
    expect(dialog.getByRole("checkbox", { name: "Use Global Light" })).toBeChecked();
  });

  it("edits every Inner Shadow setting", async () => {
    const { dialog, last } = open("innerShadow");
    await userEvent.selectOptions(dialog.getByLabelText("Blend mode"), "overlay");
    set(dialog.getByLabelText("Shadow colour"), "#336699");
    set(dialog.getByLabelText("Opacity"), 40);
    set(dialog.getByLabelText("Distance"), 12);
    set(dialog.getByLabelText("Choke value"), 30);
    set(dialog.getByLabelText("Size"), 20);
    set(dialog.getByLabelText("Noise"), 25);
    await userEvent.click(dialog.getByRole("radio", { name: "Cone" }));
    await userEvent.click(dialog.getByRole("checkbox", { name: "Anti-aliased" }));
    const sh = last()!.layerStyle!.innerShadow!;
    expect(sh).toMatchObject({ enabled: true, blendMode: "overlay", color: "#336699", opacity: 40, spread: 30, noise: 25, contour: "cone", antiAliased: true });
    expect(sh.distance * PX_PER_MM).toBeCloseTo(12, 6);
    expect(sh.size * PX_PER_MM).toBeCloseTo(20, 6);
    expect(within(dialog.getByRole("radiogroup", { name: "Contour" })).getAllByRole("radio")).toHaveLength(12);
  });

  it("the angle follows the global light, or the shadow's own once that is off", async () => {
    const { dialog, last } = open("innerShadow");
    set(dialog.getByLabelText("Angle"), 45);
    expect(last()!.globalLight.angle).toBe(45);
    expect(last()!.layerStyle!.innerShadow!.angle).toBe(120);
    await userEvent.click(dialog.getByRole("checkbox", { name: "Use Global Light" }));
    expect(last()!.layerStyle!.innerShadow).toMatchObject({ useGlobalLight: false, angle: 45 });
    fireEvent.keyDown(dialog.getByRole("slider", { name: "Light direction" }), { key: "ArrowUp" });
    expect(last()!.layerStyle!.innerShadow!.angle).toBe(46);
    expect(last()!.globalLight.angle).toBe(45);
  });

  it("edits every Inner Glow setting, Softer or Precise", async () => {
    const { dialog, last } = open("innerGlow");
    expect(dialog.getByRole("checkbox", { name: "Inner Glow on" })).toBeChecked();
    expect(dialog.getByLabelText("Technique")).toHaveValue("softer");
    expect(within(dialog.getByLabelText("Technique")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Softer", "Precise"]);
    await userEvent.selectOptions(dialog.getByLabelText("Technique"), "Precise");
    await userEvent.selectOptions(dialog.getByLabelText("Blend mode"), "normal");
    set(dialog.getByLabelText("Glow colour"), "#00ff88");
    set(dialog.getByLabelText("Opacity value"), 60);
    set(dialog.getByLabelText("Noise"), 10);
    await userEvent.click(dialog.getByRole("radio", { name: "Center" }));
    set(dialog.getByLabelText("Choke"), 50);
    set(dialog.getByLabelText("Size value"), 18);
    await userEvent.click(dialog.getByRole("radio", { name: "Gaussian" }));
    await userEvent.click(dialog.getByRole("checkbox", { name: "Anti-aliased" }));
    const g = last()!.layerStyle!.innerGlow!;
    expect(g).toMatchObject({
      enabled: true,
      technique: "precise",
      blendMode: "normal",
      color: "#00ff88",
      opacity: 60,
      noise: 10,
      source: "center",
      spread: 50,
      contour: "gaussian",
      antiAliased: true,
    });
    expect(g.size * PX_PER_MM).toBeCloseTo(18, 6);
  });

  it("shows on the sample, and Preview off shows the saved look", async () => {
    const onPreview = vi.fn();
    render(
      <LayerStyleDialog
        layerName="Box A"
        initial={{ opacity: 100, layerStyle: undefined, globalLight: light }}
        advanced
        inGroup={false}
        initialPage="innerGlow"
        onPreview={onPreview}
        onApply={() => {}}
        onClose={() => {}}
      />
    );
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    const swatch = dialog.getByRole("img", { name: "Style preview" });
    const before = swatch.querySelector("filter")!.innerHTML;
    await userEvent.selectOptions(dialog.getByLabelText("Technique"), "precise");
    expect(swatch.querySelector("filter")!.innerHTML).not.toBe(before);
    expect(swatch.querySelector("filter")!.innerHTML).toContain("feMorphology");
    await userEvent.click(dialog.getByRole("checkbox", { name: "Preview" }));
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it("Make Default and Reset to Default, for each style on its own", async () => {
    const { dialog, last } = open("innerShadow");
    set(dialog.getByLabelText("Noise"), 33);
    await userEvent.click(dialog.getByRole("button", { name: "Make Default" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Saved as the default.");
    expect(JSON.parse(localStorage.getItem(STYLE_DEFAULTS_KEY)!).innerShadow).toMatchObject({ noise: 33 });
    set(dialog.getByLabelText("Noise"), 0);
    await userEvent.click(dialog.getByRole("button", { name: "Reset to Default" }));
    expect(last()!.layerStyle!.innerShadow!.noise).toBe(33);

    // Inner Glow keeps its own default.
    await userEvent.click(dialog.getByRole("button", { name: "Inner Glow" }));
    await userEvent.selectOptions(dialog.getByLabelText("Technique"), "precise");
    await userEvent.click(dialog.getByRole("button", { name: "Make Default" }));
    await userEvent.selectOptions(dialog.getByLabelText("Technique"), "softer");
    await userEvent.click(dialog.getByRole("button", { name: "Reset to Default" }));
    expect(last()!.layerStyle!.innerGlow!.technique).toBe("precise");
    await userEvent.click(dialog.getByRole("button", { name: "Factory settings" }));
    expect(last()!.layerStyle!.innerGlow).toEqual(defaultStyle("innerGlow"));
    expect(JSON.parse(localStorage.getItem(STYLE_DEFAULTS_KEY)!).innerShadow).toMatchObject({ noise: 33 });
  });

  it("the Properties panel sends both to the dialog", async () => {
    seed([box("Box A", 0)]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Select Box A" }));
    await userEvent.click(screen.getByRole("tab", { name: "Blending" }));
    await userEvent.click(screen.getByRole("button", { name: "Inner Shadow" }));
    expect(screen.getByRole("button", { name: "Inner Shadow settings…" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Inner Glow" }));
    await userEvent.click(screen.getByRole("button", { name: "Inner Glow settings…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    expect(dialog.getByRole("button", { name: "Inner Glow" })).toHaveAttribute("aria-current", "page");
    await userEvent.selectOptions(dialog.getByLabelText("Technique"), "precise");
    await userEvent.click(dialog.getByRole("button", { name: "OK" }));
    await waitFor(() => expect(savedEls()[0].layerStyle?.innerGlow).toMatchObject({ enabled: true, technique: "precise" }));
  });
});

describe("Blending options in the editor", () => {
  it("opens from the Layer menu, previews, and saves on OK as one undo step", async () => {
    seed([box("Box A", 0), box("Box B", 5)]);
    const { container } = render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Select Box B" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Layer" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Blending options…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));

    await userEvent.click(dialog.getByRole("checkbox", { name: "Red channel" }));
    await userEvent.selectOptions(dialog.getByLabelText(/^Knockout/), "deep");
    // The canvas shows it straight away; nothing is saved yet.
    await waitFor(() => expect(container.querySelector("[data-backdrop-blend]")).not.toBeNull());
    expect(savedEls()[1].layerStyle).toBeUndefined();

    await userEvent.click(dialog.getByRole("button", { name: "OK" }));
    await waitFor(() => expect(savedEls()[1].layerStyle).toEqual({ channels: { r: false, g: true, b: true }, knockout: "deep" }));
    expect(screen.queryByRole("dialog", { name: "Layer Style" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(savedEls()[1].layerStyle).toBeUndefined());
  });

  it("adds a bevel, moves the global light, and undoes both in one step", async () => {
    seed([box("Box A", 0)]);
    const { container } = render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Select Box A" }));
    await userEvent.click(screen.getByRole("button", { name: "Blending options (layer style)" }));
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    await userEvent.click(dialog.getByRole("button", { name: "Bevel & Emboss" }));
    fireEvent.change(dialog.getByLabelText("Angle"), { target: { value: "30" } });
    // Previewed on the canvas straight away.
    await waitFor(() => expect(container.querySelector('filter[id$="-ls-boxa"] feComponentTransfer')).not.toBeNull());
    await userEvent.click(dialog.getByRole("button", { name: "OK" }));
    await waitFor(() => expect(savedEls()[0].layerStyle?.bevel).toMatchObject({ enabled: true, useGlobalLight: true }));
    const savedDesign = () => (JSON.parse(localStorage.getItem(STORAGE_KEY)!) as AppState).designs[0];
    expect(savedDesign().globalLight).toEqual({ angle: 30, altitude: 30 });
    // The Layers panel shows the fx badge.
    expect(within(screen.getByRole("list", { name: "Layers" })).getByText("has layer styles")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(savedEls()[0].layerStyle).toBeUndefined());
    expect(savedDesign().globalLight).toBeUndefined();
  });

  it("the Properties panel sends Bevel & Emboss to the dialog", async () => {
    seed([box("Box A", 0, { layerStyle: { bevel: defaultStyle("bevel") } })]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Select Box A" }));
    await userEvent.click(screen.getByRole("tab", { name: "Blending" }));
    await userEvent.click(screen.getByRole("button", { name: "Bevel & Emboss" }));
    await userEvent.click(screen.getByRole("button", { name: "Bevel & Emboss settings…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    expect(dialog.getByRole("button", { name: "Bevel & Emboss" })).toHaveAttribute("aria-current", "page");
    expect(dialog.getByLabelText("Depth value")).toHaveValue(100);
  });

  it("Cancel leaves the layer as it was", async () => {
    seed([box("Box A", 0)]);
    const { container } = render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Select Box A" }));
    await userEvent.click(screen.getByRole("button", { name: "Blending options (layer style)" }));
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    await userEvent.selectOptions(dialog.getByLabelText(/^Knockout/), "shallow");
    await waitFor(() => expect(container.querySelector("[data-backdrop-blend]")).not.toBeNull());
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(container.querySelector("[data-backdrop-blend]")).toBeNull());
    expect(savedEls()[0].layerStyle).toBeUndefined();
  });
});

describe("Stroke page", () => {
  const light = DEFAULT_GLOBAL_LIGHT;
  const open = (initial: LayerStyleDraft = { opacity: 100, layerStyle: undefined, globalLight: light }) => {
    const onPreview = vi.fn();
    const onApply = vi.fn();
    render(
      <LayerStyleDialog layerName="Box A" initial={initial} advanced inGroup={false} initialPage="stroke" onPreview={onPreview} onApply={onApply} onClose={() => {}} />
    );
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    const last = () => (onPreview.mock.calls.at(-1)?.[0] ?? null) as LayerStyleDraft | null;
    const strokes = () => last()?.layerStyle?.strokes ?? [];
    const rows = () => within(dialog.getByRole("listbox", { name: "Strokes" })).getAllByRole("option");
    return { onApply, dialog, strokes, rows };
  };
  const set = (el: HTMLElement, value: string | number) => fireEvent.change(el, { target: { value: String(value) } });
  const colored = (...colors: string[]) => colors.map((color) => ({ ...defaultStyle("stroke"), color }));
  const colors = (strokes: { color: string }[]) => strokes.map((s) => s.color);

  it("opens with one stroke from the defaults and edits size, position, mode and opacity", async () => {
    const { dialog, strokes } = open();
    expect(dialog.getByRole("checkbox", { name: "Stroke on" })).toBeChecked();
    expect(strokes()).toEqual([defaultStyle("stroke")]);
    expect(dialog.getByLabelText("Size value")).toHaveValue(3);
    set(dialog.getByLabelText("Size"), 12);
    await userEvent.selectOptions(dialog.getByLabelText("Position"), "Center");
    await userEvent.selectOptions(dialog.getByLabelText("Blend mode"), "multiply");
    set(dialog.getByLabelText("Opacity value"), 40);
    expect(strokes()[0]).toMatchObject({ position: "center", blendMode: "multiply", opacity: 40 });
    expect(strokes()[0].size * PX_PER_MM).toBeCloseTo(12, 6);
  });

  it("fills with a colour or a gradient", async () => {
    const { dialog, strokes } = open();
    set(dialog.getByLabelText("Stroke colour"), "#3366ff");
    expect(strokes()[0].color).toBe("#3366ff");
    await userEvent.selectOptions(dialog.getByLabelText("Fill type"), "gradient");
    expect(dialog.queryByLabelText("Stroke colour")).toBeNull();
    await userEvent.selectOptions(dialog.getByLabelText("Style"), "reflected");
    set(dialog.getByLabelText("Angle value"), -45);
    await userEvent.click(dialog.getByRole("checkbox", { name: "Reverse" }));
    expect(strokes()[0]).toMatchObject({ fill: "gradient", style: "reflected", angle: -45, reverse: true });
    // The preview sample is painted with it.
    expect(dialog.getByRole("img", { name: "Style preview" }).querySelector("feImage")).not.toBeNull();
  });

  it("adds strokes on top, from the page or the sidebar", async () => {
    const { dialog, strokes, rows } = open();
    await userEvent.click(dialog.getByRole("button", { name: "Add a stroke" }));
    await userEvent.click(dialog.getByRole("button", { name: "Add stroke" }));
    expect(strokes()).toHaveLength(3);
    expect(rows()).toHaveLength(3);
    // The new one is selected and on top.
    expect(rows()[0]).toHaveAttribute("aria-selected", "true");
    expect(rows()[1]).toHaveAttribute("aria-selected", "false");
    // Each stroke switches on and off by itself.
    await userEvent.click(dialog.getByRole("checkbox", { name: "Stroke 2 on" }));
    expect(strokes().map((s) => s.enabled)).toEqual([true, false, true]);
    // The sidebar's checkbox switches them all.
    await userEvent.click(dialog.getByRole("checkbox", { name: "Stroke on" }));
    expect(strokes().map((s) => s.enabled)).toEqual([false, false, false]);
  });

  it("reorders several selected strokes with the buttons and the keyboard", async () => {
    const { dialog, strokes, rows } = open({ opacity: 100, layerStyle: { strokes: colored("#aaaaaa", "#bbbbbb", "#cccccc", "#dddddd") }, globalLight: light });
    const user = userEvent.setup();
    await user.click(rows()[1]);
    await user.keyboard("{Control>}");
    await user.click(rows()[3]);
    await user.keyboard("{/Control}");
    expect(rows().filter((r) => r.getAttribute("aria-selected") === "true")).toHaveLength(2);
    expect(dialog.getByRole("note")).toHaveTextContent("all 2 selected strokes");

    await userEvent.click(dialog.getByRole("button", { name: "Bring forward" }));
    expect(colors(strokes())).toEqual(["#bbbbbb", "#aaaaaa", "#dddddd", "#cccccc"]);
    expect(dialog.getByRole("button", { name: "Bring to front" })).toBeEnabled();
    await userEvent.click(dialog.getByRole("button", { name: "Bring to front" }));
    expect(colors(strokes())).toEqual(["#bbbbbb", "#dddddd", "#aaaaaa", "#cccccc"]);
    expect(dialog.getByRole("button", { name: "Bring forward" })).toBeDisabled();
    await userEvent.click(dialog.getByRole("button", { name: "Send to back" }));
    expect(colors(strokes())).toEqual(["#aaaaaa", "#cccccc", "#bbbbbb", "#dddddd"]);

    // Ctrl+↑ moves the selection up a step, Ctrl+Shift+↑ to the top.
    const list = dialog.getByRole("listbox", { name: "Strokes" });
    fireEvent.keyDown(list, { key: "ArrowUp", ctrlKey: true });
    expect(colors(strokes())).toEqual(["#aaaaaa", "#bbbbbb", "#dddddd", "#cccccc"]);
    fireEvent.keyDown(list, { key: "ArrowUp", ctrlKey: true, shiftKey: true });
    expect(colors(strokes())).toEqual(["#bbbbbb", "#dddddd", "#aaaaaa", "#cccccc"]);
  });

  it("edits every selected stroke at once, and only what changed", async () => {
    const strokes0 = colored("#aaaaaa", "#bbbbbb", "#cccccc").map((s, i) => ({ ...s, opacity: 10 * (i + 1) }));
    const { dialog, strokes, rows } = open({ opacity: 100, layerStyle: { strokes: strokes0 }, globalLight: light });
    const user = userEvent.setup();
    await user.click(rows()[0]);
    await user.keyboard("{Shift>}");
    await user.click(rows()[1]);
    await user.keyboard("{/Shift}");
    await userEvent.selectOptions(dialog.getByLabelText("Position"), "Inside");
    expect(strokes().map((s) => s.position)).toEqual(["inside", "inside", "outside"]);
    expect(strokes().map((s) => s.opacity)).toEqual([10, 20, 30]);
    // Duplicate and delete work on the selection too.
    await userEvent.click(dialog.getByRole("button", { name: "Duplicate selected strokes" }));
    expect(colors(strokes())).toEqual(["#aaaaaa", "#aaaaaa", "#bbbbbb", "#bbbbbb", "#cccccc"]);
    await userEvent.click(dialog.getByRole("button", { name: "Delete selected strokes" }));
    expect(colors(strokes())).toEqual(["#aaaaaa", "#bbbbbb", "#cccccc"]);
  });

  it("drags a selection of strokes to a new place", () => {
    const { strokes, rows } = open({ opacity: 100, layerStyle: { strokes: colored("#aaaaaa", "#bbbbbb", "#cccccc", "#dddddd") }, globalLight: light });
    fireEvent.click(rows()[0]);
    fireEvent.click(rows()[1], { ctrlKey: true });
    // Drag them onto the top half of the last row: they land just above it.
    fireEvent.dragStart(rows()[1]);
    fireEvent.dragOver(rows()[3], { clientY: 0 });
    fireEvent.drop(rows()[3]);
    expect(colors(strokes())).toEqual(["#cccccc", "#aaaaaa", "#bbbbbb", "#dddddd"]);
    expect(rows().map((r) => r.getAttribute("aria-selected"))).toEqual(["false", "true", "true", "false"]);
    // A row outside the selection drags alone.
    fireEvent.dragStart(rows()[3]);
    fireEvent.dragOver(rows()[0], { clientY: 0 });
    fireEvent.drop(rows()[0]);
    expect(colors(strokes())).toEqual(["#dddddd", "#cccccc", "#aaaaaa", "#bbbbbb"]);
  });

  it("Make Default, Reset to Default and Factory settings", async () => {
    localStorage.removeItem(STYLE_DEFAULTS_KEY);
    const { dialog, strokes } = open();
    set(dialog.getByLabelText("Size value"), 9);
    await userEvent.selectOptions(dialog.getByLabelText("Fill type"), "gradient");
    await userEvent.click(dialog.getByRole("button", { name: "Make Default" }));
    expect(dialog.getByRole("status")).toHaveTextContent("Saved as the default.");
    expect(JSON.parse(localStorage.getItem(STYLE_DEFAULTS_KEY)!).stroke).toMatchObject({ fill: "gradient" });

    // A new stroke starts from it.
    await userEvent.click(dialog.getByRole("button", { name: "Add a stroke" }));
    expect(strokes()[0].fill).toBe("gradient");
    expect(strokes()[0].size * PX_PER_MM).toBeCloseTo(9, 6);

    await userEvent.selectOptions(dialog.getByLabelText("Fill type"), "color");
    await userEvent.selectOptions(dialog.getByLabelText("Position"), "Inside");
    await userEvent.click(dialog.getByRole("button", { name: "Reset to Default" }));
    expect(strokes()[0]).toMatchObject({ fill: "gradient", position: "outside", enabled: true });

    await userEvent.click(dialog.getByRole("button", { name: "Factory settings" }));
    expect(strokes()[0]).toEqual(defaultStyle("stroke"));
  });

  it("saves, applies and deletes named presets", async () => {
    localStorage.removeItem("label-number-generator:stroke-presets");
    const { dialog, strokes } = open();
    set(dialog.getByLabelText("Stroke colour"), "#ff8800");
    set(dialog.getByLabelText("Size value"), 7);
    await userEvent.type(dialog.getByLabelText("Preset name"), "Orange{Enter}");
    // Enter saves the preset, rather than closing the dialog.
    expect(screen.getByRole("dialog", { name: "Layer Style" })).toBeTruthy();
    expect(dialog.getByRole("status")).toHaveTextContent('Saved "Orange".');

    await userEvent.click(dialog.getByRole("button", { name: "Factory settings" }));
    expect(strokes()[0].color).toBe("#000000");
    await userEvent.selectOptions(dialog.getByLabelText("Stroke preset"), "Orange");
    await userEvent.click(dialog.getByRole("button", { name: "Apply" }));
    expect(strokes()[0]).toMatchObject({ color: "#ff8800", enabled: true });
    expect(strokes()[0].size * PX_PER_MM).toBeCloseTo(7, 6);

    await userEvent.click(dialog.getByRole("button", { name: "Delete preset" }));
    expect(within(dialog.getByLabelText("Stroke preset")).getAllByRole("option")).toHaveLength(1);
  });
});

describe("Strokes in the editor", () => {
  it("adds two strokes through the dialog and saves them in order on OK", async () => {
    seed([box("Box A", 0)]);
    const { container } = render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Select Box A" }));
    await userEvent.click(screen.getByRole("tab", { name: "Blending" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Stroke on" }));
    await userEvent.click(screen.getByRole("button", { name: "Stroke settings…" }));
    const dialog = within(screen.getByRole("dialog", { name: "Layer Style" }));
    expect(dialog.getByRole("button", { name: "Stroke" })).toHaveAttribute("aria-current", "page");
    await userEvent.click(dialog.getByRole("button", { name: "Add a stroke" }));
    fireEvent.change(dialog.getByLabelText("Stroke colour"), { target: { value: "#ff0000" } });
    await waitFor(() => expect(container.querySelector('filter[id$="-ls-boxa"] feMorphology')).not.toBeNull());
    await userEvent.click(dialog.getByRole("button", { name: "OK" }));
    await waitFor(() => expect(savedEls()[0].layerStyle?.strokes?.map((s) => s.color)).toEqual(["#ff0000", "#000000"]));
  });
});
