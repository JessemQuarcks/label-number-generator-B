import { describe, expect, it } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { WORKSPACE_KEY } from "./lib/workspace";
import type { WorkspacePrefs } from "./lib/workspace";

/**
 * The workspace at any size: an options bar that wraps or scrolls, a tool
 * strip on either side, docks that fold in a narrow window, and
 * distraction-free mode.
 */

const savedWs = () => JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "null") as WorkspacePrefs | null;
const optionsBar = () => screen.queryByRole("toolbar", { name: /tool options$/ });
const tools = () => screen.queryByRole("navigation", { name: "Tools" });
const dock = (side: "Left" | "Right") => screen.queryByRole("complementary", { name: `${side} dock` });
const pressKey = (key: string, target: Element = document.body) => fireEvent.keyDown(target, { key, code: `Key${key.toUpperCase()}` });
/** The last menu entry of any kind (plain, checkbox or radio) whose text starts with `name`, in screen order. */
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
const resizeTo = (width: number) =>
  act(() => {
    window.innerWidth = width;
    window.dispatchEvent(new Event("resize"));
  });
/** Every panel on screen, with where it is. */
const layout = () =>
  Array.from(document.querySelectorAll("[data-panel]"))
    .map((p) => `${p.getAttribute("data-panel")}:${p.closest("[data-dock]")?.getAttribute("data-dock") ?? (p.hasAttribute("data-floating-panel") ? "float" : "flyout")}`)
    .join(" ");

describe("distraction-free mode", () => {
  it("F tucks away everything but the canvas, and F again brings it all back as it was", async () => {
    render(<App />);
    // A layout that isn't the default: one panel floating, one folded.
    await userEvent.click(screen.getByRole("button", { name: "Options for Fonts panel" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Float" }));
    await userEvent.click(screen.getByRole("button", { name: "Collapse Properties panel" }));
    const before = layout();
    const storedBefore = savedWs();
    expect(before).toContain("fonts:float");

    pressKey("f");
    expect(layout()).toBe("");
    expect(screen.queryByRole("banner")).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "File" })).toBeNull();
    expect(tools()).toBeNull();
    expect(optionsBar()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Print/ })).toBeNull();
    expect(screen.getByRole("status", { name: "" })).toHaveTextContent("Distraction-free · press F to bring everything back");
    // The canvas is still there to work on.
    expect(document.querySelector("[data-panel-area]")).toBeInTheDocument();

    pressKey("f");
    expect(layout()).toBe(before);
    expect(tools()).toBeInTheDocument();
    expect(optionsBar()).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Expand Properties panel" })).toBeInTheDocument();
    await waitFor(() => expect({ ...savedWs(), focusMode: false }).toEqual({ ...storedBefore, focusMode: false }));
  });

  it("is in the View and Window menus, and its Exit button leaves it", async () => {
    render(<App />);
    await menu("View", "Distraction-free mode");
    expect(tools()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Exit" }));
    expect(tools()).toBeInTheDocument();
    await menu("Window", "Distraction-free mode");
    expect(tools()).toBeNull();
  });

  it("is not set off by typing F in a field", async () => {
    render(<App />);
    const field = screen.getByLabelText(/^Gap between labels/);
    await userEvent.type(field, "f");
    expect(tools()).toBeInTheDocument();
  });
});

describe("the tool strip", () => {
  it("docks on the right from the Window menu, and back from its own right-click menu", async () => {
    render(<App />);
    const row = () => Array.from(tools()!.parentElement!.children);
    expect(row()[0]).toBe(tools());

    await menu("Window", /^Tools/, "Dock on the right");
    expect(row().at(-1)).toBe(tools());
    expect(tools()).toHaveAttribute("data-toolbar-side", "right");
    await waitFor(() => expect(savedWs()?.toolbarSide).toBe("right"));

    fireEvent.contextMenu(tools()!);
    await userEvent.click(await entry("Dock on the left"));
    expect(row()[0]).toBe(tools());
    await waitFor(() => expect(savedWs()?.toolbarSide).toBe("left"));
  });

  it("keeps its tools' own right-click menu", async () => {
    render(<App />);
    fireEvent.contextMenu(screen.getByRole("button", { name: "Move tool" }));
    expect(await entry("Use this tool")).toBeInTheDocument();
    expect(screen.queryByText("Dock on the right")).toBeNull();
  });
});

describe("the options bar", () => {
  it("wraps by default, and scrolls instead once asked to from its right-click menu", async () => {
    render(<App />);
    expect(optionsBar()).toHaveAttribute("data-overflow", "wrap");
    fireEvent.contextMenu(optionsBar()!);
    await userEvent.click(await screen.findByText("Scroll sideways"));
    expect(optionsBar()).toHaveAttribute("data-overflow", "scroll");
    await waitFor(() => expect(savedWs()?.optionsBarOverflow).toBe("scroll"));
    // Right-clicking one of its controls is that control's business.
    fireEvent.contextMenu(within(optionsBar()!).getByRole("switch", { name: "Grid" }));
    expect(screen.queryByText("Wrap onto more rows")).toBeNull();
  });

  it("can also be set in Appearance & workspace", async () => {
    render(<App />);
    await menu("Window", "Appearance & workspace…");
    const dialog = await screen.findByRole("dialog", { name: /Appearance/ });
    await userEvent.click(within(within(dialog).getByRole("group", { name: "Tool options that don't fit" })).getByRole("button", { name: "Scroll" }));
    await userEvent.click(within(within(dialog).getByRole("group", { name: "Tools" })).getByRole("button", { name: "Right" }));
    expect(optionsBar()).toHaveAttribute("data-overflow", "scroll");
    expect(tools()).toHaveAttribute("data-toolbar-side", "right");
  });
});

describe("a narrow window", () => {
  it("folds the docks to icons and gives them back when it widens, leaving the stored layout alone", async () => {
    render(<App />);
    const stored = savedWs()?.panels;
    expect(dock("Left")).toBeInTheDocument();
    expect(dock("Right")).toBeInTheDocument();

    resizeTo(1000);
    expect(dock("Right")).toBeNull();
    expect(dock("Left")).toBeInTheDocument();
    const strip = screen.getByRole("toolbar", { name: "Right panel icons" });
    // It isn't a dock to expand: the window decides.
    expect(within(strip).queryByRole("button", { name: /Expand right panel icons/ })).toBeNull();
    // A folded panel still opens, as a flyout.
    await userEvent.click(within(strip).getByRole("button", { name: "Show Properties panel" }));
    expect(screen.getByRole("region", { name: "Properties panel" })).toBeInTheDocument();

    resizeTo(760);
    expect(dock("Left")).toBeNull();
    expect(screen.getByRole("toolbar", { name: "Left panel icons" })).toBeInTheDocument();

    resizeTo(1440);
    expect(dock("Left")).toBeInTheDocument();
    expect(dock("Right")).toBeInTheDocument();
    expect(within(dock("Right")!).getByRole("region", { name: "Properties panel" })).toBeInTheDocument();
    await waitFor(() => expect(savedWs()?.flyout).toBeNull());
    expect(savedWs()?.panels).toEqual(stored);
  });

  it("keeps the docks when folding is turned off", async () => {
    render(<App />);
    await menu("Window", "Fold docks in narrow windows");
    resizeTo(760);
    expect(dock("Left")).toBeInTheDocument();
    expect(dock("Right")).toBeInTheDocument();
  });
});
