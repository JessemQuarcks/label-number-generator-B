import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { SHORTCUTS_KEY } from "./lib/shortcuts";

/**
 * Customisable keyboard shortcuts, end to end: the dialog in the settings,
 * changing, removing and resetting keys, conflicts, and the new keys working
 * across the editor (and still there after a reload).
 */

const toolButton = (label: string) => screen.getByRole("button", { name: `${label} tool` });
const dialog = () => screen.getByRole("dialog", { name: "Keyboard shortcuts" });
const row = (label: string) => within(dialog()).getByRole("listitem", { name: label });

const entry = async (name: string | RegExp) => {
  const matches = () =>
    Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]')).filter((e) =>
      typeof name === "string" ? (e.textContent ?? "").startsWith(name) : name.test(e.textContent ?? "")
    );
  await waitFor(() => expect(matches().length).toBeGreaterThan(0));
  return matches().at(-1)!;
};
const menu = async (top: string, ...path: (string | RegExp)[]) => {
  await userEvent.click(screen.getByRole("menuitem", { name: top }));
  for (const item of path) await userEvent.click(await entry(item));
};

/** Open the editor's settings and, from there, the shortcuts dialog. */
const openShortcuts = async (summary: string | RegExp = "Using the default shortcuts.") => {
  await menu("Window", "Appearance & workspace…");
  const settings = await screen.findByRole("dialog", { name: /Appearance/ });
  expect(within(settings).getByText(summary)).toBeInTheDocument();
  await userEvent.click(within(settings).getByRole("button", { name: "Customise shortcuts…" }));
  return dialog();
};

const done = () => userEvent.click(within(dialog()).getByRole("button", { name: "Done" }));

const stored = () => JSON.parse(localStorage.getItem(SHORTCUTS_KEY) ?? "null");

// The dialog lists every action, so walking it with userEvent takes a while in jsdom.
vi.setConfig({ testTimeout: 30_000 });

describe("keyboard shortcuts dialog", () => {
  it("opens from the settings, and with ?", async () => {
    render(<App />);
    await openShortcuts();
    await done();
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    await userEvent.keyboard("?");
    expect(dialog()).toBeInTheDocument();
  });

  it("changes a key, and the new one works across the editor and survives a reload", async () => {
    const { unmount } = render(<App />);
    await openShortcuts();
    await userEvent.click(within(row("Brush tool")).getByRole("button", { name: "Change B for Brush tool" }));
    expect(within(row("Brush tool")).getByRole("status")).toHaveTextContent("Press keys…");
    await userEvent.keyboard("k");
    expect(within(row("Brush tool")).getByRole("button", { name: "Change K for Brush tool" })).toBeInTheDocument();
    expect(within(row("Brush tool")).getByText("Customised")).toBeInTheDocument();
    expect(stored()).toEqual({ version: 1, overrides: { "tool.brush": ["K"] } });
    await done();

    await userEvent.keyboard("b");
    expect(toolButton("Brush")).toHaveAttribute("aria-pressed", "false");
    await userEvent.keyboard("k");
    expect(toolButton("Brush")).toHaveAttribute("aria-pressed", "true");
    // Tooltips and the options bar show the new key.
    expect(toolButton("Brush")).toHaveAttribute("title", "Brush tool (K)");
    expect(toolButton("Brush")).toHaveAttribute("aria-keyshortcuts", "K");

    unmount();
    render(<App />);
    await userEvent.keyboard("v");
    await userEvent.keyboard("k");
    expect(toolButton("Brush")).toHaveAttribute("aria-pressed", "true");
  });

  it("shows changed keys in the menus, and runs them", async () => {
    render(<App />);
    await openShortcuts();
    await userEvent.click(within(row("Grid")).getByRole("button", { name: "Change Ctrl+' for Grid" }));
    await userEvent.keyboard("{Control>}k{/Control}");
    await done();

    await userEvent.click(screen.getByRole("menuitem", { name: "View" }));
    const grid = await screen.findByRole("menuitemcheckbox", { name: /Grid/ });
    expect(grid).toHaveTextContent("Ctrl+K");
    expect(grid).toHaveAttribute("aria-checked", "false");
    await userEvent.keyboard("{Escape}");

    fireEvent.keyDown(document.body, { key: "k", code: "KeyK", ctrlKey: true });
    await userEvent.click(screen.getByRole("menuitem", { name: "View" }));
    expect(await screen.findByRole("menuitemcheckbox", { name: /Grid/ })).toHaveAttribute("aria-checked", "true");
  });

  it("asks before taking a key from another action, and says what loses it", async () => {
    render(<App />);
    await openShortcuts();
    await userEvent.click(within(row("Brush tool")).getByRole("button", { name: "Change B for Brush tool" }));
    await userEvent.keyboard("v");
    const alert = within(row("Brush tool")).getByRole("alert");
    expect(alert).toHaveTextContent("V is already used by “Move tool” (Tools)");
    expect(alert).toHaveTextContent("“Move tool” would be left without a shortcut.");

    // Keeping it changes nothing.
    await userEvent.click(within(alert).getByRole("button", { name: "Keep the current one" }));
    expect(within(row("Brush tool")).getByRole("button", { name: "Change B for Brush tool" })).toBeInTheDocument();
    expect(localStorage.getItem(SHORTCUTS_KEY)).toBeNull();

    await userEvent.click(within(row("Brush tool")).getByRole("button", { name: "Change B for Brush tool" }));
    await userEvent.keyboard("v");
    await userEvent.click(within(row("Brush tool")).getByRole("button", { name: "Reassign to “Brush tool”" }));
    expect(within(row("Brush tool")).getByRole("status")).toHaveTextContent("Removed it from “Move tool”, which now has no shortcut.");
    expect(within(row("Move tool")).getByText("No shortcut")).toBeInTheDocument();
    await done();

    await userEvent.keyboard("v");
    expect(toolButton("Brush")).toHaveAttribute("aria-pressed", "true");
    expect(toolButton("Move")).toHaveAttribute("title", "Move tool");
  });

  it("flags conflicts that came from elsewhere (another tab, an old version)", async () => {
    localStorage.setItem(SHORTCUTS_KEY, JSON.stringify({ version: 1, overrides: { "tool.brush": ["V"] } }));
    render(<App />);
    await menu("Window", "Appearance & workspace…");
    const settings = await screen.findByRole("dialog", { name: /Appearance/ });
    expect(within(settings).getByText("1 action uses your own shortcuts.")).toBeInTheDocument();
    expect(within(settings).getByText("2 in conflict.")).toBeInTheDocument();
    await userEvent.click(within(settings).getByRole("button", { name: "Customise shortcuts…" }));
    await userEvent.click(within(dialog()).getByRole("button", { name: "Conflicts (2)" }));
    expect(within(dialog()).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Move tool", "Brush tool"]);
    expect(within(row("Brush tool")).getByRole("img", { name: /Conflict: V/ })).toBeInTheDocument();
  });

  it("refuses keys the editor needs, and Esc cancels recording without closing", async () => {
    render(<App />);
    await openShortcuts();
    await userEvent.click(within(row("Undo")).getByRole("button", { name: "Add a shortcut for Undo" }));
    await userEvent.keyboard("{Tab}");
    expect(within(row("Undo")).getByRole("alert")).toHaveTextContent("Tab is kept for moving between fields.");
    await userEvent.keyboard("{Escape}");
    expect(dialog()).toBeInTheDocument();
    expect(within(row("Undo")).queryByRole("status")).toBeNull();
    expect(localStorage.getItem(SHORTCUTS_KEY)).toBeNull();
  });

  it("adds and removes keys, resets one action, and resets them all", async () => {
    render(<App />);
    await openShortcuts();
    await userEvent.click(within(row("Undo")).getByRole("button", { name: "Add a shortcut for Undo" }));
    await userEvent.keyboard("{Alt>}u{/Alt}");
    await userEvent.click(within(row("Undo")).getByRole("button", { name: "Remove Ctrl+Z from Undo" }));
    expect(stored().overrides["edit.undo"]).toEqual(["Alt+U"]);
    await userEvent.click(within(row("Zoom in")).getByRole("button", { name: "Remove = from Zoom in" }));

    await userEvent.click(within(row("Undo")).getByRole("button", { name: /^Reset Undo to its default/ }));
    expect(within(row("Undo")).getByRole("button", { name: "Change Ctrl+Z for Undo" })).toBeInTheDocument();
    expect(Object.keys(stored().overrides)).toEqual(["view.zoomIn"]);

    await userEvent.click(within(dialog()).getByRole("button", { name: "Reset all to defaults" }));
    await userEvent.click(within(dialog()).getByRole("button", { name: "Reset all" }));
    expect(localStorage.getItem(SHORTCUTS_KEY)).toBeNull();
    expect(within(dialog()).getByRole("button", { name: "Reset all to defaults" })).toBeDisabled();
  });

  it("finds actions by name or by key", async () => {
    render(<App />);
    await openShortcuts();
    await userEvent.type(within(dialog()).getByRole("searchbox", { name: "Search shortcuts" }), "liquify");
    expect(within(dialog()).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Liquify…"]);

    await userEvent.click(within(dialog()).getByRole("button", { name: "Clear" }));
    await userEvent.type(within(dialog()).getByRole("searchbox", { name: "Search shortcuts" }), "ctrl+shift+z");
    expect(within(dialog()).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Redo"]);

    await userEvent.click(within(dialog()).getByRole("button", { name: "Clear" }));
    await userEvent.click(within(dialog()).getByRole("button", { name: "Find by key" }));
    await userEvent.keyboard("{Control>}g{/Control}");
    expect(within(dialog()).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["Group layers"]);
  });

  it("opens from Home settings too, and Home's open-a-file key follows it", async () => {
    localStorage.setItem("label-number-generator:home:v1", JSON.stringify({ showOnStartup: true }));
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /Home settings/ }));
    await userEvent.click(screen.getByRole("button", { name: "Customise shortcuts…" }));
    await userEvent.click(within(row("Import / open a file…")).getByRole("button", { name: "Change Ctrl+O for Import / open a file…" }));
    await userEvent.keyboard("{Control>}{Shift>}o{/Shift}{/Control}");
    expect(stored().overrides["file.import"]).toEqual(["Mod+Shift+O"]);
  });
});
