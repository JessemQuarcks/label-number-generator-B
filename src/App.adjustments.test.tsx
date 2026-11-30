import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import Label from "./components/Label";
import { STORAGE_KEY } from "./lib/storage";
import { createAdjustment } from "./lib/adjustments";
import { defaultStyle } from "./lib/layerStyle";
import type { AdjustmentElement, AppState, LabelDesign, LabelElement } from "./types";

/**
 * Fill and adjustment layers, blend modes and layer styles, end to end.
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

const adjustment = (kind: AdjustmentElement["adjustment"]["kind"], extra: Partial<AdjustmentElement> = {}): AdjustmentElement => ({
  id: `adj-${kind}`,
  type: "adjustment",
  name: kind,
  x: 0,
  y: 0,
  width: 100,
  height: 50,
  rotation: 0,
  visible: true,
  adjustment: createAdjustment(kind),
  ...extra,
});

const design = (elements: LabelElement[]): LabelDesign => ({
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

const seed = (elements: LabelElement[]) =>
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, designs: [design(elements)], activeId: "d1", print: { startNumber: 1, count: 1, gap: 4 } })
  );

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState | null;
const savedEls = () => saved()?.designs[0].elements ?? [];

describe("Label rendering", () => {
  it("wraps every layer beneath an adjustment in its filter, and none above", () => {
    const { container } = render(
      <Label design={design([box("Below", 0), adjustment("invert"), box("Above", 20)])} number={1} />
    );
    const wrapper = container.querySelector('[data-adjustment="invert"]') as HTMLElement;
    expect(wrapper).not.toBeNull();
    expect(wrapper.style.filter).toMatch(/^url\(#.+-adj-adj-invert\)$/);
    // The paper and the box beneath are inside; the box above is outside.
    expect(wrapper.children).toHaveLength(2);
    expect(wrapper.nextElementSibling).not.toBeNull();
    const id = wrapper.style.filter.slice(5, -1);
    expect(container.querySelector(`filter[id="${id}"]`)).not.toBeNull();
  });

  it("a clipped adjustment wraps only the layer directly beneath", () => {
    const { container } = render(
      <Label
        design={design([box("Bottom", 0), box("Middle", 20), adjustment("invert", { clip: true })])}
        number={1}
      />
    );
    const wrapper = container.querySelector('[data-adjustment="invert"]') as HTMLElement;
    expect(wrapper.children).toHaveLength(1);
    expect((wrapper.children[0] as HTMLElement).style.left).toBe("20mm");
  });

  it("hidden adjustment layers do nothing", () => {
    const { container } = render(<Label design={design([box("A", 0), adjustment("invert", { visible: false })])} number={1} />);
    expect(container.querySelector("[data-adjustment]")).toBeNull();
  });

  it("applies blend modes and layer-style filters to layers", () => {
    const { container } = render(
      <Label
        design={design([
          box("Blended", 0, { layerStyle: { blendMode: "multiply" } }),
          box("Styled", 20, { layerStyle: { dropShadow: defaultStyle("dropShadow") } }),
        ])}
        number={1}
      />
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.style.isolation).toBe("isolate");
    const [blended, shadow, styled] = Array.from(root.querySelectorAll<HTMLElement>(":scope > div"));
    expect(blended.style.mixBlendMode).toBe("multiply");
    // The drop shadow is a copy of the layer beneath it, blended in its own mode.
    expect(shadow.style.filter).toMatch(/url\(#.+-fx-dropShadow-styled\)/);
    expect(shadow.style.mixBlendMode).toBe("multiply");
    expect(styled.style.filter).toBe("");
    expect(container.querySelector("filter feGaussianBlur")).not.toBeNull();
  });

  it("fill layers paint their box", () => {
    const { container } = render(
      <Label design={design([adjustment("solidColor", { adjustment: { kind: "solidColor", color: "#00ff00" } })])} number={1} />
    );
    const fill = container.querySelector("[data-fill-layer]") as HTMLElement;
    expect(fill.style.backgroundColor).toBe("rgb(0, 255, 0)");
  });
});

describe("Fill and adjustment layers in the editor", () => {
  it("adds an adjustment layer from the Layer menu and edits it", async () => {
    seed([box("Box A", 0)]);
    render(<App />);
    await userEvent.click(screen.getByRole("menuitem", { name: "Layer" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "New adjustment layer" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Hue/Saturation…" }));

    await waitFor(() => expect(savedEls().map((e) => e.name)).toEqual(["Box A", "Hue/Saturation"]));
    // Properties opens on the adjustment's own settings.
    expect(screen.getByRole("tab", { name: "Adjust", selected: true })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Hue"), { target: { value: "45" } });
    await waitFor(() => {
      const el = savedEls()[1] as AdjustmentElement;
      expect(el.adjustment).toMatchObject({ kind: "hueSaturation", hue: 45 });
    });
  });

  it("adds a fill layer from the Layers panel button", async () => {
    seed([box("Box A", 0)]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "New fill or adjustment layer" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Gradient…" }));
    await waitFor(() => expect(savedEls()[1]).toMatchObject({ type: "adjustment", name: "Gradient" }));
    expect(screen.getByLabelText("Gradient preset")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Colour stop 1 at 0%/ })).toBeTruthy();
  });

  it("sets a blend mode and a stroke style from the Blending tab", async () => {
    seed([box("Box A", 0)]);
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Select Box A" }));
    await userEvent.click(screen.getByRole("tab", { name: "Blending" }));
    await userEvent.selectOptions(screen.getByLabelText("Blend mode"), "screen");
    await userEvent.click(screen.getByRole("checkbox", { name: "Stroke on" }));
    await waitFor(() => {
      const el = savedEls()[0];
      expect(el.layerStyle?.blendMode).toBe("screen");
      expect(el.layerStyle?.strokes?.[0]?.enabled).toBe(true);
    });
    // The Layers panel shows the mode and the fx badge.
    const list = screen.getByRole("list", { name: "Layers" });
    expect(within(list).getByText("Screen")).toBeTruthy();
    expect(within(list).getByText("has layer styles")).toBeTruthy();
  });
});
