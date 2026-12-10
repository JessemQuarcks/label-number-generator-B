import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import LayerStyleDialog from "./components/LayerStyleDialog";
import { GradientEditor } from "./components/GradientEditor";
import { addPreset, getLibrary, presetsOf } from "./lib/presets/library";
import { DEFAULT_GLOBAL_LIGHT, defaultStyle } from "./lib/layerStyle";

/**
 * The preset library across the editor: opening it from the Edit menu, and
 * saving and using brushes, gradients and layer styles where they're made.
 */

vi.setConfig({ testTimeout: 30_000 });

const entry = async (name: string) => {
  const matches = () => Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).filter((e) => (e.textContent ?? "").startsWith(name));
  await waitFor(() => expect(matches().length).toBeGreaterThan(0));
  return matches().at(-1)!;
};

describe("the preset library in the editor", () => {
  it("opens from the Edit menu", async () => {
    addPreset("gradient", "Dusk", { stops: [{ offset: 0, color: "#110033" }, { offset: 1, color: "#ff8800" }] });
    render(<App />);
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));
    await userEvent.click(await entry("Preset library…"));
    const dialog = await screen.findByRole("dialog", { name: "Preset library" });
    expect(within(dialog).getByRole("listitem", { name: "Dusk" })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog", { name: "Preset library" })).toBeNull();
  });

  it("saves the brush as a preset, offers it with the built-in ones, and survives a reload", async () => {
    const { unmount } = render(<App />);
    await userEvent.keyboard("b");
    const bar = screen.getByRole("toolbar", { name: "Brush tool options" });
    await userEvent.click(within(bar).getByRole("button", { name: "Brush settings…" }));
    await userEvent.click(await screen.findByRole("button", { name: "Save brush as preset…" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Preset name" }), "My inker{Enter}");
    expect(screen.getByText("Saved “My inker” to the preset library.")).toBeInTheDocument();
    expect(presetsOf(getLibrary(), "brush").map((p) => p.name)).toEqual(["My inker"]);
    // A second one of the same name isn't saved over it without asking.
    await userEvent.click(screen.getByRole("button", { name: "Save brush as preset…" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Preset name" }), "my inker{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent("There is already a brush preset called “My inker”.");
    await userEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Replace it" }));
    expect(presetsOf(getLibrary(), "brush")).toHaveLength(1);

    unmount();
    render(<App />);
    await userEvent.keyboard("b");
    await userEvent.click(within(screen.getByRole("toolbar", { name: "Brush tool options" })).getByRole("button", { name: /Presets/ }));
    const menu = screen.getByRole("menu", { name: "Brush presets" });
    expect(within(menu).getByRole("menuitem", { name: "Hard round" })).toBeInTheDocument();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "my inker" }));
    expect(screen.queryByRole("menu", { name: "Brush presets" })).toBeNull();
  });
});

describe("saving presets where they're made", () => {
  it("gradient editor: saves the gradient and offers it among the presets", async () => {
    const onChange = vi.fn();
    const { rerender } = render(<GradientEditor gradient={{ stops: [{ offset: 0, color: "#123456" }, { offset: 1, color: "#fedcba" }] }} onChange={onChange} />);
    await userEvent.click(screen.getByRole("button", { name: "Save gradient as preset…" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Preset name" }), "Brand fade{Enter}");
    expect(screen.getByRole("status")).toHaveTextContent("Saved “Brand fade” to the preset library.");
    rerender(<GradientEditor gradient={{ stops: [{ offset: 0, color: "#000000" }, { offset: 1, color: "#ffffff" }] }} onChange={onChange} />);
    await userEvent.selectOptions(screen.getByLabelText("Gradient preset"), "★ Brand fade");
    expect(onChange).toHaveBeenLastCalledWith({ stops: [{ offset: 0, color: "#123456" }, { offset: 1, color: "#fedcba" }] });
  });

  it("Layer Style: saves the whole style and applies a saved one to another layer", async () => {
    const draft = { opacity: 100, layerStyle: undefined, globalLight: DEFAULT_GLOBAL_LIGHT };
    const onApply = vi.fn();
    const props = { layerName: "Box", advanced: true, inGroup: false, onPreview: vi.fn(), onApply, onClose: vi.fn() };
    const first = render(<LayerStyleDialog {...props} initial={{ ...draft, layerStyle: { dropShadow: { ...defaultStyle("dropShadow"), distance: 7 } } }} />);
    await userEvent.click(screen.getByRole("button", { name: "Save style…" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Preset name" }), "Lifted{Enter}");
    // Enter named the preset; it didn't press the dialog's OK.
    expect(onApply).not.toHaveBeenCalled();
    expect(presetsOf(getLibrary(), "layerStyle").map((p) => p.name)).toEqual(["Lifted"]);
    first.unmount();

    render(<LayerStyleDialog {...props} initial={draft} />);
    // With nothing set there is nothing to save yet.
    expect(screen.getByRole("button", { name: "Save style…" })).toBeDisabled();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Saved styles" }), "Lifted");
    await userEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(onApply.mock.calls[0][0].layerStyle.dropShadow.distance).toBe(7);
  });
});
