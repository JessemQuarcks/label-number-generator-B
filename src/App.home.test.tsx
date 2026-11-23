import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { HOME_KEY, PRESETS_KEY } from "./lib/home";
import { createBlankDesign } from "./lib/defaults";
import type { AppState, LabelDesign } from "./types";

/**
 * The Home screen: recent-project previews, starting a new project from a
 * preset with its settings chosen first, saved presets, and Home settings
 * (preview limit, order, removed projects).
 */

const design = (id: string, name: string, updatedAt: number, width = 120, height = 90): LabelDesign => ({
  ...createBlankDesign(name),
  id,
  width,
  height,
  updatedAt,
});

/** Two projects — "Older" and "Newer" — with Home switched on at start-up. */
const seed = () => {
  const state: AppState = {
    version: 1,
    designs: [design("old", "Older", 1000, 100, 50), design("new", "Newer", 2000)],
    activeId: "old",
    print: { startNumber: 1, count: 1, gap: 4 },
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  localStorage.setItem(HOME_KEY, JSON.stringify({ showOnStartup: true }));
};

const saved = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as AppState;
const homePrefs = () => JSON.parse(localStorage.getItem(HOME_KEY) ?? "{}");
const home = () => screen.getByRole("main", { name: "Home" });
const cards = () => within(screen.getByRole("list", { name: "Projects" })).getAllByRole("listitem").map((li) => li.getAttribute("aria-label"));

describe("Home screen", () => {
  it("opens first, previewing recent projects newest first", () => {
    seed();
    render(<App />);
    expect(home()).toBeInTheDocument();
    expect(cards()).toEqual(["Newer", "Older"]);
    expect(screen.getByText(/100 × 50 mm · 1 layer/)).toBeInTheDocument();
    // The editor is not underneath, taking shortcuts.
    expect(document.querySelector(".canvas-viewport")).toBeNull();
  });

  it("opens a project in the editor, and comes back with the Home button", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Open Newer" }));
    expect(screen.queryByRole("main", { name: "Home" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Newer" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(screen.getByRole("button", { name: "Home" }));
    expect(home()).toBeInTheDocument();
  });

  it("goes straight to the editor once Home is switched off at start-up", async () => {
    seed();
    const { unmount } = render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /Home settings/ }));
    await userEvent.click(screen.getByRole("switch", { name: "Open the Home screen at start-up" }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    unmount();
    render(<App />);
    expect(screen.queryByRole("main", { name: "Home" })).toBeNull();
    expect(document.querySelector(".canvas-viewport")).not.toBeNull();
  });
});

describe("new project from Home", () => {
  it("sets the size and settings first, then creates the project", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /New project…/ }));
    const dialog = screen.getByRole("dialog", { name: "New project" });
    await userEvent.click(within(dialog).getByRole("button", { name: /Jar label/ }));
    expect(within(dialog).getByLabelText(/^Width/)).toHaveValue(100);

    const name = within(dialog).getByLabelText("Project name");
    await userEvent.clear(name);
    await userEvent.type(name, "Honey jar");
    await userEvent.click(within(dialog).getByRole("button", { name: /Landscape/ }));
    await userEvent.click(within(dialog).getByRole("switch", { name: "Start with a serial number" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create project" }));

    expect(screen.queryByRole("dialog", { name: "New project" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Honey jar" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => {
      const created = saved().designs.find((d) => d.name === "Honey jar");
      expect(created).toMatchObject({ width: 50, height: 100, elements: [] });
      expect(created?.border.radius).toBe(3);
    });
  });

  it("opens on the preset picked from the quick-start tiles", async () => {
    seed();
    render(<App />);
    await userEvent.click(within(screen.getByRole("list", { name: "Quick start" })).getByRole("button", { name: /Bottle label/ }));
    const dialog = screen.getByRole("dialog", { name: "New project" });
    expect(within(dialog).getByRole("button", { name: /Bottle label/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).getByLabelText(/^Height/)).toHaveValue(120);
  });

  it("starts from a template", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /New project…/ }));
    const dialog = screen.getByRole("dialog", { name: "New project" });
    await userEvent.click(within(dialog).getByRole("button", { name: /Organic Lime Juice/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(saved().designs.at(-1)?.elements.length).toBeGreaterThan(3));
  });

  it("saves the settings as a preset, offers it again, and deletes it", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /New project…/ }));
    let dialog = screen.getByRole("dialog", { name: "New project" });
    const width = within(dialog).getByLabelText(/^Width/);
    await userEvent.clear(width);
    await userEvent.type(width, "77");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save as preset…" }));
    const presetName = within(dialog).getByLabelText("Preset name");
    await userEvent.clear(presetName);
    await userEvent.type(presetName, "Spice tin");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save preset" }));

    expect(within(dialog).getByRole("region", { name: "Saved presets" })).toHaveTextContent("Spice tin");
    expect(JSON.parse(localStorage.getItem(PRESETS_KEY) ?? "[]")[0]).toMatchObject({ label: "Spice tin", settings: { width: 77 } });

    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    // Saved presets lead the quick-start tiles on Home.
    const quick = screen.getByRole("list", { name: "Quick start" });
    await userEvent.click(within(quick).getByRole("button", { name: /Spice tin/ }));
    dialog = screen.getByRole("dialog", { name: "New project" });
    expect(within(dialog).getByLabelText(/^Width/)).toHaveValue(77);

    await userEvent.click(within(dialog).getByRole("button", { name: "Delete preset Spice tin" }));
    expect(within(dialog).queryByRole("region", { name: "Saved presets" })).toBeNull();
  });

  it("is also on File ▸ New project… in the editor", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Continue editing" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "File" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "New project…" }));
    expect(screen.getByRole("dialog", { name: "New project" })).toBeInTheDocument();
  });
});

describe("Home settings and arranging previews", () => {
  it("limits how many previews are shown", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: /Home settings/ }));
    const count = screen.getByLabelText("Projects shown on Home");
    await userEvent.clear(count);
    await userEvent.type(count, "1");
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(cards()).toEqual(["Newer"]);
    expect(screen.getByText("Showing 1 of 2")).toBeInTheDocument();
    expect(homePrefs().maxPreviews).toBe(1);
  });

  it("removes a preview from Home without deleting the project, and brings it back", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Newer" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Remove from Home" }));
    expect(cards()).toEqual(["Older"]);
    expect(saved().designs.map((d) => d.name)).toContain("Newer");

    await userEvent.click(screen.getByRole("button", { name: /Home settings/ }));
    await userEvent.click(within(screen.getByRole("region", { name: "Removed from Home" })).getByRole("button", { name: /Show on Home/ }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(cards()).toEqual(["Newer", "Older"]);
  });

  it("rearranges previews from a card's menu and from settings", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Actions for Older" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Move to the front" }));
    expect(cards()).toEqual(["Older", "Newer"]);
    expect(homePrefs()).toMatchObject({ sort: "custom", order: ["old", "new"] });

    await userEvent.click(screen.getByRole("button", { name: /Home settings/ }));
    await userEvent.click(screen.getByRole("button", { name: "Move Older down" }));
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(cards()).toEqual(["Newer", "Older"]);
  });

  it("drags a preview into a new position", async () => {
    seed();
    render(<App />);
    const [first, second] = within(screen.getByRole("list", { name: "Projects" })).getAllByRole("listitem");
    const data = { setData: () => {}, effectAllowed: "" };
    fireEvent.dragStart(second, { dataTransfer: data });
    fireEvent.dragOver(first, { dataTransfer: data });
    fireEvent.drop(first, { dataTransfer: data });
    expect(cards()).toEqual(["Older", "Newer"]);
  });

  it("deletes a project only after confirming", async () => {
    seed();
    render(<App />);
    const confirm = window.confirm;
    window.confirm = () => true;
    try {
      await userEvent.click(screen.getByRole("button", { name: "Actions for Older" }));
      await userEvent.click(screen.getByRole("menuitem", { name: "Delete project…" }));
    } finally {
      window.confirm = confirm;
    }
    expect(cards()).toEqual(["Newer"]);
    await waitFor(() => expect(saved().designs.map((d) => d.name)).toEqual(["Newer"]));
  });
});
