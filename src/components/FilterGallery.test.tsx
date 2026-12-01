import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FilterGallerySettings } from "../types";
import { FilterGallery } from "./FilterGallery";
import { defaultFilterGallery, newGalleryEffect } from "../lib/filters/filterGallery";

const sample = () => {
  const data = new Uint8ClampedArray(60 * 40 * 4);
  for (let i = 0; i < data.length; i += 4) data.set([(i / 4) % 255, 80, 160, 255], i);
  return { width: 60, height: 40, data };
};

const setup = (settings: FilterGallerySettings = defaultFilterGallery(3), extra: Partial<Parameters<typeof FilterGallery>[0]> = {}) => {
  const onChange = vi.fn();
  const onOk = vi.fn();
  const onCancel = vi.fn();
  render(<FilterGallery settings={settings} target="A smart filter on “Logo”" sample={sample()} sampleScale={1} onChange={onChange} onOk={onOk} onCancel={onCancel} {...extra} />);
  const last = (): FilterGallerySettings => onChange.mock.calls.at(-1)?.[0] ?? settings;
  const dialog = screen.getByRole("dialog", { name: "Filter Gallery" });
  const browser = within(dialog).getByRole("navigation", { name: "Filters" });
  const panel = within(dialog).getByRole("complementary", { name: "Filter settings" });
  const stack = within(dialog).getByRole("listbox", { name: "Effect layer stack" });
  return { onChange, onOk, onCancel, last, dialog, browser, panel, stack };
};

describe("Filter Gallery workspace", () => {
  it("browses the six folders, and picking a filter shows its own settings", async () => {
    const { browser, panel, last } = setup();
    // The folder of the filter in use is open; the others fold away.
    for (const name of ["Artistic", "Brush Strokes", "Distort", "Sketch", "Stylize", "Texture"]) expect(within(browser).getByRole("region", { name })).toBeInTheDocument();
    expect(within(browser).getByRole("button", { name: "Colored Pencil" })).toHaveAttribute("aria-pressed", "true");
    expect(within(panel).getByRole("slider", { name: "Pencil Width" })).toBeInTheDocument();
    expect(within(browser).queryByRole("button", { name: "Glass" })).toBeNull();

    await userEvent.click(within(within(browser).getByRole("region", { name: "Distort" })).getByRole("button", { name: "Distort" }));
    await userEvent.click(within(browser).getByRole("button", { name: "Glass" }));
    expect(last().effects).toHaveLength(1);
    expect(last().effects[0]).toMatchObject({ filter: "glass", params: { distortion: 5, smoothness: 3, texture: "frosted", scaling: 100, invert: false } });
    // The panel follows the filter: Glass's controls, not Colored Pencil's.
    expect(within(panel).queryByRole("slider", { name: "Pencil Width" })).toBeNull();
    fireEvent.change(within(panel).getByRole("slider", { name: "Distortion" }), { target: { value: "12" } });
    await userEvent.selectOptions(within(panel).getByRole("combobox", { name: "Texture" }), "tinyLens");
    await userEvent.click(within(panel).getByRole("checkbox", { name: "Invert" }));
    expect(last().effects[0].params).toMatchObject({ distortion: 12, texture: "tinyLens", invert: true });

    // Going back to a filter brings back its last settings in this session.
    await userEvent.click(within(browser).getByRole("button", { name: "Colored Pencil" }));
    fireEvent.change(within(panel).getByRole("slider", { name: "Pencil Width" }), { target: { value: "9" } });
    await userEvent.click(within(browser).getByRole("button", { name: "Glass" }));
    expect(last().effects[0].params.distortion).toBe(12);
    await userEvent.selectOptions(within(panel).getByRole("combobox", { name: "Filter" }), "coloredPencil");
    expect(last().effects[0].params.pencilWidth).toBe(9);
  });

  it("searches filters by name, folder or what they do", async () => {
    const { browser } = setup();
    await userEvent.type(within(browser).getByRole("searchbox", { name: "Search filters" }), "glass");
    expect(within(browser).getByRole("button", { name: "Glass" })).toBeInTheDocument();
    expect(within(browser).getByRole("button", { name: "Stained Glass" })).toBeInTheDocument();
    expect(within(browser).queryByRole("button", { name: "Colored Pencil" })).toBeNull();
    await userEvent.clear(within(browser).getByRole("searchbox", { name: "Search filters" }));
    await userEvent.type(within(browser).getByRole("searchbox", { name: "Search filters" }), "zzz");
    expect(within(browser).getByText(/No filter matches/)).toBeInTheDocument();
  });

  it("stacks effect layers: Shift-click adds, New duplicates, the eye hides, arrows reorder, Delete removes", async () => {
    const { browser, panel, stack, last, dialog } = setup();
    await userEvent.click(within(within(browser).getByRole("region", { name: "Texture" })).getByRole("button", { name: "Texture" }));
    const user = userEvent.setup();
    await user.keyboard("{Shift>}");
    await user.click(within(browser).getByRole("button", { name: "Grain" }));
    await user.keyboard("{/Shift}");
    expect(last().effects.map((e) => e.filter)).toEqual(["coloredPencil", "grain"]);
    // Listed top first, the new one selected.
    expect(within(stack).getAllByRole("option").map((o) => within(o).getAllByRole("button")[1].textContent)).toEqual(["Grain", "Colored Pencil"]);
    expect(within(stack).getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");

    // Its own opacity and blend mode.
    fireEvent.change(within(panel).getByRole("slider", { name: "Opacity" }), { target: { value: "40" } });
    await userEvent.selectOptions(within(panel).getByRole("combobox", { name: "Blend mode" }), "multiply");
    expect(last().effects[1]).toMatchObject({ filter: "grain", opacity: 40, blendMode: "multiply" });

    await userEvent.click(within(dialog).getByRole("button", { name: "New effect layer" }));
    expect(last().effects.map((e) => [e.filter, e.opacity])).toEqual([
      ["coloredPencil", 100],
      ["grain", 40],
      ["grain", 40],
    ]);
    await userEvent.click(within(stack).getAllByRole("button", { name: "Hide Grain" })[0]);
    expect(last().effects[2].visible).toBe(false);
    await userEvent.click(within(stack).getByRole("button", { name: "Move Colored Pencil up" }));
    expect(last().effects.map((e) => e.filter)).toEqual(["grain", "coloredPencil", "grain"]);

    await userEvent.click(within(stack).getAllByRole("button", { name: "Colored Pencil" })[0]);
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(last().effects.map((e) => e.filter)).toEqual(["grain", "grain"]);

    // Ctrl+Z steps back, Ctrl+Shift+Z forward again.
    await userEvent.click(dialog);
    await userEvent.keyboard("{Control>}z{/Control}");
    expect(last().effects).toHaveLength(3);
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    expect(last().effects).toHaveLength(2);
  });

  it("shows the colours only for filters that draw with them, and picks greys in Grayscale mode", async () => {
    const { browser, panel, last } = setup(defaultFilterGallery(3, "#000000", "#ffffff", "watercolor"), {
      grayscale: true,
      docColors: { foreground: "#202020", background: "#e0e0e0" },
    });
    expect(within(panel).queryByRole("region", { name: "Colours" })).toBeNull();
    await userEvent.click(within(within(browser).getByRole("region", { name: "Sketch" })).getByRole("button", { name: "Sketch" }));
    await userEvent.click(within(browser).getByRole("button", { name: "Stamp" }));
    const colours = within(panel).getByRole("region", { name: "Colours" });
    fireEvent.change(within(colours).getByLabelText("Foreground swatch"), { target: { value: "#ff0000" } });
    expect(last().foreground).toBe("#4c4c4c");
    await userEvent.click(within(colours).getByRole("button", { name: "Swap" }));
    expect([last().foreground, last().background]).toEqual(["#ffffff", "#4c4c4c"]);
    await userEvent.click(within(colours).getByRole("button", { name: "Use document colours" }));
    expect([last().foreground, last().background]).toEqual(["#202020", "#e0e0e0"]);
    expect(screen.getByRole("img", { name: "Filter Gallery preview" }).style.filter).toBe("grayscale(1)");
  });

  it("compares before and after, and zooms in document pixels", async () => {
    const { dialog } = setup(undefined, { sampleScale: 0.5 });
    expect(within(dialog).queryByRole("slider", { name: "Before and after divider" })).toBeNull();
    await userEvent.click(within(dialog).getByRole("checkbox", { name: "Split view (\\)" }));
    const divider = within(dialog).getByRole("slider", { name: "Before and after divider" });
    expect(divider).toHaveAttribute("aria-valuenow", "50");
    fireEvent.keyDown(divider, { key: "ArrowRight" });
    expect(divider).toHaveAttribute("aria-valuenow", "55");
    expect(screen.getByRole("img", { name: "Filter Gallery preview" }).style.clipPath).toBe("inset(0 0 0 55%)");
    // The 60 px sample is half the document's size: 100 % shows it at 120 px.
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: "Zoom" }), "1");
    expect(screen.getByRole("img", { name: "Filter Gallery preview" }).style.width).toBe("120px");
  });

  it("OK hands back the settings, Esc cancels, and P toggles the preview", async () => {
    const s = { ...defaultFilterGallery(3), effects: [newGalleryEffect("stamp"), newGalleryEffect("grain")] };
    const { onOk, onCancel, dialog } = setup(s);
    await userEvent.keyboard("p");
    expect(within(dialog).getByRole("checkbox", { name: "Preview (P)" })).not.toBeChecked();
    await userEvent.click(within(dialog).getByRole("button", { name: "OK" }));
    expect(onOk).toHaveBeenCalledWith(s);
    await userEvent.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalled();
  });
});
