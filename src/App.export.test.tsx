import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { STORAGE_KEY } from "./lib/storage";
import { DEFAULT_TYPOGRAPHY, NO_BORDER } from "./lib/defaults";
import type { AppState, TextElement } from "./types";

/** File ▸ Export image or PDF…, from the editor: what the dialog is handed. */

const product: TextElement = {
  id: "t-product",
  type: "text",
  name: "Product",
  text: "Lemon",
  x: 5,
  y: 5,
  width: 40,
  height: 8,
  rotation: 0,
  visible: true,
  typography: { ...DEFAULT_TYPOGRAPHY },
};

const seed = () => {
  const state: AppState = {
    version: 1,
    designs: [{ id: "d1", name: "Jar", width: 60, height: 30, unit: "mm", background: "#ffffff", border: { ...NO_BORDER }, elements: [product] }],
    activeId: "d1",
    print: { startNumber: 10, count: 30, gap: 4 },
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
};

describe("exporting from the editor", () => {
  it("opens from the File menu on the open design and its print run", async () => {
    seed();
    render(<App />);
    await userEvent.click(screen.getByRole("menuitem", { name: "File" }));
    await userEvent.click(screen.getByRole("menuitem", { name: /Export image or PDF…/ }));
    const dialog = await screen.findByRole("dialog", { name: "Export" });
    expect(within(dialog).getByTestId("export-pixels")).toHaveTextContent("709 × 354 px");
    expect(within(dialog).getByTestId("export-file")).toHaveTextContent("Jar.png");

    await userEvent.click(within(dialog).getByRole("radio", { name: "Print sheet" }));
    expect(within(dialog).getByTestId("export-sheet")).toHaveTextContent("30 labels · 3 × 8 per page with the 8 mm print margin · 2 pages");
    // No canvas here to measure with: the size is a guess, and says so.
    expect(await within(dialog).findByText(/^roughly /)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Export" })).toBeNull();
  });

  it("opens with Ctrl+Shift+E, with the selected layer on offer as the selection", async () => {
    seed();
    render(<App />);
    fireEvent.keyDown(document.body, { key: "E", code: "KeyE", ctrlKey: true, shiftKey: true });
    let dialog = await screen.findByRole("dialog", { name: "Export" });
    expect(within(dialog).getByRole("radio", { name: "Selection" })).toBeDisabled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await userEvent.click(screen.getByRole("button", { name: /^Product/ }));
    fireEvent.keyDown(document.body, { key: "E", code: "KeyE", ctrlKey: true, shiftKey: true });
    dialog = await screen.findByRole("dialog", { name: "Export" });
    expect(within(dialog).getByRole("radio", { name: "Selection" })).toBeEnabled();
  });
});
