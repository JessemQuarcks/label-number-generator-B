import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { WORKSPACE_KEY } from "./lib/workspace";
import type { WorkspacePrefs } from "./lib/workspace";

/**
 * Panels that move: floating over the editor, docked at either side, or
 * tucked away as icons that fly out — and still there after a reload.
 */

const savedWs = () => JSON.parse(localStorage.getItem(WORKSPACE_KEY) ?? "null") as WorkspacePrefs | null;
const panel = (title: string) => screen.queryByRole("region", { name: `${title} panel` });
const dock = (side: "Left" | "Right") => screen.getByRole("complementary", { name: `${side} dock` });
const fromMenu = async (title: string, item: string) => {
  await userEvent.click(screen.getByRole("button", { name: `Options for ${title} panel` }));
  await userEvent.click(await screen.findByRole("menuitem", { name: item }));
};

describe("floating panels", () => {
  it("floats a panel from its menu and docks it on the other side", async () => {
    render(<App />);
    expect(within(dock("Left")).getByRole("region", { name: "Layers panel" })).toBeInTheDocument();

    await fromMenu("Layers", "Float");
    expect(panel("Layers")).toHaveAttribute("data-floating-panel", "layers");
    expect(within(dock("Left")).queryByRole("region", { name: "Layers panel" })).toBeNull();
    // It is still the Layers panel: its list and footer came along.
    expect(within(panel("Layers")!).getByRole("list", { name: "Layers" })).toBeInTheDocument();
    await waitFor(() => expect(savedWs()?.panels.layers.placement).toBe("float"));

    await fromMenu("Layers", "Dock on the right");
    expect(within(dock("Right")).getByRole("region", { name: "Layers panel" })).toBeInTheDocument();
    await waitFor(() => expect(savedWs()?.panels.layers).toMatchObject({ placement: "dock", dock: "right" }));
  });

  it("drags a panel off its dock by the title bar and leaves it where it is dropped", async () => {
    render(<App />);
    const title = screen.getByRole("button", { name: "Collapse Layers panel" });
    fireEvent.pointerDown(title, { button: 0, clientX: 20, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 600, clientY: 300 });
    // It follows the pointer as a floating panel before it is let go.
    expect(panel("Layers")).toHaveAttribute("data-floating-panel", "layers");
    fireEvent.pointerUp(window, { clientX: 600, clientY: 300 });

    await waitFor(() => expect(savedWs()?.panels.layers.placement).toBe("float"));
    const float = savedWs()!.panels.layers.float;
    expect(float.x).toBeGreaterThan(300);
    expect(float.x).toBeLessThan(600);
    expect(float.y).toBeGreaterThan(250);
    expect(panel("Layers")?.style.left).toBe(`${float.x}px`);
  });

  it("still folds a panel on a plain click of its title", async () => {
    render(<App />);
    const title = screen.getByRole("button", { name: "Collapse Layers panel" });
    fireEvent.pointerDown(title, { button: 0, clientX: 20, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 21, clientY: 11 });
    fireEvent.pointerUp(window, { clientX: 21, clientY: 11 });
    fireEvent.click(title);
    expect(screen.getByRole("button", { name: "Expand Layers panel" })).toBeInTheDocument();
    expect(savedWs()?.panels.layers.placement ?? "dock").toBe("dock");
  });

  it("cancels a drag with Esc, leaving the panel where it was", async () => {
    render(<App />);
    fireEvent.pointerDown(screen.getByRole("button", { name: "Collapse Layers panel" }), { button: 0, clientX: 20, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 600, clientY: 300 });
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(window, { clientX: 600, clientY: 300 });
    expect(within(dock("Left")).getByRole("region", { name: "Layers panel" })).toBeInTheDocument();
  });

  it("collapses and closes a floating panel, and hides it with every other panel on F", async () => {
    render(<App />);
    await fromMenu("Layers", "Float");
    await userEvent.click(screen.getByRole("button", { name: "Collapse Layers panel" }));
    expect(screen.queryByRole("list", { name: "Layers" })).toBeNull();
    expect(panel("Layers")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Expand Layers panel" }));

    await userEvent.keyboard("f");
    expect(panel("Layers")).toBeNull();
    await userEvent.keyboard("f");
    expect(panel("Layers")).toHaveAttribute("data-floating-panel", "layers");

    await userEvent.click(screen.getByRole("button", { name: "Close Layers panel" }));
    expect(panel("Layers")).toBeNull();
    // Back from the Window menu, floating where it was.
    await userEvent.click(screen.getByRole("menuitem", { name: "Window" }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Layers" }));
    expect(panel("Layers")).toHaveAttribute("data-floating-panel", "layers");
  });

  it("is still floating in the same place after a reload", async () => {
    const ui = render(<App />);
    await fromMenu("Layers", "Float");
    await waitFor(() => expect(savedWs()?.panels.layers.placement).toBe("float"));
    const left = panel("Layers")!.style.left;
    ui.unmount();
    render(<App />);
    expect(panel("Layers")).toHaveAttribute("data-floating-panel", "layers");
    expect(panel("Layers")!.style.left).toBe(left);
  });
});

describe("panels as icons", () => {
  const icons = (side: "Left" | "Right") => screen.queryByRole("toolbar", { name: `${side} panel icons` });

  it("collapses a dock to icons, flies a panel out from its icon, and opens the dock again", async () => {
    render(<App />);
    expect(icons("Right")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Collapse right dock to icons" }));
    expect(panel("Properties")).toBeNull();
    expect(panel("Print run")).toBeNull();
    // The other side is untouched.
    expect(panel("Layers")).toBeInTheDocument();

    const strip = icons("Right")!;
    await userEvent.click(within(strip).getByRole("button", { name: "Show Properties panel" }));
    expect(panel("Properties")).toBeInTheDocument();
    // One fly-out at a time.
    await userEvent.click(within(strip).getByRole("button", { name: "Show Print run panel" }));
    expect(panel("Properties")).toBeNull();
    expect(panel("Print run")).toBeInTheDocument();
    await userEvent.click(within(strip).getByRole("button", { name: "Hide Print run panel" }));
    expect(panel("Print run")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Expand right panel icons into a dock" }));
    expect(icons("Right")).toBeNull();
    expect(within(dock("Right")).getByRole("region", { name: "Properties panel" })).toBeInTheDocument();
  });

  it("tucks one panel away as an icon and keeps the rest of its dock", async () => {
    render(<App />);
    await fromMenu("Layers", "Collapse to icon");
    expect(panel("Layers")).toBeNull();
    expect(within(dock("Left")).getByRole("region", { name: "Fonts panel" })).toBeInTheDocument();
    await userEvent.click(within(icons("Left")!).getByRole("button", { name: "Show Layers panel" }));
    expect(within(panel("Layers")!).getByRole("list", { name: "Layers" })).toBeInTheDocument();
    await waitFor(() => expect(savedWs()).toMatchObject({ flyout: "layers", panels: { layers: { placement: "icon" } } }));
  });

  it("flies an icon's panel out when something asks for that panel", async () => {
    render(<App />);
    await userEvent.click(screen.getByRole("button", { name: "Collapse right dock to icons" }));
    expect(panel("Properties")).toBeNull();
    // Window ▸ Properties hides the icon; choosing it again brings the panel out.
    await userEvent.click(screen.getByRole("menuitem", { name: "Window" }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Properties" }));
    expect(within(icons("Right")!).queryByRole("button", { name: /Properties panel/ })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Window" }));
    await userEvent.click(screen.getByRole("menuitemcheckbox", { name: "Properties" }));
    expect(panel("Properties")).toBeInTheDocument();
    expect(within(icons("Right")!).getByRole("button", { name: "Hide Properties panel" })).toBeInTheDocument();
  });

  it("drags an icon out of the strip to float its panel", async () => {
    render(<App />);
    await fromMenu("Layers", "Collapse to icon");
    const icon = within(icons("Left")!).getByRole("button", { name: "Show Layers panel" });
    fireEvent.pointerDown(icon, { button: 0, clientX: 10, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 500, clientY: 260 });
    fireEvent.pointerUp(window, { clientX: 500, clientY: 260 });
    expect(panel("Layers")).toHaveAttribute("data-floating-panel", "layers");
    expect(icons("Left")).toBeNull();
  });
});
