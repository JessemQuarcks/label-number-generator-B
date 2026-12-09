import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { WORKSPACE_KEY } from "./lib/workspace";
import type { WorkspacePrefs } from "./lib/workspace";

/**
 * Panels stacked as tabs, and named workspaces: switching between the
 * presets, saving your own, and coming back to it all after a reload.
 */

vi.setConfig({ testTimeout: 30_000 });
afterEach(() => vi.restoreAllMocks());

const savedWs = () => JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "null") as WorkspacePrefs | null;
const dock = (side: "Left" | "Right") => screen.queryByRole("complementary", { name: `${side} dock` });
const switcher = () => screen.getByRole("button", { name: /^Workspace: / });
/** A menu entry: workspaces show a tick, so they are checkbox items; commands are plain ones. */
const entry = async (name: string) => {
  await screen.findAllByRole("menu");
  return screen.queryByRole("menuitemcheckbox", { name }) ?? screen.getByRole("menuitem", { name });
};
const pickWorkspace = async (name: string) => {
  await userEvent.click(switcher());
  await userEvent.click(await entry(name));
};
const fromPanelMenu = async (title: string, item: string) => {
  await userEvent.click(screen.getByRole("button", { name: `Options for ${title} panel` }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
};
/** The tabs in a panel's title bar (not any tabs inside the panel itself). */
const tabsIn = (region: HTMLElement) =>
  within(within(region).getByRole("tablist", { name: "Stacked panels" }))
    .getAllByRole("tab")
    .map((t) => t.textContent);
const stacked = (region: HTMLElement) => within(region).queryByRole("tablist", { name: "Stacked panels" });

describe("stacking panels as tabs", () => {
  it("drops one panel on another's title bar to stack them, and switches tabs with a click", async () => {
    render(<App />);
    // jsdom lays nothing out: give the Layers title bar a place on screen.
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const r = this.getAttribute("data-panel-header") === "layers" ? { left: 0, top: 100, right: 260, bottom: 132 } : { left: 0, top: 0, right: 0, bottom: 0 };
      return { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => r } as DOMRect;
    });
    fireEvent.pointerDown(screen.getByRole("button", { name: "Collapse Properties panel" }), { button: 0, clientX: 1200, clientY: 120 });
    fireEvent.pointerMove(window, { clientX: 120, clientY: 116 });
    fireEvent.pointerUp(window, { clientX: 120, clientY: 116 });

    const left = dock("Left")!;
    const group = within(left).getByRole("region", { name: "Properties panel" });
    expect(tabsIn(group)).toEqual(["Layers", "Properties"]);
    expect(within(within(group).getByRole("tablist", { name: "Stacked panels" })).getByRole("tab", { name: "Properties" })).toHaveAttribute("aria-selected", "true");
    expect(within(dock("Right")!).queryByRole("region", { name: "Properties panel" })).toBeNull();

    await userEvent.click(within(within(group).getByRole("tablist", { name: "Stacked panels" })).getByRole("tab", { name: "Layers" }));
    const shown = within(left).getByRole("region", { name: "Layers panel" });
    expect(within(shown).getByRole("list", { name: "Layers" })).toBeInTheDocument();
    await waitFor(() => expect(savedWs()?.panels.properties.group).toBeTruthy());
    expect(savedWs()?.panels.layers.group).toBe(savedWs()?.panels.properties.group);
  });

  it("separates a tab, closes a tab group, and brings a closed tab back into its group", async () => {
    render(<App />);
    await pickWorkspace("Retouching");
    const right = dock("Right")!;
    expect(tabsIn(within(right).getByRole("region", { name: "Layers panel" }))).toEqual(["Layers", "Paths", "History"]);

    await fromPanelMenu("Layers", "Separate Layers from tabs");
    expect(stacked(within(right).getByRole("region", { name: "Layers panel" }))).toBeNull();
    expect(tabsIn(within(right).getByRole("region", { name: "Paths panel" }))).toEqual(["Paths", "History"]);

    // History, closed from its tab group's menu, comes back from the Window menu as a tab, in front.
    // (The menu is about the tab in front: bring History forward first.)
    const group = within(right).getByRole("region", { name: "Paths panel" });
    await userEvent.click(within(within(group).getByRole("tablist", { name: "Stacked panels" })).getByRole("tab", { name: "History" }));
    await fromPanelMenu("History", "Close History");
    expect(stacked(within(right).getByRole("region", { name: "Paths panel" }))).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Window" }));
    await userEvent.click(await entry("History"));
    const back = within(right).getByRole("region", { name: "History panel" });
    expect(tabsIn(back)).toEqual(["Paths", "History"]);
    expect(within(back).getByRole("tab", { name: "History" })).toHaveAttribute("aria-selected", "true");

    await fromPanelMenu("History", "Close tab group");
    expect(within(right).queryByRole("region", { name: "History panel" })).toBeNull();
    expect(within(right).queryByRole("region", { name: "Paths panel" })).toBeNull();
  });

  it("floats a whole tab group from its menu, as one window", async () => {
    render(<App />);
    await pickWorkspace("Layout");
    await fromPanelMenu("Character", "Float");
    const win = screen.getByRole("region", { name: "Character panel" });
    expect(win).toHaveAttribute("data-floating-panel");
    expect(tabsIn(win)).toEqual(["Character", "Fonts"]);
  });
});

describe("workspaces", () => {
  it("starts in Essentials and switches to a preset from the menu bar", async () => {
    render(<App />);
    expect(switcher()).toHaveAccessibleName("Workspace: Essentials");
    await pickWorkspace("Retouching");
    expect(switcher()).toHaveAccessibleName("Workspace: Retouching");
    // The canvas gets the whole left side; the right dock has what retouching uses.
    expect(dock("Left")).toBeNull();
    expect(within(dock("Right")!).getByRole("region", { name: "Navigator panel" })).toBeInTheDocument();
    expect(within(dock("Right")!).queryByRole("region", { name: "Print run panel" })).toBeNull();
    await waitFor(() => expect(savedWs()?.activeWorkspace).toBe("retouching"));
  });

  it("is also in Window ▸ Workspace", async () => {
    render(<App />);
    await userEvent.click(screen.getByRole("menuitem", { name: "Window" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Workspace" }));
    await userEvent.click(await entry("Typography"));
    expect(switcher()).toHaveAccessibleName("Workspace: Typography");
    expect(tabsIn(within(dock("Right")!).getByRole("region", { name: "Character panel" }))).toEqual(["Character", "Fonts"]);
  });

  it("marks a workspace whose panels have moved, and Reset puts them back", async () => {
    render(<App />);
    await pickWorkspace("Retouching");
    await fromPanelMenu("Navigator", "Float");
    expect(switcher()).toHaveAccessibleName("Workspace: Retouching (changed)");
    await pickWorkspace("Reset “Retouching”");
    expect(switcher()).toHaveAccessibleName("Workspace: Retouching");
    expect(within(dock("Right")!).getByRole("region", { name: "Navigator panel" })).toBeInTheDocument();
  });

  it("saves the panels as a named workspace to switch back to", async () => {
    render(<App />);
    await fromPanelMenu("Layers", "Dock on the right");
    await pickWorkspace("New workspace…");
    const dialog = screen.getByRole("dialog", { name: "New workspace" });
    // A preset's name is taken.
    await userEvent.type(within(dialog).getByLabelText("Name"), "layout");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("built-in");
    await userEvent.clear(within(dialog).getByLabelText("Name"));
    await userEvent.type(within(dialog).getByLabelText("Name"), "All on the right");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("dialog", { name: "New workspace" })).toBeNull();
    expect(switcher()).toHaveAccessibleName("Workspace: All on the right");

    await pickWorkspace("Essentials");
    expect(within(dock("Left")!).getByRole("region", { name: "Layers panel" })).toBeInTheDocument();
    await pickWorkspace("All on the right");
    expect(within(dock("Right")!).getByRole("region", { name: "Layers panel" })).toBeInTheDocument();
  });

  it("saves changes over a saved workspace", async () => {
    render(<App />);
    await pickWorkspace("New workspace…");
    await userEvent.type(screen.getByLabelText("Name"), "Mine{Enter}");
    await fromPanelMenu("Navigator", "Collapse to icon");
    expect(switcher()).toHaveAccessibleName("Workspace: Mine (changed)");
    await pickWorkspace("Save changes to “Mine”");
    expect(switcher()).toHaveAccessibleName("Workspace: Mine");
    await waitFor(() => expect(savedWs()?.workspaces[0].layout.panels.navigator.placement).toBe("icon"));
  });

  it("renames and deletes saved workspaces", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App />);
    await pickWorkspace("New workspace…");
    await userEvent.type(screen.getByLabelText("Name"), "Proofing{Enter}");
    await pickWorkspace("Manage workspaces…");
    const dialog = screen.getByRole("dialog", { name: "Manage workspaces" });
    await userEvent.click(within(dialog).getByRole("button", { name: "Rename" }));
    const field = within(dialog).getByLabelText("New name for Proofing");
    await userEvent.clear(field);
    await userEvent.type(field, "Press check{Enter}");
    expect(within(dialog).getByRole("list", { name: "Saved workspaces" })).toHaveTextContent("Press check");
    expect(switcher()).toHaveAccessibleName("Workspace: Press check");

    await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(confirm).toHaveBeenCalled();
    expect(within(dialog).queryByRole("list", { name: "Saved workspaces" })).toBeNull();
    // The panels stay as they are; Essentials is the workspace in use.
    expect(switcher()).toHaveAccessibleName("Workspace: Essentials");
  });

  it("opens as it was left: the workspace in use, its tabs and any changes", async () => {
    const first = render(<App />);
    await pickWorkspace("Retouching");
    await fromPanelMenu("Navigator", "Float");
    await waitFor(() => expect(savedWs()?.panels.navigator.placement).toBe("float"));
    first.unmount();

    render(<App />);
    expect(switcher()).toHaveAccessibleName("Workspace: Retouching (changed)");
    expect(screen.getByRole("region", { name: "Navigator panel" })).toHaveAttribute("data-floating-panel");
    expect(tabsIn(within(dock("Right")!).getByRole("region", { name: "Layers panel" }))).toEqual(["Layers", "Paths", "History"]);
  });
});
